use crate::ShaderRefusalError;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShaderStage {
    Vertex,
    Fragment,
    Compute,
    Helper,
}

#[derive(Debug, Clone)]
pub struct ShaderStructField {
    pub name: String,
    pub wgsl_type: String,
    pub attr: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ShaderStruct {
    pub name: String,
    pub fields: Vec<ShaderStructField>,
}

#[derive(Debug, Clone)]
pub struct ShaderGlobalConst {
    pub name: String,
    pub wgsl_type: String,
    pub init_expr: String,
}

#[derive(Debug, Clone)]
pub struct ShaderWorkgroupVar {
    pub name: String,
    pub wgsl_type: String,
}

#[derive(Debug, Clone)]
pub struct ShaderBinding {
    pub group: u32,
    pub binding: u32,
    pub name: String,
    pub kind: String, // uniform | storage | storage_read | texture | depth_texture | cube_texture | sampler
    pub wgsl_type: String,
}

#[derive(Debug, Clone)]
pub struct ShaderFunction {
    pub stage: ShaderStage,
    pub name: String,
    pub return_type: String,
    pub return_attr: Option<String>,
    pub params: Vec<(String, String, Option<String>)>,
    pub bindings: Vec<ShaderBinding>,
    pub body: String,
    pub workgroup_size: [u32; 3],
    pub early_fragment_tests: bool,
    pub dual_source_blending: bool,
    pub uses_atomics: bool,
    pub uses_threadgroup_memory: bool,
}

#[derive(Debug, Clone)]
pub struct ShaderIrModule {
    pub structs: Vec<ShaderStruct>,
    pub constants: Vec<ShaderGlobalConst>,
    pub workgroup_vars: Vec<ShaderWorkgroupVar>,
    pub functions: Vec<ShaderFunction>,
}

// ============================================================================
// MSL Lexer
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
enum TokKind {
    Ident,
    Number,
    Punct,
    Eof,
}

#[derive(Debug, Clone)]
struct Token {
    kind: TokKind,
    text: String,
    line: usize,
}

const MULTI_PUNCT: &[&str] = &[
    "<<=", ">>=", "[[", "]]", "::", "->", "<=", ">=", "==", "!=", "&&", "||", "<<", ">>", "+=",
    "-=", "*=", "/=", "%=", "&=", "|=", "^=", "++", "--",
];

fn tokenize_msl(source: &str) -> Vec<Token> {
    let bytes = source.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut line = 1usize;
    let mut out = Vec::new();

    while i < len {
        let b = bytes[i];
        if b == b' ' || b == b'\t' || b == b'\r' {
            i += 1;
            continue;
        }
        if b == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        // Line comment
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        // Block comment
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            let mut closed = false;
            while i + 1 < len {
                if bytes[i] == b'\n' {
                    line += 1;
                }
                if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    i += 2;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                if i < len && bytes[i] == b'\n' {
                    line += 1;
                }
                i = len;
            }
            continue;
        }
        // Preprocessor directive
        if b == b'#' {
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len && bytes[i + 1] == b'\n' {
                    line += 1;
                    i += 2;
                    continue;
                }
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        // Identifier
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            out.push(Token {
                kind: TokKind::Ident,
                text: source[start..i].to_string(),
                line,
            });
            continue;
        }
        // Number literal
        if b.is_ascii_digit() || (b == b'.' && i + 1 < len && bytes[i + 1].is_ascii_digit()) {
            let start = i;
            if b == b'0' && i + 1 < len && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X') {
                i += 2;
                while i < len && bytes[i].is_ascii_hexdigit() {
                    i += 1;
                }
            } else {
                while i < len && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i < len && bytes[i] == b'.' {
                    i += 1;
                    while i < len && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                if i < len && (bytes[i] == b'e' || bytes[i] == b'E') {
                    i += 1;
                    if i < len && (bytes[i] == b'+' || bytes[i] == b'-') {
                        i += 1;
                    }
                    while i < len && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                }
            }
            while i < len && matches!(bytes[i], b'u' | b'U' | b'f' | b'F' | b'h' | b'H' | b'l' | b'L')
            {
                i += 1;
            }
            out.push(Token {
                kind: TokKind::Number,
                text: source[start..i].to_string(),
                line,
            });
            continue;
        }
        // Multi-char punctuation
        let mut matched = None;
        for p in MULTI_PUNCT {
            if source[i..].starts_with(p) {
                matched = Some(*p);
                break;
            }
        }
        if let Some(p) = matched {
            out.push(Token {
                kind: TokKind::Punct,
                text: p.to_string(),
                line,
            });
            i += p.len();
            continue;
        }
        // Single char punctuation
        let step = source[i..].chars().next().map_or(1, char::len_utf8);
        out.push(Token {
            kind: TokKind::Punct,
            text: source[i..i + step].to_string(),
            line,
        });
        i += step;
    }

    out.push(Token {
        kind: TokKind::Eof,
        text: String::new(),
        line,
    });
    out
}

// ============================================================================
// AST Types
// ============================================================================

#[derive(Debug, Clone)]
struct MslAttr {
    name: String,
    args: Vec<String>,
}

#[derive(Debug, Clone)]
struct MslType {
    address_space: Option<String>,
    is_const: bool,
    base_name: String,
    template_args: Vec<String>,
    is_pointer: bool,
    array_size: Option<String>,
}

#[derive(Debug, Clone)]
struct MslField {
    name: String,
    ty: MslType,
    attrs: Vec<MslAttr>,
}

#[derive(Debug, Clone)]
struct MslStructAst {
    name: String,
    fields: Vec<MslField>,
}

#[derive(Debug, Clone)]
struct MslGlobalConstAst {
    name: String,
    ty: MslType,
    init: MslExpr,
}

#[derive(Debug, Clone)]
struct MslParamAst {
    name: String,
    ty: MslType,
    attrs: Vec<MslAttr>,
}

#[derive(Debug, Clone)]
struct MslFuncAst {
    stage: ShaderStage,
    pre_attrs: Vec<MslAttr>,
    return_type: MslType,
    return_attrs: Vec<MslAttr>,
    name: String,
    params: Vec<MslParamAst>,
    body: Vec<MslStmt>,
}

#[derive(Debug, Clone)]
enum MslTopDecl {
    Struct(MslStructAst),
    GlobalConst(MslGlobalConstAst),
    Function(MslFuncAst),
}

#[derive(Debug, Clone)]
struct VarDeclarator {
    name: String,
    array_size: Option<String>,
    init: Option<MslExpr>,
    ctor_args: Option<Vec<MslExpr>>,
}

#[derive(Debug, Clone)]
enum MslStmt {
    Block(Vec<MslStmt>),
    VarDecl {
        ty: MslType,
        decls: Vec<VarDeclarator>,
    },
    If {
        cond: MslExpr,
        then_branch: Box<MslStmt>,
        else_branch: Option<Box<MslStmt>>,
    },
    For {
        init: Option<Box<MslStmt>>,
        cond: Option<MslExpr>,
        update: Option<MslExpr>,
        body: Box<MslStmt>,
    },
    While {
        cond: MslExpr,
        body: Box<MslStmt>,
    },
    DoWhile {
        body: Box<MslStmt>,
        cond: MslExpr,
    },
    Return(Option<MslExpr>),
    Break,
    Continue,
    Discard,
    Expr(MslExpr),
    Empty,
}

#[derive(Debug, Clone)]
enum MslExpr {
    Ident(String),
    Number(String),
    Bool(bool),
    Unary {
        op: String,
        operand: Box<MslExpr>,
    },
    PostfixUpdate {
        op: String,
        operand: Box<MslExpr>,
    },
    Binary {
        op: String,
        left: Box<MslExpr>,
        right: Box<MslExpr>,
    },
    Assign {
        op: String,
        target: Box<MslExpr>,
        value: Box<MslExpr>,
    },
    Ternary {
        cond: Box<MslExpr>,
        then_expr: Box<MslExpr>,
        else_expr: Box<MslExpr>,
    },
    Call {
        callee: String,
        template_args: Vec<String>,
        args: Vec<MslExpr>,
    },
    MethodCall {
        object: Box<MslExpr>,
        method: String,
        args: Vec<MslExpr>,
    },
    Member {
        object: Box<MslExpr>,
        property: String,
    },
    Index {
        object: Box<MslExpr>,
        index: Box<MslExpr>,
    },
    Cast {
        target_type: String,
        expr: Box<MslExpr>,
    },
    InitList(Vec<MslExpr>),
    Paren(Box<MslExpr>),
}

// ============================================================================
// Type Mapping
// ============================================================================

