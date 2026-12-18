import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TauriProjectScanError,
  locateTauriProject,
  parseCargoToml,
  parseTauriConfig,
  scanRustCommands,
  scanTauriProject,
} from '../src/project-scanner.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Tauri Project Scanner (Task 6)', () => {
  describe('project detection & non-Tauri rejection', () => {
    test('locates standard src-tauri/tauri.conf.json + src-tauri/Cargo.toml layout', () => {
      const dir = makeTempDir('op-tauri-std-');
      writeFile(path.join(dir, 'src-tauri/tauri.conf.json'), JSON.stringify({ productName: 'StdApp' }));
      writeFile(
        path.join(dir, 'src-tauri/Cargo.toml'),
        `[package]\nname = "std-app"\nversion = "0.1.0"\nedition = "2021"\n`
      );

      const loc = locateTauriProject(dir);
      expect(loc).not.toBeNull();
      expect(loc?.projectDir).toBe(path.resolve(dir));
      expect(loc?.tauriDir).toBe(path.join(path.resolve(dir), 'src-tauri'));
      expect(loc?.configPath).toBe(path.join(path.resolve(dir), 'src-tauri', 'tauri.conf.json'));
      expect(loc?.cargoTomlPath).toBe(path.join(path.resolve(dir), 'src-tauri', 'Cargo.toml'));
    });

    test('locates root tauri.conf.json + src-tauri/Cargo.toml layout', () => {
      const dir = makeTempDir('op-tauri-root-conf-');
      writeFile(path.join(dir, 'tauri.conf.json'), JSON.stringify({ productName: 'RootConfApp' }));
      writeFile(
        path.join(dir, 'src-tauri/Cargo.toml'),
        `[package]\nname = "root-conf-app"\nversion = "0.1.0"\n`
      );

      const loc = locateTauriProject(dir);
      expect(loc).not.toBeNull();
      expect(loc?.configPath).toBe(path.join(path.resolve(dir), 'tauri.conf.json'));
      expect(loc?.cargoTomlPath).toBe(path.join(path.resolve(dir), 'src-tauri', 'Cargo.toml'));
    });

    test('rejects RN/Expo, SwiftUI, Android, plain Vite, and empty directories', () => {
      // RN / Expo
      const rnDir = makeTempDir('op-non-tauri-rn-');
      writeFile(
        path.join(rnDir, 'package.json'),
        JSON.stringify({ name: 'rn-app', dependencies: { 'react-native': '0.76.0', expo: '^52.0.0' } })
      );
      expect(locateTauriProject(rnDir)).toBeNull();
      expect(() => scanTauriProject(rnDir)).toThrow(TauriProjectScanError);

      // SwiftUI
      const swiftDir = makeTempDir('op-non-tauri-swift-');
      writeFile(path.join(swiftDir, 'ContentView.swift'), 'import SwiftUI\nstruct ContentView: View {}\n');
      expect(locateTauriProject(swiftDir)).toBeNull();

      // Android Gradle
      const androidDir = makeTempDir('op-non-tauri-android-');
      writeFile(path.join(androidDir, 'build.gradle.kts'), 'plugins { id("com.android.application") }\n');
      expect(locateTauriProject(androidDir)).toBeNull();

      // Plain Vite app without src-tauri
      const viteDir = makeTempDir('op-non-tauri-vite-');
      writeFile(
        path.join(viteDir, 'package.json'),
        JSON.stringify({ name: 'plain-vite', devDependencies: { vite: '^6.0.0' } })
      );
      writeFile(path.join(viteDir, 'index.html'), '<html><body>Hello</body></html>');
      expect(locateTauriProject(viteDir)).toBeNull();

      // Empty directory
      const emptyDir = makeTempDir('op-non-tauri-empty-');
      expect(locateTauriProject(emptyDir)).toBeNull();

      // Non-existent directory
      expect(locateTauriProject(path.join(emptyDir, 'does-not-exist'))).toBeNull();
    });
  });

  describe('tauri.conf.json v2 and v1 parsing', () => {
    test('parses Tauri v2 schema with object beforeDevCommand and multiple windows', () => {
      const dir = makeTempDir('op-tauri-v2-');
      const confPath = path.join(dir, 'src-tauri/tauri.conf.json');
      writeFile(
        confPath,
        JSON.stringify({
          $schema: 'https://schema.tauri.app/config/2',
          productName: 'OpenPeach Tauri Demo',
          version: '2.3.1',
          identifier: 'dev.openpeach.tauridemo',
          build: {
            beforeDevCommand: { script: 'bun run dev', cwd: 'frontend' },
            beforeBuildCommand: 'bun run build',
            devUrl: 'http://localhost:1420',
            frontendDist: '../dist',
          },
          app: {
            withGlobalTauri: true,
            windows: [
              {
                label: 'main',
                title: 'Main Window',
                width: 1280,
                height: 800,
                resizable: true,
                decorations: true,
              },
              {
                label: 'settings',
                title: 'Settings',
                width: 640,
                height: 480,
                resizable: false,
                decorations: false,
                url: '/settings',
              },
            ],
          },
        })
      );

      const cfg = parseTauriConfig(confPath);
      expect(cfg.tauriVersion).toBe('v2');
      expect(cfg.productName).toBe('OpenPeach Tauri Demo');
      expect(cfg.version).toBe('2.3.1');
      expect(cfg.identifier).toBe('dev.openpeach.tauridemo');
      expect(cfg.build.devUrl).toBe('http://localhost:1420');
      expect(cfg.build.beforeDevCommand).toBe('bun run dev');
      expect(cfg.build.beforeDevCommandCwd).toBe('frontend');
      expect(cfg.build.beforeBuildCommand).toBe('bun run build');
      expect(cfg.build.frontendDist).toBe('../dist');
      expect(cfg.withGlobalTauri).toBe(true);
      expect(cfg.windows).toHaveLength(2);
      expect(cfg.windows[0]).toEqual({
        label: 'main',
        title: 'Main Window',
        width: 1280,
        height: 800,
        resizable: true,
        fullscreen: false,
        decorations: true,
        url: null,
      });
      expect(cfg.windows[1]).toEqual({
        label: 'settings',
        title: 'Settings',
        width: 640,
        height: 480,
        resizable: false,
        fullscreen: false,
        decorations: false,
        url: '/settings',
      });
    });

    test('parses Tauri v1 fallback schema (tauri.windows, build.devPath, build.distDir, package.productName)', () => {
      const dir = makeTempDir('op-tauri-v1-');
      const confPath = path.join(dir, 'src-tauri/tauri.conf.json');
      writeFile(
        confPath,
        JSON.stringify({
          package: {
            productName: 'LegacyV1App',
            version: '1.5.0',
          },
          build: {
            beforeDevCommand: 'npm run dev',
            beforeBuildCommand: 'npm run build',
            devPath: 'http://localhost:5173',
            distDir: '../dist',
            withGlobalTauri: true,
          },
          tauri: {
            bundle: {
              identifier: 'com.example.legacyv1',
            },
            windows: [
              {
                title: 'Legacy Window',
                width: 1024,
                height: 768,
              },
            ],
          },
        })
      );

      const cfg = parseTauriConfig(confPath);
      expect(cfg.tauriVersion).toBe('v1');
      expect(cfg.productName).toBe('LegacyV1App');
      expect(cfg.version).toBe('1.5.0');
      expect(cfg.identifier).toBe('com.example.legacyv1');
      expect(cfg.build.devUrl).toBe('http://localhost:5173');
      expect(cfg.build.beforeDevCommand).toBe('npm run dev');
      expect(cfg.build.frontendDist).toBe('../dist');
      expect(cfg.withGlobalTauri).toBe(true);
      expect(cfg.windows).toHaveLength(1);
      expect(cfg.windows[0].label).toBe('main');
      expect(cfg.windows[0].title).toBe('Legacy Window');
      expect(cfg.windows[0].width).toBe(1024);
      expect(cfg.windows[0].height).toBe(768);
    });

    test('throws TauriProjectScanError with file path and JSON parse detail on malformed tauri.conf.json', () => {
      const dir = makeTempDir('op-tauri-malformed-');
      const confPath = path.join(dir, 'src-tauri/tauri.conf.json');
      writeFile(confPath, '{ "productName": "Broken", }');

      let caught: unknown = null;
      try {
        parseTauriConfig(confPath);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(TauriProjectScanError);
      const scanErr = caught as TauriProjectScanError;
      expect(scanErr.filePath).toBe(path.resolve(confPath));
      expect(scanErr.message).toContain(path.resolve(confPath));
      expect(scanErr.message).toContain('Malformed tauri.conf.json');

      // Non-object JSON top-level
      const arrayConfPath = path.join(dir, 'src-tauri/array.conf.json');
      writeFile(arrayConfPath, '["not", "an", "object"]');
      expect(() => parseTauriConfig(arrayConfPath)).toThrow(TauriProjectScanError);
    });
  });

  describe('Cargo.toml inspection', () => {
    test('extracts package metadata, [lib], [[bin]], dependencies, path deps, and tauri plugins', () => {
      const dir = makeTempDir('op-tauri-cargo-');
      const cargoPath = path.join(dir, 'src-tauri/Cargo.toml');
      writeFile(
        cargoPath,
        `# Tauri backend manifest
[package]
name = "demo-backend"
version = "0.2.0"
edition = "2021"
default-run = "demo-backend"

[lib]
name = "demo_backend_lib"
crate-type = ["staticlib", "cdylib", "rlib"]
path = "src/lib.rs"

[[bin]]
name = "demo-backend"
path = "src/main.rs"

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2.1.0", features = [
  "devtools",
  "protocol-asset"
] }
tauri-plugin-shell = "2.0"
tauri-plugin-fs = { version = "2.2", features = ["watch"] }
serde = { version = "1", features = ["derive"] }
shared-core = { path = "../crates/shared-core" }

[dependencies.serde_json]
version = "1.0"
`
      );

      const cargo = parseCargoToml(cargoPath);
      expect(cargo.packageName).toBe('demo-backend');
      expect(cargo.packageVersion).toBe('0.2.0');
      expect(cargo.edition).toBe('2021');
      expect(cargo.defaultRun).toBe('demo-backend');
      expect(cargo.libName).toBe('demo_backend_lib');
      expect(cargo.libPath).toBe('src/lib.rs');
      expect(cargo.bins).toEqual([{ name: 'demo-backend', path: 'src/main.rs' }]);
      expect(cargo.tauriDependencyVersion).toBe('2.1.0');
      expect(cargo.tauriPlugins).toEqual(['tauri-plugin-fs', 'tauri-plugin-shell']);

      const tauriDep = cargo.dependencies.find((d) => d.name === 'tauri');
      expect(tauriDep?.features).toEqual(['devtools', 'protocol-asset']);

      const pathDep = cargo.dependencies.find((d) => d.name === 'shared-core');
      expect(pathDep?.path).toBe('../crates/shared-core');

      const serdeJson = cargo.dependencies.find((d) => d.name === 'serde_json');
      expect(serdeJson?.version).toBe('1.0');
    });
  });

  describe('Rust #[tauri::command] discovery & generate_handler! scanning', () => {
    test('discovers private, pub, async, rename_all, Result, State, AppHandle, Window, and multi-file commands', () => {
      const dir = makeTempDir('op-tauri-rust-scan-');
      const srcDir = path.join(dir, 'src-tauri/src');

      writeFile(
        path.join(srcDir, 'lib.rs'),
        `mod commands;

use std::sync::Mutex;
use tauri::{AppHandle, State, Window};

pub struct CounterState(pub Mutex<i32>);

// Commented-out command must NOT be discovered:
// #[tauri::command]
// fn commented_out() -> String { "nope".into() }

/*
  Nested block comment:
  /* #[tauri::command] fn nested_comment_cmd() {} */
*/

#[tauri::command]
fn greet(user_name: String) -> String {
    let fake = "#[tauri::command] fn inside_string() {}";
    let raw_fake = r#"#[tauri::command] fn inside_raw_string() {}"#;
    format!("Hello, {}! ({}{})", user_name, fake.len(), raw_fake.len())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_profile(
    mut user_id: u64,
    display_name: String,
    state: State<'_, CounterState>,
) -> Result<String, String> {
    let _ = (&mut user_id, &state);
    Ok(display_name)
}

#[tauri::command(async)]
pub(crate) fn inspect_window<R: tauri::Runtime>(
    app: AppHandle<R>,
    win: Window<R>,
    extra_tags: std::collections::HashMap<String, Vec<Option<i32>>>,
) -> tauri::Result<bool>
where
    R: Send,
{
    let _ = (app, win, extra_tags);
    Ok(true)
}

mod inline_mod {
    #[tauri::command]
    #[allow(dead_code)]
    pub fn ping() {}
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            greet,
            update_profile,
            inspect_window,
            inline_mod::ping,
            commands::auth::login,
            crate::commands::status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
`
      );

      writeFile(
        path.join(srcDir, 'commands/mod.rs'),
        `pub mod auth;

use tauri::command;

#[command]
pub fn status() -> &'static str {
    "ok"
}

#[tauri::command]
fn unregistered_helper(flag: bool) -> bool {
    flag
}
`
      );

      writeFile(
        path.join(srcDir, 'commands/auth.rs'),
        `#[tauri::command]
pub async fn login(
    email_address: String,
    window: tauri::WebviewWindow,
) -> std::result::Result<String, String> {
    let _ = window;
    Ok(email_address)
}
`
      );

      const { commands, registeredHandlers, rustFiles } = scanRustCommands(srcDir);

      expect(rustFiles).toHaveLength(3);
      expect(registeredHandlers.map((h) => h.commandName)).toEqual([
        'greet',
        'update_profile',
        'inspect_window',
        'ping',
        'login',
        'status',
      ]);

      const byName = new Map(commands.map((c) => [c.name, c]));
      expect(Array.from(byName.keys()).sort()).toEqual([
        'greet',
        'inspect_window',
        'login',
        'ping',
        'status',
        'unregistered_helper',
        'update_profile',
      ]);

      // 1. Private sync fn with default camelCase JS arg mapping
      const greet = byName.get('greet')!;
      expect(greet.visibility).toBe('private');
      expect(greet.isPublic).toBe(false);
      expect(greet.isAsync).toBe(false);
      expect(greet.renameAll).toBeNull();
      expect(greet.params).toEqual([
        {
          name: 'user_name',
          jsName: 'userName',
          rustType: 'String',
          kind: 'arg',
          isInjected: false,
        },
      ]);
      expect(greet.args).toHaveLength(1);
      expect(greet.usesState).toBe(false);
      expect(greet.usesAppHandle).toBe(false);
      expect(greet.usesWindow).toBe(false);
      expect(greet.unsupportedInjectedParams).toEqual([]);
      expect(greet.returnType).toBe('String');
      expect(greet.returnsResult).toBe(false);
      expect(greet.modulePath).toEqual([]);
      expect(greet.qualifiedPath).toBe('greet');
      expect(greet.registeredInHandler).toBe(true);

      // 2. pub async fn with rename_all = "snake_case", mut param, State<'_, CounterState>, Result<T, E>
      const updateProfile = byName.get('update_profile')!;
      expect(updateProfile.visibility).toBe('pub');
      expect(updateProfile.isPublic).toBe(true);
      expect(updateProfile.isAsync).toBe(true);
      expect(updateProfile.renameAll).toBe('snake_case');
      expect(updateProfile.args.map((a) => ({ name: a.name, jsName: a.jsName, type: a.rustType }))).toEqual([
        { name: 'user_id', jsName: 'user_id', type: 'u64' },
        { name: 'display_name', jsName: 'display_name', type: 'String' },
      ]);
      expect(updateProfile.usesState).toBe(true);
      const stateParam = updateProfile.params.find((p) => p.kind === 'state');
      expect(stateParam?.stateInnerType).toBe('CounterState');
      expect(updateProfile.returnType).toBe('Result<String, String>');
      expect(updateProfile.returnsResult).toBe(true);
      expect(updateProfile.registeredInHandler).toBe(true);

      // 3. #[tauri::command(async)] + pub(crate) + generics + where + AppHandle + Window + nested generic arg
      const inspectWindow = byName.get('inspect_window')!;
      expect(inspectWindow.visibility).toBe('pub(crate)');
      expect(inspectWindow.isAsync).toBe(true);
      expect(inspectWindow.usesAppHandle).toBe(true);
      expect(inspectWindow.usesWindow).toBe(true);
      expect(inspectWindow.unsupportedInjectedParams).toEqual(['AppHandle', 'Window']);
      expect(inspectWindow.args).toHaveLength(1);
      expect(inspectWindow.args[0].jsName).toBe('extraTags');
      expect(inspectWindow.args[0].rustType).toBe('std::collections::HashMap<String, Vec<Option<i32>>>');
      expect(inspectWindow.returnType).toBe('tauri::Result<bool>');
      expect(inspectWindow.returnsResult).toBe(true);
      expect(inspectWindow.registeredInHandler).toBe(true);

      // 4. Inline mod command with extra #[allow(dead_code)] attribute and unit return type
      const ping = byName.get('ping')!;
      expect(ping.modulePath).toEqual(['inline_mod']);
      expect(ping.qualifiedPath).toBe('inline_mod::ping');
      expect(ping.returnType).toBeNull();
      expect(ping.returnsResult).toBe(false);
      expect(ping.registeredInHandler).toBe(true);

      // 5. Submodule commands/mod.rs with imported `#[command]`
      const status = byName.get('status')!;
      expect(status.modulePath).toEqual(['commands']);
      expect(status.qualifiedPath).toBe('commands::status');
      expect(status.relativeFilePath).toBe('commands/mod.rs');
      expect(status.registeredInHandler).toBe(true);

      // 6. Unregistered command is discovered with registeredInHandler: false
      const unregistered = byName.get('unregistered_helper')!;
      expect(unregistered.registeredInHandler).toBe(false);

      // 7. Nested submodule commands/auth.rs with WebviewWindow
      const login = byName.get('login')!;
      expect(login.modulePath).toEqual(['commands', 'auth']);
      expect(login.qualifiedPath).toBe('commands::auth::login');
      expect(login.usesWindow).toBe(true);
      expect(login.unsupportedInjectedParams).toEqual(['WebviewWindow']);
      expect(login.returnsResult).toBe(true);
      expect(login.registeredInHandler).toBe(true);
    });
  });

  describe('end-to-end scanTauriProject (crate structure & mobile targets)', () => {
    test('scans a full Tauri v2 project with lib+bin structure and mobile gen/ targets', () => {
      const dir = makeTempDir('op-tauri-full-');
      writeFile(
        path.join(dir, 'src-tauri/tauri.conf.json'),
        JSON.stringify({
          productName: 'FullDemo',
          identifier: 'dev.openpeach.fulldemo',
          build: { devUrl: 'http://127.0.0.1:1420', beforeDevCommand: 'bun run dev' },
          app: { windows: [{ title: 'FullDemo', width: 1100, height: 700 }] },
        })
      );
      writeFile(
        path.join(dir, 'src-tauri/Cargo.toml'),
        `[package]\nname = "full-demo"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\ntauri = "2"\n`
      );
      writeFile(
        path.join(dir, 'src-tauri/src/lib.rs'),
        `#[tauri::command]\nfn hello(name: String) -> String { format!("Hi {}", name) }\n\npub fn run() {\n  let _ = tauri::generate_handler![hello];\n}\n`
      );
      writeFile(path.join(dir, 'src-tauri/src/main.rs'), `fn main() { full_demo::run(); }\n`);
      fs.mkdirSync(path.join(dir, 'src-tauri/gen/apple'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'src-tauri/gen/android'), { recursive: true });

      const result = scanTauriProject(dir);
      expect(result.kind).toBe('tauri');
      expect(result.config.productName).toBe('FullDemo');
      expect(result.config.tauriVersion).toBe('v2');
      expect(result.cargo.packageName).toBe('full-demo');
      expect(result.crateStructure.kind).toBe('lib-and-bin');
      expect(result.crateStructure.hasLibRs).toBe(true);
      expect(result.crateStructure.hasMainRs).toBe(true);
      expect(result.mobileTargets.apple).toBe(true);
      expect(result.mobileTargets.android).toBe(true);
      expect(result.commands).toHaveLength(1);
      expect(result.commands[0].name).toBe('hello');
      expect(result.commands[0].registeredInHandler).toBe(true);
    });

    test('scans a bin-only Tauri v1 project (main.rs only, no mobile targets)', () => {
      const dir = makeTempDir('op-tauri-bin-only-');
      writeFile(
        path.join(dir, 'src-tauri/tauri.conf.json'),
        JSON.stringify({
          package: { productName: 'BinOnlyApp', version: '1.0.0' },
          build: { devPath: 'http://localhost:3000', distDir: '../build' },
          tauri: { windows: [{ title: 'BinOnlyApp', width: 900, height: 600 }] },
        })
      );
      writeFile(
        path.join(dir, 'src-tauri/Cargo.toml'),
        `[package]\nname = "bin-only"\nversion = "1.0.0"\nedition = "2021"\n\n[dependencies]\ntauri = "1.6"\n`
      );
      writeFile(
        path.join(dir, 'src-tauri/src/main.rs'),
        `#[tauri::command]\nfn add(a: i32, b: i32) -> i32 { a + b }\n\nfn main() {\n  let _ = tauri::generate_handler![add];\n}\n`
      );

      const result = scanTauriProject(dir);
      expect(result.config.tauriVersion).toBe('v1');
      expect(result.crateStructure.kind).toBe('bin-only');
      expect(result.crateStructure.hasLibRs).toBe(false);
      expect(result.crateStructure.hasMainRs).toBe(true);
      expect(result.mobileTargets.apple).toBe(false);
      expect(result.mobileTargets.android).toBe(false);
      expect(result.commands).toHaveLength(1);
      expect(result.commands[0].name).toBe('add');
      expect(result.commands[0].args.map((a) => a.name)).toEqual(['a', 'b']);
    });
  });
});
