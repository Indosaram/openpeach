#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddrMode {
    Offset,
    PreIndex,
    PostIndex,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AArch64Inst {
    AddImm { rd: u8, rn: u8, imm: u32, is64: bool, set_flags: bool },
    SubImm { rd: u8, rn: u8, imm: u32, is64: bool, set_flags: bool },
    AddReg { rd: u8, rn: u8, rm: u8, shift_kind: u8, shift_amt: u8, is64: bool },
    SubReg { rd: u8, rn: u8, rm: u8, shift_kind: u8, shift_amt: u8, is64: bool, set_flags: bool },
    AddExt { rd: u8, rn: u8, rm: u8, option: u8, shift_amt: u8, is64: bool, is_sub: bool, set_flags: bool },
    Mul { rd: u8, rn: u8, rm: u8, ra: u8, sub: bool, is64: bool, widen_signed: Option<bool> },
    Mulh { rd: u8, rn: u8, rm: u8, signed: bool },
    Div { rd: u8, rn: u8, rm: u8, signed: bool, is64: bool },
    AndReg { rd: u8, rn: u8, rm: u8, shift_kind: u8, shift_amt: u8, is64: bool },
    OrrReg { rd: u8, rn: u8, rm: u8, shift_kind: u8, shift_amt: u8, is64: bool },
    EorReg { rd: u8, rn: u8, rm: u8, shift_kind: u8, shift_amt: u8, is64: bool },
    AndImm { rd: u8, rn: u8, imm: u64, is64: bool },
    OrrImm { rd: u8, rn: u8, imm: u64, is64: bool },
    EorImm { rd: u8, rn: u8, imm: u64, is64: bool },
    Movz { rd: u8, imm16: u16, shift: u8, is64: bool },
    Movn { rd: u8, imm16: u16, shift: u8, is64: bool },
    Movk { rd: u8, imm16: u16, shift: u8, is64: bool },
    Adrp { rd: u8, page_offset: i64, resolved_page_addr: Option<u32> },
    Adr { rd: u8, byte_offset: i32, resolved_addr: Option<u32> },
    Extend { rd: u8, rn: u8, from_bits: u8, signed: bool, is64: bool },
    LslImm { rd: u8, rn: u8, shift: u8, is64: bool },
    LsrImm { rd: u8, rn: u8, shift: u8, is64: bool },
    AsrImm { rd: u8, rn: u8, shift: u8, is64: bool },
    Extr { rd: u8, rn: u8, rm: u8, lsb: u8, is64: bool },
    Csel { rd: u8, rn: u8, rm: u8, cond: u8, inc: bool, is64: bool },
    LdrImm { rt: u8, rn: u8, offset: i32, bytes: u8, signed: bool, mode: AddrMode },
    StrImm { rt: u8, rn: u8, offset: i32, bytes: u8, mode: AddrMode },
    LdrReg { rt: u8, rn: u8, rm: u8, shift: u8, bytes: u8, signed: bool },
    StrReg { rt: u8, rn: u8, rm: u8, shift: u8, bytes: u8 },
    Ldp { rt: u8, rt2: u8, rn: u8, offset: i32, stride: u8, signed: bool, mode: AddrMode },
    Stp { rt: u8, rt2: u8, rn: u8, offset: i32, stride: u8, mode: AddrMode },
    B { offset_insns: i32, tail_call_func_idx: Option<u32>, tail_call_is_import: bool },
    Bl { offset_insns: i32, target_func_idx: Option<u32>, target_is_import: bool },
    BCond { cond: u8, offset_insns: i32 },
    Cbz { rt: u8, offset_insns: i32, is64: bool, non_zero: bool },
    Tbz { rt: u8, bit: u8, offset_insns: i32, non_zero: bool },
    Ret,
    Nop,
    Unsupported(u32),
}

fn sign_extend(val: u32, bits: u8) -> i32 {
    let shift = 32 - bits;
    ((val << shift) as i32) >> shift
}