fn is_msl_primitive_type(name: &str) -> bool {
    let s = name.strip_prefix("metal::").unwrap_or(name);
    matches!(
        s,
        "void"
            | "bool"
            | "bool2"
            | "bool3"
            | "bool4"
            | "char"
            | "uchar"
            | "short"
            | "ushort"
            | "int"
            | "uint"
            | "long"
            | "ulong"
            | "int32_t"
            | "uint32_t"
            | "int64_t"
            | "uint64_t"
            | "size_t"
            | "float"
            | "half"
            | "float2"
            | "float3"
            | "float4"
            | "packed_float2"
            | "packed_float3"
            | "packed_float4"
            | "half2"
            | "half3"
            | "half4"
            | "int2"
            | "int3"
            | "int4"
            | "uint2"
            | "uint3"
            | "uint4"
            | "float2x2"
            | "float2x3"
            | "float2x4"
            | "float3x2"
            | "float3x3"
            | "float3x4"
            | "float4x2"
            | "float4x3"
            | "float4x4"
            | "half2x2"
            | "half3x3"
            | "half4x4"
            | "atomic_uint"
            | "atomic_int"
            | "sampler"
            | "texture1d"
            | "texture2d"
            | "texture2d_array"
            | "texture2d_ms"
            | "texture3d"
            | "texturecube"
            | "depth2d"
            | "depth2d_array"
            | "depthcube"
            | "array"
            | "vec"
    )
}

fn is_qualifier(s: &str) -> bool {
    matches!(
        s,
        "const"
            | "constexpr"
            | "device"
            | "constant"
            | "threadgroup"
            | "thread"
            | "static"
            | "inline"
    )
}

pub fn map_msl_type_to_wgsl(raw: &str) -> String {
    let t = raw
        .replace("metal::", "")
        .replace("const ", "")
        .replace("device ", "")
        .replace("constant ", "")
        .replace("threadgroup ", "")
        .replace("thread ", "")
        .replace('*', "")
        .replace('&', "")
        .trim()
        .to_string();
    match t.as_str() {
        "void" => String::new(),
        "float" => "f32".to_string(),
        "half" => "f16".to_string(),
        "int" | "int32_t" | "int64_t" | "long" | "short" | "char" => "i32".to_string(),
        "uint" | "uint32_t" | "uint64_t" | "ulong" | "ushort" | "uchar" | "size_t" => {
            "u32".to_string()
        }
        "bool" => "bool".to_string(),
        "bool2" => "vec2<bool>".to_string(),
        "bool3" => "vec3<bool>".to_string(),
        "bool4" => "vec4<bool>".to_string(),
        "float2" | "packed_float2" => "vec2<f32>".to_string(),
        "float3" | "packed_float3" => "vec3<f32>".to_string(),
        "float4" | "packed_float4" => "vec4<f32>".to_string(),
        "half2" => "vec2<f16>".to_string(),
        "half3" => "vec3<f16>".to_string(),
        "half4" => "vec4<f16>".to_string(),
        "int2" => "vec2<i32>".to_string(),
        "int3" => "vec3<i32>".to_string(),
        "int4" => "vec4<i32>".to_string(),
        "uint2" => "vec2<u32>".to_string(),
        "uint3" => "vec3<u32>".to_string(),
        "uint4" => "vec4<u32>".to_string(),
        "float2x2" => "mat2x2<f32>".to_string(),
        "float2x3" => "mat2x3<f32>".to_string(),
        "float2x4" => "mat2x4<f32>".to_string(),
        "float3x2" => "mat3x2<f32>".to_string(),
        "float3x3" => "mat3x3<f32>".to_string(),
        "float3x4" => "mat3x4<f32>".to_string(),
        "float4x2" => "mat4x2<f32>".to_string(),
        "float4x3" => "mat4x3<f32>".to_string(),
        "float4x4" => "mat4x4<f32>".to_string(),
        "half2x2" => "mat2x2<f16>".to_string(),
        "half3x3" => "mat3x3<f16>".to_string(),
        "half4x4" => "mat4x4<f16>".to_string(),
        "atomic_uint" => "atomic<u32>".to_string(),
        "atomic_int" => "atomic<i32>".to_string(),
        "sampler" => "sampler".to_string(),
        other if other.starts_with("texture2d<") => {
            if other.contains("write") && !other.contains("read_write") {
                "texture_storage_2d<rgba8unorm, write>".to_string()
            } else {
                "texture_2d<f32>".to_string()
            }
        }
        other if other.starts_with("depth2d<") => "texture_depth_2d".to_string(),
        other if other.starts_with("texturecube<") => "texture_cube<f32>".to_string(),
        other if other.starts_with("texture3d<") => "texture_3d<f32>".to_string(),
        other => other.to_string(),
    }
}

fn map_msl_type_node(ty: &MslType) -> String {
    let base = ty.base_name.strip_prefix("metal::").unwrap_or(&ty.base_name);
    if base == "texture2d" || base == "texture2d_ms" {
        let elem = map_msl_type_to_wgsl(ty.template_args.first().map_or("float", String::as_str));
        let access = ty.template_args.get(1).map_or("", String::as_str);
        if access.contains("write") && !access.contains("read_write") {
            let fmt = match elem.as_str() {
                "u32" => "rgba32uint",
                "i32" => "rgba32sint",
                _ => "rgba8unorm",
            };
            return format!("texture_storage_2d<{}, write>", fmt);
        }
        let wgsl_e = if elem == "f16" || elem.is_empty() { "f32" } else { elem.as_str() };
        return if base == "texture2d_ms" {
            format!("texture_multisampled_2d<{}>", wgsl_e)
        } else {
            format!("texture_2d<{}>", wgsl_e)
        };
    }
    if base == "texture2d_array" {
        return "texture_2d_array<f32>".to_string();
    }
    if base == "depth2d" {
        return "texture_depth_2d".to_string();
    }
    if base == "texturecube" {
        return "texture_cube<f32>".to_string();
    }
    if base == "texture3d" {
        return "texture_3d<f32>".to_string();
    }
    if base == "array" && ty.template_args.len() >= 2 {
        return format!(
            "array<{}, {}>",
            map_msl_type_to_wgsl(&ty.template_args[0]),
            ty.template_args[1]
        );
    }
    let mapped = map_msl_type_to_wgsl(base);
    if let Some(sz) = &ty.array_size {
        if !sz.is_empty() {
            return format!("array<{}, {}>", mapped, sz);
        }
    }
    mapped
}

// ============================================================================
// Recursive-Descent Parser
// ============================================================================

struct MslParser {
    tokens: Vec<Token>,
    pos: usize,
    struct_names: HashSet<String>,
}

impl MslParser {
    fn new(tokens: Vec<Token>) -> Self {
        Self {
            tokens,
            pos: 0,
            struct_names: HashSet::new(),
        }
    }

    fn peek(&self, offset: usize) -> &Token {
        let idx = (self.pos + offset).min(self.tokens.len().saturating_sub(1));
        &self.tokens[idx]
    }

    fn next_tok(&mut self) -> Token {
        let tok = self.peek(0).clone();
        if self.pos + 1 < self.tokens.len() {
            self.pos += 1;
        }
        tok
    }

    fn match_punct(&mut self, p: &str) -> bool {
        if self.peek(0).kind == TokKind::Punct && self.peek(0).text == p {
            self.next_tok();
            true
        } else {
            false
        }
    }

    fn match_ident(&mut self, s: &str) -> bool {
        if self.peek(0).kind == TokKind::Ident && self.peek(0).text == s {
            self.next_tok();
            true
        } else {
            false
        }
    }

    fn expect_punct(&mut self, p: &str) -> Result<(), ShaderRefusalError> {
        if self.match_punct(p) {
            Ok(())
        } else {
            let t = self.peek(0);
            Err(ShaderRefusalError {
                code: "MSL_PARSE_ERROR".to_string(),
                message: format!("Expected '{}', got '{}'", p, t.text),
                line: Some(t.line),
            })
        }
    }

    fn expect_ident(&mut self) -> Result<String, ShaderRefusalError> {
        let t = self.peek(0).clone();
        if t.kind == TokKind::Ident {
            self.next_tok();
            Ok(t.text)
        } else {
            Err(ShaderRefusalError {
                code: "MSL_PARSE_ERROR".to_string(),
                message: format!("Expected identifier, got '{}'", t.text),
                line: Some(t.line),
            })
        }
    }

    fn parse_qualified_ident(&mut self) -> Result<String, ShaderRefusalError> {
        let mut name = self.expect_ident()?;
        while self.match_punct("::") {
            name.push_str("::");
            name.push_str(&self.expect_ident()?);
        }
        Ok(name)
    }

    fn parse_attributes(&mut self) -> Result<Vec<MslAttr>, ShaderRefusalError> {
        let mut attrs = Vec::new();
        while self.match_punct("[[") {
            while self.peek(0).kind != TokKind::Eof
                && !(self.peek(0).kind == TokKind::Punct && self.peek(0).text == "]]")
            {
                let name = self.parse_qualified_ident()?;
                let mut args = Vec::new();
                if self.match_punct("(") {
                    let mut depth = 1usize;
                    let mut cur = String::new();
                    while self.peek(0).kind != TokKind::Eof && depth > 0 {
                        let t = self.next_tok();
                        if t.kind == TokKind::Punct && t.text == "(" {
                            depth += 1;
                            cur.push('(');
                        } else if t.kind == TokKind::Punct && t.text == ")" {
                            depth -= 1;
                            if depth == 0 {
                                if !cur.trim().is_empty() {
                                    args.push(cur.trim().to_string());
                                }
                                break;
                            }
                            cur.push(')');
                        } else if t.kind == TokKind::Punct && t.text == "," && depth == 1 {
                            args.push(cur.trim().to_string());
                            cur.clear();
                        } else {
                            cur.push_str(&t.text);
                        }
                    }
                }
                attrs.push(MslAttr { name, args });
                if !self.match_punct(",") {
                    break;
                }
            }
            self.expect_punct("]]")?;
        }
        Ok(attrs)
    }

