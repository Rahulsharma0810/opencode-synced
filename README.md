# opencode-synced

Keep your global [opencode](https://opencode.ai) configuration identical on every machine you use,
through a private Git repository. Edit once, and the same agents, commands, skills, MCP servers and
OpenChamber preferences appear everywhere, while per-machine details (addresses, tokens, paths) stay
local.

This repository is a maintained fork of [iHildy/opencode-synced](https://github.com/iHildy/opencode-synced).
It stays compatible with upstream and adds the pieces needed to run one config across laptops, a
headless server and an appliance such as a Home Assistant add-on. See [What this fork adds](#what-this-fork-adds).

## Contents

- [Highlights](#highlights)
- [What this fork adds](#what-this-fork-adds)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Per-machine configuration](#per-machine-configuration)
- [Automatic sync](#automatic-sync)
- [Pull-only machines](#pull-only-machines)
- [OpenChamber preferences](#openchamber-preferences)
- [Model remap](#model-remap)
- [Secrets](#secrets)
- [Sessions and prompt stash](#sessions-and-prompt-stash)
- [Commands and tools](#commands-and-tools)
- [Headless CLI and settings UI](#headless-cli-and-settings-ui)
- [Troubleshooting and recovery](#troubleshooting-and-recovery)
- [Removal](#removal)
- [Development](#development)
- [Credits and license](#credits-and-license)

## Highlights

- **One config, many machines.** Syncs `~/.config/opencode` (config, `AGENTS.md`, agents, commands,
  skills, plugins) and model favorites.
- **Automatic.** Pulls and pushes on startup and, optionally, on a timer, so a long-running server does
  not drift for days.
- **Per-machine overrides.** A local-only file adjusts MCP servers, models, agents and providers for one
  machine without touching what is shared.
- **Safe by default.** Secrets stay out of the repository, a push guard refuses to publish anything that
  looks like a credential, and an automatic pass never overwrites unpushed local edits.
- **opencode v1 and v2.** One package supports both runtimes.
- **OpenChamber aware.** Optionally syncs a safe subset of OpenChamber's preferences.

## What this fork adds

| Area | Addition |
| --- | --- |
| Per-machine pin | `opencode-synced.local.jsonc`: a never-synced file that overrides the shared sync settings on one machine. |
| Skip list | `skipConfigPaths`: names inside the config directory this machine never pulls or pushes. |
| Pull-only fix | Auto sync on a pull-only machine fast-forwards the clone instead of staging local edits and reporting a false conflict. |
| Machine blocks | The `<!-- squeez:start -->` block at the top of `AGENTS.md` is per-machine state: it is stripped on push and preserved on pull. |
| Settings tooling | `settings`, `set-setting`, `overrides` and `set-overrides` commands, a local web UI with checkboxes, and a headless CLI. |
| MCP overrides | The `mcp.servers` wrapper form is unwrapped correctly. |
| Secret handling | A push guard, a `scan` command and optional [Infisical](docs/infisical.md) secret injection. |
| Appliance support | Documented pattern for hosts where the runtime owns its config (see [Pull-only machines](#pull-only-machines)). |

## How it works

```
 machine A                    private Git repo                 machine B
 ~/.config/opencode  ──push──►  config/ state/  ──pull──►  ~/.config/opencode
 + overrides (local)            (no secrets)                + overrides (local)
 + local pin (local)                                        + local pin (local)
```

1. The plugin keeps a clone of your sync repository (default `~/.local/share/opencode/opencode-synced/repo`).
2. **Push** copies the synced paths into the clone, removes machine-local parts (overrides, machine
   blocks, secrets), commits and pushes.
3. **Pull** fast-forwards the clone, applies the repo copy to the config directory and re-applies this
   machine's overrides on top.
4. Pulled changes take effect after opencode restarts. Plain `opencode.json` edits reload live; overrides
   applied by the plugin are read once at server start.

## Requirements

- Git on `PATH`.
- GitHub CLI (`gh`), authenticated, when you want automatic repository creation, discovery or privacy
  verification.
- opencode v1 `>= 1.18.29` or opencode v2 `^2.0.0`.
- Node.js (a current LTS) for the headless CLI and settings UI.

## Installation

### From npm (upstream release)

```jsonc
// opencode v1: ~/.config/opencode/opencode.json
{ "plugin": ["opencode-synced"] }

// opencode v2
{ "plugins": ["opencode-synced"] }
```

opencode does not auto-update plugins; change the version in your config to update.

### From this fork (features listed above)

```bash
git clone https://github.com/Rahulsharma0810/opencode-synced.git ~/.local/share/opencode-synced
cd ~/.local/share/opencode-synced
git checkout integration
bun install && bun run build
```

Then reference the checkout by absolute path:

```jsonc
// opencode v1
{ "plugin": ["/Users/you/.local/share/opencode-synced"] }

// opencode v2
{ "plugins": ["/Users/you/.local/share/opencode-synced"] }
```

Rebuild (`bun run build`) after pulling new commits.

On v2, use the `opencode_sync` tool for sync operations (for example ask opencode to call
`opencode_sync` with `{"command":"status"}`). The `/sync-*` slash commands exist on v1 only.

## Quick start

**First machine** (creates a private repository named `my-opencode-config` by default):

- v1: `/sync-init`
- v2: `opencode_sync` with `{"command":"init"}`

**Every additional machine** (clones the repository and applies it; local overrides are preserved):

- v1: `/sync-link`
- v2: `opencode_sync` with `{"command":"link"}`

Restart opencode afterwards. Use `/sync-link my-config` (or `{"command":"link","repo":"my-config"}`) when
auto-detection does not find your repository, and `/sync-init my-org/team-config` for an organization.

### Non-GitHub remotes

Create the remote first and pass its URL: `/sync-init ssh://git@git.example.com/team/opencode-config.git`.
HTTPS, `ssh://`, SCP-style SSH, `file://` and absolute local bare-repo paths are accepted. Authentication is
delegated to Git; credentials embedded in URLs are rejected. Privacy cannot be verified for non-GitHub
hosts, so secrets, prompt history and sessions fail closed until you acknowledge the remote is private.
The acknowledgement is fingerprinted in local `sync-state.json` and is invalidated if the URL changes.

## Configuration

The shared settings live in `~/.config/opencode/opencode-synced.jsonc` and are themselves synced.

```jsonc
{
  "repo": { "url": "git@github.com:you/my-opencode-config.git", "branch": "main" },
  "mode": "sync",                  // or "pull-only"
  "pullMode": "replace",           // or "merge"
  "autoSync": { "enabled": true, "intervalSec": 300, "push": true, "pull": true },
  "includeSecrets": false,
  "includeMcpSecrets": false,
  "includeSessions": false,
  "includePromptStash": false,
  "includeModelFavorites": true,
  "includeOpencodeSkills": true,
  "includeAgentsDir": true,
  "pushGuard": true,
  "openChamber": { "enabled": false },
  "modelRemap": {},
  "allowedProviders": [],          // opt-in: drop models of other providers on pull
  "extraConfigPaths": [],
  "extraSecretPaths": [],
  "skipConfigPaths": []
}
```

| Setting | Default | Purpose |
| --- | --- | --- |
| `mode` | `sync` | `pull-only` machines receive config and never push. |
| `pullMode` | `replace` | `replace` makes synced directories mirror the repo (local-only files are deleted); `merge` keeps local-only files. |
| `autoSync` | off | Timer-based pull and push. `intervalSec` is clamped to at least 30. |
| `includeSecrets` | `false` | Sync `auth.json` and `mcp-auth.json`. Private repositories only. |
| `includeMcpSecrets` | `false` | Allow MCP keys inside `opencode.json` to be committed. Requires `includeSecrets`. |
| `includeSessions` / `includePromptStash` | `false` | Opt-in, private repositories only, require `includeSecrets`. |
| `includeModelFavorites` | `true` | Sync `~/.local/state/opencode/model.json`. |
| `includeOpencodeSkills` | `true` | Sync `~/.config/opencode/skills/`. |
| `includeAgentsDir` | `true` | Sync `~/.agents/`. It may hold private instructions; review before syncing. |
| `pushGuard` | `true` | Refuse to push when a secret is found in the files being synced. |
| `extraConfigPaths` | `[]` | Extra files or folders to sync (relative paths resolve from the config directory). |
| `skipConfigPaths` | `[]` | Names this machine never pulls or pushes. |
| `modelRemap` / `allowedProviders` | `{}` / `[]` | Per-machine model translation and the opt-in provider allow-list (see [Model remap](#model-remap)). |
| `openChamber` | off | OpenChamber preferences and extensions; per-machine keys also work in the overrides file (see [OpenChamber preferences](#openchamber-preferences)). |

### Synced paths

- `opencode.json` and `opencode.jsonc`, `AGENTS.md`
- `agent/`, `agents/`, `command/`, `commands/`, `mode/`, `tool/`, `themes/`, `plugin/`, `plugins/`, `skills/`
- `~/.agents/`
- `~/.local/state/opencode/model.json`
- Anything listed in `extraConfigPaths`

## Per-machine configuration

Three local-only mechanisms keep machine differences out of the shared repository.

### Per-machine files

| Side | File | Synced? | Role and precedence |
| --- | --- | --- | --- |
| opencode | `opencode.json(c)`, `AGENTS.md`, `agent(s)/`, `command(s)/`, `skills/`, ... | yes | The shared config. `skipConfigPaths` makes this machine ignore chosen names. |
| opencode | `opencode-synced.jsonc` | yes | Shared sync settings. Lowest precedence. |
| opencode | `opencode-synced.local.jsonc` (pin) | no | Sync settings for this machine; wins over the shared file (one level deep). |
| opencode | `opencode-synced.overrides.jsonc` | no | opencode config merged at runtime on top of everything (`mcp`, `agent`, `model`, `provider`); also holds the plugin-owned `openChamber` block. Highest precedence. |
| OpenChamber | `~/.config/openchamber/preferences.json` (or `openChamber.path`) | allowlisted fields, in `config/openchamber/preferences.json` | Newest `updatedAt` wins per field; `skipPreferenceFields` and `preferences` keep this machine apart. |
| OpenChamber | `extensions.json` and `extensions/` next to it | only the install list (git origin, approved grants), and only with `"extensions": true` | Missing extensions are cloned on pull. |
| OpenChamber | everything else (identity, auth, projects, chat history) | never read | |
| both | `sync-state.json` (data dir) | no | Last pull/push times and acknowledgements. |

### Overrides: `opencode-synced.overrides.jsonc`

```jsonc
// ~/.config/opencode/opencode-synced.overrides.jsonc (never synced)
{
  "mcp": { "my-server": { "type": "remote", "url": "http://localhost:3000/mcp" } },
  "provider": { "omniroute": { "options": { "baseURL": "http://localhost:20128/v1" } } }
}
```

Overrides are merged into the runtime config and re-applied after every pull. On opencode v2 the plugin
applies `mcp`, `agent`, `model` and `provider` overrides (see [docs/v2.md](docs/v2.md)). Values may use
`{env:NAME}` or `{file:/path}` references; a missing or empty reference disables that MCP server instead
of sending an empty value.

**MCP secret scrubbing.** If `opencode.json` contains MCP secrets (`mcp.*.headers`,
`mcp.*.oauth.clientSecret`), the plugin moves the values into the overrides file and leaves
`{env:...}` placeholders in the synced config. Variable names follow `opencode_mcp_<SERVER>_<HEADER>`
(or the header name itself when it already looks like an env var).

### Local pin: `opencode-synced.local.jsonc`

A file next to the shared settings that is never synced and takes precedence over them (merged one
level deep, so a pinned `autoSync` object changes only the keys it lists). Use it when one
machine must behave differently from the rest, for example a server that should only pull:

```jsonc
{
  "mode": "pull-only",
  "autoSync": { "enabled": true, "intervalSec": 300, "pull": true, "push": false },
  "skipConfigPaths": ["opencode.json", "AGENTS.md", "agents", "plugins"]
}
```

### Skip list: `skipConfigPaths`

Top-level names inside the config directory that this machine neither pulls nor pushes. Use it for files
the host application owns.

### Machine blocks in `AGENTS.md`

Tools such as squeez rewrite a marked block at the top of `AGENTS.md` on every session. The block is
per-machine state, so the plugin strips it on push and restores this machine's own block on pull.
Without this, every machine looks permanently changed and auto sync stops on divergence.

## Automatic sync

```jsonc
{ "autoSync": { "enabled": true, "intervalSec": 300, "push": true, "pull": true } }
```

- By default config syncs when opencode starts and when you run pull or push. Enable `autoSync` for a
  timer on long-running servers.
- A pass never overwrites unpushed local edits. It stages your config first; if the remote also changed it
  stops, leaves your files alone and shows one notice asking you to pull or push yourself.
- It does nothing while another sync is running. Pulled changes still need an opencode restart.
- `opencode-synced.jsonc` is synced, so enabling this on one machine enables it on the others at their
  next pull (a local pin can opt a machine out).

## Pull-only machines

Set `"mode": "pull-only"` on machines that should only receive config: a headless server, a shared
computer or an appliance.

- Startup, timer and manual pulls still apply remote changes.
- Nothing from this machine is staged or pushed; `push` returns a "skipped" message.
- `status` shows `Mode: pull-only`. A read-only deploy key on the remote makes accidental pushes
  impossible at the Git level too.

**Appliances that own their configuration.** Some hosts (for example a Home Assistant add-on) generate
their own `opencode.json`, plugin list and agents and ignore or overwrite files placed in the config
directory. For these, combine `pull-only` with `skipConfigPaths` in a local pin so the plugin keeps the
clone current and applies only what the host accepts (commands, overrides), and let a small startup hook
translate the rest. Plugins cannot be added by sync on such hosts because the runtime builds its plugin
list before any plugin runs.

## OpenChamber preferences

If you use [OpenChamber](https://github.com/openchamber/openchamber), a safe subset of its settings can be
synced. Off by default:

```jsonc
{
  "openChamber": {
    "enabled": true,
    "include": ["darkThemeId", "lightThemeId", "notifyOn*", "favoriteModels"], // optional; trailing * is a prefix wildcard
    "exclude": ["customProviderIcons"],                                       // optional
    "path": "~/.config/openchamber/preferences.json"                         // optional
  }
}
```

OpenChamber stores `preferences.json` as `{ "fields": { "<name>": { "value": ..., "updatedAt": ... } } }`.
Fields merge one by one and the newest `updatedAt` wins in both directions, so machines never overwrite each
other's unrelated settings.

- Default fields: themes, notification settings, favorite and hidden models, favorite agents, collapsed
  model providers, custom provider icons and a few behavior toggles. Selected and recent models, projects
  and everything else stay local unless you add them to `include`.
- Field names that look like credentials (`token`, `secret`, `password`, `credential`, `private`, `api key`,
  `vapid`, `identity`) are never synced, even if listed.
- Per-device `surfaces` data is never written to the repository and is preserved locally on pull.
- The repository copy lives at `config/openchamber/preferences.json`. Local writes are atomic, keep file
  permissions and leave a one-time `preferences.json.pre-opencode-synced` backup. A missing local file is
  never created; a malformed file or a `version` mismatch skips the merge.
- Besides `preferences.json`, the plugin touches only OpenChamber's `extensions.json` and `extensions/`
  (next to `preferences.json`, so a custom `path` moves them too), and only when `"extensions": true`
  (default false). `extensions.json` lists each extension's git origin and approved grants; on pull, missing
  extensions are cloned. An extension that fails to load never stops the core sync. No other OpenChamber
  files (identity, GitHub auth, projects, chat history) are ever read.

### Per-machine OpenChamber settings

OpenChamber has no config directory of its own for this plugin, so the `openChamber` block can be set at
three levels. Later wins:

1. the synced `opencode-synced.jsonc` (every machine),
2. the pin `opencode-synced.local.jsonc` (this machine),
3. an `openChamber` block in `opencode-synced.overrides.jsonc` (this machine, never synced).

```jsonc
// opencode-synced.overrides.jsonc (never synced)
{
  "openChamber": {
    "enabled": true,
    "extensions": false,
    "path": "/data/openchamber/preferences.json",       // moves extensions.json and extensions/ too
    "skipPreferenceFields": ["lightThemeId", "notify*"], // this machine keeps its own value: never pulled, never pushed
    "preferences": { "darkThemeId": "my-dark-theme" }    // forced into the local file on every pull, never pushed
  }
}
```

- Layers merge key by key: scalars and `include` / `exclude` replace, `skipPreferenceFields` are unioned and
  `preferences` merge per field.
- `skipPreferenceFields` uses the same matching as `exclude` (trailing `*` is a prefix wildcard).
  `preferences` values are written with a fresh `updatedAt` only when they differ from the local value;
  credential-like names are refused. A missing local file is never created. Restart OpenChamber so it
  re-reads the file.
- Unknown keys or wrong types in the block are ignored with one log line (`[opencode-synced] Ignoring ...`);
  the rest of the block and the sync carry on. `{env:}` / `{file:}` placeholders are not resolved here.
- The `openChamber` key is plugin-owned: it is never merged into opencode's config or written into
  `opencode.json`, and it is kept when the plugin rewrites the overrides file.
- Settings from the pin are merged into the in-memory config, and a pull on that machine may write them back
  into the synced `opencode-synced.jsonc` (which a non-pull-only machine would then push). Prefer the
  overrides file for values that must stay on one machine; the overrides layer is never written back.

## Model remap

Agent and command files often pin a `model:` that exists on only some machines. Translate per machine:

```jsonc
{ "modelRemap": { "some-provider/some-model": "other-provider/other-model" } }
```

- On pull, the `model:` frontmatter of markdown files in `agent(s)/`, `command(s)/`, `mode(s)/` and the
  `model` and `small_model` values in `opencode.json(c)` are rewritten to the local value.
- On push the mapping is reversed so the repository keeps the canonical value. If two canonical values
  map to the same local value, that value is left as is on push.
- A `#variant` suffix is preserved. Only exact model strings are replaced; prompt bodies are never touched.

### Provider allow-list (opt-in)

For machines that have only some providers, list them in `allowedProviders` (pin, or the shared file):

```jsonc
{
  "modelRemap": { "claude-agent/opus": "vercel/anthropic/claude-opus-5.5" },
  "allowedProviders": ["vercel", "opencode"]
}
```

- Off by default (empty list). It runs on pull only, after `modelRemap`, in the same places: agent/command/mode
  `model:` frontmatter and `model` / `small_model` in `opencode.json(c)`.
- A mapped value is always kept. An unmapped value whose provider (the text before the first `/`) is not
  listed is removed, so the agent falls back to the default model instead of failing.
- Dropping is one-way: a machine that also pushes would push the removed lines. Use it on `pull-only` machines.

## Secrets

Secrets never go into the repository by default.

- **MCP keys** in `opencode.json` are scrubbed into the local overrides file (see above).
- **`includeSecrets`** (private repositories only) syncs `auth.json` and `mcp-auth.json`, plus anything in
  `extraSecretPaths`.
- **Push guard.** Before every push the plugin scans the files it would copy and refuses when it finds known
  secret values, common token shapes (`ghp_`, `sk-`, `AKIA`, JWTs, private keys, `Bearer <literal>`),
  secret-named keys with random-looking values or high-entropy tokens in config and script files. Add
  `opencode-synced:allow-secret` to a line to skip it. Disable with `"pushGuard": false` (not recommended).
- **`scan`** reports findings without printing values.
- **Infisical** can render secrets into private files that opencode reads with `{file:...}`, so values never
  appear in prompts, tool output, config files or Git. See [docs/infisical.md](docs/infisical.md).
- 1Password as a secrets backend is described in [docs/1Password.md](docs/1Password.md).

## Sessions and prompt stash

Both are opt-in, require a private repository and `includeSecrets`.

### Git backend (default)

`"includeSessions": true` copies, best effort, `opencode.db` (and `-wal`, `-shm`) and
`storage/{session,message,part,session_diff}/`. It can conflict with concurrent writers. `link` restores the
repository snapshot on a new machine; `pull` reapplies it even without new commits. Restart opencode after
either.

Files above 50 MiB (such as `opencode.db`) are stored as a versioned pointer plus 40 MiB parts under
`.opencode-synced/chunks/v1/`. Each pointer records part count, size, mode and SHA-256; pulls validate the
whole representation before atomically replacing the local file. Symlinks, unknown or missing parts, invalid
metadata, files over 4 GiB and more than 128 parts are rejected. If an earlier failed push already committed a
file over GitHub's size limit, the plugin stops and prints the exact commands to back up the branch and
rebuild only the unpushed commits.

### Turso backend

`"sessionBackend": { "type": "turso" }` is the concurrent-safe option for several active machines. Session
artifacts bypass Git; config and secrets still use the normal flow. Startup pulls sessions first, and a
background loop runs pull, push, pull on `turso.syncIntervalSec` (default 15). Setup is machine-local and
idempotent: it installs the Turso CLI if needed, logs in headlessly, creates or reuses the database and token
and stores credentials in a `0600` file outside the repository.

### Prompt stash

`"includePromptStash": true` syncs `~/.local/state/opencode/prompt-stash.jsonl` and `prompt-history.jsonl`.

## Commands and tools

| Command | Description |
| --- | --- |
| `/sync-init` | Create a new sync repository (first machine). |
| `/sync-link` | Link to an existing repository (additional machines). |
| `/sync-status` | Repository status, drift and last sync times. |
| `/sync-pull` | Fetch and apply remote config. |
| `/sync-push` | Commit and push local changes. |
| `/sync-enable-secrets` | Enable secrets sync (private repositories only). |
| `/sync-sessions-backend <git\|turso>` | Switch session backend. |
| `/sync-sessions-setup-turso` | Install, authenticate and provision Turso on this machine. |
| `/sync-sessions-migrate-turso` | Bootstrap and switch from Git to Turso sessions. |
| `/sync-sessions-cleanup-git` | Remove deprecated Git session artifacts after migration. |
| `/sync-resolve` | Resolve uncommitted changes in the clone using AI. |

On v2 the same operations are available through the `opencode_sync` tool (`init`, `link`, `status`, `pull`,
`push`, `settings`, `set-setting`, `overrides`, `set-overrides`, `scan`, and so on).

**Drift and dry runs.** `status` compares this machine with the repository: `Local changes:` counts synced
files that differ from the repo, and `Remote:` shows unpulled or unpushed commits. `pull` and `push` accept
`dryRun: true` to list what would change without changing anything; a push dry run stages into a throwaway
clone so it uses the real push logic and never touches your repository, config or overrides. Real runs end
with a per-file summary such as `2 files: 1 updated, 1 added`. Session data and secret files are never
compared or printed.

## Headless CLI and settings UI

For cron jobs, SSH sessions and appliance hooks:

```bash
node scripts/sync-cli.mjs status
node scripts/sync-cli.mjs pull --dry-run
node scripts/sync-cli.mjs set-setting key=autoSync.enabled value=true
node scripts/sync-cli.mjs overrides
node scripts/sync-cli.mjs set-overrides 'patch={"mcp":{"old-server":null}}'
node scripts/sync-cli.mjs scan
```

For a visual menu with a checkbox for every sync option, an overrides editor and Status, Pull and Push
buttons:

```bash
node scripts/sync-settings-ui.mjs --port 4877 --open
```

The UI binds to `127.0.0.1` only and mutations require a per-run token embedded in the page. Restart
opencode after changing settings.

## Troubleshooting and recovery

| Symptom | Likely cause and fix |
| --- | --- |
| "both changed" notice | Local edits and a remote change collided. Run pull or push yourself; the next pass continues. |
| Status says clone has uncommitted changes | Run `/sync-resolve`, or `cd ~/.local/share/opencode/opencode-synced/repo && git status && git pull --rebase`, then pull or push again. |
| Pulled config does not apply | Restart opencode. Plugin-applied overrides are read once at server start. |
| Push refused | The push guard found a secret. Run `scan`, move the value to an override or a secret file, and push again. |
| Machine never pulls | Check `Mode:` in `status`; a `pull-only` machine with `autoSync.pull: false` never pulls. |
| Plugin missing on an appliance | The host builds its plugin list from its own options; add the plugin there. |

Manual trigger: restart opencode to run the startup flow, or run the commands above.

## Removal

1. Remove the plugin entry from `plugin` (v1) or `plugins` (v2) in `~/.config/opencode/opencode.json(c)`.
2. Delete local configuration and state:
   ```bash
   rm ~/.config/opencode/opencode-synced.jsonc ~/.config/opencode/opencode-synced.overrides.jsonc
   rm -f ~/.config/opencode/opencode-synced.local.jsonc
   rm -f ~/.local/share/opencode/sync-state.json
   rm -rf ~/.local/share/opencode/opencode-synced
   ```
3. Optionally delete the backup repository on GitHub (`gh repo delete`). This is not done for you.

## Development

```bash
bun install
bun run build      # compile to dist/
bun run test       # unit tests
bun run lint
```

Project docs: [docs/v2.md](docs/v2.md) (v1 and v2 support), [docs/infisical.md](docs/infisical.md),
[docs/1Password.md](docs/1Password.md), [RELEASE.md](RELEASE.md), [CHANGELOG.md](CHANGELOG.md).

**End-to-end harness.** `python3 scripts/e2e/github_two_instance.py` runs two isolated opencode instances
against an ephemeral private GitHub repository and writes artifacts to `.memory/e2e/runs/<run-id>/`
(`--preflight-only` and `--keep-failed-repo` are available). `mise run local-pack-test` installs a packed
tarball into opencode's cache to test the artifact that would be published.

## Credits and license

Created by [Ian Hildebrand](https://github.com/iHildy/opencode-synced); this fork is maintained by
[Rahul Sharma](https://github.com/Rahulsharma0810). A command-line-only alternative exists:
[opencodesync](https://www.npmjs.com/package/opencodesync). Released under the [MIT License](LICENSE).
