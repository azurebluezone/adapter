#!/usr/bin/env node
/**
 * Real-project acceptance check for code-intel.
 *
 * Indexes a bounded copy of a real Laravel application (default
 * /home/sahon/Music/z-evo, override with CODE_INTEL_REAL_PROJECT) and fails
 * closed when the project is missing. Only source directories are copied to a
 * temporary root, so the real project is never written to.
 *
 * This check proves the graph works beyond the hand-written fixture: real
 * routes, controllers, models, tables, middleware and 400+ Blade views.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  flowProject,
  impactSymbol,
  indexProject,
  statusProject,
  whereSymbol,
} from "./indexer.mjs";

const SOURCE = process.env.CODE_INTEL_REAL_PROJECT || "/home/sahon/Music/z-evo";
const COPY_DIRS = ["app", "routes", "config", "bootstrap", "resources/views", "resources/js"];
const COPY_FILES = ["composer.json", "artisan"];

function typeCount(status, type) {
  return status.by_type.find((row) => row.type === type)?.count ?? 0;
}

function edgeCount(status, kind) {
  return status.edge_kinds.find((row) => row.kind === kind)?.count ?? 0;
}

function boundedCopy() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-real-"));
  for (const rel of COPY_FILES) {
    const from = path.join(SOURCE, rel);
    if (!fs.existsSync(from)) continue;
    fs.cpSync(from, path.join(root, rel));
  }
  for (const rel of COPY_DIRS) {
    const from = path.join(SOURCE, rel);
    if (!fs.existsSync(from)) continue;
    fs.cpSync(from, path.join(root, rel), { recursive: true });
  }
  return root;
}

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

if (!fs.existsSync(SOURCE)) {
  console.log(`real-project=FAIL missing project: ${SOURCE}`);
  console.log("Set CODE_INTEL_REAL_PROJECT to a Laravel project root.");
  process.exit(1);
}

const root = boundedCopy();

try {
  step("REAL_INDEX_OK", () => {
    const started = Date.now();
    const index = indexProject({ root, force: true });
    const elapsed = Date.now() - started;
    assert.equal(index.ok, true);
    assert.ok(index.files.scanned >= 500, `expected a real project, got ${index.files.scanned} files`);
    assert.ok(index.files.scanned <= 20000, "bounded copy exceeded the scanner limit");
    assert.ok(index.files.truncated === false, "the real project was truncated");
    assert.ok(index.nodes >= 2000, `expected 2000+ nodes, got ${index.nodes}`);
    assert.ok(index.edges >= 3000, `expected 3000+ edges, got ${index.edges}`);
    assert.ok(index.files.errors <= 5, `unexpected parse errors: ${index.files.errors}`);
    assert.ok((index.error_samples ?? []).every((item) => /PARSER_MISSING/.test(item.error)));
    assert.ok(elapsed < 60000, `index took ${elapsed}ms`);
    console.log(`real-index files=${index.files.scanned} nodes=${index.nodes} edges=${index.edges} ms=${elapsed}`);
  });

  step("REAL_ROUTE_LAYER_OK", () => {
    const status = statusProject(root);
    assert.ok(typeCount(status, "route") >= 300, `routes=${typeCount(status, "route")}`);
    assert.ok(typeCount(status, "class") >= 150, `classes=${typeCount(status, "class")}`);
    assert.ok(typeCount(status, "method") >= 800, `methods=${typeCount(status, "method")}`);
    assert.ok(typeCount(status, "middleware") >= 3);
    assert.ok(edgeCount(status, "routes") >= 300);
    const action = whereSymbol(root, "FrontendController::appconfig");
    assert.equal(action.found, true);
    assert.equal(action.definitions[0].file, "app/Http/Controllers/Api/FrontendController.php");
    assert.equal(impactSymbol(root, "FrontendController::appconfig", { depth: 1 }).files.length > 0, true);
  });

  step("REAL_MODEL_TABLE_OK", () => {
    const status = statusProject(root);
    assert.ok(typeCount(status, "table") >= 40, `tables=${typeCount(status, "table")}`);
    assert.ok(edgeCount(status, "uses_table") >= 40);
    assert.ok(edgeCount(status, "relates") >= 30, `relates=${edgeCount(status, "relates")}`);
    const product = impactSymbol(root, "Product", { depth: 2 });
    assert.equal(product.found, true);
    assert.ok(product.files.length >= 10, `Product impact is too small: ${product.files.length}`);
    assert.ok(
      product.files.some((file) => file.startsWith("app/Http/Controllers/Admin/")),
      "Product impact misses admin controllers",
    );
  });

  step("REAL_BLADE_LAYER_OK", () => {
    const status = statusProject(root);
    assert.ok(typeCount(status, "view") >= 300, `views=${typeCount(status, "view")}`);
    assert.ok(edgeCount(status, "view_renders") >= 100, `view_renders=${edgeCount(status, "view_renders")}`);
    assert.ok(edgeCount(status, "view_includes") >= 300, `view_includes=${edgeCount(status, "view_includes")}`);
    assert.ok(edgeCount(status, "route_ref") >= 500, `route_ref=${edgeCount(status, "route_ref")}`);
    const view = whereSymbol(root, "auth.login");
    assert.equal(view.found, true);
    assert.equal(view.definitions[0].file, "resources/views/auth/login.blade.php");
    const env = whereSymbol(root, "APP_NAME");
    assert.equal(env.found, true);
    assert.ok(edgeCount(status, "env_uses") >= 100, `env_uses=${edgeCount(status, "env_uses")}`);
    assert.ok(edgeCount(status, "config_uses") >= 20, `config_uses=${edgeCount(status, "config_uses")}`);
  });

  step("REAL_FLOW_OK", () => {
    const flow = flowProject(root, { maxNodes: 400, maxEdges: 1200 });
    assert.equal(flow.ok, true);
    assert.ok(flow.routes >= 50, `flow routes=${flow.routes}`);
    for (const label of ["-->|route|", "-->|middleware|", "-->|view|", "-->|table|"]) {
      assert.ok(flow.diagram.includes(label), `flow misses ${label}`);
    }
    const lines = flow.diagram.split("\n").filter((line) => line.includes('["'));
    for (const line of lines) {
      assert.match(line, /^  n\d+\["[^"\[\]]*"\]$/, `unsafe Mermaid node line: ${line}`);
    }
    assert.equal(
      flowProject(root, { maxNodes: 400, maxEdges: 1200 }).diagram,
      flow.diagram,
      "flow is not deterministic on the real project",
    );
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`real-project=FAIL failures=${failures}`);
  process.exit(1);
}
console.log("real-project=ok");
console.log(`source=${SOURCE}`);
console.log("CODE_INTEL_REAL_PROJECT_OK");
