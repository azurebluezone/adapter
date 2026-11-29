# Design review: the agent workflow proposal against the current code

Review basis: repository at `d836347` plus the updater in this change. Findings
below cite the file and line that implement or miss the behavior. This is a code
review, not a claim that every path was exercised live.

## Short verdict

The proposal's direction is sound, but it is not a description of the current
system. Several hard parts already exist: bounded context, a live SSOT, a
three-failure breaker, deterministic contract checks, a 10-agent roster and
default-on local MCP. The largest real gaps are (1) config replacement and MCP
repair on update, (2) the narrow role-agent delegation matrix, (3) no automatic
problem analysis in the first syllabus, (4) no wall-clock three-minute limit,
and (5) no automatic skill install. The updater in this change fixes (1).

## 1. Context and targeted file selection

Implemented:

- `CONTEXT_LIMITS` caps the whole injected pack at 6400 bytes: SSOT 900,
  syllabus 450, request 1100, focus 600, memory 1100, skill cards 700
  (`src/zombie/context.ts:23-38`). The full SSOT and syllabus stay on disk.
- Focus selection resolves up to 5 primary and 8 related files, with 700 bytes
  of file text (`src/zombie/focus.ts:17-23`, `245-273`).
- SSOT is generated from a live filesystem scan, not from a stored stale list
  (`src/zombie/ssot.ts:3-5`, `writeSsot` at 213).
- Session memory keeps the newest ten turns in the prompt and archives the
  rest; the pack trims older material (`src/zombie/context.ts:359-361`).

Gap: focus is lexical. It matches request terms, paths and project files; it is
not a semantic code index. A precise request naming a file or route is well
served. A vague symptom ("the page is broken") can rank unrelated files first
because there is no symbol or call-graph search behind it.

Predicted outcome: the current design already avoids sending the whole repo, so
the proposal's "send only the relevant part" is mostly satisfied. It does not
guarantee the right part for vague symptoms. Adding a bounded fallback query
(recent diff, failing test name, route string) is cheaper and safer than
embedding the repository.

## 2. SSOT, syllabus and footprint

Implemented:

- The syllabus seed contains scope, discovered footprint, a directory map,
  agents, twelve standing rules, input intake and an append-only lessons section
  (`src/zombie/syllabus.ts:47-124`). It explicitly says the footprint is not a
  separate file (`src/zombie/syllabus.ts:87-89`).
- First contact scans a new working directory and writes the footprint; the
  syllabus is upgraded without dropping old lessons (`ensureSyllabus`,
  `src/zombie/syllabus.ts:162`).

Gap: the seed is a map, not a diagnosis. It does not read the test output,
package scripts, logs or known failures and write "what is broken" on the first
turn. The lessons section starts empty (`src/zombie/syllabus.ts:119-121`). The
agent is instructed to append verified lessons, but nothing forces an automatic
health pass. The user's observation that the syllabus has no findings is
therefore correct until an agent writes one.

Predicted outcome: on a fresh project the agent knows the shape but not the
current failure. It must spend a turn reading tests/logs. Auto-running the full
test suite during a scan is a bad trade: slow, side-effecting and unsafe on
unknown repositories. A read-only "health hints" block (declared test command,
CI config, last log timestamp, TODO/FIXME count) is the defensible middle.

## 3. Intent checks, verification and the breaker

Implemented:

- `goal_contract` open/close runs a real check, records a literal expected
  marker and refuses a close without a matching observed output
  (`src/zombie/server.ts` around the contract handlers; baseline at `817`).
- Check timeout is 120 seconds; the baseline gets 60 seconds
  (`src/zombie/server.ts:85-87`, `1246-1256`).
- The circuit breaker stops after 3 failures in a 5-minute window and keeps
  the same agent; it deliberately does not switch to another agent
  (`src/zombie/circuitBreaker.ts:8`, `65-96`).

Correction: there is no three-minute circuit breaker. The wall-clock is a
five-minute failure window, and a single check may run two minutes. A suite
that needs four minutes will time out before the breaker is relevant.

Predicted outcome: deterministic checks and the breaker do what the proposal
wants for ordinary failures. Long builds/tests are the weak point. A
configurable per-check timeout (default 120s, hard ceiling maybe 300s) is the
honest fix; shortening the breaker window would not help.

## 4. Models: free, fallback and UI choice

Implemented:

- Install probes the provider and falls back to the free/baseline model when
  the custom provider is slow or tool-less (`bin/install.mjs:1787-1835`).
- Per-agent model pins are opt-in (`agentModelPins === true`), not the default
  (`bin/install.mjs:499-507`). With pins off, the main agent keeps the
  session/UI-selected model and subagents inherit it (`src/roster.ts:220-241`).
- `--model-strategy` supports auto, custom, free, baseline and random
  (`bin/install.mjs:179`, `407-411`, `528`).

