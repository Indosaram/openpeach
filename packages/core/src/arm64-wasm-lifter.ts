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
  readonly objcClassCount: number;
  readonly objcSelRefCount: number;
  readonly hasSwiftAbiSections: boolean;
}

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
  | { op: 'b'; offsetInsns: number }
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
  // ADD / SUB / SUBS shifted register
  if ((u & 0x1f200000) >>> 0 === 0x0b000000) {
    const isSub = ((u >>> 30) & 1) !== 0;
    const setFlags = ((u >>> 29) & 1) !== 0;
    const shiftKind = (u >>> 22) & 3;
    const shiftAmt = (u >>> 10) & 0x3f;
    if (!isSub && setFlags) return { op: 'unsupported', word: u };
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
  // CSEL / CSINC (includes CSET)
  if ((u & 0x5fe00800) >>> 0 === 0x1a800000) {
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
  if (nsyms > 0 && symoff + nsyms * 16 <= bytes.byteLength && stroff + strsize <= bytes.byteLength) {
    for (let i = 0; i < nsyms; i++) {
      const entry = symoff + i * 16;
      const strx = view.getUint32(entry, true);
      const nType = bytes[entry + 4]!;
      const nSect = bytes[entry + 5]!;
      const nValue = Number(view.getBigUint64(entry + 8, true));
      if (nSect === textSectIdx && textSectIdx > 0 && (nType & 0x0e) === 0x0e) {
        const sStart = stroff + strx;
        if (sStart < stroff + strsize) {
          let sEnd = sStart;
          while (sEnd < stroff + strsize && bytes[sEnd] !== 0) sEnd += 1;
          const rawName = decoder.decode(bytes.subarray(sStart, sEnd));
          const clean = rawName.startsWith('_') ? rawName.slice(1) : rawName;
          if (clean && !clean.startsWith('ltmp') && !clean.startsWith('L') && nValue >= textVmAddr) {
            symbols.push({
              name: clean,
              offsetInText: nValue - textVmAddr,
              sectionIndex: nSect,
            });
          }
        }
      }
    }
  }
  symbols.sort((a, b) => a.offsetInText - b.offsetInText);

  return {
    textBytes,
    textVmAddr,
    symbols,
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
      emitGetReg(b, inst.rn);
      if (inst.setFlags) b.push(0x22, LOCAL_LHS);
      b.push(0x41);
      pushSleb(b, inst.imm);
      b.push(0x6a);
      emitSetReg(b, inst.rd);
      if (inst.setFlags) {
        b.push(0x41);
        pushSleb(b, (-inst.imm) | 0);
        b.push(0x21, LOCAL_RHS);
      }
      setNextPc(pc + 1);
      break;
    case 'sub_imm':
      emitGetReg(b, inst.rn);
      if (inst.setFlags) b.push(0x22, LOCAL_LHS);
      b.push(0x41);
      pushSleb(b, inst.imm);
      if (inst.setFlags) b.push(0x22, LOCAL_RHS);
      b.push(0x6b);
      emitSetReg(b, inst.rd);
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
      setNextPc(pc + inst.offsetInsns);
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

  // Memory section
  wasm.push(...wrapSection(5, [1, 0x00, 1]));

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
    pushUleb(body, 32); // locals 4..35
    body.push(0x7f);

    if (f.trapOnly) {
      body.push(0x00, 0x0b); // unreachable; end
    } else {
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

  const allFuncs: Array<{ name: string; insts: DecodedAArch64Inst[]; trapOnly?: boolean }> = [];
  const usedExportNames = new Set<string>(['memory']);
  const liftedSymbols: string[] = [];
  const fallbackSymbols: Array<{ name: string; reason: string }> = [];
  let objcClassCount = 0;
  let objcSelRefCount = 0;

  for (const objBytes of objects) {
    const parsed = parseArm64MachO(objBytes);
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

      const insts: DecodedAArch64Inst[] = [];
      let badWord: number | null = null;
      for (let p = start; p + 4 <= end; p += 4) {
        const word = view.getUint32(p, true);
        const decoded = decodeAArch64Instruction(word);
        if (
          (decoded.op === 'unsupported' ||
            ((decoded.op === 'b_cond' || decoded.op === 'csel') && !isSupportedCondCode(decoded.cond))) &&
          badWord === null
        ) {
          badWord = word;
        }
        insts.push(decoded);
      }

      if (badWord !== null || parsed.hasSwiftAbiSections) {
        const reason = parsed.hasSwiftAbiSections
          ? 'Private Swift ABI metadata slice; emitted stand-in trap'
          : `Unsupported AArch64 opcode 0x${badWord!.toString(16)}`;
        fallbackSymbols.push({ name: exportName, reason });
        allFuncs.push({ name: exportName, insts: [], trapOnly: true });
      } else {
        liftedSymbols.push(exportName);
        allFuncs.push({ name: exportName, insts });
      }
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
