/**
 * @openpeach/core — Closed-Source ARM64 XCFramework → WebAssembly Binary Lifter
 *
 * Parses real ARM64 Mach-O objects (`.o`, `.framework` binaries, BSD `.a` archives,
 * universal fat binaries, and `.xcframework` bundles), decodes AArch64 machine code
 * (including ALU, multiply, shifts, bitwise immediates & registers, conditional/loop
 * branches via Wasm PC dispatch loop, and returns), emits a real executable `.wasm`
 * binary, and falls back to explicit `.swiftinterface`/header stand-in trap stubs
 * whenever an unsupported instruction or private Swift ABI slice is encountered.
 */

import fs from 'node:fs';
import path from 'node:path';

export const MH_MAGIC_64 = 0xfeedfacf;
export const FAT_MAGIC_BE = 0xcafebabe;
export const LC_SEGMENT_64 = 0x19;
export const LC_SYMTAB = 0x02;

export interface MachOSymbol {
  readonly name: string;
  readonly offsetInText: number;
  readonly sectionIndex: number;
}

export interface ParsedArm64MachO {
  readonly textBytes: Uint8Array;
  readonly textVmAddr: number;
  readonly symbols: MachOSymbol[];
  readonly branchRelocs: ReadonlyMap<number, string>;
  readonly allRelocOffsets: ReadonlySet<number>;
  readonly objcClassCount: number;
  readonly objcSelRefCount: number;
  readonly hasSwiftAbiSections: boolean;
}

export type Arm64AddrMode = 'offset' | 'pre' | 'post';

export type DecodedAArch64Inst =
  | { op: 'add_imm'; rd: number; rn: number; imm: number; setFlags: boolean }
  | { op: 'sub_imm'; rd: number; rn: number; imm: number; setFlags: boolean }
  | { op: 'add_reg'; rd: number; rn: number; rm: number; shiftKind: number; shiftAmt: number }
  | { op: 'sub_reg'; rd: number; rn: number; rm: number; shiftKind: number; shiftAmt: number; setFlags: boolean }
  | { op: 'madd'; rd: number; rn: number; rm: number; ra: number; sub: boolean }
  | { op: 'div'; rd: number; rn: number; rm: number; signed: boolean }
  | { op: 'and_reg'; rd: number; rn: number; rm: number }
  | { op: 'orr_reg'; rd: number; rn: number; rm: number }
  | { op: 'eor_reg'; rd: number; rn: number; rm: number }
  | { op: 'and_imm'; rd: number; rn: number; imm: number }
  | { op: 'orr_imm'; rd: number; rn: number; imm: number }
  | { op: 'eor_imm'; rd: number; rn: number; imm: number }
  | { op: 'movz'; rd: number; imm: number }
  | { op: 'movn'; rd: number; imm: number }
  | { op: 'movk'; rd: number; imm16: number; shift: number }
  | { op: 'ldr_imm'; rt: number; rn: number; offset: number; bytes: 1 | 2 | 4 | 8; signed: boolean; mode: Arm64AddrMode }
  | { op: 'str_imm'; rt: number; rn: number; offset: number; bytes: 1 | 2 | 4 | 8; mode: Arm64AddrMode }
  | { op: 'ldr_reg'; rt: number; rn: number; rm: number; shift: number; bytes: 1 | 2 | 4 | 8; signed: boolean }
  | { op: 'str_reg'; rt: number; rn: number; rm: number; shift: number; bytes: 1 | 2 | 4 | 8 }
  | { op: 'ldp'; rt: number; rt2: number; rn: number; offset: number; stride: 4 | 8; mode: Arm64AddrMode }
  | { op: 'stp'; rt: number; rt2: number; rn: number; offset: number; stride: 4 | 8; mode: Arm64AddrMode }
  | { op: 'b'; offsetInsns: number; tailCallFuncIdx?: number }
  | { op: 'bl'; offsetInsns: number; targetFuncIdx?: number }
  | { op: 'b_cond'; cond: number; offsetInsns: number }
  | { op: 'cbz'; rt: number; offsetInsns: number; nonZero: boolean }
  | { op: 'tbz'; rt: number; bit: number; offsetInsns: number; nonZero: boolean }
  | { op: 'csel'; rd: number; rn: number; rm: number; cond: number; inc: boolean }
  | { op: 'lsl_imm'; rd: number; rn: number; shift: number }
  | { op: 'lsr_imm'; rd: number; rn: number; shift: number }
  | { op: 'asr_imm'; rd: number; rn: number; shift: number }
  | { op: 'ret' }
  | { op: 'nop' }
  | { op: 'unsupported'; word: number };

export interface Arm64LiftResult {
  readonly wasmBytes: Uint8Array;
  readonly liftedSymbols: string[];
  readonly fallbackSymbols: Array<{ name: string; reason: string }>;
  readonly objcClassCount: number;
  readonly objcSelRefCount: number;
  readonly standInSwiftSource: string | null;
}