fn decode_bitmask_imm(n_bit: u32, immr: u32, imms: u32, is64: bool) -> Option<u64> {
    if !is64 && n_bit != 0 {
        return None;
    }
    let comb = (n_bit << 6) | ((!imms) & 0x3F);
    let mut len = 0u32;
    for b in (1..=6).rev() {
        if ((comb >> b) & 1) != 0 {
            len = b;
            break;
        }
    }
    if len < 1 {
        return None;
    }
    let esize = 1u32 << len;
    if !is64 && esize > 32 {
        return None;
    }
    let levels = esize - 1;
    let s = imms & levels;
    let r = immr & levels;
    if s == levels {
        return None;
    }
    let mask_e: u64 = if esize == 64 { u64::MAX } else { (1u64 << esize) - 1 };
    let mut welem: u64 = if s + 1 == 64 { u64::MAX } else { (1u64 << (s + 1)) - 1 };
    if r > 0 {
        welem = ((welem >> r) | (welem << (esize - r))) & mask_e;
    }
    let total_bits = if is64 { 64 } else { 32 };
    let mut result = 0u64;
    let mut i = 0u32;
    while i < total_bits {
        result |= welem << i;
        i += esize;
    }
    if is64 {
        Some(result)
    } else {
        Some(result & 0xFFFF_FFFF)
    }
}

pub fn is_supported_cond(cond: u8) -> bool {
    matches!(cond & 0xF, 0x0 | 0x1 | 0x2 | 0x3 | 0x8 | 0x9 | 0xA | 0xB | 0xC | 0xD)
}

