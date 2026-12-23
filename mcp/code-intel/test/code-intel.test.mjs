import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  CodeIntelError,
  callGraphProject,
  flowProject,
  impactSymbol,
  indexProject,
  mapProject,
  resolveRoot,
  staleProject,
  statusProject,
  whereSymbol,
} from "../indexer.mjs";
import { writeReport } from "../report.mjs";
import { TOOLS, handleRpc } from "../server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const TS_SOURCE = path.join(REPO_ROOT, "node_modules", "typescript");
const LARAVEL_FIXTURE = path.join(HERE, "fixtures", "laravel-app");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-"));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture", private: true }));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.symlinkSync(TS_SOURCE, path.join(root, "node_modules", "typescript"), "dir");
  fs.writeFileSync(
    path.join(root, "src", "a.ts"),
    "export function shared(x: number): number {\n  return x + 1;\n}\n",
  );
  fs.writeFileSync(
    path.join(root, "src", "b.ts"),
    'import { shared } from "./a.ts";\n\nexport function use(): number {\n  return shared(1);\n}\n',
  );
  fs.writeFileSync(
    path.join(root, "src", "c.ts"),
    'import { use } from "./b.ts";\n\nexport const value = use();\n',
  );
  return root;
}

function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

function graphRows(root, type) {
  const db = new DatabaseSync(path.join(root, ".zombiecoder", "code-intel", "graph.sqlite"));
  try {
    return db.prepare("SELECT name, name_path, file FROM nodes WHERE type = ?").all(type);
  } finally {
    db.close();
  }
}

function graphFiles(root) {
  const db = new DatabaseSync(path.join(root, ".zombiecoder", "code-intel", "graph.sqlite"));
  try {
    return db.prepare("SELECT path FROM files").all().map((row) => row.path);
  } finally {
    db.close();
  }
}

