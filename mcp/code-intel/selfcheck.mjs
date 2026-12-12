#!/usr/bin/env node
/**
 * Real Phase 2 selfcheck on this repository.
 *
 * Proves:
 * - the eight tools are listed over the stdio JSON-RPC surface;
 * - a forced index and an incremental index produce the same graph hash;
 * - where resolveAllowedPath returns src/zombie/context.ts:694 and its callers;
 * - impact lists the same callers;
 * - map renders a deterministic Mermaid file graph;
 * - flow renders the checked-in Laravel fixture routes deterministically;
 * - stale is clean immediately after an index;
 * - an unknown symbol returns found:false instead of a guess.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { startServer } from "../shared/client.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const SERVER = path.join(import.meta.dirname, "server.mjs");
const REQUIRED_CALLERS = [
  "src/plugin.ts",
  "src/zombie/symbols.ts",
  "src/zombie/server.ts",
  "test/context.test.ts",
];

const client = await startServer(SERVER, { cwd: REPO_ROOT, timeoutMs: 120000 });
let failures = 0;

async function step(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${name}: ${error?.message ?? error}`);
  }
}

try {
  let tools = [];

  await step("initialize and tools/list", async () => {
    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "code-intel-selfcheck", version: "1" },
    });
    assert.equal(init.serverInfo.name, "code-intel");
    const listed = await client.request("tools/list", {});
    tools = listed.tools.map((tool) => tool.name).sort();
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

  let firstHash = "";

  await step("forced index on the repository", async () => {
    const result = await client.callTool("index", { root: REPO_ROOT, force: true });
    assert.equal(result.ok, true);
    assert.match(result.graph_hash, /^[a-f0-9]{64}$/);
    assert.ok(result.files.scanned > 100, `expected >100 files, got ${result.files.scanned}`);
    assert.ok(result.nodes > 0, "expected symbol nodes");
    assert.ok(result.edges > 0, "expected graph edges");
    firstHash = result.graph_hash;
  });

  await step("incremental index is deterministic", async () => {
    const result = await client.callTool("index", { root: REPO_ROOT });
    assert.equal(result.ok, true);
    assert.equal(result.graph_hash, firstHash);
    assert.equal(result.files.changed, 0);
    assert.equal(result.files.added, 0);
    assert.equal(result.files.removed, 0);
  });

  await step("status reports the indexed repository", async () => {
    const result = await client.callTool("status", { root: REPO_ROOT });
    assert.equal(result.ok, true);
    assert.equal(result.indexed, true);
    assert.equal(result.root, REPO_ROOT);
    assert.equal(result.graph_hash, firstHash);
    assert.ok(result.files > 100);
    assert.ok(result.nodes > 0);
    assert.ok(result.edges > 0);
  });

  await step("where resolveAllowedPath returns context.ts:694 plus callers", async () => {
    const result = await client.callTool("where", { root: REPO_ROOT, symbol: "resolveAllowedPath" });
    assert.equal(result.ok, true);
    assert.equal(result.found, true);
    const definition = result.definitions.find((item) => item.file === "src/zombie/context.ts");
    assert.ok(definition, "resolveAllowedPath definition missing");
    assert.equal(definition.line, 694);
    const files = new Set(result.references.map((item) => item.file));
    for (const caller of REQUIRED_CALLERS) {
      assert.ok(files.has(caller), `missing caller ${caller}`);
    }
  });

  await step("impact resolveAllowedPath lists the callers", async () => {
    const result = await client.callTool("impact", {
      root: REPO_ROOT,
      symbol: "resolveAllowedPath",
      depth: 1,
    });
    assert.equal(result.ok, true);
    assert.equal(result.found, true);
    for (const caller of REQUIRED_CALLERS) {
      assert.ok(result.files.includes(caller), `impact missing ${caller}`);
    }
  });

  await step("callgraph renders a deterministic focused graph", async () => {
    const first = await client.callTool("callgraph", {
      root: REPO_ROOT,
      symbol: "resolveAllowedPath",
      depth: 2,
    });
    assert.equal(first.ok, true);
    assert.equal(first.found, true);
    assert.match(first.diagram, /^flowchart LR\n/);
    assert.ok(first.nodes >= 2, `expected at least 2 callgraph nodes, got ${first.nodes}`);
    assert.ok(first.diagram.includes("resolveAllowedPath"), "callgraph misses the symbol");
    const second = await client.callTool("callgraph", {
      root: REPO_ROOT,
      symbol: "resolveAllowedPath",
      depth: 2,
    });
    assert.equal(second.diagram, first.diagram, "callgraph output is not deterministic");
  });

  await step("map renders a deterministic Mermaid file graph", async () => {
    const first = await client.callTool("map", { root: REPO_ROOT, max_nodes: 200 });
    assert.equal(first.ok, true);
    assert.equal(first.format, "mermaid");
    assert.match(first.diagram, /^flowchart LR\n/);
    assert.ok(first.nodes > 20, `expected >20 file nodes, got ${first.nodes}`);
    assert.ok(first.edges > 0, "expected import edges");
    assert.ok(
      first.diagram.includes("src/zombie/context.ts"),
      "map is missing src/zombie/context.ts",
    );
    const second = await client.callTool("map", { root: REPO_ROOT, max_nodes: 200 });
    assert.equal(second.diagram, first.diagram, "map output is not deterministic");
  });

  await step("flow renders Laravel fixture routes deterministically", async () => {
    const first = await client.callTool("flow", { root: REPO_ROOT });
    assert.equal(first.ok, true);
    assert.equal(first.format, "mermaid");
    assert.ok(first.routes >= 4, `expected at least 4 routes, got ${first.routes}`);
    for (const label of ["GET /users", "GET /admin/users", "GET /v2/users", "RESOURCE /posts"]) {
      assert.ok(first.diagram.includes(label), `flow is missing ${label}`);
    }
    assert.ok(first.diagram.includes("UserController"), "flow is missing UserController");
    assert.ok(first.diagram.includes('-->|route|'), "flow is missing route edges");
    const second = await client.callTool("flow", { root: REPO_ROOT });
    assert.equal(second.diagram, first.diagram, "flow output is not deterministic");
    const filtered = await client.callTool("flow", {
      root: REPO_ROOT,
      route: "GET /secret",
    });
    assert.equal(filtered.routes, 1, "flow route filter did not narrow the graph");
    assert.ok(filtered.diagram.includes('"auth"'), "filtered flow misses middleware");
    assert.equal(filtered.format, "mermaid");
  });

  await step("stale is clean after index", async () => {
    const result = await client.callTool("stale", { root: REPO_ROOT });
    assert.equal(result.ok, true);
    assert.equal(result.stale, false);
    assert.deepEqual(result.changed, []);
    assert.deepEqual(result.added, []);
    assert.deepEqual(result.removed, []);
  });

  await step("unknown symbol returns found:false", async () => {
    const result = await client.callTool("where", {
      root: REPO_ROOT,
      symbol: "__zombiecoder_missing_symbol__",
    });
    assert.equal(result.ok, true);
    assert.equal(result.found, false);
  });
} finally {
  await client.close();
}

if (failures > 0) {
  console.log(`tools=8 phase2=FAIL failures=${failures}`);
  process.exit(1);
}
console.log("tools=8 phase2=ok");
console.log(`root=${REPO_ROOT}`);
console.log("CODE_INTEL_PHASE1_OK");
console.log("CODE_INTEL_PHASE2_OK");