pub fn decode_aarch64(word: u32) -> AArch64Inst {
    if word == 0xD503_201F {
        return AArch64Inst::Nop;
    }
    if word == 0xD65F_03C0 {
        return AArch64Inst::Ret;
    }

    let is64 = (word >> 31) != 0;
    let rd = (word & 0x1F) as u8;
    let rn = ((word >> 5) & 0x1F) as u8;
    let rm = ((word >> 16) & 0x1F) as u8;

    // Unconditional branch B imm26
    if (word >> 26) == 0b000101 {
        return AArch64Inst::B {
            offset_insns: sign_extend(word & 0x03FF_FFFF, 26),
            tail_call_func_idx: None,
            tail_call_is_import: false,
        };
    }
    // Branch with Link BL imm26
    if (word >> 26) == 0b100101 {
        return AArch64Inst::Bl {
            offset_insns: sign_extend(word & 0x03FF_FFFF, 26),
            target_func_idx: None,
            target_is_import: false,
        };
    }
    // ADRP / ADR PC-relative addressing
    if (word & 0x1F00_0000) == 0x1000_0000 {
        let immlo = (word >> 29) & 3;
        let immhi = (word >> 5) & 0x7_FFFF;
        let imm21 = sign_extend((immhi << 2) | immlo, 21);
        return if is64 {
            AArch64Inst::Adrp {
                rd,
                page_offset: (imm21 as i64) * 4096,
                resolved_page_addr: None,
            }
        } else {
            AArch64Inst::Adr {
                rd,
                byte_offset: imm21,
                resolved_addr: None,
            }
        };
    }
    // LDP / STP (signed offset, pre-index, post-index)
    if ((word >> 26) & 0xF) == 0b1010 {
        let opc = (word >> 30) & 3;
        let mode_bits = (word >> 23) & 7;
        let is_load = ((word >> 22) & 1) != 0;
        let mode = match mode_bits {
            0b001 => Some(AddrMode::PostIndex),
            0b010 => Some(AddrMode::Offset),
            0b011 => Some(AddrMode::PreIndex),
            _ => None,
        };
        if let Some(mode) = mode {
            if opc == 0 || opc == 2 || (opc == 1 && is_load) {
                let stride: u8 = if opc == 2 { 8 } else { 4 };
                let signed = opc == 1 && is_load;
                let imm7 = sign_extend((word >> 15) & 0x7F, 7);
                let rt2 = ((word >> 10) & 0x1F) as u8;
                let offset = imm7 * (stride as i32);
                return if is_load {
                    AArch64Inst::Ldp { rt: rd, rt2, rn, offset, stride, signed, mode }
                } else {
                    AArch64Inst::Stp { rt: rd, rt2, rn, offset, stride, mode }
                };
            }
        }
    }
    // LDR / STR unsigned offset
    if ((word >> 24) & 0x3F) == 0b111001 {
        let size = ((word >> 30) & 3) as u8;
        let opc = (word >> 22) & 3;
        let imm12 = ((word >> 10) & 0xFFF) as i32;
        let bytes = 1u8 << size;
        let offset = imm12 * (bytes as i32);
        if opc == 0 {
            return AArch64Inst::StrImm { rt: rd, rn, offset, bytes, mode: AddrMode::Offset };
        }
        if opc == 1 {
            return AArch64Inst::LdrImm { rt: rd, rn, offset, bytes, signed: false, mode: AddrMode::Offset };
        }
        if opc == 2 && size == 3 {
            return AArch64Inst::Nop;
        }
        if (opc == 2 && size < 3) || (opc == 3 && size < 2) {
            return AArch64Inst::LdrImm { rt: rd, rn, offset, bytes, signed: true, mode: AddrMode::Offset };
        }
    }
    // LDR / STR unscaled, post-index, pre-index
    if ((word >> 24) & 0x3F) == 0b111000 && ((word >> 21) & 1) == 0 {
        let mode = match (word >> 10) & 3 {
            0b00 => Some(AddrMode::Offset),
            0b01 => Some(AddrMode::PostIndex),
            0b11 => Some(AddrMode::PreIndex),
            _ => None,
        };
        if let Some(mode) = mode {
            let size = ((word >> 30) & 3) as u8;
            let opc = (word >> 22) & 3;
            let imm9 = sign_extend((word >> 12) & 0x1FF, 9);
            let bytes = 1u8 << size;
            if opc == 0 {
                return AArch64Inst::StrImm { rt: rd, rn, offset: imm9, bytes, mode };
            }
            if opc == 1 {
                return AArch64Inst::LdrImm { rt: rd, rn, offset: imm9, bytes, signed: false, mode };
            }
            if opc == 2 && size == 3 && mode == AddrMode::Offset {
                return AArch64Inst::Nop;
            }
            if (opc == 2 && size < 3) || (opc == 3 && size < 2) {
                return AArch64Inst::LdrImm { rt: rd, rn, offset: imm9, bytes, signed: true, mode };
            }
        }
    }
    // LDR / STR register offset
    if ((word >> 24) & 0x3F) == 0b111000
        && ((word >> 21) & 1) == 1
        && ((word >> 10) & 3) == 0b10
        && ((word >> 14) & 1) == 1
    {
        let size = ((word >> 30) & 3) as u8;
        let opc = (word >> 22) & 3;
        let s_bit = (word >> 12) & 1;
        let bytes = 1u8 << size;
        let shift = if s_bit != 0 { size } else { 0 };
        if opc == 0 {
            return AArch64Inst::StrReg { rt: rd, rn, rm, shift, bytes };
        }
        if opc == 1 {
            return AArch64Inst::LdrReg { rt: rd, rn, rm, shift, bytes, signed: false };
        }
        if opc == 2 && size == 3 {
            return AArch64Inst::Nop;
        }
        if (opc == 2 && size < 3) || (opc == 3 && size < 2) {
            return AArch64Inst::LdrReg { rt: rd, rn, rm, shift, bytes, signed: true };
        }
    }
    // B.cond imm19
    if (word & 0xFF00_0010) == 0x5400_0000 {
        return AArch64Inst::BCond {
            cond: (word & 0xF) as u8,
            offset_insns: sign_extend((word >> 5) & 0x7_FFFF, 19),
        };
    }
    // CBZ / CBNZ
    if (word & 0x7E00_0000) == 0x3400_0000 {
        return AArch64Inst::Cbz {
            rt: rd,
            offset_insns: sign_extend((word >> 5) & 0x7_FFFF, 19),
            is64,
            non_zero: ((word >> 24) & 1) != 0,
        };
    }
    // TBZ / TBNZ
    if (word & 0x7E00_0000) == 0x3600_0000 {
        let bit = ((((word >> 31) & 1) << 5) | ((word >> 19) & 0x1F)) as u8;
        return AArch64Inst::Tbz {
            rt: rd,
            bit,
            offset_insns: sign_extend((word >> 5) & 0x3FFF, 14),
            non_zero: ((word >> 24) & 1) != 0,
        };
    }
    // MOVZ / MOVN / MOVK
    if (word & 0x7F80_0000) == 0x5280_0000 {
        let hw = ((word >> 21) & 3) as u8;
        if !is64 && hw >= 2 {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::Movz {
            rd,
            imm16: ((word >> 5) & 0xFFFF) as u16,
            shift: hw * 16,
            is64,
        };
    }
    if (word & 0x7F80_0000) == 0x1280_0000 {
        let hw = ((word >> 21) & 3) as u8;
        if !is64 && hw >= 2 {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::Movn {
            rd,
            imm16: ((word >> 5) & 0xFFFF) as u16,
            shift: hw * 16,
            is64,
        };
    }
    if (word & 0x7F80_0000) == 0x7280_0000 {
        let hw = ((word >> 21) & 3) as u8;
        if !is64 && hw >= 2 {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::Movk {
            rd,
            imm16: ((word >> 5) & 0xFFFF) as u16,
            shift: hw * 16,
            is64,
        };
    }
    // ADD / ADDS / SUB / SUBS immediate
    let op_imm = (word >> 23) & 0xFF;
    if op_imm == 0x22 || op_imm == 0x62 {
        let imm12 = (word >> 10) & 0xFFF;
        let sh = ((word >> 22) & 1) * 12;
        return AArch64Inst::AddImm { rd, rn, imm: imm12 << sh, is64, set_flags: op_imm == 0x62 };
    }
    if op_imm == 0xA2 || op_imm == 0xE2 {
        let imm12 = (word >> 10) & 0xFFF;
        let sh = ((word >> 22) & 1) * 12;
        return AArch64Inst::SubImm { rd, rn, imm: imm12 << sh, is64, set_flags: op_imm == 0xE2 };
    }
    // ADD / ADDS / SUB / SUBS extended register
    if (word & 0x1FE0_0000) == 0x0B20_0000 {
        let is_sub = ((word >> 30) & 1) != 0;
        let set_flags = ((word >> 29) & 1) != 0;
        let option = ((word >> 13) & 7) as u8;
        let shift_amt = ((word >> 10) & 7) as u8;
        if shift_amt > 4 {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::AddExt { rd, rn, rm, option, shift_amt, is64, is_sub, set_flags };
    }
    // ADD / SUB / SUBS shifted register
    let max_shift: u8 = if is64 { 64 } else { 32 };
    if (word & 0x7F20_0000) == 0x0B00_0000 {
        let shift_kind = ((word >> 22) & 3) as u8;
        let shift_amt = ((word >> 10) & 0x3F) as u8;
        if shift_kind == 3 || shift_amt >= max_shift {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::AddReg { rd, rn, rm, shift_kind, shift_amt, is64 };
    }
    if (word & 0x7F20_0000) == 0x4B00_0000 || (word & 0x7F20_0000) == 0x6B00_0000 {
        let shift_kind = ((word >> 22) & 3) as u8;
        let shift_amt = ((word >> 10) & 0x3F) as u8;
        if shift_kind == 3 || shift_amt >= max_shift {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::SubReg {
            rd,
            rn,
            rm,
            shift_kind,
            shift_amt,
            is64,
            set_flags: ((word >> 29) & 1) != 0,
        };
    }
    // MADD / MSUB / SMADDL / SMSUBL / UMADDL / UMSUBL
    if (word & 0x7FE0_0000) == 0x1B00_0000 {
        let ra = ((word >> 10) & 0x1F) as u8;
        let sub = ((word >> 15) & 1) != 0;
        return AArch64Inst::Mul { rd, rn, rm, ra, sub, is64, widen_signed: None };
    }
    if (word & 0xFFE0_0000) == 0x9B20_0000 {
        let ra = ((word >> 10) & 0x1F) as u8;
        let sub = ((word >> 15) & 1) != 0;
        return AArch64Inst::Mul { rd, rn, rm, ra, sub, is64: true, widen_signed: Some(true) };
    }
    if (word & 0xFFE0_0000) == 0x9BA0_0000 {
        let ra = ((word >> 10) & 0x1F) as u8;
        let sub = ((word >> 15) & 1) != 0;
        return AArch64Inst::Mul { rd, rn, rm, ra, sub, is64: true, widen_signed: Some(false) };
    }
    // UMULH / SMULH
    if (word & 0xFFE0_FC00) == 0x9BC0_7C00 {
        return AArch64Inst::Mulh { rd, rn, rm, signed: false };
    }
    if (word & 0xFFE0_FC00) == 0x9B40_7C00 {
        return AArch64Inst::Mulh { rd, rn, rm, signed: true };
    }
    // UDIV / SDIV
    if (word & 0x7FE0_FC00) == 0x1AC0_0800 {
        return AArch64Inst::Div { rd, rn, rm, signed: ((word >> 10) & 1) != 0, is64 };
    }
    // CSEL / CSINC
    if (word & 0x7FE0_0800) == 0x1A80_0000 {
        return AArch64Inst::Csel {
            rd,
            rn,
            rm,
            cond: ((word >> 12) & 0xF) as u8,
            inc: ((word >> 10) & 1) != 0,
            is64,
        };
    }
    // Logical shifted register: AND / ORR / EOR (LSL/LSR/ASR; reject reserved ROR shift_kind == 3)
    if (word & 0x1F20_0000) == 0x0A00_0000 {
        let opc = (word >> 29) & 3;
        let shift_kind = ((word >> 22) & 3) as u8;
        let shift_amt = ((word >> 10) & 0x3F) as u8;
        if shift_kind == 3 || shift_amt >= max_shift {
            return AArch64Inst::Unsupported(word);
        }
        match opc {
            0 => return AArch64Inst::AndReg { rd, rn, rm, shift_kind, shift_amt, is64 },
            1 => return AArch64Inst::OrrReg { rd, rn, rm, shift_kind, shift_amt, is64 },
            2 => return AArch64Inst::EorReg { rd, rn, rm, shift_kind, shift_amt, is64 },
            _ => {}
        }
    }
    // Logical immediate: AND / ORR / EOR
    if (word & 0x1F80_0000) == 0x1200_0000 {
        let n_bit = (word >> 22) & 1;
        let opc = (word >> 29) & 3;
        let immr = (word >> 16) & 0x3F;
        let imms = (word >> 10) & 0x3F;
        if let Some(imm) = decode_bitmask_imm(n_bit, immr, imms, is64) {
            match opc {
                0 => return AArch64Inst::AndImm { rd, rn, imm, is64 },
                1 => return AArch64Inst::OrrImm { rd, rn, imm, is64 },
                2 => return AArch64Inst::EorImm { rd, rn, imm, is64 },
                _ => {}
            }
        }
    }
    // UBFM (LSL / LSR / UXTB / UXTH)
    if (word & 0x7F80_0000) == 0x5300_0000 {
        let n_bit = ((word >> 22) & 1) != 0;
        let immr = ((word >> 16) & 0x3F) as u8;
        let imms = ((word >> 10) & 0x3F) as u8;
        let max_s = if is64 { 63 } else { 31 };
        if n_bit != is64 || immr > max_s || imms > max_s {
            return AArch64Inst::Unsupported(word);
        }
        if imms == max_s {
            return AArch64Inst::LsrImm { rd, rn, shift: immr, is64 };
        }
        if imms + 1 == immr {
            let shift = ((max_s + 1) - immr) & max_s;
            return AArch64Inst::LslImm { rd, rn, shift, is64 };
        }
        if immr == 0 && matches!(imms, 7 | 15 | 31) && (is64 || imms < 31) {
            return AArch64Inst::Extend { rd, rn, from_bits: imms + 1, signed: false, is64 };
        }
    }
    // SBFM (ASR / SXTB / SXTH / SXTW)
    if (word & 0x7F80_0000) == 0x1300_0000 {
        let n_bit = ((word >> 22) & 1) != 0;
        let immr = ((word >> 16) & 0x3F) as u8;
        let imms = ((word >> 10) & 0x3F) as u8;
        let max_s = if is64 { 63 } else { 31 };
        if n_bit != is64 || immr > max_s || imms > max_s {
            return AArch64Inst::Unsupported(word);
        }
        if imms == max_s {
            return AArch64Inst::AsrImm { rd, rn, shift: immr, is64 };
        }
        if immr == 0 && matches!(imms, 7 | 15 | 31) {
            return AArch64Inst::Extend { rd, rn, from_bits: imms + 1, signed: true, is64 };
        }
    }

    // EXTR (Extract register / ROR immediate)
    if (word & 0xFFE0_0000) == 0x93C0_0000 || (word & 0xFFE0_0000) == 0x1380_0000 {
        let lsb = ((word >> 10) & 0x3F) as u8;
        if is64 || lsb < 32 {
            return AArch64Inst::Extr { rd, rn, rm, lsb, is64 };
        }
    }

    AArch64Inst::Unsupported(word)
}