function laravelFixture({ typescript = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-laravel-"));
  fs.cpSync(LARAVEL_FIXTURE, root, { recursive: true });
  if (typescript) {
    fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
    fs.symlinkSync(TS_SOURCE, path.join(root, "node_modules", "typescript"), "dir");
  }
  return root;
}

test("indexes a fixture and resolves where/impact deterministically", () => {
  const root = fixture();
  try {
    const first = indexProject({ root, force: true });
    assert.equal(first.ok, true);
    assert.match(first.graph_hash, /^[a-f0-9]{64}$/);
    assert.equal(first.files.scanned, 3);
    assert.ok(first.nodes > 0);
    assert.ok(first.edges > 0);

    const second = indexProject({ root });
    assert.equal(second.ok, true);
    assert.equal(second.graph_hash, first.graph_hash);
    assert.equal(second.files.changed, 0);
    assert.equal(second.files.added, 0);
    assert.equal(second.files.removed, 0);

    const where = whereSymbol(root, "shared");
    assert.equal(where.ok, true);
    assert.equal(where.found, true);
    assert.equal(where.definitions[0].file, "src/a.ts");
    assert.equal(where.definitions[0].line, 1);
    assert.ok(where.references.some((item) => item.file === "src/b.ts"));
    assert.equal(where.stale.stale, false);

    const impact = impactSymbol(root, "shared", { depth: 2 });
    assert.equal(impact.ok, true);
    assert.equal(impact.found, true);
    assert.ok(impact.files.includes("src/b.ts"));
    assert.ok(impact.files.includes("src/c.ts"));

    const status = statusProject(root);
    assert.equal(status.indexed, true);
    assert.equal(status.files, 3);
    assert.equal(status.graph_hash, first.graph_hash);
  } finally {
    cleanup(root);
  }
});

test("a changed file is stale and the next index rewrites the hash", () => {
  const root = fixture();
  try {
    const first = indexProject({ root, force: true });
    fs.writeFileSync(
      path.join(root, "src", "b.ts"),
      'import { shared } from "./a.ts";\n\nexport function use(): number {\n  return shared(2);\n}\n',
    );
    const stale = staleProject(root);
    assert.equal(stale.ok, true);
    assert.equal(stale.stale, true);
    assert.deepEqual(stale.changed, ["src/b.ts"]);
    assert.deepEqual(stale.added, []);
    assert.deepEqual(stale.removed, []);

    const second = indexProject({ root });
    assert.equal(second.ok, true);
    assert.notEqual(second.graph_hash, first.graph_hash);
    assert.equal(second.files.changed, 1);
    assert.equal(staleProject(root).stale, false);
  } finally {
    cleanup(root);
  }
});

test("a stale graph carries a warning and clears it after reindex", () => {
  const root = fixture();
  try {
    indexProject({ root, force: true });
    assert.equal(whereSymbol(root, "shared").stale.warning, null);
    fs.writeFileSync(
      path.join(root, "src", "b.ts"),
      'import { shared } from "./a.ts";\n\nexport function use(): number {\n  return shared(3);\n}\n',
    );
    const stale = whereSymbol(root, "shared");
    assert.equal(stale.stale.stale, true);
    assert.match(stale.stale.warning, /Graph is stale: 1 file/);
    assert.match(staleProject(root).warning, /Graph is stale: 1 file/);
    indexProject({ root });
    assert.equal(whereSymbol(root, "shared").stale.warning, null);
  } finally {
    cleanup(root);
  }
});

test("dynamic routes, views and URLs produce no guessed nodes", () => {
  const root = laravelFixture({ typescript: false });
  try {
    fs.writeFileSync(
      path.join(root, "routes", "dynamic.php"),
      "<?php\n\nuse Illuminate\\Support\\Facades\\Route;\n\n$uri = '/dynamic-route';\nRoute::get($uri, function () {\n    return 'dynamic';\n});\nRoute::get('/computed-' . 'route', function () {\n    return 'computed';\n});\n",
    );
    fs.writeFileSync(
      path.join(root, "resources", "views", "dynamic.blade.php"),
      "@extends($layout)\n@include($partial)\n@include('users.row')\n{{ route($routeName) }}\n{{ url($dynamicPath) }}\n",
    );
    fs.writeFileSync(
      path.join(root, "resources", "js", "dynamic.js"),
      'const url = "/variable-call";\nfetch(url);\nfetch("https://example.com/external");\naxios.get(`/users/${id}`);\nfetch("/static-call", { method: "GET" });\n$.post(dynamicPath);\n',
    );
    indexProject({ root, force: true });

    const routes = graphRows(root, "route").map((row) => row.name);
    assert.ok(routes.includes("GET /users"), "static fixture route missing");
    assert.equal(routes.some((name) => /computed|dynamic-route/.test(name)), false);

    const calls = graphRows(root, "http_call").map((row) => row.name);
    assert.ok(calls.includes("HTTP GET /static-call"), "static HTTP call missing");
    assert.equal(calls.some((name) => name.includes("${")), false);
    assert.equal(calls.some((name) => name.includes("example.com")), false);
    assert.equal(calls.some((name) => name.includes("/variable-call")), false);

    assert.equal(whereSymbol(root, "HTTP GET /users/${id}").found, false);
    assert.equal(whereSymbol(root, "HTTP GET https://example.com/external").found, false);
    assert.equal(whereSymbol(root, "GET /computed-' . 'route").found, false);
  } finally {
    cleanup(root);
  }
});

test(".env and config values never reach the graph or the report", () => {
  const root = laravelFixture({ typescript: false });
  try {
    const envSecret = "phase5-env-secret-9f1c2ab7";
    const configSecret = "phase5-config-secret-4d2e8f01";
    fs.writeFileSync(path.join(root, ".env"), `APP_KEY=${envSecret}\nDB_PASSWORD=${envSecret}\n`);
    fs.writeFileSync(
      path.join(root, "config", "payments.php"),
      `<?php\n\nreturn [\n    'password' => '${configSecret}',\n];\n`,
    );
    indexProject({ root, force: true });

    const dbBytes = fs.readFileSync(path.join(root, ".zombiecoder", "code-intel", "graph.sqlite"));
    assert.equal(dbBytes.includes(Buffer.from(envSecret)), false);
    assert.equal(dbBytes.includes(Buffer.from(configSecret)), false);
    assert.ok(graphRows(root, "config").some((row) => row.name === "payments.password"));
    assert.ok(graphRows(root, "env").some((row) => row.name === "APP_ENV"));
    assert.equal(graphFiles(root).some((rel) => rel === ".env" || rel.startsWith(".env")), false);

    writeReport(root, ".zombiecoder/code-intel/test-report.html");
    const html = fs.readFileSync(
      path.join(root, ".zombiecoder/code-intel/test-report.html"),
      "utf8",
    );
    assert.equal(html.includes(envSecret), false);
    assert.equal(html.includes(configSecret), false);
  } finally {
    cleanup(root);
  }
});

test("a PHP or JS project indexes without TypeScript through the dependency-free fallback", () => {
  const phpRoot = laravelFixture({ typescript: false });
  try {
    const result = indexProject({ root: phpRoot, force: true });
    assert.equal(result.ok, true);
    assert.equal(result.files.scanned, 11);
    assert.equal(result.files.errors, 0);
    assert.match(result.parser_version, /js-fallback-2\+php-3/);
    assert.ok(result.nodes >= 20, `expected PHP nodes, got ${result.nodes}`);
    assert.equal(whereSymbol(phpRoot, "UserController").found, true);
    assert.equal(whereSymbol(phpRoot, "loadUsers").found, true);
    assert.equal(
      result.error_samples.some((item) => /PARSER_MISSING/.test(item.error)),
      false,
    );
  } finally {
    cleanup(phpRoot);
  }

  const jsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-no-ts-"));
  try {
    fs.writeFileSync(path.join(jsRoot, "package.json"), JSON.stringify({ name: "no-ts", private: true }));
    fs.mkdirSync(path.join(jsRoot, "public", "admin", "js"), { recursive: true });
    fs.writeFileSync(
      path.join(jsRoot, "public", "admin", "js", "image-preview.js"),
      "export const a = 1;\nexport function previewFile() {\n  return a;\n}\nfetch('/api/items');\n",
    );
    const result = indexProject({ root: jsRoot, force: true });
    assert.equal(result.ok, true);
    assert.equal(result.files.scanned, 1);
    assert.equal(result.files.errors, 0);
    assert.match(result.parser_version, /js-fallback-2/);
    assert.equal(whereSymbol(jsRoot, "previewFile").found, true);
    assert.equal(
      whereSymbol(jsRoot, "previewFile").definitions[0].file,
      "public/admin/js/image-preview.js",
    );
    assert.equal(whereSymbol(jsRoot, "a").found, true);
    const httpCalls = statusProject(jsRoot).by_type.find((row) => row.type === "http_call");
    assert.equal(httpCalls?.count, 1, "literal fetch was dropped without TypeScript");
    console.log("JS_FALLBACK_INDEXED");
  } finally {
    cleanup(jsRoot);
  }
});

test("js fallback keeps declarations after a regex literal that contains quotes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-regex-"));
  try {
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "regex-js", private: true }),
    );
    fs.writeFileSync(
      path.join(root, "app.js"),
      [
        "class Box {",
        "  escapeHtml(text) {",
        '    return text.replace(/[&<>"\']/g, (char) => char);',
        "  }",
        "}",
        "function afterRegex() {",
        "  return 1;",
        "}",
        "export { afterRegex };",
        "",
      ].join("\n"),
    );
    const result = indexProject({ root, force: true });
    assert.equal(result.files.errors, 0);
    assert.equal(whereSymbol(root, "Box").found, true);
    assert.equal(whereSymbol(root, "escapeHtml").found, true);
    assert.equal(
      whereSymbol(root, "afterRegex").found,
      true,
      "a quote inside a regex literal must not hide the rest of the file",
    );
    console.log("JS_REGEX_MASK_OK");
  } finally {
    cleanup(root);
  }
});

