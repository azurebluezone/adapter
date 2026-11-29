# Work Handoff — OpenCode alignment and installer refresh

## Goal

Compare this plugin with official OpenCode documentation and address three items:

1. Add an agent matching OpenCode's built-in `build` agent ID.
2. Make installs refresh the plugin source while preserving user/project data.
3. Replace model-written intent PASS/FAIL with deterministic plugin-owned verification.

Official references reviewed: https://opencode.ai/docs/agents/, https://opencode.ai/docs/migrate-v1/, https://opencode.ai/docs/permissions/, https://opencode.ai/docs/build/plugins/server.

## Final status

The work is committed on `main`. Stale model-judge assumptions were removed
from the check scripts; deterministic verification is covered by
`test/intentJudge.test.ts` plus the plugin, roster and wiring suites.

Verification (all exit 0):

- `npm run typecheck`
- `npm run docs:check`
- `npm run check:repo`
- `npm test` — 375 tests, 375 pass, 0 fail
- `npm run identity:check`
- `npm run integrity:check`
- `npm run check` (the CI chain)
- `npm run e2e:install` — 6/6 checks pass
- `bash -n install.sh`, `node --check bin/install.mjs`, `node --check scripts/integrity.mjs`

Installer notes: bundled MCP servers register by default and
`--no-local-mcp` opts out. Legacy plugin retirement backs up the replaced
entry, plugin graph and symlink under `.backups/duplicate-plugin-*` before
removing the duplicate loader. The bootstrap proof expects the ten-agent
roster.

## OpenCode interpretation

- `build` is a built-in agent ID that may be overridden; it is not an agent mode.
- Documented agent modes are `primary`, `subagent`, and `all`.
- Plugin-managed LSP is distinct from native OpenCode LSP behavior.
- Permission rules may use saved approvals; do not claim every action always prompts.

## Environment note

The npm cache was cleared to recover disk space; it is disposable and will be recreated as needed. No project files or user configuration were removed for that cleanup.
