# Design review: the agent workflow proposal against the current code

Review basis: the current tree after the updater, delegation, timeout, focus and
syllabus fixes. This is a code review plus test evidence, not a claim that every
path was exercised live.

## Short verdict

The proposal's direction is sound. The hard parts that now exist in code are:
bounded context, live SSOT, a three-failure breaker, deterministic contract
checks, bundled MCP registration, an 11-agent roster, bounded cross-domain
delegation, a configurable check timeout, content fallback in focus, and
read-only health hints plus automatic onboarding evidence in the syllabus.

Deliberately not implemented: semantic/embedding search over the repository,
automatic model switching in the middle of a session, and silent network
skill installation. Each would add cost or supply-chain risk without making a
claim more verifiable.

## 1. Context and targeted file selection

Implemented:

- `CONTEXT_LIMITS` caps the whole injected pack at 6400 bytes: SSOT 900,
  syllabus 450, request 1100, focus 600, memory 1100, skill cards 700
  (`src/zombie/context.ts`). The full SSOT and syllabus stay on disk.
- Focus resolves up to 5 primary and 8 related files, with 700 bytes of file
  text (`FOCUS_LIMITS`, `src/zombie/focus.ts`).
- When no filename scores strongly, a bounded content pass reads at most 800
  sorted text-like files, 96 KB each and 4 MB total, counts literal request
  terms, and returns at most 5 content hits (`contentFallback`). An explicit
  filename or path still wins; the fallback never overrides it.
- SSOT is generated from a live filesystem scan (`src/zombie/ssot.ts`).
- Session memory keeps the newest ten turns in the prompt and archives the
  rest; the pack trims older material.

Remaining gap: this is lexical and bounded, not a semantic code index. A vague
symptom with no distinctive identifier can still miss the right file. A diff,
failing test name or route string entered by the user is the cheap signal;
embedding the whole repository is not required for that.

## 2. SSOT, syllabus and footprint

Implemented:

- The syllabus seed contains scope, discovered footprint, a directory map,
  read-only health hints, agents, twelve standing rules, input intake and an
  append-only lessons section (`renderSyllabusSeed`, `src/zombie/syllabus.ts`).
- Health hints count test files, log files, CI config and docs from the path
  index. The block explicitly says no test command ran; it is a hint, not a
  diagnosis.
- `project_onboarding` runs during plugin setup, reads manifests, docs, tests,
  logs, TODO/FIXME markers and the recent audit trail, and appends the real
  gaps and failures to the syllabus (`src/plugin.ts`, `src/zombie/onboarding.ts`).
- First contact scans a new working directory and writes the footprint; the
  syllabus is upgraded without dropping old lessons (`ensureSyllabus`).

Remaining gap: onboarding is evidence collection, not a test run. A project
whose only failure appears when its test suite runs is still `NOT_TESTED`
until an agent or the user runs that suite. Auto-running unknown project tests
during a scan would be slow, side-effecting and unsafe.

## 3. Intent checks, verification and the breaker

Implemented:

- `goal_contract` open/close runs a real check, records a literal expected
  marker and refuses a close without a matching observed output.
- The check timeout is 5–300 seconds, default 120 seconds. `timeout_ms` is
  persisted in the contract, so close and its intent checks see the same
  limit; `ZOMBIECODER_CHECK_TIMEOUT_MS` supplies the default. The baseline is
  a quick probe capped at 60 seconds (`src/zombie/goalContract.ts`,
  `src/zombie/server.ts`).
- The circuit breaker stops after 2 failures in a 5-minute window and keeps
  the same agent; it deliberately does not switch agents
  (`src/zombie/circuitBreaker.ts`).

Correction: there is no three-minute circuit breaker. The wall-clock is a
five-minute failure window, and a single check may run up to five minutes.
The timeout fix removes the old two-minute ceiling for legitimate long suites;
it does not make the breaker wall-clock based.

## 4. Models: free, fallback and UI choice

Implemented:

- Install probes the provider and falls back to the free/baseline model when
  the custom provider is slow or tool-less (`bin/install.mjs`).
