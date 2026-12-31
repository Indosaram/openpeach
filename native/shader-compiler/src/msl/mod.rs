use crate::ShaderRefusalError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShaderStage {
    Vertex,
    Fragment,
    Compute,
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
pub struct ShaderBinding {
    pub binding: u32,
    pub name: String,
    pub kind: String, // uniform | storage | texture | depth_texture | cube_texture | sampler
    pub wgsl_type: String,
}

#[derive(Debug, Clone)]
pub struct ShaderFunction {
    pub stage: ShaderStage,
    pub name: String,
    pub return_type: String,
    pub params: Vec<(String, String, Option<String>)>,
    pub bindings: Vec<ShaderBinding>,
    pub body: String,
    pub early_fragment_tests: bool,
    pub dual_source_blending: bool,
    pub uses_atomics: bool,
    pub uses_threadgroup_memory: bool,
}

#[derive(Debug, Clone)]
pub struct ShaderIrModule {
    pub structs: Vec<ShaderStruct>,
    pub functions: Vec<ShaderFunction>,
}

pub fn map_msl_type_to_wgsl(raw: &str) -> String {
    let t = raw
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
        "void" => "".to_string(),
        "float" => "f32".to_string(),
        "half" => "f16".to_string(),
        "int" | "int32_t" => "i32".to_string(),
        "uint" | "uint32_t" => "u32".to_string(),
        "int64_t" | "long" => "i32".to_string(),
        "uint64_t" | "ulong" => "u32".to_string(),
        "bool" => "bool".to_string(),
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
        "float3x3" => "mat3x3<f32>".to_string(),
        "float4x4" => "mat4x4<f32>".to_string(),
        "atomic_uint" => "atomic<u32>".to_string(),
        "atomic_int" => "atomic<i32>".to_string(),
        "sampler" => "sampler".to_string(),
        other if other.starts_with("texture2d<") => "texture_2d<f32>".to_string(),
        other if other.starts_with("depth2d<") => "texture_depth_2d".to_string(),
        other if other.starts_with("texturecube<") => "texture_cube<f32>".to_string(),
        other if other.starts_with("texture3d<") => "texture_3d<f32>".to_string(),
        other => other.to_string(),
    }
}

fn translate_msl_body(body: &str) -> (String, bool, bool) {
    let mut out = body.to_string();
    let uses_atomics = out.contains("atomic_fetch_add") || out.contains("atomic_compare_exchange");
    let uses_tg = out.contains("threadgroup ") || out.contains("threadgroup_barrier");
    let replacements = [
        ("discard_fragment();", "discard;"),
        ("threadgroup_barrier(mem_flags::mem_threadgroup);", "workgroupBarrier();"),
        ("threadgroup_barrier(mem_flags::mem_device);", "storageBarrier();"),
        ("atomic_fetch_add_explicit(", "atomicAdd("),
        ("atomic_compare_exchange_weak_explicit(", "atomicCompareExchangeWeak("),
        (", memory_order_relaxed", ""),
        (", memory_order_acquire", ""),
        (", memory_order_release", ""),
        (", memory_order_acq_rel", ""),
        (", memory_order_seq_cst", ""),
        ("float4(", "vec4<f32>("),
        ("float3(", "vec3<f32>("),
        ("float2(", "vec2<f32>("),
        ("half4(", "vec4<f16>("),
        ("half3(", "vec3<f16>("),
        ("half2(", "vec2<f16>("),
        ("uint4(", "vec4<u32>("),
        ("uint3(", "vec3<u32>("),
        ("uint2(", "vec2<u32>("),
        ("int4(", "vec4<i32>("),
        ("int3(", "vec3<i32>("),
        ("int2(", "vec2<i32>("),
        ("float4x4(", "mat4x4<f32>("),
        ("float3x3(", "mat3x3<f32>("),
    ];
    for (from, to) in replacements {
        out = out.replace(from, to);
    }
    (out, uses_atomics, uses_tg)
}