function signExtend(val: number, bits: number): number {
  const shift = 32 - bits;
  return (val << shift) >> shift;
}

/** Decodes AArch64 bitmask immediate (`N:immr:imms`) for 32-bit logical immediate ops. */
function decodeBitmaskImm32(immr: number, imms: number): number | null {
  let len = 0;
  const notImms = (~imms) & 0x3f;
  for (let b = 5; b >= 1; b--) {
    if ((notImms >> b) & 1) {
      len = b;
      break;
    }
  }
  if (len < 1) return null;
  const esize = 1 << len;
  const levels = esize - 1;
  const s = imms & levels;
  const r = immr & levels;
  if (s === levels) return null;
  let welem = ((1 << (s + 1)) - 1) >>> 0;
  if (r > 0) {
    welem = (((welem >>> r) | (welem << (esize - r))) & ((1 << esize) - 1)) >>> 0;
  }
  let result = 0;
  for (let i = 0; i < 32; i += esize) {
    result |= (welem << i) >>> 0;
  }
  return result >>> 0;
}

export function decodeAArch64Instruction(word: number): DecodedAArch64Inst {
  const u = word >>> 0;
  if (u === 0xd503201f) return { op: 'nop' };
  if (u === 0xd65f03c0) return { op: 'ret' };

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
    };
  }
  // TBZ / TBNZ
  if ((u & 0x7e000000) >>> 0 === 0x36000000) {
    const bit = ((((u >>> 31) & 1) << 5) | ((u >>> 19) & 0x1f)) & 31;
    return {
      op: 'tbz',
      rt: rd,
      bit,
      offsetInsns: signExtend((u >>> 5) & 0x3fff, 14),
      nonZero: ((u >>> 24) & 1) !== 0,
    };
  }
  // MOVZ / MOVN / MOVK
  if ((u & 0x7f800000) >>> 0 === 0x52800000) {
    const imm16 = (u >>> 5) & 0xffff;
    const shift = ((u >>> 21) & 3) * 16;
    return { op: 'movz', rd, imm: shift < 32 ? (imm16 << shift) | 0 : 0 };
  }
  if ((u & 0x7f800000) >>> 0 === 0x12800000) {
    const imm16 = (u >>> 5) & 0xffff;
    const shift = ((u >>> 21) & 3) * 16;
    return { op: 'movn', rd, imm: ~(shift < 32 ? (imm16 << shift) : 0) };
  }
  if ((u & 0x7f800000) >>> 0 === 0x72800000) {
    const shift = ((u >>> 21) & 3) * 16;
    if (shift >= 32) return { op: 'unsupported', word: u };
    return { op: 'movk', rd, imm16: (u >>> 5) & 0xffff, shift };
  }
  // ADD / ADDS / SUB / SUBS immediate
  if ((u & 0x1f800000) >>> 0 === 0x11000000) {
    const isSub = ((u >>> 30) & 1) !== 0;
    const setFlags = ((u >>> 29) & 1) !== 0;
    const imm12 = (u >>> 10) & 0xfff;
    const sh = ((u >>> 22) & 1) * 12;
    return isSub
      ? { op: 'sub_imm', rd, rn, imm: (imm12 << sh) | 0, setFlags }
      : { op: 'add_imm', rd, rn, imm: (imm12 << sh) | 0, setFlags };
  }
  // ADD / SUB / SUBS shifted register (reject reserved shiftKind == 3 and shiftAmt >= 32)
  if ((u & 0x1f200000) >>> 0 === 0x0b000000) {
    const isSub = ((u >>> 30) & 1) !== 0;
    const setFlags = ((u >>> 29) & 1) !== 0;
    const shiftKind = (u >>> 22) & 3;
    const shiftAmt = (u >>> 10) & 0x3f;
    if ((!isSub && setFlags) || shiftKind === 3 || shiftAmt >= 32) {
      return { op: 'unsupported', word: u };
    }
    return isSub
      ? { op: 'sub_reg', rd, rn, rm, shiftKind, shiftAmt, setFlags }
      : { op: 'add_reg', rd, rn, rm, shiftKind, shiftAmt };
  }
  // MADD / MSUB (ra=31 -> MUL / MNEG) + UMADDL / UMSUBL / SMADDL / SMSUBL (UMULL / SMULL)
  if (
    (u & 0x7fe00000) >>> 0 === 0x1b000000 ||
    (u & 0xffe00000) >>> 0 === 0x9ba00000 ||
    (u & 0xffe00000) >>> 0 === 0x9b200000
  ) {
    const ra = (u >>> 10) & 0x1f;
    const sub = ((u >>> 15) & 1) !== 0;
    return { op: 'madd', rd, rn, rm, ra, sub };
  }
  // UDIV / SDIV
  if ((u & 0x7fe0fc00) >>> 0 === 0x1ac00800) {
    return { op: 'div', rd, rn, rm, signed: ((u >>> 10) & 1) !== 0 };
  }
  // CSEL / CSINC (includes CSET; bit 29 S must be 0)
  if ((u & 0x7fe00800) >>> 0 === 0x1a800000) {
    const cond = (u >>> 12) & 0xf;
    const inc = ((u >>> 10) & 1) !== 0;
    return { op: 'csel', rd, rn, rm, cond, inc };
  }
  // Logical shifted register: AND / ORR / EOR
  if ((u & 0x1f200000) >>> 0 === 0x0a000000) {
    const opc = (u >>> 29) & 3;
    const shiftAmt = (u >>> 10) & 0x3f;
    if (shiftAmt !== 0) return { op: 'unsupported', word: u };
    if (opc === 0) return { op: 'and_reg', rd, rn, rm };
    if (opc === 1) return { op: 'orr_reg', rd, rn, rm };
    if (opc === 2) return { op: 'eor_reg', rd, rn, rm };
  }
  // Logical immediate: AND / ORR / EOR (32-bit N=0 bitmask immediates)
  if ((u & 0x1f800000) >>> 0 === 0x12000000) {
    const nBit = (u >>> 22) & 1;
    if (nBit !== 0) return { op: 'unsupported', word: u };
    const opc = (u >>> 29) & 3;
    const immr = (u >>> 16) & 0x3f;
    const imms = (u >>> 10) & 0x3f;
    const imm = decodeBitmaskImm32(immr, imms);
    if (imm !== null) {
      if (opc === 0) return { op: 'and_imm', rd, rn, imm };
      if (opc === 1) return { op: 'orr_imm', rd, rn, imm };
      if (opc === 2) return { op: 'eor_imm', rd, rn, imm };
    }
  }
  // UBFM (LSL / LSR immediate)
  if ((u & 0x7f800000) >>> 0 === 0x53000000) {
    const immr = (u >>> 16) & 0x3f;
    const imms = (u >>> 10) & 0x3f;
    if (imms === 31 || imms === 63) {
      return { op: 'lsr_imm', rd, rn, shift: immr };
    }
    if (imms + 1 === immr) {
      return { op: 'lsl_imm', rd, rn, shift: (32 - immr) & 31 };
    }
  }
  // SBFM (ASR immediate)
  if ((u & 0x7f800000) >>> 0 === 0x13000000) {
    const immr = (u >>> 16) & 0x3f;
    const imms = (u >>> 10) & 0x3f;
    if (imms === 31 || imms === 63) {
      return { op: 'asr_imm', rd, rn, shift: immr };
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
  const symIndexToName = new Map<number, string>();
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
        if (clean) {
          symIndexToName.set(i, clean);
        }
        if (
          nSect === textSectIdx &&
          textSectIdx > 0 &&
          (nType & 0xe0) === 0 &&
          (nType & 0x0e) === 0x0e &&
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
  const allRelocOffsets = new Set<number>();
  if (textNreloc > 0 && textReloff + textNreloc * 8 <= bytes.byteLength) {
    for (let r = 0; r < textNreloc; r++) {
      const rOff = textReloff + r * 8;
      const rAddr = view.getInt32(rOff, true);
      const rInfo = view.getUint32(rOff + 4, true);
      const rSymNum = rInfo & 0x00ffffff;
      const rExtern = (rInfo >>> 27) & 1;
      const rType = (rInfo >>> 28) & 0xf;
      if (rAddr >= 0) {
        allRelocOffsets.add(rAddr);
      }
      // ARM64_RELOC_BRANCH26 == 2
      if (rType === 2 && rExtern === 1 && rAddr >= 0) {
        const target = symIndexToName.get(rSymNum);
        if (target) {
          branchRelocs.set(rAddr, target);
        }
      }
    }
  }

  return {
    textBytes,
    textVmAddr,
    symbols,
    branchRelocs,
    allRelocOffsets,
    objcClassCount,
    objcSelRefCount,
    hasSwiftAbiSections,
  };
}

// ============================================================================
// Executable Wasm Binary Emitter with Full Branch / Loop PC State Machine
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

function wrapSection(id: number, body: number[]): number[] {
  const out = [id];
  pushUleb(out, body.length);
  out.push(...body);
  return out;
}

const LOCAL_PC = 32;
const LOCAL_LHS = 33;
const LOCAL_RHS = 34;
const LOCAL_SP = 35;
const LOCAL_TMP = 36;
const LOCAL_ENTRY_SP = 37;
const INITIAL_STACK_POINTER = 65536 - 16;

function emitGetReg(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0x41);
    pushSleb(b, 0);
  } else {
    b.push(0x20);
    pushUleb(b, reg);
  }
}