    fn parse_template_args(&mut self) -> Vec<String> {
        let mut args = Vec::new();
        if !self.match_punct("<") {
            return args;
        }
        let mut depth = 1usize;
        let mut cur = String::new();
        while self.peek(0).kind != TokKind::Eof && depth > 0 {
            let t = self.next_tok();
            if t.kind == TokKind::Punct && t.text == "<" {
                depth += 1;
                cur.push('<');
            } else if t.kind == TokKind::Punct && t.text == ">" {
                depth -= 1;
                if depth == 0 {
                    if !cur.trim().is_empty() {
                        args.push(cur.trim().to_string());
                    }
                    break;
                }
                cur.push('>');
            } else if t.kind == TokKind::Punct && t.text == ">>" {
                if depth <= 2 {
                    if depth == 2 {
                        cur.push('>');
                    }
                    if !cur.trim().is_empty() {
                        args.push(cur.trim().to_string());
                    }
                    break;
                }
                depth -= 2;
                cur.push_str(">>");
            } else if t.kind == TokKind::Punct && t.text == "," && depth == 1 {
                args.push(cur.trim().to_string());
                cur.clear();
            } else {
                cur.push_str(&t.text);
            }
        }
        args
    }

    fn parse_type(&mut self) -> Result<MslType, ShaderRefusalError> {
        let mut address_space = None;
        let mut is_const = false;
        while self.peek(0).kind == TokKind::Ident && is_qualifier(&self.peek(0).text) {
            let q = self.next_tok().text;
            if q == "const" || q == "constexpr" {
                is_const = true;
            } else if matches!(q.as_str(), "device" | "constant" | "threadgroup" | "thread") {
                address_space = Some(q);
            }
        }
        let raw_base = self.parse_qualified_ident()?;
        let base_name = raw_base.strip_prefix("metal::").unwrap_or(&raw_base).to_string();
        let template_args = if self.peek(0).kind == TokKind::Punct && self.peek(0).text == "<" {
            self.parse_template_args()
        } else {
            Vec::new()
        };
        let mut is_pointer = false;
        loop {
            if self.match_ident("const") {
                is_const = true;
            } else if self.match_punct("*") {
                is_pointer = true;
            } else if self.match_punct("&") {
                // reference
            } else {
                break;
            }
        }
        Ok(MslType {
            address_space,
            is_const,
            base_name,
            template_args,
            is_pointer,
            array_size: None,
        })
    }

