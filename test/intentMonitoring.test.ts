import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type * as PluginModule from "../src/plugin.ts";
import {
  renderIntentChecklist,
  verifyIntentChecklist,
} from "../src/zombie/intentChecklist.ts";
import {
  judgeGate,
  verifyOpenIntentStep,
  type JudgeVerdict,
} from "../src/zombie/intentChecklistRuntime.ts";
import { watchProject } from "../src/zombie/watchdog.ts";
import {
  memoryCompactFile,
  memoryIndexFile,
  ssotFile,
  syllabusFile,
} from "../src/zombie/paths.ts";
import { isolateGlobals, makeFakeContext, seedToolRoute, tempProject } from "./pluginHarness.ts";

isolateGlobals();

let pluginModule!: typeof PluginModule;

before(async () => {
  pluginModule = await import("../src/plugin.ts");
});

const request = "Fix the startup failure in src/startup.ts";
const requirements = [{
  id: "R1",
  requirement: request,
  check: 'node -e "process.exit(1)"',
  expected: "STEP_INTENT_OK",
  match: "contains" as const,
}];

test("per-step intent check verifies the frozen checklist and rejects tampering", () => {
  const checklist = renderIntentChecklist({
    contractID: "gc-step",
    request,
    requirements,
  });
  const syllabus = [
    "### Goal Contract gc-step",
    "",
    "- status: open",
    "- goal: Fix the startup failure",
    "",
    checklist,
    "",
  ].join("\n");
  const baseline = verifyIntentChecklist(request, syllabus, "gc-step");
  assert.equal(baseline.ok, true);
  assert.ok(baseline.digest);

  const ok = verifyOpenIntentStep({
    syllabus,
    contractID: "gc-step",
    request,
    expectedDigest: baseline.digest!,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.digest, baseline.digest);

  const wrongDigest = verifyOpenIntentStep({
    syllabus,
    contractID: "gc-step",
    request,
    expectedDigest: "0".repeat(64),
  });
  assert.equal(wrongDigest.ok, false);
  assert.match(wrongDigest.errors.join(" "), /digest does not match the checklist frozen at open/);

  const tampered = syllabus.replace(
    JSON.stringify(requirements[0]),
    JSON.stringify({ ...requirements[0], requirement: "unrelated invoice change" }),
  );
  assert.notEqual(tampered, syllabus, "tampering must change the recorded checklist row");
  const edited = verifyOpenIntentStep({
    syllabus: tampered,
    contractID: "gc-step",
    request,
  });
  assert.equal(edited.ok, false);
  assert.match(edited.errors.join(" "), /omits request terms/);

  const missing = verifyOpenIntentStep({
    syllabus: "### Goal Contract gc-step\n- status: open\n",
    contractID: "gc-step",
    request,
  });
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join(" "), /no valid Intent Checklist/);
});

test("the intent judge requires its own deterministic PASS verdict for a due contract", () => {
  const verdict: JudgeVerdict = {
    contractID: "gc-step",
    status: "PASS",
    reason: "contract check exit 0; intent requirements 1/1 passed",
    at: "2026-12-26T00:00:00.000Z",
    judge: "plugin:syllabus-checklist",
    source: "deterministic-checklist",
  };
  assert.equal(judgeGate({ due: false, verdict: null }).ok, true);
  const blocked = judgeGate({ due: true, verdict: null, contractID: "gc-step" });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.equal(judgeGate({ due: true, verdict, contractID: "gc-step" }).ok, true);
  const foreign = judgeGate({
    due: true,
    verdict: { ...verdict, source: "model-claim" } as unknown as JudgeVerdict,
    contractID: "gc-step",
  });
  assert.equal(foreign.ok, false);
  assert.match(foreign.reason, /not produced by the plugin/);
});

test("a tampered open checklist blocks the very next tool step", async () => {
  const root = tempProject();
  const fake = makeFakeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const sessionID = "ses_intent_step";
    await seedToolRoute(fake, sessionID, "manu", "Implement the startup failure fix");
    const goal = fake.tools.find((tool) => tool.name === "goal_contract");
    assert.ok(goal, "goal_contract tool missing");
    const opened = (await goal.execute({
      action: "open",
      goal: "Fix the startup failure in src/startup.ts",
      input: "Fix the startup failure in src/startup.ts",
      expected: "STARTUP_STEP_OK",
      check: 'node -e "process.exit(1)"',
      pass: "startup prints STARTUP_STEP_OK after the fix",
      intentChecklist: [{
        requirement: "Fix the startup failure in src/startup.ts",
        check: 'node -e "process.exit(1)"',
        expected: "STARTUP_STEP_INTENT_OK",
      }],
      investigation: {
        version: 1,
        task: "startup failure in src/startup.ts",
        project: "fixture",
        findings: [{
          claim: "src/startup.ts throws before the ready marker",
          evidence: "node startup exits 1 with no output",
          label: "SOURCE_VERIFIED",
        }],
        expected: "STARTUP_STEP_OK",
      },
    }, { sessionID })).output;
    assert.equal(opened.status, "open");
    assert.ok(opened.id);

    const beforeHook = fake.toolHooks["execute.before"];
    assert.equal(typeof beforeHook, "function");
    // The untouched frozen checklist lets the next read through.
    await beforeHook({
      sessionID,
      agent: "manu",
      tool: "read",
      input: { filePath: "src/startup.ts" },
    });

    // Tamper the recorded requirement text; the per-step check must catch it
    // before the next tool runs, not only at close.
    const syllabusPath = path.join(root, ".zombiecoder", "syllabus.md");
    const original = fs.readFileSync(syllabusPath, "utf8");
    const tampered = original.replace(
      JSON.stringify({ requirement: "Fix the startup failure in src/startup.ts" }).slice(
        1,
        -1,
      ) + ",",
      JSON.stringify({ requirement: "unrelated invoice change" }).slice(1, -1) + ",",
    );
    assert.notEqual(tampered, original, "expected the frozen checklist row to be tampered");
    fs.writeFileSync(syllabusPath, tampered);
    await assert.rejects(
      beforeHook({
        sessionID,
        agent: "manu",
        tool: "read",
        input: { filePath: "src/startup.ts" },
      }),
      /intent check failed at tool step/,
    );
    const audit = fs.readFileSync(
      path.join(root, ".zombiecoder", ".state", "audit.jsonl"),
      "utf8",
    );
    assert.match(audit, /"kind":"goal_contract\.intent_step\.block"/);
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("watchdog monitoring reconciles project state during active work", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zc-intent-monitor-"));
  try {
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "startup.ts"), "export const ready = false;\n");
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "fixture", scripts: { test: "node --test" } }),
      "utf8",
    );
    const first = watchProject(root, ["zombiecoder"]);
    assert.equal(first.changed, true);
    assert.equal(first.health.ssot, true);
    for (const file of [ssotFile(root), syllabusFile(root), memoryIndexFile(root), memoryCompactFile(root)]) {
      assert.equal(fs.existsSync(file), true, file);
    }

    const target = path.join(root, "src", "startup.ts");
    const beforeStat = fs.statSync(target);
    fs.writeFileSync(target, "export const ready = true;\n");
    fs.utimesSync(target, beforeStat.atime, new Date(beforeStat.mtimeMs + 2000));
    const second = watchProject(root, ["zombiecoder"]);
    assert.equal(second.changed, true);
    assert.ok(
      second.changes.some((change) => change.path === "src/startup.ts" && change.action === "modified"),
      "watchdog must notice the live source edit",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
