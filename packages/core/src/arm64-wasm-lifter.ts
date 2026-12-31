/**
 * @openpeach/core — Closed-Source ARM64 XCFramework → WebAssembly Binary Lifter
 *
 * Parses real ARM64 Mach-O objects (`.o`, `.framework` binaries, BSD `.a` archives,
 * universal fat binaries, and `.xcframework` bundles), decodes 32-bit & 64-bit (`is64`)
 * AArch64 machine code (ALU, multiply/div, shifts, bitmask immediates, ADRP/ADR
 * PC-relative addressing, memory loads/stores/pairs, branches/loops, direct/tail calls,
 * and external host import thunks), embeds Mach-O data sections (`__TEXT,__cstring`,
 * `__DATA,__const`, `__TEXT,__const`, `__DATA,__data`) into multi-page Wasm linear
 * memory data segments with relocation resolution, and emits executable `.wasm` binaries.
 */

import fs from 'node:fs';
import path from 'node:path';

export const MH_MAGIC_64 = 0xfeedfacf;
export const FAT_MAGIC_BE = 0xcafebabe;
export const LC_SEGMENT_64 = 0x19;
export const LC_SYMTAB = 0x02;

export const ARM64_RELOC_UNSIGNED = 0;
export const ARM64_RELOC_BRANCH26 = 2;
export const ARM64_RELOC_PAGE21 = 3;
export const ARM64_RELOC_PAGEOFF12 = 4;
export const ARM64_RELOC_ADDEND = 10;

export interface MachOSymbol {
  readonly name: string;
  readonly offsetInText: number;
  readonly sectionIndex: number;
}

export interface MachODataSection {
  readonly segName: string;
  readonly sectName: string;
  readonly sectionIndex: number;
  readonly vmAddr: number;
  readonly data: Uint8Array;
}

export interface MachOTextReloc {
  readonly offset: number;
  readonly type: number;
  readonly extern: boolean;
  readonly symNum: number;
  readonly symName?: string;
  readonly addend: number;
}

export interface MachOAllSymbolInfo {
  readonly name: string;
  readonly sectionIndex: number;
  readonly value: number;
  readonly isExternalDef: boolean;
}

export interface ParsedArm64MachO {
  readonly textBytes: Uint8Array;
  readonly textVmAddr: number;
  readonly symbols: MachOSymbol[];
  readonly allSymbols: ReadonlyMap<number, MachOAllSymbolInfo>;
  readonly symbolsByName: ReadonlyMap<string, MachOAllSymbolInfo>;
  readonly dataSections: readonly MachODataSection[];
  readonly branchRelocs: ReadonlyMap<number, string>;
  readonly textRelocs: ReadonlyMap<number, MachOTextReloc>;
  readonly allRelocOffsets: ReadonlySet<number>;
  readonly objcClassCount: number;
  readonly objcSelRefCount: number;
  readonly hasSwiftAbiSections: boolean;
}

export type Arm64AddrMode = 'offset' | 'pre' | 'post';

export type DecodedAArch64Inst =
  | { op: 'add_imm'; rd: number; rn: number; imm: number; is64: boolean; setFlags: boolean }
  | { op: 'sub_imm'; rd: number; rn: number; imm: number; is64: boolean; setFlags: boolean }
  | { op: 'add_reg'; rd: number; rn: number; rm: number; shiftKind: number; shiftAmt: number; is64: boolean; setFlags?: boolean }
  | { op: 'sub_reg'; rd: number; rn: number; rm: number; shiftKind: number; shiftAmt: number; is64: boolean; setFlags: boolean }
  | { op: 'add_ext'; rd: number; rn: number; rm: number; option: number; shiftAmt: number; is64: boolean; isSub: boolean; setFlags: boolean }
  | { op: 'madd'; rd: number; rn: number; rm: number; ra: number; sub: boolean; is64: boolean; widenSigned?: boolean; widenUnsigned?: boolean }
  | { op: 'mulh'; rd: number; rn: number; rm: number; signed: boolean }
  | { op: 'div'; rd: number; rn: number; rm: number; signed: boolean; is64: boolean }
  | { op: 'and_reg'; rd: number; rn: number; rm: number; shiftKind?: number; shiftAmt?: number; is64: boolean }
  | { op: 'orr_reg'; rd: number; rn: number; rm: number; shiftKind?: number; shiftAmt?: number; is64: boolean }
  | { op: 'eor_reg'; rd: number; rn: number; rm: number; shiftKind?: number; shiftAmt?: number; is64: boolean }
  | { op: 'and_imm'; rd: number; rn: number; imm: bigint; is64: boolean }
  | { op: 'orr_imm'; rd: number; rn: number; imm: bigint; is64: boolean }
  | { op: 'eor_imm'; rd: number; rn: number; imm: bigint; is64: boolean }
  | { op: 'movz'; rd: number; imm: bigint; is64: boolean }
  | { op: 'movn'; rd: number; imm: bigint; is64: boolean }
  | { op: 'movk'; rd: number; imm16: number; shift: number; is64: boolean }
  | { op: 'adrp'; rd: number; immPageOffset: number; resolvedPageAddr?: number }
  | { op: 'adr'; rd: number; byteOffset: number; resolvedAddr?: number }
  | { op: 'extend'; rd: number; rn: number; fromBits: 8 | 16 | 32; signed: boolean; is64: boolean }
  | { op: 'ldr_imm'; rt: number; rn: number; offset: number; bytes: 1 | 2 | 4 | 8; signed: boolean; mode: Arm64AddrMode }
  | { op: 'str_imm'; rt: number; rn: number; offset: number; bytes: 1 | 2 | 4 | 8; mode: Arm64AddrMode }
  | { op: 'ldr_reg'; rt: number; rn: number; rm: number; shift: number; bytes: 1 | 2 | 4 | 8; signed: boolean }
  | { op: 'str_reg'; rt: number; rn: number; rm: number; shift: number; bytes: 1 | 2 | 4 | 8 }
  | { op: 'ldp'; rt: number; rt2: number; rn: number; offset: number; stride: 4 | 8; mode: Arm64AddrMode }
  | { op: 'stp'; rt: number; rt2: number; rn: number; offset: number; stride: 4 | 8; mode: Arm64AddrMode }
  | { op: 'b'; offsetInsns: number; tailCallFuncIdx?: number; tailCallIsImport?: boolean }
  | { op: 'bl'; offsetInsns: number; targetFuncIdx?: number; targetIsImport?: boolean }
  | { op: 'b_cond'; cond: number; offsetInsns: number }
  | { op: 'cbz'; rt: number; offsetInsns: number; nonZero: boolean; is64: boolean }
  | { op: 'tbz'; rt: number; bit: number; offsetInsns: number; nonZero: boolean }
  | { op: 'csel'; rd: number; rn: number; rm: number; cond: number; inc: boolean; is64: boolean }
  | { op: 'lsl_imm'; rd: number; rn: number; shift: number; is64: boolean }
  | { op: 'lsr_imm'; rd: number; rn: number; shift: number; is64: boolean }
  | { op: 'asr_imm'; rd: number; rn: number; shift: number; is64: boolean }
  | { op: 'extr'; rd: number; rn: number; rm: number; lsb: number; is64: boolean }
  | { op: 'ret' }
  | { op: 'nop' }
  | { op: 'unsupported'; word: number };

export interface Arm64LiftOptions {
  readonly frameworkName?: string;
  /** Additional external symbol names to bind as Wasm `env.*` host imports. */
  readonly hostImports?: readonly string[];
}

export interface Arm64LiftResult {
  readonly wasmBytes: Uint8Array;
  readonly liftedSymbols: string[];
  readonly fallbackSymbols: Array<{ name: string; reason: string }>;
  readonly importedSymbols: string[];
  readonly dataSegmentCount: number;
  readonly memoryPages: number;
  readonly objcClassCount: number;
  readonly objcSelRefCount: number;
  readonly standInSwiftSource: string | null;
}

const STANDARD_HOST_THUNKS = new Set<string>([
  'malloc',
  'calloc',
  'realloc',
  'free',
  'memcpy',
  'memmove',
  'memset',
  'strlen',
  'strcmp',
  'strncmp',
  'objc_msgSend',
  'objc_retain',
  'objc_release',
  'objc_alloc',
  'objc_alloc_init',
  'objc_autoreleaseReturnValue',
  'objc_retainAutoreleasedReturnValue',
]);

function signExtend(val: number, bits: number): number {
  const shift = 32 - bits;
  return (val << shift) >> shift;
}

/** Decodes AArch64 bitmask immediate (`N:immr:imms`) for both 32-bit and 64-bit logical immediates. */
function decodeBitmaskImm(nBit: number, immr: number, imms: number, is64: boolean): bigint | null {
  if (!is64 && nBit !== 0) return null;
  const comb = (nBit << 6) | ((~imms) & 0x3f);
  let len = 0;
  for (let b = 6; b >= 1; b--) {
    if ((comb >>> b) & 1) {
      len = b;
      break;
    }
  }
  if (len < 1) return null;
  const esize = 1 << len;
  if (!is64 && esize > 32) return null;
  const levels = esize - 1;
  const s = imms & levels;
  const r = immr & levels;
  if (s === levels) return null;

  const maskE = (1n << BigInt(esize)) - 1n;
  let welem = (1n << BigInt(s + 1)) - 1n;
  if (r > 0) {
    const rb = BigInt(r);
    const eb = BigInt(esize);
    welem = ((welem >> rb) | (welem << (eb - rb))) & maskE;
  }

  const totalBits = is64 ? 64 : 32;
  let result = 0n;
  for (let i = 0; i < totalBits; i += esize) {
    result |= welem << BigInt(i);
  }
  return result & (is64 ? 0xffffffffffffffffn : 0xffffffffn);
}

