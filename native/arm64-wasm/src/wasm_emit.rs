use crate::aarch64::{AArch64Inst, AddrMode};
use std::collections::HashSet;

// Internal i64 core local layout (params 0..3 = i64 x0..x3):
//   0..30  : i64 x0..x30
//   31     : i64 xzr dummy
//   32     : i64 LOCAL_LHS
//   33     : i64 LOCAL_RHS
//   34..36 : i64 LOCAL_TMP64_A/B/C
//   37     : i32 LOCAL_PC
//   38     : i32 LOCAL_SP
//   39     : i32 LOCAL_TMP32
//   40     : i32 LOCAL_ENTRY_SP
//   41     : i32 LOCAL_FLAGS_IS64
//   42     : i32 LOCAL_FLAGS_IS_ADD
const LOCAL_LHS: u8 = 32;
const LOCAL_RHS: u8 = 33;
const LOCAL_TMP64_A: u8 = 34;
const LOCAL_TMP64_B: u8 = 35;
const LOCAL_TMP64_C: u8 = 36;
const LOCAL_PC: u8 = 37;
const LOCAL_SP: u8 = 38;
const LOCAL_TMP32: u8 = 39;
const LOCAL_ENTRY_SP: u8 = 40;
const LOCAL_FLAGS_IS64: u8 = 41;
const LOCAL_FLAGS_IS_ADD: u8 = 42;

#[derive(Debug, Clone)]
pub struct WasmDataSegment {
    pub wasm_addr: u32,
    pub bytes: Vec<u8>,
}

fn push_uleb(out: &mut Vec<u8>, mut v: u32) {
    loop {
        let mut b = (v & 0x7F) as u8;
        v >>= 7;
        if v != 0 {
            b |= 0x80;
        }
        out.push(b);
        if v == 0 {
            break;
        }
    }
}

fn push_sleb(out: &mut Vec<u8>, mut v: i32) {
    loop {
        let byte = (v & 0x7F) as u8;
        v >>= 7;
        let done = (v == 0 && (byte & 0x40) == 0) || (v == -1 && (byte & 0x40) != 0);
        out.push(if done { byte } else { byte | 0x80 });
        if done {
            break;
        }
    }
}

fn push_sleb64(out: &mut Vec<u8>, mut v: i64) {
    loop {
        let byte = (v & 0x7F) as u8;
        v >>= 7;
        let done = (v == 0 && (byte & 0x40) == 0) || (v == -1 && (byte & 0x40) != 0);
        out.push(if done { byte } else { byte | 0x80 });
        if done {
            break;
        }
    }
}

fn section(id: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![id];
    push_uleb(&mut out, body.len() as u32);
    out.extend_from_slice(body);
    out
}

fn emit_get64(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.extend_from_slice(&[0x42, 0x00]);
    } else {
        b.push(0x20);
        push_uleb(b, reg as u32);
    }
}

fn emit_get32(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.extend_from_slice(&[0x41, 0x00]);
    } else {
        b.push(0x20);
        push_uleb(b, reg as u32);
        b.push(0xA7); // i32.wrap_i64
    }
}

fn emit_set64(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.push(0x1A);
    } else {
        b.push(0x21);
        push_uleb(b, reg as u32);
    }
}

fn emit_set_from32(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.push(0x1A);
    } else {
        b.push(0xAD); // i64.extend_i32_u
        b.push(0x21);
        push_uleb(b, reg as u32);
    }
}

fn emit_get_addr32(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.extend_from_slice(&[0x20, LOCAL_SP]);
    } else {
        b.push(0x20);
        push_uleb(b, reg as u32);
        b.push(0xA7);
    }
}

fn emit_set_addr32(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.extend_from_slice(&[0x21, LOCAL_SP]);
    } else {
        b.push(0xAD);
        b.push(0x21);
        push_uleb(b, reg as u32);
    }
}

fn emit_get_or_sp64(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.extend_from_slice(&[0x20, LOCAL_SP, 0xAD]);
    } else {
        b.push(0x20);
        push_uleb(b, reg as u32);
    }
}

fn emit_set_or_sp64(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.extend_from_slice(&[0xA7, 0x21, LOCAL_SP]);
    } else {
        b.push(0x21);
        push_uleb(b, reg as u32);
    }
}

fn emit_wasm_load64(b: &mut Vec<u8>, bytes: u8, signed: bool) {
    match bytes {
        1 => b.extend_from_slice(&[if signed { 0x30 } else { 0x31 }, 0x00, 0x00]),
        2 => b.extend_from_slice(&[if signed { 0x32 } else { 0x33 }, 0x00, 0x00]),
        4 => b.extend_from_slice(&[if signed { 0x34 } else { 0x35 }, 0x00, 0x00]),
        _ => b.extend_from_slice(&[0x29, 0x00, 0x00]),
    }
}

fn emit_wasm_store64(b: &mut Vec<u8>, bytes: u8) {
    match bytes {
        1 => b.extend_from_slice(&[0x3C, 0x00, 0x00]),
        2 => b.extend_from_slice(&[0x3D, 0x00, 0x00]),
        4 => b.extend_from_slice(&[0x3E, 0x00, 0x00]),
        _ => b.extend_from_slice(&[0x37, 0x00, 0x00]),
    }
}

fn emit_add_nv_xor64(b: &mut Vec<u8>) {
    // res ^ ((lhs ^ res) & (rhs ^ res)) — sign bit equals (N ^ V) for addition.
    b.extend_from_slice(&[
        0x20, LOCAL_TMP64_A,
        0x20, LOCAL_LHS, 0x20, LOCAL_TMP64_A, 0x85,
        0x20, LOCAL_RHS, 0x20, LOCAL_TMP64_A, 0x85,
        0x83,
        0x85,
    ]);
}

fn emit_add_nv_xor32(b: &mut Vec<u8>) {
    // res32 ^ ((lhs32 ^ res32) & (rhs32 ^ res32)) — sign bit equals (N ^ V) for 32-bit addition.
    b.extend_from_slice(&[
        0x20, LOCAL_TMP32,
        0x20, LOCAL_LHS, 0xA7, 0x20, LOCAL_TMP32, 0x73,
        0x20, LOCAL_RHS, 0xA7, 0x20, LOCAL_TMP32, 0x73,
        0x71,
        0x73,
    ]);
}

