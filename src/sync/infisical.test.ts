import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveEnvPlaceholders } from './config.js';
import { extractMcpSecrets } from './mcp-secrets.js';
import {
  collectInfisicalKnownValues,
  infisicalStatus,
  renderSecrets,
  resolveSecretPaths,
} from './infisical.js';

interface FakeState {
  secrets: Array<{ secretKey: string; secretValue: string }>;
  loginCalls: number;
  lastQuery: string;
  failLogin: boolean;
}

describe('infisical render', () => {
  let server: http.Server;
  let dir: string;
  let env: NodeJS.ProcessEnv;
  const state: FakeState = { secrets: [], loginCalls: 0, lastQuery: '', failLogin: false };

  beforeEach(async () => {
    state.secrets = [
      { secretKey: 'MCPHUB_TOKEN', secretValue: 'tok-AAAA-1111-BBBB' },
      { secretKey: 'CF_ACCESS_CLIENT_ID', secretValue: 'cf-id-CCCC-2222' },
      { secretKey: 'bad-name!', secretValue: 'ignored-value-123' },
      { secretKey: 'EMPTY', secretValue: '' },
    ];
    state.loginCalls = 0;
    state.failLogin = false;
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url?.startsWith('/api/v1/auth/universal-auth/login')) {
          state.loginCalls += 1;
          const parsed = JSON.parse(body) as { clientId: string; clientSecret: string };
          if (state.failLogin || parsed.clientSecret !== 'machine-secret') {
            res.statusCode = 401;
            res.end(JSON.stringify({ message: 'Invalid credentials' }));
            return;
          }
          res.end(JSON.stringify({ accessToken: 'access-1' }));
          return;
        }
        if (req.url?.startsWith('/api/v3/secrets/raw')) {
          state.lastQuery = req.url;
          if (req.headers.authorization !== 'Bearer access-1') {
            res.statusCode = 403;
            res.end(JSON.stringify({ message: 'Forbidden' }));
            return;
          }
          res.end(JSON.stringify({ secrets: state.secrets }));
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'infisical-'));
    const identityFile = path.join(dir, 'ident', 'credentials.json');
    await fs.mkdir(path.dirname(identityFile), { recursive: true, mode: 0o700 });
    await fs.writeFile(
      identityFile,
      JSON.stringify({
        siteUrl: `http://127.0.0.1:${port}`,
        clientId: 'machine-id',
        clientSecret: 'machine-secret',
        projectId: 'proj-1',
        environment: 'prod',
      }),
      { mode: 0o600 }
    );
    env = {
      ...process.env,
      OPENCODE_INFISICAL_IDENTITY_FILE: identityFile,
      OPENCODE_SECRETS_DIR: path.join(dir, 'secrets'),
      HOME: dir,
    };
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('writes one 0600 file per valid secret into a 0700 directory and never returns values', async () => {
    const result = await renderSecrets(env);
    expect(result.names).toEqual(['CF_ACCESS_CLIENT_ID', 'MCPHUB_TOKEN']);
    expect(JSON.stringify(result)).not.toContain('tok-AAAA');
    const target = path.join(dir, 'secrets');
    expect((await fs.stat(target)).mode & 0o777).toBe(0o700);
    const file = path.join(target, 'MCPHUB_TOKEN');
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect(await fs.readFile(file, 'utf8')).toBe('tok-AAAA-1111-BBBB');
    expect(state.lastQuery).toContain('workspaceId=proj-1');
    expect(state.lastQuery).toContain('environment=prod');
  });

  it('replaces the set atomically on re-render and drops removed secrets', async () => {
    await renderSecrets(env);
    state.secrets = [{ secretKey: 'MCPHUB_TOKEN', secretValue: 'rotated-9999-ZZZZ' }];
    await renderSecrets(env);
    const target = path.join(dir, 'secrets');
    expect(await fs.readdir(target)).toEqual(['MCPHUB_TOKEN']);
    expect(await fs.readFile(path.join(target, 'MCPHUB_TOKEN'), 'utf8')).toBe('rotated-9999-ZZZZ');
  });

  it('keeps the existing files when login fails and does not leak credentials in the error', async () => {
    await renderSecrets(env);
    state.failLogin = true;
    await expect(renderSecrets(env)).rejects.toThrow(/Infisical API 401.*Invalid credentials/);
    await expect(renderSecrets(env)).rejects.not.toThrow(/machine-secret/);
    expect(await fs.readFile(path.join(dir, 'secrets', 'MCPHUB_TOKEN'), 'utf8')).toBe(
      'tok-AAAA-1111-BBBB'
    );
  });

  it('refuses to wipe the secrets when Infisical returns none', async () => {
    await renderSecrets(env);
    state.secrets = [];
    await expect(renderSecrets(env)).rejects.toThrow('no secrets');
    expect(await fs.readdir(path.join(dir, 'secrets'))).toContain('MCPHUB_TOKEN');
  });

  it('status lists names and modes, never values', async () => {
    await renderSecrets(env);
    const text = await infisicalStatus({ online: true }, env);
    expect(text).toContain('MCPHUB_TOKEN');
    expect(text).toContain('login ok, 2 secret(s) readable');
    expect(text).not.toContain('tok-AAAA');
    expect(text).not.toContain('machine-secret');
  });

  it('exposes rendered values and the identity to the push guard', async () => {
    await renderSecrets(env);
    const values = await collectInfisicalKnownValues(env);
    expect(values).toContain('tok-AAAA-1111-BBBB');
    expect(values).toContain('machine-secret');
  });

  it('resolves per-platform paths', async () => {
    const mac = await resolveSecretPaths({}, 'darwin', '/Users/x');
    expect(mac.target).toBe('/Users/x/.opencode-secrets');
    expect(mac.identityFile).toBe('/Users/x/.infisical-identity/credentials.json');
  });

  it('is consumable through {file:} placeholders and not scrubbed as an MCP secret', async () => {
    await renderSecrets(env);
    const link = path.join(dir, 'secrets');
    const resolved = resolveEnvPlaceholders(
      { headers: { Authorization: `Bearer {file:${link}/MCPHUB_TOKEN}` } },
      env
    ) as { headers: { Authorization: string } };
    expect(resolved.headers.Authorization).toBe('Bearer tok-AAAA-1111-BBBB');

    const home = resolveEnvPlaceholders('{file:~/secrets/CF_ACCESS_CLIENT_ID}', env);
    expect(home).toBe('cf-id-CCCC-2222');

    const extraction = extractMcpSecrets({
      mcp: {
        hub: {
          type: 'remote',
          url: 'https://example.invalid',
          headers: { Authorization: 'Bearer {file:~/.opencode-secrets/MCPHUB_TOKEN}' },
        },
      },
    });
    expect(extraction.secretOverrides).toEqual({});
  });

  it('fails closed on a missing or empty secret file', async () => {
    expect(() => resolveEnvPlaceholders('{file:~/nope/MISSING}', env)).toThrow('Missing secret file');
    await fs.writeFile(path.join(dir, 'empty'), '\n');
    expect(() => resolveEnvPlaceholders('{file:~/empty}', env)).toThrow('is empty');
  });
});