export function decodeAArch64Instruction(word: number): DecodedAArch64Inst {
  const u = word >>> 0;
  if (u === 0xd503201f) return { op: 'nop' };
  if (u === 0xd65f03c0) return { op: 'ret' };

  const is64 = (u >>> 31) !== 0;
  const rd = u & 0x1f;
  const rn = (u >>> 5) & 0x1f;
  const rm = (u >>> 16) & 0x1f;

  // B imm26
  if ((u >>> 26) === 0b000101) {
    return { op: 'b', offsetInsns: signExtend(u & 0x03ffffff, 26) };
  }
  // BL imm26
  if ((u >>> 26) === 0b100101) {
    return { op: 'bl', offsetInsns: signExtend(u & 0x03ffffff, 26) };
  }
  // ADRP / ADR PC-relative addressing
  if ((u & 0x1f000000) >>> 0 === 0x10000000) {
    const immlo = (u >>> 29) & 3;
    const immhi = (u >>> 5) & 0x7ffff;
    const imm21 = signExtend((immhi << 2) | immlo, 21);
    if (is64) {
      return { op: 'adrp', rd, immPageOffset: imm21 * 4096 };
    }
    return { op: 'adr', rd, byteOffset: imm21 };
  }
  // LDP / STP (signed offset, pre-index, post-index)
  if (((u >>> 26) & 0xf) === 0b1010) {
    const opc = (u >>> 30) & 3;
    const modeBits = (u >>> 23) & 7;
    const isLoad = ((u >>> 22) & 1) !== 0;
    const mode: Arm64AddrMode | null =
      modeBits === 0b001 ? 'post' : modeBits === 0b010 ? 'offset' : modeBits === 0b011 ? 'pre' : null;
    if (mode !== null && (opc === 0 || opc === 2 || (opc === 1 && isLoad))) {
      const stride: 4 | 8 = opc === 2 ? 8 : 4;
      const imm7 = signExtend((u >>> 15) & 0x7f, 7);
      const rt2 = (u >>> 10) & 0x1f;
      return isLoad
        ? { op: 'ldp', rt: rd, rt2, rn, offset: imm7 * stride, stride, mode }
        : { op: 'stp', rt: rd, rt2, rn, offset: imm7 * stride, stride, mode };
    }
  }
  // LDR / STR unsigned offset (8/16/32/64-bit, including LDRSW/LDRSB/LDRSH; PRFM is hint nop)
  if (((u >>> 24) & 0x3f) === 0b111001) {
    const size = (u >>> 30) & 3;
    const opc = (u >>> 22) & 3;
    const imm12 = (u >>> 10) & 0xfff;
    const bytes = (1 << size) as 1 | 2 | 4 | 8;
    const offset = imm12 * bytes;
    if (opc === 0) {
      return { op: 'str_imm', rt: rd, rn, offset, bytes, mode: 'offset' };
    }
    if (opc === 1) {
      return { op: 'ldr_imm', rt: rd, rn, offset, bytes, signed: false, mode: 'offset' };
    }
    if (opc === 2 && size === 3) {
      return { op: 'nop' }; // PRFM prefetch hint
    }
    if ((opc === 2 && size < 3) || (opc === 3 && size < 2)) {
      return { op: 'ldr_imm', rt: rd, rn, offset, bytes, signed: true, mode: 'offset' };
    }
  }
  // LDR / STR unscaled (LDUR/STUR), post-index, and pre-index (PRFUM is hint nop)
  if (((u >>> 24) & 0x3f) === 0b111000 && ((u >>> 21) & 1) === 0) {
    const modeBits = (u >>> 10) & 3;
    const mode: Arm64AddrMode | null =
      modeBits === 0b00 ? 'offset' : modeBits === 0b01 ? 'post' : modeBits === 0b11 ? 'pre' : null;
    if (mode !== null) {
      const size = (u >>> 30) & 3;
      const opc = (u >>> 22) & 3;
      const imm9 = signExtend((u >>> 12) & 0x1ff, 9);
      const bytes = (1 << size) as 1 | 2 | 4 | 8;
      if (opc === 0) {
        return { op: 'str_imm', rt: rd, rn, offset: imm9, bytes, mode };
      }
      if (opc === 1) {
        return { op: 'ldr_imm', rt: rd, rn, offset: imm9, bytes, signed: false, mode };
      }
      if (opc === 2 && size === 3 && mode === 'offset') {
        return { op: 'nop' }; // PRFUM prefetch hint
      }
      if ((opc === 2 && size < 3) || (opc === 3 && size < 2)) {
        return { op: 'ldr_imm', rt: rd, rn, offset: imm9, bytes, signed: true, mode };
      }
    }
  }
  // LDR / STR register offset ([Xn, Xm, lsl #shift]; PRFM reg is hint nop; option<1> must be 1)
  if (
    ((u >>> 24) & 0x3f) === 0b111000 &&
    ((u >>> 21) & 1) === 1 &&
    ((u >>> 10) & 3) === 0b10 &&
    ((u >>> 14) & 1) === 1
  ) {
    const size = (u >>> 30) & 3;
    const opc = (u >>> 22) & 3;
    const sBit = (u >>> 12) & 1;
    const bytes = (1 << size) as 1 | 2 | 4 | 8;
    const shift = sBit !== 0 ? size : 0;
    if (opc === 0) {
      return { op: 'str_reg', rt: rd, rn, rm, shift, bytes };
    }
    if (opc === 1) {
      return { op: 'ldr_reg', rt: rd, rn, rm, shift, bytes, signed: false };
    }
    if (opc === 2 && size === 3) {
      return { op: 'nop' }; // PRFM (register) prefetch hint
    }
    if ((opc === 2 && size < 3) || (opc === 3 && size < 2)) {
      return { op: 'ldr_reg', rt: rd, rn, rm, shift, bytes, signed: true };
    }
  }
  // B.cond imm19
  if ((u & 0xff000010) >>> 0 === 0x54000000) {
    return { op: 'b_cond', cond: u & 0xf, offsetInsns: signExtend((u >>> 5) & 0x7ffff, 19) };
  }
  // CBZ / CBNZ
  if ((u & 0x7e000000) >>> 0 === 0x34000000) {
    return {
      op: 'cbz',
      rt: rd,
      offsetInsns: signExtend((u >>> 5) & 0x7ffff, 19),
      nonZero: ((u >>> 24) & 1) !== 0,
      is64,
    };
  }
  // TBZ / TBNZ (bit 0..63)
  if ((u & 0x7e000000) >>> 0 === 0x36000000) {
    const bit = (((u >>> 31) & 1) << 5) | ((u >>> 19) & 0x1f);
    return {
      op: 'tbz',
      rt: rd,
      bit,
      offsetInsns: signExtend((u >>> 5) & 0x3fff, 14),
      nonZero: ((u >>> 24) & 1) !== 0,
    };
  }
  // MOVZ / MOVN / MOVK (full 32-bit & 64-bit shift support)
  if ((u & 0x7f800000) >>> 0 === 0x52800000) {
    const imm16 = (u >>> 5) & 0xffff;
    const hw = (u >>> 21) & 3;
    if (!is64 && hw >= 2) return { op: 'unsupported', word: u };
    const shift = BigInt(hw * 16);
    const val = (BigInt(imm16) << shift) & (is64 ? 0xffffffffffffffffn : 0xffffffffn);
    return { op: 'movz', rd, imm: val, is64 };
  }
  if ((u & 0x7f800000) >>> 0 === 0x12800000) {
    const imm16 = (u >>> 5) & 0xffff;
    const hw = (u >>> 21) & 3;
    if (!is64 && hw >= 2) return { op: 'unsupported', word: u };
    const shift = BigInt(hw * 16);
    const mask = is64 ? 0xffffffffffffffffn : 0xffffffffn;
    const val = (~(BigInt(imm16) << shift)) & mask;
    return { op: 'movn', rd, imm: val, is64 };
  }
  if ((u & 0x7f800000) >>> 0 === 0x72800000) {
    const hw = (u >>> 21) & 3;
    if (!is64 && hw >= 2) return { op: 'unsupported', word: u };
    return { op: 'movk', rd, imm16: (u >>> 5) & 0xffff, shift: hw * 16, is64 };
  }
  // ADD / ADDS / SUB / SUBS immediate
  if ((u & 0x1f800000) >>> 0 === 0x11000000) {
    const isSub = ((u >>> 30) & 1) !== 0;
    const setFlags = ((u >>> 29) & 1) !== 0;
    const imm12 = (u >>> 10) & 0xfff;
    const sh = ((u >>> 22) & 1) * 12;
    return isSub
      ? { op: 'sub_imm', rd, rn, imm: (imm12 << sh) | 0, is64, setFlags }
      : { op: 'add_imm', rd, rn, imm: (imm12 << sh) | 0, is64, setFlags };
  }
  // ADD / ADDS / SUB / SUBS extended register (bit 21 = 1, bits 23..22 = 00)
  if ((u & 0x1fe00000) >>> 0 === 0x0b200000) {
    const isSub = ((u >>> 30) & 1) !== 0;
    const setFlags = ((u >>> 29) & 1) !== 0;
    const option = (u >>> 13) & 7;
    const imm3 = (u >>> 10) & 7;
    if (imm3 > 4) return { op: 'unsupported', word: u };
    return { op: 'add_ext', rd, rn, rm, option, shiftAmt: imm3, is64, isSub, setFlags };
  }
  // ADD / SUB / SUBS shifted register (reject reserved shiftKind == 3 and out-of-range shiftAmt)
  if ((u & 0x1f200000) >>> 0 === 0x0b000000) {
    const isSub = ((u >>> 30) & 1) !== 0;
    const setFlags = ((u >>> 29) & 1) !== 0;
    const shiftKind = (u >>> 22) & 3;
    const shiftAmt = (u >>> 10) & 0x3f;
    const maxShift = is64 ? 64 : 32;
    if ((!isSub && setFlags) || shiftKind === 3 || shiftAmt >= maxShift) {
      return { op: 'unsupported', word: u };
    }
    return isSub
      ? { op: 'sub_reg', rd, rn, rm, shiftKind, shiftAmt, is64, setFlags }
      : { op: 'add_reg', rd, rn, rm, shiftKind, shiftAmt, is64 };
  }
  // MADD / MSUB (ra=31 -> MUL / MNEG) + UMADDL / UMSUBL / SMADDL / SMSUBL (UMULL / SMULL)
  if ((u & 0x7fe00000) >>> 0 === 0x1b000000) {
    const ra = (u >>> 10) & 0x1f;
    const sub = ((u >>> 15) & 1) !== 0;
    return { op: 'madd', rd, rn, rm, ra, sub, is64 };
  }
  if ((u & 0xffe00000) >>> 0 === 0x9b200000) {
    const ra = (u >>> 10) & 0x1f;
    const sub = ((u >>> 15) & 1) !== 0;
    return { op: 'madd', rd, rn, rm, ra, sub, is64: true, widenSigned: true };
  }
  if ((u & 0xffe00000) >>> 0 === 0x9ba00000) {
    const ra = (u >>> 10) & 0x1f;
    const sub = ((u >>> 15) & 1) !== 0;
    return { op: 'madd', rd, rn, rm, ra, sub, is64: true, widenUnsigned: true };
  }
  // UMULH / SMULH (64x64 -> upper 64 bits)
  if ((u & 0xffe0fc00) >>> 0 === 0x9bc07c00) {
    return { op: 'mulh', rd, rn, rm, signed: false };
  }
  if ((u & 0xffe0fc00) >>> 0 === 0x9b407c00) {
    return { op: 'mulh', rd, rn, rm, signed: true };
  }
  // UDIV / SDIV
  if ((u & 0x7fe0fc00) >>> 0 === 0x1ac00800) {
    return { op: 'div', rd, rn, rm, signed: ((u >>> 10) & 1) !== 0, is64 };
  }
  // CSEL / CSINC (includes CSET; bit 29 S must be 0)
  if ((u & 0x7fe00800) >>> 0 === 0x1a800000) {
    const cond = (u >>> 12) & 0xf;
    const inc = ((u >>> 10) & 1) !== 0;
    return { op: 'csel', rd, rn, rm, cond, inc, is64 };
  }
  // Logical shifted register: AND / ORR / EOR (supports LSL/LSR/ASR shifts; rejects ROR shiftKind=3)
  if ((u & 0x1f200000) >>> 0 === 0x0a000000) {
    const opc = (u >>> 29) & 3;
    const shiftKind = (u >>> 22) & 3;
    const shiftAmt = (u >>> 10) & 0x3f;
    const maxShift = is64 ? 64 : 32;
    if (shiftKind === 3 || shiftAmt >= maxShift) return { op: 'unsupported', word: u };
    if (opc === 0) return { op: 'and_reg', rd, rn, rm, shiftKind, shiftAmt, is64 };
    if (opc === 1) return { op: 'orr_reg', rd, rn, rm, shiftKind, shiftAmt, is64 };
    if (opc === 2) return { op: 'eor_reg', rd, rn, rm, shiftKind, shiftAmt, is64 };
  }
  // Logical immediate: AND / ORR / EOR (32-bit & 64-bit bitmask immediates)
  if ((u & 0x1f800000) >>> 0 === 0x12000000) {
    const nBit = (u >>> 22) & 1;
    const opc = (u >>> 29) & 3;
    const immr = (u >>> 16) & 0x3f;
    const imms = (u >>> 10) & 0x3f;
    const imm = decodeBitmaskImm(nBit, immr, imms, is64);
    if (imm !== null) {
      if (opc === 0) return { op: 'and_imm', rd, rn, imm, is64 };
      if (opc === 1) return { op: 'orr_imm', rd, rn, imm, is64 };
      if (opc === 2) return { op: 'eor_imm', rd, rn, imm, is64 };
    }
  }
  // UBFM (LSL / LSR immediate, UXTB / UXTH)
  if ((u & 0x7f800000) >>> 0 === 0x53000000) {
    const immr = (u >>> 16) & 0x3f;
    const imms = (u >>> 10) & 0x3f;
    const maxS = is64 ? 63 : 31;
    if (imms === maxS) {
      return { op: 'lsr_imm', rd, rn, shift: immr, is64 };
    }
    if (imms + 1 === immr) {
      return { op: 'lsl_imm', rd, rn, shift: (is64 ? 64 - immr : 32 - immr) & maxS, is64 };
    }
    if (immr === 0 && (imms === 7 || imms === 15 || imms === 31)) {
      const fromBits = (imms + 1) as 8 | 16 | 32;
      return { op: 'extend', rd, rn, fromBits, signed: false, is64 };
    }
  }
  // SBFM (ASR immediate, SXTB / SXTH / SXTW)
  if ((u & 0x7f800000) >>> 0 === 0x13000000) {
    const immr = (u >>> 16) & 0x3f;
    const imms = (u >>> 10) & 0x3f;
    const maxS = is64 ? 63 : 31;
    if (imms === maxS) {
      return { op: 'asr_imm', rd, rn, shift: immr, is64 };
    }
    if (immr === 0 && (imms === 7 || imms === 15 || imms === 31)) {
      const fromBits = (imms + 1) as 8 | 16 | 32;
      return { op: 'extend', rd, rn, fromBits, signed: true, is64 };
    }
  }

  // EXTR (Extract register / ROR immediate): 64-bit 0x93c00000, 32-bit 0x13800000
  if (
    (u & 0xffe00000) >>> 0 === 0x93c00000 ||
    (u & 0xffe00000) >>> 0 === 0x13800000
  ) {
    const lsb = (u >>> 10) & 0x3f;
    if (is64 || lsb < 32) {
      return { op: 'extr', rd, rn, rm, lsb, is64 };
    }
  }

  return { op: 'unsupported', word: u };
}