fn emit_cond_check(b: &mut Vec<u8>, cond: u8) {
    let cc = cond & 0xF;
    b.extend_from_slice(&[0x20, LOCAL_FLAGS_IS_ADD, 0x04, 0x7F]); // if (flags_is_add) -> i32
    b.extend_from_slice(&[0x20, LOCAL_FLAGS_IS64, 0x04, 0x7F]); // if (flags_is64) -> i32
    b.extend_from_slice(&[0x20, LOCAL_LHS, 0x20, LOCAL_RHS, 0x7C, 0x21, LOCAL_TMP64_A]);
    match cc {
        0x0 => b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0x50]),
        0x1 => b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0x42, 0x00, 0x52]),
        0x2 => b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0x20, LOCAL_LHS, 0x54]),
        0x3 => b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0x20, LOCAL_LHS, 0x5A]),
        0x8 => b.extend_from_slice(&[
            0x20, LOCAL_TMP64_A, 0x20, LOCAL_LHS, 0x54,
            0x20, LOCAL_TMP64_A, 0x42, 0x00, 0x52, 0x71,
        ]),
        0x9 => b.extend_from_slice(&[
            0x20, LOCAL_TMP64_A, 0x20, LOCAL_LHS, 0x5A,
            0x20, LOCAL_TMP64_A, 0x50, 0x72,
        ]),
        0xA => {
            emit_add_nv_xor64(b);
            b.extend_from_slice(&[0x42, 0x00, 0x59]);
        }
        0xB => {
            emit_add_nv_xor64(b);
            b.extend_from_slice(&[0x42, 0x00, 0x53]);
        }
        0xC => {
            b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0x42, 0x00, 0x52]);
            emit_add_nv_xor64(b);
            b.extend_from_slice(&[0x42, 0x00, 0x59, 0x71]);
        }
        0xD => {
            b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0x50]);
            emit_add_nv_xor64(b);
            b.extend_from_slice(&[0x42, 0x00, 0x53, 0x72]);
        }
        _ => b.push(0x00),
    }
    b.push(0x05); // else (32-bit ADDS)
    b.extend_from_slice(&[0x20, LOCAL_LHS, 0xA7, 0x20, LOCAL_RHS, 0xA7, 0x6A, 0x21, LOCAL_TMP32]);
    match cc {
        0x0 => b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x45]),
        0x1 => b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x41, 0x00, 0x47]),
        0x2 => b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x20, LOCAL_LHS, 0xA7, 0x49]),
        0x3 => b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x20, LOCAL_LHS, 0xA7, 0x4F]),
        0x8 => b.extend_from_slice(&[
            0x20, LOCAL_TMP32, 0x20, LOCAL_LHS, 0xA7, 0x49,
            0x20, LOCAL_TMP32, 0x41, 0x00, 0x47, 0x71,
        ]),
        0x9 => b.extend_from_slice(&[
            0x20, LOCAL_TMP32, 0x20, LOCAL_LHS, 0xA7, 0x4F,
            0x20, LOCAL_TMP32, 0x45, 0x72,
        ]),
        0xA => {
            emit_add_nv_xor32(b);
            b.extend_from_slice(&[0x41, 0x00, 0x4E]);
        }
        0xB => {
            emit_add_nv_xor32(b);
            b.extend_from_slice(&[0x41, 0x00, 0x48]);
        }
        0xC => {
            b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x41, 0x00, 0x47]);
            emit_add_nv_xor32(b);
            b.extend_from_slice(&[0x41, 0x00, 0x4E, 0x71]);
        }
        0xD => {
            b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x45]);
            emit_add_nv_xor32(b);
            b.extend_from_slice(&[0x41, 0x00, 0x48, 0x72]);
        }
        _ => b.push(0x00),
    }
    b.push(0x0B); // end if (flags_is64)
    b.push(0x05); // else (SUBS)
    b.extend_from_slice(&[0x20, LOCAL_FLAGS_IS64, 0x04, 0x7F]); // if (result i32)
    b.extend_from_slice(&[0x20, LOCAL_LHS, 0x20, LOCAL_RHS]);
    b.push(match cc {
        0x0 => 0x51, // i64.eq
        0x1 => 0x52, // i64.ne
        0x2 => 0x5A, // i64.ge_u
        0x3 => 0x54, // i64.lt_u
        0x8 => 0x56, // i64.gt_u
        0x9 => 0x58, // i64.le_u
        0xA => 0x59, // i64.ge_s
        0xB => 0x53, // i64.lt_s
        0xC => 0x55, // i64.gt_s
        0xD => 0x57, // i64.le_s
        _ => 0x00,
    });
    b.push(0x05); // else
    b.extend_from_slice(&[0x20, LOCAL_LHS, 0xA7, 0x20, LOCAL_RHS, 0xA7]);
    b.push(match cc {
        0x0 => 0x46, // i32.eq
        0x1 => 0x47, // i32.ne
        0x2 => 0x4F, // i32.ge_u
        0x3 => 0x49, // i32.lt_u
        0x8 => 0x4B, // i32.gt_u
        0x9 => 0x4D, // i32.le_u
        0xA => 0x4E, // i32.ge_s
        0xB => 0x48, // i32.lt_s
        0xC => 0x4A, // i32.gt_s
        0xD => 0x4C, // i32.le_s
        _ => 0x00,
    });
    b.push(0x0B); // end if (flags_is64)
    b.push(0x0B); // end if (flags_is_add)
}