function emitSetReg(b: number[], reg: number): void {
  if (reg === 31) {
    b.push(0x1a); // drop
  } else {
    b.push(0x21);
    pushUleb(b, reg);
  }
}

function emitGetRegOrSp(b: number[], reg: number): void {
  b.push(0x20);
  pushUleb(b, reg === 31 ? LOCAL_SP : reg);
}

function emitSetRegOrSp(b: number[], reg: number): void {
  b.push(0x21);
  pushUleb(b, reg === 31 ? LOCAL_SP : reg);
}

function emitWasmLoad(b: number[], bytes: 1 | 2 | 4 | 8, signed: boolean): void {
  if (bytes === 1) {
    b.push(signed ? 0x2c : 0x2d, 0x00, 0x00); // i32.load8_s / i32.load8_u
  } else if (bytes === 2) {
    b.push(signed ? 0x2e : 0x2f, 0x00, 0x00); // i32.load16_s / i32.load16_u
  } else {
    b.push(0x28, 0x00, 0x00); // i32.load (align=0, offset=0)
  }
}

function emitWasmStore(b: number[], bytes: 1 | 2 | 4 | 8): void {
  if (bytes === 1) {
    b.push(0x3a, 0x00, 0x00); // i32.store8
  } else if (bytes === 2) {
    b.push(0x3b, 0x00, 0x00); // i32.store16
  } else {
    b.push(0x36, 0x00, 0x00); // i32.store (align=0, offset=0)
  }
}