    fn parse_array_size(&mut self) -> Option<String> {
        if !self.match_punct("[") {
            return None;
        }
        let mut sz = String::new();
        let mut depth = 1usize;
        while self.peek(0).kind != TokKind::Eof && depth > 0 {
            let t = self.next_tok();
            if t.kind == TokKind::Punct && t.text == "[" {
                depth += 1;
            } else if t.kind == TokKind::Punct && t.text == "]" {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            sz.push_str(&t.text);
        }
        Some(sz.trim().to_string())
    }

    fn parse_module(&mut self) -> Result<Vec<MslTopDecl>, ShaderRefusalError> {
        let mut decls = Vec::new();
        while self.peek(0).kind != TokKind::Eof {
            if self.match_punct(";") {
                continue;
            }
            if self.match_ident("using") {
                while self.peek(0).kind != TokKind::Eof && !self.match_punct(";") {
                    self.next_tok();
                }
                continue;
            }
            if self.peek(0).kind == TokKind::Ident && self.peek(0).text == "struct" {
                decls.push(MslTopDecl::Struct(self.parse_struct()?));
                continue;
            }
            let mut pre_attrs = self.parse_attributes()?;
            let stage = if self.match_ident("vertex") {
                ShaderStage::Vertex
            } else if self.match_ident("fragment") {
                ShaderStage::Fragment
            } else if self.match_ident("kernel") {
                ShaderStage::Compute
            } else {
                ShaderStage::Helper
            };
            pre_attrs.extend(self.parse_attributes()?);
            if self.peek(0).kind == TokKind::Eof {
                break;
            }
            let mut ret_type = self.parse_type()?;
            let return_attrs = self.parse_attributes()?;
            let name = self.expect_ident()?;
            if let Some(sz) = self.parse_array_size() {
                ret_type.array_size = Some(sz);
            }
            if self.match_punct("=") {
                let init = self.parse_expr()?;
                self.match_punct(";");
                decls.push(MslTopDecl::GlobalConst(MslGlobalConstAst {
                    name,
                    ty: ret_type,
                    init,
                }));
                continue;
            }
            if self.match_punct("(") {
                let mut params = Vec::new();
                if !(self.peek(0).kind == TokKind::Punct && self.peek(0).text == ")") {
                    while self.peek(0).kind != TokKind::Eof {
                        let mut p_attrs = self.parse_attributes()?;
                        let mut p_ty = self.parse_type()?;
                        let p_name = if self.peek(0).kind == TokKind::Ident {
                            self.next_tok().text
                        } else {
                            format!("arg{}", params.len())
                        };
                        if let Some(sz) = self.parse_array_size() {
                            p_ty.array_size = Some(sz);
                        }
                        p_attrs.extend(self.parse_attributes()?);
                        params.push(MslParamAst {
                            name: p_name,
                            ty: p_ty,
                            attrs: p_attrs,
                        });
                        if !self.match_punct(",") {
                            break;
                        }
                    }
                }
                self.expect_punct(")")?;
                pre_attrs.extend(self.parse_attributes()?);
                if self.match_punct(";") {
                    continue;
                }
                let body = self.parse_block()?;
                decls.push(MslTopDecl::Function(MslFuncAst {
                    stage,
                    pre_attrs,
                    return_type: ret_type,
                    return_attrs,
                    name,
                    params,
                    body,
                }));
                continue;
            }
            self.next_tok();
        }
        Ok(decls)
    }

    fn parse_struct(&mut self) -> Result<MslStructAst, ShaderRefusalError> {
        self.expect_ident()?; // struct
        let name = self.expect_ident()?;
        self.struct_names.insert(name.clone());
        self.expect_punct("{")?;
        let mut fields = Vec::new();
        while self.peek(0).kind != TokKind::Eof
            && !(self.peek(0).kind == TokKind::Punct && self.peek(0).text == "}")
        {
            if self.match_punct(";") {
                continue;
            }
            let mut attrs = self.parse_attributes()?;
            let mut ty = self.parse_type()?;
            let f_name = self.expect_ident()?;
            if let Some(sz) = self.parse_array_size() {
                ty.array_size = Some(sz);
            }
            attrs.extend(self.parse_attributes()?);
            self.expect_punct(";")?;
            fields.push(MslField {
                name: f_name,
                ty,
                attrs,
            });
        }
        self.expect_punct("}")?;
        self.match_punct(";");
        Ok(MslStructAst { name, fields })
    }

    fn parse_block(&mut self) -> Result<Vec<MslStmt>, ShaderRefusalError> {
        self.expect_punct("{")?;
        let mut stmts = Vec::new();
        while self.peek(0).kind != TokKind::Eof
            && !(self.peek(0).kind == TokKind::Punct && self.peek(0).text == "}")
        {
            stmts.push(self.parse_stmt()?);
        }
        self.expect_punct("}")?;
        Ok(stmts)
    }

    fn is_var_decl_start(&self) -> bool {
        let mut idx = self.pos;
        let len = self.tokens.len();
        let mut saw_qual = false;
        while idx < len
            && self.tokens[idx].kind == TokKind::Ident
            && is_qualifier(&self.tokens[idx].text)
        {
            saw_qual = true;
            idx += 1;
        }
        if idx >= len || self.tokens[idx].kind != TokKind::Ident {
            return false;
        }
        let mut base = self.tokens[idx].text.clone();
        idx += 1;
        while idx + 1 < len
            && self.tokens[idx].kind == TokKind::Punct
            && self.tokens[idx].text == "::"
            && self.tokens[idx + 1].kind == TokKind::Ident
        {
            base.push_str("::");
            base.push_str(&self.tokens[idx + 1].text);
            idx += 2;
        }
        let stripped = base.strip_prefix("metal::").unwrap_or(&base);
        if !saw_qual && !is_msl_primitive_type(stripped) && !self.struct_names.contains(stripped) {
            return false;
        }
        if idx < len && self.tokens[idx].kind == TokKind::Punct && self.tokens[idx].text == "<" {
            let mut depth = 1isize;
            idx += 1;
            while idx < len && depth > 0 {
                if self.tokens[idx].kind == TokKind::Punct {
                    if self.tokens[idx].text == "<" {
                        depth += 1;
                    } else if self.tokens[idx].text == ">" {
                        depth -= 1;
                    } else if self.tokens[idx].text == ">>" {
                        depth -= 2;
                    }
                }
                idx += 1;
            }
        }
        while idx < len
            && ((self.tokens[idx].kind == TokKind::Ident && self.tokens[idx].text == "const")
                || (self.tokens[idx].kind == TokKind::Punct
                    && (self.tokens[idx].text == "*" || self.tokens[idx].text == "&")))
        {
            idx += 1;
        }
        idx < len && self.tokens[idx].kind == TokKind::Ident
    }

    fn parse_var_decl(&mut self, consume_semi: bool) -> Result<MslStmt, ShaderRefusalError> {
        let ty = self.parse_type()?;
        let mut decls = Vec::new();
        loop {
            let name = self.expect_ident()?;
            let array_size = self.parse_array_size();
            let mut init = None;
            let mut ctor_args = None;
            if self.match_punct("=") {
                init = Some(self.parse_expr()?);
            } else if self.match_punct("(") {
                ctor_args = Some(self.parse_arg_list()?);
            }
            decls.push(VarDeclarator {
                name,
                array_size,
                init,
                ctor_args,
            });
            if !self.match_punct(",") {
                break;
            }
        }
        if consume_semi {
            self.expect_punct(";")?;
        }
        Ok(MslStmt::VarDecl { ty, decls })
    }

    fn parse_stmt(&mut self) -> Result<MslStmt, ShaderRefusalError> {
        if self.match_punct(";") {
            return Ok(MslStmt::Empty);
        }
        if self.peek(0).kind == TokKind::Punct && self.peek(0).text == "{" {
            return Ok(MslStmt::Block(self.parse_block()?));
        }
        if self.match_ident("if") {
            self.expect_punct("(")?;
            let cond = self.parse_expr()?;
            self.expect_punct(")")?;
            let then_branch = Box::new(self.parse_stmt()?);
            let else_branch = if self.match_ident("else") {
                Some(Box::new(self.parse_stmt()?))
            } else {
                None
            };
            return Ok(MslStmt::If {
                cond,
                then_branch,
                else_branch,
            });
        }
        if self.match_ident("for") {
            self.expect_punct("(")?;
            let init = if self.match_punct(";") {
                None
            } else if self.is_var_decl_start() {
                Some(Box::new(self.parse_var_decl(true)?))
            } else {
                let e = self.parse_expr()?;
                self.expect_punct(";")?;
                Some(Box::new(MslStmt::Expr(e)))
            };
            let cond = if self.peek(0).kind == TokKind::Punct && self.peek(0).text == ";" {
                None
            } else {
                Some(self.parse_expr()?)
            };
            self.expect_punct(";")?;
            let update = if self.peek(0).kind == TokKind::Punct && self.peek(0).text == ")" {
                None
            } else {
                Some(self.parse_expr()?)
            };
            self.expect_punct(")")?;
            let body = Box::new(self.parse_stmt()?);
            return Ok(MslStmt::For {
                init,
                cond,
                update,
                body,
            });
        }
        if self.match_ident("while") {
            self.expect_punct("(")?;
            let cond = self.parse_expr()?;
            self.expect_punct(")")?;
            let body = Box::new(self.parse_stmt()?);
            return Ok(MslStmt::While { cond, body });
        }
        if self.match_ident("do") {
            let body = Box::new(self.parse_stmt()?);
            if !self.match_ident("while") {
                return Err(ShaderRefusalError {
                    code: "MSL_PARSE_ERROR".to_string(),
                    message: "Expected while after do block".to_string(),
                    line: Some(self.peek(0).line),
                });
            }
            self.expect_punct("(")?;
            let cond = self.parse_expr()?;
            self.expect_punct(")")?;
            self.expect_punct(";")?;
            return Ok(MslStmt::DoWhile { body, cond });
        }
        if self.match_ident("return") {
            if self.match_punct(";") {
                return Ok(MslStmt::Return(None));
            }
            let val = self.parse_expr()?;
            self.expect_punct(";")?;
            return Ok(MslStmt::Return(Some(val)));
        }
        if self.match_ident("break") {
            self.expect_punct(";")?;
            return Ok(MslStmt::Break);
        }
        if self.match_ident("continue") {
            self.expect_punct(";")?;
            return Ok(MslStmt::Continue);
        }
        if self.peek(0).kind == TokKind::Ident
            && self.peek(0).text == "discard_fragment"
            && self.peek(1).text == "("
        {
            self.next_tok();
            self.expect_punct("(")?;
            self.expect_punct(")")?;
            self.expect_punct(";")?;
            return Ok(MslStmt::Discard);
        }
        if self.is_var_decl_start() {
            return self.parse_var_decl(true);
        }
        let expr = self.parse_expr()?;
        self.expect_punct(";")?;
        Ok(MslStmt::Expr(expr))
    }

    fn parse_expr(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        self.parse_assign()
    }

    fn parse_assign(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let left = self.parse_ternary()?;
        if self.peek(0).kind == TokKind::Punct
            && matches!(
                self.peek(0).text.as_str(),
                "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "&=" | "|=" | "^=" | "<<=" | ">>="
            )
        {
            let op = self.next_tok().text;
            let right = self.parse_assign()?;
            return Ok(MslExpr::Assign {
                op,
                target: Box::new(left),
                value: Box::new(right),
            });
        }
        Ok(left)
    }

    fn parse_ternary(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let cond = self.parse_logical_or()?;
        if self.match_punct("?") {
            let then_expr = self.parse_expr()?;
            self.expect_punct(":")?;
            let else_expr = self.parse_ternary()?;
            return Ok(MslExpr::Ternary {
                cond: Box::new(cond),
                then_expr: Box::new(then_expr),
                else_expr: Box::new(else_expr),
            });
        }
        Ok(cond)
    }

    fn parse_logical_or(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_logical_and()?;
        while self.match_punct("||") {
            left = MslExpr::Binary {
                op: "||".to_string(),
                left: Box::new(left),
                right: Box::new(self.parse_logical_and()?),
            };
        }
        Ok(left)
    }

    fn parse_logical_and(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_bitor()?;
        while self.match_punct("&&") {
            left = MslExpr::Binary {
                op: "&&".to_string(),
                left: Box::new(left),
                right: Box::new(self.parse_bitor()?),
            };
        }
        Ok(left)
    }

    fn parse_bitor(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_bitxor()?;
        while self.match_punct("|") {
            left = MslExpr::Binary {
                op: "|".to_string(),
                left: Box::new(left),
                right: Box::new(self.parse_bitxor()?),
            };
        }
        Ok(left)
    }

    fn parse_bitxor(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_bitand()?;
        while self.match_punct("^") {
            left = MslExpr::Binary {
                op: "^".to_string(),
                left: Box::new(left),
                right: Box::new(self.parse_bitand()?),
            };
        }
        Ok(left)
    }

    fn parse_bitand(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_equality()?;
        while self.match_punct("&") {
            left = MslExpr::Binary {
                op: "&".to_string(),
                left: Box::new(left),
                right: Box::new(self.parse_equality()?),
            };
        }
        Ok(left)
    }

    fn parse_equality(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_relational()?;
        while self.peek(0).kind == TokKind::Punct
            && matches!(self.peek(0).text.as_str(), "==" | "!=")
        {
            let op = self.next_tok().text;
            left = MslExpr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(self.parse_relational()?),
            };
        }
        Ok(left)
    }

