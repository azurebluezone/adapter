import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type * as PluginModule from "../src/plugin.ts";
import { AGENT_IDS } from "../src/agents/types.ts";
import { getAgentController } from "../src/agents/index.ts";
import { mcpToolAllowedInPhase } from "../src/agents/defaults.ts";
import { isMutatingToolCall } from "../src/agents/defaults.ts";
import { isolateGlobals, makeFakeContext, seedToolRoute, tempProject } from "./pluginHarness.ts";

isolateGlobals();

let pluginModule!: typeof PluginModule;

before(async () => {
  pluginModule = await import("../src/plugin.ts");
});

test("investigation grants web, shell, graph, code-intel reads to every agent but no write", () => {
  for (const id of AGENT_IDS) {
    const controller = getAgentController(id);
    assert.ok(controller, `${id} controller missing`);
    for (const tool of [
      "read",
      "grep",
      "glob",
      "websearch",
      "webfetch",
      "read_ssot",
      "read_syllabus",
      "project_fingerprint",
      "project_investigation",
      "evidence_gate",
      "verify_real",
      "tool_result_read",
      "symbol_overview",
      "find_symbols",
      "find_references",
      "diagnostics_for_file",
      "graph",
      "read_file",
      "list_directory",
    ]) {
      assert.equal(
        controller.allows(tool, "investigate"),
        true,
        `${id} should allow ${tool} during investigation`,
      );
    }
    assert.equal(controller.allows("edit", "investigate"), false, `${id} must not get edit in investigate`);
    assert.equal(controller.allows("write", "investigate"), false, `${id} must not get write in investigate`);
  }
  // `plan` explicitly denies shell/patch_preview; every other agent keeps them
  // as read-only/evidence doors and is still stopped by the contract gate.
  assert.equal(getAgentController("plan")!.allows("shell", "investigate"), false);
  assert.equal(getAgentController("manu")!.allows("shell", "investigate"), true);
  assert.equal(getAgentController("manu")!.allows("patch_preview", "investigate"), true);
  assert.equal(isMutatingToolCall("patch_preview", { file: "src/a.ts" }), false);
});

test("MCP namespaces are reachable in investigate only when the live allowlist names them", () => {
  assert.equal(mcpToolAllowedInPhase("code-intel_where", "investigate", ["code-intel"]), true);
  assert.equal(mcpToolAllowedInPhase("code-intel_where", "investigate", []), false);
  assert.equal(mcpToolAllowedInPhase("code-intel_where", "propose", ["code-intel"]), false);
  assert.equal(mcpToolAllowedInPhase("zombiecoder_status", "investigate", ["zombiecoder"]), false);
});

test("investigation exposes web, shell, read and MCP evidence while writes wait for a contract", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "config.json"),
    JSON.stringify({ mcpAllow: ["code-intel"] }),
  );
  const fake = makeFakeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const beforeHook = fake.toolHooks["execute.before"];
    assert.equal(typeof beforeHook, "function", "tool before hook was not registered");
    await seedToolRoute(fake, "ses_access", "manu", "Inspect src/agents/route.ts");

    for (const call of [
      { tool: "read", input: { filePath: "src/agents/route.ts" } },
      { tool: "grep", input: { pattern: "startRun" } },
      { tool: "glob", input: { pattern: "src/**/*.ts" } },
      { tool: "websearch", input: { query: "node:test runner official docs" } },
      { tool: "webfetch", input: { url: "https://nodejs.org/api/test.html" } },
      { tool: "shell", input: { command: "ls src/agents" } },
      { tool: "code-intel_where", input: { symbol: "startRun" } },
    ]) {
      await beforeHook({ sessionID: "ses_access", agent: "manu", ...call });
    }

    // An MCP namespace outside the live allowlist stays blocked.
    await assert.rejects(
      beforeHook({
        sessionID: "ses_access",
        agent: "manu",
        tool: "other-mcp_status",
        input: {},
      }),
      /MCP tools are allowed only|not allowed for manu during investigate/,
    );

    // Real writes do not run in investigation without an open contract.
    await assert.rejects(
      beforeHook({
        sessionID: "ses_access",
        agent: "manu",
        tool: "edit",
        input: { filePath: "src/agents/route.ts" },
      }),
      /not allowed for manu during investigate/,
    );
    await assert.rejects(
      beforeHook({
        sessionID: "ses_access",
        agent: "manu",
        tool: "patch_preview",
        input: { file: "src/agents/route.ts", old_string: "a", new_string: "b", apply: true },
      }),
      /goal_contract open is required before this write/,
    );
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
