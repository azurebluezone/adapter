# Main-branch update + install

`bin/update-install.mjs` is the one-command path from `main` to a working
OpenCode configuration. It is deliberately stricter than the installer alone:
it upgrades the checkout when safe, installs from a clean main snapshot, backs
up and replaces plugin-owned config, and verifies every bundled MCP server.

## One command

```bash
npm run update
# same thing
node bin/update-install.mjs
```

Preview without fetch, backup or write:

```bash
npm run update:dry
```

Non-interactive installs already pass `--yes` internally; the updater never
asks a question in the middle of a run.

## Source rules

| Checkout state | What the updater does |
|---|---|
| clean, behind `origin/main` | fast-forward, then install `origin/main` |
| clean, ahead or already current | leave the checkout alone, install `origin/main` |
| clean, diverged | merge `origin/main`; on conflict abort the merge |
| dirty or conflict | never stash, reset or overwrite; extract `origin/main` to a clean cache |
| no checkout | shallow clone, then download the branch tarball if clone fails |
| existing complete tree, no git/network | install the current tree and print a warning |

The archive is extracted under `~/.zombiecoder/source-cache/source-<sha>`; the
three newest snapshots are kept. `--offline` uses the current checkout/HEAD and
does not fetch. `--ref <ref>` installs an exact ref instead of `origin/<branch>`.

## Target selection

1. `--config-dir <path>` wins.
2. If the active `opencode` binary lives under `~/.opencode`, keep that
   self-contained root.
3. Otherwise use `${XDG_CONFIG_HOME:-~/.config}/opencode`.
4. A legacy `~/.opencode` is used when it is the only existing root.

If both global roots exist, the updater updates one and warns about the other.
`--retire-other` removes only a generated `plugins/zombiecoder.ts` loader from
the other root after backing it up; it does not delete user agents or config.

Project state under `<project>/.zombiecoder` (`SSOT.md`, `syllabus.md`,
`memory/`) is never part of this reset.

## What is replaced

Before writing, the target's `opencode.json`, runtime `zombiecoder/config.json`,
`models.json`, install proof, generated plugin entry and `agents/` directory are
copied to `~/.zombiecoder/install-logs/<timestamp>/backup/`.

The reset removes only plugin-owned state:

- agents whose system prompt carries the ZombieCoder marker or whose ID is a
  known roster ID, plus legacy `kobir`; the generated markdown is removed too;
- the bundled MCP names (`cdp`, `code-intel`, `image-brand`, `pdf-reader`,
  `public-api`, `video-forge`) and the remote `zombiecoder` entry;
- the generated provider id captured from the previous runtime config;
- `default_agent` / `model` / `small_model` that pointed at removed entries;
- runtime `config.json`, `models.json`, `install-proof.json` and `mcp.json`.

User agents, user MCP servers, permissions and skills are preserved. The
installer then writes the current main configuration, including its 11 roster
agents and permission rules. Use `--keep-config` to merge instead of replacing;
that keeps old agent/MCP entries by design and is not the recommended update.

`opencode.jsonc` without `opencode.json` is refused before any write: the
installer only reads strict JSON and silently skipping it would leave a broken
configuration. A corrupt `opencode.json` is backed up and rebuilt only with
`--yes`.

## Installation fallbacks

| Attempt | Behavior |
|---|---|
| 1 | normal install; missing CLI triggers `--opencode install` |
| 2 | `--no-probe-tools`; retry config-only with `--opencode none` if the CLI download failed |
| 3 | `--no-mcp-check --no-lsp`; MCP entries are still written |

Provider probing, dependency installation and LSP setup remain the installer's
job. `--fast` skips provider probing; `--force` forces dependency reinstall.
The updater reuses the previous provider URL and API key when the owner did not
pass new ones, so a config reset does not silently lose credentials. A key is
kept only while a provider URL remains; `--provider-url none` clears both. Keys
are passed through `ZOMBIECODER_PROVIDER_KEY`, never printed or stored in the
report.

## Verification

The final check requires:

- at least 11 agent entries;
- all six bundled MCP servers present as local commands, with their command
  files present on disk;
- `mcpAllow` in `zombiecoder/config.json` contains all six;
- both `goal_contract` permissions are `ask`;
- the generated plugin entrypoint exists;
- the installer audit passes when LSP was installed.

`--no-mcp` intentionally skips the MCP checks; `--no-lsp` or a degraded third
attempt skips the LSP-dependent audit and reports that honestly. A CLI that is
still missing is a warning unless `--strict` is set.

Exit codes: `0` pass, `1` install or verification failure, `2` usage or
preflight failure, `3` propagated low-disk stop.

Artifacts: `install.log` and `report.json` under
`~/.zombiecoder/install-logs/<timestamp>/`, plus the backup directory.

## Read-only installed root

A copied or unpacked install root can be owned by the current user yet carry
missing owner write bits (`0555` directories, `0400` files). POSIX then denies
creating the atomic temp file (`opencode.json.tmp-<pid>`) even though group bits
look writable. Both `bin/install.mjs` and `bin/update-install.mjs` call
`ensureOwnerWritable(root)` from `bin/fs-permissions.mjs` before their first
target write: existing owned files get `u+w`, directories get `u+wx`, symlinks
are skipped, and existing group/other bits stay. The normal mode normalization
still runs afterwards (config `0600`, plugin files `0644`, dirs `0755`).
Root-owned trees still need a one-time `chown`.

## Useful checks

```bash
node --check bin/fs-permissions.mjs
node --check bin/update-install.mjs
node --check bin/update-install-lib.mjs
node --experimental-strip-types --test test/fsPermissions.test.ts test/updateInstall.test.ts test/install.test.ts
node bin/update-install.mjs --dry-run --offline
```

`--no-install` exists for smoke tests and config-only runs; it is not the
normal update path.
