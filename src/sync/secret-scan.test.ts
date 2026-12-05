import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  formatScanReport,
  looksLikeSecretValue,
  normalizeKnownValues,
  scanContent,
  scanPaths,
} from './secret-scan.js';

// Fake credentials built at runtime so no real-looking token sits in the source.
const fakeCf = ['cfast', 'Zk3pQ9vL2mXw8TnB4rYdH7sJ'].join('_');
const fakeHub = ['mcphub', 'a1B2c3D4e5F6g7H8i9J0kLmN'].join('_');
const fakeRandom = 'q8Zr3LmV0xT5bNc7WyH2dFgJ6kP9sA1uE4oI8tRyXwZv';

describe('scanContent', () => {
  it('flags known token prefixes without echoing the value', () => {
    const findings = scanContent(`{"a":"${fakeCf}","b":"Bearer ${fakeHub}"}`, 'cfg.json');
    const rules = findings.map((f) => f.rule);
    expect(rules).toContain('cloudflare-access-secret');
    expect(rules).toContain('mcphub-token');
    expect(JSON.stringify(findings)).not.toContain(fakeCf);
    expect(JSON.stringify(findings)).not.toContain(fakeHub);
  });

  it('flags secret-looking assignments and bare high-entropy tokens in config files', () => {
    const json = scanContent(`{"WIZ_CLIENT_SECRET": "${fakeRandom}"}`, 'opencode.json');
    expect(json.map((f) => f.rule)).toContain('secret-assignment');
    const bare = scanContent(`"id": "${fakeRandom}"`, 'opencode.json');
    expect(bare.map((f) => f.rule)).toContain('high-entropy-token');
    const env = scanContent(`export MCPHUB_TOKEN=${fakeRandom}`, 'x.sh');
    expect(env.map((f) => f.rule)).toContain('secret-assignment');
  });

  it('accepts placeholders, paths, short values and prose', () => {
    const clean = [
      '"Authorization": "Bearer {file:~/.opencode-secrets/MCPHUB_TOKEN}"',
      '"PLAYWRIGHT_MCP_EXTENSION_TOKEN": "{env:opencode_mcp_PLAYWRIGHT_EXTENSION_TOKEN}"',
      '"apiKey": "{file:~/.opencode-secrets/X}"',
      '"token": "/Users/me/.secrets/token"',
      '"max_tokens": 4096',
      'The token is read from the environment.',
      'const secret = config.cfAccessClientSecret',
      'COMMANDS_DIR=/run/opencode-v2/config/opencode/commands/and/more/stuff12',
      'commit 0edac9e8a1b2c3d4e5f60718293a4b5c6d7e8f90',
      '"sha": "da39a3ee5e6b4b0d3255bfef95601890afd80709"',
    ].join('\n');
    expect(scanContent(clean, 'opencode.json')).toEqual([]);
  });

  it('flags a known value anywhere, and honours the allow marker', () => {
    const known = normalizeKnownValues(['plain-but-known-value-1']);
    expect(scanContent('x = plain-but-known-value-1', 'a.txt', { knownValues: known })).toHaveLength(1);
    expect(
      scanContent('x = plain-but-known-value-1 // opencode-synced:allow-secret', 'a.txt', {
        knownValues: known,
      })
    ).toEqual([]);
  });

  it('ignores very short known values', () => {
    expect(normalizeKnownValues(['abc', 'true'])).toEqual([]);
  });
});

describe('looksLikeSecretValue', () => {
  it('rejects placeholders and low-entropy words, accepts random tokens', () => {
    expect(looksLikeSecretValue('{env:FOO_BAR_BAZ_QUX_QUUX}')).toBe(false);
    expect(looksLikeSecretValue('aaaaaaaaaaaaaaaaaaaa')).toBe(false);
    expect(looksLikeSecretValue(fakeRandom)).toBe(true);
  });
});

describe('scanPaths', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scan-'));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('walks directories, skips .git and lockfiles, and reports relative paths', async () => {
    await fs.mkdir(path.join(dir, '.git'));
    await fs.writeFile(path.join(dir, '.git', 'x'), fakeCf);
    await fs.writeFile(path.join(dir, 'package-lock.json'), `{"i":"${fakeRandom}"}`);
    await fs.mkdir(path.join(dir, 'config'));
    await fs.writeFile(path.join(dir, 'config', 'opencode.json'), `{"h":"Bearer ${fakeHub}"}`);
    await fs.writeFile(path.join(dir, 'ok.json'), '{"h":"Bearer {file:~/.opencode-secrets/T}"}');
    const report = await scanPaths([dir], dir);
    expect([...new Set(report.findings.map((f) => f.file))]).toEqual([
      path.join('config', 'opencode.json'),
    ]);
    const text = formatScanReport(report, 'header');
    expect(text).toContain('mcphub-token');
    expect(text).not.toContain(fakeHub);
  });

  it('finds a known value inside synced files', async () => {
    await fs.writeFile(path.join(dir, 'AGENTS.md'), 'use super-secret-value-12345 here');
    const report = await scanPaths([dir], dir, { knownValues: ['super-secret-value-12345'] });
    expect(report.findings[0]?.rule).toBe('known-secret-value');
  });
});
