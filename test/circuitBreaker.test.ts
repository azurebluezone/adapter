// Circuit breaker tests: pure decisions first, then the real plugin hook with a
// fake transport. No provider and no invented evidence.

import test from "node:test";
import assert from "node:assert/strict";
import {
  BREAKER_LIMIT,
  breakerContext,
  breakerStoppedFor,
  breakerWindowFailures,
  decideBreaker,
  readBreakerState,
  retryPrompt,
  statusMessage,
  unresolvedMessage,
  type BreakerFailure,
  type BreakerState,
} from "../src/zombie/circuitBreaker.ts";

function failure(agent: string, reason = "claim without evidence") {
  return { agent, kind: "response_gate" as const, reason, at: new Date().toISOString() };
}

test("the same agent retries once, then the breaker stops after two failures", () => {
  assert.equal(BREAKER_LIMIT, 2, "the policy is two failures, no third chance");
  let state = readBreakerState(undefined, "ses_breaker");

  const first = decideBreaker(state, failure("manu"), BREAKER_LIMIT);
  assert.equal(first.decision.action, "retry");
  assert.equal(first.decision.action === "retry" && first.decision.attempt, 1);
  state = first.state;

  const second = decideBreaker(state, failure("manu"), BREAKER_LIMIT);
  assert.equal(second.decision.action, "stop");
  assert.equal(second.state.failures.length, 2);
  assert.deepEqual(second.state.agents, ["manu"]);

  const final = unresolvedMessage(second.state, BREAKER_LIMIT);
  assert.match(final, /কাজটি সমাধান হয়নি/);
  assert.match(final, /\bmanu\b/);
  assert.match(final, /দায়িত্ব সরানো হয়নি/);
  assert.match(final, /প্রমাণ দিন/);
  assert.match(final, /নতুন নির্দেশ/);
  assert.match(final, /আর কোনো tool execution হবে না/);
});

test("the breaker never hands the task to a different agent", () => {
  const state = {
    sessionID: "ses_skip",
    agents: ["manu"],
    failures: [failure("manu")],
  };
  const { decision, state: next } = decideBreaker(state, failure("manu"), BREAKER_LIMIT);
  assert.equal(decision.action, "stop");
  assert.deepEqual(next.agents, ["manu"], "the second failure still belongs to the same agent");
});

test("breaker status and retry prompt carry the failure evidence", () => {
  const reason = "file path does not exist inside allowed root: src/ghost.ts";
  const ctx = breakerContext(
    { protocol: "openai-sse", violations: ["src/ghost.ts"], matched: [] },
    "I fixed it in src/ghost.ts:42",
    { model: "opencode/big-pickle", userIntent: "Fix the billing rounding behavior in src/billing.ts." },
  );
  const record = { ...failure("manu", reason), context: ctx };
  const decision = { action: "retry" as const, attempt: 1, limit: BREAKER_LIMIT };

  const status = statusMessage(record, decision);
  assert.match(status, /\bmanu\b/);
  assert.match(status, /1\/1/);
  assert.match(status, /does not exist/);
  assert.match(status, /মূল অনুরোধ: Fix the billing rounding behavior/);
  assert.match(status, /handoff হবে না/);

  const prompt = retryPrompt(record, "I fixed it in src/ghost.ts:42", decision);
  assert.match(prompt, /circuit breaker/);
  assert.match(prompt, /\bmanu\b/);
  assert.match(prompt, /src\/ghost\.ts/);
  assert.match(prompt, /path:line/);
  assert.match(prompt, /UNVERIFIED/);
  assert.match(prompt, /অন্য কোনো এজেন্টে সরাও না/);
  assert.match(prompt, /Original user request:[\s\S]*Fix the billing rounding behavior/);
});

