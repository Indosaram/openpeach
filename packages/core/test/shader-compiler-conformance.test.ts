import { describe, expect, test } from 'bun:test';
import {
  compileMetallibAirToWgsl,
  compileMslToWgsl,
} from '../src/shader-compiler.ts';

// ============================================================================
// WGSL Structural & Hygiene Validator
// ============================================================================

function validateGeneratedWgsl(wgsl: string, name: string): void {
  // 1. Balanced delimiters
  let braces = 0;
  let parens = 0;
  let brackets = 0;
  for (let i = 0; i < wgsl.length; i++) {
    const ch = wgsl[i]!;
    if (ch === '{') braces += 1;
    else if (ch === '}') braces -= 1;
    else if (ch === '(') parens += 1;
    else if (ch === ')') parens -= 1;
    else if (ch === '[') brackets += 1;
    else if (ch === ']') brackets -= 1;
    if (braces < 0 || parens < 0 || brackets < 0) {
      throw new Error(`[${name}] Unbalanced delimiter at offset ${i}:\n${wgsl}`);
    }
  }
  expect(braces).toBe(0);
  expect(parens).toBe(0);
  expect(brackets).toBe(0);

  // 2. Zero untranslated Metal / MSL tokens
  const forbidden: Array<[RegExp, string]> = [
    [/\[\[/, 'MSL attribute [[ '],
    [/\]\]/, 'MSL attribute ]]'],
    [/\bdiscard_fragment\b/, 'discard_fragment'],
    [/\bthreadgroup_barrier\b/, 'threadgroup_barrier'],
    [/\batomic_fetch_\w+_explicit\b/, 'atomic_fetch_*_explicit'],
    [/\bmemory_order_\w+\b/, 'memory_order_*'],
    [/\bfloat[234]\b/, 'MSL vector type float2/3/4'],
    [/\bfloat[234]x[234]\b/, 'MSL matrix type floatNxM'],
    [/\bhalf[234]\b/, 'MSL half vector type'],
    [/\btexture2d\s*</, 'MSL texture2d<>'],
    [/\bdepth2d\s*</, 'MSL depth2d<>'],
    [/\btexturecube\s*</, 'MSL texturecube<>'],
    [/\.\s*sample\s*\(/, 'MSL .sample() method'],
    [/\.\s*sample_compare\s*\(/, 'MSL .sample_compare() method'],
    [/\.\s*read\s*\(/, 'MSL .read() method'],
    [/\.\s*write\s*\(/, 'MSL .write() method'],
  ];
  for (const [re, desc] of forbidden) {
    if (re.test(wgsl)) {
      throw new Error(`[${name}] Untranslated MSL token (${desc}) found in WGSL:\n${wgsl}`);
    }
  }

  // 3. Unique @group(G) @binding(B) pairs
  const seenBindings = new Set<string>();
  const bindRe = /@group\((\d+)\)\s*@binding\((\d+)\)/g;
  let bm: RegExpExecArray | null;
  while ((bm = bindRe.exec(wgsl)) !== null) {
    const key = `${bm[1]}:${bm[2]}`;
    if (seenBindings.has(key)) {
      throw new Error(`[${name}] Duplicate binding ${key} in WGSL:\n${wgsl}`);
    }
    seenBindings.add(key);
  }

  // 4. Unique @location(N) within each struct (unless @blend_src differs for dual-source blending)
  const structRe = /struct\s+\w+\s*\{([\s\S]*?)\};/g;
  let sm: RegExpExecArray | null;
  while ((sm = structRe.exec(wgsl)) !== null) {
    const body = sm[1]!;
    const locs = new Set<string>();
    for (const line of body.split('\n')) {
      const lm = /@location\((\d+)\)/.exec(line);
      if (!lm) continue;
      const bsm = /@blend_src\((\d+)\)/.exec(line);
      const locKey = `${lm[1]}:${bsm ? bsm[1] : '0'}`;
      if (locs.has(locKey)) {
        throw new Error(`[${name}] Duplicate @location(${locKey}) in struct:\n${sm[0]}`);
      }
      locs.add(locKey);
    }
  }
}

// ============================================================================
// Minimal Real LLVM Bitstream Encoder (for AIR Bitcode Conformance Cases)
// ============================================================================

class LlvmBitWriter {
  private readonly bytes: number[] = [];
  private bitPos = 0;

  writeBits(val: number, width: number): void {
    for (let i = 0; i < width; i++) {
      const byteIdx = this.bitPos >>> 3;
      const bitIdx = this.bitPos & 7;
      while (this.bytes.length <= byteIdx) this.bytes.push(0);
      if (((val >>> i) & 1) !== 0) {
        this.bytes[byteIdx]! |= 1 << bitIdx;
      }
      this.bitPos += 1;
    }
  }

  writeVbr(val: number, width: number): void {
    let v = Math.floor(val);
    const mask = (1 << (width - 1)) - 1;
    const cont = 1 << (width - 1);
    while (true) {
      const chunk = v & mask;
      v = Math.floor(v / (1 << (width - 1)));
      if (v > 0) this.writeBits(chunk | cont, width);
      else {
        this.writeBits(chunk, width);
        break;
      }
    }
  }

  align32(): void {
    const rem = this.bitPos & 31;
    if (rem !== 0) this.writeBits(0, 32 - rem);
  }

  enterSubblock(parentW: number, blockId: number, newW: number): number {
    this.writeBits(1, parentW);
    this.writeVbr(blockId, 8);
    this.writeVbr(newW, 4);
    this.align32();
    const lenBytePos = this.bitPos >>> 3;
    this.writeBits(0, 32);
    return lenBytePos;
  }

  endBlock(curW: number, lenBytePos: number): void {
    this.writeBits(0, curW);
    this.align32();
    const words = ((this.bitPos >>> 3) - (lenBytePos + 4)) / 4;
    this.bytes[lenBytePos + 0] = words & 0xff;
    this.bytes[lenBytePos + 1] = (words >>> 8) & 0xff;
    this.bytes[lenBytePos + 2] = (words >>> 16) & 0xff;
    this.bytes[lenBytePos + 3] = (words >>> 24) & 0xff;
  }

  writeUnabbrev(abbrevW: number, code: number, ops: number[]): void {
    this.writeBits(3, abbrevW);
    this.writeVbr(code, 6);
    this.writeVbr(ops.length, 6);
    for (const o of ops) this.writeVbr(o, 6);
  }

  writeDefineAbbrev(abbrevW: number, ops: Array<{ lit?: number; fixed?: number; vbr?: number }>): void {
    this.writeBits(2, abbrevW);
    this.writeVbr(ops.length, 5);
    for (const op of ops) {
      if (op.lit !== undefined) {
        this.writeBits(1, 1);
        this.writeVbr(op.lit, 8);
      } else if (op.fixed !== undefined) {
        this.writeBits(0, 1);
        this.writeBits(1, 3);
        this.writeVbr(op.fixed, 5);
      } else if (op.vbr !== undefined) {
        this.writeBits(0, 1);
        this.writeBits(2, 3);
        this.writeVbr(op.vbr, 5);
      }
    }
  }

  toBitcodeBytes(): Uint8Array {
    const out = new Uint8Array(4 + this.bytes.length);
    out.set([0x42, 0x43, 0xc0, 0xde], 0);
    out.set(this.bytes, 4);
    return out;
  }
}

function f32ToBits(f: number): number {
  const buf = new ArrayBuffer(4);
  const dv = new DataView(buf);
  dv.setFloat32(0, f, true);
  return dv.getUint32(0, true);
}

function wrapInDarwinBitcodeWrapper(bc: Uint8Array): Uint8Array {
  const out = new Uint8Array(20 + bc.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x0b17c0de, true);
  dv.setUint32(4, 0, true);
  dv.setUint32(8, 20, true);
  dv.setUint32(12, bc.byteLength, true);
  dv.setUint32(16, 0, true);
  out.set(bc, 20);
  return out;
}

function wrapInMtlbContainer(name: string, stage: 0 | 1 | 2, bc: Uint8Array): Uint8Array {
  const hdr = new Uint8Array(16);
  hdr.set([0x4d, 0x54, 0x4c, 0x42, 0x01, 0x00, 0x02, 0x00], 0);
  const nb = new TextEncoder().encode(`${name}\0`);
  const nameRec = new Uint8Array(6 + nb.length);
  nameRec.set([0x4e, 0x41, 0x4d, 0x45, nb.length & 0xff, (nb.length >> 8) & 0xff], 0);
  nameRec.set(nb, 6);
  const typeRec = new Uint8Array([0x54, 0x59, 0x50, 0x45, 0x01, 0x00, stage]);
  const out = new Uint8Array(hdr.byteLength + nameRec.byteLength + typeRec.byteLength + bc.byteLength);
  let p = 0;
  out.set(hdr, p); p += hdr.byteLength;
  out.set(nameRec, p); p += nameRec.byteLength;
  out.set(typeRec, p); p += typeRec.byteLength;
  out.set(bc, p);
  return out;
}

function buildAirBinopBitcode(fnName: string, binopCode: number, useAbbrev = false): Uint8Array {
  const bw = new LlvmBitWriter();
  const modLen = bw.enterSubblock(2, 8, 3);
  const tyLen = bw.enterSubblock(3, 17, 3);
  bw.writeUnabbrev(3, 3, []); // 0: f32
  bw.writeUnabbrev(3, 12, [4, 0]); // 1: vec4<f32>
  bw.writeUnabbrev(3, 21, [0, 1, 1, 1]); // 2: fn(vec4, vec4) -> vec4
  bw.endBlock(3, tyLen);

  bw.writeUnabbrev(3, 8, [2, 0, 0]); // func 0

  const symLen = bw.enterSubblock(3, 14, 3);
  bw.writeUnabbrev(3, 1, [0, ...Array.from(fnName).map((c) => c.charCodeAt(0))]);
  bw.endBlock(3, symLen);

  const fnLen = bw.enterSubblock(3, 12, 3);
  if (useAbbrev) {
    // Define abbrev ID 4: literal code=2 (BINOP), fixed(4) lhs, fixed(4) rhs, fixed(4) op
    bw.writeDefineAbbrev(3, [{ lit: 2 }, { fixed: 4 }, { fixed: 4 }, { fixed: 4 }]);
    bw.writeBits(4, 3);
    bw.writeBits(2, 4); // rel(p0)
    bw.writeBits(1, 4); // rel(p1)
    bw.writeBits(binopCode, 4);
  } else {
    bw.writeUnabbrev(3, 2, [2, 1, binopCode]); // v3 = p0 op p1
  }
  bw.writeUnabbrev(3, 10, [1]); // ret v3
  bw.endBlock(3, fnLen);
  bw.endBlock(3, modLen);
  return bw.toBitcodeBytes();
}

function buildAirIntrinsicCallBitcode(fnName: string, intrinsicName: string, argCount: number): Uint8Array {
  const bw = new LlvmBitWriter();
  const modLen = bw.enterSubblock(2, 8, 3);
  const tyLen = bw.enterSubblock(3, 17, 3);
  bw.writeUnabbrev(3, 3, []); // 0: f32
  bw.writeUnabbrev(3, 12, [4, 0]); // 1: vec4<f32>
  bw.writeUnabbrev(3, 12, [2, 0]); // 2: vec2<f32>
  bw.writeUnabbrev(3, 21, [0, 1, 1, 1]); // 3: intrinsic fn type
  bw.writeUnabbrev(3, 21, [0, 1, 1, 2]); // 4: entry fn(vec4, vec2) -> vec4
  bw.endBlock(3, tyLen);

  bw.writeUnabbrev(3, 8, [3, 0, 1]); // func 0: prototype intrinsic
  bw.writeUnabbrev(3, 8, [4, 0, 0]); // func 1: entry definition

  const symLen = bw.enterSubblock(3, 14, 3);
  bw.writeUnabbrev(3, 1, [0, ...Array.from(intrinsicName).map((c) => c.charCodeAt(0))]);
  bw.writeUnabbrev(3, 1, [1, ...Array.from(fnName).map((c) => c.charCodeAt(0))]);
  bw.endBlock(3, symLen);

  // Values inside FUNCTION_BLOCK: [0]=intrinsic, [1]=entry, [2]=p0, [3]=p1
  const fnLen = bw.enterSubblock(3, 12, 3);
  const args = argCount === 1 ? [2] : argCount === 2 ? [2, 1] : [2, 1, 2];
  bw.writeUnabbrev(3, 34, [0, 0, 0, ...args]); // v4 = call intrinsic(p0, p1)
  bw.writeUnabbrev(3, 10, [1]); // ret v4
  bw.endBlock(3, fnLen);
  bw.endBlock(3, modLen);
  return bw.toBitcodeBytes();
}

function buildAirConstantsInsertEltBitcode(fnName: string): Uint8Array {
  const bw = new LlvmBitWriter();
  const modLen = bw.enterSubblock(2, 8, 3);
  const tyLen = bw.enterSubblock(3, 17, 3);
  bw.writeUnabbrev(3, 3, []); // 0: f32
  bw.writeUnabbrev(3, 12, [4, 0]); // 1: vec4<f32>
  bw.writeUnabbrev(3, 21, [0, 1, 0]); // 2: fn(f32) -> vec4<f32>
  bw.endBlock(3, tyLen);

  bw.writeUnabbrev(3, 8, [2, 0, 0]); // func 0

  const constLen = bw.enterSubblock(3, 11, 3);
  bw.writeUnabbrev(3, 1, [0]); // SETTYPE f32
  bw.writeUnabbrev(3, 6, [f32ToBits(0.25)]); // const 0: 0.25
  bw.writeUnabbrev(3, 6, [f32ToBits(0.75)]); // const 1: 0.75
  bw.endBlock(3, constLen);

  const symLen = bw.enterSubblock(3, 14, 3);
  bw.writeUnabbrev(3, 1, [0, ...Array.from(fnName).map((c) => c.charCodeAt(0))]);
  bw.endBlock(3, symLen);

  // Values: [0]=fn, [1]=0.25, [2]=0.75, [3]=p0
  const fnLen = bw.enterSubblock(3, 12, 3);
  bw.writeUnabbrev(3, 2, [1, 3, 2]); // v4 = p0 * 0.25
  bw.writeUnabbrev(3, 7, [1, 1, 0]); // v5 = insertelt(..., v4, 0)
  bw.writeUnabbrev(3, 7, [1, 4, 1]); // v6 = insertelt(v5, 0.75, 1)
  bw.writeUnabbrev(3, 10, [1]); // ret v6
  bw.endBlock(3, fnLen);
  bw.endBlock(3, modLen);
  return bw.toBitcodeBytes();
}

// ============================================================================
// 100+ Distinct Real-World MSL Shaders Corpus
// ============================================================================

interface MslConformanceCase {
  readonly name: string;
  readonly msl: string;
  readonly expectedEntryPoints: string[];
  readonly mustContain?: string[];
}

const REAL_WORLD_MSL_SHADERS: MslConformanceCase[] = [
  // --- 1..20: Vertex Shaders (Transforms, Skinning, Particles, Terrain, UI, Waves) ---
  {
    name: '001_fullscreen_triangle_vs',
    msl: `
      struct VSOut { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      vertex VSOut vs_fs_tri(uint vid [[vertex_id]]) {
        VSOut o;
        float2 uv = float2(float((vid << 1u) & 2u), float(vid & 2u));
        o.uv = uv;
        o.pos = float4(uv * 2.0 - float2(1.0), 0.0, 1.0);
        return o;
      }
    `,
    expectedEntryPoints: ['vs_fs_tri'],
    mustContain: ['@vertex', '@builtin(position)', '@location(0) uv'],
  },
  {
    name: '002_mvp_mesh_vs',
    msl: `
      struct VIn { float3 pos [[attribute(0)]]; float3 norm [[attribute(1)]]; float2 uv [[attribute(2)]]; };
      struct VOut { float4 pos [[position]]; float3 worldNorm [[user(worldNorm)]]; float2 uv [[user(uv)]]; };
      struct FrameU { float4x4 mvp; float4x4 model; };
      vertex VOut vs_mesh(VIn in [[stage_in]], constant FrameU& u [[buffer(0)]]) {
        VOut o;
        o.pos = u.mvp * float4(in.pos, 1.0);
        o.worldNorm = normalize((u.model * float4(in.norm, 0.0)).xyz);
        o.uv = in.uv;
        return o;
      }
    `,
    expectedEntryPoints: ['vs_mesh'],
    mustContain: ['@location(0) pos', '@location(1) norm', '@location(2) uv'],
  },
  {
    name: '003_skeletal_4bone_skinning_vs',
    msl: `
      struct SkinIn {
        float3 pos [[attribute(0)]];
        float3 normal [[attribute(1)]];
        uint4 joints [[attribute(2)]];
        float4 weights [[attribute(3)]];
      };
      struct SkinOut { float4 pos [[position]]; float3 normal [[user(normal)]]; };
      struct Camera { float4x4 vp; };
      vertex SkinOut vs_skinned(
        SkinIn in [[stage_in]],
        constant Camera& cam [[buffer(0)]],
        device const float4x4* bones [[buffer(1)]]
      ) {
        float4x4 skin = bones[in.joints.x] * in.weights.x
                      + bones[in.joints.y] * in.weights.y
                      + bones[in.joints.z] * in.weights.z
                      + bones[in.joints.w] * in.weights.w;
        SkinOut o;
        o.pos = cam.vp * (skin * float4(in.pos, 1.0));
        o.normal = normalize((skin * float4(in.normal, 0.0)).xyz);
        return o;
      }
    `,
    expectedEntryPoints: ['vs_skinned'],
    mustContain: ['var<storage, read> bones: array<mat4x4<f32>>;', 'var skin: mat4x4<f32>'],
  },
  {
    name: '004_instanced_sprites_vs',
    msl: `
      struct SpriteInst { float4 rect; float4 color; float rot; };
      struct SpriteOut { float4 pos [[position]]; float4 color [[user(color)]]; float2 uv [[user(uv)]]; };
      vertex SpriteOut vs_sprites(
        uint vid [[vertex_id]],
        uint iid [[instance_id]],
        device const SpriteInst* insts [[buffer(0)]]
      ) {
        SpriteInst s = insts[iid];
        float2 corner = float2(float(vid & 1u), float((vid >> 1u) & 1u));
        float c = cos(s.rot);
        float sn = sin(s.rot);
        float2 centered = (corner - float2(0.5)) * s.rect.zw;
        float2 rotated = float2(centered.x * c - centered.y * sn, centered.x * sn + centered.y * c);
        SpriteOut o;
        o.pos = float4(s.rect.xy + rotated, 0.0, 1.0);
        o.color = s.color;
        o.uv = corner;
        return o;
      }
    `,
    expectedEntryPoints: ['vs_sprites'],
    mustContain: ['@builtin(vertex_index)', '@builtin(instance_index)'],
  },
  {
    name: '005_shadow_depth_pass_vs',
    msl: `
      struct ShadowU { float4x4 lightVP; };
      struct PosIn { float3 pos [[attribute(0)]]; };
      vertex float4 vs_shadow(PosIn in [[stage_in]], constant ShadowU& u [[buffer(0)]]) {
        return u.lightVP * float4(in.pos, 1.0);
      }
    `,
    expectedEntryPoints: ['vs_shadow'],
    mustContain: ['-> @builtin(position) vec4<f32>'],
  },
  {
    name: '006_tangent_space_tbn_vs',
    msl: `
      struct TbnIn {
        float3 pos [[attribute(0)]];
        float3 n [[attribute(1)]];
        float4 t [[attribute(2)]];
        float2 uv [[attribute(3)]];
      };
      struct TbnOut {
        float4 pos [[position]];
        float3 worldN [[user(wn)]];
        float3 worldT [[user(wt)]];
        float3 worldB [[user(wb)]];
        float2 uv [[user(uv)]];
      };
      struct Mats { float4x4 mvp; float4x4 model; };
      vertex TbnOut vs_tbn(TbnIn in [[stage_in]], constant Mats& m [[buffer(0)]]) {
        TbnOut o;
        o.pos = m.mvp * float4(in.pos, 1.0);
        o.worldN = normalize((m.model * float4(in.n, 0.0)).xyz);
        o.worldT = normalize((m.model * float4(in.t.xyz, 0.0)).xyz);
        o.worldB = cross(o.worldN, o.worldT) * in.t.w;
        o.uv = in.uv;
        return o;
      }
    `,
    expectedEntryPoints: ['vs_tbn'],
    mustContain: ['@location(0) worldN', '@location(1) worldT', '@location(2) worldB', '@location(3) uv'],
  },
  {
    name: '007_billboard_particle_vs',
    msl: `
      struct CamU { float4x4 vp; float3 right; float3 up; };
      struct Particle { float3 pos; float size; float4 tint; };
      struct POut { float4 pos [[position]]; float4 tint [[user(tint)]]; float2 uv [[user(uv)]]; };
      vertex POut vs_billboard(uint vid [[vertex_id]], uint iid [[instance_id]], constant CamU& c [[buffer(0)]], device const Particle* ps [[buffer(1)]]) {
        Particle p = ps[iid];
        float2 q = float2(float(vid & 1u) - 0.5, float((vid >> 1u) & 1u) - 0.5);
        float3 world = p.pos + (c.right * q.x + c.up * q.y) * p.size;
        POut o;
        o.pos = c.vp * float4(world, 1.0);
        o.tint = p.tint;
        o.uv = q + float2(0.5);
        return o;
      }
    `,
    expectedEntryPoints: ['vs_billboard'],
  },
  {
    name: '008_gerstner_ocean_wave_vs',
    msl: `
      struct WaveU { float4x4 mvp; float time; float amp; float freq; };
      struct WIn { float3 pos [[attribute(0)]]; };
      struct WOut { float4 pos [[position]]; float height [[user(h)]]; };
      float waveHeight(float2 xz, float t, float freq, float amp) {
        return sin(xz.x * freq + t) * cos(xz.y * freq * 0.7 - t * 1.3) * amp;
      }
      vertex WOut vs_ocean(WIn in [[stage_in]], constant WaveU& u [[buffer(0)]]) {
        float h = waveHeight(in.pos.xz, u.time, u.freq, u.amp);
        float3 displaced = float3(in.pos.x, in.pos.y + h, in.pos.z);
        WOut o;
        o.pos = u.mvp * float4(displaced, 1.0);
        o.height = h;
        return o;
      }
    `,
    expectedEntryPoints: ['vs_ocean'],
    mustContain: ['fn waveHeight('],
  },
  {
    name: '009_skybox_cube_vs',
    msl: `
      struct SkyU { float4x4 projViewNoTrans; };
      struct SkyOut { float4 pos [[position]]; float3 dir [[user(dir)]]; };
      vertex SkyOut vs_skybox(float3 p [[attribute(0)]], constant SkyU& u [[buffer(0)]]) {
        SkyOut o;
        float4 clip = u.projViewNoTrans * float4(p, 1.0);
        o.pos = clip.xyww;
        o.dir = p;
        return o;
      }
    `,
    expectedEntryPoints: ['vs_skybox'],
  },
  {
    name: '010_morph_target_blend_vs',
    msl: `
      struct MorphIn { float3 p0 [[attribute(0)]]; float3 p1 [[attribute(1)]]; float3 p2 [[attribute(2)]]; };
      struct MorphU { float4x4 mvp; float2 weights; };
      vertex float4 vs_morph(MorphIn in [[stage_in]], constant MorphU& u [[buffer(0)]]) {
        float3 p = in.p0 + (in.p1 - in.p0) * u.weights.x + (in.p2 - in.p0) * u.weights.y;
        return u.mvp * float4(p, 1.0);
      }
    `,
    expectedEntryPoints: ['vs_morph'],
  },
  {
    name: '011_ui_rounded_rect_vs',
    msl: `
      struct UIQuad { float4x4 ortho; float4 frame; float radius; };
      struct UIOut { float4 pos [[position]]; float2 local [[user(local)]]; float2 size [[user(size)]]; };
      vertex UIOut vs_ui_rect(uint vid [[vertex_id]], constant UIQuad& q [[buffer(0)]]) {
        float2 c = float2(float(vid & 1u), float((vid >> 1u) & 1u));
        UIOut o;
        o.local = c * q.frame.zw;
        o.size = q.frame.zw;
        o.pos = q.ortho * float4(q.frame.xy + o.local, 0.0, 1.0);
        return o;
      }
    `,
    expectedEntryPoints: ['vs_ui_rect'],
  },
  {
    name: '012_terrain_heightmap_vs',
    msl: `
      struct TerrU { float4x4 mvp; float heightScale; };
      struct TerrOut { float4 pos [[position]]; float2 uv [[user(uv)]]; float elev [[user(elev)]]; };
      vertex TerrOut vs_terrain(
        float2 gridPos [[attribute(0)]],
        constant TerrU& u [[buffer(0)]],
        texture2d<float> hmap [[texture(0)]],
        sampler s [[sampler(0)]]
      ) {
        float h = hmap.sample(s, gridPos, level(0.0)).r * u.heightScale;
        TerrOut o;
        o.pos = u.mvp * float4(gridPos.x, h, gridPos.y, 1.0);
        o.uv = gridPos;
        o.elev = h;
        return o;
      }
    `,
    expectedEntryPoints: ['vs_terrain'],
    mustContain: ['textureSampleLevel(hmap, s, gridPos, 0.0)'],
  },
  {
    name: '013_cloth_sinusoid_vs',
    msl: `
      struct ClothU { float4x4 mvp; float t; };
      vertex float4 vs_cloth(float3 p [[attribute(0)]], float pin [[attribute(1)]], constant ClothU& u [[buffer(0)]]) {
        float sway = sin(u.t * 3.0 + p.x * 2.0) * 0.15 * (1.0 - pin);
        return u.mvp * float4(p + float3(0.0, 0.0, sway), 1.0);
      }
    `,
    expectedEntryPoints: ['vs_cloth'],
  },
  {
    name: '014_wireframe_barycentric_vs',
    msl: `
      struct WireOut { float4 pos [[position]]; float3 bary [[user(bary)]]; };
      vertex WireOut vs_wire(float3 p [[attribute(0)]], uint vid [[vertex_id]]) {
        WireOut o;
        uint m = vid % 3u;
        o.bary = float3(m == 0u ? 1.0 : 0.0, m == 1u ? 1.0 : 0.0, m == 2u ? 1.0 : 0.0);
        o.pos = float4(p, 1.0);
        return o;
      }
    `,
    expectedEntryPoints: ['vs_wire'],
    mustContain: ['select('],
  },
  {
    name: '015_depth_bias_decal_vs',
    msl: `
      struct DecalU { float4x4 mvp; float bias; };
      vertex float4 vs_decal(float3 p [[attribute(0)]], constant DecalU& u [[buffer(0)]]) {
        float4 clip = u.mvp * float4(p, 1.0);
        clip.z -= u.bias * clip.w;
        return clip;
      }
    `,
    expectedEntryPoints: ['vs_decal'],
  },
  {
    name: '016_perspective_grid_vs',
    msl: `
      struct GridOut { float4 pos [[position]]; float3 nearPt [[user(nearPt)]]; float3 farPt [[user(farPt)]]; };
      struct GridU { float4x4 invVP; };
      vertex GridOut vs_grid(uint vid [[vertex_id]], constant GridU& u [[buffer(0)]]) {
        float2 p = float2(float((vid & 1u) * 2u) - 1.0, float(((vid >> 1u) & 1u) * 2u) - 1.0);
        float4 n = u.invVP * float4(p, 0.0, 1.0);
        float4 f = u.invVP * float4(p, 1.0, 1.0);
        GridOut o;
        o.pos = float4(p, 0.0, 1.0);
        o.nearPt = n.xyz / n.w;
        o.farPt = f.xyz / f.w;
        return o;
      }
    `,
    expectedEntryPoints: ['vs_grid'],
  },
  {
    name: '017_point_cloud_splat_vs',
    msl: `
      struct CloudPt { float3 pos; float4 col; };
      struct CloudOut { float4 pos [[position]]; float4 col [[user(col)]]; };
      vertex CloudOut vs_cloud(uint vid [[vertex_id]], device const CloudPt* pts [[buffer(0)]], constant float4x4& mvp [[buffer(1)]]) {
        CloudOut o;
        o.pos = mvp * float4(pts[vid].pos, 1.0);
        o.col = pts[vid].col;
        return o;
      }
    `,
    expectedEntryPoints: ['vs_cloud'],
  },
  {
    name: '018_line_strip_extrude_vs',
    msl: `
      struct LineU { float4x4 vp; float width; };
      vertex float4 vs_line(float3 a [[attribute(0)]], float3 b [[attribute(1)]], float side [[attribute(2)]], constant LineU& u [[buffer(0)]]) {
        float3 dir = normalize(b - a);
        float3 perp = float3(-dir.y, dir.x, 0.0) * (u.width * side);
        return u.vp * float4(a + perp, 1.0);
      }
    `,
    expectedEntryPoints: ['vs_line'],
  },
  {
    name: '019_parallax_cube_vs',
    msl: `
      struct ParOut { float4 pos [[position]]; float3 viewPos [[user(vp)]]; float2 uv [[user(uv)]]; };
      vertex ParOut vs_parallax(float3 p [[attribute(0)]], float2 uv [[attribute(1)]], constant float4x4& mv [[buffer(0)]], constant float4x4& proj [[buffer(1)]]) {
        float4 vp = mv * float4(p, 1.0);
        ParOut o;
        o.viewPos = vp.xyz;
        o.pos = proj * vp;
        o.uv = uv;
        return o;
      }
    `,
    expectedEntryPoints: ['vs_parallax'],
  },
  {
    name: '020_instanced_foliage_wind_vs',
    msl: `
      struct WindU { float4x4 vp; float time; float strength; };
      vertex float4 vs_foliage(float3 p [[attribute(0)]], uint iid [[instance_id]], constant WindU& u [[buffer(0)]]) {
        float phase = float(iid) * 0.73 + u.time * 2.1;
        float bend = sin(phase) * u.strength * max(0.0, p.y);
        return u.vp * float4(p.x + bend, p.y, p.z, 1.0);
      }
    `,
    expectedEntryPoints: ['vs_foliage'],
  },

  // --- 21..45: Fragment PBR, Lighting, Shadows & Materials ---
  {
    name: '021_ggx_pbr_metallic_roughness_fs',
    msl: `
      struct PBRIn { float4 pos [[position]]; float3 worldPos [[user(wp)]]; float3 normal [[user(n)]]; float2 uv [[user(uv)]]; };
      struct PBRU { float3 camPos; float3 lightPos; float3 lightCol; float metallic; float roughness; };
      float3 fresnelSchlick(float cosTheta, float3 F0) {
        return F0 + (float3(1.0) - F0) * pow(saturate(1.0 - cosTheta), 5.0);
      }
      float distributionGGX(float3 N, float3 H, float roughness) {
        float a = roughness * roughness;
        float a2 = a * a;
        float NdotH = max(dot(N, H), 0.0);
        float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
        return a2 / (3.14159265 * denom * denom);
      }
      float geometrySchlickGGX(float NdotV, float roughness) {
        float r = roughness + 1.0;
        float k = (r * r) / 8.0;
        return NdotV / (NdotV * (1.0 - k) + k);
      }
      fragment float4 fs_pbr_ggx(PBRIn in [[stage_in]], constant PBRU& u [[buffer(0)]], texture2d<float> albedoMap [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 albedo = albedoMap.sample(s, in.uv).rgb;
        float3 N = normalize(in.normal);
        float3 V = normalize(u.camPos - in.worldPos);
        float3 L = normalize(u.lightPos - in.worldPos);
        float3 H = normalize(V + L);
        float3 F0 = mix(float3(0.04), albedo, u.metallic);
        float3 F = fresnelSchlick(max(dot(H, V), 0.0), F0);
        float NDF = distributionGGX(N, H, u.roughness);
        float G = geometrySchlickGGX(max(dot(N, V), 0.0), u.roughness) * geometrySchlickGGX(max(dot(N, L), 0.0), u.roughness);
        float NdotL = max(dot(N, L), 0.0);
        float3 spec = (NDF * G * F) / max(4.0 * max(dot(N, V), 0.0) * NdotL, 0.0001);
        float3 kD = (float3(1.0) - F) * (1.0 - u.metallic);
        float3 lo = (kD * albedo / 3.14159265 + spec) * u.lightCol * NdotL;
        return float4(albedo * 0.05 + lo, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_pbr_ggx'],
    mustContain: ['fn fresnelSchlick(', 'fn distributionGGX(', 'fn geometrySchlickGGX(', 'textureSample(albedoMap, s, in.uv)'],
  },
  {
    name: '022_pcf_shadow_map_3x3_fs',
    msl: `
      struct ShadIn { float4 pos [[position]]; float3 shadowCoord [[user(sc)]]; };
      struct ShadU { float2 texelSize; };
      fragment float4 fs_pcf_shadow(ShadIn in [[stage_in]], constant ShadU& u [[buffer(0)]], depth2d<float> shadowMap [[texture(0)]], sampler cmpSamp [[sampler(0)]]) {
        float acc = 0.0;
        for (int y = -1; y <= 1; y++) {
          for (int x = -1; x <= 1; x++) {
            float2 off = float2(float(x), float(y)) * u.texelSize;
            acc += shadowMap.sample_compare(cmpSamp, in.shadowCoord.xy + off, in.shadowCoord.z);
          }
        }
        float lit = acc / 9.0;
        return float4(lit, lit, lit, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_pcf_shadow'],
    mustContain: ['textureSampleCompare(shadowMap, cmpSamp'],
  },
  {
    name: '023_multi_point_light_loop_fs',
    msl: `
      struct PointLight { float3 pos; float radius; float3 color; float intensity; };
      struct LitIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; };
      fragment float4 fs_multi_lights(LitIn in [[stage_in]], device const PointLight* lights [[buffer(0)]], constant uint& count [[buffer(1)]]) {
        float3 N = normalize(in.n);
        float3 sum = float3(0.05);
        for (uint i = 0u; i < count; i++) {
          float3 toL = lights[i].pos - in.wp;
          float d = length(toL);
          float atten = lights[i].intensity / (1.0 + (d * d) / (lights[i].radius * lights[i].radius));
          float ndl = max(dot(N, normalize(toL)), 0.0);
          sum += lights[i].color * (ndl * atten);
        }
        return float4(sum, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_multi_lights'],
  },
  {
    name: '024_ibl_cubemap_reflection_fs',
    msl: `
      struct EnvIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; };
      struct EnvU { float3 eye; float roughness; };
      fragment float4 fs_ibl(EnvIn in [[stage_in]], constant EnvU& u [[buffer(0)]], texturecube<float> envMap [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 V = normalize(u.eye - in.wp);
        float3 R = reflect(-V, normalize(in.n));
        float lod = u.roughness * 6.0;
        return envMap.sample(s, R, level(lod));
      }
    `,
    expectedEntryPoints: ['fs_ibl'],
    mustContain: ['texture_cube<f32>', 'textureSampleLevel(envMap, s, R, lod)'],
  },
  {
    name: '025_alpha_cutout_discard_fs',
    msl: `
      struct CutIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_foliage_cutout(CutIn in [[stage_in]], texture2d<float> leaf [[texture(0)]], sampler s [[sampler(0)]]) {
        float4 c = leaf.sample(s, in.uv);
        if (c.a < 0.35) {
          discard_fragment();
        }
        return c;
      }
    `,
    expectedEntryPoints: ['fs_foliage_cutout'],
    mustContain: ['discard;'],
  },
  {
    name: '026_normal_map_unpack_fs',
    msl: `
      struct NmIn { float4 pos [[position]]; float2 uv [[user(uv)]]; float3 n [[user(n)]]; float3 t [[user(t)]]; float3 b [[user(b)]]; };
      fragment float4 fs_normal_map(NmIn in [[stage_in]], texture2d<float> nmap [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 tn = nmap.sample(s, in.uv).xyz * 2.0 - float3(1.0);
        float3 wn = normalize(in.t * tn.x + in.b * tn.y + in.n * tn.z);
        float ndl = saturate(dot(wn, normalize(float3(0.4, 0.8, 0.5))));
        return float4(float3(ndl), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_normal_map'],
  },
  {
    name: '027_toon_cel_shading_fs',
    msl: `
      struct ToonIn { float4 pos [[position]]; float3 n [[user(n)]]; };
      fragment float4 fs_toon(ToonIn in [[stage_in]]) {
        float ndl = dot(normalize(in.n), normalize(float3(0.5, 0.8, 0.3)));
        float band = 0.2;
        if (ndl > 0.75) {
          band = 1.0;
        } else if (ndl > 0.35) {
          band = 0.65;
        } else if (ndl > 0.05) {
          band = 0.4;
        }
        return float4(float3(0.95, 0.45, 0.3) * band, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_toon'],
    mustContain: ['} else if ('],
  },
  {
    name: '028_clearcoat_car_paint_fs',
    msl: `
      struct CoatIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; };
      struct CoatU { float3 eye; float3 baseCol; float coatStrength; };
      fragment float4 fs_clearcoat(CoatIn in [[stage_in]], constant CoatU& u [[buffer(0)]]) {
        float3 N = normalize(in.n);
        float3 V = normalize(u.eye - in.wp);
        float3 L = normalize(float3(0.4, 0.9, 0.6));
        float3 H = normalize(V + L);
        float baseSpec = pow(saturate(dot(N, H)), 24.0);
        float coatSpec = pow(saturate(dot(N, H)), 192.0) * u.coatStrength;
        float ndl = saturate(dot(N, L));
        return float4(u.baseCol * (0.15 + ndl * 0.85) + float3(baseSpec * 0.3 + coatSpec), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_clearcoat'],
  },
  {
    name: '029_subsurface_scattering_approx_fs',
    msl: `
      struct SssIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; };
      struct SssU { float3 eye; float3 lightDir; float thickness; };
      fragment float4 fs_sss(SssIn in [[stage_in]], constant SssU& u [[buffer(0)]]) {
        float3 N = normalize(in.n);
        float3 V = normalize(u.eye - in.wp);
        float3 L = normalize(u.lightDir);
        float wrap = saturate((dot(N, L) + 0.5) / 1.5);
        float back = pow(saturate(dot(V, -(L + N * 0.4))), 4.0) * u.thickness;
        float3 col = float3(0.95, 0.72, 0.65) * wrap + float3(0.9, 0.25, 0.15) * back;
        return float4(col, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_sss'],
  },
  {
    name: '030_triplanar_mapping_fs',
    msl: `
      struct TriIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; };
      fragment float4 fs_triplanar(TriIn in [[stage_in]], texture2d<float> tex [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 w = abs(normalize(in.n));
        w = w / (w.x + w.y + w.z);
        float4 cx = tex.sample(s, in.wp.yz);
        float4 cy = tex.sample(s, in.wp.xz);
        float4 cz = tex.sample(s, in.wp.xy);
        return cx * w.x + cy * w.y + cz * w.z;
      }
    `,
    expectedEntryPoints: ['fs_triplanar'],
  },
  {
    name: '031_anisotropic_brushed_metal_fs',
    msl: `
      struct AnisoIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; float3 t [[user(t)]]; };
      struct AnisoU { float3 eye; float3 ldir; };
      fragment float4 fs_aniso(AnisoIn in [[stage_in]], constant AnisoU& u [[buffer(0)]]) {
        float3 H = normalize(normalize(u.eye - in.wp) + normalize(u.ldir));
        float th = dot(normalize(in.t), H);
        float sinTH = sqrt(max(0.0, 1.0 - th * th));
        float spec = pow(sinTH, 48.0);
        return float4(float3(0.75, 0.78, 0.82) * (0.2 + spec), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_aniso'],
  },
  {
    name: '032_rim_fresnel_hologram_fs',
    msl: `
      struct HoloIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; };
      struct HoloU { float3 eye; float time; };
      fragment float4 fs_hologram(HoloIn in [[stage_in]], constant HoloU& u [[buffer(0)]]) {
        float3 V = normalize(u.eye - in.wp);
        float rim = pow(1.0 - saturate(dot(normalize(in.n), V)), 3.0);
        float scan = 0.7 + 0.3 * sin(in.wp.y * 40.0 + u.time * 8.0);
        return float4(float3(0.1, 0.85, 1.0) * rim * scan, rim);
      }
    `,
    expectedEntryPoints: ['fs_hologram'],
  },
  {
    name: '033_spotlight_cone_falloff_fs',
    msl: `
      struct SpotU { float3 spotPos; float3 spotDir; float innerCos; float outerCos; };
      struct SpotIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; };
      fragment float4 fs_spot(SpotIn in [[stage_in]], constant SpotU& u [[buffer(0)]]) {
        float3 L = normalize(u.spotPos - in.wp);
        float theta = dot(L, normalize(-u.spotDir));
        float eps = max(u.innerCos - u.outerCos, 0.001);
        float cone = saturate((theta - u.outerCos) / eps);
        float ndl = saturate(dot(normalize(in.n), L));
        return float4(float3(ndl * cone), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_spot'],
  },
  {
    name: '034_parallax_occlusion_loop_fs',
    msl: `
      struct PomIn { float4 pos [[position]]; float2 uv [[user(uv)]]; float3 viewTan [[user(vt)]]; };
      fragment float4 fs_pom(PomIn in [[stage_in]], texture2d<float> hmap [[texture(0)]], texture2d<float> diff [[texture(1)]], sampler s [[sampler(0)]]) {
        const int layers = 8;
        float layerDepth = 1.0 / float(layers);
        float curDepth = 0.0;
        float2 deltaUv = (in.viewTan.xy * 0.05) / float(layers);
        float2 uv = in.uv;
        float sampled = hmap.sample(s, uv).r;
        int iter = 0;
        while (curDepth < sampled && iter < layers) {
          uv -= deltaUv;
          sampled = hmap.sample(s, uv).r;
          curDepth += layerDepth;
          iter++;
        }
        return diff.sample(s, uv);
      }
    `,
    expectedEntryPoints: ['fs_pom'],
    mustContain: ['while ('],
  },
  {
    name: '035_dual_source_subpixel_text_fs',
    msl: `
      struct SubpixelOut { float4 color [[color(0)]]; float4 mask [[color(0), index(1)]]; };
      struct SubIn { float4 pos [[position]]; float2 uv [[user(uv)]]; float4 tint [[user(tint)]]; };
      fragment SubpixelOut fs_subpixel_dual(SubIn in [[stage_in]], texture2d<float> glyph [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 cov = glyph.sample(s, in.uv).rgb;
        SubpixelOut o;
        o.color = float4(in.tint.rgb * cov, in.tint.a);
        o.mask = float4(cov * in.tint.a, in.tint.a);
        return o;
      }
    `,
    expectedEntryPoints: ['fs_subpixel_dual'],
    mustContain: ['@blend_src(1)'],
  },
  {
    name: '036_half_precision_mobile_pbr_fs',
    msl: `
      struct MobileIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment half4 fs_mobile_half(MobileIn in [[stage_in]], texture2d<half> tex [[texture(0)]], sampler s [[sampler(0)]]) {
        half4 c = half4(tex.sample(s, in.uv));
        half lum = dot(c.rgb, half3(0.2126h, 0.7152h, 0.0722h));
        return half4(mix(half3(lum), c.rgb, 1.2h), c.a);
      }
    `,
    expectedEntryPoints: ['fs_mobile_half'],
    mustContain: ['enable f16;'],
  },
  {
    name: '037_ao_roughness_metallic_packed_fs',
    msl: `
      struct ArmIn { float4 pos [[position]]; float2 uv [[user(uv)]]; float3 n [[user(n)]]; };
      fragment float4 fs_arm_packed(ArmIn in [[stage_in]], texture2d<float> baseTex [[texture(0)]], texture2d<float> armTex [[texture(1)]], sampler s [[sampler(0)]]) {
        float3 base = baseTex.sample(s, in.uv).rgb;
        float3 arm = armTex.sample(s, in.uv).rgb;
        float ao = arm.r;
        float rough = arm.g;
        float metal = arm.b;
        float ndl = saturate(dot(normalize(in.n), normalize(float3(0.3, 0.9, 0.4))));
        return float4(base * ao * (0.2 + ndl * (1.0 - metal * 0.5) * (1.0 - rough * 0.2)), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_arm_packed'],
  },
  {
    name: '038_emissive_pulse_fs',
    msl: `
      struct EmIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      struct EmU { float time; float3 emColor; };
      fragment float4 fs_emissive(EmIn in [[stage_in]], constant EmU& u [[buffer(0)]], texture2d<float> emMap [[texture(0)]], sampler s [[sampler(0)]]) {
        float mask = emMap.sample(s, in.uv).r;
        float pulse = 0.5 + 0.5 * sin(u.time * 4.0);
        return float4(u.emColor * mask * (1.0 + pulse * 2.0), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_emissive'],
  },
  {
    name: '039_front_facing_twosided_fs',
    msl: `
      struct TwoIn { float4 pos [[position]]; float3 n [[user(n)]]; };
      fragment float4 fs_twosided(TwoIn in [[stage_in]], bool front [[front_facing]]) {
        float3 n = front ? normalize(in.n) : -normalize(in.n);
        float ndl = saturate(dot(n, normalize(float3(0.0, 1.0, 0.5))));
        return float4(front ? float3(0.2, 0.8, 0.4) * ndl : float3(0.8, 0.2, 0.3) * ndl, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_twosided'],
    mustContain: ['@builtin(front_facing)'],
  },
  {
    name: '040_iridescent_thin_film_fs',
    msl: `
      struct FilmIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; };
      struct FilmU { float3 eye; float filmThickness; };
      float3 spectralColor(float t) {
        return float3(0.5) + float3(0.5) * cos(6.28318 * (float3(t) + float3(0.0, 0.33, 0.67)));
      }
      fragment float4 fs_thin_film(FilmIn in [[stage_in]], constant FilmU& u [[buffer(0)]]) {
        float ndv = saturate(dot(normalize(in.n), normalize(u.eye - in.wp)));
        float3 irid = spectralColor(u.filmThickness * ndv);
        return float4(irid, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_thin_film'],
  },
  {
    name: '041_water_refraction_fresnel_fs',
    msl: `
      struct WatIn { float4 pos [[position]]; float2 uv [[user(uv)]]; float3 wp [[user(wp)]]; float3 n [[user(n)]]; };
      struct WatU { float3 eye; float time; };
      fragment float4 fs_water(WatIn in [[stage_in]], constant WatU& u [[buffer(0)]], texture2d<float> sceneTex [[texture(0)]], sampler s [[sampler(0)]]) {
        float2 ripple = float2(sin(in.uv.y * 20.0 + u.time), cos(in.uv.x * 20.0 - u.time)) * 0.01;
        float3 refr = sceneTex.sample(s, in.uv + ripple).rgb;
        float ndv = saturate(dot(normalize(in.n), normalize(u.eye - in.wp)));
        float fres = pow(1.0 - ndv, 4.0);
        return float4(mix(refr * float3(0.7, 0.9, 1.0), float3(0.85, 0.95, 1.0), fres), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_water'],
  },
  {
    name: '042_distance_fog_exponential_fs',
    msl: `
      struct FogIn { float4 pos [[position]]; float3 wp [[user(wp)]]; float3 col [[user(col)]]; };
      struct FogU { float3 eye; float3 fogCol; float density; };
      fragment float4 fs_exp_fog(FogIn in [[stage_in]], constant FogU& u [[buffer(0)]]) {
        float dist = length(u.eye - in.wp);
        float f = exp(-dist * dist * u.density * u.density);
        return float4(mix(u.fogCol, in.col, saturate(f)), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_exp_fog'],
  },
  {
    name: '043_checkerboard_procedural_fs',
    msl: `
      struct ChkIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_checker(ChkIn in [[stage_in]]) {
        float2 cell = floor(in.uv * 8.0);
        float odd = fmod(cell.x + cell.y, 2.0);
        float3 col = odd > 0.5 ? float3(0.9) : float3(0.15);
        return float4(col, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_checker'],
  },
  {
    name: '044_dissolve_noise_edge_glow_fs',
    msl: `
      struct DisIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      struct DisU { float threshold; float3 edgeCol; };
      fragment float4 fs_dissolve(DisIn in [[stage_in]], constant DisU& u [[buffer(0)]], texture2d<float> noise [[texture(0)]], sampler s [[sampler(0)]]) {
        float n = noise.sample(s, in.uv).r;
        if (n < u.threshold) {
          discard_fragment();
        }
        float edge = 1.0 - smoothstep(u.threshold, u.threshold + 0.06, n);
        return float4(mix(float3(0.3, 0.5, 0.8), u.edgeCol, edge), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_dissolve'],
  },
  {
    name: '045_sky_rayleigh_gradient_fs',
    msl: `
      struct SkyIn { float4 pos [[position]]; float3 dir [[user(dir)]]; };
      struct SkyU { float3 sunDir; };
      fragment float4 fs_sky_grad(SkyIn in [[stage_in]], constant SkyU& u [[buffer(0)]]) {
        float3 d = normalize(in.dir);
        float horizon = pow(1.0 - saturate(d.y), 4.0);
        float3 sky = mix(float3(0.12, 0.36, 0.82), float3(0.76, 0.88, 0.98), horizon);
        float sun = pow(saturate(dot(d, normalize(u.sunDir))), 256.0);
        return float4(sky + float3(1.0, 0.92, 0.78) * sun, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_sky_grad'],
  },

  // --- 46..65: Liquid Glass, SDF Shapes & iOS UI Shaders ---
  {
    name: '046_liquid_glass_sdf_refraction_fs',
    msl: `
      struct GlassU { float2 size; float radius; float blurSigma; float4 tint; float specOpacity; };
      struct GlassIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      float sdRoundedBox(float2 p, float2 b, float r) {
        float2 q = abs(p) - b + float2(r);
        return min(max(q.x, q.y), 0.0) + length(max(q, float2(0.0))) - r;
      }
      fragment float4 fs_liquid_glass(GlassIn in [[stage_in]], constant GlassU& u [[buffer(0)]], texture2d<float> bg [[texture(0)]], sampler s [[sampler(0)]]) {
        float2 p = (in.uv - float2(0.5)) * u.size;
        float d = sdRoundedBox(p, u.size * 0.5, u.radius);
        float mask = saturate(0.5 - d);
        if (mask <= 0.001) {
          discard_fragment();
        }
        float2 grad = normalize(p + float2(0.0001));
        float edge = smoothstep(-14.0, 0.0, d);
        float2 refractUv = in.uv - grad * (edge * 0.012);
        float4 refracted = bg.sample(s, refractUv);
        float rim = pow(edge, 2.0) * u.specOpacity;
        float3 col = mix(refracted.rgb, u.tint.rgb, u.tint.a) + float3(rim);
        return float4(col, mask);
      }
    `,
    expectedEntryPoints: ['fs_liquid_glass'],
    mustContain: ['fn sdRoundedBox('],
  },
  {
    name: '047_liquid_glass_kawase_downsample_fs',
    msl: `
      struct KawaseU { float2 halfPixel; float offset; };
      struct KIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_kawase_down(KIn in [[stage_in]], constant KawaseU& u [[buffer(0)]], texture2d<float> src [[texture(0)]], sampler s [[sampler(0)]]) {
        float4 sum = src.sample(s, in.uv) * 4.0;
        sum += src.sample(s, in.uv - u.halfPixel * u.offset);
        sum += src.sample(s, in.uv + u.halfPixel * u.offset);
        sum += src.sample(s, in.uv + float2(u.halfPixel.x, -u.halfPixel.y) * u.offset);
        sum += src.sample(s, in.uv - float2(u.halfPixel.x, -u.halfPixel.y) * u.offset);
        return sum / 8.0;
      }
    `,
    expectedEntryPoints: ['fs_kawase_down'],
  },
  {
    name: '048_liquid_glass_kawase_upsample_fs',
    msl: `
      struct KawaseUpU { float2 halfPixel; float offset; };
      struct KUpIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_kawase_up(KUpIn in [[stage_in]], constant KawaseUpU& u [[buffer(0)]], texture2d<float> src [[texture(0)]], sampler s [[sampler(0)]]) {
        float2 o = u.halfPixel * u.offset;
        float4 sum = src.sample(s, in.uv + float2(-o.x * 2.0, 0.0));
        sum += src.sample(s, in.uv + float2(-o.x, o.y)) * 2.0;
        sum += src.sample(s, in.uv + float2(0.0, o.y * 2.0));
        sum += src.sample(s, in.uv + float2(o.x, o.y)) * 2.0;
        sum += src.sample(s, in.uv + float2(o.x * 2.0, 0.0));
        sum += src.sample(s, in.uv + float2(o.x, -o.y)) * 2.0;
        sum += src.sample(s, in.uv + float2(0.0, -o.y * 2.0));
        sum += src.sample(s, in.uv + float2(-o.x, -o.y)) * 2.0;
        return sum / 12.0;
      }
    `,
    expectedEntryPoints: ['fs_kawase_up'],
  },
  {
    name: '049_squircle_continuous_corner_sdf_fs',
    msl: `
      struct SqU { float2 halfSize; float4 color; float exponent; };
      struct SqIn { float4 pos [[position]]; float2 local [[user(local)]]; };
      fragment float4 fs_squircle(SqIn in [[stage_in]], constant SqU& u [[buffer(0)]]) {
        float2 p = abs(in.local) / u.halfSize;
        float d = pow(pow(p.x, u.exponent) + pow(p.y, u.exponent), 1.0 / u.exponent) - 1.0;
        float aa = saturate(0.5 - d * min(u.halfSize.x, u.halfSize.y));
        return float4(u.color.rgb, u.color.a * aa);
      }
    `,
    expectedEntryPoints: ['fs_squircle'],
  },
  {
    name: '050_ios_soft_drop_shadow_sdf_fs',
    msl: `
      struct ShU { float2 halfSize; float radius; float blur; float4 shadowCol; };
      struct ShIn { float4 pos [[position]]; float2 local [[user(local)]]; };
      fragment float4 fs_soft_shadow(ShIn in [[stage_in]], constant ShU& u [[buffer(0)]]) {
        float2 q = abs(in.local) - (u.halfSize - float2(u.radius));
        float d = length(max(q, float2(0.0))) + min(max(q.x, q.y), 0.0) - u.radius;
        float a = 1.0 - smoothstep(-u.blur, u.blur, d);
        return float4(u.shadowCol.rgb, u.shadowCol.a * a);
      }
    `,
    expectedEntryPoints: ['fs_soft_shadow'],
  },
  {
    name: '051_progress_ring_arc_sdf_fs',
    msl: `
      struct RingU { float progress; float innerR; float outerR; float4 fillCol; float4 trackCol; };
      struct RingIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_progress_ring(RingIn in [[stage_in]], constant RingU& u [[buffer(0)]]) {
        float2 p = in.uv * 2.0 - float2(1.0);
        float r = length(p);
        float ringMask = smoothstep(u.innerR, u.innerR + 0.02, r) * (1.0 - smoothstep(u.outerR - 0.02, u.outerR, r));
        float ang = (atan2(p.y, p.x) + 3.14159265) / 6.2831853;
        float4 col = ang <= u.progress ? u.fillCol : u.trackCol;
        return float4(col.rgb, col.a * ringMask);
      }
    `,
    expectedEntryPoints: ['fs_progress_ring'],
  },
  {
    name: '052_radial_gradient_multi_stop_fs',
    msl: `
      struct RadU { float2 center; float radius; float4 c0; float4 c1; float4 c2; };
      struct RadIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_radial_grad(RadIn in [[stage_in]], constant RadU& u [[buffer(0)]]) {
        float t = saturate(distance(in.uv, u.center) / max(u.radius, 0.001));
        if (t < 0.5) {
          return mix(u.c0, u.c1, t * 2.0);
        }
        return mix(u.c1, u.c2, (t - 0.5) * 2.0);
      }
    `,
    expectedEntryPoints: ['fs_radial_grad'],
  },
  {
    name: '053_conic_angular_gradient_fs',
    msl: `
      struct ConicU { float4 c0; float4 c1; float startAngle; };
      struct ConicIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_conic(ConicIn in [[stage_in]], constant ConicU& u [[buffer(0)]]) {
        float2 d = in.uv - float2(0.5);
        float a = atan2(d.y, d.x) - u.startAngle;
        float t = fract(a / 6.2831853);
        return mix(u.c0, u.c1, t);
      }
    `,
    expectedEntryPoints: ['fs_conic'],
  },
  {
    name: '054_msdf_glyph_text_fs',
    msl: `
      struct MsdfIn { float4 pos [[position]]; float2 uv [[user(uv)]]; float4 color [[user(col)]]; };
      float median3(float r, float g, float b) {
        return max(min(r, g), min(max(r, g), b));
      }
      fragment float4 fs_msdf_text(MsdfIn in [[stage_in]], texture2d<float> atlas [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 msdf = atlas.sample(s, in.uv).rgb;
        float sd = median3(msdf.r, msdf.g, msdf.b) - 0.5;
        float w = max(fwidth(sd), 0.001);
        float opacity = saturate(sd / w + 0.5);
        return float4(in.color.rgb, in.color.a * opacity);
      }
    `,
    expectedEntryPoints: ['fs_msdf_text'],
    mustContain: ['fn median3('],
  },
  {
    name: '055_liquid_glass_chromatic_dispersion_fs',
    msl: `
      struct DispU { float2 dir; float strength; };
      struct DispIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_glass_disp(DispIn in [[stage_in]], constant DispU& u [[buffer(0)]], texture2d<float> bg [[texture(0)]], sampler s [[sampler(0)]]) {
        float2 shift = u.dir * u.strength;
        float r = bg.sample(s, in.uv + shift).r;
        float g = bg.sample(s, in.uv).g;
        float b = bg.sample(s, in.uv - shift).b;
        return float4(r, g, b, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_glass_disp'],
  },
  {
    name: '056_capsule_border_stroke_sdf_fs',
    msl: `
      struct CapU { float2 halfSize; float borderW; float4 fillCol; float4 strokeCol; };
      struct CapIn { float4 pos [[position]]; float2 local [[user(local)]]; };
      fragment float4 fs_capsule_border(CapIn in [[stage_in]], constant CapU& u [[buffer(0)]]) {
        float r = min(u.halfSize.x, u.halfSize.y);
        float2 q = abs(in.local) - (u.halfSize - float2(r));
        float d = length(max(q, float2(0.0))) + min(max(q.x, q.y), 0.0) - r;
        float outer = saturate(0.5 - d);
        float inner = saturate(0.5 - (d + u.borderW));
        float4 col = mix(u.strokeCol, u.fillCol, inner);
        return float4(col.rgb, col.a * outer);
      }
    `,
    expectedEntryPoints: ['fs_capsule_border'],
  },
  {
    name: '057_frosted_acrylic_noise_fs',
    msl: `
      struct AcrIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      float hash21(float2 p) {
        return fract(sin(dot(p, float2(127.1, 311.7))) * 43758.5453);
      }
      fragment float4 fs_acrylic(AcrIn in [[stage_in]], texture2d<float> blurTex [[texture(0)]], sampler s [[sampler(0)]]) {
        float4 base = blurTex.sample(s, in.uv);
        float grain = (hash21(in.pos.xy) - 0.5) * 0.04;
        return float4(saturate(base.rgb + float3(grain)), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_acrylic'],
  },
  {
    name: '058_constexpr_inline_sampler_fs',
    msl: `
      struct InlIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_inline_sampler(InlIn in [[stage_in]], texture2d<float> tex [[texture(0)]]) {
        constexpr sampler linearSamp(mag_filter::linear, min_filter::linear);
        return tex.sample(linearSamp, in.uv);
      }
    `,
    expectedEntryPoints: ['fs_inline_sampler'],
    mustContain: ['var linearSamp: sampler;', 'textureSample(tex, linearSamp, in.uv)'],
  },
  {
    name: '059_shimmer_skeleton_loader_fs',
    msl: `
      struct ShimU { float time; float4 baseCol; float4 hiCol; };
      struct ShimIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_shimmer(ShimIn in [[stage_in]], constant ShimU& u [[buffer(0)]]) {
        float band = fract(in.uv.x * 0.8 + in.uv.y * 0.2 - u.time * 0.9);
        float glow = smoothstep(0.35, 0.5, band) * (1.0 - smoothstep(0.5, 0.65, band));
        return mix(u.baseCol, u.hiCol, glow);
      }
    `,
    expectedEntryPoints: ['fs_shimmer'],
  },
  {
    name: '060_mesh_gradient_4corner_fs',
    msl: `
      struct MeshGradU { float4 tl; float4 tr; float4 bl; float4 br; };
      struct MGIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_mesh_grad(MGIn in [[stage_in]], constant MeshGradU& u [[buffer(0)]]) {
        float4 top = mix(u.tl, u.tr, smoothstep(0.0, 1.0, in.uv.x));
        float4 bot = mix(u.bl, u.br, smoothstep(0.0, 1.0, in.uv.x));
        return mix(top, bot, smoothstep(0.0, 1.0, in.uv.y));
      }
    `,
    expectedEntryPoints: ['fs_mesh_grad'],
  },
  {
    name: '061_ios_toggle_knob_sdf_fs',
    msl: `
      struct KnobU { float thumbX; float radius; float4 onCol; float4 offCol; };
      struct KnobIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_toggle_knob(KnobIn in [[stage_in]], constant KnobU& u [[buffer(0)]]) {
        float d = distance(in.uv, float2(u.thumbX, 0.5)) - u.radius;
        float knob = saturate(0.5 - d * 60.0);
        float4 bg = mix(u.offCol, u.onCol, saturate(u.thumbX));
        return mix(bg, float4(1.0), knob);
      }
    `,
    expectedEntryPoints: ['fs_toggle_knob'],
  },
  {
    name: '062_sfsymbol_hierarchical_tint_fs',
    msl: `
      struct SymU { float4 primary; float4 secondary; };
      struct SymIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_sfsymbol(SymIn in [[stage_in]], constant SymU& u [[buffer(0)]], texture2d<float> maskTex [[texture(0)]], sampler s [[sampler(0)]]) {
        float2 m = maskTex.sample(s, in.uv).rg;
        return u.primary * m.r + u.secondary * m.g;
      }
    `,
    expectedEntryPoints: ['fs_sfsymbol'],
  },
  {
    name: '063_star_polygon_sdf_fs',
    msl: `
      struct StarIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_star(StarIn in [[stage_in]]) {
        float2 p = in.uv * 2.0 - float2(1.0);
        float r = length(p);
        float a = atan2(p.y, p.x);
        float edge = 0.5 + 0.25 * cos(a * 5.0);
        float mask = 1.0 - smoothstep(edge - 0.02, edge + 0.02, r);
        return float4(1.0, 0.82, 0.15, mask);
      }
    `,
    expectedEntryPoints: ['fs_star'],
  },
  {
    name: '064_inner_shadow_inset_fs',
    msl: `
      struct InsU { float2 halfSize; float radius; float spread; };
      struct InsIn { float4 pos [[position]]; float2 local [[user(local)]]; };
      fragment float4 fs_inner_shadow(InsIn in [[stage_in]], constant InsU& u [[buffer(0)]]) {
        float2 q = abs(in.local) - (u.halfSize - float2(u.radius));
        float d = length(max(q, float2(0.0))) + min(max(q.x, q.y), 0.0) - u.radius;
        float shade = smoothstep(-u.spread, 0.0, d);
        return float4(0.0, 0.0, 0.0, shade * 0.35);
      }
    `,
    expectedEntryPoints: ['fs_inner_shadow'],
  },
  {
    name: '065_audio_waveform_bars_fs',
    msl: `
      struct WaveBarIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_waveform(WaveBarIn in [[stage_in]], device const float* amps [[buffer(0)]]) {
        int bar = int(clamp(floor(in.uv.x * 32.0), 0.0, 31.0));
        float h = amps[bar];
        float dy = abs(in.uv.y - 0.5) * 2.0;
        float inside = dy < h ? 1.0 : 0.0;
        return float4(0.2, 0.75, 1.0, inside);
      }
    `,
    expectedEntryPoints: ['fs_waveform'],
  },

  // --- 66..85: Post-Processing & Image Filters ---
  {
    name: '066_gaussian_blur_9tap_fs',
    msl: `
      struct BlurU { float2 dir; };
      struct BlurIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_gauss9(BlurIn in [[stage_in]], constant BlurU& u [[buffer(0)]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float weights[5] = { 0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216 };
        float4 acc = img.sample(s, in.uv) * weights[0];
        for (int i = 1; i < 5; i++) {
          float2 off = u.dir * float(i);
          acc += img.sample(s, in.uv + off) * weights[i];
          acc += img.sample(s, in.uv - off) * weights[i];
        }
        return acc;
      }
    `,
    expectedEntryPoints: ['fs_gauss9'],
    mustContain: ['array<f32, 5>(0.227027'],
  },
  {
    name: '067_aces_filmic_tonemap_fs',
    msl: `
      struct ToneIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      struct ToneU { float exposure; };
      float3 acesFilm(float3 x) {
        const float a = 2.51;
        const float b = 0.03;
        const float c = 2.43;
        const float d = 0.59;
        const float e = 0.14;
        return saturate((x * (a * x + float3(b))) / (x * (c * x + float3(d)) + float3(e)));
      }
      fragment float4 fs_aces(ToneIn in [[stage_in]], constant ToneU& u [[buffer(0)]], texture2d<float> hdr [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 col = hdr.sample(s, in.uv).rgb * u.exposure;
        float3 mapped = pow(acesFilm(col), float3(1.0 / 2.2));
        return float4(mapped, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_aces'],
    mustContain: ['fn acesFilm(', 'let a: f32 = 2.51;'],
  },
  {
    name: '068_sobel_edge_detection_fs',
    msl: `
      struct SobelU { float2 texel; };
      struct SobelIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      float luma(float3 c) { return dot(c, float3(0.299, 0.587, 0.114)); }
      fragment float4 fs_sobel(SobelIn in [[stage_in]], constant SobelU& u [[buffer(0)]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float tl = luma(img.sample(s, in.uv + float2(-u.texel.x, -u.texel.y)).rgb);
        float tr = luma(img.sample(s, in.uv + float2(u.texel.x, -u.texel.y)).rgb);
        float bl = luma(img.sample(s, in.uv + float2(-u.texel.x, u.texel.y)).rgb);
        float br = luma(img.sample(s, in.uv + float2(u.texel.x, u.texel.y)).rgb);
        float l = luma(img.sample(s, in.uv + float2(-u.texel.x, 0.0)).rgb);
        float r = luma(img.sample(s, in.uv + float2(u.texel.x, 0.0)).rgb);
        float t = luma(img.sample(s, in.uv + float2(0.0, -u.texel.y)).rgb);
        float b = luma(img.sample(s, in.uv + float2(0.0, u.texel.y)).rgb);
        float gx = -tl - 2.0 * l - bl + tr + 2.0 * r + br;
        float gy = -tl - 2.0 * t - tr + bl + 2.0 * b + br;
        float edge = saturate(sqrt(gx * gx + gy * gy));
        return float4(float3(edge), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_sobel'],
  },
  {
    name: '069_bloom_bright_threshold_fs',
    msl: `
      struct BloomU { float threshold; float knee; };
      struct BIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_bloom_extract(BIn in [[stage_in]], constant BloomU& u [[buffer(0)]], texture2d<float> hdr [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 c = hdr.sample(s, in.uv).rgb;
        float br = max(c.r, max(c.g, c.b));
        float soft = clamp(br - u.threshold + u.knee, 0.0, 2.0 * u.knee);
        soft = (soft * soft) / max(4.0 * u.knee, 0.0001);
        float contrib = max(soft, br - u.threshold) / max(br, 0.0001);
        return float4(c * max(contrib, 0.0), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_bloom_extract'],
  },
  {
    name: '070_vignette_post_fs',
    msl: `
      struct VigU { float strength; float softness; };
      struct VigIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_vignette(VigIn in [[stage_in]], constant VigU& u [[buffer(0)]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float4 c = img.sample(s, in.uv);
        float d = distance(in.uv, float2(0.5));
        float vig = smoothstep(0.8, 0.8 - u.softness, d);
        return float4(c.rgb * mix(1.0, vig, u.strength), c.a);
      }
    `,
    expectedEntryPoints: ['fs_vignette'],
  },
  {
    name: '071_3d_color_lut_grading_fs',
    msl: `
      struct LutIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_lut3d(LutIn in [[stage_in]], texture2d<float> img [[texture(0)]], texture3d<float> lut [[texture(1)]], sampler s [[sampler(0)]]) {
        float3 c = saturate(img.sample(s, in.uv).rgb);
        float3 graded = lut.sample(s, c).rgb;
        return float4(graded, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_lut3d'],
    mustContain: ['texture_3d<f32>'],
  },
  {
    name: '072_fxaa_luma_blend_fs',
    msl: `
      struct FxaaU { float2 rcpFrame; };
      struct FxaaIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_fxaa(FxaaIn in [[stage_in]], constant FxaaU& u [[buffer(0)]], texture2d<float> tex [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 rgbM = tex.sample(s, in.uv).rgb;
        float3 rgbN = tex.sample(s, in.uv + float2(0.0, -u.rcpFrame.y)).rgb;
        float3 rgbS = tex.sample(s, in.uv + float2(0.0, u.rcpFrame.y)).rgb;
        float3 rgbW = tex.sample(s, in.uv + float2(-u.rcpFrame.x, 0.0)).rgb;
        float3 rgbE = tex.sample(s, in.uv + float2(u.rcpFrame.x, 0.0)).rgb;
        float3 avg = (rgbN + rgbS + rgbW + rgbE) * 0.25;
        float diff = length(rgbM - avg);
        return float4(diff > 0.12 ? mix(rgbM, avg, 0.5) : rgbM, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_fxaa'],
  },
  {
    name: '073_sharpen_unsharp_mask_fs',
    msl: `
      struct SharpU { float2 texel; float amount; };
      struct ShpIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_sharpen(ShpIn in [[stage_in]], constant SharpU& u [[buffer(0)]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float4 c = img.sample(s, in.uv);
        float4 blur = (img.sample(s, in.uv + float2(u.texel.x, 0.0)) + img.sample(s, in.uv - float2(u.texel.x, 0.0)) + img.sample(s, in.uv + float2(0.0, u.texel.y)) + img.sample(s, in.uv - float2(0.0, u.texel.y))) * 0.25;
        return float4(saturate(c.rgb + (c.rgb - blur.rgb) * u.amount), c.a);
      }
    `,
    expectedEntryPoints: ['fs_sharpen'],
  },
  {
    name: '074_color_matrix_saturation_fs',
    msl: `
      struct SatU { float sat; float contrast; };
      struct SatIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_color_adjust(SatIn in [[stage_in]], constant SatU& u [[buffer(0)]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float4 c = img.sample(s, in.uv);
        float l = dot(c.rgb, float3(0.2126, 0.7152, 0.0722));
        float3 srgb = mix(float3(l), c.rgb, u.sat);
        srgb = (srgb - float3(0.5)) * u.contrast + float3(0.5);
        return float4(saturate(srgb), c.a);
      }
    `,
    expectedEntryPoints: ['fs_color_adjust'],
  },
  {
    name: '075_radial_motion_blur_fs',
    msl: `
      struct RadBlurU { float2 center; float strength; };
      struct RBIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_radial_blur(RBIn in [[stage_in]], constant RadBlurU& u [[buffer(0)]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float2 dir = (u.center - in.uv) * u.strength;
        float4 sum = float4(0.0);
        for (int i = 0; i < 6; i++) {
          sum += img.sample(s, in.uv + dir * (float(i) / 6.0));
        }
        return sum / 6.0;
      }
    `,
    expectedEntryPoints: ['fs_radial_blur'],
  },
  {
    name: '076_barrel_lens_distortion_fs',
    msl: `
      struct LensU { float k1; float k2; };
      struct LIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_barrel(LIn in [[stage_in]], constant LensU& u [[buffer(0)]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float2 p = in.uv * 2.0 - float2(1.0);
        float r2 = dot(p, p);
        float2 d = p * (1.0 + u.k1 * r2 + u.k2 * r2 * r2);
        return img.sample(s, d * 0.5 + float2(0.5));
      }
    `,
    expectedEntryPoints: ['fs_barrel'],
  },
  {
    name: '077_ssao_kernel_loop_fs',
    msl: `
      struct SsaoU { float radius; float bias; };
      struct SsaoIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_ssao(SsaoIn in [[stage_in]], constant SsaoU& u [[buffer(0)]], texture2d<float> depthTex [[texture(0)]], sampler s [[sampler(0)]]) {
        float centerD = depthTex.sample(s, in.uv).r;
        float occ = 0.0;
        for (int i = 0; i < 8; i++) {
          float ang = float(i) * 0.785398;
          float2 off = float2(cos(ang), sin(ang)) * u.radius;
          float sampleD = depthTex.sample(s, in.uv + off).r;
          if (sampleD + u.bias < centerD) {
            occ += 1.0;
          }
        }
        float ao = 1.0 - occ / 8.0;
        return float4(ao, ao, ao, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_ssao'],
  },
  {
    name: '078_dof_bokeh_disc_fs',
    msl: `
      struct DofU { float focusDepth; float aperture; float2 texel; };
      struct DofIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_dof(DofIn in [[stage_in]], constant DofU& u [[buffer(0)]], texture2d<float> colorTex [[texture(0)]], texture2d<float> depthTex [[texture(1)]], sampler s [[sampler(0)]]) {
        float d = depthTex.sample(s, in.uv).r;
        float coc = clamp(abs(d - u.focusDepth) * u.aperture, 0.0, 6.0);
        float4 acc = colorTex.sample(s, in.uv);
        for (int i = 0; i < 6; i++) {
          float a = float(i) * 1.047197;
          acc += colorTex.sample(s, in.uv + float2(cos(a), sin(a)) * u.texel * coc);
        }
        return acc / 7.0;
      }
    `,
    expectedEntryPoints: ['fs_dof'],
  },
  {
    name: '079_crt_scanline_phosphor_fs',
    msl: `
      struct CrtU { float2 res; float curvature; };
      struct CrtIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_crt(CrtIn in [[stage_in]], constant CrtU& u [[buffer(0)]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float4 c = img.sample(s, in.uv);
        float scan = 0.85 + 0.15 * sin(in.uv.y * u.res.y * 3.14159);
        return float4(c.rgb * scan, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_crt'],
  },
  {
    name: '080_sepia_vintage_film_fs',
    msl: `
      struct SepIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_sepia(SepIn in [[stage_in]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 c = img.sample(s, in.uv).rgb;
        float r = dot(c, float3(0.393, 0.769, 0.189));
        float g = dot(c, float3(0.349, 0.686, 0.168));
        float b = dot(c, float3(0.272, 0.534, 0.131));
        return float4(saturate(float3(r, g, b)), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_sepia'],
  },
  {
    name: '081_reinhard_hdr_tonemap_fs',
    msl: `
      struct ReinIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_reinhard(ReinIn in [[stage_in]], texture2d<float> hdr [[texture(0)]], sampler s [[sampler(0)]]) {
        float3 c = hdr.sample(s, in.uv).rgb;
        return float4(c / (c + float3(1.0)), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_reinhard'],
  },
  {
    name: '082_pixelate_mosaic_fs',
    msl: `
      struct PixU { float blockSize; float2 res; };
      struct PixIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_mosaic(PixIn in [[stage_in]], constant PixU& u [[buffer(0)]], texture2d<float> img [[texture(0)]], sampler s [[sampler(0)]]) {
        float2 grid = u.res / max(u.blockSize, 1.0);
        float2 q = floor(in.uv * grid) / grid;
        return img.sample(s, q);
      }
    `,
    expectedEntryPoints: ['fs_mosaic'],
  },
  {
    name: '083_screen_space_reflections_march_fs',
    msl: `
      struct SsrIn { float4 pos [[position]]; float2 uv [[user(uv)]]; float3 dir [[user(dir)]]; };
      fragment float4 fs_ssr(SsrIn in [[stage_in]], texture2d<float> colTex [[texture(0)]], texture2d<float> depTex [[texture(1)]], sampler s [[sampler(0)]]) {
        float2 curUv = in.uv;
        float4 hit = float4(0.0);
        for (int step = 0; step < 12; step++) {
          curUv += in.dir.xy * 0.015;
          float d = depTex.sample(s, curUv).r;
          if (d < 0.5) {
            hit = colTex.sample(s, curUv);
            break;
          }
        }
        return hit;
      }
    `,
    expectedEntryPoints: ['fs_ssr'],
    mustContain: ['break;'],
  },
  {
    name: '084_switch_blend_modes_fs',
    msl: `
      struct BlendU { int mode; };
      struct BlIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_blend_modes(BlIn in [[stage_in]], constant BlendU& u [[buffer(0)]], texture2d<float> a [[texture(0)]], texture2d<float> b [[texture(1)]], sampler s [[sampler(0)]]) {
        float4 ca = a.sample(s, in.uv);
        float4 cb = b.sample(s, in.uv);
        float3 res = ca.rgb;
        switch (u.mode) {
          case 0:
            res = ca.rgb * cb.rgb;
            break;
          case 1:
            res = float3(1.0) - (float3(1.0) - ca.rgb) * (float3(1.0) - cb.rgb);
            break;
          default:
            res = mix(ca.rgb, cb.rgb, cb.a);
            break;
        }
        return float4(res, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_blend_modes'],
    mustContain: ['switch (u.mode)'],
  },
  {
    name: '085_ycbcr_video_nv12_to_rgb_fs',
    msl: `
      struct VidIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_nv12(VidIn in [[stage_in]], texture2d<float> yTex [[texture(0)]], texture2d<float> cbcrTex [[texture(1)]], sampler s [[sampler(0)]]) {
        float y = yTex.sample(s, in.uv).r;
        float2 cbcr = cbcrTex.sample(s, in.uv).rg - float2(0.5);
        float r = y + 1.402 * cbcr.y;
        float g = y - 0.344136 * cbcr.x - 0.714136 * cbcr.y;
        float b = y + 1.772 * cbcr.x;
        return float4(saturate(float3(r, g, b)), 1.0);
      }
    `,
    expectedEntryPoints: ['fs_nv12'],
  },

  // --- 86..105: Compute Shaders (Reductions, Atomics, Textures, Physics, Matrix, Sorting) ---
  {
    name: '086_compute_parallel_sum_reduction',
    msl: `
      [[threads_per_threadgroup(256, 1, 1)]]
      kernel void cs_parallel_reduce(
        device const float* input [[buffer(0)]],
        device float* partialSums [[buffer(1)]],
        uint3 gid [[thread_position_in_grid]],
        uint3 tid [[thread_position_in_threadgroup]],
        uint3 wgid [[threadgroup_position_in_grid]]
      ) {
        threadgroup float shared[256];
        shared[tid.x] = input[gid.x];
        threadgroup_barrier(mem_flags::mem_threadgroup);
        for (uint stride = 128u; stride > 0u; stride = stride >> 1u) {
          if (tid.x < stride) {
            shared[tid.x] += shared[tid.x + stride];
          }
          threadgroup_barrier(mem_flags::mem_threadgroup);
        }
        if (tid.x == 0u) {
          partialSums[wgid.x] = shared[0];
        }
      }
    `,
    expectedEntryPoints: ['cs_parallel_reduce'],
    mustContain: ['@compute @workgroup_size(256, 1, 1)', 'var<workgroup> shared: array<f32, 256>;', 'workgroupBarrier();'],
  },
  {
    name: '087_compute_atomic_histogram',
    msl: `
      [[threads_per_threadgroup(16, 16, 1)]]
      kernel void cs_histogram(
        texture2d<float, access::read> img [[texture(0)]],
        device atomic_uint* bins [[buffer(0)]],
        uint2 gid [[thread_position_in_grid]]
      ) {
        float4 c = img.read(gid);
        float luma = dot(c.rgb, float3(0.2126, 0.7152, 0.0722));
        uint bin = uint(clamp(luma * 255.0, 0.0, 255.0));
        atomic_fetch_add_explicit(&bins[bin], 1u, memory_order_relaxed);
      }
    `,
    expectedEntryPoints: ['cs_histogram'],
    mustContain: ['@compute @workgroup_size(16, 16, 1)', 'textureLoad(img, gid, 0)', 'atomicAdd(&bins[bin], 1u)'],
  },
  {
    name: '088_compute_2d_box_blur_storage_tex',
    msl: `
      [[threads_per_threadgroup(8, 8, 1)]]
      kernel void cs_box_blur(
        texture2d<float, access::read> src [[texture(0)]],
        texture2d<float, access::write> dst [[texture(1)]],
        uint2 gid [[thread_position_in_grid]]
      ) {
        float4 sum = float4(0.0);
        for (int dy = -1; dy <= 1; dy++) {
          for (int dx = -1; dx <= 1; dx++) {
            uint2 coord = uint2(int2(gid) + int2(dx, dy));
            sum += src.read(coord);
          }
        }
        dst.write(sum / 9.0, gid);
      }
    `,
    expectedEntryPoints: ['cs_box_blur'],
    mustContain: ['texture_storage_2d<rgba8unorm, write>', 'textureStore(dst, gid, sum / 9.0)'],
  },
  {
    name: '089_compute_particle_verlet_sim',
    msl: `
      struct SimParticle { float3 pos; float mass; float3 vel; float life; };
      struct SimU { float dt; float3 gravity; uint count; };
      kernel void cs_particles(device SimParticle* p [[buffer(0)]], constant SimU& u [[buffer(1)]], uint gid [[thread_position_in_grid]]) {
        if (gid >= u.count) {
          return;
        }
        p[gid].vel += u.gravity * u.dt;
        p[gid].pos += p[gid].vel * u.dt;
        p[gid].life -= u.dt;
      }
    `,
    expectedEntryPoints: ['cs_particles'],
  },
  {
    name: '090_compute_matrix_batch_mul',
    msl: `
      kernel void cs_mat4_mul(
        device const float4x4* a [[buffer(0)]],
        device const float4x4* b [[buffer(1)]],
        device float4x4* out [[buffer(2)]],
        uint gid [[thread_position_in_grid]]
      ) {
        out[gid] = a[gid] * b[gid];
      }
    `,
    expectedEntryPoints: ['cs_mat4_mul'],
  },
  {
    name: '091_compute_frustum_cull_atomic_indirect',
    msl: `
      struct Sphere { float4 xyzr; };
      struct Frustum { float4 planes[6]; uint count; };
      kernel void cs_cull(
        device const Sphere* spheres [[buffer(0)]],
        constant Frustum& f [[buffer(1)]],
        device uint* visibleIds [[buffer(2)]],
        device atomic_uint* visibleCount [[buffer(3)]],
        uint gid [[thread_position_in_grid]]
      ) {
        if (gid >= f.count) {
          return;
        }
        Sphere s = spheres[gid];
        bool vis = true;
        for (int i = 0; i < 6; i++) {
          float dist = dot(f.planes[i].xyz, s.xyzr.xyz) + f.planes[i].w;
          if (dist < -s.xyzr.w) {
            vis = false;
            break;
          }
        }
        if (vis) {
          uint slot = atomic_fetch_add_explicit(visibleCount, 1u, memory_order_relaxed);
          visibleIds[slot] = gid;
        }
      }
    `,
    expectedEntryPoints: ['cs_cull'],
    mustContain: ['atomicAdd(&visibleCount, 1u)'],
  },
  {
    name: '092_compute_mipmap_2x2_downsample',
    msl: `
      [[threads_per_threadgroup(8, 8, 1)]]
      kernel void cs_mip_gen(
        texture2d<float, access::read> hi [[texture(0)]],
        texture2d<float, access::write> lo [[texture(1)]],
        uint2 gid [[thread_position_in_grid]]
      ) {
        uint2 p = gid * 2u;
        float4 avg = (hi.read(p) + hi.read(p + uint2(1u, 0u)) + hi.read(p + uint2(0u, 1u)) + hi.read(p + uint2(1u, 1u))) * 0.25;
        lo.write(avg, gid);
      }
    `,
    expectedEntryPoints: ['cs_mip_gen'],
  },
  {
    name: '093_compute_bitonic_sort_step',
    msl: `
      struct SortParams { uint j; uint k; };
      kernel void cs_bitonic(device uint* data [[buffer(0)]], constant SortParams& p [[buffer(1)]], uint gid [[thread_position_in_grid]]) {
        uint ixj = gid ^ p.j;
        if (ixj > gid) {
          uint a = data[gid];
          uint b = data[ixj];
          bool asc = (gid & p.k) == 0u;
          if ((asc && a > b) || (!asc && a < b)) {
            data[gid] = b;
            data[ixj] = a;
          }
        }
      }
    `,
    expectedEntryPoints: ['cs_bitonic'],
  },
  {
    name: '094_compute_prefix_scan_workgroup',
    msl: `
      [[max_total_threads_per_threadgroup(128)]]
      kernel void cs_scan(device uint* buf [[buffer(0)]], uint tid [[thread_position_in_threadgroup]], uint gid [[thread_position_in_grid]]) {
        threadgroup uint temp[128];
        temp[tid] = buf[gid];
        threadgroup_barrier(mem_flags::mem_threadgroup);
        for (uint offset = 1u; offset < 128u; offset = offset << 1u) {
          uint val = tid >= offset ? temp[tid - offset] : 0u;
          threadgroup_barrier(mem_flags::mem_threadgroup);
          temp[tid] += val;
          threadgroup_barrier(mem_flags::mem_threadgroup);
        }
        buf[gid] = temp[tid];
      }
    `,
    expectedEntryPoints: ['cs_scan'],
    mustContain: ['@compute @workgroup_size(128, 1, 1)'],
  },
  {
    name: '095_compute_image_invert_threshold',
    msl: `
      kernel void cs_threshold(
        texture2d<float, access::read> src [[texture(0)]],
        texture2d<float, access::write> dst [[texture(1)]],
        constant float& thresh [[buffer(0)]],
        uint2 gid [[thread_position_in_grid]]
      ) {
        float4 c = src.read(gid);
        float m = dot(c.rgb, float3(0.3333)) > thresh ? 1.0 : 0.0;
        dst.write(float4(m, m, m, 1.0), gid);
      }
    `,
    expectedEntryPoints: ['cs_threshold'],
  },
  {
    name: '096_compute_atomic_min_max_bounds',
    msl: `
      kernel void cs_bounds(
        device const uint* vals [[buffer(0)]],
        device atomic_uint* minVal [[buffer(1)]],
        device atomic_uint* maxVal [[buffer(2)]],
        uint gid [[thread_position_in_grid]]
      ) {
        uint v = vals[gid];
        atomic_fetch_min_explicit(minVal, v, memory_order_relaxed);
        atomic_fetch_max_explicit(maxVal, v, memory_order_relaxed);
      }
    `,
    expectedEntryPoints: ['cs_bounds'],
    mustContain: ['atomicMin(&minVal, v)', 'atomicMax(&maxVal, v)'],
  },
  {
    name: '097_compute_cloth_spring_relax',
    msl: `
      struct Spring { uint a; uint b; float restLen; };
      kernel void cs_cloth_springs(device float4* pos [[buffer(0)]], device const Spring* springs [[buffer(1)]], uint gid [[thread_position_in_grid]]) {
        Spring sp = springs[gid];
        float3 pa = pos[sp.a].xyz;
        float3 pb = pos[sp.b].xyz;
        float3 delta = pb - pa;
        float dist = max(length(delta), 0.0001);
        float3 corr = delta * ((dist - sp.restLen) / dist) * 0.25;
        pos[sp.a] = float4(pa + corr, pos[sp.a].w);
      }
    `,
    expectedEntryPoints: ['cs_cloth_springs'],
  },
  {
    name: '098_compute_boids_flocking',
    msl: `
      struct Boid { float2 pos; float2 vel; };
      struct BoidU { uint count; float dt; };
      kernel void cs_boids(device const Boid* src [[buffer(0)]], device Boid* dst [[buffer(1)]], constant BoidU& u [[buffer(2)]], uint gid [[thread_position_in_grid]]) {
        if (gid >= u.count) { return; }
        Boid me = src[gid];
        float2 sep = float2(0.0);
        for (uint i = 0u; i < u.count; i++) {
          if (i == gid) { continue; }
          float2 d = me.pos - src[i].pos;
          float l = length(d);
          if (l > 0.001 && l < 0.1) {
            sep += d / l;
          }
        }
        Boid next = me;
        next.vel += sep * u.dt;
        next.pos += next.vel * u.dt;
        dst[gid] = next;
      }
    `,
    expectedEntryPoints: ['cs_boids'],
    mustContain: ['continue;'],
  },
  {
    name: '099_compute_do_while_newton_sqrt',
    msl: `
      kernel void cs_newton(device float* data [[buffer(0)]], uint gid [[thread_position_in_grid]]) {
        float x = max(data[gid], 0.0001);
        float g = x * 0.5;
        int iter = 0;
        do {
          g = 0.5 * (g + x / g);
          iter++;
        } while (iter < 6);
        data[gid] = g;
      }
    `,
    expectedEntryPoints: ['cs_newton'],
    mustContain: ['loop {'],
  },
  {
    name: '100_compute_bitcast_float_pack',
    msl: `
      kernel void cs_bitcast(device const float* inp [[buffer(0)]], device uint* out [[buffer(1)]], uint gid [[thread_position_in_grid]]) {
        uint bits = as_type<uint>(inp[gid]);
        float back = static_cast<float>(bits & 0xffu) / 255.0;
        out[gid] = as_type<uint>(back);
      }
    `,
    expectedEntryPoints: ['cs_bitcast'],
    mustContain: ['bitcast<u32>(inp[gid])', 'f32('],
  },
  {
    name: '101_combined_vert_frag_pipeline_pair',
    msl: `
      #include <metal_stdlib>
      using namespace metal;
      struct VIn { float3 position [[attribute(0)]]; float2 uv [[attribute(1)]]; };
      struct VOut { float4 position [[position]]; float2 uv [[user(uv)]]; float3 shade [[user(shade)]]; };
      struct Uniforms { float4x4 mvp; float4 tint; };
      vertex VOut vs_combo(VIn in [[stage_in]], constant Uniforms& u [[buffer(0)]]) {
        VOut o;
        o.position = u.mvp * float4(in.position, 1.0);
        o.uv = in.uv;
        o.shade = u.tint.rgb;
        return o;
      }
      fragment float4 fs_combo(VOut in [[stage_in]], texture2d<float> tex [[texture(0)]], sampler s [[sampler(0)]]) {
        float4 t = tex.sample(s, in.uv);
        return float4(t.rgb * in.shade, t.a);
      }
    `,
    expectedEntryPoints: ['vs_combo', 'fs_combo'],
    mustContain: ['@vertex', '@fragment', '@location(0) uv', '@location(1) shade'],
  },
  {
    name: '102_compute_device_storage_barrier',
    msl: `
      kernel void cs_dev_sync(device float* buf [[buffer(0)]], uint gid [[thread_position_in_grid]]) {
        buf[gid] = buf[gid] + 1.0;
        threadgroup_barrier(mem_flags::mem_device);
        buf[gid] = buf[gid] * 0.5;
      }
    `,
    expectedEntryPoints: ['cs_dev_sync'],
    mustContain: ['storageBarrier();'],
  },
  {
    name: '103_compute_texture_dimensions_query',
    msl: `
      kernel void cs_tex_dims(texture2d<float, access::read> src [[texture(0)]], device uint* out [[buffer(0)]], uint gid [[thread_position_in_grid]]) {
        if (gid == 0u) {
          out[0] = src.get_width() * src.get_height();
        }
      }
    `,
    expectedEntryPoints: ['cs_tex_dims'],
    mustContain: ['textureDimensions(src).x', 'textureDimensions(src).y'],
  },
  {
    name: '104_fragment_c_style_casts_and_global_const',
    msl: `
      constant float GAMMA = 2.2;
      struct CastIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_casts(CastIn in [[stage_in]]) {
        int q = (int)(in.uv.x * 4.0);
        float v = (float)q / 4.0;
        return float4(pow(v, GAMMA), v, 1.0 - v, 1.0);
      }
    `,
    expectedEntryPoints: ['fs_casts'],
    mustContain: ['const GAMMA: f32 = 2.2;', 'i32(', 'f32(q)'],
  },
  {
    name: '105_fragment_bias_and_gradient_sample',
    msl: `
      struct GradSIn { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_grad_bias(GradSIn in [[stage_in]], texture2d<float> t [[texture(0)]], sampler s [[sampler(0)]]) {
        float4 a = t.sample(s, in.uv, bias(1.0));
        float4 b = t.sample(s, in.uv, gradient2d(dfdx(in.uv), dfdy(in.uv)));
        return mix(a, b, 0.5);
      }
    `,
    expectedEntryPoints: ['fs_grad_bias'],
    mustContain: ['textureSampleBias(', 'textureSampleGrad(', 'dpdx(', 'dpdy('],
  },
];

describe('Phase 5 Shader Compiler Conformance Suite (>= 100 MSL + LLVM/AIR Bitcode Modules)', () => {
  test(`compiles all ${REAL_WORLD_MSL_SHADERS.length} distinct real-world MSL shaders to structurally valid WGSL with zero untranslated MSL tokens`, () => {
    expect(REAL_WORLD_MSL_SHADERS.length).toBeGreaterThanOrEqual(100);

    for (const tc of REAL_WORLD_MSL_SHADERS) {
      const res = compileMslToWgsl(tc.msl);
      expect(res.entryPoints).toEqual(tc.expectedEntryPoints);
      validateGeneratedWgsl(res.wgsl, tc.name);
      if (tc.mustContain) {
        for (const needle of tc.mustContain) {
          expect(res.wgsl).toContain(needle);
        }
      }
    }
  });

  test('decodes 10 distinct real LLVM/AIR bitcode modules (raw BC, 0x0B17C0DE wrapper, MTLB container, abbrevs, constants, intrinsics) into non-stub WGSL', () => {
    const airCases: Array<{ name: string; bytes: Uint8Array; entry: string; mustContain: string[] }> = [
      {
        name: 'air_01_raw_bc_fadd',
        bytes: buildAirBinopBitcode('air_fadd_frag', 0),
        entry: 'air_fadd_frag',
        mustContain: ['(p0 + p1)', 'return v3;'],
      },
      {
        name: 'air_02_raw_bc_fsub',
        bytes: buildAirBinopBitcode('air_fsub_frag', 1),
        entry: 'air_fsub_frag',
        mustContain: ['(p0 - p1)', 'return v3;'],
      },
      {
        name: 'air_03_raw_bc_fmul',
        bytes: buildAirBinopBitcode('air_fmul_frag', 2),
        entry: 'air_fmul_frag',
        mustContain: ['(p0 * p1)', 'return v3;'],
      },
      {
        name: 'air_04_raw_bc_fdiv',
        bytes: buildAirBinopBitcode('air_fdiv_frag', 4),
        entry: 'air_fdiv_frag',
        mustContain: ['(p0 / p1)', 'return v3;'],
      },
      {
        name: 'air_05_darwin_wrapper_0B17C0DE',
        bytes: wrapInDarwinBitcodeWrapper(buildAirBinopBitcode('air_wrapped_mul', 2)),
        entry: 'air_wrapped_mul',
        mustContain: ['(p0 * p1)', 'return v3;'],
      },
      {
        name: 'air_06_mtlb_wrapping_real_bitcode',
        bytes: wrapInMtlbContainer('air_mtlb_vert', 0, buildAirBinopBitcode('air_mtlb_vert', 0)),
        entry: 'air_mtlb_vert',
        mustContain: ['@vertex', '(p0 + p1)', 'return v3;'],
      },
      {
        name: 'air_07_define_abbrev_records',
        bytes: buildAirBinopBitcode('air_abbrev_add', 0, true),
        entry: 'air_abbrev_add',
        mustContain: ['(p0 + p1)', 'return v3;'],
      },
      {
        name: 'air_08_intrinsic_dot',
        bytes: buildAirIntrinsicCallBitcode('air_dot_frag', 'air.dot.v4f32', 2),
        entry: 'air_dot_frag',
        mustContain: ['dot(p0, p1)', 'return v4;'],
      },
      {
        name: 'air_09_intrinsic_texture_sample',
        bytes: buildAirIntrinsicCallBitcode('air_tex_frag', 'air.sample_texture_2d.v4f32', 2),
        entry: 'air_tex_frag',
        mustContain: ['textureSample(air_tex0, air_samp0,', 'var air_tex0: texture_2d<f32>;', 'var air_samp0: sampler;'],
      },
      {
        name: 'air_10_constants_and_insertelt',
        bytes: buildAirConstantsInsertEltBitcode('air_const_vec_frag'),
        entry: 'air_const_vec_frag',
        mustContain: ['0.25', '0.75', 'vec4<f32>(', 'return v6;'],
      },
    ];

    expect(REAL_WORLD_MSL_SHADERS.length + airCases.length).toBeGreaterThanOrEqual(115);

    for (const tc of airCases) {
      const res = compileMetallibAirToWgsl(tc.bytes);
      expect(res.entryPoints).toEqual([tc.entry]);
      validateGeneratedWgsl(res.wgsl, tc.name);
      // Never emit hardcoded constant stub when real bitcode instructions are present
      expect(res.wgsl).not.toContain('return vec4<f32>(1.0, 1.0, 1.0, 1.0);');
      for (const needle of tc.mustContain) {
        expect(res.wgsl).toContain(needle);
      }
    }
  });

  test('adversarial R2 regressions: cross-group binding collisions, malformed zero-bit AIR array, and distinct non-struct [[user]] params', () => {
    // 1. B6: Colliding uniform name `u` across vertex @group(0) and fragment @group(1),
    //    plus a second fragment entry point binding the same @group(1) @binding(0) under `u2`,
    //    and a struct member `.u` that must NOT be rewritten.
    const msl = `
      struct U { float4 color; float scale; };
      struct VOut { float4 pos [[position]]; float u [[user(u_val)]]; };
      vertex VOut vs_main(constant U& u [[buffer(0)]], uint vid [[vertex_id]]) {
        VOut o;
        o.pos = float4(float(vid), u.scale, 0.0, 1.0);
        o.u = u.scale;
        return o;
      }
      fragment float4 fs_main(VOut in [[stage_in]], constant U& u [[buffer(0)]]) {
        return u.color * in.u;
      }
      fragment float4 fs_alt(VOut in [[stage_in]], constant U& u2 [[buffer(0)]]) {
        return u2.color * in.u;
      }
    `;
    const compiled = compileMslToWgsl(msl);
    validateGeneratedWgsl(compiled.wgsl, 'r2_cross_group_binding_collision');
    expect(compiled.wgsl).toContain('@group(0) @binding(0) var<uniform> u: U;');
    expect(compiled.wgsl).toContain('@group(1) @binding(0) var<uniform> u_g1_b0: U;');
    // Ensure distinct module-scope var names (never duplicate `var<uniform> u:`)
    expect(compiled.wgsl.match(/\bvar<uniform>\s+u\s*:/g)?.length).toBe(1);
    expect(compiled.wgsl).toContain('return u_g1_b0.color * in.u;');
    // Member access `.u` must be preserved intact in both vertex and fragment bodies
    expect(compiled.wgsl).toContain('o.u = u.scale;');
    expect(compiled.wgsl).not.toContain('in.u_g1_b0');
    // Both fragment entry points reference `u_g1_b0`
    expect(compiled.wgsl.match(/return u_g1_b0\.color \* in\.u;/g)?.length).toBe(2);

    // 2. Minor #1: Two non-struct [[user(...)]] params on one function get distinct @location(0) and @location(1)
    const nonStructUserMsl = `
      fragment float4 fs_users(
        float2 a [[user(alpha)]],
        float3 b [[user(beta)]]
      ) {
        return float4(a, b.x, 1.0);
      }
    `;
    const userRes = compileMslToWgsl(nonStructUserMsl);
    validateGeneratedWgsl(userRes.wgsl, 'r2_non_struct_user_locations');
    expect(userRes.wgsl).toContain('@location(0) a: vec2<f32>');
    expect(userRes.wgsl).toContain('@location(1) b: vec3<f32>');

    // 3. B7: Malformed zero-bit AIR array abbrev (`array` + `fixed(0)` with large count) terminates cleanly
    const bw = new LlvmBitWriter();
    const modLen = bw.enterSubblock(2, 8, 3);
    // Define abbrev ID 4: literal code=1, array (enc=3), fixed(0) (enc=1, width=0)
    bw.writeBits(2, 3); // BITC_DEFINE_ABBREV
    bw.writeVbr(3, 5); // 3 ops
    bw.writeBits(1, 1); bw.writeVbr(1, 8); // literal(1)
    bw.writeBits(0, 1); bw.writeBits(3, 3); // array
    bw.writeBits(0, 1); bw.writeBits(1, 3); bw.writeVbr(0, 5); // fixed(0)
    // Emit abbreviated record ID 4 with huge array count (100000)
    bw.writeBits(4, 3);
    bw.writeVbr(100000, 6);
    bw.endBlock(3, modLen);
    const badAir = bw.toBitcodeBytes();
    const startMs = Date.now();
    const airRes = compileMetallibAirToWgsl(badAir);
    expect(Date.now() - startMs).toBeLessThan(1000);
    expect(airRes.wgsl.length).toBeGreaterThan(0);
  });

  test('adversarial R2 second-pass regressions: scope/type/call-safe WGSL binding renaming & workgroupVar collision isolation', () => {
    // 1. Binding `tint` colliding with helper `fn tint(...)` renames binding without corrupting `tint(...)` calls
    const tintMsl = `
      float4 tint(float4 c, float k) { return c * k; }
      fragment float4 fs_tint(constant float4& tint [[buffer(0)]]) {
        return tint(tint, 0.5);
      }
    `;
    const tintRes = compileMslToWgsl(tintMsl);
    validateGeneratedWgsl(tintRes.wgsl, 'r2_p2_binding_vs_helper_fn');
    expect(tintRes.wgsl).toContain('@group(1) @binding(0) var<uniform> tint_g1_b0: vec4<f32>;');
    expect(tintRes.wgsl).toContain('fn tint(c: vec4<f32>, k: f32) -> vec4<f32>');
    expect(tintRes.wgsl).toContain('return tint(tint_g1_b0, 0.5);');
    expect(tintRes.wgsl).not.toContain('tint_g1_b0(');

    // 2. Binding `Color` colliding with `struct Color` renames binding without corrupting `var c: Color = Color(...)`
    const colorMsl = `
      struct Color { float r; float g; float b; float a; };
      fragment float4 fs_color(constant Color& Color [[buffer(0)]]) {
        Color c = Color(Color.r, Color.g, Color.b, Color.a);
        return float4(c.r, c.g, c.b, c.a);
      }
    `;
    const colorRes = compileMslToWgsl(colorMsl);
    validateGeneratedWgsl(colorRes.wgsl, 'r2_p2_binding_vs_struct_type');
    expect(colorRes.wgsl).toContain('struct Color {');
    expect(colorRes.wgsl).toContain('@group(1) @binding(0) var<uniform> Color_g1_b0: Color;');
    expect(colorRes.wgsl).toContain('var c: Color = Color(Color_g1_b0.r, Color_g1_b0.g, Color_g1_b0.b, Color_g1_b0.a);');
    expect(colorRes.wgsl).not.toContain(': Color_g1_b0');
    expect(colorRes.wgsl).not.toContain('Color_g1_b0(');

    // 3. Vertex & fragment both binding `mix` renames binding without corrupting `mix(a, b, t)` builtin calls
    const mixMsl = `
      vertex float4 vs_mix(constant float4& mix [[buffer(0)]]) {
        return mix;
      }
      fragment float4 fs_mix(constant float4& mix [[buffer(0)]]) {
        return mix(mix, float4(1.0), 0.5);
      }
    `;
    const mixRes = compileMslToWgsl(mixMsl);
    validateGeneratedWgsl(mixRes.wgsl, 'r2_p2_binding_vs_builtin_mix');
    expect(mixRes.wgsl).toContain('@group(0) @binding(0) var<uniform> mix: vec4<f32>;');
    expect(mixRes.wgsl).toContain('@group(1) @binding(0) var<uniform> mix_g1_b0: vec4<f32>;');
    expect(mixRes.wgsl).toContain('return mix(mix_g1_b0, vec4<f32>(1.0), 0.5);');
    expect(mixRes.wgsl).not.toContain('mix_g1_b0(');

    // 4. Fragment binding `u` shadowed by local `float u = u.x; return float4(u);` rewrites outer `u.x`
    //    to `u_g1_b0.x` while keeping local `var u`, `vec4<f32>(u)`, and `0u` numeric suffixes uncorrupted,
    //    and pops inner `{ ... }` block shadowing cleanly.
    const shadowMsl = `
      vertex float4 vs_shadow(constant float4& u [[buffer(0)]]) {
        return u;
      }
      fragment float4 fs_shadow(constant float4& u [[buffer(0)]]) {
        uint zero = 0u;
        float acc = u.y + float(zero);
        if (acc > 0.0) {
          float u = u.z;
          acc += u;
        }
        float u = u.x + acc;
        return float4(u);
      }
    `;
    const shadowRes = compileMslToWgsl(shadowMsl);
    validateGeneratedWgsl(shadowRes.wgsl, 'r2_p2_local_shadowing_and_numeric_suffix');
    expect(shadowRes.wgsl).toContain('@group(1) @binding(0) var<uniform> u_g1_b0: vec4<f32>;');
    expect(shadowRes.wgsl).toContain('var zero: u32 = 0u;');
    expect(shadowRes.wgsl).not.toContain('0u_g1_b0');
    expect(shadowRes.wgsl).toContain('var acc: f32 = u_g1_b0.y + f32(zero);');
    expect(shadowRes.wgsl).toContain('var u: f32 = u_g1_b0.z;');
    expect(shadowRes.wgsl).toContain('acc += u;');
    expect(shadowRes.wgsl).toContain('var u: f32 = u_g1_b0.x + acc;');
    expect(shadowRes.wgsl).toContain('return vec4<f32>(u);');

    // 5. Function 1 binding `shared` + Function 2 `threadgroup float shared[16]` emits distinct module identifiers
    const workgroupMsl = `
      fragment float4 fs_shared(constant float4& shared [[buffer(0)]]) {
        return shared;
      }
      kernel void cs_shared(
        device float* out [[buffer(0)]],
        uint lid [[thread_index_in_threadgroup]]
      ) {
        threadgroup float shared[16];
        shared[lid] = float(lid);
        threadgroup_barrier(mem_flags::mem_threadgroup);
        out[lid] = shared[lid];
      }
    `;
    const wgRes = compileMslToWgsl(workgroupMsl);
    validateGeneratedWgsl(wgRes.wgsl, 'r2_p2_workgroup_var_module_collision');
    expect(wgRes.wgsl).toContain('@group(1) @binding(0) var<uniform> shared: vec4<f32>;');
    expect(wgRes.wgsl).toContain('var<workgroup> shared_g0_b0: array<f32, 16>;');
    expect(wgRes.wgsl).toContain('shared_g0_b0[lid] = f32(lid);');
    expect(wgRes.wgsl).toContain('out[lid] = shared_g0_b0[lid];');
    expect(wgRes.wgsl.match(/\bvar<workgroup>\s+shared\s*:/g)).toBeNull();
  });
});
