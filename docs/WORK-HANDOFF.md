# Work Handoff — OpenCode alignment and installer refresh

## Goal

Compare this plugin with official OpenCode documentation and address three items:

1. Add an agent matching OpenCode's built-in `build` agent ID.
2. Make installs refresh the plugin source while preserving user/project data.
3. Replace model-written intent PASS/FAIL with deterministic plugin-owned verification.

Official references reviewed: https://opencode.ai/docs/agents/, https://opencode.ai/docs/migrate-v1/, https://opencode.ai/docs/permissions/, https://opencode.ai/docs/build/plugins/server.

## Current working-tree state

This work is on branch `main`, based on commit `722145d` (`feat: add deterministic domain routing`). It was not yet committed when this handoff was written. Check `git status` after checkout/recovery; do not assume the worktree is unchanged.

Implemented but not fully verified:

- Added the `build` controller and registered it in the ten-agent roster.
- Added syllabus intent-checklist parsing, request-term coverage, SHA-256 freezing, and per-requirement check assessment.
- Integrated checklist capture and real command execution into `goal_contract` open/close.
- Removed the registered `intent_judge` tool and the model-driven judge controller flow; converted the shared `intentJudge.ts` module into deterministic verdict utilities.
- Added a scope guard and adjusted several tests/scripts for the `build` roster entry.

Important: the installer source-copy/prune implementation has not been changed in this work. Preserve user config, skills, syllabus, memory, and other project data if implementing refresh behavior.

## Verification so far

- `npm run typecheck`: passed once after the initial source changes. Rerun after any edits.
- `npm test`: last run failed, 375 tests total, 363 passed and 12 failed. The failures include missing `intentChecklist` in old contract callers, stale roster/UI expectations, old judge-flow scripts, and route-gate tests using synthetic rather than plugin-stored verdicts. Read the full test output after recovery and update tests to verify the intended deterministic behavior, not to weaken the behavior.
- `npm run e2e:install`: prior run failed 4/6 checks. Observed issues included an agent-count expectation of 9 vs implementation 10, duplicate-plugin cleanup expecting a backup but finding none, and remote-bootstrap integrity checking. These have not been fixed or rerun.
- No successful docs/integrity/install checks have been run after these changes.

## Remaining work

1. Finish removing stale `intent-judge` / `intent_judge` assumptions, especially `scripts/check-intent-judge.mjs`, `scripts/check-ui-surface.mjs`, `scripts/check-word-control.mjs`, `package.json` scripts, and related UI tests. Keep deterministic intent checks covered by focused tests instead.
2. Update all `goal_contract` open callers with a checklist whose requirements cover the exact recorded request and whose check commands are real and distinguish before/after behavior.
3. Verify checklist immutability, exact original-request binding, baseline behavior, per-requirement output matching, verdict storage, and worker-answer gating. A model-authored or synthetic PASS must never release the gate.
4. Inspect `bin/install.mjs` copy/prune and `install.sh`; add/update E2E assertions for refresh fidelity and preservation of user-owned config, skills, syllabus, and memory. Investigate the backup and remote-bootstrap failures.
5. Update docs that still describe the old judge flow or conflict with official OpenCode behavior.
6. Run and record exit codes/final summaries for:
   - `npm run typecheck`
   - `npm test`
   - `npm run docs:check`
   - `npm run integrity:check` (and regenerate the integrity manifest only when source work is final)
   - `npm run e2e:install`
   - `npm run check:repo` / `npm run check:live` if relevant

## OpenCode interpretation

- `build` is a built-in agent ID that may be overridden; it is not an agent mode.
- Documented agent modes are `primary`, `subagent`, and `all`.
- Plugin-managed LSP is distinct from native OpenCode LSP behavior.
- Permission rules may use saved approvals; do not claim every action always prompts.

## Environment note

The npm cache was cleared to recover disk space; it is disposable and will be recreated as needed. No project files or user configuration were removed for that cleanup.
