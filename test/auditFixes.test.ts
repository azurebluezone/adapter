// Regression tests for the audit fixes: route promotion, phase guidance,
// closed-contract judge gate, breaker feedback, honest practical-test rules,
// marketplace skill guidance, distinct personas, and server lock/logs (the
// HTTP part lives in mcp/code-intel/test/http.test.mjs).

import test from "node:test";
import assert from "node:assert/strict";
import { AGENT_CONTROLLERS, AGENT_PROFILES, getAgentController } from "../src/agents/index.ts";
import { renderAgentPrompt } from "../src/agents/base.ts";
import { noteContract, startRun } from "../src/agents/route.ts";
import {
  AGENT_CAPABILITIES,
  SHARED_ETHICS,
  SHARED_RULES,
} from "../src/agents/shared.ts";
import { coreIntelBlock } from "../src/zombie/agentBinding.ts";
import {
  BREAKER_LIMIT,
  decideBreaker,
  readBreakerState,
  unresolvedMessage,
} from "../src/zombie/circuitBreaker.ts";
import { contractJudgeDue } from "../src/zombie/intentJudge.ts";
import { deniedToolGuidance, phaseGuidanceLines } from "../src/zombie/phaseGuidance.ts";

test("ROW1_ROUTE_PROMOTION opening a contract promotes a trivial run so edit and shell are allowed", () => {
  const started = startRun({
    sessionID: "s-trivial",
    agentID: "tuhin",
    message: "হ্যালো",
  });
  assert.equal(started.taskKind, "trivial");
  assert.equal(started.phase, "intake");

  const opened = noteContract(started, {
    id: "gc-trivial",
    status: "open",
    at: new Date().toISOString(),
    check: "true",
    expected: "TRIVIAL_OK",
  });
  assert.equal(opened.taskKind, "substantive");
  assert.equal(opened.phase, "work");
  assert.equal(opened.routeKey, "zc/tuhin/substantive/work");
  assert.equal(opened.contract?.id, "gc-trivial");

  const controller = getAgentController("tuhin")!;
  assert.equal(controller.allows("edit", opened.phase), true);
  assert.equal(controller.allows("shell", opened.phase), true);
});

test("ROW2_PHASE_GUIDANCE prompt and denial text state phase, allowed tools, contract and test steps, and block recovery", () => {
  const phases = {
    investigate: ["read", "shell", "goal_contract"],
    work: ["read", "edit", "shell", "goal_contract"],
  };
  const guidance = phaseGuidanceLines({
    phase: "investigate",
    phaseTools: phases.investigate,
    phases,
    nextPhases: ["propose"],
  }).join("\n");
  assert.match(guidance, /Current phase: investigate/);
  assert.match(guidance, /allowed tools: read, shell, goal_contract/);
  assert.match(guidance, /Allowed next route phase\(s\): propose/);
  assert.match(guidance, /Goal contract open:/);
  assert.match(guidance, /status=open/);
  assert.match(guidance, /Goal contract close:/);
  assert.match(guidance, /real exit code and output/);
  assert.match(guidance, /Run tests:/);
  assert.match(guidance, /npm test/);
  assert.match(guidance, /do not retry the same call/);
  assert.match(guidance, /exact blocker, evidence path and one next step/);

  const denied = deniedToolGuidance({
    tool: "edit",
    agentID: "tuhin",
    phase: "investigate",
    phaseTools: phases.investigate,
    phases,
    nextPhases: ["propose"],
  });
  assert.match(denied, /tool "edit" is not allowed for tuhin during investigate/);
  assert.match(denied, /Current phase: investigate/);
  assert.match(denied, /Goal contract open:/);
  assert.match(denied, /do not retry the same call/);

  const intel = coreIntelBlock({
    agentID: "tuhin",
    persona: "tuhin persona",
    phase: "investigate",
    phaseTools: phases.investigate,
    phases,
  });
  assert.match(intel, /Current phase: investigate; allowed tools: read, shell, goal_contract/);
  assert.match(intel, /Goal contract open:/);
  assert.match(intel, /Run tests:/);
});

