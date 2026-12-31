#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AArch64Inst {
    AddImm { rd: u8, rn: u8, imm: u32, is64: bool },
    SubImm { rd: u8, rn: u8, imm: u32, is64: bool, set_flags: bool },
    AddReg { rd: u8, rn: u8, rm: u8, shift_kind: u8, shift_amt: u8, is64: bool },
    SubReg { rd: u8, rn: u8, rm: u8, is64: bool, set_flags: bool },
    Mul { rd: u8, rn: u8, rm: u8, ra: u8, is64: bool },
    AndReg { rd: u8, rn: u8, rm: u8, is64: bool },
    OrrReg { rd: u8, rn: u8, rm: u8, is64: bool },
    EorReg { rd: u8, rn: u8, rm: u8, is64: bool },
    Movz { rd: u8, imm16: u16, shift: u8, is64: bool },
    Movk { rd: u8, imm16: u16, shift: u8, is64: bool },
    B { offset_insns: i32 },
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
    // ADD / SUB / SUBS immediate
    let op_imm = (word >> 23) & 0xFF;
    if op_imm == 0x22 || op_imm == 0x62 {
        let imm12 = (word >> 10) & 0xFFF;
        let sh = ((word >> 22) & 1) * 12;
        return AArch64Inst::AddImm { rd, rn, imm: imm12 << sh, is64 };
    }
    if op_imm == 0xA2 || op_imm == 0xE2 {
        let imm12 = (word >> 10) & 0xFFF;
        let sh = ((word >> 22) & 1) * 12;
        return AArch64Inst::SubImm { rd, rn, imm: imm12 << sh, is64, set_flags: op_imm == 0xE2 };
    }
    // ADD / SUB / SUBS shifted register
    if (word & 0x7F20_0000) == 0x0B00_0000 {
        return AArch64Inst::AddReg {
            rd,
            rn,
            rm,
            shift_kind: ((word >> 22) & 3) as u8,
            shift_amt: ((word >> 10) & 0x3F) as u8,
            is64,
        };
    }
    if (word & 0x7F20_0000) == 0x4B00_0000 || (word & 0x7F20_0000) == 0x6B00_0000 {
        return AArch64Inst::SubReg {
            rd,
            rn,
            rm,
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
    // Logical shifted register: AND (0x0A), ORR/MOV (0x2A), EOR (0x4A)
    if (word & 0x7F20_0000) == 0x0A00_0000 {
        return AArch64Inst::AndReg { rd, rn, rm, is64 };
    }
    if (word & 0x7F20_0000) == 0x2A00_0000 {
        return AArch64Inst::OrrReg { rd, rn, rm, is64 };
    }
    if (word & 0x7F20_0000) == 0x4A00_0000 {
        return AArch64Inst::EorReg { rd, rn, rm, is64 };
    }

    AArch64Inst::Unsupported(word)
}
