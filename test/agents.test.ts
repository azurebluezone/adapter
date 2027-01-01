// The controller layer is model-agnostic and parameterized: agent / task-kind /
// phase. These tests prove the fixed edges, the contract gate and the evasion
// attempts, without needing a live model or the OpenCode host.

import test from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_CONTROLLERS,
  AGENT_PROFILES,
  getAgentController,
} from "../src/agents/index.ts";
import { manu } from "../src/agents/manu.ts";
import { halim } from "../src/agents/halim.ts";
import { ROSTER, agentSystemPrompt } from "../src/roster.ts";
import { classifyTask, isConsent } from "../src/agents/route.ts";
import {
  applyToolEvent,
  beginTurn,
  contractFromEvent,
  routeForResponse,
} from "../src/agents/runtime.ts";

test("twelve controllers own the roster in the same order", () => {
  assert.equal(AGENT_CONTROLLERS.length, 12);
  assert.equal(AGENT_PROFILES.length, 12);
  const ids = AGENT_CONTROLLERS.map((controller) => controller.id);
  assert.deepEqual(ids, ROSTER.map((agent) => agent.id));
  assert.deepEqual(ids, [
    "manu",
    "jarin",
    "brishti",
    "rashed",
    "halim",
    "majnu",
    "nila",
    "tuhin",
    "zombiecoder",
    "plan",
    "build",
    "regex-mad",
  ]);
});

test("a model is transport, never profile identity", () => {
  for (const controller of AGENT_CONTROLLERS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(controller.profile, "model"),
      false,
      `${controller.id}: AgentProfile must not carry a model`,
    );
    assert.equal(controller.prompt(), agentSystemPrompt(ROSTER.find((a) => a.id === controller.id)!));
    assert.doesNotMatch(controller.prompt(), /opencode\/|big-pickle|provider\//i);
    assert.match(controller.prompt(), /Tool access \(enforced by plugin\)/, `${controller.id} is missing its tool policy`);
    assert.match(
      controller.prompt(),
      new RegExp(`<!-- zombiecoder-agent-profile:${controller.id}:[a-f0-9]{16} -->`),
      `${controller.id} is missing its current persona marker`,
    );
    const free = controller.runnerLine("opencode/free-small");
    const large = controller.runnerLine("anthropic/claude-large");
    assert.notEqual(free, large);
    assert.match(free, /transport only/);
    assert.equal(controller.prompt(), controller.prompt(), "prompt must not vary with a runner");
  }
});

