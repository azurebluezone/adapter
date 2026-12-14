#!/usr/bin/env node
/**
 * Phase 2 acceptance check for code-intel.
 *
 * Every marker is printed only after the real assertion for that marker
 * passes. The fixture is copied to a temporary directory, so the working tree
 * stays clean and the check cannot pass by reading a pre-built index.
 *
 * Proves:
 * - a Laravel project indexes without TypeScript installed;
 * - routes, controllers, models and PSR-4 imports are resolved;
 * - map emits a deterministic Mermaid file graph;
 * - flow emits a deterministic Mermaid route/controller/model graph;
 * - where/impact follow route handles and PHP class references;
 * - hostile route labels cannot break the Mermaid diagram;
 * - the installer probe and docs require the eight-tool surface.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  flowProject,
  impactSymbol,
  indexProject,
  mapProject,
  whereSymbol,
} from "./indexer.mjs";
import { TOOLS } from "./server.mjs";

const HERE = import.meta.dirname;
const REPO_ROOT = path.resolve(HERE, "../..");
const LARAVEL_FIXTURE = path.join(HERE, "test", "fixtures", "laravel-app");
const INSTALLER = path.join(REPO_ROOT, "bin", "install.mjs");
const README = path.join(HERE, "README.md");

const NODE_LINE = /^  n\d+\["[^"\[\]]*"\]$/;
const FILE_LINE = /^  f\d+\["[^"\[\]]*"\]$/;

function copyFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-phase2-"));
  fs.cpSync(LARAVEL_FIXTURE, root, { recursive: true });
  return root;
}

function assertMermaidLabels(diagram, pattern) {
  const labels = diagram.split("\n").filter((line) => line.includes('["'));
  assert.ok(labels.length > 0, "diagram has no labelled nodes");
  for (const line of labels) assert.match(line, pattern, `unsafe Mermaid node line: ${line}`);
}

const root = copyFixture();
let failures = 0;

async function step(marker, fn) {
  try {
    await fn();
    console.log(marker);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${marker}: ${String(error?.message ?? error)}`);
  }
}

try {
  assert.equal(fs.existsSync(path.join(root, "node_modules")), false);
  const index = indexProject({ root, force: true });

  await step("PHASE2_LARAVEL_OK", () => {
    assert.equal(index.ok, true);
    assert.equal(index.files.scanned, 11);
    assert.equal(index.files.errors, 0);
    assert.match(index.parser_version, /js-fallback-1\+php-3/);
    assert.ok(index.nodes >= 20, `expected PHP nodes, got ${index.nodes}`);
    assert.ok(index.edges >= 20, `expected PHP edges, got ${index.edges}`);
    const controller = whereSymbol(root, "UserController");
    assert.equal(controller.found, true);
    assert.equal(controller.definitions[0].file, "app/Http/Controllers/UserController.php");
    const route = whereSymbol(root, "GET /users");
    assert.equal(route.found, true);
    assert.equal(route.definitions[0].file, "routes/web.php");
  });

  await step("PHASE2_MAP_OK", () => {
    const first = mapProject(root);
    assert.equal(first.ok, true);
    assert.equal(first.format, "mermaid");
    assert.match(first.diagram, /^flowchart LR\n/);
    for (const expected of [
      "routes/web.php",
      "app/Http/Controllers/UserController.php",
      "app/Models/User.php",
    ]) {
      assert.ok(first.diagram.includes(expected), `map misses ${expected}`);
    }
    assert.ok(first.edges > 0, "map has no import edges");
    assert.ok(first.nodes <= 300, "map ignored the node limit");
    assertMermaidLabels(first.diagram, FILE_LINE);
    const second = mapProject(root);
    assert.equal(second.diagram, first.diagram, "map output is not deterministic");
  });

  await step("PHASE2_FLOW_OK", () => {
    const first = flowProject(root);
    assert.equal(first.ok, true);
    assert.equal(first.format, "mermaid");
    assert.ok(first.routes >= 4, `expected at least 4 routes, got ${first.routes}`);
    for (const expected of ["GET /users", "GET /admin/users", "GET /v2/users", "RESOURCE /posts"]) {
      assert.ok(first.diagram.includes(expected), `flow misses ${expected}`);
    }
    assert.ok(first.diagram.includes("UserController"), "flow misses UserController");
    assert.ok(first.diagram.includes("Post"), "flow misses Post");
    assert.ok(first.diagram.includes("-->|route|"), "flow misses route edges");
    assert.ok(first.diagram.includes("-->|relates|"), "flow misses model relations");
    assertMermaidLabels(first.diagram, NODE_LINE);
    const second = flowProject(root);
    assert.equal(second.diagram, first.diagram, "flow output is not deterministic");
  });

  await step("PHASE2_PHP_IMPACT_OK", () => {
    const action = whereSymbol(root, "UserController::index");
    assert.equal(action.found, true);
    assert.ok(
      action.references.some((item) => item.file === "routes/web.php" && item.kind === "routes"),
      "where misses the route handle edge",
    );
    const routeImpact = impactSymbol(root, "UserController::index", { depth: 1 });
    assert.equal(routeImpact.found, true);
    assert.ok(routeImpact.files.includes("routes/web.php"), "impact misses the route file");
    const modelImpact = impactSymbol(root, "User", { depth: 2 });
    assert.equal(modelImpact.found, true);
    assert.ok(modelImpact.files.includes("app/Http/Controllers/UserController.php"));
    assert.ok(modelImpact.files.includes("app/Models/Post.php"));
    const user = whereSymbol(root, "User");
    assert.equal(user.found, true);
    assert.equal(user.definitions[0].file, "app/Models/User.php");
  });

  await step("PHASE2_MERMAID_SAFE_OK", () => {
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
    assertMermaidLabels(flow.diagram, NODE_LINE);
    assert.equal(flowProject(root).diagram, flow.diagram, "flow is not deterministic");
  });

  await step("PHASE2_INSTALL_DOCS_OK", () => {
    const installer = fs.readFileSync(INSTALLER, "utf8");
    assert.ok(installer.includes('names.includes("map")'), "installer probe misses map");
    assert.ok(installer.includes('names.includes("flow")'), "installer probe misses flow");
    assert.ok(
      installer.includes('names.includes("callgraph")'),
      "installer probe misses callgraph",
    );
    const readme = fs.readFileSync(README, "utf8");
    assert.ok(readme.includes("| `map` |"), "README misses the map tool row");
    assert.ok(readme.includes("| `flow` |"), "README misses the flow tool row");
    assert.ok(readme.includes("| `callgraph` |"), "README misses the callgraph row");
    assert.ok(readme.includes("Phase 3"), "README misses Phase 3");
    assert.ok(readme.includes("Phase 4"), "README misses Phase 4");
    assert.ok(readme.includes("cli.mjs"), "README misses the CLI");
    const tools = TOOLS.map((tool) => tool.name).sort();
    assert.deepEqual(tools, [
      "callgraph",
      "flow",
      "impact",
      "index",
      "map",
      "stale",
      "status",
      "where",
    ]);
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`phase2=FAIL failures=${failures}`);
  process.exit(1);
}
console.log("phase2=ok");
console.log(`root=${REPO_ROOT}`);
console.log("CODE_INTEL_PHASE2_OK");