    fn parse_relational(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_shift()?;
        while self.peek(0).kind == TokKind::Punct
            && matches!(self.peek(0).text.as_str(), "<" | "<=" | ">" | ">=")
        {
            let op = self.next_tok().text;
            left = MslExpr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(self.parse_shift()?),
            };
        }
        Ok(left)
    }

    fn parse_shift(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_additive()?;
        while self.peek(0).kind == TokKind::Punct
            && matches!(self.peek(0).text.as_str(), "<<" | ">>")
        {
            let op = self.next_tok().text;
            left = MslExpr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(self.parse_additive()?),
            };
        }
        Ok(left)
    }

    fn parse_additive(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_multiplicative()?;
        while self.peek(0).kind == TokKind::Punct
            && matches!(self.peek(0).text.as_str(), "+" | "-")
        {
            let op = self.next_tok().text;
            left = MslExpr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(self.parse_multiplicative()?),
            };
        }
        Ok(left)
    }

    fn parse_multiplicative(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut left = self.parse_unary()?;
        while self.peek(0).kind == TokKind::Punct
            && matches!(self.peek(0).text.as_str(), "*" | "/" | "%")
        {
            let op = self.next_tok().text;
            left = MslExpr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(self.parse_unary()?),
            };
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        if self.peek(0).kind == TokKind::Punct
            && matches!(
                self.peek(0).text.as_str(),
                "-" | "+" | "!" | "~" | "*" | "&" | "++" | "--"
            )
        {
            let op = self.next_tok().text;
            return Ok(MslExpr::Unary {
                op,
                operand: Box::new(self.parse_unary()?),
            });
        }
        if self.peek(0).kind == TokKind::Punct
            && self.peek(0).text == "("
            && self.peek(1).kind == TokKind::Ident
            && (is_msl_primitive_type(&self.peek(1).text)
                || self.struct_names.contains(&self.peek(1).text))
            && self.peek(2).kind == TokKind::Punct
            && self.peek(2).text == ")"
        {
            self.next_tok();
            let target_type = self.next_tok().text;
            self.next_tok();
            return Ok(MslExpr::Cast {
                target_type,
                expr: Box::new(self.parse_unary()?),
            });
        }
        self.parse_postfix()
    }

    fn parse_arg_list(&mut self) -> Result<Vec<MslExpr>, ShaderRefusalError> {
        let mut args = Vec::new();
        if !(self.peek(0).kind == TokKind::Punct && self.peek(0).text == ")") {
            while self.peek(0).kind != TokKind::Eof {
                args.push(self.parse_expr()?);
                if !self.match_punct(",") {
                    break;
                }
            }
        }
        self.expect_punct(")")?;
        Ok(args)
    }

    fn parse_postfix(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let mut expr = self.parse_primary()?;
        loop {
            if self.match_punct(".") || self.match_punct("->") {
                let prop = self.expect_ident()?;
                if self.match_punct("(") {
                    let args = self.parse_arg_list()?;
                    expr = MslExpr::MethodCall {
                        object: Box::new(expr),
                        method: prop,
                        args,
                    };
                } else {
                    expr = MslExpr::Member {
                        object: Box::new(expr),
                        property: prop,
                    };
                }
            } else if self.match_punct("[") {
                let idx = self.parse_expr()?;
                self.expect_punct("]")?;
                expr = MslExpr::Index {
                    object: Box::new(expr),
                    index: Box::new(idx),
                };
            } else if self.match_punct("++") {
                expr = MslExpr::PostfixUpdate {
                    op: "++".to_string(),
                    operand: Box::new(expr),
                };
            } else if self.match_punct("--") {
                expr = MslExpr::PostfixUpdate {
                    op: "--".to_string(),
                    operand: Box::new(expr),
                };
            } else {
                break;
            }
        }
        Ok(expr)
    }

    fn parse_primary(&mut self) -> Result<MslExpr, ShaderRefusalError> {
        let tok = self.peek(0).clone();
        if tok.kind == TokKind::Number {
            self.next_tok();
            return Ok(MslExpr::Number(tok.text));
        }
        if tok.kind == TokKind::Ident && (tok.text == "true" || tok.text == "false") {
            self.next_tok();
            return Ok(MslExpr::Bool(tok.text == "true"));
        }
        if tok.kind == TokKind::Ident {
            let name = self.parse_qualified_ident()?;
            if (name == "static_cast" || name == "as_type" || name == "metal::as_type")
                && self.peek(0).kind == TokKind::Punct
                && self.peek(0).text == "<"
            {
                let template_args = self.parse_template_args();
                self.expect_punct("(")?;
                let args = self.parse_arg_list()?;
                return Ok(MslExpr::Call {
                    callee: name,
                    template_args,
                    args,
                });
            }
            if self.match_punct("(") {
                let args = self.parse_arg_list()?;
                return Ok(MslExpr::Call {
                    callee: name,
                    template_args: Vec::new(),
                    args,
                });
            }
            return Ok(MslExpr::Ident(name));
        }
        if self.match_punct("(") {
            let inner = self.parse_expr()?;
            self.expect_punct(")")?;
            return Ok(MslExpr::Paren(Box::new(inner)));
        }
        if self.match_punct("{") {
            let mut elems = Vec::new();
            if !(self.peek(0).kind == TokKind::Punct && self.peek(0).text == "}") {
                while self.peek(0).kind != TokKind::Eof {
                    elems.push(self.parse_expr()?);
                    if !self.match_punct(",") {
                        break;
                    }
                    if self.peek(0).kind == TokKind::Punct && self.peek(0).text == "}" {
                        break;
                    }
                }
            }
            self.expect_punct("}")?;
            return Ok(MslExpr::InitList(elems));
        }
        Err(ShaderRefusalError {
            code: "MSL_PARSE_ERROR".to_string(),
            message: format!("Unexpected token '{}'", tok.text),
            line: Some(tok.line),
        })
    }
}

// ============================================================================
// AST -> ShaderIrModule Lowering
// ============================================================================

struct LowerState {
    user_locations: HashMap<String, u32>,
    workgroup_vars: Vec<ShaderWorkgroupVar>,
    seen_wg_vars: HashSet<String>,
    extra_bindings: Vec<ShaderBinding>,
    occupied_bindings: HashSet<(u32, u32)>,
    auto_sampler_idx: u32,
    uses_atomics: bool,
    uses_tg: bool,
    uses_dual: bool,
}

impl LowerState {
    fn alloc_user_loc(&mut self, key: &str, used: &mut HashSet<u32>) -> u32 {
        if let Some(&existing) = self.user_locations.get(key) {
            if !used.contains(&existing) {
                used.insert(existing);
                return existing;
            }
        }
        let mut loc = 0u32;
        while used.contains(&loc) {
            loc += 1;
        }
        self.user_locations.entry(key.to_string()).or_insert(loc);
        used.insert(loc);
        loc
    }
}

fn lower_number(raw: &str) -> String {
    if raw.starts_with("0x") || raw.starts_with("0X") {
        let trimmed = raw.trim_end_matches(|c| matches!(c, 'u' | 'U' | 'l' | 'L'));
        return if raw.contains('u') || raw.contains('U') {
            format!("{}u", trimmed)
        } else {
            trimmed.to_string()
        };
    }
    if raw.ends_with('h') || raw.ends_with('H') {
        let core = &raw[..raw.len() - 1];
        let norm = if core.starts_with('.') {
            format!("0{}", core)
        } else if core.ends_with('.') {
            format!("{}0", core)
        } else {
            core.to_string()
        };
        return format!("{}h", norm);
    }
    if raw.ends_with('f') || raw.ends_with('F') {
        let mut core = raw[..raw.len() - 1].to_string();
        if core.starts_with('.') {
            core = format!("0{}", core);
        }
        if core.ends_with('.') {
            core.push('0');
        }
        if !core.contains('.') && !core.contains('e') && !core.contains('E') {
            core.push_str(".0");
        }
        return core;
    }
    if raw.contains('u') || raw.contains('U') {
        let trimmed = raw.trim_end_matches(|c| matches!(c, 'u' | 'U' | 'l' | 'L'));
        return format!("{}u", trimmed);
    }
    if raw.starts_with('.') {
        return format!("0{}", raw);
    }
    if raw.ends_with('.') {
        return format!("{}0", raw);
    }
    raw.trim_end_matches(|c| matches!(c, 'l' | 'L')).to_string()
}

fn collect_indexed_idents_stmts(stmts: &[MslStmt], out: &mut HashSet<String>) {
    for s in stmts {
        collect_indexed_idents_stmt(s, out);
    }
}

fn collect_indexed_idents_stmt(stmt: &MslStmt, out: &mut HashSet<String>) {
    match stmt {
        MslStmt::Block(v) => collect_indexed_idents_stmts(v, out),
        MslStmt::VarDecl { decls, .. } => {
            for d in decls {
                if let Some(e) = &d.init {
                    collect_indexed_idents_expr(e, out);
                }
                if let Some(args) = &d.ctor_args {
                    for a in args {
                        collect_indexed_idents_expr(a, out);
                    }
                }
            }
        }
        MslStmt::If {
            cond,
            then_branch,
            else_branch,
        } => {
            collect_indexed_idents_expr(cond, out);
            collect_indexed_idents_stmt(then_branch, out);
            if let Some(eb) = else_branch {
                collect_indexed_idents_stmt(eb, out);
            }
        }
        MslStmt::For {
            init,
            cond,
            update,
            body,
        } => {
            if let Some(i) = init {
                collect_indexed_idents_stmt(i, out);
            }
            if let Some(c) = cond {
                collect_indexed_idents_expr(c, out);
            }
            if let Some(u) = update {
                collect_indexed_idents_expr(u, out);
            }
            collect_indexed_idents_stmt(body, out);
        }
        MslStmt::While { cond, body } | MslStmt::DoWhile { body, cond } => {
            collect_indexed_idents_expr(cond, out);
            collect_indexed_idents_stmt(body, out);
        }
        MslStmt::Return(Some(e)) | MslStmt::Expr(e) => collect_indexed_idents_expr(e, out),
        _ => {}
    }
}

fn collect_indexed_idents_expr(expr: &MslExpr, out: &mut HashSet<String>) {
    match expr {
        MslExpr::Index { object, index } => {
            if let MslExpr::Ident(n) = object.as_ref() {
                out.insert(n.clone());
            }
            collect_indexed_idents_expr(object, out);
            collect_indexed_idents_expr(index, out);
        }
        MslExpr::Unary { operand, .. } | MslExpr::PostfixUpdate { operand, .. } => {
            collect_indexed_idents_expr(operand, out)
        }
        MslExpr::Binary { left, right, .. } => {
            collect_indexed_idents_expr(left, out);
            collect_indexed_idents_expr(right, out);
        }
        MslExpr::Assign { target, value, .. } => {
            collect_indexed_idents_expr(target, out);
            collect_indexed_idents_expr(value, out);
        }
        MslExpr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            collect_indexed_idents_expr(cond, out);
            collect_indexed_idents_expr(then_expr, out);
            collect_indexed_idents_expr(else_expr, out);
        }
        MslExpr::Call { args, .. } | MslExpr::InitList(args) => {
            for a in args {
                collect_indexed_idents_expr(a, out);
            }
        }
        MslExpr::MethodCall { object, args, .. } => {
            collect_indexed_idents_expr(object, out);
            for a in args {
                collect_indexed_idents_expr(a, out);
            }
        }
        MslExpr::Member { object, .. } => collect_indexed_idents_expr(object, out),
        MslExpr::Cast { expr, .. } | MslExpr::Paren(expr) => collect_indexed_idents_expr(expr, out),
        _ => {}
    }
}