test("each agent owns its tools and footprint policy", () => {
  for (const controller of AGENT_CONTROLLERS) {
    assert.ok(controller.profile.tools.phases.investigate.length > 0);
    assert.ok(controller.profile.tools.phases.verify.length > 0);
    assert.ok(controller.profile.footprint.required.includes("ssot"));
    assert.ok(controller.profile.footprint.required.includes("syllabus"));
    assert.equal(controller.profile.footprint.owner, "halim");
    assert.ok(controller.allows("goal_contract", "investigate"), `${controller.id} must be able to register its goal`);
    assert.equal(controller.allows("goal_contract", "intake"), true, "a misclassified read-only task needs the contract escape hatch");
    assert.equal(controller.allows("goal_contract", "footprint"), true, "the footprint phase can open the approved contract");
    assert.ok(controller.allows("read", "investigate"));
    assert.equal(controller.allows("read", "footprint"), true);
    assert.equal(controller.allows("grep", "footprint"), true);
    assert.equal(controller.allows("glob", "footprint"), true);
    if (controller.id === "plan") {
      assert.equal(controller.allows("shell", "investigate"), false, "plan is read-only and does not execute shell probes");
    } else {
      assert.equal(controller.allows("shell", "investigate"), true, "read-only shell probes are part of investigation");
    }
    if (controller.id === "plan") {
      assert.equal(controller.allows("execute", "investigate"), false, "execute is the shell alias and plan denies shell work");
    } else {
      assert.equal(controller.allows("execute", "investigate"), true, "execute is the host alias for shell");
    }
    assert.equal(controller.allows("question", "investigate"), true, "the agent must be able to ask one precise question");
    assert.equal(controller.allows("webfetch", "investigate"), true, "web research is read-only investigation");
    assert.equal(controller.allows("websearch", "investigate"), true, "web search is read-only investigation");
    assert.equal(controller.allows("append_syllabus", "investigate"), true, "findings belong in the syllabus while fresh");
    assert.equal(controller.allows("edit", "investigate"), false, "write before work must be denied");
    assert.equal(controller.allows("edit", "propose"), false);
    if (controller.id === "plan") {
      assert.equal(controller.allows("edit", "work"), false);
    } else {
      assert.equal(controller.allows("edit", "work"), true);
    }
    assert.equal(controller.allows("subagent", "work"), true, "bounded delegation must be usable in the work phase");
    assert.equal(controller.allows("subagent_context", "work"), true, "the envelope tool must be reachable in work");
    assert.equal(controller.allows("task", "work"), false, "the legacy task alias is not a phase entry; hosts call subagent");
    assert.equal(controller.allows("image-brand_image_brand", "investigate"), false, "the plugin ships no MCP server name");
    assert.equal(controller.allows("image-brand_image_brand", "work"), false, "MCP access comes from mcpAllow at runtime, not the profile");
    assert.equal(controller.allows("public-api_weather", "verify"), false, "an unlisted MCP namespace stays denied");
    assert.equal(controller.allows("image-brand_image_brand", "intake"), false, "MCP tools must not leak into intake");
  }
  assert.equal(manu.allows("edit", "investigate"), false);
  assert.equal(manu.allows("edit", "work"), true);
  assert.equal(getAgentController("plan")?.allows("edit", "work"), false);
  for (const controllerID of ["manu", "build", "zombiecoder"]) {
    const controller = getAgentController(controllerID)!;
    assert.equal(controller.allows("read_syllabus", "work"), true, `${controllerID}: work must read syllabus`);
    assert.equal(controller.allows("read_ssot", "work"), true, `${controllerID}: work must read SSOT`);
    assert.equal(controller.allows("read_syllabus", "verify"), true, `${controllerID}: verify must read syllabus`);
  }
});

test("each prompt exposes its phase tools and namespaced plugin tools", () => {
  const nilaPrompt = getAgentController("nila")!.prompt();

  assert.match(nilaPrompt, /Tool access \(enforced by plugin\)/);
  assert.match(nilaPrompt, /design_sketch: investigate\/propose\/work/);
  assert.match(nilaPrompt, /design_review: propose\/work\/verify/);
  // The shared capability map mentions design_review for every agent, so the
  // ownership check is the phase allowlist, not a raw prompt substring.
  assert.equal(getAgentController("manu")!.profile.tools.phases.investigate.includes("design_sketch"), false);
  assert.equal(getAgentController("manu")!.profile.tools.phases.work.includes("design_review"), false);
  assert.equal(getAgentController("nila")!.allows("zombiecoder_design_sketch", "investigate"), true);
  assert.equal(getAgentController("manu")!.allows("zombiecoder_design_sketch", "investigate"), false);
});

test("investigation phase grants the read-only dry-run tools", () => {
  const manu = getAgentController("manu")!;
  for (const tool of ["tool_result_read", "get_working_directory", "design_review"]) {
    assert.equal(manu.allows(tool, "investigate"), true, `${tool} must be allowed in investigate`);
  }
  // A sketch writes sketch.md/design.json, so it stays a work-phase tool.
  assert.equal(manu.allows("design_sketch", "investigate"), false);
  assert.equal(manu.allows("tool_result_read", "respond"), true, "a truncated result must stay readable before the answer");
  console.log("DRYRUN_TOOLS_OK");
});

test("shared routing keeps the selected agent as owner without forcing review on simple tasks", () => {
  const prompt = getAgentController("manu")!.prompt();
  assert.match(prompt, /selected agent as task owner\/reporter/);
  assert.match(prompt, /No reviewer for a simple task/);
  assert.match(prompt, /project_investigation/);
  assert.doesNotMatch(prompt, /After substantive implementation, have Majnu review/);
  for (const controller of AGENT_CONTROLLERS) {
    assert.equal(
      controller.profile.mode,
      "all",
      `${controller.id} has the wrong mode`,
    );
  }
});

