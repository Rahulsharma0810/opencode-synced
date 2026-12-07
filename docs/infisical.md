# Infisical: secrets agents can use but never see

Goal: an AI agent can run tools that need credentials (hub-tunnel MCP, omniroute, Wiz, Playwright)
but the credential **values** never appear in prompts, tool output, agent-readable config files,
logs or git.

## How it works

```
Infisical (project <your-project-slug>, env prod)
   │  Universal Auth, read-only "viewer" machine identity, one per machine
   ▼
infisical-render  ──►  ~/.opencode-secrets/NAME   (0600 files in a 0700 dir)
                       Linux/HassOS: /dev/shm/opencode-secrets (tmpfs, gone on reboot)
   ▲
~/.infisical-identity/credentials.json   (0600, the ONLY bootstrap secret; never synced)

opencode.json / overrides:   "Authorization": "Bearer {file:~/.opencode-secrets/MCPHUB_TOKEN}"
```

* **Why files and not env vars.** opencode resolves `{file:...}` inside its own process, so the
  value is never in opencode's environment. Anything an agent runs with the shell tool inherits
  that environment, so `env` would print every env-injected secret. Files avoid that.
  `{env:NAME}` still works for tools that only accept env vars.
* opencode substitutes an empty string for a missing `{file:}`. The fork's override resolver
  is stricter: a missing or empty file is an error (the MCP server is disabled, not sent empty).
* Local MCP servers get secrets in their own child environment:
  `"environment": {"WIZ_CLIENT_SECRET": "{file:~/.opencode-secrets/WIZ_CLIENT_SECRET}"}`.
* The synced repo only ever holds placeholders. The **push guard** refuses to push otherwise.

## Commands

All run as `node scripts/sync-cli.mjs <command>` (or from the settings UI / the plugin tool).

| command | what it does |
| --- | --- |
| `infisical-render` | log in, write one file per secret. Exit 1 on failure; existing files are kept. |
| `infisical-status [--dry-run]` | identity + rendered names/modes/ages. `--dry-run` adds an online login check. |
| `scan` | report secrets in the files a push would copy and in the sync repo. Exit 1 on findings. Never prints values. |
| `push` | now refuses (exit 1) when the guard finds a secret. Repo is restored to clean. |
| `set-setting key=pushGuard value=false` | turn the guard off (not recommended). Shown in the settings menu under Secrets. |

The guard flags: known values (every rendered secret, the identity, secret-looking literals in the
overrides file), token shapes (`cfast_`, `mcphub_`, `ghp_`, `sk-`, `AKIA`, JWT, private keys, `Bearer <literal>`),
secret-named keys with random-looking values, and bare high-entropy tokens in config/script files.
Add `opencode-synced:allow-secret` to a line to skip it.

`scripts/infisical-scrub.mjs [--check] FILE...` replaces plaintext copies of rendered secrets with
placeholders (backups go to `~/.infisical-identity/backups`, not next to the file).

## Setup of a machine

1. Admin (human, once): create a Universal Auth identity `opencode-<machine>`, org role *No access*,
   project role **Viewer** on the project. Or run
   `INFISICAL_ADMIN_TOKEN_CMD=infisical-cli INFISICAL_ORG_ID=… INFISICAL_PROJECT_ID=… INFISICAL_ENV=prod node scripts/infisical-admin.mjs create-identity opencode-<machine> --out FILE`
   after `infisical login`. (A bootstrap identity needs org *Admin* to create identities.)
2. Put the credentials on the machine without printing them:
   `ssh host 'umask 077; mkdir -p ~/.infisical-identity; cat > ~/.infisical-identity/credentials.json' < FILE; shred/rm FILE`
3. Deploy the fork build (`dist/`, `scripts/`), then `node scripts/sync-cli.mjs infisical-render`.
4. Run `node scripts/infisical-scrub.mjs opencode.json opencode-synced.overrides.jsonc` and delete any
   `export TOKEN=…` lines from shell rc files, launchd plists and OpenChamber's `environment.json`.
5. Make rendering part of startup:
   * macOS: a LaunchAgent (`RunAtLoad`, optional `StartInterval` 3600) running `infisical-render`.
   * HassOS: `hassos/45-opencode-synced-overrides.sh` renders to `/dev/shm/opencode-secrets` on every
     start (the identity lives in `/data/.infisical-identity`). Overrides there use the absolute path
     `{file:/dev/shm/opencode-secrets/NAME}`. `external_mcp_config` stays empty; hub-tunnel comes from the overrides.
6. Plugin-applied overrides are read once at server start: `opencode service restart` after changing them.
   Plain `opencode.json` changes reload live.

