# Code-intel `$.ajax` regex infinite loop fix

Date: 2026-12-14

## Symptom

`mcp/code-intel/indexer.mjs` stopped indexing a project as soon as a scanned
JavaScript file contained a jQuery AJAX call such as:

```js
$.ajax({url: "/api/items", method: "GET"});
```

The index command never returned. The same file also left the installed copy at
`/home/sahon/.opencode/mcp/code-intel/indexer.mjs` affected.

## Root cause

The `ajaxRe` declaration ended with the `s` flag only:

```js
const ajaxRe =
  /\$\.ajax\s*\(\s*\{[^}]*?url\s*:\s*(['"`])([^'"`]+)\1[^}]*?(?:method|type)\s*:\s*(['"`])([A-Za-z]+)\3/s;
while ((match = ajaxRe.exec(masked)) !== null) addCall(match[4], match[2], match.index);
```

Without the global `g` flag, `RegExp.prototype.exec` always starts at
`lastIndex = 0` and returns the same first match. `lastIndex` does not advance,
so the `while` condition stays true forever. The sibling loops already carried
the flag: `fetchRe` (line 736), `axiosRe` (line 744), `jqueryRe` (line 746), and
`routeRe` (line 754).

## Loop behaviour

The diagram shows why the old expression never terminates and what changes with
the global flag:

```mermaid
flowchart TD
    A[Read JavaScript file] --> B[maskCodeForScan]
    B --> C[ajaxRe.exec masked]
    C --> D{Match found?}
    D -- No --> E[Return httpCalls and routeRefs]
    D -- Yes --> F[addCall method path line]
    F --> G{ajaxRe has the g flag?}
    G -- No --> H[lastIndex stays 0]
    H --> C
    G -- Yes --> I[lastIndex advances past the match]
    I --> C
```

## Fix

One character: the `ajaxRe` flags are now `/gs`.

```js
const ajaxRe =
  /\$\.ajax\s*\(\s*\{[^}]*?url\s*:\s*(['"`])([^'"`]+)\1[^}]*?(?:method|type)\s*:\s*(['"`])([A-Za-z]+)\3/gs;
```

The pattern consumes at least one character for a match, so a global `exec`
cannot return a zero-length match that would stall `lastIndex` again.

## Regression test

`mcp/code-intel/test/code-intel.test.mjs` now includes:

- A temporary JavaScript fixture with `public/app.js` containing two
  `$.ajax` calls, one `method` and one `type`.
- `indexProject({ root, force: true })`, then
  `statusProject(root).by_type` must report two `http_call` rows.
- A source scan that requires `g` on `fetchRe`, `axiosRe`, `jqueryRe`,
  `routeRe`, and on the two-line `ajaxRe` declaration.

The test prints `AJAX_INDEX_NO_HANG` only after both calls are indexed, and
`ALL_REGEX_LOOPS_GLOBAL` only after the source scan passes.

Before the fix the same fixture would keep calling the old `ajaxRe.exec` and
never reach the assertion. The focused suite now reports 14 tests passed, 0
failed.

## Install and reload

The installed server is a separate process started by OpenCode. A source fix is
not live until the installed file is replaced and the code-intel MCP process is
reloaded. The install step uses a clean source tree because
`bin/update-install.mjs` leaves a dirty checkout untouched and materialises
`origin/main` instead. The updater accepts an explicit clean tree through
`--source`.

```bash
node bin/update-install.mjs \
  --source /tmp/opencode/zc-source-fixed \
  --config-dir /home/sahon/.opencode \
  --fast
```

After the installed file contains `/gs;`, the running code-intel server must be
restarted. The verification below records the installed path, the process start
time, and the focused index result.

## Verification

| Check | Evidence |
| --- | --- |
| Source regex | `mcp/code-intel/indexer.mjs:751` ends `/gs;` |
| Sibling loops | lines 736, 744, 746, 754 carry `g` |
| Regression suite | `node --test mcp/code-intel/test/code-intel.test.mjs`: 14 pass, 0 fail |
| Markers | `AJAX_INDEX_NO_HANG`, `ALL_REGEX_LOOPS_GLOBAL` |
| Installed copy | `/home/sahon/.opencode/mcp/code-intel/indexer.mjs` contains `/gs;` after install |
| Live server | new code-intel process start time and a successful installed-copy index |

## Limits

- The test fixture covers literal `$.ajax({url, method|type})` calls. Dynamic
  URLs with interpolation are intentionally skipped by the indexer, both before
  and after this fix.
- The regression test proves termination and two-call detection on a small
  fixture; it does not index the full Z Evo tree. The live install check and the
  installed-copy end-to-end index are the proof for the deployed file.