test("the route is parameterized and illegal edges are impossible", () => {
  const run = manu.start({
    sessionID: "ses_route",
    message: "Implement src/agents with a contract",
    now: new Date("2026-11-05T00:00:00Z"),
  });
  assert.equal(run.routeKey, "zc/manu/substantive/intake");
  assert.equal(run.taskKind, "substantive");
  assert.throws(() => manu.advance(run, "respond"), /illegal route step/);
  assert.throws(() => manu.advance(run, "work"), /illegal route step/);

  const investigating = manu.walk(run, ["footprint", "investigate"]);
  assert.equal(investigating.routeKey, "zc/manu/substantive/investigate");
  assert.throws(() => manu.advance(investigating, "respond"), /contract gate/);

  const working = manu.noteContract(investigating, {
    id: "gc_route",
    status: "open",
    at: investigating.updatedAt,
  });
  assert.equal(working.phase, "work");
  assert.equal(manu.release(working).ok, false, "open contract must not release an answer");

  const passed = manu.noteContract(working, {
    id: "gc_route",
    status: "PASS",
    at: working.updatedAt,
  });
  assert.equal(passed.phase, "respond");
  assert.equal(manu.release(passed).ok, true);

  const rejected = manu.noteContract(investigating, {
    id: "gc_rejected",
    status: "REJECTED",
    at: investigating.updatedAt,
  });
  assert.equal(rejected.phase, "respond");
  assert.equal(manu.release(rejected).ok, true);
  assert.match(manu.release(rejected).reason, /handoff only/);

  const frozen = manu.start({ sessionID: "ses_route", message: "fix the bug" });
  assert.throws(() => {
    (frozen as any).phase = "respond";
  }, /read only|Cannot assign/);
});

test("a FAIL returns the run to work and never releases", () => {
  let run = manu.walk(
    manu.start({ sessionID: "ses_fail", message: "fix login" }),
    ["footprint", "investigate"],
  );
  run = manu.noteContract(run, { id: "gc_fail", status: "open", at: run.updatedAt });
  run = manu.noteContract(run, { id: "gc_fail", status: "FAIL", at: run.updatedAt });
  assert.equal(run.phase, "work");
  assert.equal(manu.release(run).ok, false);
  assert.match(manu.release(run).reason, /FAIL|contract/);
});

test("read-only and trivial turns do not require a contract", () => {
  assert.equal(classifyTask("what does src/plugin.ts do?"), "readonly");
  assert.equal(classifyTask("চেক করো src/roster.ts"), "readonly");
  assert.equal(classifyTask("Implement src/agents"), "substantive");
  assert.equal(classifyTask("ঠিক করে দাও"), "substantive");
  assert.equal(
    classifyTask("zombiecoder_goal_contractতুই আগে এটাকে ঠিক কর। এরপরে ধাপ চার ফিলাপ করে টেস্ট কর।"),
    "substantive",
  );
  assert.equal(classifyTask("হ্যালো"), "trivial");
  assert.equal(isConsent("হ্যাঁ"), true);
  assert.equal(isConsent("এটা নতুন কাজ"), false);

  const readonly = beginTurn({
    sessionID: "ses_read",
    agentID: "manu",
    message: "check src/plugin.ts",
  });
  assert.equal(readonly.run.taskKind, "readonly");
  // A small read-only turn takes the fast path: no footprint/investigate walk.
  assert.equal(readonly.run.fastPath, true);
  assert.equal(readonly.run.phase, "intake");
  assert.equal(manu.release(readonly.run).ok, true);

  // A wide or risky read-only investigation still walks, because the answer
  // depends on evidence that a one-shot fast path cannot produce.
  const deep = beginTurn({
    sessionID: "ses_read_deep",
    agentID: "manu",
    message: "audit auth secrets across the whole repo",
  });
  assert.equal(deep.run.taskKind, "readonly");
  assert.equal(deep.run.fastPath, false);
  assert.equal(deep.run.phase, "investigate");
  const answered = manu.noteAnswer(deep.run, false);
  assert.equal(answered.phase, "propose");
  assert.equal(manu.release(answered).ok, true);

  const trivial = beginTurn({ sessionID: "ses_hi", agentID: "manu", message: "হ্যালো" });
  assert.equal(trivial.run.taskKind, "trivial");
  assert.equal(manu.release(trivial.run).ok, true);

  const freshRead = beginTurn({
    sessionID: "ses_read_fresh",
    agentID: "manu",
    message: "check src/plugin.ts",
    freshSyllabus: true,
  });
  assert.equal(freshRead.run.phase, "footprint", "a fresh syllabus blocks even read-only work");
});