test("indexes a Laravel fixture: routes, controllers, models, map and flow", () => {
  const root = laravelFixture();
  try {
    const index = indexProject({ root, force: true });
    assert.equal(index.ok, true);
    assert.equal(index.files.scanned, 11);
    assert.equal(index.files.errors, 0);
    assert.match(index.parser_version, /php-3\+blade-1/);

    const controller = whereSymbol(root, "UserController");
    assert.equal(controller.found, true);
    assert.equal(controller.definitions[0].file, "app/Http/Controllers/UserController.php");
    assert.ok(controller.references.some((item) => item.file === "routes/web.php"));

    const action = whereSymbol(root, "UserController::index");
    assert.equal(action.found, true);
    assert.ok(action.references.some((item) => item.file === "routes/web.php"));
    assert.ok(action.references.some((item) => item.kind === "routes"));

    const route = whereSymbol(root, "GET /users");
    assert.equal(route.found, true);
    assert.equal(route.definitions[0].file, "routes/web.php");

    const impact = impactSymbol(root, "UserController::index", { depth: 1 });
    assert.equal(impact.found, true);
    assert.ok(impact.files.includes("routes/web.php"), "impact misses the route edge");

    const users = impactSymbol(root, "User", { depth: 2 });
    assert.equal(users.found, true);
    assert.ok(users.files.includes("app/Http/Controllers/UserController.php"));
    assert.ok(users.files.includes("app/Models/Post.php"));

    const flow = flowProject(root);
    assert.equal(flow.ok, true);
    assert.equal(flow.format, "mermaid");
    assert.ok(flow.routes >= 4, `expected at least 4 routes, got ${flow.routes}`);
    for (const label of ["GET /users", "GET /admin/users", "GET /v2/users", "RESOURCE /posts"]) {
      assert.ok(flow.diagram.includes(label), `flow misses ${label}`);
    }
    assert.ok(flow.diagram.includes("UserController"));
    assert.ok(flow.diagram.includes("Post"));
    assert.ok(flow.diagram.includes('-->|route|'));
    assert.ok(flow.diagram.includes('-->|relates|'));
    assert.ok(flow.diagram.includes('-->|middleware|'), "flow misses middleware");
    assert.ok(flow.diagram.includes('-->|view|'), "flow misses views");
    assert.ok(flow.diagram.includes('-->|includes|'), "flow misses view includes");
    assert.ok(flow.diagram.includes('-->|table|'), "flow misses tables");
    assert.equal(flowProject(root).diagram, flow.diagram, "flow is not deterministic");

    const kindCount = (kind) =>
      statusProject(root).edge_kinds.find((row) => row.kind === kind)?.count ?? 0;
    for (const kind of [
      "view_renders",
      "view_includes",
      "view_route",
      "route_ref",
      "config_uses",
      "env_uses",
      "uses_table",
      "middleware",
      "requests",
    ]) {
      assert.ok(kindCount(kind) > 0, `missing ${kind} edges`);
    }
    const status = statusProject(root);
    const typeCount = (type) => status.by_type.find((row) => row.type === type)?.count ?? 0;
    assert.equal(typeCount("view"), 3);
    assert.equal(typeCount("table"), 2);
    assert.equal(typeCount("middleware"), 2);
    assert.equal(typeCount("http_call"), 3);
    assert.ok(typeCount("config") >= 3);
    assert.ok(typeCount("env") >= 3);
    const configRef = whereSymbol(root, "app.name");
    assert.equal(configRef.found, true);
    assert.ok(
      configRef.definitions.some((item) => item.file === "config/app.php"),
      "config key has no config-file definition",
    );

    const map = mapProject(root);
    assert.equal(map.ok, true);
    assert.equal(map.format, "mermaid");
    assert.ok(map.diagram.includes("routes/web.php"));
    assert.ok(map.diagram.includes("app/Http/Controllers/UserController.php"));
    assert.ok(map.edges > 0);
    assert.equal(mapProject(root).diagram, map.diagram, "map is not deterministic");

    const status2 = statusProject(root);
    assert.equal(status2.files, 11);
    assert.equal(status.graph_hash, index.graph_hash);
  } finally {
    cleanup(root);
  }
});

