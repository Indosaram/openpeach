pub mod aarch64;
pub mod macho;
pub mod wasm_emit;

use crate::aarch64::{decode_aarch64, is_supported_cond, AArch64Inst};
use crate::macho::{
    parse_arm64_macho, unpack_bsd_archive, ParsedArm64MachO, ARM64_RELOC_PAGE21,
    ARM64_RELOC_PAGEOFF12,
};
use crate::wasm_emit::{emit_lifted_wasm_ex, WasmDataSegment};
use std::collections::{HashMap, HashSet};

const DATA_SEGMENT_BASE: u32 = 0x10000;

fn is_standard_host_thunk(name: &str) -> bool {
    matches!(
        name,
        "malloc"
            | "calloc"
            | "realloc"
            | "free"
            | "memcpy"
            | "memmove"
            | "memset"
            | "strlen"
            | "strcmp"
            | "strncmp"
            | "objc_msgSend"
            | "objc_retain"
            | "objc_release"
            | "objc_alloc"
            | "objc_alloc_init"
    )
}

#[derive(Debug, Clone)]
pub struct Arm64LiftReport {
    pub wasm_bytes: Vec<u8>,
    pub lifted_symbols: Vec<String>,
    pub fallback_symbols: Vec<String>,
    pub imported_symbols: Vec<String>,
    pub objc_class_count: usize,
    pub objc_selref_count: usize,
}

struct CandidateFunc {
    export_name: String,
    obj_idx: usize,
    start_offset: usize,
    insts: Vec<AArch64Inst>,
}