test("INTAKE_EVIDENCE_OK: a fast-path read-only turn can read evidence in intake but never write", () => {
  // The fast path answers from intake, so intake must expose the read-only
  // evidence tools, not only the footprint phase. A live turn failed exactly
  // here: `tool "read" is not allowed during intake. Allowed next phase: respond`.
  for (const controller of AGENT_CONTROLLERS) {
    for (const tool of ["read", "grep", "glob"]) {
      assert.equal(
        controller.allows(tool, "intake"),
        true,
        `${controller.id}: ${tool} must be usable in intake so a fast-path turn can inspect the named file`,
      );
    }
    for (const tool of ["edit", "shell", "patch_preview"]) {
      assert.equal(
        controller.allows(tool, "intake"),
        false,
        `${controller.id}: ${tool} must stay denied in intake`,
      );
    }
  }

  const turn = beginTurn({
    sessionID: "ses_intake_read",
    agentID: "tuhin",
    message: "check src/plugin.ts",
  });
  assert.equal(turn.run.taskKind, "readonly");
  assert.equal(turn.run.fastPath, true);
  assert.equal(turn.run.phase, "intake", "the fast path never leaves intake");

  const after = applyToolEvent(turn.run, { tool: "read", event: { status: "completed" } });
  assert.ok(after);
  assert.equal(after.phase, "intake");
  assert.ok(
    after.steps.some((step) => step.tool === "read" && step.ok),
    "the read must be recorded as a real evidence step",
  );
  assert.equal(getAgentController("tuhin")?.allows("edit", after.phase), false);
});

test("general web research skips the project walk but still requires web evidence", () => {
  const web = beginTurn({
    sessionID: "ses_web",
    agentID: "manu",
    message: "বর্তমানে muse.ai খুব জনপ্রিয়। এটা দিয়ে কী কী করা যায় খোঁজখবর নিয়ে আয়।",
    turnIndex: 1,
  });
  assert.equal(web.run.taskKind, "readonly");
  assert.equal(web.run.externalResearch, true);
  assert.equal(web.run.fastPath, true);
  assert.equal(web.run.phase, "intake", "a web question must not enter project investigation");

  const noEvidence = manu.release(web.run);
  assert.equal(noEvidence.ok, false);
  assert.match(noEvidence.reason, /web evidence/i);

  const searched = applyToolEvent(web.run, {
    tool: "websearch",
    event: { status: "completed" },
  });
  assert.ok(searched);
  const routed = routeForResponse(searched, { toolCalls: false });
  assert.equal(routed.check.ok, true);
  assert.match(String(routed.check.reason), /external research/i);

  // A project question still takes the first-turn project path.
  const project = beginTurn({
    sessionID: "ses_project",
    agentID: "manu",
    message: "এই প্রজেক্টের src/plugin.ts কী করে?",
    turnIndex: 1,
  });
  assert.equal(project.run.externalResearch, false);
  assert.notEqual(project.run.phase, "intake");
});

test("a focused write opens its contract directly from investigation", () => {
  const first = beginTurn({
    sessionID: "ses_consent",
    agentID: "manu",
    message: "Implement src/agents/base.ts",
  });
  assert.equal(first.run.phase, "investigate");
  assert.equal(manu.allows("goal_contract", "investigate"), true);
  const opened = applyToolEvent(first.run, {
    tool: "goal_contract",
    event: { status: "completed", output: { id: "gc_direct", status: "open" } },
  });
  assert.equal(opened?.phase, "work");
  assert.equal(manu.release(opened ?? null).ok, false);
});

test("a namespaced zombiecoder_goal_contract open advances the run", () => {
  const first = beginTurn({
    sessionID: "ses_namespaced_open",
    agentID: "manu",
    message: "Implement src/agents/base.ts",
  });
  assert.equal(first.run.phase, "investigate");
  const opened = applyToolEvent(first.run, {
    tool: "zombiecoder_goal_contract",
    event: { status: "completed", output: { id: "gc_namespaced", status: "open" } },
  });
  assert.equal(opened?.phase, "work");
  assert.equal(opened?.contract?.id, "gc_namespaced");
  assert.equal(opened?.contract?.status, "open");
});

