# code-intel (Phase 2)

A local, read-only code intelligence MCP server for TypeScript, JavaScript and
PHP/Laravel. It answers "where is this symbol, what breaks if I change it, and
how does the request flow?" with `file:line` evidence, without grep-and-open
loops.

Phase 2 adds a convention-aware PHP layer and Mermaid output:

- bounded scanner with a project ignore list;
- sha256 per source file;
- incremental SQLite graph via `node:sqlite`;
- syntactic TypeScript AST parser resolved from the target project, optional;
- PHP parsing for namespaces, classes, methods, PSR-4 imports, Laravel routes
  and Eloquent relationships;
- seven tools: `index`, `where`, `impact`, `map`, `flow`, `stale`, `status`.

It does not edit code, call the network, or store source text.

## Tools

| Tool | What it returns |
| --- | --- |
| `index` | Builds or refreshes the graph. Hashes every source file, parses changed files and their direct importers, and returns counts plus a deterministic `graph_hash`. |
| `where` | Definition `file:line` plus incoming references, calls and Laravel route handles. Unknown symbols return `found:false`, never a guess. |
| `impact` | Reverse-edge blast radius, depth-limited, with `file:line` and edge kind, including route edges. |
| `map` | Deterministic Mermaid `flowchart LR` file graph: indexed files as nodes, resolved imports as edges. Labels are sanitized for Mermaid. |
| `flow` | Deterministic Mermaid route flow for Laravel: route to controller to referenced model, including `prefix(...)->group(...)` and `resource`/`apiResource` routes. |
| `stale` | Files changed, added or removed since the last index, compared by sha256. |
| `status` | Root, database path, parser version, counts, graph hash and index time. |

## PHP and Laravel

PHP parsing is syntactic plus convention; it never executes project code:

- namespace, class, interface, trait, enum and method declarations;
- `use` imports, aliases and composer PSR-4 resolution from `autoload` and
  `autoload-dev`;
- `Route::get|post|put|patch|delete|options|any` with `[Controller::class,
  'method']`, `Controller::class`, `'Controller@method'` and closure actions;
- grouped routes with `Route::prefix(...)->group(...)` and route names;
- `Route::resource` and `Route::apiResource`;
- Eloquent relationships: `hasMany`, `hasOne`, `belongsTo`, `belongsToMany`,
  `morphMany`, `morphOne`, `morphToMany`, `morphTo`.

Not resolved: service-container binding, middleware aliases, Blade templates,
dynamic route registration and inheritance beyond the declared file. Those
remain outside the static graph instead of becoming guesses.

A PHP or Laravel project needs no `node_modules` and no TypeScript install.
When TypeScript is missing, PHP files are still parsed and JS/TS files are
recorded with a `PARSER_MISSING` error instead of failing the whole index.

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

The resolved root must contain `package.json`, `composer.json`, `artisan`, `.git`
or `.zombiecoder`. The home directory, the filesystem root and the OpenCode
install root are refused. This prevents accidentally indexing the whole machine.

## Parser

TypeScript parsing uses the compiler API loaded from the target project's own
`typescript` package (`createRequire(root/package.json)("typescript")`). The pack
gains no new runtime dependency.

PHP parsing is implemented in `php.mjs` with bounded comment/string masking and
offset-preserving scans. It does not evaluate PHP.

Precision is `syntactic+convention`:

- TypeScript: top-level declarations, class/interface members, import bindings,
  relative module resolution, identifier references and calls;
- PHP: declarations, PSR-4 class imports, class references, Laravel routes and
  Eloquent relationships;
- direct importers are reparsed when a file changes.

## Determinism

`graph_hash` is sha256 over sorted `(relative path, file sha256, parser version)`
pairs. The parser version includes both the TypeScript version and the PHP
parser version, so a PHP parser change invalidates the old hash. It does not
include mtimes or index time, so two index runs over the same tree with the same
parsers produce the same hash.

`map` and `flow` order nodes and edges deterministically and are bounded by
`max_nodes` and `max_edges`; the response reports whether either limit truncated
the diagram.

## Proof

```bash
node mcp/code-intel/selfcheck.mjs
node mcp/code-intel/phase2-check.mjs
node --test mcp/code-intel/test/*.test.mjs
```

The selfcheck indexes this repository and asserts:

- the seven tools are listed over stdio JSON-RPC;
- two index runs produce the same `graph_hash`;
- `where resolveAllowedPath` returns `src/zombie/context.ts:694` plus callers;
- `impact resolveAllowedPath` lists the same files;
- `map` renders a deterministic Mermaid file graph;
- `flow` renders the checked-in Laravel fixture routes deterministically;
- `stale` is clean after an index;
- an unknown symbol returns `found:false`.

`phase2-check.mjs` copies the Laravel fixture to a temporary directory, indexes
it without TypeScript, and prints one marker per verified requirement:

- `PHASE2_LARAVEL_OK`;
- `PHASE2_MAP_OK`;
- `PHASE2_FLOW_OK`;
- `PHASE2_PHP_IMPACT_OK`;
- `PHASE2_MERMAID_SAFE_OK`;
- `PHASE2_INSTALL_DOCS_OK`;
- `CODE_INTEL_PHASE2_OK`.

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
asserts that `where`, `impact`, `map` and `flow` are present. A remote clone that
runs the normal installer gets the same seven-tool server and the same probe.

## Limits

- The graph is a static approximation; tests and real runs remain the release
  gate.
- A symbol that is only used through a string, a dynamic import or a framework
  registry may be missing.
- `impact` depth is capped at 5 and results at 2000 to keep output bounded.
- `map` keeps at most 300 file nodes and 1000 edges; `flow` keeps at most 400
  nodes and 1200 edges.
