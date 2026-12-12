import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CodeIntelError,
  impactSymbol,
  indexProject,
  resolveRoot,
  staleProject,
  statusProject,
  whereSymbol,
} from "../indexer.mjs";
import { TOOLS, handleRpc } from "../server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const TS_SOURCE = path.join(REPO_ROOT, "node_modules", "typescript");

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

test("missing TypeScript parser returns a clear PARSER_MISSING error", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-no-ts-"));
  try {
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "no-ts", private: true }));
    fs.writeFileSync(path.join(root, "a.js"), "export const a = 1;\n");
    assert.throws(
      () => indexProject({ root }),
      (error) => error instanceof CodeIntelError && error.code === "PARSER_MISSING",
    );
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

test("JSON-RPC surface lists five tools and reports unknown tools", async () => {
  assert.deepEqual(
    TOOLS.map((tool) => tool.name).sort(),
    ["impact", "index", "stale", "status", "where"],
  );
  const init = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.result.serverInfo.name, "code-intel");
  const list = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(list.result.tools.length, 5);
  const unknown = await handleRpc({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "nope", arguments: {} },
  });
  assert.equal(unknown.result.isError, true);
  assert.match(unknown.result.content[0].text, /UNKNOWN_TOOL/);
});
