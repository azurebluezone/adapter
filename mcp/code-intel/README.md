# code-intel (Phases 1-5)

A local, read-only code intelligence MCP server and CLI for TypeScript,
JavaScript and PHP/Laravel. It answers "where is this symbol, what breaks if I
change it, and how does the request flow?" with `file:line` evidence, without
grep-and-open loops.

It does not edit code, call the network, or store source text.

- **Phase 1**: bounded scanner, sha256 per file, incremental SQLite graph,
  TypeScript/PHP parsing, `where` and `impact`.
- **Phase 2**: Mermaid `map` and `flow`, convention-aware Laravel routes and
  Eloquent relations, checked against a Laravel fixture.
- **Phase 3**: same functions through a CLI and MCP tools, incremental
  re-index that follows reverse-edge dependents, symbol `callgraph`, domain
  `map`, and a static HTML report.
- **Phase 4**: Blade view edges, JS/Blade `fetch`/`axios` to route edges,
  config/env key usage edges, middleware/table/view flow layers.
- **Phase 5**: trust gates: stale graph warning plus CLI `--strict` (exit 3),
  negative tests for dynamic routes/views/URLs, a secret guard proving `.env`
  and config values never reach the graph or report, an installed-artifact
  stdio proof and a temp-home live MCP check.

## Tools

Eight MCP tools; the CLI exposes the same functions.

| Tool | What it returns |
| --- | --- |
| `index` | Builds or refreshes the graph. Hashes every source file, parses changed files plus every file whose edges point at a changed node, and returns counts plus a deterministic `graph_hash`. |
| `where` | Definition `file:line` plus incoming references, calls, route handles, view and config edges. Unknown symbols return `found:false`, never a guess. |
| `impact` | Reverse-edge blast radius, depth-limited, with `file:line` and edge kind. |
| `map` | Without `domain`: deterministic Mermaid file graph (files as nodes, imports and view includes as edges). With `domain`: a bounded context map of matching symbols and their edges. Labels are sanitized for Mermaid. |
| `flow` | Deterministic Mermaid route flow: route to middleware, controller, referenced model, model table and rendered view, including `prefix(...)->group(...)` and `resource`/`apiResource` routes. Optional `route` filter accepts a route name or `METHOD /uri`. |
| `callgraph` | Depth-limited, deterministic Mermaid graph around one symbol: forward calls/routes/views/tables and reverse callers, capped at 200 nodes and 4 levels. |
| `stale` | Files changed, added or removed since the last index, compared by sha256. |
| `status` | Root, database path, parser version, counts, node types, edge kinds, languages, graph hash and index time. |

## CLI

```bash
node mcp/code-intel/cli.mjs index --root /path/to/project --force
node mcp/code-intel/cli.mjs where UserController::index --root /path/to/project
node mcp/code-intel/cli.mjs impact User --root /path/to/project --depth 2
node mcp/code-intel/cli.mjs flow "GET /users" --root /path/to/project
node mcp/code-intel/cli.mjs callgraph UserController::index --root /path/to/project
node mcp/code-intel/cli.mjs map --root /path/to/project --domain Order
node mcp/code-intel/cli.mjs map --root /path/to/project
node mcp/code-intel/cli.mjs stale --root /path/to/project
node mcp/code-intel/cli.mjs where User --root /path/to/project --strict
node mcp/code-intel/cli.mjs status --root /path/to/project
node mcp/code-intel/cli.mjs report --root /path/to/project \
  --out .zombiecoder/code-intel/report.html --title "Project map"
```

Every command prints JSON and exits 0 on success, 1 on a code-intel error.
An unknown symbol is `found:false`, not an error. `--strict` is the one
exception: a stale graph exits 3 with `STALE_INDEX` (see below).

## HTTP method (call from another local app)

`http.mjs` is a zero-dependency HTTP transport over the same `handleRpc` and
tool set as the stdio server. Bind defaults to loopback `127.0.0.1:7331`, so
any other application on this computer can call it while nothing is exposed to
the network. Requests whose `Host` header is not localhost/127.0.0.1/[::1] are
refused with 403.

```bash
# start the HTTP server (loopback only; override with --port, --host, --root)
node mcp/code-intel/http.mjs --port 7331 --root /path/to/project
npm run mcp:code-intel:http -- --port 7331 --root /path/to/project

# health: name, version, tool count
curl -s http://127.0.0.1:7331/health

# MCP handshake + tool list (JSON-RPC 2.0, stateless POST)
curl -s -X POST http://127.0.0.1:7331/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}'

curl -s -X POST http://127.0.0.1:7331/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# call a tool: root defaults to --root or ZOMBIECODER_PROJECT_ROOT when omitted
curl -s -X POST http://127.0.0.1:7331/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"where","arguments":{"symbol":"resolveRoot","root":"/path/to/project"}}}'
```

Endpoint contract:

- `POST /mcp` accepts one JSON-RPC 2.0 request object or a batch array and
  returns `application/json`; notifications (no `id`) return 202 with an empty
  body. Parse errors return 400 `-32700`, invalid requests 400 `-32600`,
  unknown methods 200 `-32601`, and every tool error uses the stdio
  `isError` content shape.