test("Mermaid labels cannot break the diagram", () => {
  const root = laravelFixture();
  try {
    fs.appendFileSync(
      path.join(root, "routes", "web.php"),
      "\nRoute::get('/evil\"]-->click', [UserController::class, 'index'])->name('evil\"];click');\n",
    );
    indexProject({ root, force: true });
    const flow = flowProject(root);
    assert.equal(flow.ok, true);
    assert.ok(flow.diagram.includes("/evil"));
    assert.ok(!flow.diagram.includes('evil"]'), "hostile label reached the diagram");
    assert.ok(!/^\s*click\b/m.test(flow.diagram), "hostile keyword reached the diagram");
    const nodeLines = flow.diagram.split("\n").filter((line) => line.includes('["'));
    assert.ok(nodeLines.length > 0);
    for (const line of nodeLines) {
      assert.match(line, /^  n\d+\["[^"\[\]]*"\]$/, `unsafe Mermaid node line: ${line}`);
    }
    assert.equal(flowProject(root).diagram, flow.diagram, "flow is not deterministic");
  } finally {
    cleanup(root);
  }
});

test("an incremental model edit keeps reverse edges in unchanged dependents", () => {
  const root = laravelFixture();
  try {
    indexProject({ root, force: true });
    const userFile = path.join(root, "app/Models/User.php");
    const source = fs.readFileSync(userFile, "utf8");
    fs.writeFileSync(
      userFile,
      source.replace(
        /\n}\s*$/,
        "\n    public function latestPost()\n    {\n        return $this->hasOne(Post::class);\n    }\n}\n",
      ),
    );
    const second = indexProject({ root });
    assert.equal(second.ok, true);
    assert.equal(second.files.changed, 1);
    assert.ok(
      second.files.reparsed > 1,
      "reverse-edge dependents were not re-parsed after a model edit",
    );
    assert.equal(whereSymbol(root, "User::latestPost").found, true);
    const impact = impactSymbol(root, "User", { depth: 2 });
    assert.equal(impact.found, true);
    assert.ok(
      impact.files.includes("app/Http/Controllers/UserController.php"),
      "controller edge was lost after the model edit",
    );
    assert.ok(
      impact.files.includes("routes/web.php"),
      "route edge was lost after the model edit",
    );
    assert.equal(statusProject(root).graph_hash, second.graph_hash);
  } finally {
    cleanup(root);
  }
});

