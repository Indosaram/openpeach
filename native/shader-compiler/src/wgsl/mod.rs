use crate::msl::{ShaderIrModule, ShaderStage};
use crate::{CompiledWgslOutput, ShaderRefusalError};
use std::collections::{HashMap, HashSet};

fn alloc_binding_name(
    used_names: &mut HashSet<String>,
    base: &str,
    group: u32,
    binding: u32,
) -> String {
    if !used_names.contains(base) {
        used_names.insert(base.to_string());
        return base.to_string();
    }
    let mut candidate = format!("{}_g{}_b{}", base, group, binding);
    let mut suffix = 2u32;
    while used_names.contains(&candidate) {
        candidate = format!("{}_g{}_b{}_{}", base, group, binding, suffix);
        suffix += 1;
    }
    used_names.insert(candidate.clone());
    candidate
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_ident_continue(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn is_wgsl_template_ident(ident: &str) -> bool {
    matches!(
        ident,
        "vec2"
            | "vec3"
            | "vec4"
            | "mat2x2"
            | "mat2x3"
            | "mat2x4"
            | "mat3x2"
            | "mat3x3"
            | "mat3x4"
            | "mat4x2"
            | "mat4x3"
            | "mat4x4"
            | "array"
            | "atomic"
            | "ptr"
            | "bitcast"
            | "var"
    ) || ident.starts_with("texture_")
}

fn skip_ws_and_comments(bytes: &[u8], mut k: usize) -> usize {
    let len = bytes.len();
    while k < len {
        let b = bytes[k];
        if b == b' ' || b == b'\t' || b == b'\n' || b == b'\r' {
            k += 1;
        } else if b == b'/' && k + 1 < len && bytes[k + 1] == b'/' {
            k += 2;
            while k < len && bytes[k] != b'\n' {
                k += 1;
            }
        } else if b == b'/' && k + 1 < len && bytes[k + 1] == b'*' {
            k += 2;
            let mut cdepth = 1usize;
            while k < len && cdepth > 0 {
                if bytes[k] == b'/' && k + 1 < len && bytes[k + 1] == b'*' {
                    cdepth += 1;
                    k += 2;
                } else if bytes[k] == b'*' && k + 1 < len && bytes[k + 1] == b'/' {
                    cdepth -= 1;
                    k += 2;
                } else {
                    k += 1;
                }
            }
        } else {
            break;
        }
    }
    k
}

fn scan_wgsl_template_list_end(
    bytes: &[u8],
    lt_idx: usize,
    allow_any_following: bool,
) -> Option<usize> {
    let len = bytes.len();
    if lt_idx >= len || bytes[lt_idx] != b'<' {
        return None;
    }
    if lt_idx + 1 < len && (bytes[lt_idx + 1] == b'=' || bytes[lt_idx + 1] == b'<') {
        return None;
    }

    let mut j = lt_idx + 1;
    let mut depth = 1usize;
    let mut paren = 0usize;
    let mut bracket = 0usize;

    while j < len {
        let b = bytes[j];
        if b == b'/' && j + 1 < len && bytes[j + 1] == b'/' {
            j += 2;
            while j < len && bytes[j] != b'\n' {
                j += 1;
            }
            continue;
        }
        if b == b'/' && j + 1 < len && bytes[j + 1] == b'*' {
            j += 2;
            let mut cdepth = 1usize;
            while j < len && cdepth > 0 {
                if bytes[j] == b'/' && j + 1 < len && bytes[j + 1] == b'*' {
                    cdepth += 1;
                    j += 2;
                } else if bytes[j] == b'*' && j + 1 < len && bytes[j + 1] == b'/' {
                    cdepth -= 1;
                    j += 2;
                } else {
                    j += 1;
                }
            }
            continue;
        }
        if b == b'"' || b == b'\'' {
            let quote = b;
            j += 1;
            while j < len && bytes[j] != quote {
                if bytes[j] == b'\\' && j + 1 < len {
                    j += 2;
                } else {
                    j += 1;
                }
            }
            if j < len {
                j += 1;
            }
            continue;
        }
        if b == b'(' {
            paren += 1;
            j += 1;
            continue;
        }
        if b == b')' {
            if paren == 0 {
                return None;
            }
            paren -= 1;
            j += 1;
            continue;
        }
        if b == b'[' {
            bracket += 1;
            j += 1;
            continue;
        }
        if b == b']' {
            if bracket == 0 {
                return None;
            }
            bracket -= 1;
            j += 1;
            continue;
        }
        if paren == 0 && bracket == 0 {
            if matches!(b, b';' | b'{' | b'}' | b':' | b'=') {
                return None;
            }
            if b == b'!' && j + 1 < len && bytes[j + 1] == b'=' {
                return None;
            }
            if b == b'&' && j + 1 < len && bytes[j + 1] == b'&' {
                return None;
            }
            if b == b'|' && j + 1 < len && bytes[j + 1] == b'|' {
                return None;
            }
            if b == b'<' {
                if j + 1 < len && (bytes[j + 1] == b'=' || bytes[j + 1] == b'<') {
                    return None;
                }
                depth += 1;
                j += 1;
                continue;
            }
            if b == b'>' {
                depth -= 1;
                if depth == 0 {
                    if allow_any_following {
                        return Some(j);
                    }
                    let k = skip_ws_and_comments(bytes, j + 1);
                    if k >= len
                        || matches!(
                            bytes[k],
                            b'(' | b')' | b',' | b';' | b'=' | b'{' | b'}' | b'>' | b']'
                        )
                    {
                        return Some(j);
                    }
                    return None;
                }
                j += 1;
                continue;
            }
        }
        j += 1;
    }
    None
}

#[derive(Copy, Clone, PartialEq, Eq)]
enum LastTokenKind {
    Other,
    Ident,
    VarKw,
}

fn is_shadowed(scopes: &[HashSet<String>], ident: &str) -> bool {
    scopes.iter().rev().any(|s| s.contains(ident))
}

fn rewrite_wgsl_identifiers(
    code: &str,
    renames: &HashMap<String, String>,
    initial_shadowed: &HashSet<String>,
) -> String {
    if renames.is_empty() {
        return code.to_string();
    }
    let bytes = code.as_bytes();
    let len = bytes.len();
    let mut out: Vec<u8> = Vec::with_capacity(len);
    let mut scopes: Vec<HashSet<String>> = vec![initial_shadowed.clone()];

    let mut i = 0usize;
    let mut prev_was_dot = false;
    let mut last_token = LastTokenKind::Other;
    let mut last_ident: &str = "";

    let mut expect_decl_name = false;
    let mut expect_non_var_decl_name = false;
    let mut pending_shadow: Option<String> = None;
    let mut in_type = false;
    let mut in_alias_type = false;
    let mut template_depth = 0usize;

    let mut after_for_keyword = false;
    let mut for_paren_depth = 0usize;
    let mut for_body_pending = false;

    let mut after_fn_name = false;
    let mut in_fn_params = false;
    let mut fn_param_paren_depth = 0usize;
    let mut fn_params_pending: Vec<String> = Vec::new();
    let mut expect_fn_param_name = false;

    while i < len {
        let b = bytes[i];

        // Line comments
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            let start = i;
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            out.extend_from_slice(&bytes[start..i]);
            continue;
        }

        // Nested block comments
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            let start = i;
            i += 2;
            let mut cdepth = 1usize;
            while i < len && cdepth > 0 {
                if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                    cdepth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    cdepth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            out.extend_from_slice(&bytes[start..i]);
            continue;
        }

        // String literals
        if b == b'"' || b == b'\'' {
            let start = i;
            let quote = b;
            i += 1;
            while i < len && bytes[i] != quote {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            if i < len {
                i += 1;
            }
            out.extend_from_slice(&bytes[start..i]);
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            continue;
        }

        // Whitespace preserves token-adjacency state
        if b == b' ' || b == b'\t' || b == b'\n' || b == b'\r' {
            out.push(b);
            i += 1;
            continue;
        }

        // Attributes `@name` or `@name(...)`
        if b == b'@' {
            let start = i;
            i += 1;
            while i < len && (bytes[i] == b' ' || bytes[i] == b'\t') {
                i += 1;
            }
            if i < len && is_ident_start(bytes[i]) {
                i += 1;
                while i < len && is_ident_continue(bytes[i]) {
                    i += 1;
                }
            }
            let mut k = i;
            while k < len && (bytes[k] == b' ' || bytes[k] == b'\t') {
                k += 1;
            }
            if k < len && bytes[k] == b'(' {
                i = k + 1;
                let mut pdepth = 1usize;
                while i < len && pdepth > 0 {
                    if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
                        i += 2;
                        while i < len && bytes[i] != b'\n' {
                            i += 1;
                        }
                    } else if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                        i += 2;
                        let mut cdepth = 1usize;
                        while i < len && cdepth > 0 {
                            if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                                cdepth += 1;
                                i += 2;
                            } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                                cdepth -= 1;
                                i += 2;
                            } else {
                                i += 1;
                            }
                        }
                    } else if bytes[i] == b'"' || bytes[i] == b'\'' {
                        let q = bytes[i];
                        i += 1;
                        while i < len && bytes[i] != q {
                            if bytes[i] == b'\\' && i + 1 < len {
                                i += 2;
                            } else {
                                i += 1;
                            }
                        }
                        if i < len {
                            i += 1;
                        }
                    } else if bytes[i] == b'(' {
                        pdepth += 1;
                        i += 1;
                    } else if bytes[i] == b')' {
                        pdepth -= 1;
                        i += 1;
                    } else {
                        i += 1;
                    }
                }
            }
            out.extend_from_slice(&bytes[start..i]);
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            continue;
        }

        // Numeric literals (prevent rewriting suffixes such as `0u`, `1.0h`, `0x1fu`)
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
            while i < len && is_ident_continue(bytes[i]) {
                i += 1;
            }
            out.extend_from_slice(&bytes[start..i]);
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            after_for_keyword = false;
            after_fn_name = false;
            continue;
        }

        // Identifiers and keywords
        if is_ident_start(b) {
            let start = i;
            i += 1;
            while i < len && is_ident_continue(bytes[i]) {
                i += 1;
            }
            let ident = &code[start..i];
            let was_dot = prev_was_dot;
            prev_was_dot = false;

            if was_dot {
                out.extend_from_slice(ident.as_bytes());
                last_token = LastTokenKind::Ident;
                last_ident = ident;
                continue;
            }

            if template_depth > 0 {
                out.extend_from_slice(ident.as_bytes());
                last_token = LastTokenKind::Ident;
                last_ident = ident;
                continue;
            }

            if expect_decl_name {
                out.extend_from_slice(ident.as_bytes());
                expect_decl_name = false;
                pending_shadow = Some(ident.to_string());
                last_token = LastTokenKind::Ident;
                last_ident = ident;
                continue;
            }

            if expect_non_var_decl_name {
                out.extend_from_slice(ident.as_bytes());
                expect_non_var_decl_name = false;
                last_token = LastTokenKind::Ident;
                last_ident = ident;
                continue;
            }

            if in_fn_params && fn_param_paren_depth == 1 && expect_fn_param_name {
                out.extend_from_slice(ident.as_bytes());
                fn_params_pending.push(ident.to_string());
                expect_fn_param_name = false;
                last_token = LastTokenKind::Ident;
                last_ident = ident;
                continue;
            }

            if !in_type && !in_alias_type {
                if ident == "var" {
                    out.extend_from_slice(ident.as_bytes());
                    expect_decl_name = true;
                    last_token = LastTokenKind::VarKw;
                    last_ident = ident;
                    continue;
                }
                if ident == "let" || ident == "const" || ident == "override" {
                    out.extend_from_slice(ident.as_bytes());
                    expect_decl_name = true;
                    last_token = LastTokenKind::Other;
                    last_ident = ident;
                    continue;
                }
                if ident == "struct" {
                    out.extend_from_slice(ident.as_bytes());
                    expect_non_var_decl_name = true;
                    last_token = LastTokenKind::Other;
                    last_ident = ident;
                    continue;
                }
                if ident == "alias" {
                    out.extend_from_slice(ident.as_bytes());
                    expect_non_var_decl_name = true;
                    in_alias_type = true;
                    last_token = LastTokenKind::Other;
                    last_ident = ident;
                    continue;
                }
                if ident == "fn" {
                    out.extend_from_slice(ident.as_bytes());
                    expect_non_var_decl_name = true;
                    after_fn_name = true;
                    last_token = LastTokenKind::Other;
                    last_ident = ident;
                    continue;
                }
                if ident == "for" {
                    out.extend_from_slice(ident.as_bytes());
                    after_for_keyword = true;
                    last_token = LastTokenKind::Other;
                    last_ident = ident;
                    continue;
                }
            }

            if in_type || in_alias_type {
                out.extend_from_slice(ident.as_bytes());
                last_token = LastTokenKind::Ident;
                last_ident = ident;
                continue;
            }

            let mut k = i;
            while k < len && (bytes[k] == b' ' || bytes[k] == b'\t') {
                k += 1;
            }
            let followed_by_paren = k < len && bytes[k] == b'(';
            let followed_by_template = k < len
                && bytes[k] == b'<'
                && is_wgsl_template_ident(ident)
                && scan_wgsl_template_list_end(bytes, k, false).is_some();

            if let Some(replacement) = renames.get(ident) {
                if !followed_by_paren && !followed_by_template && !is_shadowed(&scopes, ident) {
                    out.extend_from_slice(replacement.as_bytes());
                    last_token = LastTokenKind::Ident;
                    last_ident = ident;
                    continue;
                }
            }
            out.extend_from_slice(ident.as_bytes());
            last_token = LastTokenKind::Ident;
            last_ident = ident;
            continue;
        }

        // Arrow `->` starts return type position
        if b == b'-' && i + 1 < len && bytes[i + 1] == b'>' {
            out.extend_from_slice(b"->");
            i += 2;
            in_type = true;
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            continue;
        }

        if b == b'.' {
            out.push(b'.');
            i += 1;
            prev_was_dot = true;
            last_token = LastTokenKind::Other;
            continue;
        }

        if b == b':' {
            out.push(b':');
            i += 1;
            if template_depth == 0 {
                in_type = true;
            }
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            continue;
        }

        if b == b'=' {
            out.push(b'=');
            i += 1;
            if template_depth == 0 && !in_alias_type {
                in_type = false;
            }
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            continue;
        }

        if b == b';' {
            out.push(b';');
            i += 1;
            in_type = false;
            in_alias_type = false;
            expect_decl_name = false;
            expect_non_var_decl_name = false;
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            if let Some(name) = pending_shadow.take() {
                if let Some(top) = scopes.last_mut() {
                    top.insert(name);
                }
            }
            if for_body_pending {
                for_body_pending = false;
                if scopes.len() > 1 {
                    scopes.pop();
                }
            }
            continue;
        }

        if b == b',' {
            out.push(b',');
            i += 1;
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            if template_depth == 0 {
                in_type = false;
                if in_fn_params && fn_param_paren_depth == 1 {
                    expect_fn_param_name = true;
                }
            }
            continue;
        }

        if b == b'<' {
            if template_depth > 0 {
                if !(i + 1 < len && (bytes[i + 1] == b'=' || bytes[i + 1] == b'<')) {
                    template_depth += 1;
                }
            } else if last_token == LastTokenKind::VarKw
                && scan_wgsl_template_list_end(bytes, i, true).is_some()
            {
                template_depth = 1;
            } else if (in_type || in_alias_type)
                && last_token == LastTokenKind::Ident
                && scan_wgsl_template_list_end(bytes, i, true).is_some()
            {
                template_depth = 1;
            } else if last_token == LastTokenKind::Ident
                && is_wgsl_template_ident(last_ident)
                && scan_wgsl_template_list_end(bytes, i, false).is_some()
            {
                template_depth = 1;
            }
            out.push(b'<');
            i += 1;
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            continue;
        }

        if b == b'>' {
            if template_depth > 0 {
                template_depth -= 1;
            }
            out.push(b'>');
            i += 1;
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            continue;
        }

        if b == b'(' {
            out.push(b'(');
            i += 1;
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            if after_for_keyword {
                after_for_keyword = false;
                scopes.push(HashSet::new());
                for_paren_depth = 1;
            } else if for_paren_depth > 0 {
                for_paren_depth += 1;
            } else if after_fn_name {
                after_fn_name = false;
                in_fn_params = true;
                fn_param_paren_depth = 1;
                expect_fn_param_name = true;
                fn_params_pending.clear();
            } else if in_fn_params {
                fn_param_paren_depth += 1;
            }
            continue;
        }

        if b == b')' {
            out.push(b')');
            i += 1;
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            if template_depth == 0 {
                in_type = false;
            }
            if for_paren_depth > 0 {
                for_paren_depth -= 1;
                if for_paren_depth == 0 {
                    if let Some(name) = pending_shadow.take() {
                        if let Some(top) = scopes.last_mut() {
                            top.insert(name);
                        }
                    }
                    for_body_pending = true;
                }
            } else if in_fn_params {
                fn_param_paren_depth -= 1;
                if fn_param_paren_depth == 0 {
                    in_fn_params = false;
                    expect_fn_param_name = false;
                }
            }
            continue;
        }

        if b == b'{' {
            out.push(b'{');
            i += 1;
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            in_type = false;
            in_alias_type = false;
            expect_decl_name = false;
            expect_non_var_decl_name = false;
            after_for_keyword = false;
            after_fn_name = false;
            if for_body_pending {
                for_body_pending = false;
            } else {
                let mut next_scope = HashSet::new();
                for p in fn_params_pending.drain(..) {
                    next_scope.insert(p);
                }
                scopes.push(next_scope);
            }
            continue;
        }

        if b == b'}' {
            out.push(b'}');
            i += 1;
            prev_was_dot = false;
            last_token = LastTokenKind::Other;
            in_type = false;
            pending_shadow = None;
            if scopes.len() > 1 {
                scopes.pop();
            }
            continue;
        }

        out.push(b);
        i += 1;
        prev_was_dot = false;
        last_token = LastTokenKind::Other;
    }

    String::from_utf8(out).unwrap_or_else(|_| code.to_string())
}

