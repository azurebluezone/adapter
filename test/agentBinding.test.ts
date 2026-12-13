// Session binding regressions: the core intel block is what tells an agent in
// any working directory which persona revision it carries and which MCP servers
// really exist. These tests pin the parser against the V2 config shape and the
// rendered evidence lines, without touching a real install.

import test from "node:test";
import assert from "node:assert/strict";
import {
  coreIntelBlock,
  discoverMcpServers,
  mcpServersFromConfig,
  shortHash,
} from "../src/zombie/agentBinding.ts";

const V2_CONFIG = JSON.stringify({
  mcp: {
    servers: {
      "code-intel": { type: "local", command: ["node", "server.mjs"] },
      cdp: { type: "local", command: ["node", "cdp.mjs"], disabled: true },
    },
  },
});

test("V2 and legacy MCP config shapes parse without dropping a server", () => {
  const v2 = mcpServersFromConfig({
    servers: {
      "code-intel": { type: "local", command: ["node"] },
      cdp: { type: "local", command: ["node"], disabled: true },
    },
  });
  assert.deepEqual(v2, [
    { name: "code-intel", disabled: false },
    { name: "cdp", disabled: true },
  ]);

  const legacy = mcpServersFromConfig({
    "image-brand": { command: ["node"], enabled: true },
    "public-api": { url: "http://127.0.0.1:9/mcp" },
  });
  assert.deepEqual(
    legacy.map((server) => server.name),
    ["image-brand", "public-api"],
  );

  assert.deepEqual(mcpServersFromConfig(null), []);
  assert.deepEqual(mcpServersFromConfig(["not", "an", "object"]), []);
});

test("discoverMcpServers merges project scope first and survives broken JSON", () => {
  const files: Record<string, string> = {
    "/project/opencode.json": V2_CONFIG,
    "/install/opencode.json": JSON.stringify({
      mcp: { servers: { "code-intel": { type: "local", command: ["node", "other.mjs"] }, "public-api": { type: "local", command: ["node"] } } },
    }),
    "/broken/opencode.json": "{not json",
  };
  const servers = discoverMcpServers(Object.keys(files), (file) => files[file]);
  assert.deepEqual(
    servers.map((server) => server.name),
    ["cdp", "code-intel", "public-api"],
  );
  // Project scope wins for a name declared in both files.
  assert.equal(servers.find((server) => server.name === "code-intel")?.disabled, false);
  assert.equal(discoverMcpServers(["/missing/opencode.json"], () => undefined).length, 0);
});

test("coreIntelBlock names gated, ungated and unmounted MCP surfaces", () => {
  const text = coreIntelBlock({
    agentID: "halim",
    persona: "Halim persona v3",
    servers: [
      { name: "code-intel", disabled: false },
      { name: "image-brand", disabled: false },
      { name: "cdp", disabled: true },
    ],
    allow: ["code-intel", "public-api"],
    phase: "work",
    phaseTools: ["read", "edit", "goal_contract"],
  });

  assert.match(text, /### Core intel \(session binding/);
  assert.match(text, /zombiecoder\/halim; persona sha256:[0-9a-f]{12}/);
  assert.match(text, /MCP declared on this host: 3 \(2 enabled, disabled: cdp\)/);
  assert.match(text, /MCP gated by mcpAllow: code-intel\./);
  assert.match(text, /MCP enabled but not gated: image-brand/);
  assert.match(text, /mcpAllow entry with no enabled server: public-api/);
  assert.match(text, /Plugin tools this phase \(work\): read, edit, goal_contract/);
  assert.match(text, /inventory is not permission/);
  assert.match(text, /\.zombiecoder\/syllabus\.md/);
  console.log("MCP_INVENTORY_BOUND");
});

test("the persona binding hash is stable and changes with the persona", () => {
  const base = { agentID: "manu", servers: [], allow: [], phaseTools: [] };
  const first = coreIntelBlock({ ...base, persona: "rules v1" });
  const again = coreIntelBlock({ ...base, persona: "rules v1" });
  const changed = coreIntelBlock({ ...base, persona: "rules v2" });
  assert.equal(first, again);
  assert.notEqual(first, changed);
  assert.equal(shortHash("rules v1").length, 12);
  console.log("CORE_INTEL_BOUND");
});