test("callgraph and static HTML report are deterministic and local", () => {
  const root = laravelFixture();
  try {
    indexProject({ root, force: true });
    const graph = callGraphProject(root, { symbol: "UserController::index", depth: 2 });
    assert.equal(graph.ok, true);
    assert.equal(graph.found, true);
    assert.match(graph.diagram, /^flowchart LR\n/);
    assert.ok(graph.diagram.includes("GET /users"), "callgraph misses the browser call");
    assert.ok(graph.diagram.includes("-->|routes|"), "callgraph misses route edges");
    assert.ok(graph.diagram.includes("-->|view_renders|"), "callgraph misses view edges");
    assert.ok(graph.diagram.includes("-->|requests|"), "callgraph misses request edges");
    const again = callGraphProject(root, { symbol: "UserController::index", depth: 2 });
    assert.equal(again.diagram, graph.diagram, "callgraph is not deterministic");

    const written = writeReport(root, ".zombiecoder/code-intel/report.html", {
      title: "Fixture Report",
    });
    assert.equal(written.ok, true);
    const html = fs.readFileSync(written.out, "utf8");
    assert.ok(html.includes("Fixture Report"));
    assert.ok(html.includes("Route flow"));
    assert.ok(html.includes("routes/web.php"));
    assert.ok(html.includes("users.index"));
    assert.ok(!html.includes("<script src="), "report must not load an external script");
    assert.ok(!/https?:\/\//.test(html), "report must not reference a remote URL");
    assert.throws(() => writeReport(root, "../escape.html"), /escapes the project root/);
  } finally {
    cleanup(root);
  }
});

test("home and filesystem root are refused", () => {
  assert.throws(
    () => resolveRoot(os.homedir()),
    (error) => error instanceof CodeIntelError && error.code === "ROOT_REFUSED",
  );
  assert.throws(
    () => resolveRoot(path.parse(process.cwd()).root),
    (error) => error instanceof CodeIntelError && error.code === "ROOT_REFUSED",
  );
});

test("unknown symbol returns found:false instead of a guess", () => {
  const root = fixture();
  try {
    indexProject({ root, force: true });
    const result = whereSymbol(root, "__definitely_missing__");
    assert.equal(result.ok, true);
    assert.equal(result.found, false);
  } finally {
    cleanup(root);
  }
});

test("the $.ajax regex is global and indexes two calls without hanging", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-ajax-"));
  try {
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "ajax-fixture", private: true }));
    fs.mkdirSync(path.join(root, "public"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "public", "app.js"),
      "$.ajax({url: '/api/one', method: 'GET'});\n$.ajax({url: '/api/two', type: 'POST'});\n",
    );
    const result = indexProject({ root, force: true });
    assert.equal(result.ok, true);
    const httpCalls = statusProject(root).by_type.find((row) => row.type === "http_call");
    assert.equal(httpCalls?.count, 2, "both $.ajax calls must be indexed");
    console.log("AJAX_INDEX_NO_HANG");
  } finally {
    cleanup(root);
  }

  // Source scan: every web-call loop must carry the global flag. The ajax
  // declaration spans two lines, so it is checked separately.
  const source = fs.readFileSync(path.join(HERE, "..", "indexer.mjs"), "utf8");
  for (const [name, pattern] of Object.entries({
    fetchRe: /const fetchRe = .*\/g;$/m,
    axiosRe: /const axiosRe = .*\/g;$/m,
    jqueryRe: /const jqueryRe = .*\/g;$/m,
    routeRe: /const routeRe = .*\/g;$/m,
  })) {
    assert.match(source, pattern, `${name} must carry the global flag`);
  }
  assert.match(source, /const ajaxRe =\s*\n\s*\/.+?\/gs;/s, "ajaxRe must carry the global flag");
  console.log("ALL_REGEX_LOOPS_GLOBAL");
});

test("JSON-RPC surface lists eight tools and reports unknown tools", async () => {
  assert.deepEqual(
    TOOLS.map((tool) => tool.name).sort(),
    ["callgraph", "flow", "impact", "index", "map", "stale", "status", "where"],
  );
  const init = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.result.serverInfo.name, "code-intel");
  const list = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(list.result.tools.length, 8);
  const unknown = await handleRpc({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "nope", arguments: {} },
  });
  assert.equal(unknown.result.isError, true);
  assert.match(unknown.result.content[0].text, /UNKNOWN_TOOL/);
});