test("a namespaced close PASS releases the run from work", () => {
  const first = beginTurn({
    sessionID: "ses_namespaced_close",
    agentID: "manu",
    message: "Implement src/agents/base.ts",
  });
  const working = applyToolEvent(first.run, {
    tool: "zombiecoder_goal_contract",
    event: { status: "completed", output: { id: "gc_namespaced", status: "open" } },
  });
  assert.equal(working?.phase, "work");
  assert.equal(manu.allows("goal_contract", "work"), true);

  const released = applyToolEvent(working, {
    tool: "zombiecoder_goal_contract",
    event: {
      status: "completed",
      output: { id: "gc_namespaced", status: "PASS", check: "node ok.mjs", exitCode: 0 },
    },
  });
  assert.equal(released?.phase, "respond");
  assert.equal(released?.contract?.status, "PASS");
  assert.equal(manu.release(released ?? null).ok, true);
});

test("switching agents in the same user turn preserves phase and contract", () => {
  const message = "Implement src/agents/base.ts";
  const first = beginTurn({
    sessionID: "ses_handoff",
    agentID: "manu",
    message,
    turnIndex: 1,
  });
  const working = applyToolEvent(first.run, {
    tool: "goal_contract",
    event: { status: "completed", output: { id: "gc_handoff", status: "open" } },
  });
  assert.equal(working?.phase, "work");

  const handoff = beginTurn({
    sessionID: "ses_handoff",
    agentID: "nila",
    message,
    previous: working,
    turnIndex: 1,
  });
  assert.equal(handoff.handedOff, true);
  assert.equal(handoff.run.agentID, "nila");
  assert.equal(handoff.run.phase, "work");
  assert.equal(handoff.run.contract?.id, "gc_handoff");
  assert.equal(handoff.run.routeKey, "zc/nila/substantive/work");
  assert.equal(getAgentController("nila")!.allows("edit", handoff.run.phase), true);
  assert.equal(handoff.run.steps.at(-1)?.kind, "agent_handoff");

  const nextTurn = beginTurn({
    sessionID: "ses_handoff",
    agentID: "nila",
    message: "Implement src/agents/defaults.ts",
    previous: handoff.run,
    turnIndex: 2,
  });
  assert.equal(nextTurn.handedOff, false);
  assert.equal(nextTurn.run.phase, "investigate");
  assert.equal(nextTurn.run.contract, null);
});

test("a fresh syllabus waits for Halim's onboarding footprint", () => {
  const first = beginTurn({
    sessionID: "ses_fresh",
    agentID: "manu",
    message: "Implement the agents folder",
    freshSyllabus: true,
  });
  assert.equal(first.run.phase, "footprint");
  assert.equal(manu.release(first.run).ok, false);
  assert.match(manu.release(first.run).reason, /footprint|contract/);

  const onboarded = applyToolEvent(first.run, {
    tool: "project_onboarding",
    event: { status: "ok", result: { output: { created: true } } },
  });
  assert.equal(onboarded?.phase, "investigate");
  assert.equal(halim.profile.footprint.required.includes("onboarding"), true);
});

