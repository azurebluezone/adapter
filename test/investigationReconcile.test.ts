import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolSpecs, type SurfaceDeps } from "../src/zombie/server.ts";
import {
  reconcileInvestigation,
  validateInvestigation,
} from "../src/zombie/investigationPackage.ts";
import { startRun } from "../src/agents/route.ts";
import { runStorageKey } from "../src/agents/runtime.ts";

function tempRoot(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function contractDeps(root: string, store: Map<string, unknown>): SurfaceDeps {
  return {
    projectRoot: () => root,
    installRoot: () => root,
    storage: {
      get: async (key: string) => store.get(key),
      set: async (key: string, value: unknown) => {
        store.set(key, value);
      },
    },
    refreshSsot: () => ({ sha256: "", file: "", bytes: 0 }),
    modelPlan: () => ({}),
    reloadAgents: async () => undefined,
    reloadSkills: async () => undefined,
    reloadProviders: async () => undefined,
    reloadTools: async () => undefined,
    assertPermission: async () => undefined,
  };
}

function validInvestigation(expected = "STARTUP_FIX_OK") {
  return {
    version: 1,
    task: "startup failure in startup.mjs",
    project: "fixture",
    findings: [{
      claim: "startup.mjs crashes before printing the ready marker",
      evidence: "node startup.mjs exits 1 with no marker",
      label: "SOURCE_VERIFIED",
    }],
    expected,
  };
}

function openInput(overrides: Record<string, unknown> = {}) {
  return {
    action: "open",
    goal: "Fix the startup failure in startup.mjs",
    input: "Fix the startup failure in startup.mjs",
    expected: "STARTUP_FIX_OK",
    check: 'node -e "process.exit(1)"',
    pass: "startup.mjs prints STARTUP_FIX_OK and exits 0",
    intentChecklist: [{
      requirement: "Fix the startup failure in startup.mjs",
      check: 'node -e "process.exit(1)"',
      expected: "STARTUP_INTENT_OK",
    }],
    ...overrides,
  };
}

test("investigation validation is strict about findings, evidence and expected", () => {
  assert.equal(validateInvestigation(validInvestigation()).ok, true);

  const stringFindings = validateInvestigation({
    ...validInvestigation(),
    findings: ["startup fails"],
  });
  assert.equal(stringFindings.ok, false);
  assert.match(stringFindings.errors.join(" "), /findings\[0\] must be an object/);

  const empty = validateInvestigation({ ...validInvestigation(), findings: [] });
  assert.equal(empty.ok, false);
  assert.match(empty.errors.join(" "), /at least one evidence finding/);

  const badLabel = validateInvestigation({
    ...validInvestigation(),
    findings: [{ ...validInvestigation().findings[0], label: "GUESS" }],
  });
  assert.equal(badLabel.ok, false);
  assert.match(badLabel.errors.join(" "), /not an evidence label/);

  const noExpected = validateInvestigation({ ...validInvestigation(), expected: "" });
  assert.equal(noExpected.ok, false);
  assert.match(noExpected.errors.join(" "), /expected is required/);
});

test("reconciliation requires the contract expected and a finding tied to the request or goal", () => {
  const context = {
    expected: "STARTUP_FIX_OK",
    goal: "Fix the startup failure in startup.mjs",
    request: "Fix the startup failure in startup.mjs",
    requirements: ["Fix the startup failure in startup.mjs"],
  };
  assert.equal(
    reconcileInvestigation(validInvestigation() as any, context).ok,
    true,
    "a matching expected marker and cited startup terms reconcile",
  );

  const wrongExpected = reconcileInvestigation(validInvestigation("OTHER_OK") as any, context);
  assert.equal(wrongExpected.ok, false);
  assert.match(wrongExpected.errors.join(" "), /must match the contract expected/);

  const unrelated = reconcileInvestigation(
    {
      ...validInvestigation(),
      task: "unrelated invoice totals",
      findings: [{
        claim: "invoice totals differ",
        evidence: "the invoice column sums to 42",
        label: "SOURCE_VERIFIED",
      }],
    } as any,
    context,
  );
  assert.equal(unrelated.ok, false);
  assert.match(unrelated.errors.join(" "), /do not reference the user's request or goal/);
});

test("substantive goal open rejects a missing, malformed or unreconciled investigation", async () => {
  const scenarios: Array<{ name: string; patch: Record<string, unknown>; match: RegExp }> = [
    { name: "missing", patch: {}, match: /requires an investigation package/ },
    {
      name: "malformed",
      patch: { investigation: { ...validInvestigation(), findings: ["startup fails"] } },
      match: /investigation rejected/,
    },
    {
      name: "wrong expected",
      patch: { investigation: validInvestigation("OTHER_OK") },
      match: /must match the contract expected/,
    },
    {
      name: "unrelated",
      patch: {
        investigation: {
          ...validInvestigation(),
          task: "unrelated invoice totals",
          findings: [{
            claim: "invoice totals differ",
            evidence: "the invoice column sums to 42",
            label: "SOURCE_VERIFIED",
          }],
        },
      },
      match: /do not reference the user's request or goal/,
    },
  ];

  for (const scenario of scenarios) {
    const root = tempRoot("zc-reconcile-reject-");
    try {
      const store = new Map<string, unknown>();
      const sessionID = `ses_reconcile_${scenario.name.replace(/\s+/g, "_")}`;
      const run = startRun({
        sessionID,
        agentID: "zombiecoder",
        message: "Implement the startup failure fix",
        turnIndex: 1,
      });
      assert.equal(run.taskKind, "substantive");
      store.set(runStorageKey(sessionID), run);
      const goal = toolSpecs(contractDeps(root, store)).find((tool) => tool.name === "goal_contract");
      assert.ok(goal, "goal_contract tool missing");
      await assert.rejects(
        () => goal.run(openInput(scenario.patch), { sessionID }),
        scenario.match,
        scenario.name,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("a substantive goal open accepts a valid investigation reconciled with the expectation", async () => {
  const root = tempRoot("zc-reconcile-ok-");
  try {
    const store = new Map<string, unknown>();
    const sessionID = "ses_reconcile_ok";
    const run = startRun({
      sessionID,
      agentID: "zombiecoder",
      message: "Implement the startup failure fix",
      turnIndex: 1,
    });
    store.set(runStorageKey(sessionID), run);
    const goal = toolSpecs(contractDeps(root, store)).find((tool) => tool.name === "goal_contract");
    assert.ok(goal, "goal_contract tool missing");

    const result = await goal.run(
      openInput({ investigation: validInvestigation() }),
      { sessionID },
    );
    assert.equal(result.status, "open");
    assert.equal(result.investigationStatus, "accepted");
    const marker = store.get(`goal/open/${result.id}`) as any;
    assert.equal(marker?.investigation?.status, "accepted");
    assert.equal(marker?.investigation?.findings, 1);
    assert.equal(marker?.investigation?.expected, "STARTUP_FIX_OK");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a non-substantive open keeps investigation optional but still rejects malformed data", async () => {
  const optionalRoot = tempRoot("zc-reconcile-optional-");
  const invalidRoot = tempRoot("zc-reconcile-invalid-");
  try {
    const optionalStore = new Map<string, unknown>();
    const optionalGoal = toolSpecs(contractDeps(optionalRoot, optionalStore)).find(
      (tool) => tool.name === "goal_contract",
    );
    assert.ok(optionalGoal, "goal_contract tool missing");
    const opened = await optionalGoal.run(openInput(), { sessionID: "ses_optional" });
    assert.equal(opened.status, "open");
    assert.equal(opened.investigationStatus, "omitted");

    const invalidStore = new Map<string, unknown>();
    const invalidGoal = toolSpecs(contractDeps(invalidRoot, invalidStore)).find(
      (tool) => tool.name === "goal_contract",
    );
    assert.ok(invalidGoal, "goal_contract tool missing");
    await assert.rejects(
      () =>
        invalidGoal.run(
          openInput({
            investigation: { ...validInvestigation(), findings: ["startup fails"] },
          }),
          { sessionID: "ses_invalid" },
        ),
      /investigation rejected/,
      "a supplied malformed package always rejects the open",
    );
  } finally {
    fs.rmSync(optionalRoot, { recursive: true, force: true });
    fs.rmSync(invalidRoot, { recursive: true, force: true });
  }
});