pub fn emit_wgsl(module: &ShaderIrModule) -> Result<CompiledWgslOutput, ShaderRefusalError> {
    let mut lines: Vec<String> = Vec::new();
    let mut entry_points = Vec::new();
    let mut stage_kinds = Vec::new();
    let mut uses_dual = false;
    let mut uses_atomics = false;
    let mut uses_tg = false;

    let struct_names: HashSet<&str> = module.structs.iter().map(|s| s.name.as_str()).collect();

    let needs_f16 = module
        .structs
        .iter()
        .any(|s| s.fields.iter().any(|f| f.wgsl_type.contains("f16")))
        || module
            .constants
            .iter()
            .any(|c| c.wgsl_type.contains("f16"))
        || module
            .functions
            .iter()
            .any(|f| f.body.contains("f16") || f.return_type.contains("f16"));
    if needs_f16 {
        lines.push("enable f16;".to_string());
    }

    for st in &module.structs {
        lines.push(format!("struct {} {{", st.name));
        for f in &st.fields {
            if let Some(attr) = &f.attr {
                lines.push(format!("  {} {}: {},", attr, f.name, f.wgsl_type));
            } else {
                lines.push(format!("  {}: {},", f.name, f.wgsl_type));
            }
        }
        lines.push("};".to_string());
        lines.push(String::new());
    }

    for gc in &module.constants {
        lines.push(format!(
            "const {}: {} = {};",
            gc.name, gc.wgsl_type, gc.init_expr
        ));
    }
    if !module.constants.is_empty() {
        lines.push(String::new());
    }

    let mut used_module_names: HashSet<String> = HashSet::new();
    for st in &module.structs {
        used_module_names.insert(st.name.clone());
    }
    for gc in &module.constants {
        used_module_names.insert(gc.name.clone());
    }
    for wg in &module.workgroup_vars {
        used_module_names.insert(wg.name.clone());
    }
    for func in &module.functions {
        used_module_names.insert(func.name.clone());
    }

    let mut emitted_bindings: HashMap<(u32, u32), String> = HashMap::new();
    let mut func_renames: Vec<HashMap<String, String>> = Vec::with_capacity(module.functions.len());
    for func in &module.functions {
        let mut renames: HashMap<String, String> = HashMap::new();
        for b in &func.bindings {
            if let Some(existing_name) = emitted_bindings.get(&(b.group, b.binding)) {
                if existing_name != &b.name {
                    renames.insert(b.name.clone(), existing_name.clone());
                }
                continue;
            }
            let emitted_name = alloc_binding_name(&mut used_module_names, &b.name, b.group, b.binding);
            if emitted_name != b.name {
                renames.insert(b.name.clone(), emitted_name.clone());
            }
            emitted_bindings.insert((b.group, b.binding), emitted_name.clone());
            let decl = match b.kind.as_str() {
                "storage" => format!(
                    "@group({}) @binding({}) var<storage, read_write> {}: {};",
                    b.group, b.binding, emitted_name, b.wgsl_type
                ),
                "storage_read" => format!(
                    "@group({}) @binding({}) var<storage, read> {}: {};",
                    b.group, b.binding, emitted_name, b.wgsl_type
                ),
                "uniform" => format!(
                    "@group({}) @binding({}) var<uniform> {}: {};",
                    b.group, b.binding, emitted_name, b.wgsl_type
                ),
                "texture" | "depth_texture" | "cube_texture" | "sampler" => format!(
                    "@group({}) @binding({}) var {}: {};",
                    b.group, b.binding, emitted_name, b.wgsl_type
                ),
                _ => format!(
                    "@group({}) @binding({}) var<uniform> {}: {};",
                    b.group, b.binding, emitted_name, b.wgsl_type
                ),
            };
            lines.push(decl);
        }
        func_renames.push(renames);
    }
    if !emitted_bindings.is_empty() {
        lines.push(String::new());
    }

    for wg in &module.workgroup_vars {
        lines.push(format!("var<workgroup> {}: {};", wg.name, wg.wgsl_type));
        uses_tg = true;
    }
    if !module.workgroup_vars.is_empty() {
        lines.push(String::new());
    }

    for (func_idx, func) in module.functions.iter().enumerate() {
        uses_dual |= func.dual_source_blending;
        uses_atomics |= func.uses_atomics;
        uses_tg |= func.uses_threadgroup_memory;

        match func.stage {
            ShaderStage::Vertex => {
                entry_points.push(func.name.clone());
                stage_kinds.push("vertex".to_string());
                lines.push("@vertex".to_string());
            }
            ShaderStage::Fragment => {
                entry_points.push(func.name.clone());
                stage_kinds.push("fragment".to_string());
                lines.push("@fragment".to_string());
            }
            ShaderStage::Compute => {
                entry_points.push(func.name.clone());
                stage_kinds.push("compute".to_string());
                lines.push(format!(
                    "@compute @workgroup_size({}, {}, {})",
                    func.workgroup_size[0], func.workgroup_size[1], func.workgroup_size[2]
                ));
            }
            ShaderStage::Helper => {}
        }

        let params_sig: Vec<String> = func
            .params
            .iter()
            .map(|(n, t, a)| match a {
                Some(attr) => format!("{} {}: {}", attr, n, t),
                None => format!("{}: {}", n, t),
            })
            .collect();

        let ret_sig = if func.return_type.is_empty() {
            String::new()
        } else if func.stage == ShaderStage::Helper || struct_names.contains(func.return_type.as_str())
        {
            format!(" -> {}", func.return_type)
        } else if let Some(ra) = &func.return_attr {
            format!(" -> {} {}", ra, func.return_type)
        } else if func.stage == ShaderStage::Fragment {
            format!(" -> @location(0) {}", func.return_type)
        } else if func.stage == ShaderStage::Vertex {
            format!(" -> @builtin(position) {}", func.return_type)
        } else {
            format!(" -> {}", func.return_type)
        };

        lines.push(format!(
            "fn {}({}){} {{",
            func.name,
            params_sig.join(", "),
            ret_sig
        ));
        let param_names: HashSet<String> = func
            .params
            .iter()
            .map(|(n, _, _)| n.clone())
            .collect();
        let rewritten_body =
            rewrite_wgsl_identifiers(&func.body, &func_renames[func_idx], &param_names);
        for body_line in rewritten_body.lines() {
            if !body_line.trim().is_empty() {
                if body_line.starts_with("  ") {
                    lines.push(body_line.to_string());
                } else {
                    lines.push(format!("  {}", body_line));
                }
            }
        }
        lines.push("}".to_string());
        lines.push(String::new());
    }

    Ok(CompiledWgslOutput {
        wgsl: lines.join("\n"),
        entry_points,
        stage_kinds,
        uses_dual_source_blending: uses_dual,
        uses_atomics,
        uses_threadgroup_memory: uses_tg,
    })
}
