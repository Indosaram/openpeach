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
        CString::new(text)
            .map(CString::into_raw)
            .unwrap_or(std::ptr::null_mut())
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

    struct BitWriter {
        bytes: Vec<u8>,
        bit_pos: usize,
    }

    impl BitWriter {
        fn new() -> Self {
            Self {
                bytes: Vec::new(),
                bit_pos: 0,
            }
        }

        fn write_bits(&mut self, val: u64, width: u32) {
            for i in 0..width {
                let byte_idx = self.bit_pos >> 3;
                let bit_idx = self.bit_pos & 7;
                if byte_idx >= self.bytes.len() {
                    self.bytes.push(0);
                }
                if ((val >> i) & 1) != 0 {
                    self.bytes[byte_idx] |= 1u8 << bit_idx;
                }
                self.bit_pos += 1;
            }
        }

        fn write_vbr(&mut self, mut val: u64, width: u32) {
            let mask = (1u64 << (width - 1)) - 1;
            let cont = 1u64 << (width - 1);
            loop {
                let chunk = val & mask;
                val >>= width - 1;
                if val != 0 {
                    self.write_bits(chunk | cont, width);
                } else {
                    self.write_bits(chunk, width);
                    break;
                }
            }
        }

        fn align32(&mut self) {
            let rem = self.bit_pos & 31;
            if rem != 0 {
                self.write_bits(0, (32 - rem) as u32);
            }
        }

        fn write_unabbrev(&mut self, abbrev_w: u32, code: u64, ops: &[u64]) {
            self.write_bits(3, abbrev_w);
            self.write_vbr(code, 6);
            self.write_vbr(ops.len() as u64, 6);
            for &o in ops {
                self.write_vbr(o, 6);
            }
        }

        fn enter_subblock(&mut self, parent_w: u32, block_id: u64, new_w: u32) -> usize {
            self.write_bits(1, parent_w);
            self.write_vbr(block_id, 8);
            self.write_vbr(new_w as u64, 4);
            self.align32();
            let len_pos = self.bit_pos >> 3;
            self.write_bits(0, 32);
            len_pos
        }

        fn end_block(&mut self, cur_w: u32, len_byte_pos: usize) {
            self.write_bits(0, cur_w);
            self.align32();
            let words = ((self.bit_pos >> 3) - (len_byte_pos + 4)) / 4;
            let le = (words as u32).to_le_bytes();
            self.bytes[len_byte_pos..len_byte_pos + 4].copy_from_slice(&le);
        }
    }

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

    #[test]
    fn lowers_unique_user_locations_helpers_control_flow_and_texture_sampling() {
        let msl = r#"
            struct VertexOut {
                float4 pos [[position]];
                float2 uv [[user(uv)]];
                float3 normal [[user(normal)]];
                float3 worldPos [[user(worldPos)]];
            };

            float3 fresnelSchlick(float cosTheta, float3 F0) {
                return F0 + (float3(1.0) - F0) * pow(saturate(1.0 - cosTheta), 5.0);
            }

            fragment float4 pbr_frag(
                VertexOut in [[stage_in]],
                texture2d<float> albedoTex [[texture(0)]],
                sampler linearSamp [[sampler(0)]]
            ) {
                float4 texel = albedoTex.sample(linearSamp, in.uv);
                if (texel.a < 0.1) {
                    discard_fragment();
                }
                const float3 n = normalize(in.normal);
                float3 acc = float3(0.0);
                for (int i = 0; i < 3; i++) {
                    acc += fresnelSchlick(0.5, texel.rgb) * 0.25;
                }
                return float4(acc + n * 0.1, texel.a);
            }
        "#;
        let out = compile_msl_to_wgsl(msl).expect("PBR fragment shader should compile");
        assert!(out.wgsl.contains("@builtin(position) pos: vec4<f32>,"));
        assert!(out.wgsl.contains("@location(0) uv: vec2<f32>,"));
        assert!(out.wgsl.contains("@location(1) normal: vec3<f32>,"));
        assert!(out.wgsl.contains("@location(2) worldPos: vec3<f32>,"));
        assert!(out.wgsl.contains("fn fresnelSchlick("));
        assert!(out.wgsl.contains("textureSample(albedoTex, linearSamp, in.uv)"));
        assert!(out.wgsl.contains("discard;"));
        assert!(out.wgsl.contains("let n: vec3<f32> = normalize(in.normal);"));
        assert!(out.wgsl.contains("for (var i: i32 = 0; i < 3; i++)"));
    }

    #[test]
    fn lowers_compute_explicit_workgroup_size_and_shared_memory() {
        let msl = r#"
            [[threads_per_threadgroup(16, 16, 1)]]
            kernel void cs_blur(
                texture2d<float, access::read> src [[texture(0)]],
                texture2d<float, access::write> dst [[texture(1)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                threadgroup float4 tile[64];
                float4 c = src.read(gid);
                tile[0] = c;
                threadgroup_barrier(mem_flags::mem_threadgroup);
                dst.write(tile[0], gid);
            }
        "#;
        let out = compile_msl_to_wgsl(msl).expect("compute shader should compile");
        assert!(out.wgsl.contains("@compute @workgroup_size(16, 16, 1)"));
        assert!(out.wgsl.contains("var<workgroup> tile: array<vec4<f32>, 64>;"));
        assert!(out.wgsl.contains("textureLoad(src, gid, 0)"));
        assert!(out.wgsl.contains("textureStore(dst, gid, tile[0])"));
        assert!(out.wgsl.contains("workgroupBarrier();"));
        assert!(out.uses_threadgroup_memory);
    }

    #[test]
    fn decodes_real_llvm_air_bitcode_instructions_into_wgsl() {
        let mut bw = BitWriter::new();
        let mod_len = bw.enter_subblock(2, 8, 3); // MODULE_BLOCK
        // TYPE_BLOCK_NEW (17): [0]=f32, [1]=vec4<f32>, [2]=fn(vec4<f32>, vec4<f32>)->vec4<f32>
        let ty_len = bw.enter_subblock(3, 17, 3);
        bw.write_unabbrev(3, 3, &[]); // float
        bw.write_unabbrev(3, 12, &[4, 0]); // vec4<f32>
        bw.write_unabbrev(3, 21, &[0, 1, 1, 1]); // fn(vec4, vec4) -> vec4
        bw.end_block(3, ty_len);

        // MODULE_CODE_FUNCTION (8): type=2, cc=0, isProto=0
        bw.write_unabbrev(3, 8, &[2, 0, 0]);

        // VALUE_SYMTAB (14): val 0 = "air_blend_frag"
        let sym_len = bw.enter_subblock(3, 14, 3);
        let mut ops = vec![0u64];
        ops.extend(b"air_blend_frag".iter().map(|&b| b as u64));
        bw.write_unabbrev(3, 1, &ops);
        bw.end_block(3, sym_len);

        // FUNCTION_BLOCK (12): values: [0]=fn, [1]=p0, [2]=p1
        let fn_len = bw.enter_subblock(3, 12, 3);
        // BINOP fadd (p0 + p1): curVal=3 => rel(p0)=2, rel(p1)=1, op=0 (add)
        bw.write_unabbrev(3, 2, &[2, 1, 0]); // v3 = (p0 + p1)
        // BINOP fmul (v3 * p0): curVal=4 => rel(v3)=1, rel(p0)=3, op=2 (mul)
        bw.write_unabbrev(3, 2, &[1, 3, 2]); // v4 = (v3 * p0)
        // RET v4: curVal=5 => rel(v4)=1
        bw.write_unabbrev(3, 10, &[1]);
        bw.end_block(3, fn_len);

        bw.end_block(3, mod_len);

        let mut bc = vec![0x42, 0x43, 0xC0, 0xDE];
        bc.extend_from_slice(&bw.bytes);

        let out = compile_metallib_air_to_wgsl(&bc).expect("raw AIR bitcode should compile");
        assert_eq!(out.entry_points, vec!["air_blend_frag".to_string()]);
        assert!(out.wgsl.contains("let v3 = (p0 + p1);"));
        assert!(out.wgsl.contains("let v4 = (v3 * p0);"));
        assert!(out.wgsl.contains("return v4;"));
        assert!(!out.wgsl.contains("return vec4<f32>(1.0, 1.0, 1.0, 1.0);"));
    }

    #[test]
    fn rewrites_colliding_bindings_without_corrupting_calls_types_or_locals_and_avoids_sampler_slot_collision() {
        let msl = r#"
            struct Color { float r; float g; float b; float a; };
            float4 tint(float4 c, float k) { return c * k; }

            vertex float4 vs_main(
                constant float4& mix [[buffer(0)]],
                constant float4& u [[buffer(1)]]
            ) {
                return mix + u;
            }

            fragment float4 fs_main(
                constant Color& Color [[buffer(0)]],
                constant float4& tint [[buffer(1)]],
                constant float4& mix [[buffer(2)]],
                constant float4& u [[buffer(3)]],
                texture2d<float> tex [[texture(0)]],
                sampler explicitSamp [[sampler(0)]]
            ) {
                constexpr sampler autoSamp(filter::linear);
                Color c = Color(Color.r, Color.g, Color.b, Color.a);
                float u = u.x;
                float4 s0 = tex.sample(explicitSamp, float2(u));
                float4 s1 = tex.sample(autoSamp, float2(c.r));
                return mix(tint(tint, 0.5), s0 + s1, mix.x);
            }
        "#;
        let out = compile_msl_to_wgsl(msl).expect("shader with colliding names should compile");
        assert!(out.wgsl.contains("@group(1) @binding(0) var<uniform> Color_g1_b0: Color;"));
        assert!(out.wgsl.contains("@group(1) @binding(1) var<uniform> tint_g1_b1: vec4<f32>;"));
        assert!(out.wgsl.contains("@group(1) @binding(2) var<uniform> mix_g1_b2: vec4<f32>;"));
        assert!(out.wgsl.contains("@group(1) @binding(3) var<uniform> u_g1_b3: vec4<f32>;"));
        assert!(out.wgsl.contains("@group(1) @binding(32) var explicitSamp: sampler;"));
        assert!(out.wgsl.contains("@group(1) @binding(33) var autoSamp: sampler;"));
        assert!(out.wgsl.contains("var c: Color = Color(Color_g1_b0.r, Color_g1_b0.g, Color_g1_b0.b, Color_g1_b0.a);"));
        assert!(out.wgsl.contains("var u: f32 = u_g1_b3.x;"));
        assert!(out.wgsl.contains("textureSample(tex, explicitSamp, vec2<f32>(u))"));
        assert!(out.wgsl.contains("return mix(tint(tint_g1_b1, 0.5), s0 + s1, mix_g1_b2.x);"));
    }
}
