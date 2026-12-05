import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Infisical secret injection for opencode.
 *
 * A machine identity (Universal Auth, read-only) logs in, the project's secrets are fetched and
 * written as one 0600 file per secret into a private directory (tmpfs where the OS has one).
 * opencode config then references them with `{file:~/.opencode-secrets/NAME}`, which opencode
 * resolves inside its own process, so the secret never enters opencode's process environment
 * and is never visible to the agent's shell via `env`.
 *
 * This module never prints, logs or returns a secret value, only names and counts.
 */

export const DEFAULT_SITE_URL = 'https://app.infisical.com';
export const SECRETS_LINK_NAME = '.opencode-secrets';
export const IDENTITY_DIR_NAME = '.infisical-identity';
export const IDENTITY_FILE_NAME = 'credentials.json';

export interface InfisicalIdentity {
  siteUrl?: string;
  clientId: string;
  clientSecret: string;
  projectId: string;
  environment: string;
  secretPath?: string;
}

export interface SecretPaths {
  identityFile: string;
  /** What config files reference, `{file:~/.opencode-secrets/NAME}`. */
  link: string;
  /** Where the files really live (tmpfs on Linux). Equal to `link` on macOS. */
  target: string;
}

const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export async function resolveSecretPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = env.HOME || os.homedir()
): Promise<SecretPaths> {
  const identityFile =
    env.OPENCODE_INFISICAL_IDENTITY_FILE || path.join(home, IDENTITY_DIR_NAME, IDENTITY_FILE_NAME);
  const link = path.join(home, SECRETS_LINK_NAME);
  if (env.OPENCODE_SECRETS_DIR) return { identityFile, link, target: env.OPENCODE_SECRETS_DIR };
  if (platform === 'linux') {
    try {
      await fs.access('/dev/shm', (await import('node:fs')).constants.W_OK);
      const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
      return { identityFile, link, target: `/dev/shm/opencode-secrets-${uid}` };
    } catch {
      // no tmpfs available: fall through to a private directory under HOME
    }
  }
  return { identityFile, link, target: link };
}

export async function readIdentity(identityFile: string): Promise<InfisicalIdentity> {
  let raw: string;
  try {
    raw = await fs.readFile(identityFile, 'utf8');
  } catch {
    throw new Error(`Infisical identity file not found or unreadable: ${identityFile}`);
  }
  let parsed: Partial<InfisicalIdentity>;
  try {
    parsed = JSON.parse(raw) as Partial<InfisicalIdentity>;
  } catch {
    throw new Error(`Infisical identity file is not valid JSON: ${identityFile}`);
  }
  for (const key of ['clientId', 'clientSecret', 'projectId', 'environment'] as const) {
    if (typeof parsed[key] !== 'string' || !parsed[key]) {
      throw new Error(`Infisical identity file is missing "${key}": ${identityFile}`);
    }
  }
  return {
    siteUrl: (parsed.siteUrl || DEFAULT_SITE_URL).replace(/\/+$/, ''),
    clientId: parsed.clientId as string,
    clientSecret: parsed.clientSecret as string,
    projectId: parsed.projectId as string,
    environment: parsed.environment as string,
    secretPath: parsed.secretPath || '/',
  };
}

