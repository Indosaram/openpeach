pub mod air;
pub mod msl;
pub mod wgsl;

use std::ffi::{CStr, CString};
use std::os::raw::c_char;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShaderRefusalError {
    pub code: String,
    pub message: String,
    pub line: Option<usize>,
}

impl std::fmt::Display for ShaderRefusalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.line {
            Some(l) => write!(f, "[{}] line {}: {}", self.code, l, self.message),
            None => write!(f, "[{}] {}", self.code, self.message),
        }
    }
}

impl std::error::Error for ShaderRefusalError {}

#[derive(Debug, Clone)]
pub struct CompiledWgslOutput {
    pub wgsl: String,
    pub entry_points: Vec<String>,
    pub stage_kinds: Vec<String>,
    pub uses_dual_source_blending: bool,
    pub uses_atomics: bool,
    pub uses_threadgroup_memory: bool,
}

pub fn compile_msl_to_wgsl(msl_source: &str) -> Result<CompiledWgslOutput, ShaderRefusalError> {
    let module = msl::parse_msl(msl_source)?;
    wgsl::emit_wgsl(&module)
}

pub fn compile_metallib_air_to_wgsl(bytes: &[u8]) -> Result<CompiledWgslOutput, ShaderRefusalError> {
    let ir = air::decode_metallib_air(bytes)?;
    wgsl::emit_wgsl(&ir)
}

#[no_mangle]
pub unsafe extern "C" fn op_compile_msl_to_wgsl(msl_utf8: *const c_char) -> *mut c_char {
    if msl_utf8.is_null() {
        return std::ptr::null_mut();
    }
    let result = std::panic::catch_unwind(|| {
        let src = match CStr::from_ptr(msl_utf8).to_str() {
            Ok(s) => s,
            Err(_) => return std::ptr::null_mut(),
        };
        let text = match compile_msl_to_wgsl(src) {
            Ok(out) => out.wgsl,
            Err(err) => format!("// OPENPEACH_SHADER_REFUSAL: {}", err),
        };
        CString::new(text).map(CString::into_raw).unwrap_or(std::ptr::null_mut())
    });
    result.unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub unsafe extern "C" fn op_shader_free_string(ptr: *mut c_char) {
    if !ptr.is_null() {
        let _ = CString::from_raw(ptr);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compiles_basic_fragment_msl_to_wgsl() {
        let msl = r#"
            fragment float4 fs_main(float4 color [[color(0)]]) {
                return color;
            }
        "#;
        let out = compile_msl_to_wgsl(msl).expect("valid MSL should compile to WGSL");
        assert!(out.entry_points.iter().any(|e| e == "fs_main"));
        assert!(out.wgsl.contains("@fragment"));
    }

    #[test]
    fn refuses_unsupported_raytracing_feature() {
        let msl = r#"
            kernel void rt_main(raytracing::acceleration_structure<> accel [[buffer(0)]]) {
                return;
            }
        "#;
        let err = compile_msl_to_wgsl(msl).expect_err("raytracing should be refused");
        assert!(!err.code.is_empty());
    }
}