fn is_mem_order_arg(expr: &MslExpr) -> bool {
    if let MslExpr::Ident(name) = expr {
        name.starts_with("memory_order_") || name.contains("::memory_order_")
    } else {
        false
    }
}

fn lower_expr(expr: &MslExpr, state: &mut LowerState, expected_type: Option<&str>) -> String {
    match expr {
        MslExpr::Ident(n) => n.strip_prefix("metal::").unwrap_or(n).to_string(),
        MslExpr::Number(r) => lower_number(r),
        MslExpr::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        MslExpr::Paren(inner) => format!("({})", lower_expr(inner, state, None)),
        MslExpr::Unary { op, operand } => {
            let inner = lower_expr(operand, state, None);
            if op == "*" {
                inner
            } else if op == "++" {
                format!("({} + 1)", inner)
            } else if op == "--" {
                format!("({} - 1)", inner)
            } else {
                format!("{}{}", op, inner)
            }
        }
        MslExpr::PostfixUpdate { op, operand } => {
            format!("{}{}", lower_expr(operand, state, None), op)
        }
        MslExpr::Binary { op, left, right } => format!(
            "{} {} {}",
            lower_expr(left, state, None),
            op,
            lower_expr(right, state, None)
        ),
        MslExpr::Assign { op, target, value } => format!(
            "{} {} {}",
            lower_expr(target, state, None),
            op,
            lower_expr(value, state, None)
        ),
        MslExpr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => format!(
            "select({}, {}, {})",
            lower_expr(else_expr, state, None),
            lower_expr(then_expr, state, None),
            lower_expr(cond, state, None)
        ),
        MslExpr::Member { object, property } => {
            format!("{}.{}", lower_expr(object, state, None), property)
        }
        MslExpr::Index { object, index } => {
            format!(
                "{}[{}]",
                lower_expr(object, state, None),
                lower_expr(index, state, None)
            )
        }
        MslExpr::Cast { target_type, expr } => format!(
            "{}({})",
            map_msl_type_to_wgsl(target_type),
            lower_expr(expr, state, None)
        ),
        MslExpr::InitList(elems) => {
            let parts: Vec<String> = elems.iter().map(|e| lower_expr(e, state, None)).collect();
            match expected_type {
                Some(t) => format!("{}({})", t, parts.join(", ")),
                None => format!("array({})", parts.join(", ")),
            }
        }
        MslExpr::MethodCall {
            object,
            method,
            args,
        } => {
            let tex = lower_expr(object, state, None);
            if method == "sample" && args.len() >= 2 {
                let samp = lower_expr(&args[0], state, None);
                let uv = lower_expr(&args[1], state, None);
                if args.len() >= 3 {
                    if let MslExpr::Call {
                        callee,
                        args: opt_args,
                        ..
                    } = &args[2]
                    {
                        let opt_name = callee.strip_prefix("metal::").unwrap_or(callee);
                        if opt_name == "level" && !opt_args.is_empty() {
                            return format!(
                                "textureSampleLevel({}, {}, {}, {})",
                                tex,
                                samp,
                                uv,
                                lower_expr(&opt_args[0], state, None)
                            );
                        }
                        if opt_name == "bias" && !opt_args.is_empty() {
                            return format!(
                                "textureSampleBias({}, {}, {}, {})",
                                tex,
                                samp,
                                uv,
                                lower_expr(&opt_args[0], state, None)
                            );
                        }
                    }
                }
                return format!("textureSample({}, {}, {})", tex, samp, uv);
            }
            if method == "sample_compare" && args.len() >= 3 {
                return format!(
                    "textureSampleCompare({}, {}, {}, {})",
                    tex,
                    lower_expr(&args[0], state, None),
                    lower_expr(&args[1], state, None),
                    lower_expr(&args[2], state, None)
                );
            }
            if method == "read" && !args.is_empty() {
                let coord = lower_expr(&args[0], state, None);
                let lod = args
                    .get(1)
                    .map(|a| lower_expr(a, state, None))
                    .unwrap_or_else(|| "0".to_string());
                return format!("textureLoad({}, {}, {})", tex, coord, lod);
            }
            if method == "write" && args.len() >= 2 {
                return format!(
                    "textureStore({}, {}, {})",
                    tex,
                    lower_expr(&args[1], state, None),
                    lower_expr(&args[0], state, None)
                );
            }
            if method == "get_width" {
                return format!("textureDimensions({}).x", tex);
            }
            if method == "get_height" {
                return format!("textureDimensions({}).y", tex);
            }
            let a_str: Vec<String> = args.iter().map(|a| lower_expr(a, state, None)).collect();
            format!("{}.{}({})", tex, method, a_str.join(", "))
        }
        MslExpr::Call {
            callee,
            template_args,
            args,
        } => {
            let clean = callee.strip_prefix("metal::").unwrap_or(callee);
            if clean == "threadgroup_barrier" || clean == "simdgroup_barrier" {
                state.uses_tg = true;
                let flag = args
                    .first()
                    .map(|a| lower_expr(a, state, None))
                    .unwrap_or_default();
                return if flag.contains("mem_device") {
                    "storageBarrier()".to_string()
                } else {
                    "workgroupBarrier()".to_string()
                };
            }
            if clean == "static_cast" && template_args.len() == 1 && args.len() == 1 {
                return format!(
                    "{}({})",
                    map_msl_type_to_wgsl(&template_args[0]),
                    lower_expr(&args[0], state, None)
                );
            }
            if clean == "as_type" && template_args.len() == 1 && args.len() == 1 {
                return format!(
                    "bitcast<{}>({})",
                    map_msl_type_to_wgsl(&template_args[0]),
                    lower_expr(&args[0], state, None)
                );
            }
            let atomic_name = match clean {
                "atomic_fetch_add_explicit" => Some("atomicAdd"),
                "atomic_fetch_sub_explicit" => Some("atomicSub"),
                "atomic_fetch_min_explicit" => Some("atomicMin"),
                "atomic_fetch_max_explicit" => Some("atomicMax"),
                "atomic_fetch_and_explicit" => Some("atomicAnd"),
                "atomic_fetch_or_explicit" => Some("atomicOr"),
                "atomic_fetch_xor_explicit" => Some("atomicXor"),
                "atomic_load_explicit" => Some("atomicLoad"),
                "atomic_store_explicit" => Some("atomicStore"),
                "atomic_exchange_explicit" => Some("atomicExchange"),
                "atomic_compare_exchange_weak_explicit" => Some("atomicCompareExchangeWeak"),
                _ => None,
            };
            if let Some(wgsl_atomic) = atomic_name {
                state.uses_atomics = true;
                let mut lowered = Vec::new();
                for (idx, a) in args.iter().filter(|a| !is_mem_order_arg(a)).enumerate() {
                    let s = lower_expr(a, state, None);
                    if idx == 0 && !s.starts_with('&') {
                        lowered.push(format!("&{}", s));
                    } else {
                        lowered.push(s);
                    }
                }
                return format!("{}({})", wgsl_atomic, lowered.join(", "));
            }
            let mapped_ty = map_msl_type_to_wgsl(clean);
            if mapped_ty != clean && !mapped_ty.is_empty() {
                let a_str: Vec<String> = args.iter().map(|a| lower_expr(a, state, None)).collect();
                return format!("{}({})", mapped_ty, a_str.join(", "));
            }
            let renamed = match clean {
                "dfdx" => "dpdx",
                "dfdy" => "dpdy",
                "rsqrt" => "inverseSqrt",
                "lerp" => "mix",
                "mad" => "fma",
                other => other,
            };
            let a_str: Vec<String> = args.iter().map(|a| lower_expr(a, state, None)).collect();
            format!("{}({})", renamed, a_str.join(", "))
        }
    }
}

fn lower_update_expr(expr: &MslExpr, state: &mut LowerState) -> String {
    if let MslExpr::Unary { op, operand } = expr {
        if op == "++" || op == "--" {
            return format!("{}{}", lower_expr(operand, state, None), op);
        }
    }
    lower_expr(expr, state, None)
}

