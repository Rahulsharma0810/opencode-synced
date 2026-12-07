import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findBrokenImports, formatDoctorReport, runDoctorChecks } from './doctor.js';

let root: string;

function write(rel: string, content: string) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function initRepo(): string {
  git('init', '-q');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('findBrokenImports', () => {
  it('flags static, dynamic and side-effect imports that do not resolve', () => {
    write('dist/a.js', "import { x } from './b.js';\nconst m = await import('./gone.js');\nimport './side.js';\n");
    write('dist/b.js', 'export const x = 1;\n');
    const { broken, checked } = findBrokenImports(path.join(root, 'dist'));
    expect(checked).toBe(2);
    expect(broken).toEqual(['a.js -> ./gone.js', 'a.js -> ./side.js']);
  });

  it('ignores bare package imports and resolves directories', () => {
    write('dist/a.js', "import fs from 'node:fs';\nimport { y } from './sub/index.js';\n");
    write('dist/sub/index.js', 'export const y = 1;\n');
    expect(findBrokenImports(path.join(root, 'dist')).broken).toEqual([]);
  });
});

describe('runDoctorChecks', () => {
  it('passes when build sha equals HEAD and imports resolve', () => {
    write('src/a.ts', 'export const a = 1;\n');
    write('dist/a.js', 'export const a = 1;\n');
    write('package.json', '{"version":"1.0.0"}\n');
    const sha = initRepo();
    write('dist/BUILD_INFO.json', JSON.stringify({ sha, dirty: false, builtAt: 'now', version: '1.0.0' }));
    const report = runDoctorChecks(root);
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
    expect(formatDoctorReport(report)).toContain('RESULT: ok');
  });

  it('reports sha drift, missing dist output and missing stamp', () => {
    write('src/a.ts', 'export const a = 1;\n');
    write('src/optional.ts', 'export const o = 1;\n');
    write('dist/a.js', "import './optional.js';\n");
    initRepo();
    write('dist/BUILD_INFO.json', JSON.stringify({ sha: 'deadbeef', dirty: false, builtAt: 'now', version: '1' }));
    const drift = runDoctorChecks(root);
    expect(drift.ok).toBe(false);
    expect(drift.issues.join('\n')).toContain('build sha deadbeef != checkout HEAD');
    expect(drift.issues.join('\n')).toContain('unresolved import in dist: a.js -> ./optional.js');
    expect(drift.issues.join('\n')).toContain('src file has no dist output: optional.js');

    fs.rmSync(path.join(root, 'dist', 'BUILD_INFO.json'));
    expect(runDoctorChecks(root).issues.join('\n')).toContain('BUILD_INFO.json missing');
  });

  it('fails when dist is missing', () => {
    expect(runDoctorChecks(root).ok).toBe(false);
  });
});
