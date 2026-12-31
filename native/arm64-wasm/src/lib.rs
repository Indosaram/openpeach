pub mod aarch64;
pub mod macho;
pub mod wasm_emit;

use crate::aarch64::{decode_aarch64, AArch64Inst};
use crate::macho::parse_arm64_macho;
use crate::wasm_emit::emit_lifted_wasm;

#[derive(Debug, Clone)]
pub struct Arm64LiftReport {
    pub wasm_bytes: Vec<u8>,
    pub lifted_symbols: Vec<String>,
    pub fallback_symbols: Vec<String>,
    pub objc_class_count: usize,
    pub objc_selref_count: usize,
}

pub fn lift_arm64_macho_to_wasm(bytes: &[u8]) -> Result<Arm64LiftReport, String> {
    let parsed = parse_arm64_macho(bytes)?;
    let mut lifted_funcs = Vec::new();
    let mut lifted_symbols = Vec::new();
    let mut fallback_symbols = Vec::new();
    let mut used_exports = std::collections::HashSet::from(["memory".to_string()]);

    for (idx, sym) in parsed.symbols.iter().enumerate() {
        let start = sym.offset_in_text;
        let next_off = parsed
            .symbols
            .iter()
            .skip(idx + 1)
            .find(|s| s.offset_in_text > start)
            .map(|s| s.offset_in_text)
            .unwrap_or(parsed.text_bytes.len());
        let end = next_off.min(parsed.text_bytes.len());
        if start >= end || (end - start) % 4 != 0 {
            continue;
        }
        let mut export_name = sym.name.clone();
        if used_exports.contains(&export_name) {
            let mut n = 2usize;
            while used_exports.contains(&format!("{}_{}", sym.name, n)) {
                n += 1;
            }
            export_name = format!("{}_{}", sym.name, n);
        }
        used_exports.insert(export_name.clone());

        let mut insts = Vec::new();
        let mut has_unsupported = false;
        let mut pos = start;
        while pos + 4 <= end {
            let word = u32::from_le_bytes([
                parsed.text_bytes[pos],
                parsed.text_bytes[pos + 1],
                parsed.text_bytes[pos + 2],
                parsed.text_bytes[pos + 3],
            ]);
            let decoded = decode_aarch64(word);
            let supported_in_emitter = match decoded {
                AArch64Inst::Unsupported(_)
                | AArch64Inst::B { .. }
                | AArch64Inst::Bl { .. }
                | AArch64Inst::BCond { .. }
                | AArch64Inst::Cbz { .. } => false,
                AArch64Inst::Movz { shift, .. } | AArch64Inst::Movk { shift, .. } => shift < 32,
                AArch64Inst::AddReg { shift_kind, shift_amt, .. } => {
                    shift_amt == 0 || (shift_kind == 0 && shift_amt < 32)
                }
                AArch64Inst::SubReg { shift_kind, shift_amt, .. } => {
                    shift_amt == 0 || (shift_kind <= 2 && shift_amt < 32)
                }
                _ => true,
            };
            if !supported_in_emitter {
                has_unsupported = true;
            }
            insts.push(decoded);
            pos += 4;
        }
        if has_unsupported {
            fallback_symbols.push(export_name);
        } else {
            lifted_symbols.push(export_name.clone());
            lifted_funcs.push((export_name, insts));
        }
    }

    let wasm_bytes = emit_lifted_wasm(&lifted_funcs);
    Ok(Arm64LiftReport {
        wasm_bytes,
        lifted_symbols,
        fallback_symbols,
        objc_class_count: parsed.objc_class_count,
        objc_selref_count: parsed.objc_selref_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::aarch64::AddrMode;

    #[test]
    fn decodes_mem_pairs_and_prefetch_hints() {
        // str w0, [sp, #12]
        assert_eq!(
            decode_aarch64(0xB900_0FE0),
            AArch64Inst::StrImm { rt: 0, rn: 31, offset: 12, bytes: 4, mode: AddrMode::Offset }
        );
        // stp x29, x30, [sp, #16]
        assert_eq!(
            decode_aarch64(0xA901_7BFD),
            AArch64Inst::Stp { rt: 29, rt2: 30, rn: 31, offset: 16, stride: 8, mode: AddrMode::Offset }
        );
        // PRFM / PRFUM prefetch hints must decode as Nop
        assert_eq!(decode_aarch64(0xF980_0000), AArch64Inst::Nop);
        assert_eq!(decode_aarch64(0xF880_0000), AArch64Inst::Nop);
        // Unallocated LDR (register) option<1> == 0 must decode as Unsupported
        assert!(matches!(decode_aarch64(0xB861_0800), AArch64Inst::Unsupported(_)));
        // Shifted SUB preserves shift_kind & shift_amt; shifted AND is rejected
        assert_eq!(
            decode_aarch64(0x4B02_0820),
            AArch64Inst::SubReg { rd: 0, rn: 1, rm: 2, shift_kind: 0, shift_amt: 2, is64: false, set_flags: false }
        );
        assert!(matches!(decode_aarch64(0x0A02_0820), AArch64Inst::Unsupported(_)));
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
    }
}