test("contract and documentation failures use the same-agent breaker", () => {
  let state = readBreakerState(undefined, "ses_contract");
  const contractFailure = {
    agent: "halim",
    kind: "contract_failure" as const,
    reason: "observed output does not match expected (contains)",
    at: new Date().toISOString(),
    context: { detail: "contract=gc-x status=FAIL check=bash verify.sh exit=1" },
  };

  const first = decideBreaker(state, contractFailure, BREAKER_LIMIT);
  assert.equal(first.decision.action, "retry");
  state = first.state;
  const second = decideBreaker(state, { ...contractFailure, kind: "docs_failure" as const, reason: "DOCS_FAIL stale handoff" }, BREAKER_LIMIT);
  assert.equal(second.decision.action, "stop");
  assert.deepEqual(second.state.agents, ["halim"], "one agent owns every failure kind");

  const status = statusMessage(contractFailure, { action: "retry", attempt: 1, limit: BREAKER_LIMIT });
  assert.match(status, /expected বদলে নয়/);
  assert.match(status, /handoff হবে না/);

  const prompt = retryPrompt(contractFailure, "FAIL", { action: "retry", attempt: 1, limit: BREAKER_LIMIT });
  assert.match(prompt, /contract=gc-x/);
  assert.match(prompt, /expected বদলে নয়/);

  const docsStatus = statusMessage(
    { ...contractFailure, kind: "docs_failure", reason: "DOCS_FAIL stale handoff" },
    { action: "retry", attempt: 1, limit: BREAKER_LIMIT },
  );
  assert.match(docsStatus, /documentation consistency/);
});

test("failures from different user requests do not share one breaker window", () => {
  const now = Date.now();
  const failureFor = (hash: string): BreakerFailure => ({
    agent: "manu",
    kind: "response_gate",
    reason: "claim without evidence",
    at: new Date(now).toISOString(),
    context: { userIntentHash: hash },
  });

  const one = decideBreaker(
    readBreakerState(undefined, "ses_scope"),
    failureFor("hash-a"),
    BREAKER_LIMIT,
  );
  assert.equal(one.decision.action, "retry");

  const two = decideBreaker(one.state, failureFor("hash-b"), BREAKER_LIMIT);
  assert.equal(
    two.decision.action,
    "retry",
    "another request's failure must not open this request's breaker",
  );
  assert.equal(two.decision.action === "retry" && two.decision.attempt, 1);

  const three = decideBreaker(two.state, failureFor("hash-b"), BREAKER_LIMIT);
  assert.equal(three.decision.action, "stop", "two failures for the same request still stop");
  assert.equal(
    breakerWindowFailures(three.state, { intentHash: "hash-b" }).length,
    2,
    "the window counts only the current request",
  );
});

test("the breaker window drops failures older than five minutes", () => {
  const now = Date.now();
  const old = new Date(now - 6 * 60 * 1000).toISOString();
  const fresh = new Date(now).toISOString();
  const failure = (at: string): BreakerFailure => ({
    agent: "manu",
    kind: "contract_failure",
    reason: "old",
    at,
    context: { userIntentHash: "hash-a" },
  });
  const state: BreakerState = {
    sessionID: "ses_window",
    agents: ["manu"],
    failures: [failure(old), failure(old)],
  };

  assert.equal(breakerWindowFailures(state, { now, intentHash: "hash-a" }).length, 0);
  assert.equal(
    breakerStoppedFor(state, { agent: "manu", intentHash: "hash-a", now }),
    false,
    "failures outside the window must not block tools",
  );

  const oneFresh: BreakerState = { ...state, failures: [failure(old), failure(fresh)] };
  assert.equal(breakerWindowFailures(oneFresh, { now, intentHash: "hash-a" }).length, 1);
  assert.equal(
    breakerStoppedFor(oneFresh, { agent: "manu", intentHash: "hash-a", now }),
    false,
    "one in-window failure is a retry, not a stop",
  );

  const twoFresh: BreakerState = { ...state, failures: [failure(fresh), failure(fresh)] };
  assert.equal(breakerStoppedFor(twoFresh, { agent: "manu", intentHash: "hash-a", now }), true);
  assert.equal(
    breakerStoppedFor(twoFresh, { agent: "manu", intentHash: "hash-other", now }),
    false,
    "another request's intent does not inherit the open breaker",
  );
});
