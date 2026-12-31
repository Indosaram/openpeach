use crate::aarch64::{AArch64Inst, AddrMode};

const LOCAL_SP: u8 = 35;
const LOCAL_TMP: u8 = 36;
const INITIAL_STACK_POINTER: i32 = 65536 - 16;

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

fn section(id: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![id];
    push_uleb(&mut out, body.len() as u32);
    out.extend_from_slice(body);
    out
}

fn emit_get(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.push(0x41);
        push_sleb(b, 0);
    } else {
        b.push(0x20);
        push_uleb(b, reg as u32);
    }
}

fn emit_set(b: &mut Vec<u8>, reg: u8) {
    if reg == 31 {
        b.push(0x1A); // drop
    } else {
        b.push(0x21);
        push_uleb(b, reg as u32);
    }
}

fn emit_get_or_sp(b: &mut Vec<u8>, reg: u8) {
    b.push(0x20);
    push_uleb(b, if reg == 31 { LOCAL_SP } else { reg } as u32);
}

fn emit_set_or_sp(b: &mut Vec<u8>, reg: u8) {
    b.push(0x21);
    push_uleb(b, if reg == 31 { LOCAL_SP } else { reg } as u32);
}

fn emit_wasm_load(b: &mut Vec<u8>, bytes: u8, signed: bool) {
    match bytes {
        1 => b.extend_from_slice(&[if signed { 0x2C } else { 0x2D }, 0x00, 0x00]),
        2 => b.extend_from_slice(&[if signed { 0x2E } else { 0x2F }, 0x00, 0x00]),
        _ => b.extend_from_slice(&[0x28, 0x00, 0x00]),
    }
}

fn emit_wasm_store(b: &mut Vec<u8>, bytes: u8) {
    match bytes {
        1 => b.extend_from_slice(&[0x3A, 0x00, 0x00]),
        2 => b.extend_from_slice(&[0x3B, 0x00, 0x00]),
        _ => b.extend_from_slice(&[0x36, 0x00, 0x00]),
    }
}

