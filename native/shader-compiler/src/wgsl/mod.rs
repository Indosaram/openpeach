use crate::msl::{ShaderIrModule, ShaderStage};
use crate::{CompiledWgslOutput, ShaderRefusalError};
use std::collections::HashSet;

pub fn emit_wgsl(module: &ShaderIrModule) -> Result<CompiledWgslOutput, ShaderRefusalError> {
    let mut lines: Vec<String> = Vec::new();
    let mut entry_points = Vec::new();
    let mut stage_kinds = Vec::new();
    let mut uses_dual = false;
    let mut uses_atomics = false;
    let mut uses_tg = false;

    let needs_f16 = module.structs.iter().any(|s| s.fields.iter().any(|f| f.wgsl_type.contains("f16")))
        || module.functions.iter().any(|f| f.body.contains("f16") || f.return_type.contains("f16"));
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

    let mut emitted_bindings: HashSet<(u32, String)> = HashSet::new();
    for func in &module.functions {
        for b in &func.bindings {
            if !emitted_bindings.insert((b.binding, b.name.clone())) {
                continue;
            }
            let decl = match b.kind.as_str() {
                "storage" => format!("@group(0) @binding({}) var<storage, read_write> {}: {};", b.binding, b.name, b.wgsl_type),
                "uniform" => format!("@group(0) @binding({}) var<uniform> {}: {};", b.binding, b.name, b.wgsl_type),
                "texture" | "depth_texture" | "cube_texture" | "sampler" => {
                    format!("@group(0) @binding({}) var {}: {};", b.binding, b.name, b.wgsl_type)
                }
                _ => format!("@group(0) @binding({}) var<uniform> {}: {};", b.binding, b.name, b.wgsl_type),
            };
            lines.push(decl);
        }
    }
    if !emitted_bindings.is_empty() {
        lines.push(String::new());
    }

    for func in &module.functions {
        entry_points.push(func.name.clone());
        uses_dual |= func.dual_source_blending;
        uses_atomics |= func.uses_atomics;
        uses_tg |= func.uses_threadgroup_memory;

        match func.stage {
            ShaderStage::Vertex => {
                stage_kinds.push("vertex".to_string());
                lines.push("@vertex".to_string());
            }
            ShaderStage::Fragment => {
                stage_kinds.push("fragment".to_string());
                lines.push("@fragment".to_string());
            }
            ShaderStage::Compute => {
                stage_kinds.push("compute".to_string());
                lines.push("@compute @workgroup_size(64, 1, 1)".to_string());
            }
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
        } else if func.stage == ShaderStage::Fragment && func.return_type.starts_with("vec4") {
            format!(" -> @location(0) {}", func.return_type)
        } else if func.stage == ShaderStage::Vertex && func.return_type.starts_with("vec4") {
            format!(" -> @builtin(position) {}", func.return_type)
        } else {
            format!(" -> {}", func.return_type)
        };

        lines.push(format!("fn {}({}){} {{", func.name, params_sig.join(", "), ret_sig));
        for body_line in func.body.lines() {
            if !body_line.trim().is_empty() {
                lines.push(format!("  {}", body_line.trim()));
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
