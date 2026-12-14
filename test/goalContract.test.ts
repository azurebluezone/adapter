// Tests for the goal-contract verifier: parse, match, run.
//
// The point of these tests is the boundary the old implementation missed:
// the agent's own observed/exitCode claim must never decide PASS. Only a real
// command run plus a match against the pre-registered expectation can.

import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  contractAmendments,
  contractStatus,
  extractJson,
  failedExpectedRewrite,
  formatContractAmendment,
  matches,
  normalizeCommand,
  normalizeMatch,
  openContracts,
  DEFAULT_CHECK_TIMEOUT_MS,
  MAX_CHECK_TIMEOUT_MS,
  MIN_CHECK_TIMEOUT_MS,
  parseContract,
  resolveCheckTimeout,
  runCheck,
  trivialExpected,
  validateCheck,
  validateExpected,
} from "../src/zombie/goalContract.ts";

const syllabus = [
  "### Goal Contract gc-abc",
  "",
  "- status: open",
  "- goal: checkout",
  "- input: check.mjs",
  '- expected: {"id":7,"total":42}',
  "- check: `node check.mjs`",
  "- pass: exit 0",
  "- match: json",
  "- timeoutMs: 300000",
  "",
  "_recorded x_",
  "### Goal Contract gc-abc — result",
  "- status: PASS",
  "",
].join("\n");

test("open contracts are scoped to the working-directory ledger, not their opening session", () => {
  const text = [
    "### Goal Contract gc-first",
    "- status: open",
    "- session: ses_a",
    "- goal: finish the checkout flow",
    "",
    "### Goal Contract gc-done",
    "- status: open",
    "- session: ses_b",
    "- goal: already closed",
    "",
    "### Goal Contract gc-done — result",
    "- status: PASS",
    "",
  ].join("\n");
  assert.deepEqual(openContracts(text), [
    { id: "gc-first", goal: "finish the checkout flow", session: "ses_a" },
  ]);
});

test("contract amendment records mid-goal input under the same contract", () => {
  const block = formatContractAmendment({
    id: "gc-amend1",
    input: "also update the invoice footer",
    goal: "header update",
    session: "ses_1",
    at: "2026-12-15T00:00:00.000Z",
  });
  const ledger = [
    "### Goal Contract gc-amend1",
    "- status: open",
    "- goal: header update",
    "- input: initial request",
    "",
    "### Contract amendment gc-amend1",
    block,
    "",
  ].join("\n");

  const rows = contractAmendments(ledger, "gc-amend1");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].input, "also update the invoice footer");
  assert.equal(rows[0].goal, "header update");
  assert.equal(rows[0].session, "ses_1");
  assert.deepEqual(contractAmendments(ledger, "gc-other"), []);
  assert.deepEqual(
    openContracts(ledger).map((contract) => contract.id),
    ["gc-amend1"],
    "an amendment must not mint a second open contract",
  );
  console.log("CONTRACT_AMENDMENT_OK");
});

test("parseContract reads the open block, not the result block", () => {
  const parsed = parseContract(syllabus, "gc-abc");
  assert.equal(parsed?.check, "node check.mjs");
  assert.equal(parsed?.match, "json");
  assert.equal(parsed?.expected, '{"id":7,"total":42}');
  assert.equal(parsed?.timeoutMs, 300_000);
  assert.equal(parseContract(syllabus, "gc-missing"), null);
  assert.equal(parseContract("", "gc-abc"), null);
});

test("check timeout stays inside the documented bounds", () => {
  assert.equal(resolveCheckTimeout(undefined), DEFAULT_CHECK_TIMEOUT_MS);
  assert.equal(resolveCheckTimeout(null), DEFAULT_CHECK_TIMEOUT_MS);
  assert.equal(resolveCheckTimeout("  "), DEFAULT_CHECK_TIMEOUT_MS);
  assert.equal(resolveCheckTimeout("nonsense"), DEFAULT_CHECK_TIMEOUT_MS);
  assert.equal(resolveCheckTimeout(1_000), MIN_CHECK_TIMEOUT_MS);
  assert.equal(resolveCheckTimeout(900_000), MAX_CHECK_TIMEOUT_MS);
  assert.equal(resolveCheckTimeout(180_000), 180_000);
});

test("matchers compare real output, including JSON key order", () => {
  assert.equal(matches('order {"id":7,"total":42}', '{"total":42,"id":7}', "json"), true);
  assert.equal(matches('order {"id":9,"total":42}', '{"id":7,"total":42}', "json"), false);
  assert.equal(matches("hello world", "world", "contains"), true);
  assert.equal(matches("hello world", "hello world", "equals"), true);
  assert.equal(matches("id=7", "^id=\\d+$", "regex"), true);
  assert.equal(matches("no json here", "{}", "json"), false);
  assert.equal(extractJson('prefix {"a":{"b":"]"}} suffix'), '{"a":{"b":"]"}}');
  assert.equal(extractJson("no json"), null);
});

test("contains mode matches a marker as a whole word, never inside a longer word", () => {
  assert.equal(matches("UI_SURFACE_OK", "UI_SURFACE_OK", "contains"), true);
  assert.equal(matches("result: UI_SURFACE_OK\n", "UI_SURFACE_OK", "contains"), true);
  assert.equal(matches("UI_SURFACE_OK.", "UI_SURFACE_OK", "contains"), true);
  assert.equal(matches("UI_SURFACE_OKAY", "UI_SURFACE_OK", "contains"), false);
  assert.equal(matches("NOT_UI_SURFACE_OK", "UI_SURFACE_OK", "contains"), false);
  assert.equal(matches("UI_SURFACE_OK_2", "UI_SURFACE_OK", "contains"), false);
  assert.equal(matches("hello world", "world", "contains"), true);
  assert.equal(matches("hello worldwide", "world", "contains"), false);
  assert.equal(matches("মার্কার", "মার্কার", "contains"), true);
  assert.equal(matches("মার্কারগুলো", "মার্কার", "contains"), false);
  assert.equal(matches("anything", "   ", "contains"), false);
});