fn lower_stmt(stmt: &MslStmt, state: &mut LowerState, indent: &str, group: u32) -> Vec<String> {
    match stmt {
        MslStmt::Empty => Vec::new(),
        MslStmt::Block(stmts) => {
            let mut out = Vec::new();
            for s in stmts {
                out.extend(lower_stmt(s, state, indent, group));
            }
            out
        }
        MslStmt::Discard => vec![format!("{}discard;", indent)],
        MslStmt::Break => vec![format!("{}break;", indent)],
        MslStmt::Continue => vec![format!("{}continue;", indent)],
        MslStmt::Return(None) => vec![format!("{}return;", indent)],
        MslStmt::Return(Some(v)) => {
            vec![format!("{}return {};", indent, lower_expr(v, state, None))]
        }
        MslStmt::Expr(e) => vec![format!("{}{};", indent, lower_update_expr(e, state))],
        MslStmt::VarDecl { ty, decls } => {
            let mut out = Vec::new();
            for d in decls {
                let mut eff = ty.clone();
                if d.array_size.is_some() {
                    eff.array_size = d.array_size.clone();
                }
                let wgsl_ty = map_msl_type_node(&eff);
                if eff.base_name == "sampler" {
                    let mut b = 32 + state.auto_sampler_idx;
                    while state.occupied_bindings.contains(&(group, b)) {
                        state.auto_sampler_idx += 1;
                        b = 32 + state.auto_sampler_idx;
                    }
                    state.occupied_bindings.insert((group, b));
                    state.auto_sampler_idx += 1;
                    state.extra_bindings.push(ShaderBinding {
                        group,
                        binding: b,
                        name: d.name.clone(),
                        kind: "sampler".to_string(),
                        wgsl_type: "sampler".to_string(),
                    });
                    continue;
                }
                if eff.address_space.as_deref() == Some("threadgroup") {
                    state.uses_tg = true;
                    if state.seen_wg_vars.insert(d.name.clone()) {
                        state.workgroup_vars.push(ShaderWorkgroupVar {
                            name: d.name.clone(),
                            wgsl_type: wgsl_ty,
                        });
                    }
                    continue;
                }
                let kw = if eff.is_const && d.init.is_some() {
                    "let"
                } else {
                    "var"
                };
                if let Some(init) = &d.init {
                    let init_s = lower_expr(init, state, Some(&wgsl_ty));
                    out.push(format!("{}{} {}: {} = {};", indent, kw, d.name, wgsl_ty, init_s));
                } else if let Some(args) = &d.ctor_args {
                    let a_s: Vec<String> = args.iter().map(|a| lower_expr(a, state, None)).collect();
                    out.push(format!(
                        "{}{} {}: {} = {}({});",
                        indent,
                        kw,
                        d.name,
                        wgsl_ty,
                        wgsl_ty,
                        a_s.join(", ")
                    ));
                } else {
                    out.push(format!("{}var {}: {};", indent, d.name, wgsl_ty));
                }
            }
            out
        }
        MslStmt::If {
            cond,
            then_branch,
            else_branch,
        } => {
            let inner_indent = format!("{}  ", indent);
            let mut lines = vec![format!("{}if ({}) {{", indent, lower_expr(cond, state, None))];
            lines.extend(lower_stmt(then_branch, state, &inner_indent, group));
            match else_branch {
                None => lines.push(format!("{}}}", indent)),
                Some(eb) => {
                    if matches!(eb.as_ref(), MslStmt::If { .. }) {
                        let sub = lower_stmt(eb, state, indent, group);
                        if let Some((first, rest)) = sub.split_first() {
                            lines.push(format!("{}}} else {}", indent, first.trim_start()));
                            lines.extend_from_slice(rest);
                        } else {
                            lines.push(format!("{}}}", indent));
                        }
                    } else {
                        lines.push(format!("{}}} else {{", indent));
                        lines.extend(lower_stmt(eb, state, &inner_indent, group));
                        lines.push(format!("{}}}", indent));
                    }
                }
            }
            lines
        }
        MslStmt::For {
            init,
            cond,
            update,
            body,
        } => {
            let init_s = init
                .as_ref()
                .and_then(|s| lower_stmt(s, state, "", group).into_iter().next())
                .map(|l| l.trim_end_matches(';').to_string())
                .unwrap_or_default();
            let cond_s = cond
                .as_ref()
                .map(|c| lower_expr(c, state, None))
                .unwrap_or_default();
            let upd_s = update
                .as_ref()
                .map(|u| lower_update_expr(u, state))
                .unwrap_or_default();
            let inner_indent = format!("{}  ", indent);
            let mut lines = vec![format!("{}for ({}; {}; {}) {{", indent, init_s, cond_s, upd_s)];
            lines.extend(lower_stmt(body, state, &inner_indent, group));
            lines.push(format!("{}}}", indent));
            lines
        }
        MslStmt::While { cond, body } => {
            let inner_indent = format!("{}  ", indent);
            let mut lines = vec![format!(
                "{}while ({}) {{",
                indent,
                lower_expr(cond, state, None)
            )];
            lines.extend(lower_stmt(body, state, &inner_indent, group));
            lines.push(format!("{}}}", indent));
            lines
        }
        MslStmt::DoWhile { body, cond } => {
            let inner_indent = format!("{}  ", indent);
            let mut lines = vec![format!("{}loop {{", indent)];
            lines.extend(lower_stmt(body, state, &inner_indent, group));
            lines.push(format!(
                "{}if (!({})) {{ break; }}",
                inner_indent,
                lower_expr(cond, state, None)
            ));
            lines.push(format!("{}}}", indent));
            lines
        }
    }
}

