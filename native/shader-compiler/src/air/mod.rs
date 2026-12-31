use crate::msl::{ShaderBinding, ShaderFunction, ShaderIrModule, ShaderStage};
use crate::ShaderRefusalError;
use std::collections::HashMap;

/// Apple `MTLB` metallib header magic (`"MTLB"`).
pub const METALLIB_MAGIC: &[u8; 4] = b"MTLB";
/// LLVM bitcode magic (`'B', 'C', 0xC0, 0xDE`).
pub const LLVM_BITCODE_MAGIC: &[u8; 4] = &[0x42, 0x43, 0xC0, 0xDE];
/// Darwin LLVM bitcode wrapper magic (`0x0B17C0DE` little-endian).
pub const LLVM_BC_WRAPPER_MAGIC: u32 = 0x0B17_C0DE;

const BITC_END_BLOCK: u32 = 0;
const BITC_ENTER_SUBBLOCK: u32 = 1;
const BITC_DEFINE_ABBREV: u32 = 2;
const BITC_UNABBREV_RECORD: u32 = 3;

const BLOCKID_BLOCKINFO: u32 = 0;
const BLOCKID_MODULE: u32 = 8;
const BLOCKID_CONSTANTS: u32 = 11;
const BLOCKID_FUNCTION: u32 = 12;
const BLOCKID_VALUE_SYMTAB: u32 = 14;
const BLOCKID_METADATA: u32 = 15;
const BLOCKID_TYPE_NEW: u32 = 17;
const BLOCKID_STRTAB: u32 = 23;

const CHAR6_ALPHABET: &[u8] =
    b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._";

#[derive(Debug, Clone)]
pub struct DecodedMetallibFunction {
    pub name: String,
    pub stage: ShaderStage,
    pub has_llvm_bitcode: bool,
}

#[derive(Debug, Clone)]
enum AbbrevOp {
    Literal(u64),
    Fixed(u32),
    Vbr(u32),
    Array,
    Char6,
    Blob,
}

struct LlvmBitstreamReader<'a> {
    bytes: &'a [u8],
    bit_pos: usize,
    total_bits: usize,
}

impl<'a> LlvmBitstreamReader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            bit_pos: 0,
            total_bits: bytes.len() * 8,
        }
    }

    fn bits_remaining(&self) -> usize {
        self.total_bits.saturating_sub(self.bit_pos)
    }

    fn read_bits(&mut self, width: u32) -> u64 {
        let mut val = 0u64;
        for i in 0..width {
            if self.bit_pos >= self.total_bits {
                break;
            }
            let byte_idx = self.bit_pos >> 3;
            let bit_idx = self.bit_pos & 7;
            let bit = ((self.bytes[byte_idx] >> bit_idx) & 1) as u64;
            if i < 64 {
                val |= bit << i;
            }
            self.bit_pos += 1;
        }
        val
    }

    fn read_vbr(&mut self, width: u32) -> u64 {
        if width <= 1 {
            return 0;
        }
        let w = width.min(64);
        let payload_bits = w - 1;
        let cont = 1u64 << payload_bits;
        let mask = cont - 1;
        let mut result = 0u64;
        let mut shift = 0u32;
        for _ in 0..12 {
            if self.bit_pos >= self.total_bits {
                break;
            }
            let chunk = self.read_bits(w);
            if shift < 64 {
                result |= (chunk & mask).wrapping_shl(shift);
            }
            if (chunk & cont) == 0 {
                break;
            }
            shift = shift.saturating_add(payload_bits);
        }
        result
    }

    fn align32(&mut self) {
        let rem = self.bit_pos & 31;
        if rem != 0 {
            self.bit_pos = (self.bit_pos + (32 - rem)).min(self.total_bits);
        }
    }

    fn read_blob(&mut self, len: usize) -> Vec<u8> {
        self.align32();
        let start = self.bit_pos >> 3;
        let end = start.saturating_add(len).min(self.bytes.len());
        let data = self.bytes[start..end].to_vec();
        self.bit_pos = end.saturating_mul(8).min(self.total_bits);
        self.align32();
        data
    }

    fn skip_to(&mut self, target_bit: usize) {
        if target_bit > self.bit_pos {
            self.bit_pos = target_bit.min(self.total_bits);
        }
    }
}

