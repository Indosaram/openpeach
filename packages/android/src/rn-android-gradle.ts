/**
 * @openpeach/android — React Native on Android Gradle Native Module Autolinking Bridge
 *
 * Discovers React Native / Expo Android native modules under `node_modules/`,
 * extracts `ReactPackage` Kotlin/Java classes & `android/build.gradle(.kts)` paths,
 * emits autolinked `settings.gradle` includes + `PackageList.java`, and constructs
 * clean Gradle module build invocations.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface DiscoveredRnAndroidModule {
  readonly packageName: string;
  readonly gradleProjectName: string;
  readonly androidDir: string;
  readonly buildGradlePath: string;
  readonly androidPackageId: string | null;
  readonly reactPackageClasses: string[];
  readonly isExpoModule: boolean;
}

export interface RnAndroidGradlePlan {
  readonly projectDir: string;
  readonly modules: DiscoveredRnAndroidModule[];
  readonly settingsGradleSnippet: string;
  readonly packageListJavaSource: string;
  readonly gradleBuildCommand: string[];
}

function sanitizeGradleProjectName(pkgName: string): string {
  return pkgName.replace(/^@/, '').replace(/[\/]/g, '_').replace(/[^A-Za-z0-9_-]/g, '_');
}

function findReactPackageClasses(srcRoot: string): {
  packageId: string | null;
  classes: string[];
} {
  const classes: string[] = [];
  let packageId: string | null = null;
  if (!fs.existsSync(srcRoot)) return { packageId, classes };

  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.name.endsWith('.kt') || ent.name.endsWith('.java')) {
        const content = fs.readFileSync(full, 'utf8');
        const pkgMatch = /^\s*package\s+([A-Za-z0-9_.]+)/m.exec(content);
        const clsRe = /class\s+([A-Za-z_]\w*)[^{]*(?:implements|:)[^{]*(?:ReactPackage|TurboReactPackage|BaseReactPackage)/g;
        let m: RegExpExecArray | null;
        while ((m = clsRe.exec(content)) !== null) {
          const pkg = pkgMatch?.[1];
          if (pkg && !packageId) packageId = pkg;
          classes.push(pkg ? `${pkg}.${m[1]!}` : m[1]!);
        }
      }
    }
  };
  walk(srcRoot);
  return { packageId, classes };
}

function enumerateNodeModules(nmDir: string): Array<{ name: string; dir: string }> {
  const out: Array<{ name: string; dir: string }> = [];
  if (!fs.existsSync(nmDir)) return out;
  const isDirLike = (ent: fs.Dirent, fullPath: string): boolean => {
    if (ent.isDirectory()) return true;
    if (ent.isSymbolicLink()) {
      try {
        return fs.statSync(fullPath).isDirectory();
      } catch {
        return false;
      }
    }
    return false;
  };
  for (const ent of fs.readdirSync(nmDir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(nmDir, ent.name);
    if (ent.name.startsWith('@') && isDirLike(ent, full)) {
      for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
        const subFull = path.join(full, sub.name);
        if (isDirLike(sub, subFull)) out.push({ name: `${ent.name}/${sub.name}`, dir: subFull });
      }
    } else if (isDirLike(ent, full)) {
      out.push({ name: ent.name, dir: full });
    }
  }
  return out;
}

export function discoverRnAndroidModules(projectDir: string): DiscoveredRnAndroidModule[] {
  const root = path.resolve(projectDir);
  const nmDir = path.join(root, 'node_modules');
  const modules: DiscoveredRnAndroidModule[] = [];

  for (const pkg of enumerateNodeModules(nmDir)) {
    const androidDir = path.join(pkg.dir, 'android');
    const buildGroovy = path.join(androidDir, 'build.gradle');
    const buildKts = path.join(androidDir, 'build.gradle.kts');
    const buildGradlePath = fs.existsSync(buildGroovy)
      ? buildGroovy
      : fs.existsSync(buildKts)
        ? buildKts
        : null;
    if (!buildGradlePath) continue;

    const isExpoModule = fs.existsSync(path.join(pkg.dir, 'expo-module.config.json'));
    const { packageId, classes } = findReactPackageClasses(path.join(androidDir, 'src', 'main'));
    let gradleNamespace: string | null = packageId;
    if (!gradleNamespace) {
      const gradleText = fs.readFileSync(buildGradlePath, 'utf8');
      const nsMatch = /\bnamespace\s*=?\s*['"]([^'"]+)['"]/.exec(gradleText);
      if (nsMatch) gradleNamespace = nsMatch[1]!;
    }

    modules.push({
      packageName: pkg.name,
      gradleProjectName: `:${sanitizeGradleProjectName(pkg.name)}`,
      androidDir,
      buildGradlePath,
      androidPackageId: gradleNamespace,
      reactPackageClasses: classes,
      isExpoModule,
    });
  }

  return modules.sort((a, b) => a.packageName.localeCompare(b.packageName));
}

export function buildRnAndroidGradlePlan(
  projectDir: string,
  options: { task?: string } = {}
): RnAndroidGradlePlan {
  const root = path.resolve(projectDir);
  const modules = discoverRnAndroidModules(root);

  const settingsLines = [
    '// Generated by OpenPeach RN Android Gradle Autolinking',
    ...modules.flatMap((m) => [
      `include '${m.gradleProjectName}'`,
      `project('${m.gradleProjectName}').projectDir = new File(${JSON.stringify(m.androidDir)})`,
    ]),
  ];

  const imports = modules.flatMap((m) => m.reactPackageClasses.map((fqcn) => `// linked: ${fqcn}`));
  const instantiations = modules.flatMap((m) =>
    m.reactPackageClasses.map((fqcn) => `      new ${fqcn}()`)
  );
  const packageListJavaSource = [
    'package com.facebook.react;',
    '',
    'import java.util.Arrays;',
    'import java.util.ArrayList;',
    ...imports,
    '',
    'public class PackageList {',
    '  public ArrayList<ReactPackage> getPackages() {',
    '    return new ArrayList<>(Arrays.<ReactPackage>asList(',
    instantiations.join(',\n'),
    '    ));',
    '  }',
    '}',
    '',
  ].join('\n');

  const gradlew = fs.existsSync(path.join(root, 'android', 'gradlew'))
    ? path.join(root, 'android', 'gradlew')
    : 'gradle';

  return {
    projectDir: root,
    modules,
    settingsGradleSnippet: `${settingsLines.join('\n')}\n`,
    packageListJavaSource,
    gradleBuildCommand: [gradlew, options.task ?? ':app:assembleDebug'],
  };
}