test("validateExpected rejects a broken regex or JSON at open", () => {
  assert.match(String(validateExpected("[", "regex")), /valid regex/);
  assert.match(String(validateExpected("{nope", "json")), /valid JSON/);
  assert.equal(validateExpected('{"a":1}', "json"), null);
  assert.equal(normalizeMatch("JSON"), "json");
  assert.equal(normalizeMatch("weird"), "contains");
});

test("runCheck reports exit code, output and timeout from a real process", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-check-"));
  const ok = await runCheck(root, 'node -e "console.log(42)"');
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.stdout.trim(), "42");

  const bad = await runCheck(root, 'node -e "process.exit(2)"');
  assert.equal(bad.exitCode, 2);

  const slow = await runCheck(root, 'node -e "setTimeout(()=>{}, 5000)"', { timeoutMs: 300 });
  assert.equal(slow.timedOut, true);
  assert.equal(slow.exitCode, null);
});

test("runCheck returns plain text even when the caller exports FORCE_COLOR", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-color-"));
  const previous = process.env.FORCE_COLOR;
  process.env.FORCE_COLOR = "1";
  try {
    const forced = await runCheck(root, 'node -e "console.log(42)"');
    assert.equal(forced.stdout.trim(), "42");
  } finally {
    if (previous === undefined) delete process.env.FORCE_COLOR;
    else process.env.FORCE_COLOR = previous;
  }

  const painted = await runCheck(root, 'node -e "process.stdout.write(\'\\u001B[33m42\\u001B[39m\')"');
  assert.equal(painted.stdout, "42");
});

const failedSyllabus = [
  "### Goal Contract gc-old",
  "- status: open",
  "- expected: ALL_OK",
  "- check: `bash verify.sh`",
  "- match: contains",
  "",
  "### Goal Contract gc-old — result",
  "- status: FAIL",
  "- command: `bash verify.sh`",
  "- expected: ALL_OK",
  "- match: contains",
  "",
].join("\n");

test("a post-FAIL contract cannot reuse the check with a different expected", () => {
  const rewrite = failedExpectedRewrite(failedSyllabus, {
    check: "bash   verify.sh",
    expected: "ALL_OK (rewritten)",
    match: "contains",
  });
  assert.equal(rewrite?.id, "gc-old");
  assert.equal(rewrite?.expected, "ALL_OK");
  assert.equal(
    failedExpectedRewrite(failedSyllabus, {
      check: "bash verify.sh",
      expected: "ALL_OK",
      match: "contains",
    }),
    null,
    "retrying the same check and the same expected stays legal after a real fix",
  );
});

test("JSON key order is not an expected rewrite, but the mode is", () => {
  const prior = [
    "### Goal Contract gc-json — result",
    "- status: FAIL",
    "- command: `node check.mjs`",
    '- expected: {"id":7,"total":42}',
    "- match: json",
    "",
  ].join("\n");
  assert.equal(
    failedExpectedRewrite(prior, {
      check: "node check.mjs",
      expected: '{"total":42,"id":7}',
      match: "json",
    }),
    null,
  );
  assert.ok(
    failedExpectedRewrite(prior, {
      check: "node check.mjs",
      expected: '{"total":42,"id":7}',
      match: "contains",
    }),
  );
});

test("normalizeCommand ignores wrapping backticks and spacing only", () => {
  assert.equal(normalizeCommand("`bash   verify.sh`"), "bash verify.sh");
  assert.equal(normalizeCommand("bash\tverify.sh"), "bash verify.sh");
  assert.notEqual(normalizeCommand("bash verify.sh"), normalizeCommand("node verify.sh"));
});

test("contractStatus reads the recorded verdict and ignores the open block", () => {
  const syllabus = [
    "### Goal Contract gc-abc — result",
    "- status: PASS",
    "- exitCode: 0",
    "",
    "### Goal Contract gc-def",
    "- status: open",
    "",
    "### Goal Contract gc-ghi — result",
    "- status: FAIL",
    "- reason: mismatch",
    "",
    "### Next section",
  ].join("\n");
  assert.equal(contractStatus(syllabus, "gc-abc"), "PASS");
  assert.equal(contractStatus(syllabus, "gc-ghi"), "FAIL");
  assert.equal(contractStatus(syllabus, "gc-def"), null, "an open contract has no verdict");
  assert.equal(contractStatus(syllabus, "gc-missing"), null);
});

test("validateCheck rejects a no-op and accepts a real verification", () => {
  for (const command of ["true", "false", ":", "exit 0", "echo ZC_OK", "printf ok", "sleep 5", "ok"]) {
    assert.notEqual(validateCheck(command), null, `${command} must not count as a check`);
  }
  for (const command of [
    "node --test test/x.test.ts",
    "npm test",
    "node check-order.mjs",
    "curl -fsS http://localhost:3000/health",
  ]) {
    assert.equal(validateCheck(command), null, `${command} is a real check`);
  }
});

test("trivialExpected rejects a status word but allows a status code", () => {
  for (const value of ["ok", "done", "green", "pass", "x"]) {
    assert.notEqual(trivialExpected(value, "contains"), null, `${value} is not observable`);
  }
  assert.equal(trivialExpected("HTTP 200", "contains"), null);
  assert.equal(trivialExpected('{"status":"ok"}', "json"), null);
});