export function unpackBsdArchive(bytes: Uint8Array): Array<{ name: string; data: Uint8Array }> {
  if (bytes.byteLength < 8) return [];
  const magic = new TextDecoder().decode(bytes.subarray(0, 8));
  if (magic !== '!<arch>\n') return [];
  const decoder = new TextDecoder();
  const out: Array<{ name: string; data: Uint8Array }> = [];
  let pos = 8;
  while (pos + 60 <= bytes.byteLength) {
    const nameField = decoder.decode(bytes.subarray(pos, pos + 16)).trim();
    const size = parseInt(decoder.decode(bytes.subarray(pos + 48, pos + 58)).trim(), 10) || 0;
    let dataStart = pos + 60;
    const dataEnd = Math.min(bytes.byteLength, dataStart + size);
    let name = nameField;
    if (nameField.startsWith('#1/')) {
      const extLen = parseInt(nameField.slice(3), 10) || 0;
      name = decoder.decode(bytes.subarray(dataStart, Math.min(dataEnd, dataStart + extLen))).replace(/\0+$/, '');
      dataStart = Math.min(dataEnd, dataStart + extLen);
    }
    if (!name.startsWith('__.SYMDEF') && dataStart < dataEnd) {
      out.push({ name, data: bytes.subarray(dataStart, dataEnd) });
    }
    pos = dataEnd + (dataEnd % 2);
  }
  return out;
}

export function extractArm64SliceFromFatMachO(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 8) return bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, false) !== FAT_MAGIC_BE) return bytes;
  const nfat = view.getUint32(4, false);
  for (let i = 0; i < nfat; i++) {
    const off = 8 + i * 20;
    if (off + 20 > bytes.byteLength) break;
    const cputype = view.getUint32(off, false);
    const sliceOffset = view.getUint32(off + 8, false);
    const sliceSize = view.getUint32(off + 12, false);
    if (cputype === 0x0100000c && sliceOffset + sliceSize <= bytes.byteLength) {
      return bytes.subarray(sliceOffset, sliceOffset + sliceSize);
    }
  }
  return bytes;
}

const EMBEDDABLE_DATA_SECTIONS = new Set<string>([
  '__cstring',
  '__const',
  '__data',
  '__rodata',
  '__literal4',
  '__literal8',
  '__literal16',
  '__ustring',
]);

export function parseArm64MachO(rawBytes: Uint8Array): ParsedArm64MachO {
  const bytes = extractArm64SliceFromFatMachO(rawBytes);
  if (bytes.byteLength < 32) {
    throw new Error('Mach-O buffer too small');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MH_MAGIC_64) {
    throw new Error(`Expected 64-bit Mach-O magic 0xFEEDFACF, got 0x${view.getUint32(0, true).toString(16)}`);
  }

  const decoder = new TextDecoder();
  const ncmds = view.getUint32(16, true);
  let offset = 32;
  let textBytes: Uint8Array = new Uint8Array(0);
  let textVmAddr = 0;
  let textSectIdx = 0;
  let textReloff = 0;
  let textNreloc = 0;
  let sectCounter = 0;
  let objcClassCount = 0;
  let objcSelRefCount = 0;
  let hasSwiftAbiSections = false;
  let symoff = 0;
  let nsyms = 0;
  let stroff = 0;
  let strsize = 0;
  const dataSections: MachODataSection[] = [];

  for (let i = 0; i < ncmds; i++) {
    if (offset + 8 > bytes.byteLength) break;
    const cmd = view.getUint32(offset, true);
    const cmdsize = view.getUint32(offset + 4, true);
    if (cmdsize < 8 || offset + cmdsize > bytes.byteLength) break;

    if (cmd === LC_SEGMENT_64 && cmdsize >= 72) {
      const nsects = view.getUint32(offset + 64, true);
      let sOff = offset + 72;
      for (let s = 0; s < nsects; s++) {
        if (sOff + 80 > offset + cmdsize) break;
        sectCounter += 1;
        const sectName = decoder.decode(bytes.subarray(sOff, sOff + 16)).replace(/\0+$/, '');
        const segName = decoder.decode(bytes.subarray(sOff + 16, sOff + 32)).replace(/\0+$/, '');
        const addr = Number(view.getBigUint64(sOff + 32, true));
        const size = Number(view.getBigUint64(sOff + 40, true));
        const fileOff = view.getUint32(sOff + 48, true);
        if (sectName === '__text' && fileOff + size <= bytes.byteLength) {
          textBytes = bytes.subarray(fileOff, fileOff + size);
          textVmAddr = addr;
          textSectIdx = sectCounter;
          textReloff = view.getUint32(sOff + 56, true);
          textNreloc = view.getUint32(sOff + 60, true);
        } else if (sectName === '__objc_classlist') {
          objcClassCount += Math.floor(size / 8);
        } else if (sectName === '__objc_selrefs') {
          objcSelRefCount += Math.floor(size / 8);
        } else if (sectName.startsWith('__swift5_')) {
          hasSwiftAbiSections = true;
        }
        if (
          EMBEDDABLE_DATA_SECTIONS.has(sectName) &&
          size > 0 &&
          fileOff > 0 &&
          fileOff + size <= bytes.byteLength
        ) {
          dataSections.push({
            segName,
            sectName,
            sectionIndex: sectCounter,
            vmAddr: addr,
            data: bytes.subarray(fileOff, fileOff + size),
          });
        }
        sOff += 80;
      }
    } else if (cmd === LC_SYMTAB && cmdsize >= 24) {
      symoff = view.getUint32(offset + 8, true);
      nsyms = view.getUint32(offset + 12, true);
      stroff = view.getUint32(offset + 16, true);
      strsize = view.getUint32(offset + 20, true);
    }
    offset += cmdsize;
  }

  const symbols: MachOSymbol[] = [];
  const allSymbols = new Map<number, MachOAllSymbolInfo>();
  const symbolsByName = new Map<string, MachOAllSymbolInfo>();

  if (nsyms > 0 && symoff + nsyms * 16 <= bytes.byteLength && stroff + strsize <= bytes.byteLength) {
    for (let i = 0; i < nsyms; i++) {
      const entry = symoff + i * 16;
      const strx = view.getUint32(entry, true);
      const nType = bytes[entry + 4]!;
      const nSect = bytes[entry + 5]!;
      const nValue = Number(view.getBigUint64(entry + 8, true));
      const sStart = stroff + strx;
      if (sStart < stroff + strsize) {
        let sEnd = sStart;
        while (sEnd < stroff + strsize && bytes[sEnd] !== 0) sEnd += 1;
        const rawName = decoder.decode(bytes.subarray(sStart, sEnd));
        const clean = rawName.startsWith('_') ? rawName.slice(1) : rawName;
        const isDef = (nType & 0xe0) === 0 && (nType & 0x0e) === 0x0e;
        if (clean) {
          const info: MachOAllSymbolInfo = {
            name: clean,
            sectionIndex: nSect,
            value: nValue,
            isExternalDef: isDef,
          };
          allSymbols.set(i, info);
          if (!symbolsByName.has(clean) || isDef) {
            symbolsByName.set(clean, info);
          }
        }
        if (
          nSect === textSectIdx &&
          textSectIdx > 0 &&
          isDef &&
          clean &&
          !clean.startsWith('ltmp') &&
          !clean.startsWith('L') &&
          nValue >= textVmAddr
        ) {
          symbols.push({
            name: clean,
            offsetInText: nValue - textVmAddr,
            sectionIndex: nSect,
          });
        }
      }
    }
  }
  symbols.sort((a, b) => a.offsetInText - b.offsetInText);

  const branchRelocs = new Map<number, string>();
  const textRelocs = new Map<number, MachOTextReloc>();
  const allRelocOffsets = new Set<number>();

  if (textNreloc > 0 && textReloff + textNreloc * 8 <= bytes.byteLength) {
    let pendingAddendAddr = -1;
    let pendingAddendVal = 0;

    for (let r = 0; r < textNreloc; r++) {
      const rOff = textReloff + r * 8;
      const rAddr = view.getInt32(rOff, true);
      const rInfo = view.getUint32(rOff + 4, true);
      const rSymNum = rInfo & 0x00ffffff;
      const rExtern = ((rInfo >>> 27) & 1) !== 0;
      const rType = (rInfo >>> 28) & 0xf;
      if (rAddr < 0) continue;

      if (rType === ARM64_RELOC_ADDEND) {
        pendingAddendAddr = rAddr;
        pendingAddendVal = signExtend(rSymNum, 24);
        continue;
      }

      const addend = pendingAddendAddr === rAddr ? pendingAddendVal : 0;
      pendingAddendAddr = -1;
      pendingAddendVal = 0;

      allRelocOffsets.add(rAddr);
      const symName = rExtern ? allSymbols.get(rSymNum)?.name : undefined;
      textRelocs.set(rAddr, {
        offset: rAddr,
        type: rType,
        extern: rExtern,
        symNum: rSymNum,
        symName,
        addend,
      });

      if (rType === ARM64_RELOC_BRANCH26 && rExtern && symName) {
        branchRelocs.set(rAddr, symName);
      }
    }
  }

  return {
    textBytes,
    textVmAddr,
    symbols,
    allSymbols,
    symbolsByName,
    dataSections,
    branchRelocs,
    textRelocs,
    allRelocOffsets,
    objcClassCount,
    objcSelRefCount,
    hasSwiftAbiSections,
  };
}

// ============================================================================
// Executable Wasm Binary Emitter: Full 64-bit i64 Register File, Multi-Page
// Linear Memory, Active Data Segments, Host Import Thunks & Structured/Loop CFG
// ============================================================================

function pushUleb(out: number[], v: number): void {
  let x = v >>> 0;
  do {
    let b = x & 0x7f;
    x >>>= 7;
    if (x !== 0) b |= 0x80;
    out.push(b);
  } while (x !== 0);
}

function pushSleb(out: number[], v: number): void {
  let x = v | 0;
  while (true) {
    const b = x & 0x7f;
    x >>= 7;
    const done = (x === 0 && (b & 0x40) === 0) || (x === -1 && (b & 0x40) !== 0);
    out.push(done ? b : b | 0x80);
    if (done) break;
  }
}

function pushSleb64(out: number[], v: bigint): void {
  let x = BigInt.asIntN(64, v);
  while (true) {
    const b = Number(x & 0x7fn);
    x >>= 7n;
    const done = (x === 0n && (b & 0x40) === 0) || (x === -1n && (b & 0x40) !== 0);
    out.push(done ? b : b | 0x80);
    if (done) break;
  }
}

function wrapSection(id: number, body: number[]): number[] {
  const out = [id];
  pushUleb(out, body.length);
  out.push(...body);
  return out;
}

// Internal Core Function Local Layout (params 0..3 are i64 x0..x3):
//   0..30  : i64 x0..x30
//   31     : i64 unused xzr slot
//   32     : i64 LOCAL_LHS
//   33     : i64 LOCAL_RHS
//   34     : i64 LOCAL_TMP64_A
//   35     : i64 LOCAL_TMP64_B
//   36     : i64 LOCAL_TMP64_C
//   37     : i32 LOCAL_PC
//   38     : i32 LOCAL_SP
//   39     : i32 LOCAL_TMP32
//   40     : i32 LOCAL_ENTRY_SP
//   41     : i32 LOCAL_FLAGS_IS64
const LOCAL_LHS = 32;
const LOCAL_RHS = 33;
const LOCAL_TMP64_A = 34;
const LOCAL_TMP64_B = 35;
const LOCAL_TMP64_C = 36;
const LOCAL_PC = 37;
const LOCAL_SP = 38;
const LOCAL_TMP32 = 39;
const LOCAL_ENTRY_SP = 40;
const LOCAL_FLAGS_IS64 = 41;

