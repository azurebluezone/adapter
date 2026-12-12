#!/usr/bin/env node
/**
 * Real Phase 1 selfcheck on this repository.
 *
 * Proves:
 * - the five tools are listed over the stdio JSON-RPC surface;
 * - a forced index and an incremental index produce the same graph hash;
 * - where resolveAllowedPath returns src/zombie/context.ts:694 and its callers;
 * - impact lists the same callers;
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
    assert.deepEqual(tools, ["impact", "index", "stale", "status", "where"]);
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
  console.log(`tools=5 phase1=FAIL failures=${failures}`);
  process.exit(1);
}
console.log("tools=5 phase1=ok");
console.log(`root=${REPO_ROOT}`);
console.log("CODE_INTEL_PHASE1_OK");
