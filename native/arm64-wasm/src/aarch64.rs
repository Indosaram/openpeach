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
    Mul { rd: u8, rn: u8, rm: u8, ra: u8, is64: bool },
    AndReg { rd: u8, rn: u8, rm: u8, is64: bool },
    OrrReg { rd: u8, rn: u8, rm: u8, is64: bool },
    EorReg { rd: u8, rn: u8, rm: u8, is64: bool },
    Movz { rd: u8, imm16: u16, shift: u8, is64: bool },
    Movk { rd: u8, imm16: u16, shift: u8, is64: bool },
    LdrImm { rt: u8, rn: u8, offset: i32, bytes: u8, signed: bool, mode: AddrMode },
    StrImm { rt: u8, rn: u8, offset: i32, bytes: u8, mode: AddrMode },
    LdrReg { rt: u8, rn: u8, rm: u8, shift: u8, bytes: u8, signed: bool },
    StrReg { rt: u8, rn: u8, rm: u8, shift: u8, bytes: u8 },
    Ldp { rt: u8, rt2: u8, rn: u8, offset: i32, stride: u8, mode: AddrMode },
    Stp { rt: u8, rt2: u8, rn: u8, offset: i32, stride: u8, mode: AddrMode },
    B { offset_insns: i32 },
    Bl { offset_insns: i32 },
    BCond { cond: u8, offset_insns: i32 },
    Cbz { rt: u8, offset_insns: i32, is64: bool, non_zero: bool },
    Ret,
    Nop,
    Unsupported(u32),
}

fn sign_extend(val: u32, bits: u8) -> i32 {
    let shift = 32 - bits;
    ((val << shift) as i32) >> shift
}

pub fn decode_aarch64(word: u32) -> AArch64Inst {
    if word == 0xD503201F {
        return AArch64Inst::Nop;
    }
    if word == 0xD65F03C0 {
        return AArch64Inst::Ret;
    }

    let is64 = (word >> 31) != 0;
    let rd = (word & 0x1F) as u8;
    let rn = ((word >> 5) & 0x1F) as u8;
    let rm = ((word >> 16) & 0x1F) as u8;

    // Unconditional branch B imm26: 000101 imm26
    if (word >> 26) == 0b000101 {
        return AArch64Inst::B { offset_insns: sign_extend(word & 0x03FF_FFFF, 26) };
    }
    // Branch with Link BL imm26: 100101 imm26
    if (word >> 26) == 0b100101 {
        return AArch64Inst::Bl { offset_insns: sign_extend(word & 0x03FF_FFFF, 26) };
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
                let imm7 = sign_extend((word >> 15) & 0x7F, 7);
                let rt2 = ((word >> 10) & 0x1F) as u8;
                let offset = imm7 * (stride as i32);
                return if is_load {
                    AArch64Inst::Ldp { rt: rd, rt2, rn, offset, stride, mode }
                } else {
                    AArch64Inst::Stp { rt: rd, rt2, rn, offset, stride, mode }
                };
            }
        }
    }
    // LDR / STR unsigned offset (8/16/32/64-bit, including LDRSW/LDRSB/LDRSH; PRFM is hint nop)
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
    // LDR / STR unscaled (LDUR/STUR), post-index, and pre-index (PRFUM is hint nop)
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
    // LDR / STR register offset ([Xn, Xm, lsl #shift]; PRFM reg is hint nop; option<1> must be 1)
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
    // Conditional branch B.cond imm19: 01010100 imm19 0 cond
    if (word & 0xFF00_0010) == 0x5400_0000 {
        return AArch64Inst::BCond {
            cond: (word & 0xF) as u8,
            offset_insns: sign_extend((word >> 5) & 0x7FFFF, 19),
        };
    }
    // CBZ / CBNZ
    if (word & 0x7E00_0000) == 0x3400_0000 {
        return AArch64Inst::Cbz {
            rt: rd,
            offset_insns: sign_extend((word >> 5) & 0x7FFFF, 19),
            is64,
            non_zero: ((word >> 24) & 1) != 0,
        };
    }
    // MOVZ / MOVK
    if (word & 0x7F80_0000) == 0x5280_0000 {
        return AArch64Inst::Movz {
            rd,
            imm16: ((word >> 5) & 0xFFFF) as u16,
            shift: (((word >> 21) & 3) * 16) as u8,
            is64,
        };
    }
    if (word & 0x7F80_0000) == 0x7280_0000 {
        return AArch64Inst::Movk {
            rd,
            imm16: ((word >> 5) & 0xFFFF) as u16,
            shift: (((word >> 21) & 3) * 16) as u8,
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
    // ADD / SUB / SUBS shifted register (reject reserved shift_kind == 3 and shift_amt >= 32)
    if (word & 0x7F20_0000) == 0x0B00_0000 {
        let shift_kind = ((word >> 22) & 3) as u8;
        let shift_amt = ((word >> 10) & 0x3F) as u8;
        if shift_kind == 3 || shift_amt >= 32 {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::AddReg { rd, rn, rm, shift_kind, shift_amt, is64 };
    }
    if (word & 0x7F20_0000) == 0x4B00_0000 || (word & 0x7F20_0000) == 0x6B00_0000 {
        let shift_kind = ((word >> 22) & 3) as u8;
        let shift_amt = ((word >> 10) & 0x3F) as u8;
        if shift_kind == 3 || shift_amt >= 32 {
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
    // MADD / MUL (ra == 31 is MUL) + UMADDL / SMADDL (UMULL / SMULL)
    if (word & 0x7FE0_8000) == 0x1B00_0000
        || (word & 0xFFE0_8000) == 0x9BA0_0000
        || (word & 0xFFE0_8000) == 0x9B20_0000
    {
        let ra = ((word >> 10) & 0x1F) as u8;
        return AArch64Inst::Mul { rd, rn, rm, ra, is64 };
    }
    // Logical shifted register: AND (0x0A), ORR/MOV (0x2A), EOR (0x4A) — unshifted only
    if (word & 0x7F20_0000) == 0x0A00_0000 {
        if ((word >> 10) & 0x3F) != 0 {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::AndReg { rd, rn, rm, is64 };
    }
    if (word & 0x7F20_0000) == 0x2A00_0000 {
        if ((word >> 10) & 0x3F) != 0 {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::OrrReg { rd, rn, rm, is64 };
    }
    if (word & 0x7F20_0000) == 0x4A00_0000 {
        if ((word >> 10) & 0x3F) != 0 {
            return AArch64Inst::Unsupported(word);
        }
        return AArch64Inst::EorReg { rd, rn, rm, is64 };
    }

    AArch64Inst::Unsupported(word)
}