fn emit_single_inst(b: &mut Vec<u8>, inst: &AArch64Inst, pc: i32, use_dispatcher: bool) {
    let set_next_pc = |buf: &mut Vec<u8>, next_pc: i32| {
        if !use_dispatcher {
            return;
        }
        buf.push(0x41);
        push_sleb(buf, next_pc);
        buf.extend_from_slice(&[0x21, LOCAL_PC]);
    };

    match *inst {
        AArch64Inst::Nop => set_next_pc(b, pc + 1),
        AArch64Inst::Ret => {
            b.extend_from_slice(&[0x20, LOCAL_ENTRY_SP, 0x24, 0x00]);
            emit_get64(b, 0);
            b.push(0x0F);
        }
        AArch64Inst::Movz { rd, imm16, shift, is64 } => {
            let val = if shift < 64 { (imm16 as u64) << shift } else { 0 };
            let masked = if is64 { val } else { val & 0xFFFF_FFFF };
            b.push(0x42);
            push_sleb64(b, masked as i64);
            emit_set64(b, rd);
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Movn { rd, imm16, shift, is64 } => {
            let val = if shift < 64 { !((imm16 as u64) << shift) } else { u64::MAX };
            let masked = if is64 { val } else { val & 0xFFFF_FFFF };
            b.push(0x42);
            push_sleb64(b, masked as i64);
            emit_set64(b, rd);
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Movk { rd, imm16, shift, is64 } => {
            emit_get64(b, rd);
            let mask = (!(0xFFFFu64 << shift)) & if is64 { u64::MAX } else { 0xFFFF_FFFF };
            b.push(0x42);
            push_sleb64(b, mask as i64);
            b.push(0x83);
            b.push(0x42);
            push_sleb64(b, ((imm16 as u64) << shift) as i64);
            b.push(0x84);
            emit_set64(b, rd);
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Adrp { rd, resolved_page_addr, .. } => {
            b.push(0x42);
            push_sleb64(b, resolved_page_addr.unwrap_or(0) as i64);
            emit_set64(b, rd);
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Adr { rd, resolved_addr, .. } => {
            b.push(0x42);
            push_sleb64(b, resolved_addr.unwrap_or(0) as i64);
            emit_set64(b, rd);
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Extend { rd, rn, from_bits, signed, is64 } => {
            emit_get64(b, rn);
            if signed {
                b.push(match from_bits {
                    8 => 0xC2,
                    16 => 0xC3,
                    _ => 0xC4,
                });
                if !is64 {
                    b.extend_from_slice(&[0xA7, 0xAD]);
                }
            } else {
                let mask: u64 = match from_bits {
                    8 => 0xFF,
                    16 => 0xFFFF,
                    _ => 0xFFFF_FFFF,
                };
                b.push(0x42);
                push_sleb64(b, mask as i64);
                b.push(0x83);
            }
            emit_set64(b, rd);
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::AddImm { rd, rn, imm, is64, set_flags } => {
            if is64 {
                emit_get_or_sp64(b, rn);
                if set_flags {
                    b.extend_from_slice(&[
                        0x22, LOCAL_LHS,
                        0x41, 1, 0x21, LOCAL_FLAGS_IS64,
                        0x41, 1, 0x21, LOCAL_FLAGS_IS_ADD,
                    ]);
                }
                b.push(0x42);
                push_sleb64(b, imm as i64);
                if set_flags {
                    b.extend_from_slice(&[0x22, LOCAL_RHS]);
                }
                b.push(0x7C);
                if set_flags {
                    emit_set64(b, rd);
                } else {
                    emit_set_or_sp64(b, rd);
                }
            } else {
                emit_get_addr32(b, rn);
                if set_flags {
                    b.extend_from_slice(&[
                        0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xAD, 0x21, LOCAL_LHS,
                        0x41, 0, 0x21, LOCAL_FLAGS_IS64,
                        0x41, 1, 0x21, LOCAL_FLAGS_IS_ADD,
                    ]);
                }
                b.push(0x41);
                push_sleb(b, imm as i32);
                if set_flags {
                    b.extend_from_slice(&[0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xAD, 0x21, LOCAL_RHS]);
                }
                b.push(0x6A);
                if set_flags {
                    emit_set_from32(b, rd);
                } else {
                    emit_set_addr32(b, rd);
                }
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::SubImm { rd, rn, imm, is64, set_flags } => {
            if is64 {
                emit_get_or_sp64(b, rn);
                if set_flags {
                    b.extend_from_slice(&[
                        0x22, LOCAL_LHS,
                        0x41, 1, 0x21, LOCAL_FLAGS_IS64,
                        0x41, 0, 0x21, LOCAL_FLAGS_IS_ADD,
                    ]);
                }
                b.push(0x42);
                push_sleb64(b, imm as i64);
                if set_flags {
                    b.extend_from_slice(&[0x22, LOCAL_RHS]);
                }
                b.push(0x7D);
                if set_flags {
                    emit_set64(b, rd);
                } else {
                    emit_set_or_sp64(b, rd);
                }
            } else {
                emit_get_addr32(b, rn);
                if set_flags {
                    b.extend_from_slice(&[
                        0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xAD, 0x21, LOCAL_LHS,
                        0x41, 0, 0x21, LOCAL_FLAGS_IS64,
                        0x41, 0, 0x21, LOCAL_FLAGS_IS_ADD,
                    ]);
                }
                b.push(0x41);
                push_sleb(b, imm as i32);
                if set_flags {
                    b.extend_from_slice(&[0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xAD, 0x21, LOCAL_RHS]);
                }
                b.push(0x6B);
                if set_flags {
                    emit_set_from32(b, rd);
                } else {
                    emit_set_addr32(b, rd);
                }
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::AddReg { rd, rn, rm, shift_kind, shift_amt, is64 } => {
            if is64 {
                emit_get64(b, rn);
                emit_get64(b, rm);
                if shift_amt > 0 {
                    b.push(0x42);
                    push_sleb64(b, shift_amt as i64);
                    b.push(match shift_kind { 0 => 0x86, 1 => 0x88, _ => 0x87 });
                }
                b.push(0x7C);
                emit_set64(b, rd);
            } else {
                emit_get32(b, rn);
                emit_get32(b, rm);
                if shift_amt > 0 {
                    b.push(0x41);
                    push_sleb(b, shift_amt as i32);
                    b.push(match shift_kind { 0 => 0x74, 1 => 0x76, _ => 0x75 });
                }
                b.push(0x6A);
                emit_set_from32(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::SubReg { rd, rn, rm, shift_kind, shift_amt, is64, set_flags } => {
            if is64 {
                emit_get64(b, rn);
                if set_flags {
                    b.extend_from_slice(&[
                        0x22, LOCAL_LHS,
                        0x41, 1, 0x21, LOCAL_FLAGS_IS64,
                        0x41, 0, 0x21, LOCAL_FLAGS_IS_ADD,
                    ]);
                }
                emit_get64(b, rm);
                if shift_amt > 0 {
                    b.push(0x42);
                    push_sleb64(b, shift_amt as i64);
                    b.push(match shift_kind { 0 => 0x86, 1 => 0x88, _ => 0x87 });
                }
                if set_flags {
                    b.extend_from_slice(&[0x22, LOCAL_RHS]);
                }
                b.push(0x7D);
                emit_set64(b, rd);
            } else {
                emit_get32(b, rn);
                if set_flags {
                    b.extend_from_slice(&[
                        0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xAD, 0x21, LOCAL_LHS,
                        0x41, 0, 0x21, LOCAL_FLAGS_IS64,
                        0x41, 0, 0x21, LOCAL_FLAGS_IS_ADD,
                    ]);
                }
                emit_get32(b, rm);
                if shift_amt > 0 {
                    b.push(0x41);
                    push_sleb(b, shift_amt as i32);
                    b.push(match shift_kind { 0 => 0x74, 1 => 0x76, _ => 0x75 });
                }
                if set_flags {
                    b.extend_from_slice(&[0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xAD, 0x21, LOCAL_RHS]);
                }
                b.push(0x6B);
                emit_set_from32(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::AddExt { rd, rn, rm, option, shift_amt, is64, is_sub, set_flags } => {
            emit_get_or_sp64(b, rn);
            if set_flags {
                b.extend_from_slice(&[
                    0x22, LOCAL_LHS,
                    0x41, if is64 { 1 } else { 0 }, 0x21, LOCAL_FLAGS_IS64,
                    0x41, if is_sub { 0 } else { 1 }, 0x21, LOCAL_FLAGS_IS_ADD,
                ]);
            }
            emit_get64(b, rm);
            match option & 7 {
                0 => { b.push(0x42); push_sleb64(b, 0xFF); b.push(0x83); }
                1 => { b.push(0x42); push_sleb64(b, 0xFFFF); b.push(0x83); }
                2 => b.extend_from_slice(&[0xA7, 0xAD]),
                4 => b.push(0xC2),
                5 => b.push(0xC3),
                6 => b.push(0xC4),
                _ => {}
            }
            if shift_amt > 0 {
                b.push(0x42);
                push_sleb64(b, shift_amt as i64);
                b.push(0x86);
            }
            if set_flags {
                b.extend_from_slice(&[0x22, LOCAL_RHS]);
            }
            b.push(if is_sub { 0x7D } else { 0x7C });
            if !is64 {
                b.extend_from_slice(&[0xA7, 0xAD]);
            }
            if set_flags {
                emit_set64(b, rd);
            } else {
                emit_set_or_sp64(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Mul { rd, rn, rm, ra, sub, is64, widen_signed } => {
            let emit_mul_op64 = |buf: &mut Vec<u8>, reg: u8| {
                emit_get64(buf, reg);
                match widen_signed {
                    Some(true) => buf.push(0xC4), // i64.extend32_s
                    Some(false) => {
                        buf.push(0x42);
                        push_sleb64(buf, 0xFFFF_FFFF);
                        buf.push(0x83); // i64.and
                    }
                    None => {}
                }
            };
            if is64 {
                if sub && ra != 31 {
                    emit_get64(b, ra);
                    emit_mul_op64(b, rn);
                    emit_mul_op64(b, rm);
                    b.extend_from_slice(&[0x7E, 0x7D]);
                } else {
                    emit_mul_op64(b, rn);
                    emit_mul_op64(b, rm);
                    b.push(0x7E);
                    if ra != 31 {
                        emit_get64(b, ra);
                        b.push(0x7C);
                    } else if sub {
                        b.extend_from_slice(&[0x42, 0x7F, 0x7E]);
                    }
                }
                emit_set64(b, rd);
            } else {
                if sub && ra != 31 {
                    emit_get32(b, ra);
                    emit_get32(b, rn);
                    emit_get32(b, rm);
                    b.extend_from_slice(&[0x6C, 0x6B]);
                } else {
                    emit_get32(b, rn);
                    emit_get32(b, rm);
                    b.push(0x6C);
                    if ra != 31 {
                        emit_get32(b, ra);
                        b.push(0x6A);
                    } else if sub {
                        b.extend_from_slice(&[0x41, 0x7F, 0x6C]);
                    }
                }
                emit_set_from32(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Mulh { rd, rn, rm, signed } => {
            let mask32 = |buf: &mut Vec<u8>| { buf.push(0x42); push_sleb64(buf, 0xFFFF_FFFF); buf.push(0x83); };
            let shr32 = |buf: &mut Vec<u8>| { buf.extend_from_slice(&[0x42, 32, 0x88]); };
            emit_get64(b, rn); mask32(b);
            emit_get64(b, rm); shr32(b);
            b.extend_from_slice(&[0x7E, 0x21, LOCAL_TMP64_A]);
            emit_get64(b, rn); shr32(b);
            emit_get64(b, rm); mask32(b);
            b.extend_from_slice(&[0x7E, 0x21, LOCAL_TMP64_B]);
            emit_get64(b, rn); mask32(b);
            emit_get64(b, rm); mask32(b);
            b.push(0x7E); shr32(b);
            b.extend_from_slice(&[0x20, LOCAL_TMP64_A]); mask32(b); b.push(0x7C);
            b.extend_from_slice(&[0x20, LOCAL_TMP64_B]); mask32(b); b.push(0x7C);
            b.extend_from_slice(&[0x21, LOCAL_TMP64_C]);
            emit_get64(b, rn); shr32(b);
            emit_get64(b, rm); shr32(b);
            b.push(0x7E);
            b.extend_from_slice(&[0x20, LOCAL_TMP64_A]); shr32(b); b.push(0x7C);
            b.extend_from_slice(&[0x20, LOCAL_TMP64_B]); shr32(b); b.push(0x7C);
            b.extend_from_slice(&[0x20, LOCAL_TMP64_C]); shr32(b); b.push(0x7C);
            if signed {
                emit_get64(b, rn); b.extend_from_slice(&[0x42, 63, 0x87]); emit_get64(b, rm); b.extend_from_slice(&[0x83, 0x7D]);
                emit_get64(b, rm); b.extend_from_slice(&[0x42, 63, 0x87]); emit_get64(b, rn); b.extend_from_slice(&[0x83, 0x7D]);
            }
            emit_set64(b, rd);
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Div { rd, rn, rm, signed, is64 } => {
            // ARM64 SDIV/UDIV never trap: divide-by-zero yields 0, and signed INT_MIN / -1 yields INT_MIN.
            if is64 {
                emit_get64(b, rn);
                b.extend_from_slice(&[0x21, LOCAL_TMP64_A]);
                emit_get64(b, rm);
                b.extend_from_slice(&[0x22, LOCAL_TMP64_B, 0x50, 0x04, 0x7E]); // if (rm == 0) -> i64
                b.extend_from_slice(&[0x42, 0x00]);
                b.push(0x05); // else
                if signed {
                    b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0x42]);
                    push_sleb64(b, i64::MIN);
                    b.extend_from_slice(&[0x51, 0x20, LOCAL_TMP64_B, 0x42, 0x7F, 0x51, 0x71, 0x04, 0x7E]);
                    b.push(0x42);
                    push_sleb64(b, i64::MIN);
                    b.push(0x05);
                    b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0x20, LOCAL_TMP64_B, 0x7F]);
                    b.push(0x0B);
                } else {
                    b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0x20, LOCAL_TMP64_B, 0x80]);
                }
                b.push(0x0B);
                emit_set64(b, rd);
            } else {
                emit_get32(b, rn);
                b.extend_from_slice(&[0xAD, 0x21, LOCAL_TMP64_A]);
                emit_get32(b, rm);
                b.extend_from_slice(&[0x22, LOCAL_TMP32, 0x45, 0x04, 0x7F]); // if (rm32 == 0) -> i32
                b.extend_from_slice(&[0x41, 0x00]);
                b.push(0x05); // else
                if signed {
                    b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0xA7, 0x41]);
                    push_sleb(b, i32::MIN);
                    b.extend_from_slice(&[0x46, 0x20, LOCAL_TMP32, 0x41, 0x7F, 0x46, 0x71, 0x04, 0x7F]);
                    b.push(0x41);
                    push_sleb(b, i32::MIN);
                    b.push(0x05);
                    b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0xA7, 0x20, LOCAL_TMP32, 0x6D]);
                    b.push(0x0B);
                } else {
                    b.extend_from_slice(&[0x20, LOCAL_TMP64_A, 0xA7, 0x20, LOCAL_TMP32, 0x6E]);
                }
                b.push(0x0B);
                emit_set_from32(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::AndReg { rd, rn, rm, shift_kind, shift_amt, is64 } => {
            if is64 {
                emit_get64(b, rn); emit_get64(b, rm);
                if shift_amt > 0 { b.push(0x42); push_sleb64(b, shift_amt as i64); b.push(match shift_kind { 0 => 0x86, 1 => 0x88, _ => 0x87 }); }
                b.push(0x83); emit_set64(b, rd);
            } else {
                emit_get32(b, rn); emit_get32(b, rm);
                if shift_amt > 0 { b.push(0x41); push_sleb(b, shift_amt as i32); b.push(match shift_kind { 0 => 0x74, 1 => 0x76, _ => 0x75 }); }
                b.push(0x71); emit_set_from32(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::OrrReg { rd, rn, rm, shift_kind, shift_amt, is64 } => {
            if is64 {
                emit_get64(b, rn); emit_get64(b, rm);
                if shift_amt > 0 { b.push(0x42); push_sleb64(b, shift_amt as i64); b.push(match shift_kind { 0 => 0x86, 1 => 0x88, _ => 0x87 }); }
                b.push(0x84); emit_set64(b, rd);
            } else {
                emit_get32(b, rn); emit_get32(b, rm);
                if shift_amt > 0 { b.push(0x41); push_sleb(b, shift_amt as i32); b.push(match shift_kind { 0 => 0x74, 1 => 0x76, _ => 0x75 }); }
                b.push(0x72); emit_set_from32(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::EorReg { rd, rn, rm, shift_kind, shift_amt, is64 } => {
            if is64 {
                emit_get64(b, rn); emit_get64(b, rm);
                if shift_amt > 0 { b.push(0x42); push_sleb64(b, shift_amt as i64); b.push(match shift_kind { 0 => 0x86, 1 => 0x88, _ => 0x87 }); }
                b.push(0x85); emit_set64(b, rd);
            } else {
                emit_get32(b, rn); emit_get32(b, rm);
                if shift_amt > 0 { b.push(0x41); push_sleb(b, shift_amt as i32); b.push(match shift_kind { 0 => 0x74, 1 => 0x76, _ => 0x75 }); }
                b.push(0x73); emit_set_from32(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::AndImm { rd, rn, imm, is64 } => {
            if is64 { emit_get64(b, rn); b.push(0x42); push_sleb64(b, imm as i64); b.push(0x83); emit_set64(b, rd); }
            else { emit_get32(b, rn); b.push(0x41); push_sleb(b, imm as i32); b.push(0x71); emit_set_from32(b, rd); }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::OrrImm { rd, rn, imm, is64 } => {
            if is64 { emit_get64(b, rn); b.push(0x42); push_sleb64(b, imm as i64); b.push(0x84); emit_set64(b, rd); }
            else { emit_get32(b, rn); b.push(0x41); push_sleb(b, imm as i32); b.push(0x72); emit_set_from32(b, rd); }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::EorImm { rd, rn, imm, is64 } => {
            if is64 { emit_get64(b, rn); b.push(0x42); push_sleb64(b, imm as i64); b.push(0x85); emit_set64(b, rd); }
            else { emit_get32(b, rn); b.push(0x41); push_sleb(b, imm as i32); b.push(0x73); emit_set_from32(b, rd); }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::LslImm { rd, rn, shift, is64 } => {
            if is64 { emit_get64(b, rn); b.push(0x42); push_sleb64(b, shift as i64); b.push(0x86); emit_set64(b, rd); }
            else { emit_get32(b, rn); b.push(0x41); push_sleb(b, shift as i32); b.push(0x74); emit_set_from32(b, rd); }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::LsrImm { rd, rn, shift, is64 } => {
            if is64 { emit_get64(b, rn); b.push(0x42); push_sleb64(b, shift as i64); b.push(0x88); emit_set64(b, rd); }
            else { emit_get32(b, rn); b.push(0x41); push_sleb(b, shift as i32); b.push(0x76); emit_set_from32(b, rd); }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::AsrImm { rd, rn, shift, is64 } => {
            if is64 { emit_get64(b, rn); b.push(0x42); push_sleb64(b, shift as i64); b.push(0x87); emit_set64(b, rd); }
            else { emit_get32(b, rn); b.push(0x41); push_sleb(b, shift as i32); b.push(0x75); emit_set_from32(b, rd); }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Extr { rd, rn, rm, lsb, is64 } => {
            if is64 {
                if lsb == 0 {
                    emit_get64(b, rm);
                } else {
                    emit_get64(b, rn); b.push(0x42); push_sleb64(b, (64 - lsb) as i64); b.push(0x86);
                    emit_get64(b, rm); b.push(0x42); push_sleb64(b, lsb as i64); b.push(0x88);
                    b.push(0x84);
                }
                emit_set64(b, rd);
            } else {
                if lsb == 0 {
                    emit_get32(b, rm);
                } else {
                    emit_get32(b, rn); b.push(0x41); push_sleb(b, (32 - lsb) as i32); b.push(0x74);
                    emit_get32(b, rm); b.push(0x41); push_sleb(b, lsb as i32); b.push(0x76);
                    b.push(0x72);
                }
                emit_set_from32(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Csel { rd, rn, rm, cond, inc, is64 } => {
            if is64 {
                emit_get64(b, rn);
                emit_get64(b, rm);
                if inc { b.extend_from_slice(&[0x42, 0x01, 0x7C]); }
                emit_cond_check(b, cond);
                b.push(0x1B);
                emit_set64(b, rd);
            } else {
                emit_get32(b, rn);
                emit_get32(b, rm);
                if inc { b.extend_from_slice(&[0x41, 0x01, 0x6A]); }
                emit_cond_check(b, cond);
                b.push(0x1B);
                emit_set_from32(b, rd);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::LdrImm { rt, rn, offset, bytes, signed, mode } => {
            match mode {
                AddrMode::Offset => {
                    emit_get_addr32(b, rn);
                    if offset != 0 { b.push(0x41); push_sleb(b, offset); b.push(0x6A); }
                    emit_wasm_load64(b, bytes, signed);
                    emit_set64(b, rt);
                }
                AddrMode::PreIndex => {
                    emit_get_addr32(b, rn);
                    b.push(0x41); push_sleb(b, offset); b.extend_from_slice(&[0x6A, 0x22, LOCAL_TMP32]);
                    emit_set_addr32(b, rn);
                    b.extend_from_slice(&[0x20, LOCAL_TMP32]);
                    emit_wasm_load64(b, bytes, signed);
                    emit_set64(b, rt);
                }
                AddrMode::PostIndex => {
                    emit_get_addr32(b, rn);
                    b.extend_from_slice(&[0x22, LOCAL_TMP32]);
                    emit_wasm_load64(b, bytes, signed);
                    emit_set64(b, rt);
                    b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x41]); push_sleb(b, offset); b.push(0x6A);
                    emit_set_addr32(b, rn);
                }
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::StrImm { rt, rn, offset, bytes, mode } => {
            match mode {
                AddrMode::Offset => {
                    emit_get_addr32(b, rn);
                    if offset != 0 { b.push(0x41); push_sleb(b, offset); b.push(0x6A); }
                    emit_get64(b, rt);
                    emit_wasm_store64(b, bytes);
                }
                AddrMode::PreIndex => {
                    emit_get_addr32(b, rn);
                    b.push(0x41); push_sleb(b, offset); b.extend_from_slice(&[0x6A, 0x22, LOCAL_TMP32]);
                    emit_set_addr32(b, rn);
                    b.extend_from_slice(&[0x20, LOCAL_TMP32]);
                    emit_get64(b, rt);
                    emit_wasm_store64(b, bytes);
                }
                AddrMode::PostIndex => {
                    emit_get_addr32(b, rn);
                    b.extend_from_slice(&[0x22, LOCAL_TMP32]);
                    emit_get64(b, rt);
                    emit_wasm_store64(b, bytes);
                    b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x41]); push_sleb(b, offset); b.push(0x6A);
                    emit_set_addr32(b, rn);
                }
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::LdrReg { rt, rn, rm, shift, bytes, signed } => {
            emit_get_addr32(b, rn);
            emit_get32(b, rm);
            if shift > 0 { b.push(0x41); push_sleb(b, shift as i32); b.push(0x74); }
            b.push(0x6A);
            emit_wasm_load64(b, bytes, signed);
            emit_set64(b, rt);
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::StrReg { rt, rn, rm, shift, bytes } => {
            emit_get_addr32(b, rn);
            emit_get32(b, rm);
            if shift > 0 { b.push(0x41); push_sleb(b, shift as i32); b.push(0x74); }
            b.push(0x6A);
            emit_get64(b, rt);
            emit_wasm_store64(b, bytes);
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Ldp { rt, rt2, rn, offset, stride, signed, mode } => {
            match mode {
                AddrMode::Offset => {
                    emit_get_addr32(b, rn);
                    if offset != 0 { b.push(0x41); push_sleb(b, offset); b.push(0x6A); }
                    b.extend_from_slice(&[0x21, LOCAL_TMP32]);
                }
                AddrMode::PreIndex => {
                    emit_get_addr32(b, rn);
                    b.push(0x41); push_sleb(b, offset); b.extend_from_slice(&[0x6A, 0x22, LOCAL_TMP32]);
                    emit_set_addr32(b, rn);
                }
                AddrMode::PostIndex => {
                    emit_get_addr32(b, rn);
                    b.extend_from_slice(&[0x21, LOCAL_TMP32]);
                }
            }
            b.extend_from_slice(&[0x20, LOCAL_TMP32]);
            emit_wasm_load64(b, stride, signed);
            emit_set64(b, rt);
            b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x41]); push_sleb(b, stride as i32); b.push(0x6A);
            emit_wasm_load64(b, stride, signed);
            emit_set64(b, rt2);
            if mode == AddrMode::PostIndex {
                b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x41]); push_sleb(b, offset); b.push(0x6A);
                emit_set_addr32(b, rn);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::Stp { rt, rt2, rn, offset, stride, mode } => {
            match mode {
                AddrMode::Offset => {
                    emit_get_addr32(b, rn);
                    if offset != 0 { b.push(0x41); push_sleb(b, offset); b.push(0x6A); }
                    b.extend_from_slice(&[0x21, LOCAL_TMP32]);
                }
                AddrMode::PreIndex => {
                    emit_get_addr32(b, rn);
                    b.push(0x41); push_sleb(b, offset); b.extend_from_slice(&[0x6A, 0x22, LOCAL_TMP32]);
                    emit_set_addr32(b, rn);
                }
                AddrMode::PostIndex => {
                    emit_get_addr32(b, rn);
                    b.extend_from_slice(&[0x21, LOCAL_TMP32]);
                }
            }
            b.extend_from_slice(&[0x20, LOCAL_TMP32]);
            emit_get64(b, rt);
            emit_wasm_store64(b, stride);
            b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x41]); push_sleb(b, stride as i32); b.push(0x6A);
            emit_get64(b, rt2);
            emit_wasm_store64(b, stride);
            if mode == AddrMode::PostIndex {
                b.extend_from_slice(&[0x20, LOCAL_TMP32, 0x41]); push_sleb(b, offset); b.push(0x6A);
                emit_set_addr32(b, rn);
            }
            set_next_pc(b, pc + 1);
        }
        AArch64Inst::B { offset_insns, tail_call_func_idx, tail_call_is_import } => {
            if let Some(target_idx) = tail_call_func_idx {
                b.extend_from_slice(&[0x20, LOCAL_SP, 0x24, 0x00]);
                if tail_call_is_import {
                    emit_get32(b, 0); emit_get32(b, 1); emit_get32(b, 2); emit_get32(b, 3);
                    b.push(0x10);
                    push_uleb(b, target_idx);
                    b.push(0xAD);
                } else {
                    b.extend_from_slice(&[0x20, 0, 0x20, 1, 0x20, 2, 0x20, 3, 0x10]);
                    push_uleb(b, target_idx);
                }
                b.extend_from_slice(&[0x20, LOCAL_ENTRY_SP, 0x24, 0x00, 0x0F]);
            } else {
                set_next_pc(b, pc + offset_insns);
            }
        }
        AArch64Inst::Bl { target_func_idx, target_is_import, .. } => {
            if let Some(target_idx) = target_func_idx {
                b.extend_from_slice(&[0x20, LOCAL_SP, 0x24, 0x00]);
                if target_is_import {
                    emit_get32(b, 0); emit_get32(b, 1); emit_get32(b, 2); emit_get32(b, 3);
                    b.push(0x10);
                    push_uleb(b, target_idx);
                    b.extend_from_slice(&[0xAD, 0x21, 0]);
                } else {
                    b.extend_from_slice(&[0x20, 0, 0x20, 1, 0x20, 2, 0x20, 3, 0x10]);
                    push_uleb(b, target_idx);
                    b.extend_from_slice(&[0x21, 0]);
                }
                b.extend_from_slice(&[0x20, LOCAL_SP, 0x24, 0x00]);
                set_next_pc(b, pc + 1);
            } else {
                b.push(0x00);
            }
        }
        AArch64Inst::BCond { cond, offset_insns } => {
            b.push(0x41); push_sleb(b, pc + offset_insns);
            b.push(0x41); push_sleb(b, pc + 1);
            emit_cond_check(b, cond);
            b.extend_from_slice(&[0x1B, 0x21, LOCAL_PC]);
        }
        AArch64Inst::Cbz { rt, offset_insns, is64, non_zero } => {
            b.push(0x41); push_sleb(b, pc + offset_insns);
            b.push(0x41); push_sleb(b, pc + 1);
            if is64 {
                emit_get64(b, rt);
                if non_zero { b.extend_from_slice(&[0x42, 0x00, 0x52]); } else { b.push(0x50); }
            } else {
                emit_get32(b, rt);
                if non_zero { b.extend_from_slice(&[0x41, 0x00, 0x47]); } else { b.push(0x45); }
            }
            b.extend_from_slice(&[0x1B, 0x21, LOCAL_PC]);
        }
        AArch64Inst::Tbz { rt, bit, offset_insns, non_zero } => {
            b.push(0x41); push_sleb(b, pc + offset_insns);
            b.push(0x41); push_sleb(b, pc + 1);
            emit_get64(b, rt);
            b.push(0x42);
            push_sleb64(b, (1u64 << (bit & 63)) as i64);
            b.push(0x83);
            if non_zero { b.extend_from_slice(&[0x42, 0x00, 0x52]); } else { b.push(0x50); }
            b.extend_from_slice(&[0x1B, 0x21, LOCAL_PC]);
        }
        AArch64Inst::Unsupported(_) => b.push(0x00),
    }
}

fn needs_pc_dispatcher(insts: &[AArch64Inst]) -> bool {
    insts.iter().any(|i| {
        matches!(
            i,
            AArch64Inst::BCond { .. }
                | AArch64Inst::Cbz { .. }
                | AArch64Inst::Tbz { .. }
                | AArch64Inst::B { tail_call_func_idx: None, .. }
        )
    })
}

/// Emits a valid WebAssembly binary module lifting 32/64-bit AArch64 functions with
/// full branch/loop PC dispatcher, multi-page linear memory, active data segments,
/// and optional `"env"` host import thunks.
pub fn emit_lifted_wasm_ex(
    funcs: &[(String, Vec<AArch64Inst>, bool)],
    import_names: &[String],
    data_segments: &[WasmDataSegment],
    memory_pages: u32,
) -> Vec<u8> {
    let mut wasm = vec![0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00];
    let num_imports = import_names.len() as u32;
    let num_funcs = funcs.len() as u32;
    let pages = memory_pages.max(4);
    let initial_sp = (pages * 65536 - 16) as i32;

    // Section 1: Type 0 = (i64 x4) -> i64; Type 1 = (i32 x4) -> i32
    let type_sec = vec![
        2,
        0x60, 4, 0x7E, 0x7E, 0x7E, 0x7E, 1, 0x7E,
        0x60, 4, 0x7F, 0x7F, 0x7F, 0x7F, 1, 0x7F,
    ];
    wasm.extend_from_slice(&section(1, &type_sec));

    // Section 2: Import (env.*)
    if !import_names.is_empty() {
        let mut imp_sec = Vec::new();
        push_uleb(&mut imp_sec, num_imports);
        for name in import_names {
            imp_sec.push(3);
            imp_sec.extend_from_slice(b"env");
            push_uleb(&mut imp_sec, name.len() as u32);
            imp_sec.extend_from_slice(name.as_bytes());
            imp_sec.extend_from_slice(&[0x00, 0x01]);
        }
        wasm.extend_from_slice(&section(2, &imp_sec));
    }

    // Section 3: Function (num_funcs core i64 + num_funcs i32 wrappers)
    let mut fn_sec = Vec::new();
    push_uleb(&mut fn_sec, num_funcs * 2);
    for _ in 0..num_funcs {
        fn_sec.push(0);
    }
    for _ in 0..num_funcs {
        fn_sec.push(1);
    }
    wasm.extend_from_slice(&section(3, &fn_sec));

    // Section 5: Memory (multi-page)
    let mut mem_sec = vec![1, 0x00];
    push_uleb(&mut mem_sec, pages);
    wasm.extend_from_slice(&section(5, &mem_sec));

    // Section 6: Global stack pointer
    let mut global_sec = vec![1, 0x7F, 0x01, 0x41];
    push_sleb(&mut global_sec, initial_sp);
    global_sec.push(0x0B);
    wasm.extend_from_slice(&section(6, &global_sec));

    // Section 7: Exports (memory + <name> i32 wrapper + <name>_i64 core, guaranteed unique)
    let mut used_export_names: HashSet<String> = HashSet::from(["memory".to_string()]);
    let mut export_entries: Vec<(String, u32)> = Vec::with_capacity(funcs.len() * 2);
    for (idx, (name, _, _)) in funcs.iter().enumerate() {
        let core_idx = num_imports + idx as u32;
        let wrap_idx = num_imports + num_funcs + idx as u32;
        let mut unique_name = name.clone();
        let mut unique_name64 = format!("{}_i64", unique_name);
        if used_export_names.contains(&unique_name) || used_export_names.contains(&unique_name64) {
            let mut n = 2usize;
            loop {
                let cand = format!("{}_{}", name, n);
                let cand64 = format!("{}_i64", cand);
                if !used_export_names.contains(&cand) && !used_export_names.contains(&cand64) {
                    unique_name = cand;
                    unique_name64 = cand64;
                    break;
                }
                n += 1;
            }
        }
        used_export_names.insert(unique_name.clone());
        used_export_names.insert(unique_name64.clone());
        export_entries.push((unique_name, wrap_idx));
        export_entries.push((unique_name64, core_idx));
    }
    let mut exp_sec = Vec::new();
    push_uleb(&mut exp_sec, 1 + export_entries.len() as u32);
    exp_sec.push(6);
    exp_sec.extend_from_slice(b"memory");
    exp_sec.extend_from_slice(&[0x02, 0]);
    for (exp_name, func_idx) in &export_entries {
        push_uleb(&mut exp_sec, exp_name.len() as u32);
        exp_sec.extend_from_slice(exp_name.as_bytes());
        exp_sec.push(0x00);
        push_uleb(&mut exp_sec, *func_idx);
    }
    wasm.extend_from_slice(&section(7, &exp_sec));

    // Section 10: Code
    let mut code_sec = Vec::new();
    push_uleb(&mut code_sec, num_funcs * 2);

    // Core i64 functions
    for (_, insts, trap_only) in funcs {
        let mut body = Vec::new();
        if *trap_only {
            body.extend_from_slice(&[0, 0x00, 0x0B]);
        } else {
            // 2 local groups: 33 i64 locals (4..36) + 6 i32 locals (37..42)
            body.push(2);
            push_uleb(&mut body, 33);
            body.push(0x7E);
            push_uleb(&mut body, 6);
            body.push(0x7F);

            // entry_sp = sp = global[0]
            body.extend_from_slice(&[0x23, 0x00, 0x22, LOCAL_ENTRY_SP, 0x21, LOCAL_SP]);

            let use_disp = needs_pc_dispatcher(insts);
            if !use_disp {
                for (pc, inst) in insts.iter().enumerate() {
                    emit_single_inst(&mut body, inst, pc as i32, false);
                }
            } else {
                body.extend_from_slice(&[0x41, 0, 0x21, LOCAL_PC, 0x03, 0x40]);
                for (pc, inst) in insts.iter().enumerate() {
                    body.extend_from_slice(&[0x20, LOCAL_PC, 0x41]);
                    push_sleb(&mut body, pc as i32);
                    body.extend_from_slice(&[0x46, 0x04, 0x40]);
                    emit_single_inst(&mut body, inst, pc as i32, true);
                    body.extend_from_slice(&[0x0C, 0x01, 0x0B]);
                }
                body.push(0x0B); // end loop
            }
            body.extend_from_slice(&[0x20, LOCAL_ENTRY_SP, 0x24, 0x00]);
            emit_get64(&mut body, 0);
            body.push(0x0B);
        }
        push_uleb(&mut code_sec, body.len() as u32);
        code_sec.extend_from_slice(&body);
    }

    // Thin i32 wrappers
    for (idx, (_, _, trap_only)) in funcs.iter().enumerate() {
        let mut body = vec![0u8];
        if *trap_only {
            body.extend_from_slice(&[0x00, 0x0B]);
        } else {
            body.extend_from_slice(&[0x20, 0, 0xAC, 0x20, 1, 0xAC, 0x20, 2, 0xAC, 0x20, 3, 0xAC, 0x10]);
            push_uleb(&mut body, num_imports + idx as u32);
            body.extend_from_slice(&[0xA7, 0x0B]);
        }
        push_uleb(&mut code_sec, body.len() as u32);
        code_sec.extend_from_slice(&body);
    }
    wasm.extend_from_slice(&section(10, &code_sec));

    // Section 11: Data segments
    if !data_segments.is_empty() {
        let mut data_sec = Vec::new();
        push_uleb(&mut data_sec, data_segments.len() as u32);
        for seg in data_segments {
            data_sec.push(0x00);
            data_sec.push(0x41);
            push_sleb(&mut data_sec, seg.wasm_addr as i32);
            data_sec.push(0x0B);
            push_uleb(&mut data_sec, seg.bytes.len() as u32);
            data_sec.extend_from_slice(&seg.bytes);
        }
        wasm.extend_from_slice(&section(11, &data_sec));
    }

    wasm
}

/// Convenience wrapper preserving the original 1-argument signature.
pub fn emit_lifted_wasm(funcs: &[(String, Vec<AArch64Inst>)]) -> Vec<u8> {
    let wrapped: Vec<(String, Vec<AArch64Inst>, bool)> = funcs
        .iter()
        .map(|(n, insts)| (n.clone(), insts.clone(), false))
        .collect();
    emit_lifted_wasm_ex(&wrapped, &[], &[], 4)
}
