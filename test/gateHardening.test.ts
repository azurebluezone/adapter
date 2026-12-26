import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type * as PluginModule from "../src/plugin.ts";
import {
  BASE_PHASE_TOOLS,
  MUTATING_TOOLS,
  canonicalToolId,
  isMutatingToolCall,
} from "../src/agents/defaults.ts";
import { mutationInScope } from "../src/zombie/scopeGuard.ts";
import { isolateGlobals, makeFakeContext, seedToolRoute, tempProject } from "./pluginHarness.ts";

isolateGlobals();

let pluginModule!: typeof PluginModule;

before(async () => {
  pluginModule = await import("../src/plugin.ts");
});

test("canonical mutation classification covers namespaced tools and conditional previews", () => {
  // Every write path is classified from one shared table plus the apply flag.
  assert.ok(MUTATING_TOOLS.includes("design_sketch"), "design_sketch always writes");
  for (const tool of [
    "edit",
    "write",
    "patch",
    "multiedit",
    "apply_patch",
    "shell",
    "bash",
    "command",
    "execute",
    "design_sketch",
    "zombiecoder_design_sketch",
    "zombiecoder_edit",
  ]) {
    assert.equal(isMutatingToolCall(tool, {}), true, `${tool} must be a mutating call`);
  }
  // patch_preview is a dry-run diff unless the caller passes apply: true.
  assert.equal(isMutatingToolCall("patch_preview", { file: "src/a.ts" }), false);
  assert.equal(isMutatingToolCall("patch_preview", { file: "src/a.ts", apply: false }), false);
  assert.equal(isMutatingToolCall("patch_preview", { file: "src/a.ts", apply: "true" }), false);
  assert.equal(isMutatingToolCall("zombiecoder_patch_preview", { file: "src/a.ts", apply: true }), true);
  for (const tool of ["read", "grep", "glob", "websearch", "webfetch", "read_ssot", "symbol_overview"]) {
    assert.equal(isMutatingToolCall(tool, {}), false, `${tool} is read-only evidence`);
  }
  assert.equal(canonicalToolId("zombiecoder_PATCH_preview"), "patch_preview");
  assert.equal(canonicalToolId("Write"), "edit");
  assert.equal(canonicalToolId("bash"), "shell");
  // Base investigate policy grants dry-run patch_preview, never a write tool.
  assert.ok(BASE_PHASE_TOOLS.investigate.includes("patch_preview"));
  assert.ok(!BASE_PHASE_TOOLS.investigate.includes("edit"));
  assert.ok(!BASE_PHASE_TOOLS.investigate.includes("design_sketch"));
});

test("design_sketch and patch_preview targets obey the contract scope", () => {
  const root = "/tmp/zc-scope-root";
  assert.equal(mutationInScope("src", "design_sketch", ".zombiecoder/design", root), false);
  assert.equal(mutationInScope(".zombiecoder/design", "design_sketch", ".zombiecoder/design", root), true);
  assert.equal(mutationInScope("src", "patch_preview", "src/a.ts", root), true);
  assert.equal(mutationInScope("src", "patch_preview", "test/a.ts", root), false);
});

test("plugin gate blocks real writes without a contract and keeps investigation dry-run", async () => {
  const root = tempProject();
  const fake = makeFakeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const beforeHook = fake.toolHooks["execute.before"];
    assert.equal(typeof beforeHook, "function", "tool before hook was not registered");
    await seedToolRoute(fake, "ses_inv_nila", "nila", "Review the existing UI design");
    await seedToolRoute(fake, "ses_inv_manu", "manu", "Inspect src/agents/route.ts");

    // Read-only shell and dry-run patch preview stay available in investigation.
    await beforeHook({
      sessionID: "ses_inv_manu",
      agent: "manu",
      tool: "shell",
      input: { command: "ls src/agents" },
    });
    await beforeHook({
      sessionID: "ses_inv_manu",
      agent: "manu",
      tool: "patch_preview",
      input: { file: "src/a.ts", old_string: "old", new_string: "new" },
    });

    // Real writes are blocked without an approved goal contract.
    await assert.rejects(
      beforeHook({
        sessionID: "ses_inv_nila",
        agent: "nila",
        tool: "zombiecoder_design_sketch",
        input: { brief: "checkout screen" },
      }),
      /goal_contract open is required before this write/,
      "namespaced design_sketch must not slip past by name or missing target",
    );
    await assert.rejects(
      beforeHook({
        sessionID: "ses_inv_manu",
        agent: "manu",
        tool: "patch_preview",
        input: { file: "src/a.ts", old_string: "old", new_string: "new", apply: true },
      }),
      /goal_contract open is required before this write/,
      "an applying patch_preview is a real write",
    );
    await assert.rejects(
      beforeHook({
        sessionID: "ses_inv_manu",
        agent: "manu",
        tool: "shell",
        input: { command: "echo x > src/a.ts" },
      }),
      /goal_contract open is required before this write/,
      "a shell redirect is still a real write",
    );

    // With an approved contract the same design_sketch is writable, and the
    // contract scope still bounds its target.
    await seedToolRoute(fake, "ses_work_nila", "nila", "Change the checkout screen layout", true);
    await beforeHook({
      sessionID: "ses_work_nila",
      agent: "nila",
      tool: "design_sketch",
      input: { brief: "checkout screen" },
    });
    await fake.storage.set("goal/active/ses_work_nila", {
      id: "gc-ses_work_nila",
      scope: "src/ui",
    });
    await assert.rejects(
      beforeHook({
        sessionID: "ses_work_nila",
        agent: "nila",
        tool: "design_sketch",
        input: { brief: "checkout screen", output: "design/checkout" },
      }),
      /outside contract/,
      "design output outside the approved scope is blocked",
    );
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