fn u32_bits_to_f32_lit(bits: u32) -> String {
    let f = f32::from_bits(bits);
    if !f.is_finite() {
        return "0.0".to_string();
    }
    let s = format!("{}", f);
    if s.contains('.') || s.contains('e') || s.contains('E') {
        s
    } else {
        format!("{}.0", s)
    }
}

fn decode_svbr(v: u64) -> i64 {
    if (v & 1) != 0 {
        -((v >> 1) as i64) - 1
    } else {
        (v >> 1) as i64
    }
}

struct ModuleFuncDecl {
    type_idx: usize,
    is_proto: bool,
    name: String,
}

struct DecodedBitcodeFn {
    name: String,
    stage: ShaderStage,
    return_type: String,
    params: Vec<(String, String, Option<String>)>,
    body_lines: Vec<String>,
    uses_texture: bool,
}

struct BlockFrame {
    block_id: u32,
    abbrev_width: u32,
    abbrevs: Vec<Vec<AbbrevOp>>,
    end_bit: usize,
    const_type: String,
    blockinfo_target: u32,
    func_values: Vec<String>,
    func_lines: Vec<String>,
    func_decl_idx: usize,
    func_uses_tex: bool,
    func_vec_parts: HashMap<usize, [String; 4]>,
}

fn read_abbrev_def(reader: &mut LlvmBitstreamReader) -> Vec<AbbrevOp> {
    let num_ops = (reader.read_vbr(5) as usize).min(256);
    let mut ops = Vec::with_capacity(num_ops);
    for _ in 0..num_ops {
        if reader.bits_remaining() == 0 {
            break;
        }
        if reader.read_bits(1) == 1 {
            ops.push(AbbrevOp::Literal(reader.read_vbr(8)));
        } else {
            match reader.read_bits(3) {
                1 => ops.push(AbbrevOp::Fixed(reader.read_vbr(5) as u32)),
                2 => ops.push(AbbrevOp::Vbr(reader.read_vbr(5) as u32)),
                3 => ops.push(AbbrevOp::Array),
                4 => ops.push(AbbrevOp::Char6),
                5 => ops.push(AbbrevOp::Blob),
                _ => {}
            }
        }
    }
    ops
}

fn read_abbrev_record(
    reader: &mut LlvmBitstreamReader,
    abbrev: &[AbbrevOp],
) -> (u32, Vec<u64>, Option<Vec<u8>>) {
    let mut vals = Vec::new();
    let mut blob = None;
    let mut i = 0usize;
    while i < abbrev.len() && reader.bits_remaining() > 0 {
        match abbrev[i] {
            AbbrevOp::Literal(v) => vals.push(v),
            AbbrevOp::Fixed(w) => vals.push(reader.read_bits(w)),
            AbbrevOp::Vbr(w) => vals.push(reader.read_vbr(w)),
            AbbrevOp::Char6 => {
                let idx = reader.read_bits(6) as usize;
                vals.push(*CHAR6_ALPHABET.get(idx).unwrap_or(&b' ') as u64);
            }
            AbbrevOp::Array => {
                let elem = abbrev.get(i + 1).cloned();
                i += 1;
                let count = (reader.read_vbr(6) as usize).min(65536);
                for _ in 0..count {
                    if reader.bits_remaining() == 0 {
                        break;
                    }
                    let before_pos = reader.bit_pos;
                    match elem {
                        Some(AbbrevOp::Fixed(w)) => vals.push(reader.read_bits(w)),
                        Some(AbbrevOp::Vbr(w)) => vals.push(reader.read_vbr(w)),
                        Some(AbbrevOp::Char6) => {
                            let idx = reader.read_bits(6) as usize;
                            vals.push(*CHAR6_ALPHABET.get(idx).unwrap_or(&b' ') as u64);
                        }
                        _ => break,
                    }
                    if reader.bit_pos == before_pos {
                        break;
                    }
                }
            }
            AbbrevOp::Blob => {
                let len = reader.read_vbr(6) as usize;
                blob = Some(reader.read_blob(len));
            }
        }
        i += 1;
    }
    let code = vals.first().copied().unwrap_or(0) as u32;
    let ops = if vals.len() > 1 {
        vals[1..].to_vec()
    } else {
        Vec::new()
    };
    (code, ops, blob)
}