pub fn parse_msl(source: &str) -> Result<ShaderIrModule, ShaderRefusalError> {
    if source.contains("raytracing::intersector") {
        return Err(ShaderRefusalError {
            code: "UNSUPPORTED_RAYTRACING".to_string(),
            message: "Hardware raytracing::intersector is not supported in WebGPU WGSL.".to_string(),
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

    let mut structs = Vec::new();
    let mut functions = Vec::new();
    let bytes = source.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        // Parse struct blocks
        if source[i..].starts_with("struct ") {
            let start = i + 7;
            if let Some(brace_rel) = source[start..].find('{') {
                let name = source[start..start + brace_rel].trim().to_string();
                let body_start = start + brace_rel + 1;
                if let Some(end_rel) = source[body_start..].find('}') {
                    let body = &source[body_start..body_start + end_rel];
                    let mut fields = Vec::new();
                    for raw_line in body.split(';') {
                        let line = raw_line.trim();
                        if line.is_empty() {
                            continue;
                        }
                        let mut attr = None;
                        let clean = if let Some(a_start) = line.find("[[") {
                            if let Some(a_end) = line[a_start..].find("]]") {
                                let inner = &line[a_start + 2..a_start + a_end];
                                attr = map_msl_attribute(inner);
                                format!("{}{}", &line[..a_start], &line[a_start + a_end + 2..])
                            } else {
                                line.to_string()
                            }
                        } else {
                            line.to_string()
                        };
                        let parts: Vec<&str> = clean.split_whitespace().collect();
                        if parts.len() >= 2 {
                            let field_name = parts.last().unwrap().trim().to_string();
                            let field_type = map_msl_type_to_wgsl(&parts[..parts.len() - 1].join(" "));
                            fields.push(ShaderStructField {
                                name: field_name,
                                wgsl_type: field_type,
                                attr,
                            });
                        }
                    }
                    structs.push(ShaderStruct { name, fields });
                    i = body_start + end_rel + 1;
                    continue;
                }
            }
        }

        // Parse entry point functions
        let stage_match = if source[i..].starts_with("vertex ") {
            Some((ShaderStage::Vertex, 7))
        } else if source[i..].starts_with("fragment ") {
            Some((ShaderStage::Fragment, 9))
        } else if source[i..].starts_with("kernel ") {
            Some((ShaderStage::Compute, 7))
        } else {
            None
        };

        if let Some((stage, skip)) = stage_match {
            let lookback_start = source[..i]
                .char_indices()
                .rev()
                .nth(64)
                .map(|(idx, _)| idx)
                .unwrap_or(0);
            let early_fragment_tests = source[lookback_start..i].contains("[[early_fragment_tests]]");
            let sig_start = i + skip;
            if let Some(paren_rel) = source[sig_start..].find('(') {
                let header = source[sig_start..sig_start + paren_rel].trim();
                let h_parts: Vec<&str> = header.split_whitespace().collect();
                let fn_name = h_parts.last().copied().unwrap_or("main").to_string();
                let ret_type = if h_parts.len() > 1 {
                    map_msl_type_to_wgsl(&h_parts[..h_parts.len() - 1].join(" "))
                } else {
                    String::new()
                };
                let params_start = sig_start + paren_rel + 1;
                let mut p_depth = 1usize;
                let mut p_pos = params_start;
                while p_pos < len && p_depth > 0 {
                    if bytes[p_pos] == b'(' {
                        p_depth += 1;
                    } else if bytes[p_pos] == b')' {
                        p_depth -= 1;
                    }
                    p_pos += 1;
                }
                if p_depth == 0 {
                    let params_str = &source[params_start..p_pos.saturating_sub(1)];
                    let after_params = p_pos;
                    if let Some(open_brace_rel) = source[after_params..].find('{') {
                        let body_start = after_params + open_brace_rel + 1;
                        let mut depth = 1usize;
                        let mut pos = body_start;
                        while pos < len && depth > 0 {
                            if bytes[pos] == b'{' {
                                depth += 1;
                            } else if bytes[pos] == b'}' {
                                depth -= 1;
                            }
                            pos += 1;
                        }
                        let raw_body = &source[body_start..pos.saturating_sub(1)];
                        let (wgsl_body, uses_atomics, uses_tg) = translate_msl_body(raw_body);
                        let mut params = Vec::new();
                        let mut bindings = Vec::new();
                        let mut dual_source = false;

                        for raw_p in params_str.split(',') {
                            let p = raw_p.trim();
                            if p.is_empty() {
                                continue;
                            }
                            if p.contains("[[index(1)]]") {
                                dual_source = true;
                            }
                            if let Some((b_kind, b_idx)) = extract_binding_attr(p) {
                                let without_attr = strip_attr(p);
                                let toks: Vec<&str> = without_attr.split_whitespace().collect();
                                if toks.len() >= 2 {
                                    let pname = toks.last().unwrap().trim_start_matches('*').trim_start_matches('&').to_string();
                                    let ptype = map_msl_type_to_wgsl(&toks[..toks.len() - 1].join(" "));
                                    bindings.push(ShaderBinding {
                                        binding: b_idx,
                                        name: pname,
                                        kind: b_kind,
                                        wgsl_type: ptype,
                                    });
                                }
                            } else {
                                let attr = extract_first_attr(p).and_then(|a| map_msl_attribute(&a));
                                let without_attr = strip_attr(p);
                                let toks: Vec<&str> = without_attr.split_whitespace().collect();
                                if toks.len() >= 2 {
                                    let pname = toks.last().unwrap().to_string();
                                    let ptype = map_msl_type_to_wgsl(&toks[..toks.len() - 1].join(" "));
                                    params.push((pname, ptype, attr));
                                }
                            }
                        }

                        functions.push(ShaderFunction {
                            stage,
                            name: fn_name,
                            return_type: ret_type,
                            params,
                            bindings,
                            body: wgsl_body,
                            early_fragment_tests,
                            dual_source_blending: dual_source || raw_body.contains("[[index(1)]]"),
                            uses_atomics,
                            uses_threadgroup_memory: uses_tg,
                        });
                        i = pos;
                        continue;
                    }
                }
            }
        }
        let step = source[i..].chars().next().map_or(1, char::len_utf8);
        i += step;
    }

    if functions.is_empty() {
        return Err(ShaderRefusalError {
            code: "NO_ENTRY_POINTS".to_string(),
            message: "No Metal vertex, fragment, or kernel entry points found in MSL source.".to_string(),
            line: None,
        });
    }

    Ok(ShaderIrModule { structs, functions })
}

fn extract_first_attr(s: &str) -> Option<String> {
    let start = s.find("[[")?;
    let end = s[start + 2..].find("]]")?;
    Some(s[start + 2..start + 2 + end].trim().to_string())
}

fn strip_attr(s: &str) -> String {
    let mut res = s.to_string();
    while let Some(start) = res.find("[[") {
        if let Some(end) = res[start + 2..].find("]]") {
            res.replace_range(start..start + 2 + end + 2, "");
        } else {
            break;
        }
    }
    res.trim().to_string()
}

fn extract_binding_attr(param: &str) -> Option<(String, u32)> {
    let attr = extract_first_attr(param)?;
    let parse_idx = |prefix: &str| -> Option<u32> {
        let rest = attr.strip_prefix(prefix)?.strip_suffix(')')?;
        rest.trim().parse::<u32>().ok()
    };
    if let Some(n) = parse_idx("buffer(") {
        let kind = if param.contains("device ") { "storage" } else { "uniform" };
        return Some((kind.to_string(), n));
    }
    if let Some(n) = parse_idx("texture(") {
        let kind = if param.contains("depth2d") {
            "depth_texture"
        } else if param.contains("texturecube") {
            "cube_texture"
        } else {
            "texture"
        };
        return Some((kind.to_string(), 16 + n));
    }
    if let Some(n) = parse_idx("sampler(") {
        return Some(("sampler".to_string(), 32 + n));
    }
    None
}

fn map_msl_attribute(inner: &str) -> Option<String> {
    let a = inner.trim();
    match a {
        "position" => Some("@builtin(position)".to_string()),
        "vertex_id" => Some("@builtin(vertex_index)".to_string()),
        "instance_id" => Some("@builtin(instance_index)".to_string()),
        "thread_position_in_grid" => Some("@builtin(global_invocation_id)".to_string()),
        "thread_position_in_threadgroup" => Some("@builtin(local_invocation_id)".to_string()),
        "threadgroup_position_in_grid" => Some("@builtin(workgroup_id)".to_string()),
        "stage_in" => None,
        other if other.starts_with("attribute(") => {
            let n = other.trim_start_matches("attribute(").trim_end_matches(')');
            Some(format!("@location({})", n))
        }
        other if other.starts_with("color(") => {
            let n = other.trim_start_matches("color(").trim_end_matches(')');
            Some(format!("@location({})", n))
        }
        other if other.starts_with("user(") => Some("@location(0)".to_string()),
        _ => None,
    }
}