pub fn lift_arm64_macho_to_wasm(bytes: &[u8]) -> Result<Arm64LiftReport, String> {
    let archive_members = unpack_bsd_archive(bytes);
    let object_slices: Vec<&[u8]> = if !archive_members.is_empty() {
        archive_members.iter().map(|(_, d)| d.as_slice()).collect()
    } else {
        vec![bytes]
    };

    let mut parsed_objects: Vec<ParsedArm64MachO> = Vec::with_capacity(object_slices.len());
    let mut candidates: Vec<CandidateFunc> = Vec::new();
    let mut used_exports: HashSet<String> = HashSet::from(["memory".to_string()]);
    let mut global_name_to_idx: HashMap<String, u32> = HashMap::new();
    let mut obj_name_to_idx: Vec<HashMap<String, u32>> = Vec::new();
    let mut obj_offset_to_idx: Vec<HashMap<usize, u32>> = Vec::new();
    let mut obj_sect_addrs: Vec<HashMap<u8, (u64, u32, usize)>> = Vec::new();
    let mut data_segments: Vec<WasmDataSegment> = Vec::new();
    let mut next_data_addr: u32 = DATA_SEGMENT_BASE;
    let mut objc_class_count = 0usize;
    let mut objc_selref_count = 0usize;

    for (obj_idx, obj_bytes) in object_slices.iter().enumerate() {
        let parsed = parse_arm64_macho(obj_bytes)?;
        objc_class_count += parsed.objc_class_count;
        objc_selref_count += parsed.objc_selref_count;

        let mut local_name_map = HashMap::new();
        let mut offset_map = HashMap::new();
        let mut sect_map = HashMap::new();

        for ds in &parsed.data_sections {
            let wasm_addr = next_data_addr;
            sect_map.insert(ds.section_index, (ds.vmaddr, wasm_addr, ds.data.len()));
            data_segments.push(WasmDataSegment {
                wasm_addr,
                bytes: ds.data.clone(),
            });
            next_data_addr = (wasm_addr + ds.data.len() as u32 + 4095) & !4095;
        }

        for (sym_i, sym) in parsed.symbols.iter().enumerate() {
            let start = sym.offset_in_text;
            let next_off = parsed
                .symbols
                .iter()
                .skip(sym_i + 1)
                .find(|s| s.offset_in_text > start)
                .map(|s| s.offset_in_text)
                .unwrap_or(parsed.text_bytes.len());
            let end = next_off.min(parsed.text_bytes.len());
            if start >= end || (end - start) % 4 != 0 {
                continue;
            }

            let mut export_name = sym.name.clone();
            let mut export_name_i64 = format!("{}_i64", export_name);
            if used_exports.contains(&export_name) || used_exports.contains(&export_name_i64) {
                let mut n = 2usize;
                loop {
                    let cand = format!("{}_{}", sym.name, n);
                    let cand_i64 = format!("{}_i64", cand);
                    if !used_exports.contains(&cand) && !used_exports.contains(&cand_i64) {
                        export_name = cand;
                        export_name_i64 = cand_i64;
                        break;
                    }
                    n += 1;
                }
            }
            used_exports.insert(export_name.clone());
            used_exports.insert(export_name_i64);

            let func_idx = candidates.len() as u32;
            local_name_map.entry(sym.name.clone()).or_insert(func_idx);
            global_name_to_idx.entry(sym.name.clone()).or_insert(func_idx);
            global_name_to_idx.insert(export_name.clone(), func_idx);
            offset_map.insert(start, func_idx);

            let mut insts = Vec::new();
            let mut pos = start;
            while pos + 4 <= end {
                let word = u32::from_le_bytes([
                    parsed.text_bytes[pos],
                    parsed.text_bytes[pos + 1],
                    parsed.text_bytes[pos + 2],
                    parsed.text_bytes[pos + 3],
                ]);
                insts.push(decode_aarch64(word));
                pos += 4;
            }

            candidates.push(CandidateFunc {
                export_name,
                obj_idx,
                start_offset: start,
                insts,
            });
        }

        parsed_objects.push(parsed);
        obj_name_to_idx.push(local_name_map);
        obj_offset_to_idx.push(offset_map);
        obj_sect_addrs.push(sect_map);
    }

    // Collect needed host import thunks
    let mut import_names: Vec<String> = Vec::new();
    let mut import_map: HashMap<String, u32> = HashMap::new();
    for cand in &candidates {
        let parsed = &parsed_objects[cand.obj_idx];
        let local_map = &obj_name_to_idx[cand.obj_idx];
        for (k, inst) in cand.insts.iter().enumerate() {
            if !matches!(inst, AArch64Inst::Bl { .. } | AArch64Inst::B { .. }) {
                continue;
            }
            let byte_off = cand.start_offset + k * 4;
            if let Some(sym_name) = parsed.branch_relocs.get(&byte_off) {
                if !local_map.contains_key(sym_name)
                    && !global_name_to_idx.contains_key(sym_name)
                    && is_standard_host_thunk(sym_name)
                    && !import_map.contains_key(sym_name)
                {
                    let idx = import_names.len() as u32;
                    import_names.push(sym_name.clone());
                    import_map.insert(sym_name.clone(), idx);
                }
            }
        }
    }
    let num_imports = import_names.len() as u32;

    let mut all_funcs: Vec<(String, Vec<AArch64Inst>, bool)> = Vec::new();
    let mut lifted_symbols = Vec::new();
    let mut fallback_symbols = Vec::new();

    for mut cand in candidates {
        let parsed = &parsed_objects[cand.obj_idx];
        let local_map = &obj_name_to_idx[cand.obj_idx];
        let offset_map = &obj_offset_to_idx[cand.obj_idx];
        let sect_map = &obj_sect_addrs[cand.obj_idx];
        let inst_count = cand.insts.len() as i32;
        let mut unsupported = false;

        for k in 0..cand.insts.len() {
            let byte_off = cand.start_offset + k * 4;
            let reloc = parsed.text_relocs.get(&byte_off);
            let has_reloc = parsed.all_reloc_offsets.contains(&byte_off);
            let reloc_sym = parsed.branch_relocs.get(&byte_off);

            let resolve_data_addr = |r: &crate::macho::MachOTextReloc| -> Option<u32> {
                if r.is_extern {
                    let sym = parsed.all_symbols.get(&r.sym_num)?;
                    if let Some(&(vm, wa, _)) = sect_map.get(&sym.section_index) {
                        return Some((wa as i64 + (sym.value as i64 - vm as i64) + r.addend as i64) as u32);
                    }
                    None
                } else {
                    let &(_, wa, _) = sect_map.get(&(r.sym_num as u8))?;
                    Some((wa as i64 + r.addend as i64) as u32)
                }
            };

            match &mut cand.insts[k] {
                AArch64Inst::Unsupported(_) => unsupported = true,
                AArch64Inst::Bl { offset_insns, target_func_idx, target_is_import } => {
                    let local_t = if let Some(sn) = reloc_sym {
                        local_map.get(sn).or_else(|| global_name_to_idx.get(sn)).copied()
                    } else if !has_reloc {
                        let t_off = (byte_off as isize + (*offset_insns as isize) * 4) as usize;
                        offset_map.get(&t_off).copied()
                    } else {
                        None
                    };
                    if let Some(lt) = local_t {
                        *target_func_idx = Some(num_imports + lt);
                        *target_is_import = false;
                    } else if let Some(sn) = reloc_sym {
                        if let Some(&imp_i) = import_map.get(sn) {
                            *target_func_idx = Some(imp_i);
                            *target_is_import = true;
                        } else {
                            unsupported = true;
                        }
                    } else {
                        unsupported = true;
                    }
                }
                AArch64Inst::B { offset_insns, tail_call_func_idx, tail_call_is_import } => {
                    if let Some(sn) = reloc_sym {
                        if let Some(&lt) = local_map.get(sn).or_else(|| global_name_to_idx.get(sn)) {
                            *tail_call_func_idx = Some(num_imports + lt);
                            *tail_call_is_import = false;
                        } else if let Some(&imp_i) = import_map.get(sn) {
                            *tail_call_func_idx = Some(imp_i);
                            *tail_call_is_import = true;
                        } else {
                            unsupported = true;
                        }
                    } else if has_reloc {
                        unsupported = true;
                    } else {
                        let target_pc = k as i32 + *offset_insns;
                        if target_pc < 0 || target_pc >= inst_count {
                            let t_off = (byte_off as isize + (*offset_insns as isize) * 4) as usize;
                            if let Some(&lt) = offset_map.get(&t_off) {
                                *tail_call_func_idx = Some(num_imports + lt);
                                *tail_call_is_import = false;
                            } else {
                                unsupported = true;
                            }
                        }
                    }
                }
                AArch64Inst::BCond { cond, offset_insns } => {
                    let target_pc = k as i32 + *offset_insns;
                    if !is_supported_cond(*cond) || target_pc < 0 || target_pc >= inst_count {
                        unsupported = true;
                    }
                }
                AArch64Inst::Cbz { offset_insns, .. } | AArch64Inst::Tbz { offset_insns, .. } => {
                    let target_pc = k as i32 + *offset_insns;
                    if target_pc < 0 || target_pc >= inst_count {
                        unsupported = true;
                    }
                }
                AArch64Inst::Csel { cond, .. } => {
                    if !is_supported_cond(*cond) {
                        unsupported = true;
                    }
                }
                AArch64Inst::Adrp { page_offset, resolved_page_addr, .. } => {
                    if let Some(r) = reloc {
                        if r.r_type == ARM64_RELOC_PAGE21 {
                            if let Some(addr) = resolve_data_addr(r) {
                                *resolved_page_addr = Some(addr & !0xFFF);
                            } else {
                                unsupported = true;
                            }
                        } else {
                            unsupported = true;
                        }
                    } else {
                        let pc_va = parsed.text_vmaddr + byte_off as u64;
                        let target_page = ((pc_va & !0xFFF) as i64 + *page_offset) as u64;
                        let mut found = None;
                        for &(vm, wa, sz) in sect_map.values() {
                            let s0 = vm & !0xFFF;
                            let s1 = (vm + sz as u64 + 4095) & !0xFFF;
                            if target_page >= s0 && target_page < s1 {
                                found = Some((wa + (target_page - s0) as u32) & !0xFFF);
                                break;
                            }
                        }
                        if found.is_some() {
                            *resolved_page_addr = found;
                        } else {
                            unsupported = true;
                        }
                    }
                }
                AArch64Inst::Adr { byte_offset, resolved_addr, .. } => {
                    let target_va = (parsed.text_vmaddr as i64 + byte_off as i64 + *byte_offset as i64) as u64;
                    let mut found = None;
                    for &(vm, wa, sz) in sect_map.values() {
                        if target_va >= vm && target_va < vm + sz as u64 {
                            found = Some(wa + (target_va - vm) as u32);
                            break;
                        }
                    }
                    if found.is_some() {
                        *resolved_addr = found;
                    } else {
                        unsupported = true;
                    }
                }
                AArch64Inst::AddImm { imm, .. } => {
                    if let Some(r) = reloc {
                        if r.r_type == ARM64_RELOC_PAGEOFF12 {
                            if let Some(addr) = resolve_data_addr(r) {
                                *imm = addr & 0xFFF;
                            } else {
                                unsupported = true;
                            }
                        } else {
                            unsupported = true;
                        }
                    }
                }
                AArch64Inst::LdrImm { offset, .. } | AArch64Inst::StrImm { offset, .. } => {
                    if let Some(r) = reloc {
                        if r.r_type == ARM64_RELOC_PAGEOFF12 {
                            if let Some(addr) = resolve_data_addr(r) {
                                *offset = (addr & 0xFFF) as i32;
                            } else {
                                unsupported = true;
                            }
                        } else {
                            unsupported = true;
                        }
                    }
                }
                _ => {
                    if has_reloc {
                        unsupported = true;
                    }
                }
            }
        }

        if unsupported {
            fallback_symbols.push(cand.export_name.clone());
            all_funcs.push((cand.export_name, Vec::new(), true));
        } else {
            lifted_symbols.push(cand.export_name.clone());
            all_funcs.push((cand.export_name, cand.insts, false));
        }
    }

    let min_bytes = (4 * 65536u32).max(next_data_addr + 131072);
    let memory_pages = (min_bytes + 65535) / 65536;
    let wasm_bytes = emit_lifted_wasm_ex(&all_funcs, &import_names, &data_segments, memory_pages);

    Ok(Arm64LiftReport {
        wasm_bytes,
        lifted_symbols,
        fallback_symbols,
        imported_symbols: import_names,
        objc_class_count,
        objc_selref_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::aarch64::AddrMode;
    use crate::wasm_emit::emit_lifted_wasm;

    fn build_minimal_arm64_macho(sym_name: &str, words: &[u32]) -> Vec<u8> {
        let mut text = Vec::new();
        for &w in words {
            text.extend_from_slice(&w.to_le_bytes());
        }
        let header_sz = 32usize;
        let seg_cmd_sz = 72 + 80;
        let symtab_cmd_sz = 24usize;
        let text_off = header_sz + seg_cmd_sz + symtab_cmd_sz;
        let sym_off = text_off + text.len();
        let str_off = sym_off + 16;
        let mut strtab = vec![0u8];
        let name_strx = strtab.len() as u32;
        strtab.push(b'_');
        strtab.extend_from_slice(sym_name.as_bytes());
        strtab.push(0);

        let mut out = Vec::new();
        // Mach-O 64 header
        out.extend_from_slice(&0xFEED_FACFu32.to_le_bytes());
        out.extend_from_slice(&0x0100_000Cu32.to_le_bytes()); // ARM64
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes()); // MH_OBJECT
        out.extend_from_slice(&2u32.to_le_bytes()); // ncmds = 2
        out.extend_from_slice(&((seg_cmd_sz + symtab_cmd_sz) as u32).to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());

        // LC_SEGMENT_64 (72 + 80 = 152 bytes)
        out.extend_from_slice(&0x19u32.to_le_bytes());
        out.extend_from_slice(&(seg_cmd_sz as u32).to_le_bytes());
        out.extend_from_slice(&[0u8; 16]); // segname
        out.extend_from_slice(&0u64.to_le_bytes()); // vmaddr
        out.extend_from_slice(&(text.len() as u64).to_le_bytes()); // vmsize
        out.extend_from_slice(&(text_off as u64).to_le_bytes()); // fileoff
        out.extend_from_slice(&(text.len() as u64).to_le_bytes()); // filesize
        out.extend_from_slice(&7u32.to_le_bytes());
        out.extend_from_slice(&7u32.to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes()); // nsects = 1
        out.extend_from_slice(&0u32.to_le_bytes());
        // section_64 (__text)
        let mut sect_hdr = [0u8; 80];
        sect_hdr[0..6].copy_from_slice(b"__text");
        sect_hdr[16..22].copy_from_slice(b"__TEXT");
        sect_hdr[40..48].copy_from_slice(&(text.len() as u64).to_le_bytes());
        sect_hdr[48..52].copy_from_slice(&(text_off as u32).to_le_bytes());
        out.extend_from_slice(&sect_hdr);

        // LC_SYMTAB (24 bytes)
        out.extend_from_slice(&0x02u32.to_le_bytes());
        out.extend_from_slice(&24u32.to_le_bytes());
        out.extend_from_slice(&(sym_off as u32).to_le_bytes());
        out.extend_from_slice(&1u32.to_le_bytes()); // nsyms = 1
        out.extend_from_slice(&(str_off as u32).to_le_bytes());
        out.extend_from_slice(&(strtab.len() as u32).to_le_bytes());

        // __text payload
        out.extend_from_slice(&text);
        // nlist_64
        out.extend_from_slice(&name_strx.to_le_bytes());
        out.push(0x0F); // N_SECT | N_EXT
        out.push(1); // sect 1 (__text)
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u64.to_le_bytes()); // n_value = 0
        // strtab
        out.extend_from_slice(&strtab);
        out
    }

    fn wrap_bsd_archive(member_name: &str, data: &[u8]) -> Vec<u8> {
        let mut ar = b"!<arch>\n".to_vec();
        let hdr = format!("{:<16}{:<12}{:<6}{:<6}{:<8}{:<10}`\n", member_name, "0", "0", "0", "100644", data.len());
        ar.extend_from_slice(hdr.as_bytes());
        ar.extend_from_slice(data);
        if data.len() % 2 == 1 {
            ar.push(b'\n');
        }
        ar
    }

    #[test]
    fn decodes_mem_pairs_and_prefetch_hints() {
        assert_eq!(
            decode_aarch64(0xB900_0FE0),
            AArch64Inst::StrImm { rt: 0, rn: 31, offset: 12, bytes: 4, mode: AddrMode::Offset }
        );
        assert_eq!(
            decode_aarch64(0xA901_7BFD),
            AArch64Inst::Stp { rt: 29, rt2: 30, rn: 31, offset: 16, stride: 8, mode: AddrMode::Offset }
        );
        assert_eq!(decode_aarch64(0xF980_0000), AArch64Inst::Nop);
        assert_eq!(decode_aarch64(0xF880_0000), AArch64Inst::Nop);
        assert!(matches!(decode_aarch64(0xB861_0800), AArch64Inst::Unsupported(_)));
        assert_eq!(
            decode_aarch64(0x4B02_0820),
            AArch64Inst::SubReg { rd: 0, rn: 1, rm: 2, shift_kind: 0, shift_amt: 2, is64: false, set_flags: false }
        );
        // Shifted AND supports LSL/LSR/ASR and rejects reserved ROR (shift_kind == 3)
        assert_eq!(
            decode_aarch64(0x0A02_0820),
            AArch64Inst::AndReg { rd: 0, rn: 1, rm: 2, shift_kind: 0, shift_amt: 2, is64: false }
        );
        assert!(matches!(decode_aarch64(0x0AC2_0820), AArch64Inst::Unsupported(_)));
        // UMULH x8, x8, x10
        assert_eq!(
            decode_aarch64(0x9BCA_7D08),
            AArch64Inst::Mulh { rd: 8, rn: 8, rm: 10, signed: false }
        );
    }

    #[test]
    fn emits_valid_wasm_header_and_exports() {
        let wasm = emit_lifted_wasm(&[(
            "add_one".to_string(),
            vec![
                AArch64Inst::AddImm { rd: 0, rn: 0, imm: 1, is64: false, set_flags: false },
                AArch64Inst::Ret,
            ],
        )]);
        assert_eq!(&wasm[0..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
        assert!(wasm.windows(7).any(|w| w == b"add_one"));
        assert!(wasm.windows(11).any(|w| w == b"add_one_i64"));
    }

    #[test]
    fn lifts_branches_loops_and_64bit_ops_without_fallback() {
        // Countdown loop in 64-bit registers:
        //   0: movz x1, #0            -> 0xD2800001
        //   1: cbz  x0, +3 (to pc 4)  -> 0xB4000060
        //   2: add  x1, x1, x0        -> 0x8B000021
        //   3: subs x0, x0, #1        -> 0xF1000400
        //   4: b.ne -2 (to pc 2)      -> 0x54FFFFC1
        //   5: orr  x0, xzr, x1       -> 0xAA0103E0
        //   6: ret                    -> 0xD65F03C0
        let macho = build_minimal_arm64_macho(
            "sum64_loop",
            &[
                0xD280_0001,
                0xB400_00A0, // cbz x0, +5 -> pc 6 (or +4 -> pc 5)
                0x8B00_0021,
                0xF100_0400,
                0x54FF_FFC1,
                0xAA01_03E0,
                0xD65F_03C0,
            ],
        );
        let report = lift_arm64_macho_to_wasm(&macho).expect("loop macho should lift");
        assert!(report.lifted_symbols.iter().any(|s| s == "sum64_loop"));
        assert!(report.fallback_symbols.is_empty());
        assert_eq!(&report.wasm_bytes[0..8], &[0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00]);
        assert!(report.wasm_bytes.windows(10).any(|w| w == b"sum64_loop"));
    }

    #[test]
    fn lifts_bsd_static_archive_members() {
        let obj = build_minimal_arm64_macho(
            "mul64_add",
            &[
                0xD2A0_0022, // movz x2, #1, lsl #16 (65536)
                0x8B02_0000, // add x0, x0, x2
                0xD65F_03C0, // ret
            ],
        );
        let ar = wrap_bsd_archive("math64.o", &obj);
        let report = lift_arm64_macho_to_wasm(&ar).expect("BSD archive should unpack and lift");
        assert_eq!(report.lifted_symbols, vec!["mul64_add".to_string()]);
        assert!(report.fallback_symbols.is_empty());
    }
}
