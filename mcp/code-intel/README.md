# code-intel (Phase 1)

A local, read-only code intelligence MCP server for TypeScript and JavaScript.
It answers "where is this symbol and what breaks if I change it?" with
`file:line` evidence, without grep-and-open loops.

Phase 1 is deliberately narrow:

- bounded scanner with a project ignore list;
- sha256 per source file;
- incremental SQLite graph via `node:sqlite`;
- syntactic TypeScript AST parser resolved from the target project;
- tools: `index`, `where`, `impact`, `stale`, `status`.

It does not edit code, call the network, or store source text.

## Tools

| Tool | What it returns |
| --- | --- |
| `index` | Builds or refreshes the graph. Hashes every source file, parses changed files and their direct importers, and returns counts plus a deterministic `graph_hash`. |
| `where` | Definition `file:line` plus incoming references/calls. Unknown symbols return `found:false`, never a guess. |
| `impact` | Reverse-edge blast radius, depth-limited, with `file:line` and edge kind. |
| `stale` | Files changed, added or removed since the last index, compared by sha256. |
| `status` | Root, database path, parser version, counts, graph hash and index time. |

## Storage and privacy

- Database: `<root>/.zombiecoder/code-intel/graph.sqlite`.
- Stored: relative paths, file hashes, sizes, mtimes, symbol names, line numbers,
  edge kinds and parser versions.
- Not stored: source text, secrets, environment values, network data.
- `.zombiecoder/` is ignored by the project `.gitignore`, so the graph is local.
- The target project is read-only; the only write is the database file.

## Root resolution

The root is taken from, in order:

1. the `root` tool argument;
2. `ZOMBIECODER_PROJECT_ROOT`;
3. the server working directory.

The resolved root must contain `package.json`, `.git` or `.zombiecoder`.
The home directory, the filesystem root and the OpenCode install root are
refused. This prevents accidentally indexing the whole machine.

## Parser

The parser is the TypeScript compiler API loaded from the target project's own
`typescript` package (`createRequire(root/package.json)("typescript")`). The
pack gains no new runtime dependency.

If the target project has no TypeScript, `index` returns `PARSER_MISSING` with a
hint. It never falls back to regex-only parsing.

Phase 1 precision is `syntactic`:

- top-level declarations, class/interface members and enum members;
- import bindings, re-exports and relative module resolution;
- identifier references and calls that resolve to an indexed symbol;
- direct importers are reparsed when a file changes.

Out of scope until a later phase: type-checked call resolution, dynamic
dispatch, string-based registration, dependency injection, framework routes,
and non-TypeScript languages.

## Determinism

`graph_hash` is sha256 over sorted `(relative path, file sha256, parser version)`
pairs. It does not include mtimes or index time, so two index runs over the same
tree with the same parser produce the same hash.

`index` also hashes the current tree before answering `where`/`impact`, so a
stale graph is reported instead of silently trusted.

## Proof

```bash
node mcp/code-intel/selfcheck.mjs
```

The selfcheck indexes this repository, runs the index twice, and asserts:

- the five tools are listed over stdio JSON-RPC;
- two index runs produce the same `graph_hash`;
- `where resolveAllowedPath` returns `src/zombie/context.ts:694` plus callers in
  `src/plugin.ts`, `src/zombie/symbols.ts`, `src/zombie/server.ts` and
  `test/context.test.ts`;
- `impact resolveAllowedPath` lists the same files;
- `stale` is clean after an index;
- an unknown symbol returns `found:false`.

The final marker is `CODE_INTEL_PHASE1_OK`. The test surface is:

```bash
node --test mcp/code-intel/test/*.test.mjs
```

## Runtime requirement

`node:sqlite` is unflagged from Node.js 22.13 and 23.4. The local verification
used Node.js 24.22.2. On older runtimes `index` returns `SQLITE_UNAVAILABLE`
instead of crashing the whole server.

## Installer integration

The installer copies every `mcp/<name>/server.mjs` directory, registers each one
under `mcp.servers` in `opencode.json`, and adds the names to
`zombiecoder/config.json` `mcpAllow`. A normal install therefore includes
`code-intel`; `--no-local-mcp` opts out.

The installer probe performs a real `initialize` + `tools/list` handshake and
asserts that `where` and `impact` are present.

## Limits

- The graph is a static approximation; tests and real runs remain the release
  gate.
- A symbol that is only used through a string, a dynamic import or a framework
  registry may be missing.
- `impact` depth is capped at 5 and results at 2000 to keep output bounded.
- Phase 2 will add Mermaid `map`/`flow` output and a framework-aware layer.