const DATA_SEGMENT_BASE_ADDR = 0x10000; // 64 KiB (leaves 0..64 KiB free for caller scratch buffers)

function emitGetReg64(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0x42, 0x00); // i64.const 0
  } else {
    b.push(0x20);
    pushUleb(b, reg);
  }
}

function emitGetReg32(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0x41, 0x00); // i32.const 0
  } else {
    b.push(0x20);
    pushUleb(b, reg);
    b.push(0xa7); // i32.wrap_i64
  }
}

function emitSetReg64(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0x1a); // drop
  } else {
    b.push(0x21);
    pushUleb(b, reg);
  }
}

function emitSetRegFrom32(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0x1a); // drop i32
  } else {
    b.push(0xad); // i64.extend_i32_u (AArch64 writing Wn zero-extends into Xn)
    b.push(0x21);
    pushUleb(b, reg);
  }
}

function emitGetAddr32(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0x20, LOCAL_SP);
  } else {
    b.push(0x20);
    pushUleb(b, reg);
    b.push(0xa7); // i32.wrap_i64
  }
}

function emitSetAddr32(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0x21, LOCAL_SP);
  } else {
    b.push(0xad); // i64.extend_i32_u
    b.push(0x21);
    pushUleb(b, reg);
  }
}

function emitGetRegOrSp64(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0x20, LOCAL_SP, 0xad); // i64.extend_i32_u(sp)
  } else {
    b.push(0x20);
    pushUleb(b, reg);
  }
}

function emitSetRegOrSp64(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0xa7, 0x21, LOCAL_SP); // sp = i32.wrap_i64
  } else {
    b.push(0x21);
    pushUleb(b, reg);
  }
}

function emitWasmLoad64(b: number[], bytes: 1 | 2 | 4 | 8, signed: boolean): void {
  if (bytes === 1) {
    b.push(signed ? 0x30 : 0x31, 0x00, 0x00); // i64.load8_s / i64.load8_u
  } else if (bytes === 2) {
    b.push(signed ? 0x32 : 0x33, 0x00, 0x00); // i64.load16_s / i64.load16_u
  } else if (bytes === 4) {
    b.push(signed ? 0x34 : 0x35, 0x00, 0x00); // i64.load32_s / i64.load32_u
  } else {
    b.push(0x29, 0x00, 0x00); // i64.load
  }
}

function emitWasmStore64(b: number[], bytes: 1 | 2 | 4 | 8): void {
  if (bytes === 1) {
    b.push(0x3c, 0x00, 0x00); // i64.store8
  } else if (bytes === 2) {
    b.push(0x3d, 0x00, 0x00); // i64.store16
  } else if (bytes === 4) {
    b.push(0x3e, 0x00, 0x00); // i64.store32
  } else {
    b.push(0x37, 0x00, 0x00); // i64.store
  }
}

function isSupportedCondCode(cond: number): boolean {
  const c = cond & 0xf;
  return (
    c === 0x0 ||
    c === 0x1 ||
    c === 0x2 ||
    c === 0x3 ||
    c === 0x8 ||
    c === 0x9 ||
    c === 0xa ||
    c === 0xb ||
    c === 0xc ||
    c === 0xd
  );
}

function emitCondCheck(b: number[], cond: number): void {
  // Branch on LOCAL_FLAGS_IS64 to evaluate exact 64-bit vs 32-bit comparison
  b.push(0x20, LOCAL_FLAGS_IS64);
  b.push(0x04, 0x7f); // if (result i32)
  b.push(0x20, LOCAL_LHS, 0x20, LOCAL_RHS);
  switch (cond & 0xf) {
    case 0x0: b.push(0x51); break; // i64.eq
    case 0x1: b.push(0x52); break; // i64.ne
    case 0x2: b.push(0x5a); break; // i64.ge_u
    case 0x3: b.push(0x54); break; // i64.lt_u
    case 0x8: b.push(0x56); break; // i64.gt_u
    case 0x9: b.push(0x58); break; // i64.le_u
    case 0xa: b.push(0x59); break; // i64.ge_s
    case 0xb: b.push(0x53); break; // i64.lt_s
    case 0xc: b.push(0x55); break; // i64.gt_s
    case 0xd: b.push(0x57); break; // i64.le_s
    default: b.push(0x00); break;
  }
  b.push(0x05); // else (32-bit flags)
  b.push(0x20, LOCAL_LHS, 0xa7, 0x20, LOCAL_RHS, 0xa7);
  switch (cond & 0xf) {
    case 0x0: b.push(0x46); break; // i32.eq
    case 0x1: b.push(0x47); break; // i32.ne
    case 0x2: b.push(0x4f); break; // i32.ge_u
    case 0x3: b.push(0x49); break; // i32.lt_u
    case 0x8: b.push(0x4b); break; // i32.gt_u
    case 0x9: b.push(0x4d); break; // i32.le_u
    case 0xa: b.push(0x4e); break; // i32.ge_s
    case 0xb: b.push(0x48); break; // i32.lt_s
    case 0xc: b.push(0x4a); break; // i32.gt_s
    case 0xd: b.push(0x4c); break; // i32.le_s
    default: b.push(0x00); break;
  }
  b.push(0x0b); // end if
}