Gap: model fallback happens at install time. At runtime, a provider error is
handled by the same agent/breaker, not by an automatic switch to another
model. A UI `/models` change on the main agent wins; a pinned subagent can
still ignore it by design.

Predicted outcome: the system is resilient to a bad initial provider, not to a
provider that dies mid-session. Automatic mid-session switching would make
evidence and reproducibility worse unless every switch is recorded.

## 5. Agents, modes and delegation

Implemented:

- Ten profiles, all `mode: all`; the selected agent is the primary, and the
  others can be selected or delegated (`src/agents/*.ts:10 profiles`;
  `src/roster.ts:71-94`).
- Delegation is capped at 4 in one batch (`src/roster.ts:97`,
  `src/plugin.ts:2320-2328`). The task owner remains the reporter.
- `zombiecoder` and `manu` may call all specialists; `majnu` cannot delegate;
  role agents get a narrow reviewer list (`src/roster.ts:83-94`).

Gap: the matrix is narrower than the proposal. `jarin`, `brishti`, `rashed`,
`halim`, `tuhin` and `build` may delegate only to `majnu`. `nila` may call
`majnu`, `brishti` or `jarin`. If the user selects Nila as main, Nila cannot
ask Rashed about a performance bug or Halim about docs, even though both are in
the roster. This is likely to feel like the "domain expert is not available"
problem the proposal is trying to solve.

Predicted outcome: main-agent selection works, but cross-domain delegation is
not general. Broadening the matrix needs a permission and accountability rule:
allow a bounded second opinion, keep the selected agent as owner, cap the batch
at four, and keep `majnu` as the evidence gate. Do not silently turn every
agent into an unrestricted router.

## 6. Skills, dependency install and web search

Implemented:

- Native skills live once under the install root and are registered through
  `skill_catalog`; the context pack carries a 700-byte skill-lite card
  (`src/plugin.ts:1097-1125`, `src/zombie/context.ts:35-36`).
- `autoSkills` defaults to true, but an absent skill is fetched on demand; the
  plugin does not guess a missing skill from the request and install it
  silently (`src/plugin.ts:234-264`, `1097-1110`).
- Web search/fetch tools are available and permissioned, but they are not a
  deterministic truth oracle; the claim gate checks evidence labels, not the
  internet.

Gap: the proposal's "if the skill is missing, install it" is not automatic.
Predicted outcome: a known skill works; a missing one costs an explicit
`skill_catalog` call. Automatic network installs would add supply-chain risk
without a pinned source and checksum, so the current caution is justified.

## 7. MCP and configuration on update

Implemented in the installer:

- Bundled local MCP is default-on; `--no-local-mcp` is the opt-out
  (`bin/install.mjs:184`, `406`).
- The three servers are registered under `mcp.servers` with local commands
  (`bin/install.mjs:2004-2025`); `mcpAllow` is written to the runtime config
  (`bin/install.mjs:1638-1643`).

Gap before this change: `opencode.json` merge preserved every previous agent
and MCP entry (`bin/install.mjs:1856`, `2005-2025`), and there was no reset
flag. A stale install could keep old agents, old bundled servers and an empty
`mcpAllow`. On this machine both `~/.opencode` and `~/.config/opencode` had
`mcpAllow: []` before the updater test, which matches the user's report that
MCP was not configured automatically.

`--opencode auto` also never downloads (`bin/install.mjs:188-190`); only
`install` does. The new updater handles both: it fetches/merges or uses a clean
main archive, backs up and resets plugin-owned config, registers all three MCP
servers, verifies exact names and the allowlist, and falls back to config-only
if the CLI download fails.

Predicted outcome: running the old installer alone can leave a working-looking
but stale configuration. Running the updater changes the outcome because it
removes the stale entries before the installer writes the current ones. It
still refuses `opencode.jsonc`, which is the correct failure mode.

## 8. Things the proposal should not change

- Do not inject the full SSOT/syllabus every turn; the 6400-byte cap is a
  deliberate defense against context overload.
- Do not remove the goal contract / evidence gate to make the agent faster.
- Do not auto-run a full test suite during the first scan.
- Do not add unrestricted auto-install of skills from the network.
- Do not make the breaker hand the task to a different agent; that hides
  accountability.

## Priority

| Priority | Change | Why |
|---|---|---|
| P0 | updater config reset + MCP verification | stale config was the observed failure |
| P1 | broaden role-agent delegation with bounded reviewers | selected main agent cannot use all domain experts |
| P1 | configurable check timeout | 120s cuts off real suites; no 3-minute wall clock exists |
| P2 | read-only first-turn health hints in syllabus | gives findings without running unknown tests |
| P2 | semantic/symbol fallback for vague focus | lexical focus misses unnamed symptoms |
| P3 | opt-in pinned subagent models | useful for reproducibility, harmful as a default |
