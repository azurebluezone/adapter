import test from "node:test";
import assert from "node:assert/strict";
import { judgeGate, type JudgeVerdict } from "../src/zombie/intentChecklistRuntime.ts";

const passVerdict: JudgeVerdict = {
  contractID: "gc-one",
  status: "PASS",
  reason: "contract check exit 0; intent requirements 1/1 passed",
  at: "2026-11-29T18:00:00.000Z",
  judge: "plugin:syllabus-checklist",
  source: "deterministic-checklist",
};

test("an idle judge does not block a conversational or read-only answer", () => {
  const idle = judgeGate({ due: false, verdict: null });
  assert.equal(idle.ok, true);
  assert.equal(idle.blocked, false);
  assert.match(idle.reason, /is due/i);
});

test("an open contract still requires a deterministic verdict", () => {
  const blocked = judgeGate({ due: true, verdict: null, contractID: "gc-one" });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.match(blocked.reason, /no deterministic intent-checklist verdict/i);
});

test("a due contract passes only with its own plugin-generated PASS verdict", () => {
  assert.equal(judgeGate({ due: true, verdict: passVerdict, contractID: "gc-one" }).ok, true);
  const wrongContract = judgeGate({ due: true, verdict: passVerdict, contractID: "gc-two" });
  assert.equal(wrongContract.ok, false);
  assert.match(wrongContract.reason, /gc-one, not gc-two/);
  const foreign = judgeGate({
    due: true,
    verdict: { ...passVerdict, source: "model-claim" } as unknown as JudgeVerdict,
    contractID: "gc-one",
  });
  assert.equal(foreign.ok, false);
  assert.match(foreign.reason, /not produced by the plugin/i);
});