- `GET /health` returns `{ ok, name, version, transport: "http", tools,
  endpoints }`.
- `GET /mcp` is 405 (this transport is stateless POST JSON-RPC, no SSE stream);
  unknown paths are 404; bodies over 1,000,000 bytes are 413.
- `--port 0` picks an ephemeral port and prints the real URL on stderr; the
  default port can also be set with `CODE_INTEL_HTTP_PORT`.
- `--root <path>` fills `arguments.root` when a `tools/call` omits it.
- `--lock-file <path>` sets the running-instance lock (default
  `CODE_INTEL_HTTP_LOCK` or `<root>/.code-intel/http.lock`). The lock stores
  `pid`, `token` and `startedAt`; a second instance on the same lock exits 1
  with `locked: another code-intel HTTP server is already running` instead of
  fighting over the port, and a dead-pid lock is treated as stale. Closing the
  server removes it.
- `--log-dir <path>` sets the log directory (default `CODE_INTEL_HTTP_LOG_DIR`
  or `<root>/.code-intel/logs`). While running, each request is appended as one
  JSON line to a separate file: `success.jsonl` for 2xx/3xx and clean RPC
  results, `failure.jsonl` for 4xx and RPC/tool errors, and `issue.jsonl` for
  403/404/405/413/429, 5xx and server faults. Logging is best-effort and never
  fails the HTTP response.

Check the HTTP surface end to end:

```bash
node mcp/code-intel/http-check.mjs            # prints HTTP_MCP_OK
node mcp/code-intel/http-check.mjs --mode health
node mcp/code-intel/http-check.mjs --mode call
node --test mcp/code-intel/test/http.test.mjs
```

The HTTP transport keeps only the lock and its three log files beside the
project state; the database path and read-only write rules are the same as the
stdio server (`<root>/.zombiecoder/code-intel/`).

## Stale answers

Every query result carries a `stale` block with changed/added/removed files.
When the graph is stale the CLI prints `WARN Graph is stale: ...` on stderr and
still answers. `--strict` turns that warning into a refusal: no JSON answer,
`STALE_INDEX` on stderr and exit code 3, so a script never trusts an old graph.
Running `index` clears the warning. MCP clients should read the `stale` block
and index first when `stale.stale` is true.

## HTML report

`report` writes one self-contained file, default
`.zombiecoder/code-intel/report.html`. It contains counts, an architecture flow
(route to middleware to controller to model to table to view), a route table
with controller, middleware and definition line, a searchable symbol index and
the generated Mermaid source. It uses no CDN, no remote font and no network
request. The output path must stay inside the project root.

## Incremental indexing

`index` hashes files and only re-parses:

- added, changed and removed files;
- every file that declared an edge pointing at a node of those files;
- the same rule repeated to a bounded fixed point (5 rounds), so a model edit
  refreshes its controllers, the route file and the JS/Blade route references.

`graph_hash` is deterministic for the same file set and parser version. A
second index without edits re-parses nothing.

## PHP and Laravel

PHP parsing is syntactic plus convention; it never executes project code:

- namespace, class, interface, trait, enum, method, constant, property and
  explicit `$table` declarations;
- `use` imports, aliases and composer PSR-4 resolution from `autoload` and
  `autoload-dev`;
- `Route::get|post|put|patch|delete|options|any` with `[Controller::class,
  'method']`, `Controller::class`, `'Controller@method'` and closure actions;
- grouped routes with `Route::prefix(...)->group(...)`, chained
  `->middleware(...)`, group inheritance and route names;
- `Route::resource` and `Route::apiResource`;
- Eloquent relationships: `hasMany`, `hasOne`, `belongsTo`, `belongsToMany`,
  `morphMany`, `morphOne`, `morphToMany`, `morphTo`;
- `view(...)`/`View::make(...)`, `config(...)`, `env(...)` and `route(...)` calls
  with their line numbers; top-level `config/<file>.php` array keys become the
  config definitions;
- middleware names are stored as aliases, one node per route file and name;
  table names use the explicit `$table` first, otherwise Laravel's plural
  convention.

## Blade

`resources/views/**/*.blade.php` is parsed read-only:

- one `view` node per template, named `folder.file`;
- `@extends`, `@include`, `@includeIf`, `@includeWhen`, `@includeUnless`,
  `@each`, `@component` and `@livewire` become `view_includes` edges when the
  target template is indexed;
- `route('name')` becomes `route_ref`;
- `url('/path')` becomes `view_route` when a literal route matches.

A component class, a Blade component tag, a computed view name or a URL built
from a variable is not guessed and produces no edge.

## JavaScript HTTP calls

Literal same-origin calls are indexed with a line number:

- `fetch("/path")` with an optional `method:` in the same call;
- `axios.get|post|put|patch|delete|head|options("/path")`;
- `$.get`, `$.post`, `$.getJSON` and `$.ajax({ url, method })`;
- `route("name")` becomes `route_ref`.

