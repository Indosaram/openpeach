import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  IpaSecurityError,
  IpaValidationError,
  createZipArchive,
  decrushCgbiPng,
  extractAndInspectIpa,
  inspectIpa,
  inspectMachOBuffer,
  parseHermesBytecodeHeader,
  parsePlistBuffer,
} from '../ipa-loader';

function makeTempIpa(entries: Record<string, Uint8Array | string>): { ipaPath: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-ipa-test-'));
  const ipaPath = path.join(dir, 'TestApp.ipa');
  fs.writeFileSync(ipaPath, createZipArchive(entries));
  return { ipaPath, dir };
}

function makeXmlPlist(fields: Record<string, string | string[]>): string {
  const body = Object.entries(fields)
    .map(([k, v]) => {
      if (Array.isArray(v)) {
        return `<key>${k}</key><array>${v.map((item) => `<string>${item}</string>`).join('')}</array>`;
      }
      return `<key>${k}</key><string>${v}</string>`;
    })
    .join('\n  ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  ${body}
</dict>
</plist>`;
}

/** Builds a minimal valid 64-bit Mach-O binary buffer with optional platform, cryptid, and dylibs. */
function makeSyntheticMachO64(opts: {
  cpuType?: number;
  platform?: number;
  cryptId?: number;
  dylibs?: string[];
}): Buffer {
  const cmds: Buffer[] = [];

  if (opts.platform !== undefined) {
    // LC_BUILD_VERSION (0x32), cmdsize=24
    const b = Buffer.alloc(24);
    b.writeUInt32LE(0x32, 0);
    b.writeUInt32LE(24, 4);
    b.writeUInt32LE(opts.platform, 8);
    b.writeUInt32LE((17 << 16) | (0 << 8), 12); // minos 17.0
    b.writeUInt32LE((18 << 16) | (2 << 8), 16); // sdk 18.2
    b.writeUInt32LE(0, 20);
    cmds.push(b);
  }

  if (opts.cryptId !== undefined) {
    // LC_ENCRYPTION_INFO_64 (0x2c), cmdsize=24
    const b = Buffer.alloc(24);
    b.writeUInt32LE(0x2c, 0);
    b.writeUInt32LE(24, 4);
    b.writeUInt32LE(0x4000, 8); // cryptoff
    b.writeUInt32LE(0x1000, 12); // cryptsize
    b.writeUInt32LE(opts.cryptId, 16);
    b.writeUInt32LE(0, 20);
    cmds.push(b);
  }

  for (const dylib of opts.dylibs ?? []) {
    // LC_LOAD_DYLIB (0x0c)
    const strBuf = Buffer.from(`${dylib}\0`, 'utf8');
    const alignedSize = Math.ceil((24 + strBuf.length) / 8) * 8;
    const b = Buffer.alloc(alignedSize);
    b.writeUInt32LE(0x0c, 0);
    b.writeUInt32LE(alignedSize, 4);
    b.writeUInt32LE(24, 8); // name offset
    strBuf.copy(b, 24);
    cmds.push(b);
  }

  const cmdsBuf = Buffer.concat(cmds);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0); // MH_MAGIC_64
  header.writeUInt32LE(opts.cpuType ?? 0x0100000c, 4); // CPU_TYPE_ARM64
  header.writeUInt32LE(0, 8);
  header.writeUInt32LE(2, 12); // MH_EXECUTE
  header.writeUInt32LE(cmds.length, 16);
  header.writeUInt32LE(cmdsBuf.length, 20);
  header.writeUInt32LE(0, 24);
  header.writeUInt32LE(0, 28);

  return Buffer.concat([header, cmdsBuf]);
}

describe('ipa-loader: security & validation', () => {
  test('rejects zip-slip path traversal (..)', () => {
    const { ipaPath, dir } = makeTempIpa({
      'Payload/Evil.app/Info.plist': makeXmlPlist({ CFBundleIdentifier: 'com.evil.app' }),
      'Payload/../../../tmp/pwned.txt': 'evil',
    });
    try {
      expect(() => inspectIpa(ipaPath)).toThrow(IpaSecurityError);
      try {
        inspectIpa(ipaPath);
      } catch (err) {
        expect(err).toBeInstanceOf(IpaSecurityError);
        expect((err as IpaSecurityError).code).toBe('ZIP_SLIP');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects absolute entry paths', () => {
    const { ipaPath, dir } = makeTempIpa({
      '/etc/passwd': 'nope',
    });
    try {
      expect(() => inspectIpa(ipaPath)).toThrow(IpaSecurityError);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects archives exceeding maxUncompressedBytes', () => {
    const { ipaPath, dir } = makeTempIpa({
      'Payload/Big.app/Info.plist': makeXmlPlist({ CFBundleIdentifier: 'com.big.app' }),
      'Payload/Big.app/blob.bin': Buffer.alloc(8192, 0x41),
    });
    try {
      expect(() => inspectIpa(ipaPath, { maxUncompressedBytes: 1024 })).toThrow(IpaSecurityError);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects non-ZIP or missing Payload/ archives with IpaValidationError', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-ipa-bad-'));
    try {
      const fake = path.join(dir, 'bad.ipa');
      fs.writeFileSync(fake, 'not a zip file');
      expect(() => inspectIpa(fake)).toThrow(IpaValidationError);

      const noPayload = path.join(dir, 'nopayload.ipa');
      fs.writeFileSync(noPayload, createZipArchive({ 'README.txt': 'hello' }));
      expect(() => inspectIpa(noPayload)).toThrow(IpaValidationError);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ipa-loader: Info.plist, Mach-O, and framework detection', () => {
  test('parses XML Info.plist and detects React Native plain-JS vs Hermes bytecode', () => {
    const plain = makeTempIpa({
      'Payload/Calc.app/Info.plist': makeXmlPlist({
        CFBundleIdentifier: 'com.example.calc',
        CFBundleDisplayName: 'Calculator',
        CFBundleShortVersionString: '1.2.0',
        CFBundleVersion: '42',
        CFBundleExecutable: 'Calc',
        MinimumOSVersion: '16.0',
      }),
      'Payload/Calc.app/Calc': makeSyntheticMachO64({
        platform: 2,
        cryptId: 0,
        dylibs: ['/System/Library/Frameworks/UIKit.framework/UIKit'],
      }),
      'Payload/Calc.app/main.jsbundle': 'console.log("hello rn");',
    });

    const hermesMagic = Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f, 0x00, 0x00]);
    const hermes = makeTempIpa({
      'Payload/HermesApp.app/Info.plist': makeXmlPlist({
        CFBundleIdentifier: 'com.example.hermes',
        CFBundleName: 'HermesApp',
      }),
      'Payload/HermesApp.app/main.jsbundle': hermesMagic,
    });

    try {
      const infoPlain = inspectIpa(plain.ipaPath);
      expect(infoPlain.metadata.bundleId).toBe('com.example.calc');
      expect(infoPlain.metadata.displayName).toBe('Calculator');
      expect(infoPlain.metadata.version).toBe('1.2.0');
      expect(infoPlain.payload.framework).toBe('react-native');
      expect(infoPlain.payload.rnBundleFormat).toBe('plain-js');
      expect(infoPlain.machO?.architectures).toEqual(['arm64']);
      expect(infoPlain.machO?.isDeviceOnly).toBe(true);
      expect(infoPlain.machO?.isEncrypted).toBe(false);

      const infoHermes = inspectIpa(hermes.ipaPath);
      expect(infoHermes.payload.framework).toBe('react-native');
      expect(infoHermes.payload.rnBundleFormat).toBe('hermes-bytecode');
    } finally {
      fs.rmSync(plain.dir, { recursive: true, force: true });
      fs.rmSync(hermes.dir, { recursive: true, force: true });
    }
  });

  test('detects Capacitor, Flutter, Native SwiftUI, FairPlay encryption, and simulator slice', () => {
    const cap = makeTempIpa({
      'Payload/CapApp.app/Info.plist': makeXmlPlist({
        CFBundleIdentifier: 'io.ionic.capapp',
        CFBundleName: 'CapApp',
      }),
      'Payload/CapApp.app/capacitor.config.json': JSON.stringify({ appId: 'io.ionic.capapp', appName: 'CapApp' }),
      'Payload/CapApp.app/public/index.html': '<!doctype html><html><body><h1>Hi</h1></body></html>',
    });

    const encryptedSwiftUI = makeTempIpa({
      'Payload/StoreApp.app/Info.plist': makeXmlPlist({
        CFBundleIdentifier: 'com.apple.storeapp',
        CFBundleExecutable: 'StoreApp',
      }),
      'Payload/StoreApp.app/StoreApp': makeSyntheticMachO64({
        platform: 2,
        cryptId: 1, // FairPlay encrypted!
        dylibs: ['/System/Library/Frameworks/SwiftUI.framework/SwiftUI'],
      }),
    });

    const simMachO = inspectMachOBuffer(
      makeSyntheticMachO64({
        cpuType: 0x0100000c,
        platform: 7, // PLATFORM_IOSSIMULATOR
        cryptId: 0,
        dylibs: ['/System/Library/Frameworks/UIKit.framework/UIKit'],
      }),
      '/tmp/SimApp'
    );

    try {
      const capInfo = inspectIpa(cap.ipaPath);
      expect(capInfo.payload.framework).toBe('capacitor');
      expect(capInfo.payload.webEntryHtmlPath).toBeTruthy();

      const storeInfo = inspectIpa(encryptedSwiftUI.ipaPath);
      expect(storeInfo.payload.framework).toBe('native-swiftui');
      expect(storeInfo.machO?.isEncrypted).toBe(true);
      expect(storeInfo.machO?.linkedFrameworks).toContain('SwiftUI');

      expect(simMachO?.isSimulatorCompatible).toBe(true);
      expect(simMachO?.isDeviceOnly).toBe(false);
      expect(simMachO?.platforms).toEqual(['ios-simulator']);
    } finally {
      fs.rmSync(cap.dir, { recursive: true, force: true });
      fs.rmSync(encryptedSwiftUI.dir, { recursive: true, force: true });
    }
  });

  test('extractAndInspectIpa cleans up its temp directory reliably', () => {
    const { ipaPath, dir } = makeTempIpa({
      'Payload/Clean.app/Info.plist': makeXmlPlist({ CFBundleIdentifier: 'com.clean.app' }),
    });
    try {
      const handle = extractAndInspectIpa(ipaPath);
      const extractedRoot = handle.extractDir;
      expect(fs.existsSync(extractedRoot)).toBe(true);
      handle.cleanup();
      expect(fs.existsSync(extractedRoot)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('parses XML entities in Info.plist', () => {
    const parsed = parsePlistBuffer(
      Buffer.from(
        makeXmlPlist({
          CFBundleDisplayName: 'Tom &amp; Jerry &lt;iOS&gt;',
        }),
        'utf8'
      )
    );
    expect(parsed.CFBundleDisplayName).toBe('Tom & Jerry <iOS>');
  });

  test('parses Hermes .hbc bytecode header metadata', () => {
    const hbc = Buffer.alloc(80);
    Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f]).copy(hbc, 0);
    hbc.writeUInt32LE(96, 8); // version 96
    hbc.writeUInt32LE(4096, 32); // fileLength
    hbc.writeUInt32LE(42, 40); // functionCount
    hbc.writeUInt32LE(310, 52); // stringCount
    hbc.writeUInt32LE(12, 72); // cjsModuleCount

    const info = parseHermesBytecodeHeader(hbc);
    expect(info).not.toBeNull();
    expect(info?.version).toBe(96);
    expect(info?.fileLength).toBe(4096);
    expect(info?.functionCount).toBe(42);
    expect(info?.stringCount).toBe(310);
    expect(info?.cjsModuleCount).toBe(12);
  });

  test('decrushes Apple CgBI PNG into standard RGBA PNG', () => {
    // Build a 1x1 CgBI PNG with BGRA pixel (B=0x11, G=0x22, R=0x33, A=0xFF)
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length, 0);
      return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 8; // 8-bit
    ihdr[9] = 6; // RGBA
    const rawScanline = Buffer.from([0, 0x11, 0x22, 0x33, 0xff]); // filter=0, B, G, R, A
    const rawDeflated = zlib.deflateRawSync(rawScanline);
    const cgbiPng = Buffer.concat([
      sig,
      chunk('CgBI', Buffer.from([0x50, 0x00, 0x20, 0x06])),
      chunk('IHDR', ihdr),
      chunk('IDAT', rawDeflated),
      chunk('IEND', Buffer.alloc(0)),
    ]);

    const decrushed = decrushCgbiPng(cgbiPng);
    expect(decrushed).not.toBeNull();
    // First chunk after signature must now be IHDR, not CgBI
    expect(decrushed!.subarray(12, 16).toString('ascii')).toBe('IHDR');
  });
});
