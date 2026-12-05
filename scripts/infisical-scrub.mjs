#!/usr/bin/env node
// Replace plaintext copies of rendered Infisical secrets in config files with {file:...} placeholders.
//   node infisical-scrub.mjs [--check] FILE...
// Secrets come from the rendered directory (default ~/.opencode-secrets). Prints names and counts only.
// A backup of each changed file goes to ~/.infisical-identity/backups (0700), not next to the file,
// because the backup still contains the old plaintext.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const dir = process.env.OPENCODE_SECRETS_DIR || path.join(home, '.opencode-secrets');
const args = process.argv.slice(2);
const check = args.includes('--check');
const files = args.filter((a) => !a.startsWith('--'));
if (files.length === 0) {
  console.error('usage: infisical-scrub.mjs [--check] FILE...');
  process.exit(2);
}

const secrets = [];
for (const name of await fs.readdir(dir)) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
  const value = (await fs.readFile(path.join(dir, name), 'utf8')).trim();
  if (value.length >= 8) secrets.push({ name, value });
}
secrets.sort((a, b) => b.value.length - a.value.length);

let dirty = 0;
for (const file of files) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    console.log(`${file}: not found, skipped`);
    continue;
  }
  const hits = [];
  let next = text;
  for (const { name, value } of secrets) {
    const count = next.split(value).length - 1;
    if (count === 0) continue;
    hits.push(`${name} x${count}`);
    next = next.split(value).join(`{file:~/.opencode-secrets/${name}}`);
  }
  if (hits.length === 0) {
    console.log(`${file}: clean`);
    continue;
  }
  dirty += 1;
  if (check) {
    console.log(`${file}: contains ${hits.join(', ')}`);
    continue;
  }
  const backups = path.join(home, '.infisical-identity', 'backups');
  await fs.mkdir(backups, { recursive: true, mode: 0o700 });
  const stat = await fs.stat(file);
  await fs.writeFile(path.join(backups, `${path.basename(file)}.${Date.now()}`), text, { mode: 0o600 });
  await fs.writeFile(file, next, { mode: stat.mode & 0o777 });
  console.log(`${file}: replaced ${hits.join(', ')}`);
}
if (check && dirty > 0) process.exit(1);