test("ROW3_GATE_AND_BREAKER a closed failed contract no longer keeps the judge due and repeated failure stops with feedback", () => {
  const openedAt = new Date().toISOString();
  assert.equal(contractJudgeDue({ id: "gc-old", status: "FAIL" }, openedAt), false);
  assert.equal(contractJudgeDue({ id: "gc-old", status: "PASS" }, openedAt), false);
  assert.equal(contractJudgeDue({ id: "gc-old", status: "CLOSED" }, openedAt), false);
  assert.equal(contractJudgeDue(null, openedAt), false);
  assert.equal(contractJudgeDue({ id: "gc-live", status: "OPEN" }, openedAt), true);
  assert.equal(contractJudgeDue({ id: "gc-live", status: "open" }, "not-a-date"), false);

  let state = readBreakerState(undefined, "ses-audit-breaker");
  assert.equal(BREAKER_LIMIT, 2);
  const failure = {
    agent: "tuhin",
    kind: "response_gate" as const,
    reason: "blocked answer repeated",
    at: new Date().toISOString(),
  };
  const first = decideBreaker(state, failure);
  assert.equal(first.decision.action, "retry");
  state = first.state;
  const second = decideBreaker(state, failure);
  assert.equal(second.decision.action, "stop");
  state = second.state;

  const card = unresolvedMessage(state);
  assert.match(card, /আর retry হবে না/);
  assert.match(card, /শেষ failure: blocked answer repeated/);
  assert.match(card, /প্রমাণ দিন/);
  assert.match(card, /নতুন নির্দেশ দিন/);
});

test("ROW4_HONEST_PRACTICAL_RULES shared rules require real behavior tests, honest reporting, working-dir scope and skipping broken tools", () => {
  assert.match(SHARED_RULES, /Practical tests: a unit test is not main-logic proof; exercise real behavior/);
  assert.match(SHARED_RULES, /Never ship mock\/demo\/placeholder logic as production/);
  assert.match(SHARED_RULES, /skip a broken tool\/skill\/agent and say why/);
  assert.match(SHARED_RULES, /Honesty: report only verified work/);
  assert.match(SHARED_RULES, /never claim success or run a retrospective permission script/);
  assert.match(SHARED_RULES, /say when you do not know/);
  assert.match(SHARED_RULES, /work inside the working dir/);
  assert.match(SHARED_RULES, /use and cite proven internet\/library logic when it fits/);
  assert.match(SHARED_ETHICS, /No branded intro\/watermark/);
});

test("ROW5_MARKETPLACE_SKILLS skill guidance searches marketplace skills, syncs or installs missing ones, and skips failing skills", () => {
  assert.match(AGENT_CAPABILITIES, /skill_catalog` action=route first/);
  assert.match(AGENT_CAPABILITIES, /action=sync the marketplace library/);
  assert.match(AGENT_CAPABILITIES, /install\/load/);
  assert.match(AGENT_CAPABILITIES, /skip a failing skill/);

  const intel = coreIntelBlock({ agentID: "tuhin", persona: "tuhin persona" });
  assert.match(intel, /Marketplace skills: search with `skill_catalog` action=route/);
  assert.match(intel, /action=sync/);
  assert.match(intel, /skip a failing skill instead of forcing it/);
});

test("ROW6_DISTINCT_PERSONAS each agent keeps its own character and switching injects the selected persona", () => {
  const tuhin = getAgentController("tuhin")!;
  const jarin = getAgentController("jarin")!;
  const tuhinPrompt = tuhin.prompt();
  const jarinPrompt = jarin.prompt();

  assert.notEqual(tuhinPrompt, jarinPrompt);
  assert.match(tuhinPrompt, /\*\*Character lock:\*\* Active agent Tuhin \(tuhin\)/);
  assert.match(jarinPrompt, /\*\*Character lock:\*\* Active agent Jarin \(jarin\)/);
  assert.match(tuhinPrompt, /AIML & Model Auditor/);
  assert.doesNotMatch(tuhinPrompt, /\*\*Role:\*\* Principal Debug & Root Cause Engineer/);
  assert.match(jarinPrompt, /Principal Debug & Root Cause Engineer/);
  assert.doesNotMatch(jarinPrompt, /\*\*Role:\*\* AIML & Model Auditor/);
  assert.match(tuhinPrompt, /\*\*Core Persona:\*\* "মডেল যেটা বলল/);

  const renderedTuhin = renderAgentPrompt(tuhin.profile);
  const renderedJarin = renderAgentPrompt(jarin.profile);
  assert.match(renderedTuhin, /<!-- zombiecoder-agent-profile:tuhin:[a-f0-9]{16} -->/);
  assert.match(renderedJarin, /<!-- zombiecoder-agent-profile:jarin:[a-f0-9]{16} -->/);
  assert.notEqual(renderedTuhin, renderedJarin);

  const roleLines = new Set(AGENT_CONTROLLERS.map((controller) => controller.profile.role));
  assert.equal(roleLines.size, AGENT_CONTROLLERS.length, "every roster agent has a distinct role");
  assert.equal(AGENT_PROFILES.length, AGENT_CONTROLLERS.length);
});