function emitSingleInstWasm(
  b: number[],
  inst: DecodedAArch64Inst,
  pc: number,
  useDispatcher: boolean
): void {
  const setNextPc = (nextPc: number) => {
    if (!useDispatcher) return;
    b.push(0x41);
    pushSleb(b, nextPc);
    b.push(0x21, LOCAL_PC);
  };

  const setFlagsMode = (is64: boolean) => {
    b.push(0x41, is64 ? 1 : 0, 0x21, LOCAL_FLAGS_IS64);
  };

  switch (inst.op) {
    case 'nop':
      setNextPc(pc + 1);
      break;
    case 'ret':
      b.push(0x20, LOCAL_ENTRY_SP, 0x24, 0x00);
      emitGetReg64(b, 0);
      b.push(0x0f); // return i64
      break;
    case 'movz':
    case 'movn':
      b.push(0x42);
      pushSleb64(b, inst.imm);
      emitSetReg64(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'movk': {
      emitGetReg64(b, inst.rd);
      const mask = (~(0xffffn << BigInt(inst.shift))) & (inst.is64 ? 0xffffffffffffffffn : 0xffffffffn);
      b.push(0x42);
      pushSleb64(b, mask);
      b.push(0x83); // i64.and
      b.push(0x42);
      pushSleb64(b, BigInt(inst.imm16) << BigInt(inst.shift));
      b.push(0x84); // i64.or
      emitSetReg64(b, inst.rd);
      setNextPc(pc + 1);
      break;
    }
    case 'adrp':
      b.push(0x42);
      pushSleb64(b, BigInt(inst.resolvedPageAddr ?? 0));
      emitSetReg64(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'adr':
      b.push(0x42);
      pushSleb64(b, BigInt(inst.resolvedAddr ?? 0));
      emitSetReg64(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'extend':
      emitGetReg64(b, inst.rn);
      if (inst.signed) {
        if (inst.fromBits === 8) b.push(0xc2); // i64.extend8_s
        else if (inst.fromBits === 16) b.push(0xc3); // i64.extend16_s
        else b.push(0xc4); // i64.extend32_s
        if (!inst.is64) {
          b.push(0xa7, 0xad); // mask to 32-bit
        }
      } else {
        const mask = inst.fromBits === 8 ? 0xffn : inst.fromBits === 16 ? 0xffffn : 0xffffffffn;
        b.push(0x42);
        pushSleb64(b, mask);
        b.push(0x83); // i64.and
      }
      emitSetReg64(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'add_imm':
      if (inst.is64) {
        emitGetRegOrSp64(b, inst.rn);
        if (inst.setFlags) {
          b.push(0x22, LOCAL_LHS);
          setFlagsMode(true);
        }
        b.push(0x42);
        pushSleb64(b, BigInt(inst.imm >>> 0));
        b.push(0x7c); // i64.add
        if (inst.setFlags) {
          emitSetReg64(b, inst.rd);
          b.push(0x42);
          pushSleb64(b, -BigInt(inst.imm >>> 0));
          b.push(0x21, LOCAL_RHS);
        } else {
          emitSetRegOrSp64(b, inst.rd);
        }
      } else {
        emitGetAddr32(b, inst.rn);
        if (inst.setFlags) {
          b.push(0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xad, 0x21, LOCAL_LHS);
          setFlagsMode(false);
        }
        b.push(0x41);
        pushSleb(b, inst.imm);
        b.push(0x6a); // i32.add
        if (inst.setFlags) {
          emitSetRegFrom32(b, inst.rd);
          b.push(0x41);
          pushSleb(b, (-inst.imm) | 0);
          b.push(0xad, 0x21, LOCAL_RHS);
        } else {
          emitSetAddr32(b, inst.rd);
        }
      }
      setNextPc(pc + 1);
      break;
    case 'sub_imm':
      if (inst.is64) {
        emitGetRegOrSp64(b, inst.rn);
        if (inst.setFlags) {
          b.push(0x22, LOCAL_LHS);
          setFlagsMode(true);
        }
        b.push(0x42);
        pushSleb64(b, BigInt(inst.imm >>> 0));
        if (inst.setFlags) b.push(0x22, LOCAL_RHS);
        b.push(0x7d); // i64.sub
        if (inst.setFlags) {
          emitSetReg64(b, inst.rd);
        } else {
          emitSetRegOrSp64(b, inst.rd);
        }
      } else {
        emitGetAddr32(b, inst.rn);
        if (inst.setFlags) {
          b.push(0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xad, 0x21, LOCAL_LHS);
          setFlagsMode(false);
        }
        b.push(0x41);
        pushSleb(b, inst.imm);
        if (inst.setFlags) {
          b.push(0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xad, 0x21, LOCAL_RHS);
        }
        b.push(0x6b); // i32.sub
        if (inst.setFlags) {
          emitSetRegFrom32(b, inst.rd);
        } else {
          emitSetAddr32(b, inst.rd);
        }
      }
      setNextPc(pc + 1);
      break;
    case 'add_reg':
      if (inst.is64) {
        emitGetReg64(b, inst.rn);
        emitGetReg64(b, inst.rm);
        if (inst.shiftAmt > 0) {
          b.push(0x42);
          pushSleb64(b, BigInt(inst.shiftAmt));
          b.push(inst.shiftKind === 0 ? 0x86 : inst.shiftKind === 1 ? 0x88 : 0x87);
        }
        b.push(0x7c); // i64.add
        emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn);
        emitGetReg32(b, inst.rm);
        if (inst.shiftAmt > 0) {
          b.push(0x41);
          pushSleb(b, inst.shiftAmt);
          b.push(inst.shiftKind === 0 ? 0x74 : inst.shiftKind === 1 ? 0x76 : 0x75);
        }
        b.push(0x6a); // i32.add
        emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'sub_reg':
      if (inst.is64) {
        emitGetReg64(b, inst.rn);
        if (inst.setFlags) {
          b.push(0x22, LOCAL_LHS);
          setFlagsMode(true);
        }
        emitGetReg64(b, inst.rm);
        if (inst.shiftAmt > 0) {
          b.push(0x42);
          pushSleb64(b, BigInt(inst.shiftAmt));
          b.push(inst.shiftKind === 0 ? 0x86 : inst.shiftKind === 1 ? 0x88 : 0x87);
        }
        if (inst.setFlags) b.push(0x22, LOCAL_RHS);
        b.push(0x7d); // i64.sub
        emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn);
        if (inst.setFlags) {
          b.push(0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xad, 0x21, LOCAL_LHS);
          setFlagsMode(false);
        }
        emitGetReg32(b, inst.rm);
        if (inst.shiftAmt > 0) {
          b.push(0x41);
          pushSleb(b, inst.shiftAmt);
          b.push(inst.shiftKind === 0 ? 0x74 : inst.shiftKind === 1 ? 0x76 : 0x75);
        }
        if (inst.setFlags) {
          b.push(0x22, LOCAL_TMP32, 0x20, LOCAL_TMP32, 0xad, 0x21, LOCAL_RHS);
        }
        b.push(0x6b); // i32.sub
        emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'add_ext': {
      // Extended register ADD/SUB (e.g. `add x0, x1, w2, sxtw #2` or `sub sp, sp, x8`)
      emitGetRegOrSp64(b, inst.rn);
      if (inst.setFlags) {
        b.push(0x22, LOCAL_LHS);
        setFlagsMode(inst.is64);
      }
      emitGetReg64(b, inst.rm);
      switch (inst.option & 7) {
        case 0: b.push(0x42, 0xff, 0x01, 0x83); break; // UXTB
        case 1: b.push(0x42); pushSleb64(b, 0xffffn); b.push(0x83); break; // UXTH
        case 2: b.push(0xa7, 0xad); break; // UXTW
        case 3: break; // UXTX
        case 4: b.push(0xc2); break; // SXTB
        case 5: b.push(0xc3); break; // SXTH
        case 6: b.push(0xc4); break; // SXTW
        case 7: break; // SXTX
      }
      if (inst.shiftAmt > 0) {
        b.push(0x42);
        pushSleb64(b, BigInt(inst.shiftAmt));
        b.push(0x86); // i64.shl
      }
      if (inst.setFlags) b.push(0x22, LOCAL_RHS);
      b.push(inst.isSub ? 0x7d : 0x7c);
      if (!inst.is64) b.push(0xa7, 0xad);
      if (inst.setFlags) emitSetReg64(b, inst.rd);
      else emitSetRegOrSp64(b, inst.rd);
      setNextPc(pc + 1);
      break;
    }
    case 'madd':
      if (inst.is64) {
        const emitOperand = (reg: number) => {
          emitGetReg64(b, reg);
          if (inst.widenSigned) b.push(0xc4); // i64.extend32_s
          else if (inst.widenUnsigned) b.push(0xa7, 0xad); // zero-extend 32->64
        };
        if (inst.sub && inst.ra !== 31) {
          emitGetReg64(b, inst.ra);
          emitOperand(inst.rn);
          emitOperand(inst.rm);
          b.push(0x7e, 0x7d); // ra - (rn * rm)
        } else {
          emitOperand(inst.rn);
          emitOperand(inst.rm);
          b.push(0x7e); // i64.mul
          if (inst.ra !== 31) {
            emitGetReg64(b, inst.ra);
            b.push(0x7c); // i64.add
          } else if (inst.sub) {
            b.push(0x42, 0x7f, 0x7e); // * -1
          }
        }
        emitSetReg64(b, inst.rd);
      } else {
        if (inst.sub && inst.ra !== 31) {
          emitGetReg32(b, inst.ra);
          emitGetReg32(b, inst.rn);
          emitGetReg32(b, inst.rm);
          b.push(0x6c, 0x6b);
        } else {
          emitGetReg32(b, inst.rn);
          emitGetReg32(b, inst.rm);
          b.push(0x6c);
          if (inst.ra !== 31) {
            emitGetReg32(b, inst.ra);
            b.push(0x6a);
          } else if (inst.sub) {
            b.push(0x41, 0x7f, 0x6c);
          }
        }
        emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'mulh': {
      // Exact 64x64->128-bit high half (UMULH, and SMULH correction for signed)
      // Uses LOCAL_TMP64_A = p01, LOCAL_TMP64_B = p10, LOCAL_TMP64_C = t
      const mask32 = (buf: number[]) => { buf.push(0x42); pushSleb64(buf, 0xffffffffn); buf.push(0x83); };
      const shr32 = (buf: number[]) => { buf.push(0x42, 32, 0x88); }; // i64.shr_u 32
      // p01 = (a & 0xFFFFFFFF) * (b >>> 32)
      emitGetReg64(b, inst.rn); mask32(b);
      emitGetReg64(b, inst.rm); shr32(b);
      b.push(0x7e, 0x21, LOCAL_TMP64_A);
      // p10 = (a >>> 32) * (b & 0xFFFFFFFF)
      emitGetReg64(b, inst.rn); shr32(b);
      emitGetReg64(b, inst.rm); mask32(b);
      b.push(0x7e, 0x21, LOCAL_TMP64_B);
      // t = ((a_lo * b_lo) >>> 32) + (p01 & 0xFFFFFFFF) + (p10 & 0xFFFFFFFF)
      emitGetReg64(b, inst.rn); mask32(b);
      emitGetReg64(b, inst.rm); mask32(b);
      b.push(0x7e); shr32(b);
      b.push(0x20, LOCAL_TMP64_A); mask32(b); b.push(0x7c);
      b.push(0x20, LOCAL_TMP64_B); mask32(b); b.push(0x7c);
      b.push(0x21, LOCAL_TMP64_C);
      // hi = (a_hi * b_hi) + (p01 >>> 32) + (p10 >>> 32) + (t >>> 32)
      emitGetReg64(b, inst.rn); shr32(b);
      emitGetReg64(b, inst.rm); shr32(b);
      b.push(0x7e);
      b.push(0x20, LOCAL_TMP64_A); shr32(b); b.push(0x7c);
      b.push(0x20, LOCAL_TMP64_B); shr32(b); b.push(0x7c);
      b.push(0x20, LOCAL_TMP64_C); shr32(b); b.push(0x7c);
      if (inst.signed) {
        // smulh(a, b) = umulh(a, b) - ((a >> 63) & b) - ((b >> 63) & a)
        emitGetReg64(b, inst.rn); b.push(0x42, 63, 0x87); emitGetReg64(b, inst.rm); b.push(0x83, 0x7d);
        emitGetReg64(b, inst.rm); b.push(0x42, 63, 0x87); emitGetReg64(b, inst.rn); b.push(0x83, 0x7d);
      }
      emitSetReg64(b, inst.rd);
      setNextPc(pc + 1);
      break;
    }
    case 'div':
      if (inst.is64) {
        emitGetReg64(b, inst.rn);
        emitGetReg64(b, inst.rm);
        b.push(inst.signed ? 0x7f : 0x80); // i64.div_s / i64.div_u
        emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn);
        emitGetReg32(b, inst.rm);
        b.push(inst.signed ? 0x6d : 0x6e); // i32.div_s / i32.div_u
        emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'and_reg':
    case 'orr_reg':
    case 'eor_reg': {
      const shAmt = inst.shiftAmt ?? 0;
      const shKind = inst.shiftKind ?? 0;
      if (inst.is64) {
        emitGetReg64(b, inst.rn);
        emitGetReg64(b, inst.rm);
        if (shAmt > 0) {
          b.push(0x42);
          pushSleb64(b, BigInt(shAmt));
          b.push(shKind === 0 ? 0x86 : shKind === 1 ? 0x88 : 0x87);
        }
        b.push(inst.op === 'and_reg' ? 0x83 : inst.op === 'orr_reg' ? 0x84 : 0x85);
        emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn);
        emitGetReg32(b, inst.rm);
        if (shAmt > 0) {
          b.push(0x41);
          pushSleb(b, shAmt);
          b.push(shKind === 0 ? 0x74 : shKind === 1 ? 0x76 : 0x75);
        }
        b.push(inst.op === 'and_reg' ? 0x71 : inst.op === 'orr_reg' ? 0x72 : 0x73);
        emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    }
    case 'and_imm':
      if (inst.is64) {
        emitGetReg64(b, inst.rn); b.push(0x42); pushSleb64(b, inst.imm); b.push(0x83); emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn); b.push(0x41); pushSleb(b, Number(inst.imm & 0xffffffffn) | 0); b.push(0x71); emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'orr_imm':
      if (inst.is64) {
        emitGetReg64(b, inst.rn); b.push(0x42); pushSleb64(b, inst.imm); b.push(0x84); emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn); b.push(0x41); pushSleb(b, Number(inst.imm & 0xffffffffn) | 0); b.push(0x72); emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'eor_imm':
      if (inst.is64) {
        emitGetReg64(b, inst.rn); b.push(0x42); pushSleb64(b, inst.imm); b.push(0x85); emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn); b.push(0x41); pushSleb(b, Number(inst.imm & 0xffffffffn) | 0); b.push(0x73); emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'lsl_imm':
      if (inst.is64) {
        emitGetReg64(b, inst.rn); b.push(0x42); pushSleb64(b, BigInt(inst.shift)); b.push(0x86); emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn); b.push(0x41); pushSleb(b, inst.shift); b.push(0x74); emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'lsr_imm':
      if (inst.is64) {
        emitGetReg64(b, inst.rn); b.push(0x42); pushSleb64(b, BigInt(inst.shift)); b.push(0x88); emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn); b.push(0x41); pushSleb(b, inst.shift); b.push(0x76); emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'asr_imm':
      if (inst.is64) {
        emitGetReg64(b, inst.rn); b.push(0x42); pushSleb64(b, BigInt(inst.shift)); b.push(0x87); emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn); b.push(0x41); pushSleb(b, inst.shift); b.push(0x75); emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'extr':
      if (inst.is64) {
        if (inst.lsb === 0) {
          emitGetReg64(b, inst.rm);
        } else {
          emitGetReg64(b, inst.rn); b.push(0x42); pushSleb64(b, BigInt(64 - inst.lsb)); b.push(0x86);
          emitGetReg64(b, inst.rm); b.push(0x42); pushSleb64(b, BigInt(inst.lsb)); b.push(0x88);
          b.push(0x84); // i64.or
        }
        emitSetReg64(b, inst.rd);
      } else {
        if (inst.lsb === 0) {
          emitGetReg32(b, inst.rm);
        } else {
          emitGetReg32(b, inst.rn); b.push(0x41); pushSleb(b, 32 - inst.lsb); b.push(0x74);
          emitGetReg32(b, inst.rm); b.push(0x41); pushSleb(b, inst.lsb); b.push(0x76);
          b.push(0x72); // i32.or
        }
        emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'csel':
      if (inst.is64) {
        emitGetReg64(b, inst.rn);
        emitGetReg64(b, inst.rm);
        if (inst.inc) { b.push(0x42, 0x01, 0x7c); }
        emitCondCheck(b, inst.cond);
        b.push(0x1b); // select i64
        emitSetReg64(b, inst.rd);
      } else {
        emitGetReg32(b, inst.rn);
        emitGetReg32(b, inst.rm);
        if (inst.inc) { b.push(0x41, 0x01, 0x6a); }
        emitCondCheck(b, inst.cond);
        b.push(0x1b); // select i32
        emitSetRegFrom32(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'b':
      if (inst.tailCallFuncIdx !== undefined) {
        b.push(0x20, LOCAL_SP, 0x24, 0x00);
        if (inst.tailCallIsImport) {
          emitGetReg32(b, 0); emitGetReg32(b, 1); emitGetReg32(b, 2); emitGetReg32(b, 3);
          b.push(0x10);
          pushUleb(b, inst.tailCallFuncIdx);
          b.push(0xad); // i64.extend_i32_u
        } else {
          b.push(0x20, 0, 0x20, 1, 0x20, 2, 0x20, 3);
          b.push(0x10);
          pushUleb(b, inst.tailCallFuncIdx);
        }
        b.push(0x20, LOCAL_ENTRY_SP, 0x24, 0x00);
        b.push(0x0f); // return
      } else {
        setNextPc(pc + inst.offsetInsns);
      }
      break;
    case 'bl':
      if (inst.targetFuncIdx === undefined) {
        b.push(0x00); // unreachable trap
      } else {
        b.push(0x20, LOCAL_SP, 0x24, 0x00);
        if (inst.targetIsImport) {
          emitGetReg32(b, 0); emitGetReg32(b, 1); emitGetReg32(b, 2); emitGetReg32(b, 3);
          b.push(0x10);
          pushUleb(b, inst.targetFuncIdx);
          b.push(0xad, 0x21, 0); // x0 = i64.extend_i32_u(ret)
        } else {
          b.push(0x20, 0, 0x20, 1, 0x20, 2, 0x20, 3);
          b.push(0x10);
          pushUleb(b, inst.targetFuncIdx);
          b.push(0x21, 0); // x0 = ret
        }
        b.push(0x20, LOCAL_SP, 0x24, 0x00);
        setNextPc(pc + 1);
      }
      break;
    case 'ldr_imm':
      if (inst.mode === 'offset') {
        emitGetAddr32(b, inst.rn);
        if (inst.offset !== 0) {
          b.push(0x41);
          pushSleb(b, inst.offset);
          b.push(0x6a);
        }
        emitWasmLoad64(b, inst.bytes, inst.signed);
        emitSetReg64(b, inst.rt);
      } else if (inst.mode === 'pre') {
        emitGetAddr32(b, inst.rn);
        b.push(0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a, 0x22, LOCAL_TMP32);
        emitSetAddr32(b, inst.rn);
        b.push(0x20, LOCAL_TMP32);
        emitWasmLoad64(b, inst.bytes, inst.signed);
        emitSetReg64(b, inst.rt);
      } else {
        emitGetAddr32(b, inst.rn);
        b.push(0x22, LOCAL_TMP32);
        emitWasmLoad64(b, inst.bytes, inst.signed);
        emitSetReg64(b, inst.rt);
        b.push(0x20, LOCAL_TMP32, 0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a);
        emitSetAddr32(b, inst.rn);
      }
      setNextPc(pc + 1);
      break;
    case 'str_imm':
      if (inst.mode === 'offset') {
        emitGetAddr32(b, inst.rn);
        if (inst.offset !== 0) {
          b.push(0x41);
          pushSleb(b, inst.offset);
          b.push(0x6a);
        }
        emitGetReg64(b, inst.rt);
        emitWasmStore64(b, inst.bytes);
      } else if (inst.mode === 'pre') {
        emitGetAddr32(b, inst.rn);
        b.push(0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a, 0x22, LOCAL_TMP32);
        emitSetAddr32(b, inst.rn);
        b.push(0x20, LOCAL_TMP32);
        emitGetReg64(b, inst.rt);
        emitWasmStore64(b, inst.bytes);
      } else {
        emitGetAddr32(b, inst.rn);
        b.push(0x22, LOCAL_TMP32);
        emitGetReg64(b, inst.rt);
        emitWasmStore64(b, inst.bytes);
        b.push(0x20, LOCAL_TMP32, 0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a);
        emitSetAddr32(b, inst.rn);
      }
      setNextPc(pc + 1);
      break;
    case 'ldr_reg':
      emitGetAddr32(b, inst.rn);
      emitGetReg32(b, inst.rm);
      if (inst.shift > 0) {
        b.push(0x41);
        pushSleb(b, inst.shift);
        b.push(0x74);
      }
      b.push(0x6a);
      emitWasmLoad64(b, inst.bytes, inst.signed);
      emitSetReg64(b, inst.rt);
      setNextPc(pc + 1);
      break;
    case 'str_reg':
      emitGetAddr32(b, inst.rn);
      emitGetReg32(b, inst.rm);
      if (inst.shift > 0) {
        b.push(0x41);
        pushSleb(b, inst.shift);
        b.push(0x74);
      }
      b.push(0x6a);
      emitGetReg64(b, inst.rt);
      emitWasmStore64(b, inst.bytes);
      setNextPc(pc + 1);
      break;
    case 'ldp':
      if (inst.mode === 'offset') {
        emitGetAddr32(b, inst.rn);
        if (inst.offset !== 0) {
          b.push(0x41);
          pushSleb(b, inst.offset);
          b.push(0x6a);
        }
        b.push(0x21, LOCAL_TMP32);
      } else if (inst.mode === 'pre') {
        emitGetAddr32(b, inst.rn);
        b.push(0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a, 0x22, LOCAL_TMP32);
        emitSetAddr32(b, inst.rn);
      } else {
        emitGetAddr32(b, inst.rn);
        b.push(0x21, LOCAL_TMP32);
      }
      b.push(0x20, LOCAL_TMP32);
      emitWasmLoad64(b, inst.stride, false);
      emitSetReg64(b, inst.rt);
      b.push(0x20, LOCAL_TMP32, 0x41);
      pushSleb(b, inst.stride);
      b.push(0x6a);
      emitWasmLoad64(b, inst.stride, false);
      emitSetReg64(b, inst.rt2);
      if (inst.mode === 'post') {
        b.push(0x20, LOCAL_TMP32, 0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a);
        emitSetAddr32(b, inst.rn);
      }
      setNextPc(pc + 1);
      break;
    case 'stp':
      if (inst.mode === 'offset') {
        emitGetAddr32(b, inst.rn);
        if (inst.offset !== 0) {
          b.push(0x41);
          pushSleb(b, inst.offset);
          b.push(0x6a);
        }
        b.push(0x21, LOCAL_TMP32);
      } else if (inst.mode === 'pre') {
        emitGetAddr32(b, inst.rn);
        b.push(0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a, 0x22, LOCAL_TMP32);
        emitSetAddr32(b, inst.rn);
      } else {
        emitGetAddr32(b, inst.rn);
        b.push(0x21, LOCAL_TMP32);
      }
      b.push(0x20, LOCAL_TMP32);
      emitGetReg64(b, inst.rt);
      emitWasmStore64(b, inst.stride);
      b.push(0x20, LOCAL_TMP32, 0x41);
      pushSleb(b, inst.stride);
      b.push(0x6a);
      emitGetReg64(b, inst.rt2);
      emitWasmStore64(b, inst.stride);
      if (inst.mode === 'post') {
        b.push(0x20, LOCAL_TMP32, 0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a);
        emitSetAddr32(b, inst.rn);
      }
      setNextPc(pc + 1);
      break;
    case 'b_cond':
      b.push(0x41); pushSleb(b, pc + inst.offsetInsns);
      b.push(0x41); pushSleb(b, pc + 1);
      emitCondCheck(b, inst.cond);
      b.push(0x1b);
      b.push(0x21, LOCAL_PC);
      break;
    case 'cbz':
      b.push(0x41); pushSleb(b, pc + inst.offsetInsns);
      b.push(0x41); pushSleb(b, pc + 1);
      if (inst.is64) {
        emitGetReg64(b, inst.rt);
        if (inst.nonZero) { b.push(0x42, 0x00, 0x52); } else { b.push(0x50); }
      } else {
        emitGetReg32(b, inst.rt);
        if (inst.nonZero) { b.push(0x41, 0x00, 0x47); } else { b.push(0x45); }
      }
      b.push(0x1b);
      b.push(0x21, LOCAL_PC);
      break;
    case 'tbz':
      b.push(0x41); pushSleb(b, pc + inst.offsetInsns);
      b.push(0x41); pushSleb(b, pc + 1);
      emitGetReg64(b, inst.rt);
      b.push(0x42); pushSleb64(b, 1n << BigInt(inst.bit));
      b.push(0x83); // i64.and
      if (inst.nonZero) { b.push(0x42, 0x00, 0x52); } else { b.push(0x50); }
      b.push(0x1b);
      b.push(0x21, LOCAL_PC);
      break;
    case 'unsupported':
      b.push(0x00);
      break;
  }
}

interface EmittedDataSegment {
  readonly wasmAddr: number;
  readonly bytes: Uint8Array;
}

function functionNeedsPcDispatcher(insts: readonly DecodedAArch64Inst[]): boolean {
  for (const inst of insts) {
    if (
      inst.op === 'b_cond' ||
      inst.op === 'cbz' ||
      inst.op === 'tbz' ||
      (inst.op === 'b' && inst.tailCallFuncIdx === undefined)
    ) {
      return true;
    }
  }
  return false;
}

function buildLiftedWasmBinary(
  funcs: Array<{ name: string; insts: DecodedAArch64Inst[]; trapOnly?: boolean }>,
  importNames: readonly string[],
  dataSegments: readonly EmittedDataSegment[],
  memoryPages: number
): Uint8Array {
  const wasm: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  const enc = new TextEncoder();
  const numImports = importNames.length;
  const numFuncs = funcs.length;
  const initialStackPointer = memoryPages * 65536 - 16;

  // Section 1 (Type):
  //   type 0: (i64, i64, i64, i64) -> i64   (core lifted functions + *_i64 exports)
  //   type 1: (i32, i32, i32, i32) -> i32   (JS-compatible exports + env.* host imports)
  wasm.push(
    ...wrapSection(1, [
      2,
      0x60, 4, 0x7e, 0x7e, 0x7e, 0x7e, 1, 0x7e,
      0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
    ])
  );

  // Section 2 (Import): external host thunks from "env" (indices 0 .. numImports - 1)
  if (numImports > 0) {
    const impSec: number[] = [];
    pushUleb(impSec, numImports);
    const modBytes = enc.encode('env');
    for (const impName of importNames) {
      const nb = enc.encode(impName);
      pushUleb(impSec, modBytes.length);
      impSec.push(...modBytes);
      pushUleb(impSec, nb.length);
      impSec.push(...nb);
      impSec.push(0x00, 0x01); // func, type 1: (i32,i32,i32,i32)->i32
    }
    wasm.push(...wrapSection(2, impSec));
  }

  // Section 3 (Function):
  //   [numImports .. numImports + numFuncs - 1]        : type 0 (i64 core)
  //   [numImports + numFuncs .. numImports + 2*numFuncs - 1] : type 1 (i32 wrapper)
  const fnSec: number[] = [];
  pushUleb(fnSec, numFuncs * 2);
  for (let i = 0; i < numFuncs; i++) fnSec.push(0);
  for (let i = 0; i < numFuncs; i++) fnSec.push(1);
  wasm.push(...wrapSection(3, fnSec));

  // Section 5 (Memory): multi-page linear memory (initial = memoryPages)
  const memSec: number[] = [1, 0x00];
  pushUleb(memSec, memoryPages);
  wasm.push(...wrapSection(5, memSec));

  // Section 6 (Global): mutable i32 stack pointer (global 0) initialized to top of memory
  const globalSec: number[] = [1, 0x7f, 0x01, 0x41];
  pushSleb(globalSec, initialStackPointer);
  globalSec.push(0x0b);
  wasm.push(...wrapSection(6, globalSec));

  // Section 7 (Export): memory + <name> (i32 wrapper) + <name>_i64 (i64 core)
  const expSec: number[] = [];
  pushUleb(expSec, 1 + numFuncs * 2);
  expSec.push(6, ...enc.encode('memory'), 0x02, 0);
  funcs.forEach((f, idx) => {
    const coreIdx = numImports + idx;
    const wrapIdx = numImports + numFuncs + idx;
    const nb = enc.encode(f.name);
    pushUleb(expSec, nb.length);
    expSec.push(...nb, 0x00);
    pushUleb(expSec, wrapIdx);

    const nb64 = enc.encode(`${f.name}_i64`);
    pushUleb(expSec, nb64.length);
    expSec.push(...nb64, 0x00);
    pushUleb(expSec, coreIdx);
  });
  wasm.push(...wrapSection(7, expSec));

  // Section 10 (Code): core i64 bodies + thin i32 wrappers
  const codeSec: number[] = [];
  pushUleb(codeSec, numFuncs * 2);

  // Core i64 bodies
  for (const f of funcs) {
    const body: number[] = [];
    if (f.trapOnly) {
      body.push(0); // 0 local groups
      body.push(0x00, 0x0b); // unreachable; end
    } else {
      // 2 local groups: 33 i64 locals (4..36) + 5 i32 locals (37..41)
      body.push(2);
      pushUleb(body, 33);
      body.push(0x7e); // i64
      pushUleb(body, 5);
      body.push(0x7f); // i32

      // entry_sp = sp = global[0]
      body.push(0x23, 0x00, 0x22, LOCAL_ENTRY_SP, 0x21, LOCAL_SP);

      const useDispatcher = functionNeedsPcDispatcher(f.insts);
      if (!useDispatcher) {
        // Structured straight-line execution (zero loop/PC overhead for branchless functions)
        for (let pc = 0; pc < f.insts.length; pc++) {
          emitSingleInstWasm(body, f.insts[pc]!, pc, false);
        }
      } else {
        // General PC state-machine loop for arbitrary conditional branches & loops
        body.push(0x41, 0, 0x21, LOCAL_PC);
        body.push(0x03, 0x40); // loop
        for (let pc = 0; pc < f.insts.length; pc++) {
          body.push(0x20, LOCAL_PC, 0x41);
          pushSleb(body, pc);
          body.push(0x46); // i32.eq
          body.push(0x04, 0x40); // if
          emitSingleInstWasm(body, f.insts[pc]!, pc, true);
          body.push(0x0c, 1); // br 1 (continue loop)
          body.push(0x0b); // end if
        }
        body.push(0x0b); // end loop
      }

      body.push(0x20, LOCAL_ENTRY_SP, 0x24, 0x00);
      emitGetReg64(body, 0);
      body.push(0x0b); // end func
    }
    pushUleb(codeSec, body.length);
    codeSec.push(...body);
  }

  // Thin i32 wrapper bodies calling core i64 functions
  for (let i = 0; i < numFuncs; i++) {
    const f = funcs[i]!;
    const coreIdx = numImports + i;
    const body: number[] = [0]; // 0 local groups
    if (f.trapOnly) {
      body.push(0x00, 0x0b);
    } else {
      body.push(0x20, 0, 0xac); // i64.extend_i32_s(p0)
      body.push(0x20, 1, 0xac); // i64.extend_i32_s(p1)
      body.push(0x20, 2, 0xac); // i64.extend_i32_s(p2)
      body.push(0x20, 3, 0xac); // i64.extend_i32_s(p3)
      body.push(0x10);
      pushUleb(body, coreIdx);
      body.push(0xa7); // i32.wrap_i64
      body.push(0x0b);
    }
    pushUleb(codeSec, body.length);
    codeSec.push(...body);
  }
  wasm.push(...wrapSection(10, codeSec));

  // Section 11 (Data): active linear memory data segments for embedded Mach-O sections
  if (dataSegments.length > 0) {
    const dataSec: number[] = [];
    pushUleb(dataSec, dataSegments.length);
    for (const seg of dataSegments) {
      dataSec.push(0x00); // active segment, memory 0
      dataSec.push(0x41); // i32.const wasmAddr
      pushSleb(dataSec, seg.wasmAddr);
      dataSec.push(0x0b); // end offset expr
      pushUleb(dataSec, seg.bytes.byteLength);
      for (let i = 0; i < seg.bytes.byteLength; i++) {
        dataSec.push(seg.bytes[i]!);
      }
    }
    wasm.push(...wrapSection(11, dataSec));
  }

  return new Uint8Array(wasm);
}

/**
 * Provides default WebAssembly `"env"` host import implementations (`malloc`,
 * `calloc`, `realloc`, `free`, `memcpy`, `memmove`, `memset`, `strlen`, `strcmp`,
 * `objc_msgSend`) backed by the lifted module's linear `WebAssembly.Memory`.
 */
export function createArm64HostImports(
  getMemory: () => WebAssembly.Memory,
  overrides: Record<string, (...args: number[]) => number> = {}
): { env: Record<string, (...args: number[]) => number> } {
  let heapCursor = 0x28000; // 160 KiB bump allocator base (above data segments, below stack)
  const allocations = new Map<number, number>();

  const env: Record<string, (...args: number[]) => number> = {
    malloc: (size: number) => {
      const aligned = (Math.max(1, size >>> 0) + 15) & ~15;
      const ptr = heapCursor;
      heapCursor += aligned;
      allocations.set(ptr, aligned);
      return ptr >>> 0;
    },
    calloc: (count: number, size: number) => {
      const total = Math.max(1, (count >>> 0) * (size >>> 0));
      const ptr = env.malloc!(total, 0, 0, 0);
      new Uint8Array(getMemory().buffer, ptr, total).fill(0);
      return ptr;
    },
    realloc: (oldPtr: number, newSize: number) => {
      const ptr = env.malloc!(newSize, 0, 0, 0);
      if (oldPtr) {
        const oldSz = allocations.get(oldPtr >>> 0) ?? 0;
        const copyLen = Math.min(oldSz, newSize >>> 0);
        if (copyLen > 0) {
          const u8 = new Uint8Array(getMemory().buffer);
          u8.copyWithin(ptr, oldPtr >>> 0, (oldPtr >>> 0) + copyLen);
        }
      }
      return ptr;
    },
    free: (ptr: number) => {
      allocations.delete(ptr >>> 0);
      return 0;
    },
    memcpy: (dst: number, src: number, n: number) => {
      const u8 = new Uint8Array(getMemory().buffer);
      const len = n >>> 0;
      u8.set(u8.subarray(src >>> 0, (src >>> 0) + len), dst >>> 0);
      return dst >>> 0;
    },
    memmove: (dst: number, src: number, n: number) => {
      const u8 = new Uint8Array(getMemory().buffer);
      u8.copyWithin(dst >>> 0, src >>> 0, (src >>> 0) + (n >>> 0));
      return dst >>> 0;
    },
    memset: (dst: number, val: number, n: number) => {
      new Uint8Array(getMemory().buffer, dst >>> 0, n >>> 0).fill(val & 0xff);
      return dst >>> 0;
    },
    strlen: (ptr: number) => {
      const u8 = new Uint8Array(getMemory().buffer);
      let p = ptr >>> 0;
      let len = 0;
      while (p + len < u8.byteLength && u8[p + len] !== 0) len += 1;
      return len;
    },
    strcmp: (a: number, b: number) => {
      const u8 = new Uint8Array(getMemory().buffer);
      let pa = a >>> 0;
      let pb = b >>> 0;
      while (pa < u8.byteLength && pb < u8.byteLength) {
        const ca = u8[pa++]!;
        const cb = u8[pb++]!;
        if (ca !== cb) return ca - cb;
        if (ca === 0) return 0;
      }
      return 0;
    },
    strncmp: (a: number, b: number, n: number) => {
      const u8 = new Uint8Array(getMemory().buffer);
      let pa = a >>> 0;
      let pb = b >>> 0;
      for (let i = 0; i < (n >>> 0); i++) {
        const ca = u8[pa++] ?? 0;
        const cb = u8[pb++] ?? 0;
        if (ca !== cb) return ca - cb;
        if (ca === 0) return 0;
      }
      return 0;
    },
    objc_msgSend: (selfPtr: number, _selPtr: number, arg0: number, _arg1: number) => {
      return (selfPtr ^ arg0) | 0;
    },
    objc_retain: (obj: number) => obj >>> 0,
    objc_release: () => 0,
    objc_alloc: () => env.malloc!(64, 0, 0, 0),
    objc_alloc_init: () => env.malloc!(64, 0, 0, 0),
    objc_autoreleaseReturnValue: (obj: number) => obj >>> 0,
    objc_retainAutoreleasedReturnValue: (obj: number) => obj >>> 0,
    ...overrides,
  };

  return { env };
}

export function generateSwiftInterfaceStandIn(frameworkName: string, symbols: readonly string[]): string {
  const lines = [
    `// Auto-generated OpenPeach stand-in trap stubs for closed-source XCFramework "${frameworkName}"`,
    ...symbols.map(
      (sym) =>
        `public func ${sym}() -> Never { fatalError("OpenPeach: closed-source symbol ${frameworkName}.${sym} requires ARM64 instruction or Swift ABI support") }`
    ),
  ];
  return `${lines.join('\n')}\n`;
}

export function liftArm64BinaryToWasm(
  bytes: Uint8Array,
  options: Arm64LiftOptions = {}
): Arm64LiftResult {
  const frameworkName = options.frameworkName ?? 'ClosedFramework';
  const allowedHostImports = new Set<string>([
    ...STANDARD_HOST_THUNKS,
    ...(options.hostImports ?? []),
  ]);

  const archiveMembers = unpackBsdArchive(bytes);
  const objects = archiveMembers.length > 0 ? archiveMembers.map((m) => m.data) : [bytes];

  interface CandidateFunc {
    readonly exportName: string;
    readonly rawSymbolName: string;
    readonly localFuncIdx: number;
    readonly objIdx: number;
    readonly startOffsetInText: number;
    readonly insts: DecodedAArch64Inst[];
    readonly words: number[];
    readonly hasSwiftAbiSections: boolean;
  }

  const parsedObjects: ParsedArm64MachO[] = [];
  const candidates: CandidateFunc[] = [];
  const usedExportNames = new Set<string>(['memory']);
  const nameToLocalFuncIdx = new Map<string, number>();
  const objNameToLocalFuncIdx: Array<Map<string, number>> = [];
  const objOffsetToLocalFuncIdx: Array<Map<number, number>> = [];
  const objSectionBaseWasmAddr: Array<Map<number, { vmAddr: number; wasmAddr: number; size: number }>> = [];
  const dataSegments: EmittedDataSegment[] = [];
  let nextDataWasmAddr = DATA_SEGMENT_BASE_ADDR;
  let objcClassCount = 0;
  let objcSelRefCount = 0;

  // Pass 1: parse Mach-O objects, lay out embedded data sections at 4 KiB page boundaries, decode text
  for (let objIdx = 0; objIdx < objects.length; objIdx++) {
    const parsed = parseArm64MachO(objects[objIdx]!);
    parsedObjects.push(parsed);
    const localNameMap = new Map<string, number>();
    const offsetMap = new Map<number, number>();
    const sectAddrMap = new Map<number, { vmAddr: number; wasmAddr: number; size: number }>();
    objNameToLocalFuncIdx.push(localNameMap);
    objOffsetToLocalFuncIdx.push(offsetMap);
    objSectionBaseWasmAddr.push(sectAddrMap);
    objcClassCount += parsed.objcClassCount;
    objcSelRefCount += parsed.objcSelRefCount;

    for (const ds of parsed.dataSections) {
      const wasmAddr = nextDataWasmAddr;
      dataSegments.push({ wasmAddr, bytes: ds.data });
      sectAddrMap.set(ds.sectionIndex, { vmAddr: ds.vmAddr, wasmAddr, size: ds.data.byteLength });
      nextDataWasmAddr = (wasmAddr + ds.data.byteLength + 4095) & ~4095;
    }

    const view = new DataView(
      parsed.textBytes.buffer,
      parsed.textBytes.byteOffset,
      parsed.textBytes.byteLength
    );

    for (let i = 0; i < parsed.symbols.length; i++) {
      const sym = parsed.symbols[i]!;
      const start = sym.offsetInText;
      let nextOffset = parsed.textBytes.byteLength;
      for (let j = i + 1; j < parsed.symbols.length; j++) {
        if (parsed.symbols[j]!.offsetInText > start) {
          nextOffset = parsed.symbols[j]!.offsetInText;
          break;
        }
      }
      const end = Math.min(parsed.textBytes.byteLength, nextOffset);
      if (start >= end || (end - start) % 4 !== 0) continue;

      let exportName = sym.name;
      if (usedExportNames.has(exportName)) {
        let suffix = 2;
        while (usedExportNames.has(`${exportName}_${suffix}`)) suffix += 1;
        exportName = `${exportName}_${suffix}`;
      }
      usedExportNames.add(exportName);

      const localFuncIdx = candidates.length;
      if (!localNameMap.has(sym.name)) localNameMap.set(sym.name, localFuncIdx);
      if (!nameToLocalFuncIdx.has(sym.name)) nameToLocalFuncIdx.set(sym.name, localFuncIdx);
      nameToLocalFuncIdx.set(exportName, localFuncIdx);
      offsetMap.set(start, localFuncIdx);

      const insts: DecodedAArch64Inst[] = [];
      const words: number[] = [];
      for (let p = start; p + 4 <= end; p += 4) {
        const word = view.getUint32(p, true);
        words.push(word);
        insts.push(decodeAArch64Instruction(word));
      }

      candidates.push({
        exportName,
        rawSymbolName: sym.name,
        localFuncIdx,
        objIdx,
        startOffsetInText: start,
        insts,
        words,
        hasSwiftAbiSections: parsed.hasSwiftAbiSections,
      });
    }
  }

  // Helper to resolve a Mach-O PAGE21 / PAGEOFF12 relocation to a Wasm linear memory address
  const resolveRelocDataAddr = (objIdx: number, reloc: MachOTextReloc): number | undefined => {
    const parsed = parsedObjects[objIdx]!;
    const sectMap = objSectionBaseWasmAddr[objIdx]!;
    if (reloc.extern) {
      const sym = parsed.allSymbols.get(reloc.symNum);
      if (sym && sym.sectionIndex > 0) {
        const sec = sectMap.get(sym.sectionIndex);
        if (sec) {
          return sec.wasmAddr + (sym.value - sec.vmAddr) + reloc.addend;
        }
      }
      if (sym) {
        // Cross-object data symbol lookup in BSD archives
        for (let oi = 0; oi < parsedObjects.length; oi++) {
          const otherSym = parsedObjects[oi]!.symbolsByName.get(sym.name);
          if (otherSym && otherSym.isExternalDef && otherSym.sectionIndex > 0) {
            const otherSec = objSectionBaseWasmAddr[oi]!.get(otherSym.sectionIndex);
            if (otherSec) {
              return otherSec.wasmAddr + (otherSym.value - otherSec.vmAddr) + reloc.addend;
            }
          }
        }
      }
    } else {
      // Section-local relocation: symNum is 1-based section index
      const sec = sectMap.get(reloc.symNum);
      if (sec) {
        return sec.wasmAddr + reloc.addend;
      }
    }
    return undefined;
  };

  // Pre-collect required external host imports so import function indices [0..numImports-1] are fixed first
  const importNames: string[] = [];
  const importNameToIdx = new Map<string, number>();
  const ensureHostImport = (symName: string): number | undefined => {
    if (!allowedHostImports.has(symName)) return undefined;
    const existing = importNameToIdx.get(symName);
    if (existing !== undefined) return existing;
    const idx = importNames.length;
    importNames.push(symName);
    importNameToIdx.set(symName, idx);
    return idx;
  };

  // Discover all needed host imports across candidate BL/B relocations
  for (const cand of candidates) {
    const parsed = parsedObjects[cand.objIdx]!;
    const localNameMap = objNameToLocalFuncIdx[cand.objIdx]!;
    for (let k = 0; k < cand.insts.length; k++) {
      const decoded = cand.insts[k]!;
      if (decoded.op !== 'bl' && decoded.op !== 'b') continue;
      const instByteOffset = cand.startOffsetInText + k * 4;
      const relocSym = parsed.branchRelocs.get(instByteOffset);
      if (relocSym && !localNameMap.has(relocSym) && !nameToLocalFuncIdx.has(relocSym)) {
        ensureHostImport(relocSym);
      }
    }
  }

  const numImports = importNames.length;

  // Pass 2: resolve BL/B targets, ADRP/ADD data relocations, and validate branch bounds
  const allFuncs: Array<{ name: string; insts: DecodedAArch64Inst[]; trapOnly?: boolean }> = [];
  const liftedSymbols: string[] = [];
  const fallbackSymbols: Array<{ name: string; reason: string }> = [];

  for (const cand of candidates) {
    const parsed = parsedObjects[cand.objIdx]!;
    const localNameMap = objNameToLocalFuncIdx[cand.objIdx]!;
    const offsetMap = objOffsetToLocalFuncIdx[cand.objIdx]!;
    const sectMap = objSectionBaseWasmAddr[cand.objIdx]!;
    const resolveLocalFunc = (symName: string): number | undefined =>
      localNameMap.get(symName) ?? nameToLocalFuncIdx.get(symName);
    let badReason: string | null = null;

    for (let k = 0; k < cand.insts.length; k++) {
      const decoded = cand.insts[k]!;
      const word = cand.words[k]!;
      const instByteOffset = cand.startOffsetInText + k * 4;
      const reloc = parsed.textRelocs.get(instByteOffset);
      const hasAnyReloc = parsed.allRelocOffsets.has(instByteOffset);
      const relocSym = parsed.branchRelocs.get(instByteOffset);

      if (decoded.op === 'bl') {
        let localTarget: number | undefined;
        let importTarget: number | undefined;
        if (relocSym !== undefined) {
          localTarget = resolveLocalFunc(relocSym);
          if (localTarget === undefined) {
            importTarget = importNameToIdx.get(relocSym);
          }
        } else if (!hasAnyReloc) {
          const targetByteOffset = instByteOffset + decoded.offsetInsns * 4;
          localTarget = offsetMap.get(targetByteOffset);
        }
        if (localTarget !== undefined) {
          decoded.targetFuncIdx = numImports + localTarget;
          decoded.targetIsImport = false;
        } else if (importTarget !== undefined) {
          decoded.targetFuncIdx = importTarget;
          decoded.targetIsImport = true;
        } else if (badReason === null) {
          badReason = relocSym
            ? `Unresolved BL target symbol ${relocSym}`
            : hasAnyReloc
              ? `Unresolved BL Mach-O relocation at 0x${instByteOffset.toString(16)}`
              : `Unresolved BL target offset 0x${(instByteOffset + decoded.offsetInsns * 4).toString(16)}`;
        }
      } else if (decoded.op === 'b') {
        if (relocSym !== undefined) {
          const localTarget = resolveLocalFunc(relocSym);
          const importTarget = localTarget === undefined ? importNameToIdx.get(relocSym) : undefined;
          if (localTarget !== undefined) {
            decoded.tailCallFuncIdx = numImports + localTarget;
            decoded.tailCallIsImport = false;
          } else if (importTarget !== undefined) {
            decoded.tailCallFuncIdx = importTarget;
            decoded.tailCallIsImport = true;
          } else if (badReason === null) {
            badReason = `Unresolved B tail-call target symbol ${relocSym}`;
          }
        } else if (hasAnyReloc) {
          if (badReason === null) {
            badReason = `Unresolved B Mach-O relocation at 0x${instByteOffset.toString(16)}`;
          }
        } else {
          const targetPc = k + decoded.offsetInsns;
          if (targetPc < 0 || targetPc >= cand.insts.length) {
            const targetByteOffset = instByteOffset + decoded.offsetInsns * 4;
            const localTarget = offsetMap.get(targetByteOffset);
            if (localTarget !== undefined) {
              decoded.tailCallFuncIdx = numImports + localTarget;
              decoded.tailCallIsImport = false;
            } else if (badReason === null) {
              badReason = `Unresolved out-of-function B target offset 0x${targetByteOffset.toString(16)}`;
            }
          }
        }
      } else if (decoded.op === 'adrp') {
        if (reloc && reloc.type === ARM64_RELOC_PAGE21) {
          const addr = resolveRelocDataAddr(cand.objIdx, reloc);
          if (addr !== undefined) {
            decoded.resolvedPageAddr = addr & ~0xfff;
          } else if (badReason === null) {
            badReason = `Unresolved ADRP PAGE21 relocation at 0x${instByteOffset.toString(16)}`;
          }
        } else if (!hasAnyReloc) {
          const pcVa = parsed.textVmAddr + instByteOffset;
          const targetPageVa = (pcVa & ~0xfff) + decoded.immPageOffset;
          let matched: number | undefined;
          for (const sec of sectMap.values()) {
            const secPageStart = sec.vmAddr & ~0xfff;
            const secPageEnd = (sec.vmAddr + sec.size + 4095) & ~0xfff;
            if (targetPageVa >= secPageStart && targetPageVa < secPageEnd) {
              matched = (sec.wasmAddr + (targetPageVa - secPageStart)) & ~0xfff;
              break;
            }
          }
          if (matched !== undefined) {
            decoded.resolvedPageAddr = matched;
          } else if (badReason === null) {
            badReason = `Unresolved ADRP target page 0x${targetPageVa.toString(16)}`;
          }
        } else if (badReason === null) {
          badReason = `Unhandled relocation on ADRP at 0x${instByteOffset.toString(16)}`;
        }
      } else if (decoded.op === 'adr') {
        const targetVa = parsed.textVmAddr + instByteOffset + decoded.byteOffset;
        let matched: number | undefined;
        for (const sec of sectMap.values()) {
          if (targetVa >= sec.vmAddr && targetVa < sec.vmAddr + sec.size) {
            matched = sec.wasmAddr + (targetVa - sec.vmAddr);
            break;
          }
        }
        if (matched !== undefined) {
          decoded.resolvedAddr = matched;
        } else if (badReason === null) {
          badReason = `Unresolved ADR target 0x${targetVa.toString(16)}`;
        }
      } else if (reloc && reloc.type === ARM64_RELOC_PAGEOFF12) {
        const addr = resolveRelocDataAddr(cand.objIdx, reloc);
        if (addr !== undefined && decoded.op === 'add_imm') {
          decoded.imm = addr & 0xfff;
        } else if (addr !== undefined && (decoded.op === 'ldr_imm' || decoded.op === 'str_imm')) {
          decoded.offset = addr & 0xfff;
        } else if (badReason === null) {
          badReason = `Unresolved PAGEOFF12 relocation on ${decoded.op} at 0x${instByteOffset.toString(16)}`;
        }
      } else if (hasAnyReloc) {
        if (badReason === null) {
          badReason = `Unhandled Mach-O relocation on ${decoded.op} at 0x${instByteOffset.toString(16)}`;
        }
      } else if (decoded.op === 'b_cond' || decoded.op === 'cbz' || decoded.op === 'tbz') {
        if (decoded.op === 'b_cond' && !isSupportedCondCode(decoded.cond)) {
          if (badReason === null) {
            badReason = `Unsupported AArch64 opcode 0x${word.toString(16)}`;
          }
        } else {
          const targetPc = k + decoded.offsetInsns;
          if (targetPc < 0 || targetPc >= cand.insts.length) {
            if (badReason === null) {
              badReason = `Out-of-function ${decoded.op} target PC ${targetPc} at 0x${instByteOffset.toString(16)}`;
            }
          }
        }
      } else if (
        (decoded.op === 'unsupported' ||
          (decoded.op === 'csel' && !isSupportedCondCode(decoded.cond))) &&
        badReason === null
      ) {
        badReason = `Unsupported AArch64 opcode 0x${word.toString(16)}`;
      }
    }

    if (badReason !== null || cand.hasSwiftAbiSections) {
      const reason = cand.hasSwiftAbiSections
        ? 'Private Swift ABI metadata slice; emitted stand-in trap'
        : badReason!;
      fallbackSymbols.push({ name: cand.exportName, reason });
      allFuncs.push({ name: cand.exportName, insts: [], trapOnly: true });
    } else {
      liftedSymbols.push(cand.exportName);
      allFuncs.push({ name: cand.exportName, insts: cand.insts });
    }
  }

  // Multi-page linear memory: >= 4 pages (256 KiB), automatically expanding if data segments grow
  const minBytesNeeded = Math.max(4 * 65536, nextDataWasmAddr + 131072);
  const memoryPages = Math.ceil(minBytesNeeded / 65536);

  const wasmBytes = buildLiftedWasmBinary(allFuncs, importNames, dataSegments, memoryPages);
  const standInSwiftSource =
    fallbackSymbols.length > 0
      ? generateSwiftInterfaceStandIn(
          frameworkName,
          fallbackSymbols.map((s) => s.name)
        )
      : null;

  return {
    wasmBytes,
    liftedSymbols,
    fallbackSymbols,
    importedSymbols: importNames,
    dataSegmentCount: dataSegments.length,
    memoryPages,
    objcClassCount,
    objcSelRefCount,
    standInSwiftSource,
  };
}

/**
 * Resolves the ARM64 binary slice inside an `.xcframework` bundle and lifts it to WebAssembly.
 */
export function liftXcframeworkArm64ToWasm(
  xcframeworkDir: string,
  options: Arm64LiftOptions = {}
): Arm64LiftResult & { sliceBinaryPath: string } {
  const root = path.resolve(xcframeworkDir);
  const frameworkName = options.frameworkName ?? path.basename(root, '.xcframework');
  const candidates: string[] = [];

  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name.endsWith('.framework')) {
          const binName = path.basename(ent.name, '.framework');
          const binPath = path.join(full, binName);
          if (fs.existsSync(binPath)) candidates.push(binPath);
        } else {
          walk(full);
        }
      } else if (ent.name.endsWith('.a') || ent.name.endsWith('.o')) {
        candidates.push(full);
      }
    }
  };
  walk(root);

  const chosen =
    candidates.find((c) => /ios-arm64/i.test(c)) ??
    candidates.find((c) => /arm64/i.test(c)) ??
    candidates[0];
  if (!chosen) {
    throw new Error(`No ARM64 static library or framework binary found inside ${root}`);
  }

  const raw = new Uint8Array(fs.readFileSync(chosen));
  return {
    ...liftArm64BinaryToWasm(raw, { ...options, frameworkName }),
    sliceBinaryPath: chosen,
  };
}
