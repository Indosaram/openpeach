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
                | AArch64Inst::BCond { .. }
                | AArch64Inst::Cbz { .. } => false,
                AArch64Inst::Movz { shift, .. } | AArch64Inst::Movk { shift, .. } => shift < 32,
                AArch64Inst::AddReg { shift_kind, shift_amt, .. } => shift_amt == 0 || shift_kind == 0,
                AArch64Inst::AddImm { rd, rn, .. } => rd != 31 && rn != 31,
                AArch64Inst::SubImm { rd, rn, set_flags, .. } => set_flags || (rd != 31 && rn != 31),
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