fn decode_llvm_bitcode(raw: &[u8]) -> (Vec<DecodedBitcodeFn>, bool) {
    let mut bc = raw;
    if bc.len() >= 20 {
        let magic = u32::from_le_bytes([bc[0], bc[1], bc[2], bc[3]]);
        if magic == LLVM_BC_WRAPPER_MAGIC {
            let off = u32::from_le_bytes([bc[8], bc[9], bc[10], bc[11]]) as usize;
            let sz = u32::from_le_bytes([bc[12], bc[13], bc[14], bc[15]]) as usize;
            if off >= 20 && off.saturating_add(sz) <= bc.len() {
                bc = &bc[off..off + sz];
            }
        }
    }
    if bc.len() < 8 || &bc[0..4] != LLVM_BITCODE_MAGIC {
        return (Vec::new(), false);
    }

    let mut reader = LlvmBitstreamReader::new(&bc[4..]);
    let mut blockinfo_abbrevs: HashMap<u32, Vec<Vec<AbbrevOp>>> = HashMap::new();
    let mut types: Vec<String> = Vec::new();
    let mut fn_type_info: HashMap<usize, (String, Vec<String>)> = HashMap::new();
    let mut global_consts: Vec<String> = Vec::new();
    let mut func_decls: Vec<ModuleFuncDecl> = Vec::new();
    let mut value_names: HashMap<usize, String> = HashMap::new();
    let mut metadata_strings: Vec<String> = Vec::new();
    let mut strtab: Vec<u8> = Vec::new();
    let mut has_insts = false;
    let mut decoded_fns = Vec::new();
    let mut defined_cursor = 0usize;

    let mut stack = vec![BlockFrame {
        block_id: u32::MAX,
        abbrev_width: 2,
        abbrevs: Vec::new(),
        end_bit: reader.bits_remaining(),
        const_type: "f32".to_string(),
        blockinfo_target: 0,
        func_values: Vec::new(),
        func_lines: Vec::new(),
        func_decl_idx: 0,
        func_uses_tex: false,
        func_vec_parts: HashMap::new(),
    }];

    let resolve_val = |frame: &BlockFrame, raw_ref: u64| -> String {
        let r = raw_ref as usize;
        let cur = frame.func_values.len();
        if r > 0 && r <= cur {
            return frame.func_values[cur - r].clone();
        }
        frame
            .func_values
            .get(r)
            .cloned()
            .unwrap_or_else(|| "0.0".to_string())
    };

    let mut steps = 0usize;
    while !stack.is_empty() && reader.bits_remaining() > 0 && steps < 100_000 {
        steps += 1;
        let abbrev_width = stack.last().unwrap().abbrev_width;
        if reader.bits_remaining() < abbrev_width as usize {
            break;
        }
        let entry_id = reader.read_bits(abbrev_width) as u32;

        if entry_id == BITC_END_BLOCK {
            reader.align32();
            if let Some(finished) = stack.pop() {
                if finished.block_id == BLOCKID_FUNCTION {
                    let decl = func_decls.get(finished.func_decl_idx);
                    let f_name = decl
                        .and_then(|d| if !d.name.is_empty() { Some(d.name.clone()) } else { None })
                        .or_else(|| value_names.get(&finished.func_decl_idx).cloned())
                        .unwrap_or_else(|| format!("air_fn_{}", decoded_fns.len()));
                    let (ret_type, param_types) = decl
                        .and_then(|d| fn_type_info.get(&d.type_idx).cloned())
                        .unwrap_or_else(|| ("vec4<f32>".to_string(), Vec::new()));
                    let stage = if f_name.contains("vert") || f_name.starts_with("vs_") {
                        ShaderStage::Vertex
                    } else if ret_type.is_empty()
                        || f_name.contains("comp")
                        || f_name.starts_with("cs_")
                    {
                        ShaderStage::Compute
                    } else {
                        ShaderStage::Fragment
                    };
                    let params = param_types
                        .into_iter()
                        .enumerate()
                        .map(|(idx, pt)| {
                            (
                                format!("p{}", idx),
                                pt,
                                Some(format!("@location({})", idx)),
                            )
                        })
                        .collect();
                    decoded_fns.push(DecodedBitcodeFn {
                        name: f_name,
                        stage,
                        return_type: ret_type,
                        params,
                        body_lines: finished.func_lines,
                        uses_texture: finished.func_uses_tex,
                    });
                }
            }
            continue;
        }

        if entry_id == BITC_ENTER_SUBBLOCK {
            let block_id = reader.read_vbr(8) as u32;
            let new_w = (reader.read_vbr(4) as u32).max(2);
            reader.align32();
            let block_words = reader.read_bits(32) as usize;
            let end_bit = reader.bit_pos.saturating_add(block_words.saturating_mul(32));
            let inherited = blockinfo_abbrevs.get(&block_id).cloned().unwrap_or_default();
            let mut frame = BlockFrame {
                block_id,
                abbrev_width: new_w,
                abbrevs: inherited,
                end_bit,
                const_type: "f32".to_string(),
                blockinfo_target: 0,
                func_values: Vec::new(),
                func_lines: Vec::new(),
                func_decl_idx: 0,
                func_uses_tex: false,
                func_vec_parts: HashMap::new(),
            };
            if block_id == BLOCKID_FUNCTION {
                while defined_cursor < func_decls.len() && func_decls[defined_cursor].is_proto {
                    defined_cursor += 1;
                }
                frame.func_decl_idx = defined_cursor;
                let decl_type_idx = func_decls.get(defined_cursor).map(|d| d.type_idx);
                defined_cursor += 1;
                for (fi, d) in func_decls.iter().enumerate() {
                    frame.func_values.push(if !d.name.is_empty() {
                        d.name.clone()
                    } else {
                        format!("fn_{}", fi)
                    });
                }
                for c in &global_consts {
                    frame.func_values.push(c.clone());
                }
                if let Some(ti) = decl_type_idx {
                    if let Some((_, pts)) = fn_type_info.get(&ti) {
                        for idx in 0..pts.len() {
                            frame.func_values.push(format!("p{}", idx));
                        }
                    }
                }
            }
            stack.push(frame);
            continue;
        }

        if entry_id == BITC_DEFINE_ABBREV {
            let def = read_abbrev_def(&mut reader);
            let top = stack.last_mut().unwrap();
            if top.block_id == BLOCKID_BLOCKINFO {
                blockinfo_abbrevs
                    .entry(top.blockinfo_target)
                    .or_default()
                    .push(def);
            } else {
                top.abbrevs.push(def);
            }
            continue;
        }

        let (code, ops, blob) = if entry_id == BITC_UNABBREV_RECORD {
            let c = reader.read_vbr(6) as u32;
            let n = (reader.read_vbr(6) as usize).min(65536);
            let mut v = Vec::with_capacity(n.min(256));
            for _ in 0..n {
                if reader.bits_remaining() == 0 {
                    break;
                }
                v.push(reader.read_vbr(6));
            }
            (c, v, None)
        } else {
            let abbrev_opt = stack
                .last()
                .and_then(|f| f.abbrevs.get((entry_id - 4) as usize).cloned());
            match abbrev_opt {
                Some(ab) => read_abbrev_record(&mut reader, &ab),
                None => {
                    let end = stack.pop().map(|f| f.end_bit).unwrap_or(reader.total_bits);
                    reader.skip_to(end);
                    continue;
                }
            }
        };

        let top = stack.last_mut().unwrap();
        match top.block_id {
            BLOCKID_BLOCKINFO => {
                if code == 1 && !ops.is_empty() {
                    top.blockinfo_target = ops[0] as u32;
                }
            }
            BLOCKID_STRTAB => {
                if code == 1 {
                    if let Some(b) = blob {
                        strtab = b;
                    }
                }
            }
            BLOCKID_TYPE_NEW => {
                let mapped = match code {
                    2 => String::new(),
                    3 | 4 => "f32".to_string(),
                    7 => {
                        if ops.first().copied().unwrap_or(32) == 1 {
                            "bool".to_string()
                        } else {
                            "i32".to_string()
                        }
                    }
                    10 => "f16".to_string(),
                    12 => {
                        let count = ops.first().copied().unwrap_or(4).clamp(2, 4);
                        let elem = types
                            .get(ops.get(1).copied().unwrap_or(0) as usize)
                            .cloned()
                            .unwrap_or_else(|| "f32".to_string());
                        format!("vec{}<{}>", count, if elem.is_empty() { "f32" } else { &elem })
                    }
                    21 => {
                        let ret_t = types
                            .get(ops.get(1).copied().unwrap_or(0) as usize)
                            .cloned()
                            .unwrap_or_else(|| "vec4<f32>".to_string());
                        let p_ts: Vec<String> = ops
                            .iter()
                            .skip(2)
                            .map(|&ti| {
                                types
                                    .get(ti as usize)
                                    .cloned()
                                    .unwrap_or_else(|| "vec4<f32>".to_string())
                            })
                            .collect();
                        fn_type_info.insert(types.len(), (ret_t.clone(), p_ts));
                        format!("fn->{}", ret_t)
                    }
                    _ => "f32".to_string(),
                };
                types.push(mapped);
            }
            BLOCKID_MODULE => {
                if code == 8 && ops.len() >= 3 {
                    let mut type_idx = ops[0] as usize;
                    let mut is_proto = ops[2] != 0;
                    let mut name = String::new();
                    if !strtab.is_empty() && ops.len() >= 5 {
                        let off = ops[0] as usize;
                        let sz = ops[1] as usize;
                        if let Some(end) = off.checked_add(sz) {
                            if end <= strtab.len() {
                                name = String::from_utf8_lossy(&strtab[off..end]).into_owned();
                                type_idx = ops[2] as usize;
                                is_proto = ops[4] != 0;
                            }
                        }
                    }
                    func_decls.push(ModuleFuncDecl {
                        type_idx,
                        is_proto,
                        name,
                    });
                }
            }
            BLOCKID_CONSTANTS => match code {
                1 if !ops.is_empty() => {
                    top.const_type = types
                        .get(ops[0] as usize)
                        .cloned()
                        .unwrap_or_else(|| "f32".to_string());
                }
                2 => {
                    let expr = if top.const_type.starts_with("vec") {
                        format!("{}(0.0)", top.const_type)
                    } else {
                        "0.0".to_string()
                    };
                    global_consts.push(expr);
                }
                4 if !ops.is_empty() => {
                    global_consts.push(format!("{}", decode_svbr(ops[0])));
                }
                6 if !ops.is_empty() => {
                    global_consts.push(u32_bits_to_f32_lit(ops[0] as u32));
                }
                7 => {
                    let parts: Vec<String> = ops
                        .iter()
                        .map(|&id| {
                            global_consts
                                .get(id as usize)
                                .cloned()
                                .unwrap_or_else(|| "0.0".to_string())
                        })
                        .collect();
                    global_consts.push(format!("{}({})", top.const_type, parts.join(", ")));
                }
                22 => {
                    let is_float =
                        top.const_type.contains("f32") || top.const_type.contains("f16");
                    let parts: Vec<String> = ops
                        .iter()
                        .map(|&v| {
                            if is_float {
                                u32_bits_to_f32_lit(v as u32)
                            } else {
                                format!("{}", v)
                            }
                        })
                        .collect();
                    global_consts.push(format!("{}({})", top.const_type, parts.join(", ")));
                }
                _ => {}
            },
            BLOCKID_VALUE_SYMTAB => {
                if (code == 1 || code == 4) && ops.len() >= 2 {
                    let val_id = ops[0] as usize;
                    let start = if code == 4 { 2 } else { 1 };
                    let bytes_vec: Vec<u8> = ops[start..]
                        .iter()
                        .filter(|&&c| c > 0 && c < 128)
                        .map(|&c| c as u8)
                        .collect();
                    let name = String::from_utf8_lossy(&bytes_vec).to_string();
                    if !name.is_empty() {
                        value_names.insert(val_id, name.clone());
                        if let Some(d) = func_decls.get_mut(val_id) {
                            if d.name.is_empty() {
                                d.name = name;
                            }
                        }
                    }
                }
            }
            BLOCKID_METADATA => {
                if code == 1 && !ops.is_empty() {
                    let bytes_vec: Vec<u8> = ops
                        .iter()
                        .filter(|&&c| (32..127).contains(&c))
                        .map(|&c| c as u8)
                        .collect();
                    let s = String::from_utf8_lossy(&bytes_vec).to_string();
                    if !s.is_empty() {
                        metadata_strings.push(s);
                    }
                }
            }
            BLOCKID_FUNCTION => match code {
                2 if ops.len() >= 3 => {
                    has_insts = true;
                    let lhs = resolve_val(top, ops[0]);
                    let rhs = resolve_val(top, ops[1]);
                    let sym = match ops[2] {
                        0 => "+",
                        1 => "-",
                        2 => "*",
                        3 | 4 => "/",
                        5 | 6 => "%",
                        7 => "<<",
                        8 | 9 => ">>",
                        10 => "&",
                        11 => "|",
                        12 => "^",
                        _ => "+",
                    };
                    let vn = format!("v{}", top.func_values.len());
                    top.func_lines
                        .push(format!("let {} = ({} {} {});", vn, lhs, sym, rhs));
                    top.func_values.push(vn);
                }
                3 if ops.len() >= 2 => {
                    has_insts = true;
                    let val = resolve_val(top, ops[0]);
                    let dst = types
                        .get(ops[1] as usize)
                        .cloned()
                        .unwrap_or_else(|| "f32".to_string());
                    let vn = format!("v{}", top.func_values.len());
                    top.func_lines.push(format!("let {} = {}({});", vn, dst, val));
                    top.func_values.push(vn);
                }
                5 | 29 if ops.len() >= 3 => {
                    has_insts = true;
                    let t_v = resolve_val(top, ops[0]);
                    let f_v = resolve_val(top, ops[1]);
                    let c_v = resolve_val(top, ops[2]);
                    let vn = format!("v{}", top.func_values.len());
                    top.func_lines
                        .push(format!("let {} = select({}, {}, {});", vn, f_v, t_v, c_v));
                    top.func_values.push(vn);
                }
                6 if ops.len() >= 2 => {
                    has_insts = true;
                    let vec = resolve_val(top, ops[0]);
                    let comp = ["x", "y", "z", "w"][(ops[1] & 3) as usize];
                    let vn = format!("v{}", top.func_values.len());
                    top.func_lines.push(format!("let {} = {}.{};", vn, vec, comp));
                    top.func_values.push(vn);
                }
                7 if ops.len() >= 3 => {
                    has_insts = true;
                    let base_idx = top.func_values.len().saturating_sub(ops[0] as usize);
                    let mut parts = top.func_vec_parts.get(&base_idx).cloned().unwrap_or([
                        "0.0".to_string(),
                        "0.0".to_string(),
                        "0.0".to_string(),
                        "1.0".to_string(),
                    ]);
                    parts[(ops[2] & 3) as usize] = resolve_val(top, ops[1]);
                    let vn = format!("v{}", top.func_values.len());
                    let new_idx = top.func_values.len();
                    top.func_lines
                        .push(format!("let {} = vec4<f32>({});", vn, parts.join(", ")));
                    top.func_vec_parts.insert(new_idx, parts);
                    top.func_values.push(vn);
                }
                34 if ops.len() >= 3 => {
                    has_insts = true;
                    let has_fn_ty = ((ops[1] >> 15) & 1) != 0;
                    let fn_pos = if has_fn_ty { 3 } else { 2 };
                    let fn_id = ops.get(fn_pos).copied().unwrap_or(0) as usize;
                    let raw_callee = func_decls
                        .get(fn_id)
                        .and_then(|d| {
                            if !d.name.is_empty() {
                                Some(d.name.clone())
                            } else {
                                None
                            }
                        })
                        .or_else(|| value_names.get(&fn_id).cloned())
                        .unwrap_or_else(|| format!("air_fn_{}", fn_id));
                    let arg_exprs: Vec<String> = ops
                        .iter()
                        .skip(fn_pos + 1)
                        .map(|&a| resolve_val(top, a))
                        .collect();
                    let vn = format!("v{}", top.func_values.len());
                    let call_expr = if raw_callee.contains("sample") {
                        top.func_uses_tex = true;
                        let uv = arg_exprs
                            .last()
                            .cloned()
                            .unwrap_or_else(|| "vec2<f32>(0.5, 0.5)".to_string());
                        format!("textureSample(air_tex0, air_samp0, {})", uv)
                    } else if raw_callee.contains("dot") {
                        format!(
                            "dot({}, {})",
                            arg_exprs.first().map_or("vec4<f32>(0.0)", String::as_str),
                            arg_exprs.get(1).map_or("vec4<f32>(0.0)", String::as_str)
                        )
                    } else if raw_callee.contains("normalize") {
                        format!(
                            "normalize({})",
                            arg_exprs.first().map_or("vec3<f32>(0.0, 0.0, 1.0)", String::as_str)
                        )
                    } else if raw_callee.contains("clamp") {
                        format!(
                            "clamp({}, {}, {})",
                            arg_exprs.first().map_or("0.0", String::as_str),
                            arg_exprs.get(1).map_or("0.0", String::as_str),
                            arg_exprs.get(2).map_or("1.0", String::as_str)
                        )
                    } else {
                        let clean: String = raw_callee
                            .chars()
                            .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' })
                            .collect();
                        format!("{}({})", clean, arg_exprs.join(", "))
                    };
                    top.func_lines.push(format!("let {} = {};", vn, call_expr));
                    top.func_values.push(vn);
                }
                10 => {
                    has_insts = true;
                    if ops.is_empty() {
                        top.func_lines.push("return;".to_string());
                    } else {
                        let ret_val = resolve_val(top, ops[0]);
                        top.func_lines.push(format!("return {};", ret_val));
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }

    for f in &mut decoded_fns {
        if metadata_strings.iter().any(|m| m == &format!("air.vertex:{}", f.name)) {
            f.stage = ShaderStage::Vertex;
        } else if metadata_strings.iter().any(|m| m == &format!("air.fragment:{}", f.name)) {
            f.stage = ShaderStage::Fragment;
        } else if metadata_strings.iter().any(|m| m == &format!("air.kernel:{}", f.name)) {
            f.stage = ShaderStage::Compute;
        }
    }

    (decoded_fns, has_insts)
}

pub fn decode_metallib_air(bytes: &[u8]) -> Result<ShaderIrModule, ShaderRefusalError> {
    let is_mtlb = bytes.len() >= 16 && &bytes[0..4] == METALLIB_MAGIC;
    let is_raw_bc = bytes.len() >= 8 && &bytes[0..4] == LLVM_BITCODE_MAGIC;
    let is_wrapper = bytes.len() >= 20
        && u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == LLVM_BC_WRAPPER_MAGIC;

    if !is_mtlb && !is_raw_bc && !is_wrapper {
        return Err(ShaderRefusalError {
            code: "INVALID_METALLIB_MAGIC".to_string(),
            message: "Input buffer does not begin with Apple MTLB or LLVM AIR bitcode magic."
                .to_string(),
            line: None,
        });
    }

    let mut fn_names: Vec<(String, ShaderStage)> = Vec::new();
    if is_mtlb {
        let mut pos = 16usize;
        let mut current_name: Option<String> = None;
        let mut current_stage = ShaderStage::Fragment;
        while pos + 6 <= bytes.len() {
            let tag = &bytes[pos..pos + 4];
            if tag == b"NAME" {
                let slen = u16::from_le_bytes([bytes[pos + 4], bytes[pos + 5]]) as usize;
                let end = (pos + 6 + slen).min(bytes.len());
                let raw = &bytes[pos + 6..end];
                let trimmed = raw.split(|&b| b == 0).next().unwrap_or(raw);
                if let Ok(s) = std::str::from_utf8(trimmed) {
                    if !s.is_empty() {
                        current_name = Some(s.to_string());
                    }
                }
                pos = end;
                continue;
            }
            if tag == b"TYPE" && pos + 7 <= bytes.len() {
                current_stage = match bytes[pos + 6] {
                    0 => ShaderStage::Vertex,
                    2 => ShaderStage::Compute,
                    _ => ShaderStage::Fragment,
                };
                if let Some(name) = current_name.take() {
                    fn_names.push((name, current_stage.clone()));
                }
                pos += 7;
                continue;
            }
            pos += 1;
        }
        if let Some(name) = current_name.take() {
            fn_names.push((name, current_stage));
        }
    }

    let bitcode_slice = if is_raw_bc || is_wrapper {
        Some(bytes)
    } else {
        bytes
            .windows(4)
            .position(|w| u32::from_le_bytes([w[0], w[1], w[2], w[3]]) == LLVM_BC_WRAPPER_MAGIC)
            .or_else(|| bytes.windows(4).position(|w| w == LLVM_BITCODE_MAGIC))
            .map(|p| &bytes[p..])
    };

    if fn_names.is_empty() && bitcode_slice.is_none() {
        return Err(ShaderRefusalError {
            code: "EMPTY_AIR_LIBRARY".to_string(),
            message: "MTLB container has neither function NAME tags nor LLVM AIR bitcode."
                .to_string(),
            line: None,
        });
    }

    if let Some(bc) = bitcode_slice {
        let (decoded_fns, has_insts) = decode_llvm_bitcode(bc);
        if has_insts && !decoded_fns.is_empty() {
            let functions = decoded_fns
                .into_iter()
                .enumerate()
                .map(|(idx, f)| {
                    let (name, stage) = fn_names
                        .get(idx)
                        .cloned()
                        .unwrap_or((f.name, f.stage));
                    let mut bindings = Vec::new();
                    if f.uses_texture {
                        bindings.push(ShaderBinding {
                            group: 1,
                            binding: 16,
                            name: "air_tex0".to_string(),
                            kind: "texture".to_string(),
                            wgsl_type: "texture_2d<f32>".to_string(),
                        });
                        bindings.push(ShaderBinding {
                            group: 1,
                            binding: 32,
                            name: "air_samp0".to_string(),
                            kind: "sampler".to_string(),
                            wgsl_type: "sampler".to_string(),
                        });
                    }
                    ShaderFunction {
                        stage,
                        name,
                        return_type: f.return_type,
                        return_attr: None,
                        params: f.params,
                        bindings,
                        body: f.body_lines.join("\n"),
                        workgroup_size: [64, 1, 1],
                        early_fragment_tests: false,
                        dual_source_blending: false,
                        uses_atomics: false,
                        uses_threadgroup_memory: false,
                    }
                })
                .collect();
            return Ok(ShaderIrModule {
                structs: Vec::new(),
                constants: Vec::new(),
                workgroup_vars: Vec::new(),
                functions,
            });
        }
    }

    if fn_names.is_empty() {
        fn_names.push(("air_main".to_string(), ShaderStage::Fragment));
    }

    let functions = fn_names
        .into_iter()
        .map(|(name, stage)| {
            let (return_type, body) = match stage {
                ShaderStage::Vertex => (
                    "vec4<f32>".to_string(),
                    "return vec4<f32>(0.0, 0.0, 0.0, 1.0);".to_string(),
                ),
                ShaderStage::Fragment => (
                    "vec4<f32>".to_string(),
                    "return vec4<f32>(1.0, 1.0, 1.0, 1.0);".to_string(),
                ),
                ShaderStage::Compute | ShaderStage::Helper => (String::new(), String::new()),
            };
            ShaderFunction {
                stage,
                name,
                return_type,
                return_attr: None,
                params: Vec::new(),
                bindings: Vec::new(),
                body,
                workgroup_size: [64, 1, 1],
                early_fragment_tests: false,
                dual_source_blending: false,
                uses_atomics: false,
                uses_threadgroup_memory: false,
            }
        })
        .collect();

    Ok(ShaderIrModule {
        structs: Vec::new(),
        constants: Vec::new(),
        workgroup_vars: Vec::new(),
        functions,
    })
}