/// Emits a valid WebAssembly binary module lifting straight-line & stack/memory AArch64
/// functions with `(i32, i32, i32, i32) -> i32` calling convention (x0..x3 -> x0).
pub fn emit_lifted_wasm(funcs: &[(String, Vec<AArch64Inst>)]) -> Vec<u8> {
    let mut wasm = vec![0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00];

    // Type section: 1 signature (i32, i32, i32, i32) -> i32
    let type_sec = vec![1, 0x60, 4, 0x7F, 0x7F, 0x7F, 0x7F, 1, 0x7F];
    wasm.extend_from_slice(&section(1, &type_sec));

    // Function section
    let mut fn_sec = Vec::new();
    push_uleb(&mut fn_sec, funcs.len() as u32);
    for _ in funcs {
        fn_sec.push(0);
    }
    wasm.extend_from_slice(&section(3, &fn_sec));

    // Memory section (1 page = 64 KiB linear stack/heap)
    wasm.extend_from_slice(&section(5, &[1, 0x00, 1]));

    // Global section: mutable i32 stack pointer (global 0) initialized to 65536 - 16
    let mut global_sec = vec![1, 0x7F, 0x01, 0x41];
    push_sleb(&mut global_sec, INITIAL_STACK_POINTER);
    global_sec.push(0x0B);
    wasm.extend_from_slice(&section(6, &global_sec));

    // Export section
    let mut exp_sec = Vec::new();
    push_uleb(&mut exp_sec, (funcs.len() + 1) as u32);
    exp_sec.push(6);
    exp_sec.extend_from_slice(b"memory");
    exp_sec.push(0x02);
    exp_sec.push(0);
    for (idx, (name, _)) in funcs.iter().enumerate() {
        push_uleb(&mut exp_sec, name.len() as u32);
        exp_sec.extend_from_slice(name.as_bytes());
        exp_sec.push(0x00);
        push_uleb(&mut exp_sec, idx as u32);
    }
    wasm.extend_from_slice(&section(7, &exp_sec));

    // Code section: locals 0..3 = x0..x3 params, 4..31 = x4..x31, 32 = pc, 33 = lhs, 34 = rhs, 35 = sp, 36 = tmp
    let mut code_sec = Vec::new();
    push_uleb(&mut code_sec, funcs.len() as u32);
    for (_, insts) in funcs {
        let mut body = Vec::new();
        // 1 local declaration group: 33 extra i32 locals (locals 4..36)
        body.push(1);
        push_uleb(&mut body, 33);
        body.push(0x7F);

        // sp = global[0] (65536 - 16)
        body.extend_from_slice(&[0x23, 0x00, 0x21, LOCAL_SP]);

        for inst in insts {
            match *inst {
                AArch64Inst::AddImm { rd, rn, imm, set_flags, .. } => {
                    emit_get_or_sp(&mut body, rn);
                    body.push(0x41);
                    push_sleb(&mut body, imm as i32);
                    body.push(0x6A);
                    if set_flags {
                        emit_set(&mut body, rd);
                    } else {
                        emit_set_or_sp(&mut body, rd);
                    }
                }
                AArch64Inst::SubImm { rd, rn, imm, set_flags, .. } => {
                    emit_get_or_sp(&mut body, rn);
                    body.push(0x41);
                    push_sleb(&mut body, imm as i32);
                    body.push(0x6B);
                    if set_flags {
                        emit_set(&mut body, rd);
                    } else {
                        emit_set_or_sp(&mut body, rd);
                    }
                }
                AArch64Inst::AddReg { rd, rn, rm, shift_amt, .. } => {
                    emit_get(&mut body, rn);
                    emit_get(&mut body, rm);
                    if shift_amt > 0 {
                        body.push(0x41);
                        push_sleb(&mut body, shift_amt as i32);
                        body.push(0x74); // i32.shl
                    }
                    body.push(0x6A);
                    emit_set(&mut body, rd);
                }
                AArch64Inst::SubReg { rd, rn, rm, shift_kind, shift_amt, .. } => {
                    emit_get(&mut body, rn);
                    emit_get(&mut body, rm);
                    if shift_amt > 0 {
                        body.push(0x41);
                        push_sleb(&mut body, shift_amt as i32);
                        body.push(match shift_kind {
                            0 => 0x74, // i32.shl
                            1 => 0x76, // i32.shr_u
                            _ => 0x75, // i32.shr_s
                        });
                    }
                    body.push(0x6B);
                    emit_set(&mut body, rd);
                }
                AArch64Inst::Mul { rd, rn, rm, ra, .. } => {
                    emit_get(&mut body, rn);
                    emit_get(&mut body, rm);
                    body.push(0x6C);
                    if ra != 31 {
                        emit_get(&mut body, ra);
                        body.push(0x6A);
                    }
                    emit_set(&mut body, rd);
                }
                AArch64Inst::AndReg { rd, rn, rm, .. } => {
                    emit_get(&mut body, rn);
                    emit_get(&mut body, rm);
                    body.push(0x71);
                    emit_set(&mut body, rd);
                }
                AArch64Inst::OrrReg { rd, rn, rm, .. } => {
                    emit_get(&mut body, rn);
                    emit_get(&mut body, rm);
                    body.push(0x72);
                    emit_set(&mut body, rd);
                }
                AArch64Inst::EorReg { rd, rn, rm, .. } => {
                    emit_get(&mut body, rn);
                    emit_get(&mut body, rm);
                    body.push(0x73);
                    emit_set(&mut body, rd);
                }
                AArch64Inst::Movz { rd, imm16, shift, .. } => {
                    let val = if shift < 32 { ((imm16 as u32) << shift) as i32 } else { 0 };
                    body.push(0x41);
                    push_sleb(&mut body, val);
                    emit_set(&mut body, rd);
                }
                AArch64Inst::Movk { rd, imm16, shift, .. } => {
                    if shift < 32 {
                        emit_get(&mut body, rd);
                        body.push(0x41);
                        push_sleb(&mut body, (!(0xFFFFu32 << shift)) as i32);
                        body.push(0x71); // i32.and clears target 16-bit lane first
                        body.push(0x41);
                        push_sleb(&mut body, ((imm16 as u32) << shift) as i32);
                        body.push(0x72); // i32.or
                        emit_set(&mut body, rd);
                    }
                }
                AArch64Inst::LdrImm { rt, rn, offset, bytes, signed, mode } => match mode {
                    AddrMode::Offset => {
                        emit_get_or_sp(&mut body, rn);
                        if offset != 0 {
                            body.push(0x41);
                            push_sleb(&mut body, offset);
                            body.push(0x6A);
                        }
                        emit_wasm_load(&mut body, bytes, signed);
                        emit_set(&mut body, rt);
                    }
                    AddrMode::PreIndex => {
                        emit_get_or_sp(&mut body, rn);
                        body.push(0x41);
                        push_sleb(&mut body, offset);
                        body.extend_from_slice(&[0x6A, 0x22, LOCAL_TMP]);
                        emit_set_or_sp(&mut body, rn);
                        body.extend_from_slice(&[0x20, LOCAL_TMP]);
                        emit_wasm_load(&mut body, bytes, signed);
                        emit_set(&mut body, rt);
                    }
                    AddrMode::PostIndex => {
                        emit_get_or_sp(&mut body, rn);
                        body.extend_from_slice(&[0x22, LOCAL_TMP]);
                        emit_wasm_load(&mut body, bytes, signed);
                        emit_set(&mut body, rt);
                        body.extend_from_slice(&[0x20, LOCAL_TMP, 0x41]);
                        push_sleb(&mut body, offset);
                        body.push(0x6A);
                        emit_set_or_sp(&mut body, rn);
                    }
                },
                AArch64Inst::StrImm { rt, rn, offset, bytes, mode } => match mode {
                    AddrMode::Offset => {
                        emit_get_or_sp(&mut body, rn);
                        if offset != 0 {
                            body.push(0x41);
                            push_sleb(&mut body, offset);
                            body.push(0x6A);
                        }
                        emit_get(&mut body, rt);
                        emit_wasm_store(&mut body, bytes);
                    }
                    AddrMode::PreIndex => {
                        emit_get_or_sp(&mut body, rn);
                        body.push(0x41);
                        push_sleb(&mut body, offset);
                        body.extend_from_slice(&[0x6A, 0x22, LOCAL_TMP]);
                        emit_set_or_sp(&mut body, rn);
                        body.extend_from_slice(&[0x20, LOCAL_TMP]);
                        emit_get(&mut body, rt);
                        emit_wasm_store(&mut body, bytes);
                    }
                    AddrMode::PostIndex => {
                        emit_get_or_sp(&mut body, rn);
                        body.extend_from_slice(&[0x22, LOCAL_TMP]);
                        emit_get(&mut body, rt);
                        emit_wasm_store(&mut body, bytes);
                        body.extend_from_slice(&[0x20, LOCAL_TMP, 0x41]);
                        push_sleb(&mut body, offset);
                        body.push(0x6A);
                        emit_set_or_sp(&mut body, rn);
                    }
                },
                AArch64Inst::LdrReg { rt, rn, rm, shift, bytes, signed } => {
                    emit_get_or_sp(&mut body, rn);
                    emit_get(&mut body, rm);
                    if shift > 0 {
                        body.push(0x41);
                        push_sleb(&mut body, shift as i32);
                        body.push(0x74);
                    }
                    body.push(0x6A);
                    emit_wasm_load(&mut body, bytes, signed);
                    emit_set(&mut body, rt);
                }
                AArch64Inst::StrReg { rt, rn, rm, shift, bytes } => {
                    emit_get_or_sp(&mut body, rn);
                    emit_get(&mut body, rm);
                    if shift > 0 {
                        body.push(0x41);
                        push_sleb(&mut body, shift as i32);
                        body.push(0x74);
                    }
                    body.push(0x6A);
                    emit_get(&mut body, rt);
                    emit_wasm_store(&mut body, bytes);
                }
                AArch64Inst::Ldp { rt, rt2, rn, offset, stride, mode } => {
                    match mode {
                        AddrMode::Offset => {
                            emit_get_or_sp(&mut body, rn);
                            if offset != 0 {
                                body.push(0x41);
                                push_sleb(&mut body, offset);
                                body.push(0x6A);
                            }
                            body.extend_from_slice(&[0x21, LOCAL_TMP]);
                        }
                        AddrMode::PreIndex => {
                            emit_get_or_sp(&mut body, rn);
                            body.push(0x41);
                            push_sleb(&mut body, offset);
                            body.extend_from_slice(&[0x6A, 0x22, LOCAL_TMP]);
                            emit_set_or_sp(&mut body, rn);
                        }
                        AddrMode::PostIndex => {
                            emit_get_or_sp(&mut body, rn);
                            body.extend_from_slice(&[0x21, LOCAL_TMP]);
                        }
                    }
                    body.extend_from_slice(&[0x20, LOCAL_TMP]);
                    emit_wasm_load(&mut body, stride, false);
                    emit_set(&mut body, rt);
                    body.extend_from_slice(&[0x20, LOCAL_TMP, 0x41]);
                    push_sleb(&mut body, stride as i32);
                    body.push(0x6A);
                    emit_wasm_load(&mut body, stride, false);
                    emit_set(&mut body, rt2);
                    if mode == AddrMode::PostIndex {
                        body.extend_from_slice(&[0x20, LOCAL_TMP, 0x41]);
                        push_sleb(&mut body, offset);
                        body.push(0x6A);
                        emit_set_or_sp(&mut body, rn);
                    }
                }
                AArch64Inst::Stp { rt, rt2, rn, offset, stride, mode } => {
                    match mode {
                        AddrMode::Offset => {
                            emit_get_or_sp(&mut body, rn);
                            if offset != 0 {
                                body.push(0x41);
                                push_sleb(&mut body, offset);
                                body.push(0x6A);
                            }
                            body.extend_from_slice(&[0x21, LOCAL_TMP]);
                        }
                        AddrMode::PreIndex => {
                            emit_get_or_sp(&mut body, rn);
                            body.push(0x41);
                            push_sleb(&mut body, offset);
                            body.extend_from_slice(&[0x6A, 0x22, LOCAL_TMP]);
                            emit_set_or_sp(&mut body, rn);
                        }
                        AddrMode::PostIndex => {
                            emit_get_or_sp(&mut body, rn);
                            body.extend_from_slice(&[0x21, LOCAL_TMP]);
                        }
                    }
                    body.extend_from_slice(&[0x20, LOCAL_TMP]);
                    emit_get(&mut body, rt);
                    emit_wasm_store(&mut body, stride);
                    body.extend_from_slice(&[0x20, LOCAL_TMP, 0x41]);
                    push_sleb(&mut body, stride as i32);
                    body.push(0x6A);
                    emit_get(&mut body, rt2);
                    emit_wasm_store(&mut body, stride);
                    if mode == AddrMode::PostIndex {
                        body.extend_from_slice(&[0x20, LOCAL_TMP, 0x41]);
                        push_sleb(&mut body, offset);
                        body.push(0x6A);
                        emit_set_or_sp(&mut body, rn);
                    }
                }
                AArch64Inst::Ret => {
                    emit_get(&mut body, 0);
                    body.push(0x0F); // return
                }
                _ => {}
            }
        }
        emit_get(&mut body, 0);
        body.push(0x0B); // end

        push_uleb(&mut code_sec, body.len() as u32);
        code_sec.extend_from_slice(&body);
    }
    wasm.extend_from_slice(&section(10, &code_sec));
    wasm
}
