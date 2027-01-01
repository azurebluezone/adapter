# OpenCode version baseline

This file is the single OpenCode version baseline for the ZombieCoder docs.
Other documents link here instead of each restating a different minimum.

## Supported baseline

| Item | Value | Evidence |
| --- | --- | --- |
| Supported major | OpenCode V2 only | `bin/install.mjs` refuses V1 (`found OpenCode ... (V1) ... This installer writes V2 config`) |
| Enforced minimum V2 version | none beyond V2 | `bin/install.mjs` has no stricter minimum check for V2 builds |
| Observed local CLI | `2.2.5` (`opencode --version`, `/home/sahon/.local/node/bin/opencode`) | live probe 2027-01-01 |
| Recorded desktop runtime | `2.3.2` | `docs/LSP.md` live probe capture |
| `session.idle` event observation | not observed on V2.1.3 | `doc/Runtime Operations.md` (§ প্লাগইন surface) |

## How to read version claims

- A supported baseline claim points here; it is either "V2" or a documented
  refusal of V1. There is no hidden 2.0.32 or 2.1.1 minimum in the installer.
- An observed version (for example `2.2.5` or `2.3.2`) is dated evidence from a
  probe, not a minimum version requirement.
- Version-gated behavior must be re-probed before relying on it: run
  `opencode --version` and check the current official docs at
  <https://opencode.ai/docs/>.
- `npm test` and the install tests run against the test harness, not the
  developer's installed OpenCode; a passing suite does not prove a specific
  runtime version.
