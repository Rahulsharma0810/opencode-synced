#!/usr/bin/env node
// Admin helper for the Infisical setup. Run by a human (or by an agent through the secret card),
// NEVER from opencode's own environment. Zero dependencies, Node 18+.
//
// Auth (env, from an admin Universal Auth identity you will delete afterwards):
//   INFISICAL_ADMIN_CLIENT_ID, INFISICAL_ADMIN_CLIENT_SECRET, INFISICAL_PROJECT_ID, INFISICAL_ENV
//   INFISICAL_SITE_URL (default https://app.infisical.com), INFISICAL_SECRET_PATH (default /)
//
// Commands (no command ever prints a secret value):
//   whoami                                  check admin login; show project + environments
//   list-secrets                            secret NAMES in the project/env/path
//   put-secret NAME --from-file F | --from-env VAR   create or update one secret
//   delete-secret NAME
//   create-identity NAME --out FILE         new read-only (viewer) machine identity; writes credentials.json (0600)
//   rotate-identity IDENTITY_ID --out FILE  new client secret, revoke the old ones, rewrite FILE
//   list-identities                         identities that are members of the project
//   delete-identity IDENTITY_ID
import fs from 'node:fs/promises';
import path from 'node:path';

const env = process.env;
const SITE = (env.INFISICAL_SITE_URL || 'https://app.infisical.com').replace(/\/+$/, '');
const PROJECT = env.INFISICAL_PROJECT_ID;
const ENV_SLUG = env.INFISICAL_ENV;
const SECRET_PATH = env.INFISICAL_SECRET_PATH || '/';

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function call(method, route, { token, body, query } = {}) {
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  const response = await fetch(`${SITE}${route}${qs}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    // non-JSON body
  }
  if (!response.ok) {
    const err = new Error(`${method} ${route} -> ${response.status}: ${json.message || response.statusText}`);
    err.status = response.status;
    throw err;
  }
  return json;
}

async function adminToken() {
  // Alternative to a bootstrap identity: a logged-in human session (infisical login), used as-is.
  if (env.INFISICAL_ADMIN_TOKEN_CMD === 'infisical-cli') {
    const { execFileSync } = await import('node:child_process');
    return execFileSync('infisical', ['user', 'get', 'token', '--plain', '--silent'], { encoding: 'utf8', env: { ...env, PATH: `/opt/homebrew/bin:${env.PATH || ''}` } }).trim();
  }
  if (!env.INFISICAL_ADMIN_CLIENT_ID || !env.INFISICAL_ADMIN_CLIENT_SECRET) {
    fail('Set INFISICAL_ADMIN_CLIENT_ID and INFISICAL_ADMIN_CLIENT_SECRET (or INFISICAL_ADMIN_TOKEN_CMD=infisical-cli).');
  }
  const result = await call('POST', '/api/v1/auth/universal-auth/login', {
    body: { clientId: env.INFISICAL_ADMIN_CLIENT_ID, clientSecret: env.INFISICAL_ADMIN_CLIENT_SECRET },
  });
  return result.accessToken;
}

function jwtClaims(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

async function orgIdFor(token) {
  if (env.INFISICAL_ORG_ID) return env.INFISICAL_ORG_ID;
  const claims = jwtClaims(token);
  const fromClaims = claims.organizationId || claims.orgId || claims.org?.id;
  if (fromClaims) return fromClaims;
  const { identity } = await call('GET', `/api/v1/identities/${claims.identityId}`, { token });
  return identity.orgId || identity.organization?.id || identity.organizationId;
}

function requireProject() {
  if (!PROJECT || !ENV_SLUG) fail('Set INFISICAL_PROJECT_ID and INFISICAL_ENV.');
}

function flag(args, name) {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

async function writeCredentials(file, identityCreds) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, `${JSON.stringify(identityCreds, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(file, 0o600);
}

const [command, ...args] = process.argv.slice(2);
if (!command) fail('usage: infisical-admin.mjs <whoami|list-secrets|put-secret|delete-secret|create-identity|rotate-identity|list-identities|delete-identity> ...');

const token = await adminToken();

try {
  if (command === 'whoami') {
    const { identityId } = jwtClaims(token);
    console.log(`token claim keys: ${Object.keys(jwtClaims(token)).join(',')}`);
    const orgId = await orgIdFor(token);
    console.log(`admin login ok (identity ${identityId}, org ${orgId})`);
    const { workspaces } = await call('GET', `/api/v2/organizations/${orgId}/workspaces`, { token });
    for (const w of workspaces || []) {
      console.log(`project: ${w.name}  id=${w.id}  slug=${w.slug}  envs=${(w.environments || []).map((e) => e.slug).join(',')}`);
    }
  } else if (command === 'list-secrets') {
    requireProject();
    const { secrets } = await call('GET', '/api/v3/secrets/raw', {
      token,
      query: { workspaceId: PROJECT, environment: ENV_SLUG, secretPath: SECRET_PATH, viewSecretValue: 'false' },
    });
    for (const s of secrets || []) console.log(s.secretKey);
    console.log(`${(secrets || []).length} secret(s)`);
  } else if (command === 'put-secret') {
    requireProject();
    const [name] = args;
    if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail('put-secret needs a NAME like MCPHUB_TOKEN.');
    let value;
    if (flag(args, '--from-file')) value = (await fs.readFile(flag(args, '--from-file'), 'utf8')).replace(/\r?\n$/, '');
    else if (flag(args, '--from-env')) value = env[flag(args, '--from-env')];
    else fail('put-secret needs --from-file or --from-env.');
    if (!value) fail(`put-secret ${name}: value is empty; refusing.`);
    const body = { workspaceId: PROJECT, environment: ENV_SLUG, secretPath: SECRET_PATH, secretValue: value, type: 'shared' };
    try {
      await call('POST', `/api/v3/secrets/raw/${name}`, { token, body });
      console.log(`created ${name} (${value.length} chars)`);
    } catch (error) {
      if (error.status !== 400 && error.status !== 409) throw error;
      await call('PATCH', `/api/v3/secrets/raw/${name}`, { token, body });
      console.log(`updated ${name} (${value.length} chars)`);
    }
  } else if (command === 'delete-secret') {
    requireProject();
    const [name] = args;
    await call('DELETE', `/api/v3/secrets/raw/${name}`, {
      token,
      body: { workspaceId: PROJECT, environment: ENV_SLUG, secretPath: SECRET_PATH },
    });
    console.log(`deleted ${name}`);
  } else if (command === 'create-identity') {
    requireProject();
    const [name] = args;
    const out = flag(args, '--out');
    if (!name || !out) fail('create-identity needs NAME and --out FILE.');
    const orgId = await orgIdFor(token);
    const { identity } = await call('POST', '/api/v1/identities', { token, body: { name, organizationId: orgId, role: 'no-access' } });
    await call('POST', `/api/v1/auth/universal-auth/identities/${identity.id}`, {
      token,
      body: { accessTokenTTL: 3600, accessTokenMaxTTL: 3600, accessTokenNumUsesLimit: 0, clientSecretTrustedIps: [{ ipAddress: '0.0.0.0/0' }, { ipAddress: '::/0' }], accessTokenTrustedIps: [{ ipAddress: '0.0.0.0/0' }, { ipAddress: '::/0' }] },
    });
    const ua = await call('GET', `/api/v1/auth/universal-auth/identities/${identity.id}`, { token });
    const secret = await call('POST', `/api/v1/auth/universal-auth/identities/${identity.id}/client-secrets`, {
      token,
      body: { description: `opencode ${name}`, numUsesLimit: 0, ttl: 0 },
    });
    await call('POST', `/api/v1/projects/${PROJECT}/identity-memberships/${identity.id}`, { token, body: { role: 'viewer' } });
    await writeCredentials(out, {
      siteUrl: SITE,
      clientId: ua.identityUniversalAuth.clientId,
      clientSecret: secret.clientSecret,
      projectId: PROJECT,
      environment: ENV_SLUG,
      secretPath: SECRET_PATH,
    });
    console.log(`created identity "${name}" id=${identity.id}, role=viewer on project ${PROJECT}; credentials written to ${out} (0600)`);
  } else if (command === 'rotate-identity') {
    requireProject();
    const [identityId] = args;
    const out = flag(args, '--out');
    if (!identityId || !out) fail('rotate-identity needs IDENTITY_ID and --out FILE.');
    const ua = await call('GET', `/api/v1/auth/universal-auth/identities/${identityId}`, { token });
    const created = await call('POST', `/api/v1/auth/universal-auth/identities/${identityId}/client-secrets`, {
      token,
      body: { description: `rotated ${new Date().toISOString().slice(0, 10)}`, numUsesLimit: 0, ttl: 0 },
    });
    await writeCredentials(out, {
      siteUrl: SITE,
      clientId: ua.identityUniversalAuth.clientId,
      clientSecret: created.clientSecret,
      projectId: PROJECT,
      environment: ENV_SLUG,
      secretPath: SECRET_PATH,
    });
    const { clientSecretData } = await call('GET', `/api/v1/auth/universal-auth/identities/${identityId}/client-secrets`, { token });
    let revoked = 0;
    for (const old of clientSecretData || []) {
      if (old.id === created.clientSecretData.id) continue;
      await call('POST', `/api/v1/auth/universal-auth/identities/${identityId}/client-secrets/${old.id}/revoke`, { token });
      revoked += 1;
    }
    console.log(`rotated identity ${identityId}: new client secret written to ${out}, ${revoked} old secret(s) revoked`);
  } else if (command === 'list-identities') {
    requireProject();
    const { identityMemberships } = await call('GET', `/api/v1/projects/${PROJECT}/identity-memberships`, { token });
    for (const m of identityMemberships || []) {
      console.log(`${m.identity?.name}  id=${m.identity?.id}  roles=${(m.roles || []).map((r) => r.role).join(',')}`);
    }
  } else if (command === 'delete-identity') {
    const [identityId] = args;
    await call('DELETE', `/api/v1/identities/${identityId}`, { token });
    console.log(`deleted identity ${identityId}`);
  } else {
    fail(`unknown command: ${command}`);
  }
} catch (error) {
  fail(`error: ${error.message}`);
}
