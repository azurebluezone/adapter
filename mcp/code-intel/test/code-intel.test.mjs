import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CodeIntelError,
  flowProject,
  impactSymbol,
  indexProject,
  mapProject,
  resolveRoot,
  staleProject,
  statusProject,
  whereSymbol,
} from "../indexer.mjs";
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

function laravelFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-laravel-"));
  fs.cpSync(LARAVEL_FIXTURE, root, { recursive: true });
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

test("a PHP project indexes without TypeScript; JS files report PARSER_MISSING", () => {
  const phpRoot = laravelFixture();
  try {
    const result = indexProject({ root: phpRoot, force: true });
    assert.equal(result.ok, true);
    assert.equal(result.files.scanned, 6);
    assert.equal(result.files.errors, 0);
    assert.match(result.parser_version, /php-2/);
    assert.ok(result.nodes >= 20, `expected PHP nodes, got ${result.nodes}`);
  } finally {
    cleanup(phpRoot);
  }

  const jsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-no-ts-"));
  try {
    fs.writeFileSync(path.join(jsRoot, "package.json"), JSON.stringify({ name: "no-ts", private: true }));
    fs.writeFileSync(path.join(jsRoot, "a.js"), "export const a = 1;\n");
    const result = indexProject({ root: jsRoot, force: true });
    assert.equal(result.ok, true);
    assert.equal(result.files.scanned, 1);
    assert.equal(result.files.errors, 1);
    assert.match(result.error_samples[0].error, /PARSER_MISSING/);
    assert.equal(whereSymbol(jsRoot, "a").found, false);
  } finally {
    cleanup(jsRoot);
  }
});

test("indexes a Laravel fixture: routes, controllers, models, map and flow", () => {
  const root = laravelFixture();
  try {
    const index = indexProject({ root, force: true });
    assert.equal(index.ok, true);
    assert.equal(index.files.scanned, 6);
    assert.equal(index.files.errors, 0);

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
    assert.equal(flowProject(root).diagram, flow.diagram, "flow is not deterministic");

    const map = mapProject(root);
    assert.equal(map.ok, true);
    assert.equal(map.format, "mermaid");
    assert.ok(map.diagram.includes("routes/web.php"));
    assert.ok(map.diagram.includes("app/Http/Controllers/UserController.php"));
    assert.ok(map.edges > 0);
    assert.equal(mapProject(root).diagram, map.diagram, "map is not deterministic");

    const status = statusProject(root);
    assert.equal(status.files, 6);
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

test("JSON-RPC surface lists seven tools and reports unknown tools", async () => {
  assert.deepEqual(
    TOOLS.map((tool) => tool.name).sort(),
    ["flow", "impact", "index", "map", "stale", "status", "where"],
  );
  const init = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.result.serverInfo.name, "code-intel");
  const list = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(list.result.tools.length, 7);
  const unknown = await handleRpc({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "nope", arguments: {} },
  });
  assert.equal(unknown.result.isError, true);
  assert.match(unknown.result.content[0].text, /UNKNOWN_TOOL/);
});