- With `agentModelPins: true` (the installer seed default), the main agent
  stays unpinned so the UI `/models` choice governs the session; subagents get
  the selected catalog mapping. With `false`, every agent inherits the session
  model (`src/roster.ts`, `src/plugin.ts`).
- `--model-strategy` supports auto, custom, free, baseline and random.

Remaining gap: model fallback happens at install time. A provider that dies
mid-session is handled by the same agent/breaker, not by an automatic switch.
An automatic switch would need every switch recorded, or evidence and
reproducibility get worse.

## 5. Agents, modes and delegation

Implemented:

- Ten profiles, all `mode: all`; the UI-selected agent is the primary and the
  others can be selected or delegated (`src/roster.ts`, `src/agents/*.ts`).
- Delegation is capped at 4 in one batch. The task owner remains the reporter.
- `zombiecoder` and `manu` may launch any work specialist, never a chair
  (including themselves). A role agent may launch any other work specialist
  except a chair or itself. `majnu` cannot delegate. This keeps cross-domain
  review available without turning every agent into an unrestricted router
  (`SPECIALIST_TARGETS`, `allowedSpecialistTargets`).

Remaining gap: delegation is bounded by target IDs and permissions, not by a
semantic task router. The owner still chooses the right specialist; the plugin
enforces who may launch whom and blocks nested swarms.

## 6. Skills, dependency install and web search

Implemented:

- Native skills live once under the install root and are registered through
  `skill_catalog`; the context pack carries a 700-byte skill-lite card.
- `autoSkills` defaults to true, but an absent skill is fetched on demand; the
  plugin does not guess a missing skill from the request and install it
  silently (`src/plugin.ts`, `src/zombie/skillCatalog.ts`).
- Web search/fetch tools are available and permissioned, but they are not a
  deterministic truth oracle; the claim gate checks evidence labels.

Remaining gap: the proposal's "if the skill is missing, install it" is not
automatic. A known skill works; a missing one costs an explicit `skill_catalog`
call. Automatic network installs would add supply-chain risk without a pinned
source and checksum, so the current boundary is deliberate.

## 7. MCP and configuration on update

Implemented in the installer and updater:

- Six bundled local MCP servers (`cdp`, `code-intel`, `image-brand`, `pdf-reader`,
  `public-api`, `video-forge`) are
  registered under `mcp.servers` with local commands; `--no-local-mcp` is the
  opt-out. `mcpAllow` is written to the runtime config.
- The installer's normal config merge is non-destructive. Running it alone can
  preserve stale plugin-owned agents/MCP entries, so the updater resets only
  plugin-owned state after a backup.
- `bin/update-install.mjs` fetches/merges `origin/main` or uses a clean
  archive, backs up config, resets plugin-owned agents/MCP/provider state,
  runs the installer with fallbacks, verifies at least 11 agents, all bundled
  MCP commands/files, `mcpAllow`, goal permissions and the entrypoint, then
  writes `report.json`.
- `--opencode auto` resolves to `install` when no CLI exists; a failed
  download degrades to a config-only install instead of pretending success.

Remaining boundary: `opencode.jsonc` alone is refused because the installer
reads strict JSON. That refusal is safer than silently ignoring the only real
config.

## 8. Things the proposal should not change

- Do not inject the full SSOT/syllabus every turn; the 6400-byte cap is a
  deliberate defense against context overload.
- Do not remove the goal contract / evidence gate to make the agent faster.
- Do not auto-run a full test suite during the first scan.
- Do not add unrestricted auto-install of skills from the network.
- Do not make the breaker hand the task to a different agent; that hides
  accountability.

## Priority

| Priority | Change | Status |
|---|---|---|
| P0 | updater config reset + MCP verification | done in `bin/update-install.mjs` |
| P1 | broaden role-agent delegation with bounded targets | done |
| P1 | configurable check timeout (5–300s, default 120s) | done |
| P2 | read-only first-turn health hints in syllabus | done |
| P2 | bounded content/symbol fallback for vague focus | done |
| P3 | semantic code index | not planned; bounded lexical evidence is the current design |
| P3 | mid-session automatic model switch | not planned; would need a recorded switch trail |
| P3 | automatic network skill install | not planned; explicit on-demand install is safer |