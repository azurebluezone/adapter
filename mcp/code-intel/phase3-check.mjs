#!/usr/bin/env node
/**
 * Phase 3 acceptance check for code-intel.
 *
 * Proves the query surface and the incremental pipeline against a temporary
 * copy of the Laravel fixture:
 * - the CLI exists and exposes index/where/impact/map/flow/callgraph/stale/
 *   status/report;
 * - a second index is a no-op and a changed file is re-indexed with a new
 *   deterministic graph hash;
 * - the call graph is depth-limited, deterministic and carries route/view
 *   edges;
 * - the domain context map is a bounded symbol map, not a file list;
 * - the HTML report is static, local and carries file:line evidence.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HERE = import.meta.dirname;
const CLI = path.join(HERE, "cli.mjs");
const LARAVEL_FIXTURE = path.join(HERE, "test", "fixtures", "laravel-app");

function copyFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-phase3-"));
  fs.cpSync(LARAVEL_FIXTURE, root, { recursive: true });
  return root;
}

function runCli(args, { expectOk = true } = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    timeout: 60000,
  });
  if (result.error) throw result.error;
  if (expectOk && result.status !== 0) {
    throw new Error(`cli ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function runJson(args) {
  const { stdout } = runCli(args);
  return JSON.parse(stdout);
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
  step("PHASE3_CLI_OK", () => {
    const help = runCli(["--help"]).stdout;
    for (const command of [
      "index",
      "where",
      "impact",
      "map",
      "flow",
      "callgraph",
      "stale",
      "status",
      "report",
    ]) {
      assert.ok(help.includes(command), `help misses ${command}`);
    }
    const indexed = runJson(["index", "--root", root, "--force"]);
    assert.equal(indexed.ok, true);
    assert.ok(indexed.files.scanned > 0);
    const where = runJson(["where", "UserController", "--root", root]);
    assert.equal(where.found, true);
    assert.equal(where.definitions[0].file, "app/Http/Controllers/UserController.php");
    const status = runJson(["status", "--root", root]);
    assert.equal(status.indexed, true);
    const unknown = runCli(["where", "__missing__", "--root", root], { expectOk: false });
    assert.equal(unknown.status, 0, "unknown symbols are a found:false result, not an error");
    assert.equal(JSON.parse(unknown.stdout).found, false);
    const bad = runCli(["nope", "--root", root], { expectOk: false });
    assert.equal(bad.status, 1, "an unknown command must exit 1");
    assert.match(bad.stderr, /UNKNOWN_COMMAND/);
    const flow = runJson(["flow", "GET /secret", "--root", root]);
    assert.equal(flow.routes, 1, "flow route filter did not narrow the diagram");
    assert.equal(flow.route, "GET /secret");
    assert.ok(flow.diagram.includes('"auth"'));
    assert.ok(flow.diagram.includes('"UserController::show"'));
    assert.ok(!flow.diagram.includes("admin.users.index"));
    const noRoute = runJson(["flow", "GET /missing", "--root", root]);
    assert.equal(noRoute.routes, 0);
    assert.ok(noRoute.diagram.includes("No route matching"));
  });

  step("PHASE3_INCREMENTAL_OK", () => {
    const second = runJson(["index", "--root", root]);
    assert.equal(second.files.changed, 0, "a clean re-index re-parsed files");
    assert.equal(second.files.added, 0);
    assert.equal(second.files.reparsed, 0);
    const firstHash = runJson(["status", "--root", root]).graph_hash;

    fs.appendFileSync(
      path.join(root, "routes", "web.php"),
      "\nRoute::get('/phase3', [UserController::class, 'show'])->name('phase3.show');\n",
    );
    const stale = runJson(["stale", "--root", root]);
    assert.equal(stale.stale, true);
    assert.ok(stale.changed.includes("routes/web.php"), "stale misses the changed route file");

    const third = runJson(["index", "--root", root]);
    assert.equal(third.files.changed, 1);
    // The changed route file invalidates every file whose edges point at a
    // route node (JS requests, Blade view_route, controller route_ref).
    assert.ok(third.files.reparsed > 1, "reverse-edge dependents were not re-parsed");
    const secondHash = runJson(["status", "--root", root]).graph_hash;
    assert.notEqual(secondHash, firstHash, "graph hash did not change after an edit");
    assert.equal(runJson(["stale", "--root", root]).stale, false);
  });

  step("PHASE3_CALLGRAPH_OK", () => {
    const graph = runJson([
      "callgraph",
      "UserController::index",
      "--root",
      root,
      "--depth",
      "2",
    ]);
    assert.equal(graph.found, true);
    assert.match(graph.diagram, /^flowchart LR\n/);
    assert.ok(graph.diagram.includes("-->|routes|"), "callgraph misses route edges");
    assert.ok(graph.diagram.includes("-->|view_renders|"), "callgraph misses view edges");
    assert.ok(graph.diagram.includes("-->|requests|"), "callgraph misses request edges");
    assert.ok(graph.truncated.nodes === false);
    const again = runJson([
      "callgraph",
      "UserController::index",
      "--root",
      root,
      "--depth",
      "2",
    ]);
    assert.equal(again.diagram, graph.diagram, "callgraph is not deterministic");
    const missing = runJson(["callgraph", "__missing__", "--root", root]);
    assert.equal(missing.found, false);
  });

  step("PHASE3_DOMAIN_MAP_OK", () => {
    const context = runJson(["map", "--root", root, "--domain", "User"]);
    assert.equal(context.ok, true);
    assert.equal(context.kind, "context-map");
    assert.equal(context.domain, "User");
    assert.ok(/\bd\d+\["UserController"\]/.test(context.diagram), "context map misses UserController");
    assert.ok(/\bd\d+\["User"\]/.test(context.diagram), "context map misses the User model");
    assert.ok(context.diagram.includes("-->|uses_table|"), "context map misses the table edge");
    assert.ok(context.diagram.includes("-->|requests|"), "context map misses browser request edges");
    const again = runJson(["map", "--root", root, "--domain", "User"]);
    assert.equal(again.diagram, context.diagram, "context map is not deterministic");
    const empty = runJson(["map", "--root", root, "--domain", "__missing__"]);
    assert.equal(empty.nodes, 0);
    assert.ok(empty.diagram.includes("No symbols for domain"));
  });

  step("PHASE3_REPORT_OK", () => {
    const first = runJson([
      "report",
      "--root",
      root,
      "--out",
      ".zombiecoder/code-intel/report.html",
      "--title",
      "Phase 3 Fixture",
    ]);
    assert.equal(first.ok, true);
    assert.ok(first.bytes > 4000, `report is too small: ${first.bytes} bytes`);
    assert.ok(fs.existsSync(first.out));
    const html = fs.readFileSync(first.out, "utf8");
    assert.ok(html.includes("Phase 3 Fixture"));
    assert.ok(html.includes("Route flow"));
    assert.ok(html.includes("app/Http/Controllers/UserController.php"));
    assert.ok(!html.includes("<script src="), "report loads an external script");
    assert.ok(!/https?:\/\//.test(html), "report references a remote URL");
    const second = runJson([
      "report",
      "--root",
      root,
      "--out",
      ".zombiecoder/code-intel/report-2.html",
      "--title",
      "Phase 3 Fixture",
    ]);
    assert.equal(
      fs.readFileSync(second.out, "utf8"),
      html,
      "report output is not deterministic",
    );
    const escape = runCli(
      ["report", "--root", root, "--out", "../escape.html"],
      { expectOk: false },
    );
    assert.equal(escape.status, 1);
    assert.match(escape.stderr, /escapes the project root/);
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`phase3=FAIL failures=${failures}`);
  process.exit(1);
}
console.log("phase3=ok");
console.log(`root=${root}`);
console.log("CODE_INTEL_PHASE3_OK");