function isSupportedCondCode(cond: number): boolean {
  const c = cond & 0xf;
  return c === 0x0 || c === 0x1 || c === 0x2 || c === 0x3 || c === 0x8 || c === 0x9 || c === 0xa || c === 0xb || c === 0xc || c === 0xd;
}

function emitCondCheck(b: number[], cond: number): void {
  b.push(0x20, LOCAL_LHS, 0x20, LOCAL_RHS);
  switch (cond & 0xf) {
    case 0x0: b.push(0x46); break; // EQ
    case 0x1: b.push(0x47); break; // NE
    case 0x2: b.push(0x4f); break; // CS/HS (unsigned >=)
    case 0x3: b.push(0x49); break; // CC/LO (unsigned <)
    case 0x8: b.push(0x4b); break; // HI (unsigned >)
    case 0x9: b.push(0x4d); break; // LS (unsigned <=)
    case 0xa: b.push(0x4e); break; // GE (signed >=)
    case 0xb: b.push(0x48); break; // LT (signed <)
    case 0xc: b.push(0x4a); break; // GT (signed >)
    case 0xd: b.push(0x4c); break; // LE (signed <=)
    default: b.push(0x00); break;
  }
}

function emitSingleInstWasm(b: number[], inst: DecodedAArch64Inst, pc: number): void {
  const setNextPc = (nextPc: number) => {
    b.push(0x41);
    pushSleb(b, nextPc);
    b.push(0x21, LOCAL_PC);
  };

  switch (inst.op) {
    case 'nop':
      setNextPc(pc + 1);
      break;
    case 'ret':
      // Always restore global[0] stack pointer to entry value before returning
      b.push(0x20, LOCAL_ENTRY_SP, 0x24, 0x00);
      emitGetReg(b, 0);
      b.push(0x0f); // return
      break;
    case 'movz':
    case 'movn':
      b.push(0x41);
      pushSleb(b, inst.imm);
      emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'movk':
      emitGetReg(b, inst.rd);
      b.push(0x41);
      pushSleb(b, ~(0xffff << inst.shift));
      b.push(0x71); // and
      b.push(0x41);
      pushSleb(b, (inst.imm16 << inst.shift) | 0);
      b.push(0x72); // or
      emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'add_imm':
      emitGetRegOrSp(b, inst.rn);
      if (inst.setFlags) b.push(0x22, LOCAL_LHS);
      b.push(0x41);
      pushSleb(b, inst.imm);
      b.push(0x6a);
      if (inst.setFlags) {
        emitSetReg(b, inst.rd);
        b.push(0x41);
        pushSleb(b, (-inst.imm) | 0);
        b.push(0x21, LOCAL_RHS);
      } else {
        emitSetRegOrSp(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'sub_imm':
      emitGetRegOrSp(b, inst.rn);
      if (inst.setFlags) b.push(0x22, LOCAL_LHS);
      b.push(0x41);
      pushSleb(b, inst.imm);
      if (inst.setFlags) b.push(0x22, LOCAL_RHS);
      b.push(0x6b);
      if (inst.setFlags) {
        emitSetReg(b, inst.rd);
      } else {
        emitSetRegOrSp(b, inst.rd);
      }
      setNextPc(pc + 1);
      break;
    case 'add_reg':
      emitGetReg(b, inst.rn);
      emitGetReg(b, inst.rm);
      if (inst.shiftAmt > 0) {
        b.push(0x41);
        pushSleb(b, inst.shiftAmt);
        b.push(inst.shiftKind === 0 ? 0x74 : inst.shiftKind === 1 ? 0x76 : 0x75);
      }
      b.push(0x6a);
      emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'sub_reg':
      emitGetReg(b, inst.rn);
      if (inst.setFlags) b.push(0x22, LOCAL_LHS);
      emitGetReg(b, inst.rm);
      if (inst.shiftAmt > 0) {
        b.push(0x41);
        pushSleb(b, inst.shiftAmt);
        b.push(inst.shiftKind === 0 ? 0x74 : inst.shiftKind === 1 ? 0x76 : 0x75);
      }
      if (inst.setFlags) b.push(0x22, LOCAL_RHS);
      b.push(0x6b);
      emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'madd':
      if (inst.sub && inst.ra !== 31) {
        emitGetReg(b, inst.ra);
        emitGetReg(b, inst.rn);
        emitGetReg(b, inst.rm);
        b.push(0x6c, 0x6b); // ra - (rn * rm)
      } else {
        emitGetReg(b, inst.rn);
        emitGetReg(b, inst.rm);
        b.push(0x6c); // i32.mul
        if (inst.ra !== 31) {
          emitGetReg(b, inst.ra);
          b.push(0x6a);
        } else if (inst.sub) {
          b.push(0x41, 0x7f, 0x6c); // * -1
        }
      }
      emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'div':
      emitGetReg(b, inst.rn);
      emitGetReg(b, inst.rm);
      b.push(inst.signed ? 0x6d : 0x6e);
      emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'and_reg':
      emitGetReg(b, inst.rn); emitGetReg(b, inst.rm); b.push(0x71); emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'orr_reg':
      emitGetReg(b, inst.rn); emitGetReg(b, inst.rm); b.push(0x72); emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'eor_reg':
      emitGetReg(b, inst.rn); emitGetReg(b, inst.rm); b.push(0x73); emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'and_imm':
      emitGetReg(b, inst.rn); b.push(0x41); pushSleb(b, inst.imm); b.push(0x71); emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'orr_imm':
      emitGetReg(b, inst.rn); b.push(0x41); pushSleb(b, inst.imm); b.push(0x72); emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'eor_imm':
      emitGetReg(b, inst.rn); b.push(0x41); pushSleb(b, inst.imm); b.push(0x73); emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'lsl_imm':
      emitGetReg(b, inst.rn); b.push(0x41); pushSleb(b, inst.shift); b.push(0x74); emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'lsr_imm':
      emitGetReg(b, inst.rn); b.push(0x41); pushSleb(b, inst.shift); b.push(0x76); emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'asr_imm':
      emitGetReg(b, inst.rn); b.push(0x41); pushSleb(b, inst.shift); b.push(0x75); emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'csel':
      emitGetReg(b, inst.rn);
      emitGetReg(b, inst.rm);
      if (inst.inc) { b.push(0x41, 1, 0x6a); }
      emitCondCheck(b, inst.cond);
      b.push(0x1b); // select
      emitSetReg(b, inst.rd);
      setNextPc(pc + 1);
      break;
    case 'b':
      if (inst.tailCallFuncIdx !== undefined) {
        b.push(0x20, LOCAL_SP, 0x24, 0x00);
        b.push(0x20, 0, 0x20, 1, 0x20, 2, 0x20, 3);
        b.push(0x10);
        pushUleb(b, inst.tailCallFuncIdx);
        // Restore entry global[0] stack pointer without disturbing return i32 on stack
        b.push(0x20, LOCAL_ENTRY_SP, 0x24, 0x00);
        b.push(0x0f); // return callee result directly (tail call)
      } else {
        setNextPc(pc + inst.offsetInsns);
      }
      break;
    case 'bl':
      if (inst.targetFuncIdx === undefined) {
        b.push(0x00); // unreachable trap
      } else {
        // Persist current SP to global 0 for callee stack frame isolation
        b.push(0x20, LOCAL_SP, 0x24, 0x00);
        // Pass x0..x3 to callee
        b.push(0x20, 0, 0x20, 1, 0x20, 2, 0x20, 3);
        b.push(0x10);
        pushUleb(b, inst.targetFuncIdx);
        // Store return value into x0
        b.push(0x21, 0);
        // Restore global 0 to caller SP
        b.push(0x20, LOCAL_SP, 0x24, 0x00);
        setNextPc(pc + 1);
      }
      break;
    case 'ldr_imm':
      if (inst.mode === 'offset') {
        emitGetRegOrSp(b, inst.rn);
        if (inst.offset !== 0) {
          b.push(0x41);
          pushSleb(b, inst.offset);
          b.push(0x6a);
        }
        emitWasmLoad(b, inst.bytes, inst.signed);
        emitSetReg(b, inst.rt);
      } else if (inst.mode === 'pre') {
        emitGetRegOrSp(b, inst.rn);
        b.push(0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a, 0x22, LOCAL_TMP); // local.tee LOCAL_TMP
        emitSetRegOrSp(b, inst.rn);
        b.push(0x20, LOCAL_TMP);
        emitWasmLoad(b, inst.bytes, inst.signed);
        emitSetReg(b, inst.rt);
      } else {
        // post-index: load at [rn], then rn += offset
        emitGetRegOrSp(b, inst.rn);
        b.push(0x22, LOCAL_TMP);
        emitWasmLoad(b, inst.bytes, inst.signed);
        emitSetReg(b, inst.rt);
        b.push(0x20, LOCAL_TMP, 0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a);
        emitSetRegOrSp(b, inst.rn);
      }
      setNextPc(pc + 1);
      break;
    case 'str_imm':
      if (inst.mode === 'offset') {
        emitGetRegOrSp(b, inst.rn);
        if (inst.offset !== 0) {
          b.push(0x41);
          pushSleb(b, inst.offset);
          b.push(0x6a);
        }
        emitGetReg(b, inst.rt);
        emitWasmStore(b, inst.bytes);
      } else if (inst.mode === 'pre') {
        emitGetRegOrSp(b, inst.rn);
        b.push(0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a, 0x22, LOCAL_TMP);
        emitSetRegOrSp(b, inst.rn);
        b.push(0x20, LOCAL_TMP);
        emitGetReg(b, inst.rt);
        emitWasmStore(b, inst.bytes);
      } else {
        // post-index: store at [rn], then rn += offset
        emitGetRegOrSp(b, inst.rn);
        b.push(0x22, LOCAL_TMP);
        emitGetReg(b, inst.rt);
        emitWasmStore(b, inst.bytes);
        b.push(0x20, LOCAL_TMP, 0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a);
        emitSetRegOrSp(b, inst.rn);
      }
      setNextPc(pc + 1);
      break;
    case 'ldr_reg':
      emitGetRegOrSp(b, inst.rn);
      emitGetReg(b, inst.rm);
      if (inst.shift > 0) {
        b.push(0x41);
        pushSleb(b, inst.shift);
        b.push(0x74); // i32.shl
      }
      b.push(0x6a); // i32.add
      emitWasmLoad(b, inst.bytes, inst.signed);
      emitSetReg(b, inst.rt);
      setNextPc(pc + 1);
      break;
    case 'str_reg':
      emitGetRegOrSp(b, inst.rn);
      emitGetReg(b, inst.rm);
      if (inst.shift > 0) {
        b.push(0x41);
        pushSleb(b, inst.shift);
        b.push(0x74); // i32.shl
      }
      b.push(0x6a); // i32.add
      emitGetReg(b, inst.rt);
      emitWasmStore(b, inst.bytes);
      setNextPc(pc + 1);
      break;
    case 'ldp':
      if (inst.mode === 'offset') {
        emitGetRegOrSp(b, inst.rn);
        if (inst.offset !== 0) {
          b.push(0x41);
          pushSleb(b, inst.offset);
          b.push(0x6a);
        }
        b.push(0x21, LOCAL_TMP);
      } else if (inst.mode === 'pre') {
        emitGetRegOrSp(b, inst.rn);
        b.push(0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a, 0x22, LOCAL_TMP);
        emitSetRegOrSp(b, inst.rn);
      } else {
        emitGetRegOrSp(b, inst.rn);
        b.push(0x21, LOCAL_TMP);
      }
      b.push(0x20, LOCAL_TMP);
      emitWasmLoad(b, inst.stride, false);
      emitSetReg(b, inst.rt);
      b.push(0x20, LOCAL_TMP, 0x41);
      pushSleb(b, inst.stride);
      b.push(0x6a);
      emitWasmLoad(b, inst.stride, false);
      emitSetReg(b, inst.rt2);
      if (inst.mode === 'post') {
        b.push(0x20, LOCAL_TMP, 0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a);
        emitSetRegOrSp(b, inst.rn);
      }
      setNextPc(pc + 1);
      break;
    case 'stp':
      if (inst.mode === 'offset') {
        emitGetRegOrSp(b, inst.rn);
        if (inst.offset !== 0) {
          b.push(0x41);
          pushSleb(b, inst.offset);
          b.push(0x6a);
        }
        b.push(0x21, LOCAL_TMP);
      } else if (inst.mode === 'pre') {
        emitGetRegOrSp(b, inst.rn);
        b.push(0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a, 0x22, LOCAL_TMP);
        emitSetRegOrSp(b, inst.rn);
      } else {
        emitGetRegOrSp(b, inst.rn);
        b.push(0x21, LOCAL_TMP);
      }
      b.push(0x20, LOCAL_TMP);
      emitGetReg(b, inst.rt);
      emitWasmStore(b, inst.stride);
      b.push(0x20, LOCAL_TMP, 0x41);
      pushSleb(b, inst.stride);
      b.push(0x6a);
      emitGetReg(b, inst.rt2);
      emitWasmStore(b, inst.stride);
      if (inst.mode === 'post') {
        b.push(0x20, LOCAL_TMP, 0x41);
        pushSleb(b, inst.offset);
        b.push(0x6a);
        emitSetRegOrSp(b, inst.rn);
      }
      setNextPc(pc + 1);
      break;
    case 'b_cond':
      b.push(0x41); pushSleb(b, pc + inst.offsetInsns);
      b.push(0x41); pushSleb(b, pc + 1);
      emitCondCheck(b, inst.cond);
      b.push(0x1b); // select(taken, fallthrough, cond)
      b.push(0x21, LOCAL_PC);
      break;
    case 'cbz':
      b.push(0x41); pushSleb(b, pc + inst.offsetInsns);
      b.push(0x41); pushSleb(b, pc + 1);
      emitGetReg(b, inst.rt);
      if (inst.nonZero) { b.push(0x41, 0, 0x47); } else { b.push(0x45); }
      b.push(0x1b);
      b.push(0x21, LOCAL_PC);
      break;
    case 'tbz':
      b.push(0x41); pushSleb(b, pc + inst.offsetInsns);
      b.push(0x41); pushSleb(b, pc + 1);
      emitGetReg(b, inst.rt);
      b.push(0x41); pushSleb(b, (1 << inst.bit) | 0);
      b.push(0x71); // i32.and
      if (inst.nonZero) { b.push(0x41, 0, 0x47); } else { b.push(0x45); }
      b.push(0x1b);
      b.push(0x21, LOCAL_PC);
      break;
    case 'unsupported':
      b.push(0x00); // unreachable trap
      break;
  }
}

function buildLiftedWasmBinary(funcs: Array<{ name: string; insts: DecodedAArch64Inst[]; trapOnly?: boolean }>): Uint8Array {
  const wasm: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

  // Type section: (i32, i32, i32, i32) -> i32
  wasm.push(...wrapSection(1, [1, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]));

  // Function section
  const fnSec: number[] = [];
  pushUleb(fnSec, funcs.length);
  for (let i = 0; i < funcs.length; i++) fnSec.push(0);
  wasm.push(...wrapSection(3, fnSec));

  // Memory section (1 page = 64 KiB linear stack/heap)
  wasm.push(...wrapSection(5, [1, 0x00, 1]));

  // Global section: mutable i32 stack pointer (global 0) initialized to 65536 - 16
  const globalSec: number[] = [1, 0x7f, 0x01, 0x41];
  pushSleb(globalSec, INITIAL_STACK_POINTER);
  globalSec.push(0x0b);
  wasm.push(...wrapSection(6, globalSec));

  // Export section
  const expSec: number[] = [];
  pushUleb(expSec, funcs.length + 1);
  expSec.push(6, ...new TextEncoder().encode('memory'), 0x02, 0);
  funcs.forEach((f, idx) => {
    const nb = new TextEncoder().encode(f.name);
    pushUleb(expSec, nb.length);
    expSec.push(...nb, 0x00);
    pushUleb(expSec, idx);
  });
  wasm.push(...wrapSection(7, expSec));

  // Code section: dispatch loop `loop { if (pc == 0) ... else if (pc == 1) ... }`
  const codeSec: number[] = [];
  pushUleb(codeSec, funcs.length);
  for (const f of funcs) {
    const body: number[] = [1]; // 1 local group
    pushUleb(body, 34); // locals 4..37 (x4..x30, x31, pc, lhs, rhs, sp, tmp, entry_sp)
    body.push(0x7f);

    if (f.trapOnly) {
      body.push(0x00, 0x0b); // unreachable; end
    } else {
      // entry_sp = sp = global[0] (65536 - 16 at top-level entry; caller SP on BL)
      body.push(0x23, 0x00, 0x22, LOCAL_ENTRY_SP, 0x21, LOCAL_SP);
      // pc = 0
      body.push(0x41, 0, 0x21, LOCAL_PC);
      // loop (blocktype empty = 0x40)
      body.push(0x03, 0x40);
      for (let pc = 0; pc < f.insts.length; pc++) {
        // if (pc == i) { <emit inst>; br 1 (continue loop); }
        body.push(0x20, LOCAL_PC, 0x41);
        pushSleb(body, pc);
        body.push(0x46); // i32.eq
        body.push(0x04, 0x40); // if
        emitSingleInstWasm(body, f.insts[pc]!, pc);
        body.push(0x0c, 1); // br 1 -> jump back to loop head
        body.push(0x0b); // end if
      }
      body.push(0x0b); // end loop
      body.push(0x20, LOCAL_ENTRY_SP, 0x24, 0x00);
      emitGetReg(body, 0);
      body.push(0x0b); // end func
    }
    pushUleb(codeSec, body.length);
    codeSec.push(...body);
  }
  wasm.push(...wrapSection(10, codeSec));
  return new Uint8Array(wasm);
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
  options: { frameworkName?: string } = {}
): Arm64LiftResult {
  const frameworkName = options.frameworkName ?? 'ClosedFramework';
  const archiveMembers = unpackBsdArchive(bytes);
  const objects = archiveMembers.length > 0 ? archiveMembers.map((m) => m.data) : [bytes];

  interface CandidateFunc {
    readonly exportName: string;
    readonly rawSymbolName: string;
    readonly funcIdx: number;
    readonly objIdx: number;
    readonly startOffsetInText: number;
    readonly insts: DecodedAArch64Inst[];
    readonly words: number[];
    readonly hasSwiftAbiSections: boolean;
  }

  const parsedObjects: ParsedArm64MachO[] = [];
  const candidates: CandidateFunc[] = [];
  const usedExportNames = new Set<string>(['memory']);
  const nameToFuncIdx = new Map<string, number>();
  const objNameToFuncIdx: Array<Map<string, number>> = [];
  const objOffsetToFuncIdx: Array<Map<number, number>> = [];
  let objcClassCount = 0;
  let objcSelRefCount = 0;

  // Pass 1: parse all Mach-O objects, decode instructions, and assign Wasm function indices
  for (let objIdx = 0; objIdx < objects.length; objIdx++) {
    const parsed = parseArm64MachO(objects[objIdx]!);
    parsedObjects.push(parsed);
    const localNameMap = new Map<string, number>();
    const offsetMap = new Map<number, number>();
    objNameToFuncIdx.push(localNameMap);
    objOffsetToFuncIdx.push(offsetMap);
    objcClassCount += parsed.objcClassCount;
    objcSelRefCount += parsed.objcSelRefCount;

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

      const funcIdx = candidates.length;
      if (!localNameMap.has(sym.name)) {
        localNameMap.set(sym.name, funcIdx);
      }
      if (!nameToFuncIdx.has(sym.name)) {
        nameToFuncIdx.set(sym.name, funcIdx);
      }
      nameToFuncIdx.set(exportName, funcIdx);
      offsetMap.set(start, funcIdx);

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
        funcIdx,
        objIdx,
        startOffsetInText: start,
        insts,
        words,
        hasSwiftAbiSections: parsed.hasSwiftAbiSections,
      });
    }
  }

  // Pass 2: resolve BL/B targets and strictly validate branch bounds & Mach-O relocations
  const allFuncs: Array<{ name: string; insts: DecodedAArch64Inst[]; trapOnly?: boolean }> = [];
  const liftedSymbols: string[] = [];
  const fallbackSymbols: Array<{ name: string; reason: string }> = [];

  for (const cand of candidates) {
    const parsed = parsedObjects[cand.objIdx]!;
    const localNameMap = objNameToFuncIdx[cand.objIdx]!;
    const offsetMap = objOffsetToFuncIdx[cand.objIdx]!;
    const resolveSym = (symName: string): number | undefined =>
      localNameMap.get(symName) ?? nameToFuncIdx.get(symName);
    let badReason: string | null = null;

    for (let k = 0; k < cand.insts.length; k++) {
      const decoded = cand.insts[k]!;
      const word = cand.words[k]!;
      const instByteOffset = cand.startOffsetInText + k * 4;
      const hasAnyReloc = parsed.allRelocOffsets.has(instByteOffset);
      const relocSym = parsed.branchRelocs.get(instByteOffset);

      if (decoded.op === 'bl') {
        let targetIdx: number | undefined;
        if (relocSym !== undefined) {
          targetIdx = resolveSym(relocSym);
        } else if (!hasAnyReloc) {
          const targetByteOffset = instByteOffset + decoded.offsetInsns * 4;
          targetIdx = offsetMap.get(targetByteOffset);
        }
        if (targetIdx !== undefined) {
          decoded.targetFuncIdx = targetIdx;
        } else if (badReason === null) {
          badReason = relocSym
            ? `Unresolved BL target symbol ${relocSym}`
            : hasAnyReloc
              ? `Unresolved BL Mach-O relocation at 0x${instByteOffset.toString(16)}`
              : `Unresolved BL target offset 0x${(instByteOffset + decoded.offsetInsns * 4).toString(16)}`;
        }
      } else if (decoded.op === 'b') {
        if (relocSym !== undefined) {
          const targetIdx = resolveSym(relocSym);
          if (targetIdx !== undefined) {
            decoded.tailCallFuncIdx = targetIdx;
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
            const targetIdx = offsetMap.get(targetByteOffset);
            if (targetIdx !== undefined) {
              decoded.tailCallFuncIdx = targetIdx;
            } else if (badReason === null) {
              badReason = `Unresolved out-of-function B target offset 0x${targetByteOffset.toString(16)}`;
            }
          }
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

  const wasmBytes = buildLiftedWasmBinary(allFuncs);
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
    objcClassCount,
    objcSelRefCount,
    standInSwiftSource,
  };
}

/**
 * Resolves the ARM64 binary slice inside an `.xcframework` bundle and lifts it to WebAssembly.
 */
export function liftXcframeworkArm64ToWasm(xcframeworkDir: string): Arm64LiftResult & { sliceBinaryPath: string } {
  const root = path.resolve(xcframeworkDir);
  const frameworkName = path.basename(root, '.xcframework');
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

  // Prefer arm64 slice (ios-arm64 or ios-arm64-simulator)
  const chosen =
    candidates.find((c) => /ios-arm64/i.test(c)) ??
    candidates.find((c) => /arm64/i.test(c)) ??
    candidates[0];
  if (!chosen) {
    throw new Error(`No ARM64 static library or framework binary found inside ${root}`);
  }

  const raw = new Uint8Array(fs.readFileSync(chosen));
  return {
    ...liftArm64BinaryToWasm(raw, { frameworkName }),
    sliceBinaryPath: chosen,
  };
}