async function api<T>(
  siteUrl: string,
  pathAndQuery: string,
  init: { method?: string; token?: string; body?: unknown } = {}
): Promise<T> {
  const response = await fetch(`${siteUrl}${pathAndQuery}`, {
    method: init.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  if (!response.ok) {
    const message =
      typeof (json as { message?: unknown }).message === 'string'
        ? (json as { message: string }).message
        : response.statusText;
    // Error messages from Infisical describe the failure, not a credential.
    throw new Error(`Infisical API ${response.status} on ${pathAndQuery.split('?')[0]}: ${message}`);
  }
  return json as T;
}

export async function universalAuthLogin(identity: InfisicalIdentity): Promise<string> {
  const result = await api<{ accessToken?: string }>(
    identity.siteUrl ?? DEFAULT_SITE_URL,
    '/api/v1/auth/universal-auth/login',
    { method: 'POST', body: { clientId: identity.clientId, clientSecret: identity.clientSecret } }
  );
  if (!result.accessToken) throw new Error('Infisical login returned no access token.');
  return result.accessToken;
}

export async function fetchProjectSecrets(
  identity: InfisicalIdentity,
  token: string
): Promise<Record<string, string>> {
  const query = new URLSearchParams({
    workspaceId: identity.projectId,
    environment: identity.environment,
    secretPath: identity.secretPath ?? '/',
    viewSecretValue: 'true',
    expandSecretReferences: 'true',
    recursive: 'false',
  });
  const result = await api<{ secrets?: Array<{ secretKey: string; secretValue: string }> }>(
    identity.siteUrl ?? DEFAULT_SITE_URL,
    `/api/v3/secrets/raw?${query.toString()}`,
    { token }
  );
  const secrets: Record<string, string> = {};
  for (const item of result.secrets ?? []) {
    if (!SECRET_NAME.test(item.secretKey)) continue; // names become file names: be strict
    if (typeof item.secretValue !== 'string' || item.secretValue.length === 0) continue;
    secrets[item.secretKey] = item.secretValue;
  }
  return secrets;
}

async function ensureLink(link: string, target: string): Promise<void> {
  if (link === target) return;
  try {
    const stat = await fs.lstat(link);
    if (stat.isSymbolicLink()) {
      if ((await fs.readlink(link)) === target) return;
      await fs.unlink(link);
    } else {
      throw new Error(`${link} exists and is not a symlink; refusing to replace it.`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await fs.symlink(target, link);
}

export interface RenderResult {
  names: string[];
  target: string;
  link: string;
}

/** Log in, fetch every secret in the identity's project/env/path and write them as 0600 files. */
export async function renderSecrets(
  env: NodeJS.ProcessEnv = process.env
): Promise<RenderResult> {
  const paths = await resolveSecretPaths(env);
  const identity = await readIdentity(paths.identityFile);
  const token = await universalAuthLogin(identity);
  const secrets = await fetchProjectSecrets(identity, token);
  const names = Object.keys(secrets).sort();
  if (names.length === 0) {
    throw new Error('Infisical returned no secrets; keeping existing files.');
  }

  const parent = path.dirname(paths.target);
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const staging = `${paths.target}.tmp-${process.pid}`;
  await fs.rm(staging, { recursive: true, force: true });
  await fs.mkdir(staging, { mode: 0o700 });
  try {
    for (const name of names) {
      await fs.writeFile(path.join(staging, name), secrets[name], { mode: 0o600 });
    }
    await fs.chmod(staging, 0o700);
    const old = `${paths.target}.old-${process.pid}`;
    let hadOld = false;
    try {
      await fs.rename(paths.target, old);
      hadOld = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await fs.rename(staging, paths.target);
    if (hadOld) await fs.rm(old, { recursive: true, force: true });
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    throw error;
  }
  await ensureLink(paths.link, paths.target);
  return { names, target: paths.target, link: paths.link };
}

function modeString(mode: number): string {
  return (mode & 0o777).toString(8).padStart(3, '0');
}

/** Human-readable status. Names, modes and ages only, never values. */
export async function infisicalStatus(
  options: { online?: boolean } = {},
  env: NodeJS.ProcessEnv = process.env
): Promise<string> {
  const paths = await resolveSecretPaths(env);
  const lines: string[] = [];
  let identity: InfisicalIdentity | null = null;
  try {
    const stat = await fs.stat(paths.identityFile);
    const mode = modeString(stat.mode);
    lines.push(
      `identity file: ${paths.identityFile} (mode ${mode}${stat.mode & 0o077 ? ', TOO OPEN: chmod 600' : ', ok'})`
    );
    identity = await readIdentity(paths.identityFile);
    lines.push(
      `identity: site ${identity.siteUrl}, project ${identity.projectId}, env ${identity.environment}, path ${identity.secretPath}`
    );
  } catch (error) {
    lines.push(`identity: ${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    const entries = (await fs.readdir(paths.target)).filter((n) => SECRET_NAME.test(n)).sort();
    const dirStat = await fs.stat(paths.target);
    lines.push(`secrets dir: ${paths.target} (mode ${modeString(dirStat.mode)}), ${entries.length} secret(s)`);
    const now = Date.now();
    for (const name of entries) {
      const stat = await fs.stat(path.join(paths.target, name));
      const ageMin = Math.round((now - stat.mtimeMs) / 60000);
      lines.push(`  ${name}  mode ${modeString(stat.mode)}  ${ageMin} min old  ${stat.size} bytes`);
    }
  } catch {
    lines.push(`secrets dir: ${paths.target} (not rendered yet: run infisical-render)`);
  }
  try {
    const linkStat = await fs.lstat(paths.link);
    if (paths.link !== paths.target) {
      lines.push(
        `link: ${paths.link} ${linkStat.isSymbolicLink() ? `-> ${await fs.readlink(paths.link)}` : '(not a symlink)'}`
      );
    }
  } catch {
    lines.push(`link: ${paths.link} (missing)`);
  }

  if (options.online && identity) {
    try {
      const token = await universalAuthLogin(identity);
      const secrets = await fetchProjectSecrets(identity, token);
      lines.push(`online check: login ok, ${Object.keys(secrets).length} secret(s) readable`);
    } catch (error) {
      lines.push(`online check FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return lines.join('\n');
}

/** Values the push guard must never let into synced files: rendered secrets and the identity itself. */
export async function collectInfisicalKnownValues(
  env: NodeJS.ProcessEnv = process.env
): Promise<string[]> {
  const paths = await resolveSecretPaths(env);
  const values: string[] = [];
  try {
    for (const name of await fs.readdir(paths.target)) {
      if (!SECRET_NAME.test(name)) continue;
      const value = (await fs.readFile(path.join(paths.target, name), 'utf8')).trim();
      if (value) values.push(value);
    }
  } catch {
    // not rendered yet
  }
  try {
    const identity = await readIdentity(paths.identityFile);
    values.push(identity.clientSecret, identity.clientId);
  } catch {
    // no identity on this machine
  }
  return values;
}