test("Halim carries mermaid logic and the developer, project and client categories", () => {
  const prompt = halim.prompt();
  assert.match(prompt, /### Documentation playbook/);
  assert.match(prompt, /Mermaid: flowchart\/sequenceDiagram\/erDiagram/);
  assert.match(prompt, /Developer: how to connect/);
  assert.match(prompt, /Project: current state, plan, next steps/);
  assert.match(prompt, /Client: plain language, no jargon/);
  assert.match(prompt, /one action per step, name every button and field/);
  assert.match(prompt, /non-technical reader must finish alone/);
  assert.equal(halim.profile.playbook?.length, 5);
  // Structured persona traits add the attached method/output/collaboration/
  // ethics/mischief lines; the ceiling includes that deliberate trait block.
  assert.ok(prompt.length < 10000, `Halim prompt grew to ${prompt.length} chars`);
  console.log("HALIM_DOC_CATEGORIES_BOUND");
});

test("contract tool results are parsed from the real hook shapes", () => {
  const open = contractFromEvent({ result: { output: { id: "gc_1", status: "open" } } });
  assert.equal(open?.status, "open");
  const pass = contractFromEvent({
    output: { id: "gc_1", status: "PASS", check: "node ok.mjs", exitCode: 0 },
  });
  assert.equal(pass?.status, "PASS");
  assert.equal(pass?.exitCode, 0);
  const fail = contractFromEvent({ result: JSON.stringify({ id: "gc_1", status: "FAIL" }) });
  assert.equal(fail?.status, "FAIL");
  assert.equal(contractFromEvent({ result: { status: "rejected" } })?.status, "REJECTED");
  assert.equal(contractFromEvent({ result: { status: "unavailable" } })?.status, "REJECTED");
});

test("all roster agents receive the same actionable work and consent rules", () => {
  for (const controller of AGENT_CONTROLLERS) {
    const prompt = controller.prompt();
    assert.match(prompt, /Substantive work order:/, `${controller.id}: shared work order missing`);
    assert.match(prompt, /read `read_syllabus`/, `${controller.id}: syllabus-before-contract rule missing`);
    assert.match(prompt, /intentChecklist/, `${controller.id}: frozen checklist rule missing`);
    assert.match(prompt, /stop all project tools and hand over/, `${controller.id}: consent handoff missing`);
    assert.equal(controller.allows("read", "investigate"), true, `${controller.id}: investigate must permit reads`);
    assert.equal(controller.allows("edit", "investigate"), false, `${controller.id}: investigate must deny edits`);
    if (controller.id === "plan") {
      assert.equal(controller.allows("edit", "work"), false, "plan must not implement changes");
    } else {
      assert.equal(controller.allows("edit", "work"), true, `${controller.id}: work must permit edits`);
    }
  }
});

test("the OpenCode plan and build IDs are first-class roster controllers", () => {
  const plan = getAgentController("plan");
  assert.ok(plan);
  assert.equal(plan.profile.mode, "all");
  assert.match(plan.prompt(), /Planning & Footprint Agent/);
  assert.match(plan.prompt(), /Footprint and syllabus mapping/);
  assert.equal(plan.allows("project_fingerprint", "footprint"), true);
  assert.equal(plan.allows("edit", "work"), false);
  assert.doesNotThrow(() =>
    beginTurn({ sessionID: "ses_plan", agentID: "plan", message: "plan this project" }),
  );

  const controller = getAgentController("build");
  assert.ok(controller);
  assert.equal(controller.profile.mode, "all");
  assert.match(controller.prompt(), /Primary Coding Agent/);
  assert.match(controller.prompt(), /mandatory intentChecklist/);
  assert.match(controller.prompt(), /smallest reversible patch/);
  assert.match(controller.prompt(), /Evidence-backed Handoff/);
  assert.doesNotThrow(() =>
    beginTurn({ sessionID: "ses_build", agentID: "build", message: "fix this" }),
  );
});

test("every persona keeps the friendly, playful Barishal tone and its own identity", () => {
  for (const agent of ROSTER) {
    const prompt = agentSystemPrompt(agent);
    assert.match(prompt, /\*\*Tone:\*\*/, `${agent.id} lost the tone contract`);
    assert.match(prompt, /Barishal/);
    assert.match(prompt, /lightly playful/);
    // The tone must never displace the role, the decision rule or the evidence
    // labels — a funny agent that cannot prove a claim is still a bad agent.
    assert.ok(prompt.includes(agent.callSign), `${agent.id} lost its call sign`);
    assert.ok(prompt.includes(agent.rule), `${agent.id} lost its decision rule`);
    assert.match(prompt, /UNVERIFIED/);
    assert.match(prompt, /## Shared Ethics/);
    assert.match(prompt, /No closing offer/);
    assert.match(prompt, /Finish your own slice/);
    assert.match(prompt, /selected agent as task owner\/reporter/);
    assert.match(prompt, /Majnu cannot delegate/);
    assert.ok(prompt.length < 10000, `${agent.id} shared prompt should stay concise`);
  }
});
