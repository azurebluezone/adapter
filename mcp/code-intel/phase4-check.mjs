#!/usr/bin/env node
/**
 * Phase 4 acceptance check for code-intel.
 *
 * Proves the framework-aware edges against a temporary copy of the Laravel
 * fixture:
 * - Blade parses to a view node with extends/include and route()/url() refs;
 * - JS fetch/axios literals become http_call nodes and `requests` edges to
 *   the matching Laravel route, with or without TypeScript installed;
 * - config()/env() usages become name-only nodes with file:line edges and
 *   config-file definitions, never values;
 * - route middleware, model tables and view layers appear in the flow;
 * - both parser modes (regex fallback, TypeScript AST) produce the same edges.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseBlade } from "./blade.mjs";
import {
  flowProject,
  impactSymbol,
  indexProject,
  statusProject,
  whereSymbol,
} from "./indexer.mjs";

const HERE = import.meta.dirname;
const REPO_ROOT = path.resolve(HERE, "../..");
const TS_SOURCE = path.join(REPO_ROOT, "node_modules", "typescript");
const LARAVEL_FIXTURE = path.join(HERE, "test", "fixtures", "laravel-app");

function copyFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-phase4-"));
  fs.cpSync(LARAVEL_FIXTURE, root, { recursive: true });
  return root;
}

function edgeCount(status, kind) {
  return status.edge_kinds.find((row) => row.kind === kind)?.count ?? 0;
}

function typeCount(status, type) {
  return status.by_type.find((row) => row.type === type)?.count ?? 0;
}

const root = copyFixture();
let failures = 0;

function step(marker, fn) {
  try {
    fn();
    console.log(marker);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${marker}: ${String(error?.message ?? error)}`);
  }
}

try {
  step("PHASE4_BLADE_OK", () => {
    const source = fs.readFileSync(
      path.join(root, "resources/views/users/index.blade.php"),
      "utf8",
    );
    const parsed = parseBlade("resources/views/users/index.blade.php", source);
    assert.equal(parsed.error, null);
    assert.equal(parsed.nodes[0].type, "view");
    assert.equal(parsed.nodes[0].name, "users.index");
    assert.ok(parsed.includes.some((item) => item.name === "layouts.app"));
    assert.ok(parsed.includes.some((item) => item.name === "users.row"));
    assert.ok(parsed.routeRefs.some((item) => item.name === "users.index"));
    assert.ok(parsed.urlRefs.some((item) => item.path === "/admin/users"));
    assert.ok(parsed.configs.some((item) => item.key === "app.name"));
    assert.equal(parsed.includes[0].line > 0, true);
  });

  let firstKinds = null;

  step("PHASE4_EDGES_OK", () => {
    const index = indexProject({ root, force: true });
    assert.equal(index.ok, true);
    assert.equal(index.files.scanned, 11);
    const status = statusProject(root);
    assert.equal(typeCount(status, "view"), 3);
    assert.equal(typeCount(status, "table"), 2);
    assert.equal(typeCount(status, "middleware"), 2);
    assert.equal(typeCount(status, "http_call"), 3);
    assert.ok(typeCount(status, "config") >= 4);
    assert.ok(typeCount(status, "env") >= 4);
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
      assert.ok(edgeCount(status, kind) > 0, `missing ${kind} edges`);
    }
    const browserCall = whereSymbol(root, "HTTP GET /users");
    assert.equal(browserCall.found, true);
    assert.equal(browserCall.definitions[0].file, "resources/js/users.js");
    const middleware = whereSymbol(root, "auth");
    assert.equal(middleware.found, true);
    assert.equal(middleware.definitions[0].file, "routes/web.php");
    const table = whereSymbol(root, "blog_posts");
    assert.equal(table.found, true);
    assert.equal(table.definitions[0].file, "app/Models/Post.php");
    const configKey = whereSymbol(root, "app.name");
    assert.ok(
      configKey.definitions.some((item) => item.file === "config/app.php"),
      "config key has no config-file definition",
    );
    const impact = impactSymbol(root, "User", { depth: 2 });
    assert.ok(impact.files.includes("app/Http/Controllers/UserController.php"));
    const routeImpact = impactSymbol(root, "UserController::index", { depth: 1 });
    assert.ok(routeImpact.files.includes("routes/web.php"));
    firstKinds = status.edge_kinds.map((row) => row.kind).sort();
  });

  step("PHASE4_FLOW_LAYERS_OK", () => {
    const flow = flowProject(root);
    assert.equal(flow.ok, true);
    assert.equal(flow.format, "mermaid");
    for (const label of [
      "-->|middleware|",
      "-->|route|",
      "-->|view|",
      "-->|includes|",
      "-->|table|",
    ]) {
      assert.ok(flow.diagram.includes(label), `flow misses ${label}`);
    }
    assert.ok(flow.diagram.includes('"auth"'));
    assert.ok(flow.diagram.includes('"verified"'));
    assert.ok(flow.diagram.includes('"blog_posts"'));
    const lines = flow.diagram.split("\n").filter((line) => line.includes('["'));
    for (const line of lines) {
      assert.match(line, /^  n\d+\["[^"\[\]]*"\]$/, `unsafe Mermaid node line: ${line}`);
    }
    assert.equal(flowProject(root).diagram, flow.diagram, "flow is not deterministic");
  });

  step("PHASE4_TS_PARITY_OK", () => {
    assert.ok(fs.existsSync(TS_SOURCE), "the repository TypeScript install is missing");
    fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
    fs.symlinkSync(TS_SOURCE, path.join(root, "node_modules", "typescript"), "dir");
    const index = indexProject({ root, force: true });
    assert.equal(index.files.errors, 0, "TypeScript mode still reports parse errors");
    assert.match(index.parser_version, /^\d+\.\d+\.\d+\+php-3\+blade-1$/);
    const status = statusProject(root);
    assert.equal(typeCount(status, "http_call"), 3);
    assert.equal(
      JSON.stringify(status.edge_kinds.map((row) => row.kind).sort()),
      JSON.stringify(firstKinds),
      "TypeScript and fallback modes disagree on edge kinds",
    );
    assert.equal(
      whereSymbol(root, "HTTP POST /users").definitions[0].file,
      "resources/js/users.js",
    );
    assert.equal(whereSymbol(root, "UserController::index").found, true);
  });

  step("PHASE4_SECRETS_OK", () => {
    const status = statusProject(root);
    const flow = flowProject(root);
    const payload = JSON.stringify({ status, flow });
    assert.ok(
      !payload.includes("Code Intel Fixture"),
      "a config default value leaked into the graph output",
    );
    assert.ok(!payload.includes("super-secret"), "a secret value leaked into the graph output");
    const env = whereSymbol(root, "APP_NAME");
    assert.equal(env.found, true);
    assert.equal(env.definitions[0].name_path, "APP_NAME");
    const sqlite = fs.readFileSync(path.join(root, ".zombiecoder/code-intel/graph.sqlite"));
    assert.ok(
      !sqlite.includes(Buffer.from("Code Intel Fixture")),
      "a config value was written into the database",
    );
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`phase4=FAIL failures=${failures}`);
  process.exit(1);
}
console.log("phase4=ok");
console.log(`root=${root}`);
console.log("CODE_INTEL_PHASE4_OK");
