#!/usr/bin/env node
// Build dist/ without ever leaving it half-written.
//   1. compile into dist.next with typescript's own tsc.js, run by the current runtime
//      (node or bun), so no PATH entry or `#!/usr/bin/env node` shebang is needed,
//   2. copy src/command, stamp BUILD_INFO.json,
//   3. only then replace dist.
// A failed compile (missing typescript, type error) leaves the previous dist untouched.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const next = path.join(root, 'dist.next');
const dist = path.join(root, 'dist');

let tscJs;
try {
  tscJs = createRequire(path.join(root, 'package.json')).resolve('typescript/lib/tsc.js');
} catch {
  console.error('build: typescript is not installed (run `bun install`); dist left untouched');
  process.exit(1);
}

fs.rmSync(next, { recursive: true, force: true });
const result = spawnSync(process.execPath, [tscJs, '-p', 'tsconfig.build.json', '--outDir', next], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) {
  console.error(`build: tsc exited ${result.status ?? result.signal}; dist left untouched`);
  fs.rmSync(next, { recursive: true, force: true });
  process.exit(result.status ?? 1);
}

fs.cpSync(path.join(root, 'src', 'command'), path.join(next, 'command'), { recursive: true });
execFileSync(process.execPath, [path.join(root, 'scripts', 'write-build-info.mjs'), next], { cwd: root, stdio: 'inherit' });

fs.rmSync(dist, { recursive: true, force: true });
fs.renameSync(next, dist);
console.log('build: dist updated');
