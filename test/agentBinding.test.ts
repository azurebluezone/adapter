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

test("the session header names the live tool surface and the goal-contract rules", () => {
  const text = coreIntelBlock({
    agentID: "manu",
    persona: "Manu persona v3",
    servers: [
      { name: "cdp", disabled: false },
      { name: "code-intel", disabled: false },
      { name: "image-brand", disabled: false },
      { name: "public-api", disabled: false },
    ],
    allow: ["code-intel", "cdp", "image-brand", "public-api"],
    phase: "work",
    phaseTools: ["read", "goal_contract"],
    phases: {
      work: ["read", "goal_contract"],
      verify: ["read", "shell", "goal_contract"],
      respond: ["read", "goal_contract"],
    },
    surface: {
      zombiecoder: ["zombiecoder_read_ssot", "zombiecoder_goal_contract"],
      all: [
        "read",
        "cdp_launch",
        "code-intel_where",
        "code-intel_what",
        "image-brand_generate",
        "public-api_call",
        "zombiecoder_read_ssot",
        "zombiecoder_goal_contract",
      ],
    },
  });

  assert.match(text, /Live tool surface: 8 tools; plugin zombiecoder_\*: 2/);
  assert.match(text, /MCP namespaces: cdp \(1\), code-intel \(2\), image-brand \(1\), public-api \(1\)/);
  assert.match(text, /Knowledge map: goal -> `\.zombiecoder\/syllabus\.md`/);
  assert.match(text, /SSOT -> `\.zombiecoder\/SSOT\.md`/);
  assert.match(text, /footprint -> SSOT section 2/);
  assert.match(text, /memory -> `\.zombiecoder\/memory\/`/);
  assert.match(text, /session memory -> the pack's Session memory section/);
  assert.match(text, /Files and tools: `read`\/`grep`\/`glob`/);
  assert.match(text, /Subagents: call `subagent_context` first/);
  assert.match(text, /Evidence gate: quote the exact substring that appeared in the tool result/);
  assert.match(text, /Later phases: verify adds \[shell\]\./);
  assert.match(text, /Live plugin tools: zombiecoder_read_ssot, zombiecoder_goal_contract/);
  assert.match(text, /Goal contract open\/close: one open contract per working directory/);
  assert.match(text, /Mid-goal input: call `goal_contract open` again with the new input/);
  assert.match(text, /baseline that already passes writes no contract/);
  assert.match(text, /goal_contract close id/);
  assert.match(text, /rewrite a failed expected/);
  console.log("TOOL_SURFACE_AND_CONTRACT_BOUND");
  console.log("HEADER_MAP_OK");
});

test("a host with no tool snapshot says so instead of inventing a surface", () => {
  const text = coreIntelBlock({
    agentID: "halim",
    persona: "Halim persona v3",
    servers: [{ name: "code-intel", disabled: false }],
    allow: [],
    surface: null,
  });
  assert.match(text, /Live tool surface: not recorded yet/);
  assert.doesNotMatch(text, /Live tool surface: 0 tools/);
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

test("the investigate header names mounted MCP tools, gated-empty servers and routed skill cards", () => {
  const text = coreIntelBlock({
    agentID: "jarin",
    persona: "Jarin persona v1",
    servers: [
      { name: "code-intel", disabled: false },
      { name: "cdp", disabled: false },
      { name: "zombi", disabled: false },
    ],
    allow: ["code-intel", "cdp"],
    phase: "investigate",
    phaseTools: ["read", "grep", "skill"],
    phases: { investigate: ["read", "grep", "skill"], work: ["read", "edit"] },
    surface: {
      zombiecoder: ["zombiecoder_read_ssot"],
      all: [
        "read",
        "code-intel_where",
        "code-intel_impact",
        "zombi_public-api__grep",
        "zombiecoder_read_ssot",
      ],
    },
    skillCards: ["node", "regex-mastery"],
  });
  assert.match(text, /Gated MCP tools mounted: code-intel -> code-intel_where, code-intel_impact/);
  assert.match(text, /MCP gated but not mounted: cdp/, "a gated server with 0 tools must be named");
  assert.match(text, /MCP mounted but not gated: zombi_public-api \(1\)/, "mounted ungated tools must be visible");
  assert.match(text, /Skill cards routed this turn: node, regex-mastery/);
  assert.match(text, /load with `skill\(id="<slug>"\)`/);
  assert.match(text, /Investigate playbook: `grep`\/`read`/);
  assert.match(text, /code-intel MCP \(when mounted above\) adds `index`, `where`, `impact`, `map`/);
  console.log("INVESTIGATE_INTEL_OK");
});