fn lower_field_attrs(
    attrs: &[MslAttr],
    field_name: &str,
    is_interstage: bool,
    state: &mut LowerState,
    used_locs: &mut HashSet<u32>,
) -> Option<String> {
    let mut parts = Vec::new();
    let mut has_builtin = false;
    let mut has_loc = false;

    for a in attrs {
        match a.name.as_str() {
            "position" => {
                parts.push("@builtin(position)".to_string());
                has_builtin = true;
            }
            "vertex_id" => {
                parts.push("@builtin(vertex_index)".to_string());
                has_builtin = true;
            }
            "instance_id" => {
                parts.push("@builtin(instance_index)".to_string());
                has_builtin = true;
            }
            "front_facing" => {
                parts.push("@builtin(front_facing)".to_string());
                has_builtin = true;
            }
            "attribute" | "color" => {
                let n = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                used_locs.insert(n);
                parts.push(format!("@location({})", n));
                has_loc = true;
            }
            "index" => {
                let n = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                if n > 0 {
                    state.uses_dual = true;
                }
                parts.push(format!("@blend_src({})", n));
            }
            "user" => {
                let key = a.args.first().map(String::as_str).unwrap_or(field_name);
                let loc = state.alloc_user_loc(key, used_locs);
                parts.push(format!("@location({})", loc));
                has_loc = true;
            }
            "flat" => parts.push("@interpolate(flat)".to_string()),
            _ => {}
        }
    }

    if is_interstage && !has_builtin && !has_loc {
        let loc = state.alloc_user_loc(field_name, used_locs);
        parts.push(format!("@location({})", loc));
    }

    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

fn lower_param_attrs(
    attrs: &[MslAttr],
    state: &mut LowerState,
    used_locs: &mut HashSet<u32>,
) -> Option<String> {
    let mut parts = Vec::new();
    for a in attrs {
        match a.name.as_str() {
            "position" => parts.push("@builtin(position)".to_string()),
            "vertex_id" => parts.push("@builtin(vertex_index)".to_string()),
            "instance_id" => parts.push("@builtin(instance_index)".to_string()),
            "front_facing" => parts.push("@builtin(front_facing)".to_string()),
            "thread_position_in_grid" => parts.push("@builtin(global_invocation_id)".to_string()),
            "thread_position_in_threadgroup" => {
                parts.push("@builtin(local_invocation_id)".to_string())
            }
            "threadgroup_position_in_grid" => parts.push("@builtin(workgroup_id)".to_string()),
            "thread_index_in_threadgroup" => {
                parts.push("@builtin(local_invocation_index)".to_string())
            }
            "stage_in" => {}
            "attribute" | "color" => {
                let n = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                used_locs.insert(n);
                parts.push(format!("@location({})", n));
            }
            "index" => {
                let n = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                if n > 0 {
                    state.uses_dual = true;
                }
                parts.push(format!("@blend_src({})", n));
            }
            "user" => {
                let key = a.args.first().map(String::as_str).unwrap_or("user0");
                let loc = state.alloc_user_loc(key, used_locs);
                parts.push(format!("@location({})", loc));
            }
            _ => {}
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

fn extract_workgroup_size(pre_attrs: &[MslAttr]) -> [u32; 3] {
    for a in pre_attrs {
        if a.name == "threads_per_threadgroup" || a.name == "workgroup_size" {
            let x = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(64).max(1);
            let y = a.args.get(1).and_then(|s| s.parse::<u32>().ok()).unwrap_or(1).max(1);
            let z = a.args.get(2).and_then(|s| s.parse::<u32>().ok()).unwrap_or(1).max(1);
            return [x, y, z];
        }
        if a.name == "max_total_threads_per_threadgroup" {
            let n = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(64).max(1);
            return [n, 1, 1];
        }
    }
    [64, 1, 1]
}

pub fn parse_msl(source: &str) -> Result<ShaderIrModule, ShaderRefusalError> {
    if source.contains("raytracing::intersector")
        || source.contains("raytracing::acceleration_structure")
    {
        return Err(ShaderRefusalError {
            code: "UNSUPPORTED_RAYTRACING".to_string(),
            message: "Hardware raytracing is not supported in WebGPU WGSL.".to_string(),
            line: None,
        });
    }
    if source.contains("mesh<") || source.contains("[[object]]") {
        return Err(ShaderRefusalError {
            code: "UNSUPPORTED_MESH_SHADER".to_string(),
            message: "Metal mesh/object shaders are not supported in WebGPU WGSL.".to_string(),
            line: None,
        });
    }

    let tokens = tokenize_msl(source);
    let mut parser = MslParser::new(tokens);
    let decls = parser.parse_module()?;

    let mut struct_names = HashSet::new();
    let mut interstage_structs = HashSet::new();
    for d in &decls {
        if let MslTopDecl::Struct(st) = d {
            struct_names.insert(st.name.clone());
        }
    }
    for d in &decls {
        if let MslTopDecl::Function(f) = d {
            if f.stage == ShaderStage::Vertex || f.stage == ShaderStage::Fragment {
                if struct_names.contains(&f.return_type.base_name) {
                    interstage_structs.insert(f.return_type.base_name.clone());
                }
                for p in &f.params {
                    if p.attrs.iter().any(|a| a.name == "stage_in")
                        && struct_names.contains(&p.ty.base_name)
                    {
                        interstage_structs.insert(p.ty.base_name.clone());
                    }
                }
            }
        }
    }

    let mut occupied_bindings: HashSet<(u32, u32)> = HashSet::new();
    for d in &decls {
        if let MslTopDecl::Function(f) = d {
            if f.stage == ShaderStage::Helper {
                continue;
            }
            let group = if f.stage == ShaderStage::Fragment { 1 } else { 0 };
            for p in &f.params {
                if let Some(a) = p.attrs.iter().find(|a| a.name == "buffer") {
                    let idx = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                    occupied_bindings.insert((group, idx));
                } else if let Some(a) = p.attrs.iter().find(|a| a.name == "texture") {
                    let idx = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                    occupied_bindings.insert((group, 16 + idx));
                } else if let Some(a) = p.attrs.iter().find(|a| a.name == "sampler") {
                    let idx = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                    occupied_bindings.insert((group, 32 + idx));
                }
            }
        }
    }

    let mut state = LowerState {
        user_locations: HashMap::new(),
        workgroup_vars: Vec::new(),
        seen_wg_vars: HashSet::new(),
        extra_bindings: Vec::new(),
        occupied_bindings,
        auto_sampler_idx: 0,
        uses_atomics: false,
        uses_tg: false,
        uses_dual: false,
    };

    let mut structs = Vec::new();
    let mut constants = Vec::new();
    let mut functions = Vec::new();
    let mut has_entry_point = false;

    for d in &decls {
        match d {
            MslTopDecl::Struct(st) => {
                let is_interstage = interstage_structs.contains(&st.name);
                let mut used_locs = HashSet::new();
                for f in &st.fields {
                    for a in &f.attrs {
                        if a.name == "attribute" || a.name == "color" {
                            let n = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                            used_locs.insert(n);
                        }
                    }
                }
                let mut fields = Vec::new();
                for f in &st.fields {
                    let wgsl_ty = map_msl_type_node(&f.ty);
                    let attr =
                        lower_field_attrs(&f.attrs, &f.name, is_interstage, &mut state, &mut used_locs);
                    fields.push(ShaderStructField {
                        name: f.name.clone(),
                        wgsl_type: wgsl_ty,
                        attr,
                    });
                }
                structs.push(ShaderStruct {
                    name: st.name.clone(),
                    fields,
                });
            }
            MslTopDecl::GlobalConst(gc) => {
                let wgsl_ty = map_msl_type_node(&gc.ty);
                let init_expr = lower_expr(&gc.init, &mut state, Some(&wgsl_ty));
                constants.push(ShaderGlobalConst {
                    name: gc.name.clone(),
                    wgsl_type: wgsl_ty,
                    init_expr,
                });
            }
            MslTopDecl::Function(f) => {
                if f.stage != ShaderStage::Helper {
                    has_entry_point = true;
                }
                let group = if f.stage == ShaderStage::Fragment { 1 } else { 0 };
                let mut indexed = HashSet::new();
                collect_indexed_idents_stmts(&f.body, &mut indexed);

                let mut params = Vec::new();
                let mut bindings = Vec::new();
                let mut param_used_locs = HashSet::new();
                for p in &f.params {
                    for a in &p.attrs {
                        if a.name == "attribute" || a.name == "color" {
                            let n = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                            param_used_locs.insert(n);
                        }
                    }
                }
                let prev_atomics = state.uses_atomics;
                let prev_tg = state.uses_tg;
                let prev_dual = state.uses_dual;
                state.uses_atomics = false;
                state.uses_tg = false;
                state.extra_bindings.clear();

                for p in &f.params {
                    let wgsl_ty = map_msl_type_node(&p.ty);
                    if wgsl_ty.contains("atomic<") {
                        state.uses_atomics = true;
                    }
                    let buf_attr = p.attrs.iter().find(|a| a.name == "buffer");
                    let tex_attr = p.attrs.iter().find(|a| a.name == "texture");
                    let smp_attr = p.attrs.iter().find(|a| a.name == "sampler");
                    let tg_attr = p.attrs.iter().find(|a| a.name == "threadgroup");

                    if f.stage != ShaderStage::Helper {
                        if let Some(a) = buf_attr {
                            let idx = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                            let is_dev = p.ty.address_space.as_deref() == Some("device");
                            let is_arr = (is_dev || p.ty.is_pointer)
                                && indexed.contains(&p.name)
                                && !wgsl_ty.starts_with("array<");
                            let final_ty = if is_arr {
                                format!("array<{}>", wgsl_ty)
                            } else {
                                wgsl_ty
                            };
                            let kind = if is_dev {
                                if p.ty.is_const { "storage_read" } else { "storage" }
                            } else {
                                "uniform"
                            };
                            bindings.push(ShaderBinding {
                                group,
                                binding: idx,
                                name: p.name.clone(),
                                kind: kind.to_string(),
                                wgsl_type: final_ty,
                            });
                            continue;
                        }
                        if let Some(a) = tex_attr {
                            let idx = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                            let kind = if wgsl_ty.contains("depth") {
                                "depth_texture"
                            } else if wgsl_ty.contains("cube") {
                                "cube_texture"
                            } else {
                                "texture"
                            };
                            bindings.push(ShaderBinding {
                                group,
                                binding: 16 + idx,
                                name: p.name.clone(),
                                kind: kind.to_string(),
                                wgsl_type: wgsl_ty,
                            });
                            continue;
                        }
                        if let Some(a) = smp_attr {
                            let idx = a.args.first().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
                            bindings.push(ShaderBinding {
                                group,
                                binding: 32 + idx,
                                name: p.name.clone(),
                                kind: "sampler".to_string(),
                                wgsl_type: "sampler".to_string(),
                            });
                            continue;
                        }
                        if tg_attr.is_some() || p.ty.address_space.as_deref() == Some("threadgroup")
                        {
                            state.uses_tg = true;
                            if state.seen_wg_vars.insert(p.name.clone()) {
                                let wg_ty = if indexed.contains(&p.name)
                                    && !wgsl_ty.starts_with("array<")
                                {
                                    format!("array<{}, 256>", wgsl_ty)
                                } else {
                                    wgsl_ty
                                };
                                state.workgroup_vars.push(ShaderWorkgroupVar {
                                    name: p.name.clone(),
                                    wgsl_type: wg_ty,
                                });
                            }
                            continue;
                        }
                    }

                    let p_attr = lower_param_attrs(&p.attrs, &mut state, &mut param_used_locs);
                    params.push((p.name.clone(), wgsl_ty, p_attr));
                }

                let body_lines: Vec<String> = f
                    .body
                    .iter()
                    .flat_map(|s| lower_stmt(s, &mut state, "  ", group))
                    .collect();
                bindings.extend(state.extra_bindings.drain(..));

                let fn_atomics = state.uses_atomics;
                let fn_tg = state.uses_tg;
                let fn_dual = state.uses_dual;
                state.uses_atomics = prev_atomics || fn_atomics;
                state.uses_tg = prev_tg || fn_tg;
                state.uses_dual = prev_dual || fn_dual;

                let ret_type = map_msl_type_node(&f.return_type);
                let mut ret_used_locs = HashSet::new();
                let ret_attr = lower_param_attrs(&f.return_attrs, &mut state, &mut ret_used_locs);
                let early = f.pre_attrs.iter().any(|a| a.name == "early_fragment_tests");
                let wg_size = extract_workgroup_size(&f.pre_attrs);

                functions.push(ShaderFunction {
                    stage: f.stage.clone(),
                    name: f.name.clone(),
                    return_type: ret_type,
                    return_attr: ret_attr,
                    params,
                    bindings,
                    body: body_lines.join("\n"),
                    workgroup_size: wg_size,
                    early_fragment_tests: early,
                    dual_source_blending: fn_dual,
                    uses_atomics: fn_atomics,
                    uses_threadgroup_memory: fn_tg,
                });
            }
        }
    }

    if !has_entry_point {
        return Err(ShaderRefusalError {
            code: "NO_ENTRY_POINTS".to_string(),
            message: "No Metal vertex, fragment, or kernel entry points found in MSL source."
                .to_string(),
            line: None,
        });
    }

    Ok(ShaderIrModule {
        structs,
        constants,
        workgroup_vars: state.workgroup_vars,
        functions,
    })
}