## Adding a secret

```
# value comes from a file or an env var of the admin shell, never from argv
INFISICAL_ADMIN_TOKEN_CMD=infisical-cli … node scripts/infisical-admin.mjs put-secret MY_TOKEN --from-file ./value.txt
node scripts/sync-cli.mjs infisical-render        # on each machine (or wait for the scheduled render)
# reference it:  "{file:~/.opencode-secrets/MY_TOKEN}"
```

Names must match `[A-Za-z_][A-Za-z0-9_]*` (they become file names).

## Rotation

* **A secret:** change it in Infisical (UI or `put-secret`), then `infisical-render` on each machine and
  `opencode service restart` (config is resolved at load). HassOS: re-run hook 45 (it restarts the server when
  the rendered set changed).
* **A machine identity:** `infisical-admin.mjs rotate-identity IDENTITY_ID --out FILE`, ship FILE as in setup step 2,
  render once. The old client secret is revoked by the command.
* **A leaked value:** rotate it at the source first (Cloudflare, mcphub, Wiz), then update Infisical, then render.
  Git history is not rewritten by any of this; rotate instead.

## Recovery

* *Render fails / 401:* `infisical-status --dry-run`. Wrong or revoked client secret → rotate the identity. 403 → the
  identity lost its project membership. Network down → existing files stay in use.
* *Machine rebooted (Linux/HassOS):* tmpfs is empty until the hook/LaunchAgent renders again. Run `infisical-render`.
* *`{file:}` resolved to empty:* the file is missing. opencode silently substitutes ""; check `infisical-status`.
* *Push refused:* run `scan`, replace the reported lines with placeholders, push again. Findings print file, line
  and rule only.
* *Lost the identity file:* create a new identity (admin), do not reuse the old client secret.
* *Lock yourself out of reading config in an agent session:* the deny rules (below) apply to agents; use a normal terminal.

## Agent guardrails (opencode `policies`, hard-deny, cannot be "allowed always")

Shipped in the synced `opencode.json`: deny `read`/`edit`/`glob` on `~/.infisical-identity`, `~/.opencode-secrets`,
`~/.secrets`, opencode's `auth.json`/`mcp-auth.json`/`service.json`; deny shell commands that dump the environment
(`env`, `printenv`, `export`, `set`, `declare -x`, `/proc/*/environ`, `ps eww`, `launchctl getenv|print`),
mention the secret directories, call `security find-*`, `infisical …`, or print the resolved config
(`opencode api …`, `opencode debug config`, `/api/config`).

## Residual risks (read this)

* **Pattern rules are a speed bump, not a sandbox.** Any interpreter (`python -c`, `node script.js`, `perl`, a
  script file) can read the identity file, the rendered files or `process.env`, and deny rules match command text.
  An agent that can run arbitrary code as your user can read everything you can read.
* **A tool that holds a secret can leak it.** hub-tunnel, Wiz and omniroute receive the real value; a malicious or
  prompt-injected MCP server or plugin can exfiltrate it. A viewer identity limits blast radius to reading this one
  project; it does not make the values secret from the tools that need them.
* **The opencode service can print resolved config.** `GET /api/config` and `opencode debug config` return `{file:}`
  values resolved, and `OPENCODE_SERVER_PASSWORD` is in the agent shell's environment. Blocked by policy text only.
* **Infrastructure secrets stay in the agent's environment** (`OPENCODE_SERVER_PASSWORD`, `OPENCHAMBER_UI_PASSWORD`,
  `OPENCHAMBER_AGENT_TOOL_TOKEN`, and whatever OpenChamber's `environment.json` injects such as `CF_Access_*`,
  `OPENCLAW_Hook_Token`). They are needed by the runtime itself.
* **Running processes keep old environments** until restarted: removing an `export` from `~/.zshenv` does not
  change a process that already started.
* The macOS secrets directory is on disk (FileVault), not RAM. Linux/HassOS uses tmpfs.
* The identity's client secret does not expire and is not IP-restricted. Restrict *Client Secret Trusted IPs* in
  Infisical to your egress IP(s), and give the viewer role only the folder/env it needs if your plan has custom roles.
* HassOS add-on options (`access_token`, `lan_password`) are required plaintext options owned by the add-on and stay
  in `options.json`; this setup only removed the hub-tunnel `env_vars` entry.
* Git history is not rewritten. Anything committed before is public to anyone with repo access: rotate it.
* Tokens that predate this setup may still sit in other places (dotfiles repos, Time Machine, editor backups, chat
  transcripts). `scan` only checks what the sync would copy.