An `http_call` node (`HTTP GET /users`) gets a `calls` edge from its file and a
`requests` edge to the matching Laravel route when the method and URI match.
External URLs, protocol-relative URLs and URLs built from variables are skipped
instead of guessed.

## Storage and privacy

- Database: `<root>/.zombiecoder/code-intel/graph.sqlite`.
- Stored: relative paths, file hashes, sizes, mtimes, symbol names, line numbers,
  edge kinds, middleware names, config and env key names and parser versions.
- Not stored: source text, config values, environment values, secrets, network
  data. `.env` files are not indexed at all (dotfile skip), and config values
  never enter a node: only the key name such as `payments.password` is stored.
  Phase 5 asserts both the database bytes and the HTML report against a fixture
  secret.
- `.zombiecoder/` is ignored by the project `.gitignore`, so the graph is local.
- The target project is read-only; the only writes are the database file and an
  explicitly requested report path inside the project root.

## Root resolution

The root is taken from, in order:

1. the `root` tool argument / `--root` flag;
2. `ZOMBIECODER_PROJECT_ROOT`;
3. the server working directory.

The resolved root must contain `package.json`, `composer.json`, `artisan`, `.git`
or `.zombiecoder`. The home directory, the filesystem root and the OpenCode
install root are refused.

## Parser

TypeScript/JavaScript parsing uses the compiler API loaded from the target
project's own `typescript` package (`createRequire(root/package.json)`) when it
is present. The pack gains no new runtime dependency, and a Laravel project
needs no `node_modules`: when TypeScript is absent, a dependency-free scanner
masks comments, strings and regex literals, then records top-level declarations,
class methods, imports and references to names the file declares or imports. It
never guesses types or dynamic dispatch; literal `fetch`/`axios`/`$.ajax` calls
and `route()` names are still collected, and PHP and Blade files keep their
dedicated parsers.

PHP parser version is `3`, Blade parser version is `1`; `parser_version` reports
`<typescript|js-fallback-2>+php-3+blade-1`. A stored graph whose
`parser_version` differs from the running parser is reparsed in full once, so a
parser fix reaches projects that only have unchanged files.

## Not resolved

Service-container binding, facade dispatch, middleware alias to class mapping,
dynamic route registration (`Route::get($uri, ...)` and concatenated URIs),
Blade component classes and tags, view names built from variables, JS URL
templates (`` `/users/${id}` ``), external URLs, inheritance beyond the declared
file and runtime dispatch remain outside the static graph instead of becoming
guesses. Phase 5 asserts these negatives against the fixture: a dynamic value
needs a manual read of the source, not a guessed node.

## Installed copy

The installer and updater register every bundled server under
`<config-dir>/mcp/<name>/server.mjs`, add it to `mcp.servers`, and add the name
to the plugin's `mcpAllow` list. For code-intel the entry points at
`<config-dir>/mcp/code-intel/server.mjs`. Verify the installed copy from
outside the server:

```bash
opencode mcp list
# cdp, code-intel, image-brand, pdf-reader, public-api and video-forge all report connected
```

The updater's audit also runs the `mcp.code-intel` probe and prints
`PASS mcp.code-intel` after the server answers `tools/list` over stdio. If
`code-intel` is missing while the other bundled servers are listed, the
installed tree predates the server: run the updater against the root that holds
`opencode.json`, then restart the OpenCode app or service. The updater backs up
the config, copies the bundled servers, refreshes `mcp.servers` and `mcpAllow`,
and audits the result.

```bash
node bin/update-install.mjs --config-dir ~/.opencode
```

A `~/.config/opencode/opencode.json` symlink keeps reading the same file, so
only the self-contained root needs the update.

## Checks

```bash
node mcp/code-intel/selfcheck.mjs          # live stdio MCP surface on this repo
node mcp/code-intel/phase2-check.mjs       # Laravel fixture: routes/models/map/flow
node mcp/code-intel/phase3-check.mjs       # CLI, incremental, callgraph, domain map, report
node mcp/code-intel/phase4-check.mjs       # Blade/JS/config/env edges and flow layers
node mcp/code-intel/phase5-check.mjs       # stale/negative/secret/installed/live-MCP gates
node mcp/code-intel/real-project-check.mjs # bounded copy of a real Laravel project
node --test mcp/code-intel/test/*.test.mjs # unit suite
```

`phase5-check.mjs` copies the server into a temporary install root, answers a
real stdio `tools/call`, then registers the same copy in a temporary OpenCode
home and polls `opencode mcp list` until the server reports connected. When the
`opencode` binary is absent, that live probe prints `SKIPPED` and the installed
stdio proof still gates.

A consumer that closes the pipe early (`| head -n 1`, `| grep -q`) is treated as
a normal end of output: the check exits 0 without an EPIPE stack trace, so a
release wrapper reads a verdict instead of a crash. Without that guard the next
`console.log` threw an unhandled EPIPE and the gate looked broken.

`real-project-check.mjs` reads `CODE_INTEL_REAL_PROJECT` (default
`/home/sahon/Music/z-evo`), copies only source directories to a temporary root
and fails closed when the project is missing.
