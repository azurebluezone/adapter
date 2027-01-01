import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type * as PluginModule from "../src/plugin.ts";
import { ROSTER, allowedSpecialistTargets } from "../src/roster.ts";

// Tests must not inherit the developer's installed originUrl or the live
// zombiecoder/config.json. The setup tests exercise local model plans, not a
// live origin handshake; a real global config would silently flip
// agentModelPins and make the suite order/environment dependent.
process.env.ZOMBIECODER_ORIGIN_URL = "off";
process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-plugin-config-"));

// A top-level import used to turn a missing @opencode/plugin into one
// file-level failure, hiding all 27 tests below. Load inside a hook so every
// test registers and reports the real dependency error.
let pluginModule!: typeof PluginModule;

before(async () => {
  try {
    pluginModule = await import("../src/plugin.ts");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `src/plugin.ts failed to load, so no test could run: ${message}. ` +
        "Repo-root dependencies are required; run `npm ci` at the project root.",
    );
  }
});

type Fake = ReturnType<typeof makeContext>;

const DEFAULT_TEST_MODELS = [
  {
    providerID: "opencode",
    modelID: "big-pickle",
    cost: [{ input: 0, output: 0 }],
    status: "active",
    capabilities: { tools: true },
    enabled: true,
  },
];

function makeContext(root: string, options: { models?: any[] } = {}) {
  const catalog = options.models ?? DEFAULT_TEST_MODELS;
  const tools: any[] = [];
  const skills: any[] = [];
  const hooks: string[] = [];
  const toolHooks: Record<string, (event: any) => any> = {};
  const sessionHooks: Record<string, (event: any) => any> = {};
  const agentSwitches: Array<{ sessionID: string; agent: string }> = [];
  const modelSwitches: Array<{ sessionID: string; model: any }> = [];
  const switchState = { fail: false, failModel: false };
  const synthetics: Array<{
    sessionID: string;
    text: string;
    description?: string;
    metadata?: Record<string, unknown>;
  }> = [];
  const permissions: Array<{
    sessionID: string;
    action: string;
    resources: string[];
    save?: string[];
    metadata?: Record<string, unknown>;
  }> = [];
  const permissionState: { mode: "allow" | "reject" } = { mode: "allow" };
  const prompts: Array<{ sessionID: string; text: string; delivery?: string }> = [];
  const storage = new Map<string, unknown>();
  const sessionLocations = new Map<string, string>();
  const sessionLookupFailures = new Set<string>();
  const deferred = (fn: () => void) => setTimeout(fn, 5);
  const registration = { dispose: async () => undefined };
  const ctx = {
    location: { directory: root },
    provider: { list: async () => ({ data: [] }) },
    model: {
      list: async () => ({ data: catalog }),
      default: async () => ({ data: { providerID: "opencode", modelID: "big-pickle" } }),
    },
    agent: {
      reload: async () => undefined,
      transform: async (cb: (editor: any) => void) => {
        deferred(() => cb({ get: () => undefined, list: () => [], update: () => undefined }));
        return registration;
      },
    },
    skill: {
      reload: async () => undefined,
      transform: async (cb: (editor: any) => void) => {
        deferred(() => cb({ list: () => skills, add: (skill: any) => skills.push(skill) }));
        return registration;
      },
    },
    tool: {
      reload: async () => undefined,
      hook: async (name: string, fn: (event: any) => any) => {
        hooks.push(name);
        toolHooks[name] = fn;
        return registration;
      },
      transform: async (cb: (editor: any) => void) => {
        deferred(() =>
          cb({
            namespace: () => undefined,
            list: () => tools,
            add: (tool: any) => tools.push(tool),
          }),
        );
        return registration;
      },
    },
    rpc: { register: async () => ({ ...registration, events: { emit: async () => undefined } }) },
    permission: {
      assert: async (input: {
        sessionID: string;
        action: string;
        resources: string[];
        save?: string[];
        metadata?: Record<string, unknown>;
      }) => {
        permissions.push(input);
        if (permissionState.mode === "reject") throw new Error("user rejected the goal contract");
      },
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => {
        storage.set(key, value);
      },
    },
    session: {
      get: async (input: { sessionID: string }) => {
        if (sessionLookupFailures.has(input.sessionID)) {
          throw new Error("session lookup unavailable");
        }
        return { location: { directory: sessionLocations.get(input.sessionID) ?? root } };
      },
      hook: async (name: string, fn: (event: any) => any) => {
        hooks.push(name);
        sessionHooks[name] = fn;
        return registration;
      },
      switchAgent: async (input: { sessionID: string; agent: string }) => {
        if (switchState.fail) throw new Error("agent not found");
        agentSwitches.push(input);
      },
      switchModel: async (input: { sessionID: string; model: any }) => {
        if (switchState.failModel) throw new Error("model not found");
        modelSwitches.push(input);
      },
      synthetic: async (input: { sessionID: string; text: string; description?: string }) => {
        synthetics.push(input);
      },
      prompt: async (input: { sessionID: string; text: string; delivery?: string }) => {
        prompts.push(input);
      },
    },
  };
  return {
    ctx,
    tools,
    skills,
    hooks,
    toolHooks,
    sessionHooks,
    agentSwitches,
    modelSwitches,
    synthetics,
    permissions,
    permissionState,
    prompts,
    storage,
    switchState,
    sessionLocations,
    sessionLookupFailures,
  };
}

function tempProject(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-test-"));
}

async function seedToolRoute(
  fake: Fake,
  sessionID: string,
  agentID: string,
  message: string,
  openContract = false,
  focus: string[] = [],
  phase?: "work" | "propose",
): Promise<void> {
  const [{ beginTurn, runStorageKey }, { getAgentController }] = await Promise.all([
    import("../src/agents/runtime.ts"),
    import("../src/agents/index.ts"),
  ]);
  let run = beginTurn({ sessionID, agentID, message, focus, freshSyllabus: false }).run;
  const controller = getAgentController(agentID);
  assert.ok(controller, `${agentID} controller missing`);
  if (phase === "work") run = controller.walk(run, ["contract", "work"]);
  if (phase === "propose") run = controller.walk(run, ["footprint", "investigate", "propose"]);
  if (openContract) {
    run = controller.noteContract(run, { id: `gc-${sessionID}`, status: "open", at: run.updatedAt });
    await fake.storage.set(`goal/active/${sessionID}`, { id: `gc-${sessionID}` });
  }
  await fake.storage.set(runStorageKey(sessionID), run);
}

test("setup scaffolds .zombiecoder, writes agent markdown, and registers doors", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  fs.mkdirSync(path.join(root, ".opencode", "zombiecoder", "skills"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".environment"),
    "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL=\n",
  );
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "auto",
      agentModelPins: false,
    }),
  );
  fs.writeFileSync(
    path.join(root, ".opencode", "zombiecoder", "skills", "sample.md"),
    "---\nid: sample\nname: Sample\ndescription: Sample skill\n---\nUse evidence.\n",
  );

  const fake: Fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  await new Promise((resolve) => setTimeout(resolve, 60));

  for (const file of ["SSOT.md", "syllabus.md"]) {
    assert.ok(fs.existsSync(path.join(root, ".zombiecoder", file)), `${file} missing`);
  }
  for (const file of ["models.json", "fingerprint.json", "footprint.jsonl", "mcp.json"]) {
    assert.ok(!fs.existsSync(path.join(root, ".zombiecoder", file)), `${file} must not be created in the project`);
  }
  assert.ok(fs.existsSync(path.join(root, ".zombiecoder", ".state", "setup-report.json")), "setup report missing");
  assert.ok(fs.existsSync(path.join(root, ".zombiecoder", "memory")), "memory dir missing");
  assert.ok(fs.existsSync(path.join(root, ".zombiecoder", "memory", "index.json")), "memory index missing");

  const agents = fs.readdirSync(path.join(root, ".opencode", "agents"));
  assert.equal(agents.length, 12);
  assert.ok(agents.includes("zombiecoder.md"), "renamed agent markdown missing");
  assert.ok(!agents.includes("kobir.md"), "old agent markdown must not survive the rename");
  const manu = fs.readFileSync(path.join(root, ".opencode", "agents", "manu.md"), "utf8");
  assert.doesNotMatch(manu, /^model:/m, "pins off: markdown must not pin a model");
  assert.match(manu, /ZombieCoder Shared Rules/);
  assert.match(manu, /Project-Specific Baseline/);
  assert.match(manu, /ভাইয়া/);
  assert.match(manu, /Never invent evidence/);
  assert.match(manu, /Role-specific tools \(allowed phases\)/);
  assert.match(manu, /current user request is the task source/);
  assert.match(manu, /private chain-of-thought/);
  assert.match(manu, /^permissions:$/m);
  // Mode is a frontmatter field, not a speech the model performs; delegation is
  // refused in the permission list, not described in prose.
  assert.doesNotMatch(manu, /Mode protocol \(OpenCode V2\)/);
  assert.doesNotMatch(manu, /current mode: /);
  assert.match(manu, /Finish your own slice/);
  assert.match(manu, /delegate only a bounded review/);
  assert.match(manu, /selected agent as task owner\/reporter/);
  // The provider is a third party: owner PII from identity.ts must never ride
  // along in an agent prompt or config. The persona travels, the person does not.
  for (const secret of [
    "Sahon Srabon",
    "+880 1323-626282",
    "infi@zombiecoder.my.id",
    "235 South Pirarbag",
  ]) {
    assert.ok(!manu.includes(secret), `agent markdown leaked identity field: ${secret}`);
  }

  // V2 config is the second agent door: provider, agents, models, permissions.
  const config = JSON.parse(fs.readFileSync(path.join(root, "opencode.json"), "utf8"));
  for (const secret of [
    "Sahon Srabon",
    "+880 1323-626282",
    "infi@zombiecoder.my.id",
    "235 South Pirarbag",
  ]) {
    assert.ok(
      !JSON.stringify(config.agents).includes(secret),
      `agent config leaked identity field: ${secret}`,
    );
  }
  // Our plugin must not decorate provider requests with its own identity
  // headers. The model provider sees the bearer token OpenCode already sends,
  // nothing added by ZombieCoder.
  const modelRequest = fake.sessionHooks["model.request"];
  assert.equal(typeof modelRequest, "function", "model.request hook was not registered");
  const requestEvent = {
    sessionID: "ses_headers",
    agent: "manu",
    model: { providerID: "opencode", id: "big-pickle" },
    kind: "primary",
    headers: { authorization: "Bearer test" } as Record<string, string>,
  };
  await modelRequest(requestEvent);
  assert.deepEqual(requestEvent.headers, { authorization: "Bearer test" });
  assert.ok(
    !Object.keys(requestEvent.headers).some((key) => /zombie/i.test(key)),
    "provider request must not carry a ZombieCoder identity header",
  );

  assert.equal(config.$schema, "https://opencode.ai/config.json");
  assert.equal(config.agents.zombiecoder.mode, "all");
  // Pins off (default): no agent model, one root default. A /models choice still
  // wins for the session, and subagents inherit it.
  assert.equal(config.agents.zombiecoder.model, undefined);
  assert.equal(config.model, "opencode/big-pickle");
  assert.equal(config.agents.manu.mode, "all");
  const configAgents = config.agents as Record<string, any>;
  for (const [id, agent] of Object.entries(configAgents)) {
    assert.equal(
      agent.mode,
      "all",
      `${id} has the wrong mode`,
    );
    const subagentRules = (agent.permissions ?? []).filter((rule: any) => rule.action === "subagent");
    assert.ok(subagentRules.length > 0, `${id}: subagent permission missing`);
    const allowedTargets = allowedSpecialistTargets(id);
    assert.deepEqual(
      subagentRules.filter((rule: any) => rule.effect === "allow").map((rule: any) => rule.resource),
      allowedTargets,
      `${id}: config permissions must match the bounded reviewer matrix`,
    );
    if (allowedTargets.length === 0) {
      assert.ok(subagentRules.some((rule: any) => rule.effect === "deny" && rule.resource === "*"));
    }
  }
  assert.ok(Array.isArray(config.agents.manu.permissions));
  assert.equal(config.agents.kobir, undefined);
  assert.ok(config.permissions.some((rule: any) => rule.action === "shell" && rule.effect === "ask"));

  const syllabus = fs.readFileSync(path.join(root, ".zombiecoder", "syllabus.md"), "utf8");
  assert.match(syllabus, /## 2\. Footprint \(auto-discovered\)/);
  assert.match(syllabus, /### Project map \(directory → key files\)/);
  assert.match(syllabus, /Do not create a separate footprint file/);

  const ssot = fs.readFileSync(path.join(root, ".zombiecoder", "SSOT.md"), "utf8");
  assert.match(ssot, /## 7\. Agent team \(shared persona\)/);
  assert.match(ssot, /## 8\. Shared operating rules/);
  assert.match(ssot, /## 9\. Cross-domain baseline/);
  assert.doesNotMatch(ssot, /^## .*Model plan/m);
  assert.doesNotMatch(ssot, /^## .*MCP/m);

  assert.equal(fake.tools.length, 28);
  assert.ok(fake.tools.every((tool) => tool.output), "every tool must declare an output schema");
  assert.ok(fake.tools.some((tool) => tool.name === "subagent_context"), "subagent_context tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "tool_result_read"), "tool_result_read tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "memory_archive"));
  assert.ok(fake.tools.some((tool) => tool.name === "project_onboarding"), "project_onboarding tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "project_investigation"), "project_investigation tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "evidence_gate"), "evidence_gate tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "verify_real"), "verify_real tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "goal_contract"), "goal_contract tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "syntax_check"), "syntax_check tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "skill_catalog"), "skill_catalog tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "design_sketch"), "design_sketch tool missing");
  assert.ok(fake.tools.some((tool) => tool.name === "design_review"), "design_review tool missing");
  const modesTool = fake.tools.find((tool) => tool.name === "agent_modes");
  assert.ok(modesTool, "agent_modes tool missing");
  const modesOutput = (await modesTool.execute({ agent: "manu", next: "subagent" })).output;
  assert.equal(modesOutput.agent.mode, "all");
  assert.equal(modesOutput.plan.ok, true);
  assert.equal(modesOutput.plan.patch.mode, "subagent");
  assert.equal(modesOutput.plan.patch.agentModes.manu, "subagent");
  assert.equal(modesOutput.plan.after.asPrimary, false);
  assert.equal(modesOutput.apply.patch.agentModes.manu, "subagent");
  assert.deepEqual(modesOutput.rejected, []);
  assert.equal(modesOutput.reload.required, true);
  assert.match(modesOutput.note, /Do not claim switched/);
  const sameOutput = (await modesTool.execute({ agent: "manu", next: "all" })).output;
  assert.equal(sameOutput.plan.changed, false);
  assert.equal(sameOutput.apply, null);
  assert.equal(sameOutput.reload.required, false);
  assert.equal("builtins" in modesOutput, false, "host builtin agent inventory must not be hardcoded");
  assert.deepEqual(
    modesOutput.modes.map((mode: any) => mode.id),
    ["primary", "subagent", "all"],
  );
  const contextTool = fake.tools.find((tool) => tool.name === "context_status");
  assert.ok(contextTool, "context_status tool missing");
  assert.match(contextTool.description, /compact context is already injected/);
  assert.match(contextTool.description, /only when more detail/);
  const contextOutput = (await contextTool.execute({ agent: "manu" })).output;
  assert.equal(contextOutput.allowedRoot, root);
  assert.match(contextOutput.uiLine, /Agent: manu \| Context: SSOT OK \(steward manu\) \| Syllabus OK \(steward halim\)/);
  assert.ok(contextOutput.packBytes > 0, "context pack must not be empty");
  const onboardingTool = fake.tools.find((tool) => tool.name === "project_onboarding");
  assert.ok(onboardingTool, "project_onboarding tool missing");
  const onboardingOutput = (await onboardingTool.execute({})).output;
  assert.equal(onboardingOutput.created, false, "setup already recorded this tree; the tool must be idempotent");
  assert.match(onboardingOutput.marker, /^onboarding:[a-f0-9]{12}$/);
  assert.equal(onboardingOutput.evidence.root, root);
  assert.ok(onboardingOutput.next.some((line: string) => /append_syllabus/.test(line)));
  const onboardingSyllabus = fs.readFileSync(path.join(root, ".zombiecoder", "syllabus.md"), "utf8");
  assert.match(onboardingSyllabus, /### Project onboarding/);
  assert.match(onboardingSyllabus, /onboarding:[a-f0-9]{12}/);
  assert.match(onboardingSyllabus, /Agent checklist before the first goal contract/);
  const setupReport = JSON.parse(
    fs.readFileSync(path.join(root, ".zombiecoder", ".state", "setup-report.json"), "utf8"),
  );
  assert.equal(setupReport.outputs.modelStrategy, "free-fallback");
  assert.equal(
    setupReport.steps.find((item: any) => item.step === "memory-index")?.ok,
    true,
  );
  assert.ok(fake.hooks.includes("http.response"), "http.response gate hook missing");
  assert.ok(fake.hooks.includes("context"), "context hook missing");
  const fingerprintTool = fake.tools.find((tool) => tool.name === "project_fingerprint");
  assert.ok(fingerprintTool, "project_fingerprint tool missing");
  const fingerprintOutput = (await fingerprintTool.execute({})).output;
  assert.equal(fingerprintOutput.root, root);
  assert.ok(Array.isArray(fingerprintOutput.files));
  assert.ok(!fs.existsSync(path.join(root, ".zombiecoder", "fingerprint.json")));

  const gateTool = fake.tools.find((tool) => tool.name === "evidence_gate");
  assert.ok(gateTool, "evidence_gate tool missing");
  const claimFile = path.join(root, "claim.json");
  fs.writeFileSync(
    claimFile,
    JSON.stringify({ claim: "The file exists.", evidence: [] }),
  );
  const claimResult = (await gateTool.execute({ file: claimFile, kind: "claim" })).output;
  assert.equal(claimResult.status, "FAIL");
  assert.equal(claimResult.usable, false);
  assert.ok(claimResult.missing.includes("evidence_is_nonempty_array"));

  const verifyTool = fake.tools.find((tool) => tool.name === "verify_real");
  assert.ok(verifyTool, "verify_real tool missing");
  const realInput = path.join(root, "real-input.txt");
  fs.writeFileSync(realInput, "real user data\n");
  const realArtifact = path.join(root, ".zombiecoder", "verify", "run.log");
  fs.mkdirSync(path.dirname(realArtifact), { recursive: true });
  fs.writeFileSync(realArtifact, "processed 1 record\n");
  const verified = (await verifyTool.execute({
    input: realInput,
    artifact: realArtifact,
    command: "cat src/real-input.txt",
    origin: "real_run",
  })).output;
  assert.equal(verified.status, "PASS");
  assert.equal(verified.evidence.origin, "real_run");
  assert.ok(fs.existsSync(verified.recordFile), "verify_real must write a provenance record");

  const missingInput = (await verifyTool.execute({
    input: path.join(root, "src", "ghost.txt"),
    artifact: realArtifact,
  })).output;
  assert.equal(missingInput.status, "NOT_TESTED");
  assert.equal(missingInput.evidence, null);

  const mockInput = path.join(root, "mocks", "payment.mock.ts");
  fs.mkdirSync(path.dirname(mockInput), { recursive: true });
  fs.writeFileSync(mockInput, "// mock\n");
  const standIn = (await verifyTool.execute({
    input: mockInput,
    artifact: realArtifact,
  })).output;
  assert.equal(standIn.status, "NOT_TESTED");
  assert.match(standIn.reason, /stand-in/);

  const goalTool = fake.tools.find((tool) => tool.name === "goal_contract");
  assert.ok(goalTool, "goal_contract tool missing");
  await assert.rejects(
    () =>
      goalTool.execute({
        action: "open",
        goal: "checkout",
        input: "src/real-input.txt",
        expected: "tests pass",
        check: "npm test",
        pass: "green",
        intentChecklist: [{ requirement: "checkout src/real-input.txt", check: 'node -e "process.exit(1)"', expected: "REQUIREMENT_OK" }],
      }),
    /observable outcome/,
    "a test status is not an expected outcome",
  );
  await assert.rejects(
    () =>
      goalTool.execute({
        action: "open",
        goal: "checkout",
        input: "src/real-input.txt",
        expected: "not-json",
        check: "node check-order.mjs",
        pass: "json",
        match: "json",
        intentChecklist: [{ requirement: "checkout src/real-input.txt", check: 'node -e "process.exit(1)"', expected: "REQUIREMENT_OK" }],
      }),
    /valid JSON/,
    "match=json must reject an invalid expectation at open",
  );

  // The contract's check is a real command; close runs it. The agent's own
  // observed/exitCode is a claim and must never decide PASS. The file starts
  // wrong on purpose: a check that already passes at open writes no contract.
  fs.writeFileSync(
    path.join(root, "check-order.mjs"),
    'console.log(JSON.stringify({ id: 0, total: 0 }));\n',
  );

  const opened = (await goalTool.execute(
    {
      action: "open",
      goal: "checkout returns an order id",
      input: "check-order.mjs",
      expected: '{"id":7,"total":42}',
      check: "node check-order.mjs",
      pass: "exit 0 and the exact JSON body",
      match: "json",
      intentChecklist: [{
        requirement: "checkout returns an order id from check-order.mjs",
        check: "node check-order.mjs",
        expected: '{"id":7,"total":42}',
        match: "json",
      }],
    },
    { sessionID: "ses_goal" },
  )).output;
  assert.equal(opened.status, "open");
  assert.equal(opened.baseline.exitCode, 0, "the baseline ran");
  assert.match(opened.baseline.observed, /"id":0/, "the baseline observed the unfixed output");
  assert.equal(opened.uiShown, true, "the preview must be pushed to the session UI");
  assert.match(opened.preview, /তুমি চাইছ/);
  assert.match(opened.preview, /\{"id":7,"total":42\}/);
  assert.match(opened.preview, /মিলানোর নিয়ম: json/);
  assert.doesNotMatch(opened.preview, /বাজেট|budget/i, "no time/budget line in the preview");
  const openConsent = fake.permissions.filter((entry) => entry.action === "goal_contract.open");
  assert.ok(openConsent.length >= 1, "goal_contract open must ask the native permission door");
  assert.equal(openConsent[openConsent.length - 1].sessionID, "ses_goal");
  assert.deepEqual(openConsent[openConsent.length - 1].save, [root], "Allow always must remember this project");
  assert.equal(openConsent[openConsent.length - 1].metadata?.goal, "checkout returns an order id");
  const previewCard = fake.synthetics.find(
    (entry) => entry.metadata?.source === "goal" && entry.metadata?.kind === "goal-contract-open",
  );
  assert.ok(previewCard, "goal_contract open must show a visible synthetic goal card");
  assert.match(previewCard.description!, /তুমি চাইছ/, "the visible description carries the contract");
  assert.match(previewCard.description!, /\{"id":7,"total":42\}/);
  assert.match(previewCard.description!, /মিলানোর নিয়ম: json/);
  assert.match(previewCard.text, /permission dialog/);
  assert.match(previewCard.text, /Allow once/);
  assert.match(previewCard.text, /Allow always/);
  assert.match(previewCard.text, /Reject/);
  assert.doesNotMatch(previewCard.text, /Yes দিলে/, "the preview must use the real permission labels");
  assert.match(previewCard.text, /ভুল মনে হলে/);
  assert.doesNotMatch(previewCard.text, /[👍✋]/u, "the visible card carries no emoji");
  assert.doesNotMatch(previewCard.text, /"হ্যাঁ"/, "no confirmation word is requested");
  const syllabusAfterOpen = fs.readFileSync(path.join(root, ".zombiecoder", "syllabus.md"), "utf8");
  assert.match(syllabusAfterOpen, new RegExp(`Goal Contract ${opened.id}`));
  assert.match(syllabusAfterOpen, /expected: \{"id":7,"total":42\}/);
  assert.match(syllabusAfterOpen, /- match: json/);
  assert.match(syllabusAfterOpen, /- guard: v3/);
  assert.match(syllabusAfterOpen, /- baseline: failed/);

  // The real work: make the output match the pre-registered expectation.
  fs.writeFileSync(
    path.join(root, "check-order.mjs"),
    'console.log(JSON.stringify({ id: 7, total: 42 }));\n',
  );

  // A lying claim (observed 500, exitCode 1) is recorded but ignored.
  const closed = (await goalTool.execute(
    {
      action: "close",
      id: opened.id,
      observed: "HTTP 500 it broke",
      exitCode: 1,
    },
    { sessionID: "ses_goal" },
  )).output;
  assert.equal(closed.status, "PASS", "the real check output wins over the agent claim");
  assert.equal(closed.exitCode, 0);
  assert.match(closed.observed, /"id":7/);
  assert.equal(closed.uiShown, true, "the result must be pushed to the session UI");
  const closeConsent = fake.permissions.filter((entry) => entry.action === "goal_contract.close");
  assert.ok(closeConsent.length >= 1, "goal_contract close must ask the native permission door");
  assert.deepEqual(closeConsent[closeConsent.length - 1].resources, [opened.id]);
  assert.deepEqual(
    closeConsent[closeConsent.length - 1].save,
    [],
    "close must propose no durable pattern, so every close asks again",
  );
  const closePreview = fake.synthetics.find(
    (entry) => entry.metadata?.kind === "goal-contract-close-preview",
  );
  assert.ok(closePreview, "goal_contract close must show its own preview card");
  assert.match(closePreview.text, /শেষ ধাপ/);
  assert.match(closePreview.text, /Allow once/);
  assert.match(closePreview.text, /সেভ হয় না/);
  assert.match(closePreview.text, new RegExp(opened.id));
  const resultCard = fake.synthetics.find(
    (entry) => entry.metadata?.kind === "goal-contract-result",
  );
  assert.ok(resultCard, "goal_contract close must show a synthetic result card");
  assert.match(resultCard.text, /PASS/);
  const syllabusAfterClose = fs.readFileSync(path.join(root, ".zombiecoder", "syllabus.md"), "utf8");
  assert.match(syllabusAfterClose, /claimExitCode: 1/);
  assert.match(syllabusAfterClose, /- exitCode: 0/);

  // A PASS is final: closing the same id again must not ask or run the check.
  const closeAsksBefore = fake.permissions.filter((entry) => entry.action === "goal_contract.close").length;
  const closedAgain = (await goalTool.execute(
    { action: "close", id: opened.id },
    { sessionID: "ses_goal" },
  )).output;
  assert.equal(closedAgain.status, "closed");
  assert.equal(closedAgain.ran, false);
  assert.equal(
    fake.permissions.filter((entry) => entry.action === "goal_contract.close").length,
    closeAsksBefore,
    "an already-passed contract must not ask for consent again",
  );

  // The real output must match the recorded expectation, not the agent's word.
  const mismatch = (await goalTool.execute(
    {
      action: "open",
      goal: "checkout returns order 999",
      input: "check-order.mjs",
      expected: '{"id":999,"total":0}',
      check: "node check-order.mjs",
      pass: "order 999",
      match: "json",
      intentChecklist: [{
        requirement: "check-order.mjs keeps the fixed order output",
        check: 'node -e "process.exit(1)"',
        expected: "INTENT_PENDING_1",
      }],
    },
    { sessionID: "ses_goal" },
  )).output;
  const mismatchClose = (await goalTool.execute({
    action: "close",
    id: mismatch.id,
    observed: '{"id":999,"total":0}',
    exitCode: 0,
  }, { sessionID: "ses_goal" })).output;
  assert.equal(mismatchClose.status, "FAIL");
  assert.match(mismatchClose.reason, /does not match/);

  // A failing command stays FAIL regardless of the agent's exitCode claim.
  const failing = (await goalTool.execute(
    {
      action: "open",
      goal: "failing check",
      input: "check-order.mjs",
      expected: "anything",
      check: 'node -e "process.exit(3)"',
      pass: "must not pass",
      intentChecklist: [{
        requirement: "check-order.mjs must stop failing",
        check: 'node -e "process.exit(1)"',
        expected: "INTENT_PENDING_2",
      }],
    },
    { sessionID: "ses_goal" },
  )).output;
  const failingClose = (await goalTool.execute({
    action: "close",
    id: failing.id,
    observed: "all good",
    exitCode: 0,
  }, { sessionID: "ses_goal" })).output;
  assert.equal(failingClose.status, "FAIL");
  assert.match(failingClose.reason, /exited with 3/);

  // Rejection is a hard stop. The preview may be shown, but nothing is written.
  fake.permissionState.mode = "reject";
  const rejectedOpen = (await goalTool.execute(
    {
      action: "open",
      goal: "rejected goal must not be recorded",
      input: "check-order.mjs",
      expected: "whatever",
      check: 'node -e "console.log(\'rejected-check\')"',
      pass: "should never run",
      intentChecklist: [{
        requirement: "check-order.mjs rejected path",
        check: 'node -e "process.exit(1)"',
        expected: "INTENT_PENDING_3",
      }],
    },
    { sessionID: "ses_goal" },
  )).output;
  assert.equal(rejectedOpen.status, "rejected");
  assert.equal(rejectedOpen.wrote, false);
  assert.match(rejectedOpen.reason, /rejected/);
  assert.match(rejectedOpen.preview, /Allow once/);
  const syllabusAfterReject = fs.readFileSync(path.join(root, ".zombiecoder", "syllabus.md"), "utf8");
  const rejectedConsent = syllabusAfterReject.split("### Goal Contract — consent")[1]?.split(/\n### /)[0] ?? "";
  assert.match(rejectedConsent, /rejected goal must not be recorded/, "the refusal is recorded, not hidden");
  assert.match(rejectedConsent, /- status: rejected/);
  assert.match(rejectedConsent, /Nothing was written/);

  // A rejected close must not run the check either. The open baseline runs the
  // command once (that is the proof it still fails); a second run would append
  // another byte.
  fake.permissionState.mode = "allow";
  const guardLog = path.join(root, "close-runs.txt");
  fs.writeFileSync(guardLog, "");
  const guarded = (await goalTool.execute(
    {
      action: "open",
      goal: "close rejection guard",
      input: "check-order.mjs",
      expected: "a file appears",
      check: 'node -e "require(\'fs\').appendFileSync(\'close-runs.txt\',\'x\')"',
      pass: "file grows",
      intentChecklist: [{
        requirement: "check-order.mjs close guard",
        check: 'node -e "process.exit(1)"',
        expected: "INTENT_PENDING_4",
      }],
    },
    { sessionID: "ses_goal" },
  )).output;
  assert.equal(guarded.status, "open");
  assert.equal(fs.readFileSync(guardLog, "utf8").length, 1, "the open baseline ran once");
  fake.permissionState.mode = "reject";
  const rejectedClose = (await goalTool.execute(
    { action: "close", id: guarded.id },
    { sessionID: "ses_goal" },
  )).output;
  assert.equal(rejectedClose.status, "rejected");
  assert.equal(rejectedClose.ran, false);
  assert.equal(
    fs.readFileSync(guardLog, "utf8").length,
    1,
    "a rejected close must not run the check again",
  );
  const syllabusAfterCloseReject = fs.readFileSync(path.join(root, ".zombiecoder", "syllabus.md"), "utf8");
  assert.match(syllabusAfterCloseReject, new RegExp(`Goal Contract ${guarded.id} — consent`));
  fake.permissionState.mode = "allow";

  await assert.rejects(
    () => goalTool.execute({ action: "close", id: "gc-never", observed: "x", exitCode: 0 }),
    /never opened/,
  );

  assert.equal(fake.skills.length, 1);
  assert.ok(
    fake.skills.some(
      (skill: any) =>
        skill.path === path.join(root, ".opencode", "zombiecoder", "skills", "sample.md"),
    ),
    "the shared sample skill must be registered",
  );
  // Core skills now live in OpenCode's native door. Registering them again
  // through the plugin transform would show every skill twice.
  for (const id of [
    "first-principles",
    "evidence-before-confidence",
    "resource-optimization",
    "server",
  ]) {
    assert.ok(
      fs.existsSync(path.join(root, ".opencode", "skills", id, "SKILL.md")),
      `native ${id}/SKILL.md missing`,
    );
    assert.ok(
      !fake.skills.some((skill: any) => String(skill.path).includes(`${path.sep}${id}${path.sep}`)),
      `${id} must not be registered twice`,
    );
  }
  assert.ok(
    !fs.existsSync(path.join(root, ".zombiecoder", "skills")),
    "no per-project skill tree may be created",
  );

  const report = JSON.parse(fs.readFileSync(path.join(root, ".zombiecoder", ".state", "setup-report.json"), "utf8"));
  const toolStep = report.steps.find((step: any) => step.step === "register-tools");
  assert.equal(toolStep.ok, true);
  assert.equal(toolStep.detail, "28 registered, 28 live");
  assert.ok(fs.existsSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl")));

  await cleanup();
});

test("context hook resolves a session's own project root and scaffolds it", async () => {
  const setupRoot = tempProject();
  fs.mkdirSync(path.join(setupRoot, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(path.join(setupRoot, ".environment"), "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL=\n");
  fs.writeFileSync(
    path.join(setupRoot, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "auto",
    }),
  );

  const fake: Fake = makeContext(setupRoot);
  const cleanup = await pluginModule.setup(fake.ctx);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const secondRoot = tempProject();
  fs.mkdirSync(path.join(secondRoot, "src"), { recursive: true });
  fs.writeFileSync(path.join(secondRoot, "package.json"), '{"name":"fresh"}', "utf8");
  fs.writeFileSync(path.join(secondRoot, "src", "app.ts"), "export const x = 1;\n", "utf8");
  const sessionID = "ses_other_project";
  fake.sessionLocations.set(sessionID, secondRoot);

  const system: any[] = [];
  await fake.sessionHooks.context({
    agent: "manu",
    sessionID,
    system,
    messages: [],
  });

  for (const file of ["SSOT.md", "syllabus.md"]) {
    assert.ok(
      fs.existsSync(path.join(secondRoot, ".zombiecoder", file)),
      `${file} must be scaffolded in the session project`,
    );
  }
  assert.ok(
    fs.existsSync(path.join(secondRoot, ".zombiecoder", "memory", "index.json")),
    "memory index must be scaffolded in the session project",
  );
  // A brand-new project is mapped on the first context call, with an honest
  // completeness line instead of a silent cap.
  const freshSyllabus = fs.readFileSync(path.join(secondRoot, ".zombiecoder", "syllabus.md"), "utf8");
  assert.match(freshSyllabus, /Project footprint \(auto\)/);
  assert.match(freshSyllabus, /File index \| 2 \/ 2 \(complete\)/);
  assert.ok(
    system.some((part: any) => String(part?.text ?? "").includes("### Agent contract")),
    "the context hook must push the session project pack",
  );

  const contextTool = fake.tools.find((tool) => tool.name === "context_status");
  const contextOutput = (
    await contextTool.execute({ agent: "manu", sessionID }, { sessionID })
  ).output;
  assert.equal(contextOutput.allowedRoot, secondRoot, "context tools must use the session root");

  const workdirTool = fake.tools.find((tool) => tool.name === "get_working_directory");
  const workdirOutput = (await workdirTool.execute({}, { sessionID })).output;
  assert.equal(workdirOutput.root, secondRoot);

  const ssotTool = fake.tools.find((tool) => tool.name === "read_ssot");
  const ssotOutput = (await ssotTool.execute({}, { sessionID })).output;
  assert.equal(ssotOutput.file, path.join(secondRoot, ".zombiecoder", "SSOT.md"));
  assert.doesNotMatch(ssotOutput.markdown, /\(not generated\)/);

  const audit = fs.readFileSync(
    path.join(secondRoot, ".zombiecoder", ".state", "audit.jsonl"),
    "utf8",
  );
  assert.match(audit, /"kind":"context"/);
  assert.match(audit, /"sessionID":"ses_other_project"/);

  await cleanup();
});

test("session root cache is refreshed when the session directory changes", async () => {
  const setupRoot = tempProject();
  fs.mkdirSync(path.join(setupRoot, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(path.join(setupRoot, ".environment"), "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL=\n");
  fs.writeFileSync(
    path.join(setupRoot, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "auto",
    }),
  );

  const fake: Fake = makeContext(setupRoot);
  const cleanup = await pluginModule.setup(fake.ctx);
  await new Promise((resolve) => setTimeout(resolve, 60));
  try {
    const firstRoot = tempProject();
    fs.mkdirSync(path.join(firstRoot, "src"), { recursive: true });
    fs.writeFileSync(path.join(firstRoot, "package.json"), '{"name":"first"}', "utf8");
    const secondRoot = tempProject();
    fs.mkdirSync(path.join(secondRoot, "src"), { recursive: true });
    fs.writeFileSync(path.join(secondRoot, "package.json"), '{"name":"second"}', "utf8");
    const sessionID = "ses_moving_project";
    fake.sessionLocations.set(sessionID, firstRoot);

    await fake.sessionHooks.context({ agent: "manu", sessionID, system: [], messages: [] });
    assert.ok(
      fs.existsSync(path.join(firstRoot, ".zombiecoder", "SSOT.md")),
      "the first project root must be scaffolded",
    );

    fake.sessionLocations.set(sessionID, secondRoot);
    await fake.sessionHooks.context({ agent: "manu", sessionID, system: [], messages: [] });
    assert.ok(
      fs.existsSync(path.join(secondRoot, ".zombiecoder", "SSOT.md")),
      "the new project root must be scaffolded after the session directory changes",
    );
    const workdirTool = fake.tools.find((tool) => tool.name === "get_working_directory");
    const workdirOutput = (await workdirTool.execute({}, { sessionID })).output;
    assert.equal(workdirOutput.root, secondRoot, "tools must follow the session's new root");
    const audit = fs.readFileSync(
      path.join(secondRoot, ".zombiecoder", ".state", "audit.jsonl"),
      "utf8",
    );
    assert.match(audit, /"kind":"session.root.changed"/);
  } finally {
    await cleanup();
  }
});

test("session root lookup falls back with an audit and is not cached", async () => {
  const setupRoot = tempProject();
  fs.mkdirSync(path.join(setupRoot, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(path.join(setupRoot, ".environment"), "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL=\n");
  fs.writeFileSync(
    path.join(setupRoot, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "auto",
    }),
  );

  const fake: Fake = makeContext(setupRoot);
  const cleanup = await pluginModule.setup(fake.ctx);
  await new Promise((resolve) => setTimeout(resolve, 60));
  try {
    const realRoot = tempProject();
    fs.mkdirSync(path.join(realRoot, "src"), { recursive: true });
    fs.writeFileSync(path.join(realRoot, "package.json"), '{"name":"later"}', "utf8");
    const sessionID = "ses_lookup_fails";
    fake.sessionLocations.set(sessionID, realRoot);
    fake.sessionLookupFailures.add(sessionID);

    await fake.sessionHooks.context({ agent: "manu", sessionID, system: [], messages: [] });
    const setupAudit = fs.readFileSync(
      path.join(setupRoot, ".zombiecoder", ".state", "audit.jsonl"),
      "utf8",
    );
    assert.match(setupAudit, /"kind":"session.root.fallback"/, "a failed lookup must be audited");
    assert.ok(
      !fs.existsSync(path.join(realRoot, ".zombiecoder", "SSOT.md")),
      "a failed lookup must not scaffold the session's project from a guess",
    );

    // The lookup recovers: the failed attempt must not have been cached.
    fake.sessionLookupFailures.delete(sessionID);
    await fake.sessionHooks.context({ agent: "manu", sessionID, system: [], messages: [] });
    assert.ok(
      fs.existsSync(path.join(realRoot, ".zombiecoder", "SSOT.md")),
      "a later successful lookup must resolve the real session root",
    );
  } finally {
    await cleanup();
  }
});

test("session root lookup failure keeps a known session root sticky", async () => {
  const setupRoot = tempProject();
  fs.mkdirSync(path.join(setupRoot, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(path.join(setupRoot, ".environment"), "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL=\n");
  fs.writeFileSync(
    path.join(setupRoot, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "auto",
    }),
  );

  const fake: Fake = makeContext(setupRoot);
  const cleanup = await pluginModule.setup(fake.ctx);
  await new Promise((resolve) => setTimeout(resolve, 60));
  try {
    const knownRoot = tempProject();
    fs.mkdirSync(path.join(knownRoot, "src"), { recursive: true });
    fs.writeFileSync(path.join(knownRoot, "package.json"), '{"name":"known"}', "utf8");
    const sessionID = "ses_sticky_project";
    fake.sessionLocations.set(sessionID, knownRoot);

    await fake.sessionHooks.context({ agent: "manu", sessionID, system: [], messages: [] });
    const workdirTool = fake.tools.find((tool) => tool.name === "get_working_directory");
    assert.equal(
      (await workdirTool.execute({}, { sessionID })).output.root,
      knownRoot,
      "the session must resolve to its own project first",
    );

    fake.sessionLookupFailures.add(sessionID);
    await fake.sessionHooks.context({ agent: "manu", sessionID, system: [], messages: [] });
    const after = (await workdirTool.execute({}, { sessionID })).output;
    assert.equal(
      after.root,
      knownRoot,
      "a lookup failure must not snap the session back to the setup root",
    );
    const audit = fs.readFileSync(
      path.join(knownRoot, ".zombiecoder", ".state", "audit.jsonl"),
      "utf8",
    );
    assert.match(audit, /"kind":"session.root.fallback"/);
    assert.match(audit, /"sticky":true/);
  } finally {
    await cleanup();
  }
});

test("agentModes config switches a valid mode and rejects unknown ones", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".environment"),
    "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL=\n",
  );
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "free",
      agentModes: { manu: "subagent", jarin: "wizard", kobir: "all" },
    }),
  );
  const fake: Fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  await new Promise((resolve) => setTimeout(resolve, 30));
  try {
    const manu = fs.readFileSync(path.join(root, ".opencode", "agents", "manu.md"), "utf8");
    assert.match(manu, /^mode: subagent$/m, "valid override must reach the markdown frontmatter");
    assert.doesNotMatch(manu, /current mode: /, "mode is frontmatter, not a prompt line");

    const config = JSON.parse(fs.readFileSync(path.join(root, "opencode.json"), "utf8"));
    assert.equal(config.agents.manu.mode, "subagent");
    assert.equal(config.agents.jarin.mode, "all", "an invalid mode must leave the agent untouched");

    const report = JSON.parse(
      fs.readFileSync(path.join(root, ".zombiecoder", ".state", "setup-report.json"), "utf8"),
    );
    assert.equal(report.outputs.agentModes.manu, "subagent");
    const rejected = report.outputs.agentModeRejections ?? [];
    assert.ok(rejected.some((item: any) => item.agent === "jarin"), "invalid mode must be reported");
    assert.ok(rejected.some((item: any) => item.agent === "kobir"), "unknown agent must be reported");
    assert.equal(report.steps.find((item: any) => item.step === "agent-modes")?.ok, true);
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("three consecutive tool errors stop the same agent without switching", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const after = fake.toolHooks["execute.after"];
  assert.equal(typeof after, "function", "tool failure hook was not registered");

  const event = (status: "error" | "completed", id: string) => ({
    status,
    sessionID: "ses_failures",
    agent: "manu",
    tool: "read",
    id,
    ...(status === "completed" ? { result: { output: "ok" } } : { error: new Error("failed") }),
  });
  for (let index = 0; index < 2; index++) {
    await after(event("error", `call-${index}`));
  }
  await after(event("completed", "call-success"));
  for (let index = 2; index < 4; index++) {
    await after(event("error", `call-${index}`));
  }
  assert.equal(
    fake.synthetics.filter((entry) => entry.metadata?.kind === "tool-breaker").length,
    0,
    "a completed tool must reset the consecutive failure count",
  );
  await after(event("error", "call-4"));

  const cards = fake.synthetics.filter((entry) => entry.metadata?.kind === "tool-breaker");
  assert.equal(cards.length, 1, "the third consecutive failure must produce one visible stop card");
  assert.match(cards[0].text, /Tool breaker/);
  assert.match(cards[0].text, /দায়িত্ব সরানো হয়নি, মডেল বদলানো হয়নি/);
  const { isSyntheticText, readSyntheticHashes, resolveUserTurn } = await import("../src/agents/turn.ts");
  const hashes = await readSyntheticHashes(fake.ctx.storage, "ses_failures");
  assert.equal(isSyntheticText(cards[0].text, hashes), true, "breaker notice must be recorded as synthetic");
  const originalRequest = "অ্যাডমিন রিপোর্টের বর্তমান অবস্থা যাচাই কর";
  const resolved = resolveUserTurn(
    [{ role: "user", text: originalRequest }, { role: "user", text: cards[0].text }],
    (text) => isSyntheticText(text, hashes),
  );
  assert.equal(resolved.text, originalRequest, "breaker notice must not replace the user's request");
  assert.equal(resolved.count, 1);
  const contextHook = fake.sessionHooks["context"];
  await contextHook({
    agent: "manu",
    sessionID: "ses_failures",
    messages: [
      { role: "user", text: originalRequest },
      { role: "user", text: cards[0].text },
    ],
    system: [],
  });
  const { loadRun } = await import("../src/agents/runtime.ts");
  const { hashMessage } = await import("../src/agents/route.ts");
  const run = await loadRun(fake.ctx.storage, "ses_failures");
  assert.equal(run?.messageHash, hashMessage(originalRequest));
  assert.equal(run?.turnIndex, 1, "context hook must keep the original user turn");
  assert.deepEqual(fake.agentSwitches, [], "no agent handoff");
  assert.deepEqual(fake.modelSwitches, [], "no model switch");
  const audit = fs.readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8");
  assert.match(audit, /"kind":"agent\.tool_breaker"/);
  assert.match(audit, /"action":"stop"/);

  await after(event("error", "call-5"));
  assert.equal(
    fake.synthetics.filter((entry) => entry.metadata?.kind === "tool-breaker").length,
    1,
    "one stopped agent must not produce repeated cards",
  );
  await cleanup();
});

test("a goal_contract FAIL feeds the same-agent breaker without switching", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const after = fake.toolHooks["execute.after"];
  assert.equal(typeof after, "function", "tool failure hook was not registered");

  const event = (status: "PASS" | "FAIL") => ({
    status: "completed",
    sessionID: "ses_contract",
    agent: "halim",
    tool: "goal_contract",
    id: "call-goal",
    result: {
      output: {
        id: "gc-test",
        status,
        reason: status === "FAIL" ? "observed output does not match expected (contains)" : undefined,
        check: "bash verify.sh",
        expected: "ALL_OK",
        exitCode: status === "FAIL" ? 1 : 0,
        observed: status === "FAIL" ? "NO" : "ALL_OK",
      },
    },
  });

  for (let index = 0; index < 2; index += 1) await after(event("FAIL"));
  assert.equal(
    fake.synthetics.filter((entry) => entry.metadata?.kind === "circuit-breaker-retry" || entry.metadata?.kind === "circuit-breaker-stop").length,
    2,
    "each failed contract attempt is visible to the user",
  );
  assert.deepEqual(fake.agentSwitches, [], "no agent handoff");
  assert.deepEqual(fake.modelSwitches, [], "no model switch");
  assert.equal(fake.prompts.length, 0, "a tool-level FAIL does not queue a duplicate prompt");

  await after(event("FAIL"));
  const stopped = fake.synthetics.filter(
    (entry) => entry.metadata?.kind === "circuit-breaker-retry" || entry.metadata?.kind === "circuit-breaker-stop",
  );
  assert.equal(stopped.length, 3);
  assert.match(stopped[2].text, /কাজটি সমাধান হয়নি/);
  assert.match(stopped[2].text, /contract=gc-test/);
  assert.deepEqual(fake.agentSwitches, [], "the breaker never hands the task to another agent");

  const audit = fs.readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8");
  assert.match(audit, /"kind":"agent\.contract_result"/);
  assert.match(audit, /"source":"contract_failure"/);
  assert.match(audit, /"kind":"agent\.breaker\.open"/);

  await after(event("PASS"));
  const reset = fake.storage.get("agent/breaker/ses_contract") as { failures?: unknown[] };
  assert.equal(reset?.failures?.length, 0, "a PASS contract resets the same session breaker");

  await cleanup();
});

test("an old breaker failure outside the window does not block a fresh attempt", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const message = "Change the parser in src/a.ts";
    const sessionID = "ses_window_block";
    await seedToolRoute(fake, sessionID, "manu", message, true, [], "work");
    const { hashMessage } = await import("../src/agents/route.ts");
    const old = new Date(Date.now() - 6 * 60 * 1000).toISOString();
    fake.storage.set(`agent/breaker/${sessionID}`, {
      sessionID,
      agents: ["manu"],
      failures: [
        {
          agent: "manu",
          kind: "contract_failure",
          reason: "old failure",
          at: old,
          context: { userIntentHash: hashMessage(message) },
        },
        {
          agent: "manu",
          kind: "contract_failure",
          reason: "old failure",
          at: old,
          context: { userIntentHash: hashMessage(message) },
        },
      ],
    });
    await fake.toolHooks["execute.before"]({
      sessionID,
      agent: "manu",
      tool: "read",
      input: { filePath: "src/a.ts" },
    });
  } finally {
    await cleanup();
  }
});

test("a breaker failure without recent memory still carries the frozen request hash", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const sessionID = "ses_frozen_hash";
    const text = "Fix the broken build in src/b.ts";
    const { hashMessage } = await import("../src/agents/route.ts");
    fake.storage.set(`judge/request/${sessionID}`, { text, at: new Date().toISOString() });
    await fake.toolHooks["execute.after"]({
      status: "completed",
      sessionID,
      agent: "halim",
      tool: "goal_contract",
      id: "call-goal",
      result: {
        output: {
          id: "gc-frozen",
          status: "FAIL",
          reason: "observed output does not match expected (contains)",
          check: "bash verify.sh",
          expected: "OK",
          exitCode: 1,
          observed: "NO",
        },
      },
    });
    const state = fake.storage.get(`agent/breaker/${sessionID}`) as any;
    assert.equal(state.failures.length, 1);
    assert.equal(
      state.failures[0].context?.userIntentHash,
      hashMessage(text),
      "the frozen request hash must travel with the failure",
    );
  } finally {
    await cleanup();
  }
});

test("contract PASS audits the breaker reset", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const sessionID = "ses_pass_audit";
    const event = (status: "PASS" | "FAIL") => ({
      status: "completed",
      sessionID,
      agent: "halim",
      tool: "goal_contract",
      id: "call-goal",
      result: {
        output: {
          id: "gc-pass-audit",
          status,
          reason: status === "FAIL" ? "observed output does not match expected (contains)" : undefined,
          check: "bash verify.sh",
          expected: "OK",
          exitCode: status === "FAIL" ? 1 : 0,
          observed: status === "FAIL" ? "NO" : "OK",
        },
      },
    });
    await fake.toolHooks["execute.after"](event("FAIL"));
    await fake.toolHooks["execute.after"](event("FAIL"));
    await fake.toolHooks["execute.after"](event("PASS"));
    const audit = fs.readFileSync(
      path.join(root, ".zombiecoder", ".state", "audit.jsonl"),
      "utf8",
    );
    assert.match(audit, /"kind":"agent\.breaker\.reset"/);
    assert.match(audit, /contract PASS resets the breaker/);
    const state = fake.storage.get(`agent/breaker/${sessionID}`) as { failures?: unknown[] };
    assert.equal(state?.failures?.length, 0);
  } finally {
    await cleanup();
  }
});

test("a write without an open goal contract is blocked and audited", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const before = fake.toolHooks["execute.before"];
  assert.equal(typeof before, "function", "tool before hook was not registered");
  await seedToolRoute(fake, "ses_nocontract", "manu", "Change src/a.ts", false, [], "work");
  await seedToolRoute(fake, "ses_readonly", "manu", "check src/a.ts");
  await seedToolRoute(fake, "ses_contract", "manu", "Change src/a.ts", true);

  await assert.rejects(
    before({
      sessionID: "ses_nocontract",
      agent: "manu",
      tool: "edit",
      input: { filePath: "src/a.ts" },
    }),
    /goal_contract open is required before this write/,
    "the write must be blocked, not warned about after it lands",
  );
  const audit = fs.readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8");
  assert.match(audit, /"kind":"goal_contract\.block"/);
  assert.match(audit, /"reason":"no open goal contract"/);
  assert.match(audit, /"tool":"edit"/);
  assert.equal(fake.synthetics.length, 0, "a block is an error, not a warning card");

  await before({
    sessionID: "ses_readonly",
    agent: "manu",
    tool: "read",
    input: { filePath: "src/a.ts" },
  });

  fs.appendFileSync(
    path.join(root, ".zombiecoder", "syllabus.md"),
    "\n### Goal Contract gc-testopen\n\n- status: open\n- session: ses_contract\n- goal: test\n",
  );
  await assert.rejects(
    before({
      sessionID: "ses_contract",
      agent: "manu",
      tool: "write",
      input: { filePath: ".zombiecoder/syllabus.md" },
    }),
    /plugin-owned/,
    "an agent must not hand-write the goal ledger",
  );
  await before({
    sessionID: "ses_contract",
    agent: "manu",
    tool: "edit",
    input: { filePath: "src/a.ts" },
  });
  await cleanup();
});

test("a multi-file patch cannot hand-write the syllabus ledger", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const before = fake.toolHooks["execute.before"];
  assert.equal(typeof before, "function", "tool before hook was not registered");
  await seedToolRoute(fake, "ses_patch", "manu", "Change src/a.ts", true);
  fs.appendFileSync(
    path.join(root, ".zombiecoder", "syllabus.md"),
    "\n### Goal Contract gc-testopen\n\n- status: open\n- session: ses_patch\n- goal: test\n",
  );

  await assert.rejects(
    before({
      sessionID: "ses_patch",
      agent: "manu",
      tool: "patch",
      input: {
        patchText: [
          "*** Begin Patch",
          "*** Update File: src/a.ts",
          "@@",
          "-old",
          "+new",
          "*** Update File: .zombiecoder/syllabus.md",
          "@@",
          "-status: open",
          "+status: PASS",
          "*** End Patch",
        ].join("\n"),
      },
    }),
    /plugin-owned/,
    "the patch target list must be inspected, not just filePath",
  );
  const audit = fs.readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8");
  assert.match(audit, /"tool":"patch"/);
  assert.match(audit, /"target":"\.zombiecoder\/syllabus\.md"/);
  assert.match(audit, /"reason":"syllabus\/SSOT ledger is plugin-owned"/);

  await before({
    sessionID: "ses_patch",
    agent: "manu",
    tool: "patch",
    input: {
      patchText: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** End Patch",
    },
  });
  await cleanup();
});

test("agent tool policies are enforced against the active route", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const before = fake.toolHooks["execute.before"];
  assert.equal(typeof before, "function", "tool before hook was not registered");
  await seedToolRoute(fake, "ses_nila_tools", "nila", "Review the existing UI design");
  await seedToolRoute(fake, "ses_manu_tools", "manu", "Review the existing UI design");

  await assert.rejects(
    before({
      sessionID: "ses_nila_tools",
      agent: "nila",
      tool: "zombiecoder_design_sketch",
      input: {},
    }),
    /goal_contract open is required before this write/,
    "design_sketch is policy-allowed for Nila but still needs an approved contract",
  );
  await before({
    sessionID: "ses_nila_tools",
    agent: "nila",
    tool: "design_review",
    input: {},
  });
  await assert.rejects(
    before({ sessionID: "ses_manu_tools", agent: "manu", tool: "design_sketch", input: {} }),
    /not allowed for manu during investigate/,
  );
  await assert.rejects(
    before({ sessionID: "ses_nila_tools", agent: "nila", tool: "edit", input: { filePath: "src/ui.tsx" } }),
    /not allowed for nila during investigate/,
  );

  const audit = fs.readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8");
  assert.match(audit, /"kind":"agent\.tool_policy\.block"/);
  await cleanup();
});

test("MCP tools are allowed in investigate and follow the live allowlist", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  const configPath = path.join(root, ".zombiecoder", "config.json");
  fs.writeFileSync(configPath, JSON.stringify({ mcpAllow: [] }));
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const before = fake.toolHooks["execute.before"];
    assert.equal(typeof before, "function", "tool before hook was not registered");
    await seedToolRoute(fake, "ses_mcp", "manu", "Inspect the MCP route gate");

    await assert.rejects(
      before({ sessionID: "ses_mcp", agent: "manu", tool: "code-intel_status", input: {} }),
      /not allowed for manu during investigate/,
      "an MCP namespace outside mcpAllow stays blocked",
    );

    // The installer can update the allowlist while the editor stays open. The
    // gate must read the live config instead of the setup snapshot.
    fs.writeFileSync(configPath, JSON.stringify({ mcpAllow: ["code-intel"] }));
    await before({ sessionID: "ses_mcp", agent: "manu", tool: "code-intel_status", input: {} });
    console.log("MCP_INVESTIGATE_ALLOWED");
    console.log("MCP_ALLOW_LIVE_RELOAD");

    await seedToolRoute(
      fake,
      "ses_mcp_propose",
      "manu",
      "Review the existing route gate",
      false,
      [],
      "propose",
    );
    await assert.rejects(
      before({ sessionID: "ses_mcp_propose", agent: "manu", tool: "code-intel_status", input: {} }),
      /MCP tools are allowed only in investigate, work, verify/,
      "propose stays outside the MCP phases and the error names the policy",
    );
    console.log("MCP_PROPOSE_BLOCKED");
  } finally {
    await cleanup();
  }
});

test("agent writes stay inside the working directory and config needs explicit focus", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const before = fake.toolHooks["execute.before"];
  assert.equal(typeof before, "function", "tool before hook was not registered");

  await seedToolRoute(fake, "ses_config_block", "manu", "Update the page layout", true);
  await assert.rejects(
    before({ sessionID: "ses_config_block", agent: "manu", tool: "edit", input: { filePath: "opencode.json" } }),
    /requires an explicit user request/,
  );

  await seedToolRoute(fake, "ses_config_allow", "manu", "Update opencode.json for this plugin", true, ["opencode.json"]);
  await before({
    sessionID: "ses_config_allow",
    agent: "manu",
    tool: "edit",
    input: { filePath: "opencode.json" },
  });

  await seedToolRoute(fake, "ses_outside", "manu", "Update src/app.ts", true, ["src/app.ts"]);
  await seedToolRoute(fake, "ses_execute", "manu", "Run a write command");
  await before({
    sessionID: "ses_execute",
    agent: "manu",
    tool: "execute",
    input: { command: "pwd" },
  });
  await assert.rejects(
    before({
      sessionID: "ses_execute",
      agent: "manu",
      tool: "execute",
      input: { command: "echo output > src/execute-output.txt" },
    }),
    /goal_contract open is required before this write/,
    "execute must use the same contract gate as shell writes",
  );
  const externalRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-external-"));
  fs.mkdirSync(path.join(externalRoot, "src"));
  const externalTarget = path.join(externalRoot, "src", "app.ts");
  fake.permissionState.mode = "reject";
  await assert.rejects(
    before({
      sessionID: "ses_outside",
      agent: "manu",
      tool: "edit",
      input: { filePath: externalTarget },
    }),
    /external directory permission was rejected/,
  );
  const externalPermission = fake.permissions.find((entry) => entry.action === "external_directory");
  assert.ok(externalPermission, "an external write must use OpenCode's native permission door");
  assert.deepEqual(externalPermission.resources, [path.join(externalRoot, "src")]);
  assert.deepEqual(externalPermission.save, [path.join(externalRoot, "src")]);

  fake.permissionState.mode = "allow";
  await before({
    sessionID: "ses_outside",
    agent: "manu",
    tool: "edit",
    input: { filePath: externalTarget },
  });

  const audit = fs.readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8");
  assert.match(audit, /"kind":"agent\.config_write\.block"/);
  assert.match(audit, /"kind":"agent\.write_scope\.block"/);
  fs.rmSync(externalRoot, { recursive: true, force: true });
  await cleanup();
});

test("a primary agent cannot be launched through the subagent tool", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "config.json"),
    JSON.stringify({ agentModes: { tuhin: "primary" } }),
  );
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const before = fake.toolHooks["execute.before"];
  assert.equal(typeof before, "function", "tool before hook was not registered");

  await assert.rejects(
    before({
      sessionID: "ses_mode",
      agent: "zombiecoder",
      tool: "subagent",
      input: { agent: "tuhin" },
    }),
    /mode=primary/,
    "the plugin guard must refuse a primary target before the host starts a child",
  );
  const audit = fs.readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8");
  assert.match(audit, /"kind":"agent\.mode\.block"/);
  assert.match(audit, /"target":"tuhin"/);

  const envelope =
    "## SUBAGENT ENVELOPE\n- Intent: review the install path\n- Goal: none (read-only)\n- Files: src/plugin.ts\n- Prior failures: none\n- Constraints: none\n";
  // Role agents can reach other work specialists, but never a chair or self.
  await before({
    sessionID: "ses_mode",
    agent: "jarin",
    tool: "subagent",
    input: { agent: "nila", prompt: envelope },
  });
  await assert.rejects(
    before({
      sessionID: "ses_mode",
      agent: "jarin",
      tool: "subagent",
      input: { agent: "manu", prompt: envelope },
    }),
    /may not launch "manu"/,
  );
  await before({
    sessionID: "ses_mode",
    agent: "nila",
    tool: "subagent",
    input: { agent: "majnu", prompt: envelope },
  });
  await before({
    sessionID: "ses_mode",
    agent: "nila",
    tool: "subagent",
    input: { agent: "brishti", prompt: envelope },
  });
  await before({
    sessionID: "ses_mode",
    agent: "jarin",
    tool: "subagent",
    input: { agent: "majnu", prompt: envelope },
  });
  await assert.rejects(
    before({ sessionID: "ses_mode", agent: "majnu", tool: "subagent", input: { agent: "nila" } }),
    /no delegation targets/,
  );
  await assert.rejects(
    before({
      sessionID: "ses_mode",
      agent: "zombiecoder",
      tool: "task",
      input: { subagent_type: "build" },
    }),
    /bounded context envelope|not a ZombieCoder roster specialist/,
  );
  await assert.rejects(
    before({
      sessionID: "ses_mode",
      agent: "zombiecoder",
      tool: "task",
      input: { tasks: Array.from({ length: 5 }, () => ({ agent: "nila" })) },
    }),
    /at most 4 specialists/,
  );
  await assert.rejects(
    before({
      sessionID: "ses_mode",
      agent: "zombiecoder",
      tool: "subagent",
      input: { agent: "nila" },
    }),
    /bounded context envelope/,
    "a launch without the intent/goal envelope must be refused",
  );
  await before({
    sessionID: "ses_mode",
    agent: "zombiecoder",
    tool: "subagent",
    input: { agent: "nila", prompt: envelope },
  });
  await before({
    sessionID: "ses_mode",
    agent: "zombiecoder",
    tool: "subagent",
    input: { agent: "nila", query: `${envelope}\nInvestigate src/plugin.ts` },
  });
  await assert.rejects(
    before({
      sessionID: "ses_mode",
      agent: "zombiecoder",
      tool: "subagent",
      input: { agent: "nila", query: "Investigate src/plugin.ts" },
    }),
    /bounded context envelope/,
    "a query-based launch without the envelope must be refused",
  );
  await assert.rejects(
    before({ sessionID: "ses_mode", agent: "manu", tool: "subagent", input: { agent: "manu" } }),
    /cannot launch itself/,
  );
  await cleanup();
});

test("append_syllabus refuses to mint or cancel a Goal Contract block", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const tool = fake.tools.find((entry) => entry.name === "append_syllabus");
  assert.ok(tool, "append_syllabus tool missing");
  const file = path.join(root, ".zombiecoder", "syllabus.md");
  const before = fs.readFileSync(file, "utf8");

  await assert.rejects(
    tool.execute({ topic: "Goal Contract gc-minted — result", summary: "- status: PASS" }),
    /owns that ledger/,
    "an agent must not mint its own PASS block",
  );
  await assert.rejects(
    tool.execute({
      topic: "Innocent lesson",
      summary: "### Goal Contract gc-minted — result\n- status: PASS",
    }),
    /owns that ledger/,
    "a heading hidden in the summary must be refused too",
  );
  assert.equal(fs.readFileSync(file, "utf8"), before, "a rejected append must not touch the ledger");

  await tool.execute({ topic: "Innocent lesson", summary: "Real evidence." });
  assert.match(fs.readFileSync(file, "utf8"), /### Innocent lesson\n\nReal evidence\./);
  await cleanup();
});

test("session.idle archives the complete OpenCode session context", async () => {
  const root = tempProject();
  assert.equal(fs.existsSync(path.join(root, ".zombiecoder")), false);
  const fake = makeContext(root);
  const queue: any[] = [];
  let wake: (() => void) | undefined;
  let messages: any[] = [
    { id: "user-1", type: "user", text: "Check the source." },
    { id: "assistant-1", type: "assistant", content: [{ type: "text", text: "I will inspect it." }] },
  ];
  const controllerSignal = { current: undefined as AbortSignal | undefined };

  (fake.ctx as any).session.context = async () => messages;
  (fake.ctx as any).event = {
    subscribe: ({ signal }: { signal: AbortSignal }) => {
      controllerSignal.current = signal;
      return {
        async *[Symbol.asyncIterator]() {
          while (!signal.aborted) {
            if (queue.length > 0) {
              yield queue.shift();
              continue;
            }
            await new Promise<void>((resolve) => {
              wake = resolve;
              signal.addEventListener("abort", () => resolve(), { once: true });
            });
          }
        },
      };
    },
  };

  const cleanup = await pluginModule.setup(fake.ctx);
  assert.ok(fs.existsSync(path.join(root, ".zombiecoder", "SSOT.md")));
  assert.ok(fs.existsSync(path.join(root, ".zombiecoder", "syllabus.md")));
  assert.ok(fs.existsSync(path.join(root, ".zombiecoder", "memory", "index.json")));
  await new Promise((resolve) => setTimeout(resolve, 20));
  queue.push({ type: "session.idle", data: { sessionID: "ses_idle" } });
  wake?.();
  await new Promise((resolve) => setTimeout(resolve, 40));

  const { readArchive, readIndex } = await import("../src/zombie/memory.ts");
  assert.equal(readArchive(root, "ses_idle")[0].archived.length, 2);
  assert.equal(readIndex(root).sessions.ses_idle.archivedTotal, 2);

  messages = [...messages, { id: "user-2", type: "user", text: "One more message." }];
  queue.push({ type: "session.idle", data: { sessionID: "ses_idle" } });
  wake?.();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(readArchive(root, "ses_idle").reduce((n: number, row: any) => n + row.archived.length, 0), 3);

  assert.equal(controllerSignal.current?.aborted, false);
  await cleanup();
  assert.equal(controllerSignal.current?.aborted, true);
});

test("context hook archives overflow without waiting for session.idle", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const hook = fake.sessionHooks["context"];
  assert.equal(typeof hook, "function", "context hook was not registered");

  const message = (index: number) => ({
    id: `ctx-${index}`,
    role: index % 2 ? "assistant" : "user",
    text: `message ${index}`,
  });
  const first = Array.from({ length: 8 }, (_, index) => message(index));
  const firstEvent = {
    agent: "manu",
    sessionID: "ses_ctx",
    model: { providerID: "opencode", modelID: "big-pickle" },
    messages: first,
    system: [] as Array<{ type: string; text: string }>,
  };
  await hook(firstEvent);

  // The bounded pack and the agent contract must reach the provider through
  // event.system, not just sit in the audit log.
  assert.ok(firstEvent.system.length > 0, "context hook did not inject a system part");
  const injected = firstEvent.system.map((part) => part.text).join("\n");
  assert.match(injected, /Context: SSOT OK \(steward manu\)/);
  assert.match(injected, /Pack \d+B/);
  assert.match(injected, /Decision rule:/);
  assert.match(injected, /Start every response with "ভাইয়া"/);
  // Persona and evidence, not model identity: the agent must not know or care
  // which runner it is on.
  assert.doesNotMatch(injected, /### Runner identity/);
  assert.doesNotMatch(injected, /big-pickle/);
  assert.match(injected, /Finish your own slice/);
  assert.match(injected, /Active agent retains task ownership/);
  const firstRoute = (await fake.storage.get("agent/route/ses_ctx")) as any;

  const switchedEvent = {
    agent: "nila",
    sessionID: "ses_ctx",
    model: { providerID: "opencode", modelID: "big-pickle" },
    messages: first,
    system: [] as Array<{ type: string; text: string }>,
  };
  await hook(switchedEvent);
  const switchedText = switchedEvent.system.map((part) => part.text).join("\n");
  assert.match(switchedText, /Active agent: Nila \(nila\)/);
  const switchedRoute = (await fake.storage.get("agent/route/ses_ctx")) as any;
  assert.equal(switchedRoute.agentID, "nila");
  assert.equal(switchedRoute.phase, firstRoute.phase, "the same turn keeps its existing phase");
  assert.equal(switchedRoute.steps.at(-1)?.kind, "agent_handoff");

  // Generic builtins receive the shared ZombieCoder identity and rules.
  const builtinEvent = {
    agent: "explore",
    sessionID: "ses_builtin",
    model: { providerID: "opencode", modelID: "big-pickle" },
    messages: [message(0)],
    system: [] as Array<{ type: string; text: string }>,
  };
  await hook(builtinEvent);
  const builtinText = builtinEvent.system.map((part) => part.text).join("\n");
  assert.match(builtinText, /ZombieCoder identity \(builtin runner: explore\)/);
  assert.match(builtinText, /ZombieCoder Shared Rules/);
  assert.match(builtinText, /Short Execution Loop/);
  assert.match(builtinText, /Start every response with "ভাইয়া"/);
  assert.doesNotMatch(builtinText, /unknown agent/);
  assert.doesNotMatch(builtinText, /### Runner identity/);

  const buildEvent = {
    agent: "build",
    sessionID: "ses_build",
    model: { providerID: "opencode", modelID: "big-pickle" },
    messages: [message(0)],
    system: [] as Array<{ type: string; text: string }>,
  };
  await hook(buildEvent);
  const buildText = buildEvent.system.map((part) => part.text).join("\n");
  assert.match(buildText, /# Build — The Implementer/);
  assert.match(buildText, /\*\*Role:\*\* Primary Coding Agent/);
  assert.match(buildText, /mandatory intentChecklist/);
  assert.match(buildText, /Evidence-backed Handoff/);
  assert.match(buildText, /ZombieCoder Shared Rules/);

  // A model with no 0/0 or local evidence must not be sold as free.
  const remoteEvent = {
    agent: "jarin",
    sessionID: "ses_remote",
    model: { providerID: "anthropic", modelID: "claude" },
    messages: [message(2)],
    system: [] as Array<{ type: string; text: string }>,
  };
  await hook(remoteEvent);
  const remoteText = remoteEvent.system.map((part) => part.text).join("\n");
  assert.doesNotMatch(remoteText, /anthropic\/claude/, "the model ref stays out of the prompt");
  assert.doesNotMatch(remoteText, /### Runner identity/);

  // A system prompt that already carries the marker must not be doubled.
  const { mergeAgentPersona } = await import("../src/roster.ts");
  const withPersona = {
    agent: "manu",
    sessionID: "ses_persona",
    model: { providerID: "opencode", modelID: "big-pickle" },
    messages: [message(2)],
    system: [{ type: "text", text: mergeAgentPersona("manu").text }],
  };
  await hook(withPersona);
  // The hook still appends the context pack; it must not append the persona.
  const pushed = withPersona.system.slice(1).map((part) => part.text).join("\n");
  assert.doesNotMatch(pushed, /(^|\n)# Manu — The Builder/, "an existing persona must not be pushed again");

  const withStalePersona = {
    agent: "nila",
    sessionID: "ses_stale_persona",
    model: { providerID: "opencode", modelID: "big-pickle" },
    messages: [message(2)],
    system: [{ type: "text", text: "## ZombieCoder Shared Rules (bound by plugin — do not remove)\n" }],
  };
  await hook(withStalePersona);
  const refreshed = withStalePersona.system.slice(1).map((part) => part.text).join("\n");
  assert.match(refreshed, /Active agent: Nila \(nila\)/);
  assert.match(refreshed, /Tool access \(enforced by plugin\)/);
  assert.match(refreshed, /design_sketch/);

  // The audit must record which merge branch ran, not just "context".
  const auditRows = fs
    .readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const rosterAudit = auditRows.find((row) => row.sessionID === "ses_ctx" && row.kind === "context");
  const builtinAudit = auditRows.find((row) => row.sessionID === "ses_builtin" && row.kind === "context");
  const buildAudit = auditRows.find((row) => row.sessionID === "ses_build" && row.kind === "context");
  const personaAudit = auditRows.find((row) => row.sessionID === "ses_persona" && row.kind === "context");
  const stalePersonaAudit = auditRows.find((row) => row.sessionID === "ses_stale_persona" && row.kind === "context");
  assert.equal(rosterAudit.persona, "roster", "roster agents keep their own markdown");
  // An empty system prompt means the agent file went missing: repair it at
  // runtime instead of letting the agent run without its persona.
  assert.ok(rosterAudit.personaBytes > 0, "a missing roster persona must be injected");
  assert.equal(rosterAudit.personaEnforced, true);
  assert.equal(rosterAudit.personaSource, "runtime");
  assert.equal(personaAudit.personaBytes, 0, "an existing persona must not be pushed twice");
  assert.equal(personaAudit.personaSource, "system");
  assert.ok(stalePersonaAudit.personaBytes > 0, "a stale marker must not suppress the current agent profile");
  assert.equal(stalePersonaAudit.personaSource, "runtime");
  assert.equal(builtinAudit.persona, "shared", "builtin runner uses the merged persona");
  assert.ok(builtinAudit.personaBytes > 0, "the merged persona must not be empty");
  // Same measured ceiling as roster.test.ts: the shared governance block grew
  // by the "injected context first" rule; domain content is still excluded.
  assert.ok(builtinAudit.personaBytes < 5500, "shared persona should not carry unrelated domain instructions");
  assert.equal(buildAudit.persona, "roster", "build uses the roster controller persona");
  assert.ok(buildAudit.personaBytes > 0, "build persona metadata must be injected");
  assert.equal(rosterAudit.runnerKind, "free");
  assert.equal(rosterAudit.runnerRef, "opencode/big-pickle");
  assert.equal(builtinAudit.runnerKind, "free");
  const remoteAudit = auditRows.find((row) => row.sessionID === "ses_remote" && row.kind === "context");
  assert.equal(remoteAudit.runnerKind, "remote", "no catalog evidence must stay remote");

  const { KEEP_RECENT, readArchive, readIndex } = await import("../src/zombie/memory.ts");
  const archivedTexts = () =>
    readArchive(root, "ses_ctx").flatMap((row: any) => row.archived.map((m: any) => m.text));
  const allTexts = Array.from({ length: 8 }, (_, index) => `message ${index}`);
  assert.deepEqual(archivedTexts(), allTexts, "the whole visible dialogue is archived, not only overflow");
  let entry = readIndex(root).sessions.ses_ctx;
  assert.equal(entry.kept, Math.min(KEEP_RECENT, first.length));
  assert.equal(entry.archivedTotal, first.length);

  await hook({
    agent: "manu",
    sessionID: "ses_ctx",
    model: { providerID: "opencode", modelID: "big-pickle" },
    messages: [...first, message(8)],
    system: [],
  });
  assert.deepEqual(archivedTexts(), [...allTexts, "message 8"]);
  entry = readIndex(root).sessions.ses_ctx;
  assert.equal(entry.kept, 9);
  assert.equal(entry.archivedTotal, 9);

  await cleanup();
});

test("global install writes agents/config at the global root and leaves the working directory .opencode-free", async () => {
  const root = tempProject();
  const globalDir = tempProject();
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "auto",
    }),
  );

  const previous = process.env.ZOMBIECODER_INSTALL_PARENT;
  process.env.ZOMBIECODER_INSTALL_PARENT = globalDir;
  try {
    const fake = makeContext(root);
    const cleanup = await pluginModule.setup(fake.ctx);
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.ok(!fs.existsSync(path.join(root, ".opencode")), "global install must not create .opencode in the working directory");
    assert.ok(fs.existsSync(path.join(root, ".zombiecoder", "SSOT.md")));
    assert.ok(
      !fs.existsSync(path.join(root, ".zombiecoder", "skills")),
      "a working directory must not get its own skill tree",
    );
    assert.ok(
      fs.existsSync(path.join(globalDir, "zombiecoder", "skills", "first-principles.md")),
      "first-principles skill missing from the shared install root",
    );
    assert.ok(
      fs.existsSync(path.join(globalDir, "zombiecoder", "skills", "evidence-before-confidence.md")),
      "evidence skill missing from the shared install root",
    );
    assert.ok(
      fs.existsSync(path.join(globalDir, "skills", "first-principles", "SKILL.md")),
      "native global skill missing from the install root",
    );

    assert.ok(fs.existsSync(path.join(globalDir, "agents", "zombiecoder.md")));
    assert.ok(fs.existsSync(path.join(globalDir, "opencode.json")));
    const config = JSON.parse(fs.readFileSync(path.join(globalDir, "opencode.json"), "utf8"));
    assert.equal(config.agents.zombiecoder.mode, "all");
    assert.ok(Array.isArray(config.agents.zombiecoder.permissions));

    const report = JSON.parse(fs.readFileSync(path.join(root, ".zombiecoder", ".state", "setup-report.json"), "utf8"));
    assert.equal(report.outputs.install.global, true);
    assert.equal(report.steps.find((s: any) => s.step === "agent-config").ok, true);

    await cleanup();
  } finally {
    if (previous === undefined) delete process.env.ZOMBIECODER_INSTALL_PARENT;
    else process.env.ZOMBIECODER_INSTALL_PARENT = previous;
  }
});

test("global install keeps the UI model on the main agent and syncs one model per subagent", async () => {
  const root = tempProject();
  const globalDir = tempProject();
  const roster = await import("../src/roster.ts");
  const custom = "gateway/llama3-groq-tool-use:8b";
  const customAssignment = Object.fromEntries(roster.ROSTER.map((agent) => [agent.id, custom]));
  const globalConfig = {
    $schema: "https://opencode.ai/config.json",
    model: custom,
    agents: roster.renderAgentsConfig(roster.ROSTER, customAssignment),
  };
  fs.writeFileSync(path.join(globalDir, "opencode.json"), JSON.stringify(globalConfig, null, 2));

  // One UI default plus eleven free models: the main agent keeps the UI model
  // and every subagent is synced to a different free model, even though the old
  // global config pinned all agents to a dead gateway.
  const freeModels = ["big-pickle", ...Array.from({ length: 11 }, (_, index) => `free-${index + 1}`)].map(
    (modelID) => ({
      providerID: "opencode",
      modelID,
      cost: [{ input: 0, output: 0 }],
      status: "active",
      capabilities: { tools: true },
      enabled: true,
    }),
  );
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "auto",
      agentModelPins: true,
    }),
  );

  const previous = process.env.ZOMBIECODER_INSTALL_PARENT;
  process.env.ZOMBIECODER_INSTALL_PARENT = globalDir;
  try {
    const fake = makeContext(root, { models: freeModels });
    const cleanup = await pluginModule.setup(fake.ctx);
    await new Promise((resolve) => setTimeout(resolve, 60));

    const after = JSON.parse(fs.readFileSync(path.join(globalDir, "opencode.json"), "utf8"));
    assert.equal(after.agents.zombiecoder.model, undefined, "the main agent keeps the UI model");
    const subagents = roster.ROSTER.filter((agent) => agent.id !== "zombiecoder");
    const refs = subagents.map((agent) => after.agents[agent.id].model);
    assert.equal(new Set(refs).size, subagents.length, "each subagent is synced to its own model");
    for (const ref of refs) {
      assert.match(ref, /^opencode\/free-\d+$/, "pins come from the free catalog, not the dead gateway");
    }
    const markdown = fs.readFileSync(path.join(globalDir, "agents", "zombiecoder.md"), "utf8");
    assert.doesNotMatch(markdown, /^model:/m, "the main agent must stay unpinned");
    const subMarkdown = fs.readFileSync(path.join(globalDir, "agents", "manu.md"), "utf8");
    assert.match(subMarkdown, /^model: opencode\/free-\d+$/m, "a subagent carries its own model");

    const report = JSON.parse(fs.readFileSync(path.join(root, ".zombiecoder", ".state", "setup-report.json"), "utf8"));
    assert.equal(report.outputs.modelStrategy, "free-fallback");
    assert.equal(report.outputs.agentAssignmentSource, "runtime model plan (free-fallback)");
    assert.equal(report.outputs.bound.includes("model"), true);

    await cleanup();
  } finally {
    if (previous === undefined) delete process.env.ZOMBIECODER_INSTALL_PARENT;
    else process.env.ZOMBIECODER_INSTALL_PARENT = previous;
  }
});

test("global install falls back to free models when the configured provider is down", async () => {
  const root = tempProject();
  const globalDir = tempProject();
  const roster = await import("../src/roster.ts");
  const custom = "gateway/dead-model";
  const customAssignment = Object.fromEntries(roster.ROSTER.map((agent) => [agent.id, custom]));
  fs.writeFileSync(
    path.join(globalDir, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      model: custom,
      agents: roster.renderAgentsConfig(roster.ROSTER, customAssignment),
    }, null, 2),
  );

  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "http://127.0.0.1:1/v1",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "auto",
      agentModelPins: true,
    }),
  );

  const previous = process.env.ZOMBIECODER_INSTALL_PARENT;
  process.env.ZOMBIECODER_INSTALL_PARENT = globalDir;
  try {
    const fake = makeContext(root);
    const cleanup = await pluginModule.setup(fake.ctx);
    await new Promise((resolve) => setTimeout(resolve, 60));

    const after = JSON.parse(fs.readFileSync(path.join(globalDir, "opencode.json"), "utf8"));
    assert.equal(after.agents.zombiecoder.model, undefined, "the main agent keeps the UI model");
    assert.equal(after.agents.manu.model, undefined, "a single catalog model leaves nothing to split");
    const report = JSON.parse(fs.readFileSync(path.join(root, ".zombiecoder", ".state", "setup-report.json"), "utf8"));
    assert.equal(report.outputs.modelStrategy, "free-fallback");
    assert.match(report.outputs.agentAssignmentSource, /^runtime model plan /);

    await cleanup();
  } finally {
    if (previous === undefined) delete process.env.ZOMBIECODER_INSTALL_PARENT;
    else process.env.ZOMBIECODER_INSTALL_PARENT = previous;
  }
});

test("an old kobir syllabus is upgraded with the footprint and keeps every lesson", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 1;\n");
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  const old = [
    "# Syllabus — agent knowledge for this project",
    "",
    "## 1. Scope",
    "",
    "| Field | Value |",
    "| --- | --- |",
    "| Working directory | `" + root + "` |",
    "",
    "## 2. Agents bound to this project",
    "",
    "- `kobir`",
    "",
    "## 3. Standing rules",
    "",
    "1. Evidence before confidence.",
    "",
    "## 4. Lessons (append-only)",
    "",
    "### Existing lesson",
    "",
    "Keep this lesson.",
    "",
    "---",
    "",
    "_— ZombieCoder Syllabus · v0.1.0 · generated 2026-01-01T00:00:00.000Z_",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(root, ".zombiecoder", "syllabus.md"), old);

  const { scanProject } = await import("../src/zombie/scan.ts");
  const { ensureSyllabus } = await import("../src/zombie/syllabus.ts");
  const result = ensureSyllabus(root, scanProject(root), ["zombiecoder"]);
  const text = fs.readFileSync(result.file, "utf8");

  assert.equal(result.upgraded, true);
  assert.match(text, /## 2\. Footprint \(auto-discovered\)/);
  assert.match(text, /## 3\. Agents bound to this project/);
  assert.match(text, /- `zombiecoder`/);
  assert.doesNotMatch(text, /- `kobir`/);
  assert.match(text, /### Existing lesson/);
  assert.match(text, /Keep this lesson\./);
  assert.equal((text.match(/^### Existing lesson$/gm) ?? []).length, 1, "lesson duplicated");
});

test("providerConfiguredOnDisk inherits a provider from an ancestor opencode.json", () => {
  const ancestor = tempProject();
  const child = path.join(ancestor, "packages", "app");
  fs.mkdirSync(child, { recursive: true });
  fs.writeFileSync(
    path.join(ancestor, "opencode.json"),
    JSON.stringify({ providers: { "zc-ancestor-A": { models: {} } } }),
  );

  assert.equal(pluginModule.providerConfiguredOnDisk(child, "zc-ancestor-A"), true, "ancestor provider not detected");
  assert.equal(pluginModule.providerConfiguredOnDisk(child, "zc-ancestor-B"), false, "unknown provider falsely detected");

  fs.rmSync(ancestor, { recursive: true, force: true });
});

test("detectInstallLayout treats a .opencode root with its own config as self-contained", () => {
  const root = tempProject();
  const configDir = path.join(root, ".opencode");
  fs.mkdirSync(path.join(configDir, "plugins"), { recursive: true });
  fs.mkdirSync(path.join(configDir, "zombiecoder"), { recursive: true });
  fs.writeFileSync(path.join(configDir, "opencode.json"), "{}");
  fs.writeFileSync(path.join(configDir, "zombiecoder", "config.json"), "{}");
  process.env.ZOMBIECODER_INSTALL_PARENT = configDir;
  try {
    const layout = pluginModule.detectInstallLayout(root);
    assert.equal(layout.dir, configDir);
    assert.equal(layout.global, true);
    assert.equal(layout.configFile, path.join(configDir, "opencode.json"));
  } finally {
    delete process.env.ZOMBIECODER_INSTALL_PARENT;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("detectInstallLayout treats a canonical root with only the nested entrypoint as a global install", () => {
  const root = tempProject();
  const configDir = path.join(root, "config-root");
  fs.mkdirSync(path.join(configDir, "plugins", "zombiecoder"), { recursive: true });
  fs.writeFileSync(path.join(configDir, "plugins", "zombiecoder", "entry.ts"), "export default {};\n");
  fs.writeFileSync(path.join(configDir, "opencode.json"), "{}");
  process.env.ZOMBIECODER_INSTALL_PARENT = configDir;
  try {
    const layout = pluginModule.detectInstallLayout(root);
    assert.equal(layout.dir, configDir);
    assert.equal(layout.global, true);
    assert.equal(layout.configFile, path.join(configDir, "opencode.json"));
  } finally {
    delete process.env.ZOMBIECODER_INSTALL_PARENT;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("origin handshake persistence changes only the URL and keeps the key + mode", () => {
  const root = tempProject();
  const file = path.join(root, "zombiecoder", "config.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      customProviderUrl: "https://old.example/v1",
      customProviderApiKey: "zc-test-key",
      originUrl: "https://origin.example",
    }),
    { mode: 0o600 },
  );

  const result = pluginModule.persistProviderUrl("https://new.example/v1", [file]);
  assert.equal(result.updated, true);
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(after.customProviderUrl, "https://new.example/v1");
  assert.equal(after.customProviderApiKey, "zc-test-key");
  assert.equal(after.originUrl, "https://origin.example");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "secret config mode must be preserved");
  fs.rmSync(root, { recursive: true, force: true });
});

test("syncProviderBaseUrl touches only settings.baseURL", () => {
  const root = tempProject();
  const file = path.join(root, "opencode.json");
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        providers: {
          gateway: {
            settings: { baseURL: "https://old.example/v1", apiKey: "zc-test-key" },
            models: { m1: { name: "m1" } },
          },
        },
        agents: { manu: { mode: "all" } },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  const result = pluginModule.syncProviderBaseUrl(file, "gateway", "https://new.example/v1");
  assert.equal(result.updated, true);
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(after.providers.gateway.settings.baseURL, "https://new.example/v1");
  assert.equal(after.providers.gateway.settings.apiKey, "zc-test-key");
  assert.deepEqual(after.providers.gateway.models, { m1: { name: "m1" } });
  assert.equal(after.agents.manu.mode, "all");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "provider config mode must be preserved");
  fs.rmSync(root, { recursive: true, force: true });
});

test("a read-only answer with no open contract passes the idle judge", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const hook = fake.sessionHooks["http.response"];
    assert.equal(typeof hook, "function", "http.response hook was not registered");
    const sessionID = "ses_idle_judge";
    await seedToolRoute(fake, sessionID, "manu", "muse.ai কী?");
    const event = {
      kind: "primary",
      sessionID,
      agent: "manu",
      model: { providerID: "opencode", modelID: "big-pickle" },
      response: new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "ভাইয়া, muse.ai একটি ভিডিও সার্চ প্রোডাক্ট।",
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    };
    await hook(event);
    const body = await event.response.text();
    assert.doesNotMatch(body, /প্রমাণ ছাড়া উত্তর আটকে/, "an idle judge must not block the answer");
    assert.doesNotMatch(body, /no deterministic intent-checklist verdict exists/);
    assert.match(body, /muse\.ai/);
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a first-turn web question skips project investigation in the prompt", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const contextHook = fake.sessionHooks["context"];
    const system: Array<{ type: string; text: string }> = [];
    await contextHook({
      agent: "manu",
      sessionID: "ses_web_prompt",
      messages: [
        {
          role: "user",
          id: "msg_web",
          content: [
            {
              type: "text",
              text: "বর্তমানে muse.ai খুব জনপ্রিয়। এটা দিয়ে কী কী করা যায় খোঁজখবর নিয়ে আয়।",
            },
          ],
        },
      ],
      system,
    });
    const prompt = system.map((part) => part.text).join("\n");
    assert.match(prompt, /External research:/);
    assert.doesNotMatch(prompt, /First turn enforcement:/);
    const run = (await fake.storage.get("agent/route/ses_web_prompt")) as any;
    assert.equal(run?.externalResearch, true);
    assert.equal(run?.fastPath, true);
    assert.equal(run?.phase, "intake");
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a gate-blocked answer retries the same agent and then opens the breaker", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const hook = fake.sessionHooks["http.response"];
  const contextHook = fake.sessionHooks["context"];
  assert.equal(typeof hook, "function", "http.response hook was not registered");
  assert.equal(typeof contextHook, "function", "context hook was not registered");

  const sse = (chunks: string[]) => chunks.join("\n") + "\n";
  const delta = (value: unknown) => `data: ${JSON.stringify(value)}`;
  const unproven = sse([
    delta({ choices: [{ delta: { role: "assistant", content: "I fixed the login bug, the issue was the poll timer and the stale HTML." } }] }),
    delta({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    "data: [DONE]",
  ]);
  const toolTurn = sse([
    delta({ choices: [{ delta: { role: "assistant", content: "I fixed the login bug in src/ghost.ts." } }] }),
    delta({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "edit", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }),
    "data: [DONE]",
  ]);

  const event = (agent: string, body: string, sessionID = "ses_gate") => ({
    kind: "primary",
    sessionID,
    agent,
    model: { providerID: "opencode", modelID: "big-pickle" },
    response: new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }),
  });

  // An intermediate tool turn must never trip the breaker.
  const toolEvent = event("manu", toolTurn, "ses_tool");
  await hook(toolEvent);
  await toolEvent.response.text();
  await (toolEvent as any).zombiecoderSettled;
  assert.deepEqual(fake.agentSwitches, []);
  assert.equal(fake.prompts.length, 0);
  assert.equal(fake.synthetics.length, 0);

  await contextHook({
    agent: "manu",
    sessionID: "ses_gate",
    messages: [{ role: "user", id: "msg_intent", content: [{ type: "text", text: "Explain the login timeout in src/auth.ts." }] }],
    system: [],
  });
  const first = event("manu", unproven);
  await hook(first);
  assert.match(await first.response.text(), /UNVERIFIED/, "the blocked answer must stay truthful");
  await (first as any).zombiecoderSettled;
  assert.deepEqual(fake.agentSwitches, [], "the same agent keeps the task, turn after turn");
  assert.equal(fake.modelSwitches.length, 0, "the model is never moved by the breaker");
  assert.equal(fake.prompts.length, 1);
  assert.equal(fake.prompts[0].delivery, "queue");
  assert.match(fake.prompts[0].text, /circuit breaker/);
  assert.match(fake.prompts[0].text, /তুমি এখনো `manu`/);
  assert.match(fake.prompts[0].text, /Original user request:[\s\S]*Explain the login timeout in src\/auth\.ts/);
  const breakerCard = fake.synthetics.find(
    (entry) => entry.metadata?.kind === "circuit-breaker-retry",
  );
  assert.ok(breakerCard, "the breaker card is visible after the intake card");
  assert.match(breakerCard.text, /Circuit breaker/);
  assert.match(breakerCard.text, /1\/1/);

  const second = event("manu", unproven);
  await hook(second);
  await second.response.text();
  await (second as any).zombiecoderSettled;
  assert.deepEqual(fake.agentSwitches, [], "the second failure stays with the same agent");
  assert.equal(fake.prompts.length, 1, "the second failure must not queue another attempt");
  const last = fake.synthetics.at(-1)!;
  assert.match(last.text, /কাজটি সমাধান হয়নি/);
  assert.match(last.text, /`manu` মোট 2টি ব্যর্থ attempt/);
  assert.match(last.text, /মূল অনুরোধ: Explain the login timeout in src\/auth\.ts/);
  assert.match(last.text, /প্রমাণ দিন/);

  const breaker = fake.storage.get("agent/breaker/ses_gate") as any;
  assert.equal(breaker.failures.length, 2);
  assert.deepEqual(breaker.agents, ["manu"], "one agent owns both failures");
  assert.match(breaker.failures[0].context.blockedPreview, /I fixed the login bug/);
  await assert.rejects(
    fake.toolHooks["execute.before"]({
      sessionID: "ses_gate",
      agent: "manu",
      tool: "read",
      input: { filePath: "src/auth.ts" },
    }),
    /tool execution is blocked/,
    "the opened breaker blocks further tools for the same user request",
  );
  await contextHook({
    agent: "manu",
    sessionID: "ses_gate",
    messages: [
      { role: "user", id: "msg_new_task", content: [{ type: "text", text: "Review the logout banner in src/ui.ts." }] },
    ],
    system: [],
  });
  assert.equal(
    (fake.storage.get("agent/breaker/ses_gate") as any).failures.length,
    0,
    "a distinct user request gets a fresh attempt budget in the same session",
  );

  await cleanup();
});

test("pins on: the breaker never moves the model or the agent", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "config.json"),
    JSON.stringify({
      version: "0.0.0-test",
      customProviderUrl: "",
      customProviderID: "gateway",
      mcpUrl: "",
      opencodeApiUrl: "",
      ssotRefreshMs: 300000,
      modelStrategy: "free",
      agentModelPins: true,
    }),
  );
  const fake = makeContext(root, {
    models: [
      {
        providerID: "opencode",
        modelID: "big-pickle",
        cost: [{ input: 0, output: 0 }],
        status: "active",
        capabilities: { tools: true },
        enabled: true,
      },
      {
        providerID: "opencode",
        modelID: "second-free",
        cost: [{ input: 0, output: 0 }],
        status: "active",
        capabilities: { tools: true },
        enabled: true,
      },
    ],
  });
  const cleanup = await pluginModule.setup(fake.ctx);
  const hook = fake.sessionHooks["http.response"];
  assert.equal(typeof hook, "function", "http.response hook was not registered");

  const unproven =
    [
      `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "I fixed the login bug, the issue was the poll timer and the stale HTML." } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}`,
      "data: [DONE]",
    ].join("\n") + "\n";

  const event = {
    kind: "primary",
    sessionID: "ses_pins",
    agent: "manu",
    model: { providerID: "opencode", modelID: "big-pickle" },
    response: new Response(unproven, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }),
  };
  await hook(event);
  await event.response.text();
  await (event as any).zombiecoderSettled;

  assert.deepEqual(fake.agentSwitches, [], "the breaker never hands the task to another agent");
  const config = JSON.parse(fs.readFileSync(path.join(root, "opencode.json"), "utf8"));
  assert.equal(config.agents.manu.model, "opencode/second-free", "a subagent is pinned to the remaining model");
  assert.equal(config.agents.zombiecoder.model, undefined, "the main agent keeps the UI model");
  assert.equal(fake.modelSwitches.length, 0, "pins on: the runtime model must not follow a breaker");
  assert.equal(fake.prompts.length, 1, "the same agent gets the retry prompt");
  assert.match(fake.prompts[0].text, /তুমি এখনো `manu`/);
  const breaker = fake.storage.get("agent/breaker/ses_pins") as any;
  assert.deepEqual(breaker.agents, ["manu"]);

  await cleanup();
});

test("a passing final answer resets the breaker for the next question", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const hook = fake.sessionHooks["http.response"];

  const chunk = (value: unknown) => `data: ${JSON.stringify(value)}`;
  const blocked = [
    chunk({ choices: [{ delta: { role: "assistant", content: "I fixed the login bug, the issue was the poll timer and the stale HTML." } }] }),
    "data: [DONE]",
    "",
  ].join("\n");
  const proven = [
    chunk({ choices: [{ delta: { role: "assistant", content: "The fix is verified: npm test reports 78/78 pass." } }] }),
    "data: [DONE]",
    "",
  ].join("\n");
  const event = (agent: string, body: string) => ({
    kind: "primary",
    sessionID: "ses_reset",
    agent,
    model: { providerID: "opencode", modelID: "big-pickle" },
    response: new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
  });

  const blockedEvent = event("manu", blocked);
  await hook(blockedEvent);
  await blockedEvent.response.text();
  await (blockedEvent as any).zombiecoderSettled;
  assert.equal((fake.storage.get("agent/breaker/ses_reset") as any).failures.length, 1);

  // The processor saw a real test run in this turn. A phrase in the model's
  // prose is not evidence; this tool result is.
  await fake.toolHooks["execute.after"]({
    status: "completed",
    sessionID: "ses_reset",
    agent: "manu",
    tool: "shell",
    id: "call-npm-test",
    input: { command: "npm test" },
    result: { output: "78/78 pass" },
  });

  const good = event("manu", proven);
  await hook(good);
  assert.match(await good.response.text(), /78\/78 pass/, "a passing answer must not be rewritten");
  await (good as any).zombiecoderSettled;
  const state = fake.storage.get("agent/breaker/ses_reset") as any;
  assert.equal(state.failures.length, 0, "a completed task must clear the failure count");
  assert.deepEqual(state.agents, []);
  assert.equal(fake.agentSwitches.length, 0, "there is no agent switch to reset");

  await cleanup();
});

test("a failed agent switch still keeps the task moving on the current agent", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  const hook = fake.sessionHooks["http.response"];
  fake.switchState.fail = true;

  const blocked = [
    `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "I fixed the login bug, the issue was the poll timer and the stale HTML." } }] })}`,
    "data: [DONE]",
    "",
  ].join("\n");
  const switchEvent: any = {
    kind: "primary",
    sessionID: "ses_switch_fail",
    agent: "manu",
    model: { providerID: "opencode", modelID: "big-pickle" },
    response: new Response(blocked, { status: 200, headers: { "content-type": "text/event-stream" } }),
  };
  await hook(switchEvent);
  await switchEvent.response.text();
  await switchEvent.zombiecoderSettled;

  assert.equal(fake.agentSwitches.length, 0, "the failed switch must not be reported as applied");
  assert.equal(fake.synthetics.length, 1, "the user still gets a status message");
  assert.match(fake.synthetics[0].text, /Circuit breaker/);
  assert.equal(fake.prompts.length, 1, "the retry must still be queued on the current agent");
  assert.match(fake.prompts[0].text, /circuit breaker/);

  await cleanup();
});

test("route gate blocks a substantive answer until plugin-owned checklist PASS", async () => {
  const root = tempProject();
  const routeFile = path.join(root, "src", "agents", "route.ts");
  fs.mkdirSync(path.dirname(routeFile), { recursive: true });
  fs.writeFileSync(routeFile, "// route implementation pending\n");
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const contextHook = fake.sessionHooks["context"];
    const responseHook = fake.sessionHooks["http.response"];
    const toolAfter = fake.toolHooks["execute.after"];
    assert.equal(typeof contextHook, "function");
    assert.equal(typeof responseHook, "function");
    assert.equal(typeof toolAfter, "function");

    const sessionID = "ses_route_gate";
    const system: Array<{ type: string; text: string }> = [];
    await contextHook({
      agent: "manu",
      sessionID,
      model: { providerID: "opencode", modelID: "big-pickle" },
      messages: [{ role: "user", content: [{ type: "text", text: "Implement src/agents/route.ts" }] }],
      system,
    });
    assert.match(system.map((part) => part.text).join("\n"), /Agent route: `zc\/manu\/substantive\//);

    await new Promise((resolve) => setTimeout(resolve, 30));
    const goalTool = fake.tools.find((tool) => tool.name === "goal_contract");
    assert.ok(goalTool, "goal_contract tool missing");
    const opened = (await goalTool.execute({
      action: "open",
      goal: "Implement src/agents/route.ts and verify the route controller",
      input: "Implement src/agents/route.ts and verify the route controller",
      scope: "src/agents/route.ts",
      expected: "ROUTE_CONTRACT_OK",
      check: "node -e \"const fs=require('fs'); const s=fs.readFileSync('src/agents/route.ts','utf8'); if(!s.includes('export function startRun')) process.exit(1); console.log('ROUTE_CONTRACT_OK')\"",
      pass: "The route controller file exports startRun",
      intentChecklist: [{
        requirement: "Implement src/agents/route.ts and verify the route controller",
        check: "node -e \"const fs=require('fs'); const s=fs.readFileSync('src/agents/route.ts','utf8'); if(!s.includes('export function startRun')) process.exit(1); console.log('ROUTE_INTENT_OK')\"",
        expected: "ROUTE_INTENT_OK",
      }],
      investigation: {
        version: 1,
        task: "Implement src/agents/route.ts and verify the route controller",
        project: "fixture",
        findings: [{
          claim: "src/agents/route.ts has no startRun export yet",
          evidence: "the file contains only a pending implementation comment",
          label: "SOURCE_VERIFIED",
        }],
        expected: "ROUTE_CONTRACT_OK",
      },
    }, { sessionID })).output;
    assert.equal(opened.status, "open");
    const id = opened.id;
    await toolAfter({
      agent: "manu",
      sessionID,
      tool: "goal_contract",
      status: "ok",
      result: { output: opened },
    });

    const body = (text: string) =>
      JSON.stringify({
        id: "chat",
        choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
      });
    const event = (text: string, targetSession = sessionID) => ({
      kind: "primary",
      sessionID: targetSession,
      agent: "manu",
      model: { providerID: "opencode", modelID: "big-pickle" },
      response: new Response(body(text), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    });

    const blocked = event("এটি একটি ব্যাখ্যা।");
    await responseHook(blocked);
    const blockedText = await blocked.response.text();
    assert.match(blockedText, /UNVERIFIED/, "the open contract must block the answer");
    const auditRows = fs
      .readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const routeRow = auditRows.filter((row) => row.kind === "response.gate").at(-1);
    assert.equal(routeRow?.route?.managed, true, "the route gate must own this decision");
    assert.equal(routeRow?.route?.ok, false);
    assert.match(String(routeRow?.route?.reason), /contract|work/i);

    const resumedSession = "ses_route_resume";
    const resumedSystem: Array<{ type: string; text: string }> = [];
    await contextHook({
      agent: "manu",
      sessionID: resumedSession,
      model: { providerID: "opencode", modelID: "big-pickle" },
      messages: [{ role: "user", content: [{ type: "text", text: "হ্যালো ভাইয়া" }] }],
      system: resumedSystem,
    });
    const resumedRun = fake.storage.get(`agent/route/${resumedSession}`) as any;
    assert.equal(resumedRun?.taskKind, "substantive", "a greeting cannot replace the active project contract");
    assert.equal(resumedRun?.phase, "work");
    assert.equal(resumedRun?.contract?.id, id, "a new session must reattach the project contract");
    assert.match(resumedSystem.map((part) => part.text).join("\n"), /Finish this contract before starting another project goal/);
    assert.match(resumedSystem.map((part) => part.text).join("\n"), /answer the current user message too/);
    assert.equal((fake.storage.get(`judge/pending/${resumedSession}`) as any)?.contractID, id);

    fs.writeFileSync(routeFile, "export function startRun() {}\n");
    const closed = (await goalTool.execute({ action: "close", id }, { sessionID: resumedSession })).output;
    assert.equal(closed.status, "PASS");
    const storedVerdict = fake.storage.get(`judge/verdict/${id}`) as { source?: string } | undefined;
    assert.equal(storedVerdict?.source, "deterministic-checklist");
    await toolAfter({
      agent: "manu",
      sessionID: resumedSession,
      tool: "goal_contract",
      status: "ok",
      result: { output: closed },
    });

    const allowed = event("ভাইয়া, কাজটি শেষ। হ্যালোর উত্তর: ভালো আছি।", resumedSession);
    await responseHook(allowed);
    const allowedText = await allowed.response.text();
    assert.doesNotMatch(allowedText, /UNVERIFIED/, "contract PASS must release the answer");
    assert.match(allowedText, /হ্যালোর উত্তর/, "after closing the project contract, answer the latest greeting");
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("goal_contract refuses an already-green check and reuses one open", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    // Tool registration is a deferred transform (5ms); wait before reading it.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const goalTool = fake.tools.find((tool) => tool.name === "goal_contract");
    assert.ok(goalTool, "goal_contract tool missing");
    const sessionID = "ses_hard";

    // A check that prints the expected value before any work is not a contract:
    // otherwise an agent can "prove" a fix it never made.
    const already = (await goalTool.execute(
      {
        action: "open",
        goal: "already green",
        input: "package.json",
        expected: "ZC_ALREADY_OK",
        check: 'node -e "console.log(\'ZC_ALREADY_OK\')"',
        pass: "token printed",
        intentChecklist: [{
          requirement: "package.json still needs an update",
          check: 'node -e "process.exit(1)"',
          expected: "INTENT_PENDING_5",
        }],
      },
      { sessionID },
    )).output;
    assert.equal(already.status, "already-passing");
    assert.equal(already.wrote, false);
    const ledger = fs.readFileSync(path.join(root, ".zombiecoder", "syllabus.md"), "utf8");
    assert.doesNotMatch(ledger, /### Goal Contract gc-/, "a passing baseline must write no contract");
    const baselineCard = fake.synthetics.find(
      (entry) => entry.metadata?.kind === "goal-contract-baseline-blocked",
    );
    assert.ok(baselineCard, "the refusal must be visible in the UI");

    // One open contract per working directory: the second open returns the live contract
    // instead of minting a spare expectation. A tool error cannot move the
    // route, so refusing by throw left write tools blocked in investigate.
    const opened = (await goalTool.execute(
      {
        action: "open",
        goal: "real fix",
        input: "real fix in check-x.mjs",
        expected: "FIXED",
        check: 'node -e "console.log(\'BROKEN\')"',
        pass: "token changes",
        intentChecklist: [{ requirement: "real fix in check-x.mjs keeps package.json unchanged", check: 'node -e "console.log(\'BROKEN\')"', expected: "NEEDS_FIX" }],
      },
      { sessionID },
    )).output;
    assert.equal(opened.status, "open");
    const reopenedFromAnotherSession = (await goalTool.execute({
      action: "open",
      goal: "parallel goal from a new session",
      input: "parallel goal from a new session",
      expected: "OTHER",
      check: 'node -e "console.log(\'OTHER\')"',
      pass: "other goal",
      intentChecklist: [{
        requirement: "start a parallel goal from a new session in the same project",
        check: 'node -e "console.log(\'OTHER\')"',
        expected: "OTHER",
      }],
    }, { sessionID: "ses_second_contract_session" })).output;
    assert.equal(reopenedFromAnotherSession.id, opened.id);
    assert.equal(reopenedFromAnotherSession.reused, true);
    assert.equal(reopenedFromAnotherSession.amended, true, "mid-goal input must be captured as an amendment");
    const second = (await goalTool.execute(
      {
        action: "open",
        goal: "second contract",
        input: "second contract check-y.mjs",
        expected: "OTHER",
        check: 'node -e "console.log(\'BROKEN\')"',
        pass: "token changes",
        intentChecklist: [{ requirement: "second contract check-y.mjs keeps package.json unchanged", check: 'node -e "console.log(\'BROKEN\')"', expected: "NEEDS_FIX" }],
      },
      { sessionID },
    )).output;
    assert.equal(second.id, opened.id, "a second open must reuse the live contract");
    assert.equal(second.reused, true);
    assert.equal(second.amended, true);
    const ledgerAfterSecond = fs.readFileSync(path.join(root, ".zombiecoder", "syllabus.md"), "utf8");
    assert.match(ledgerAfterSecond, new RegExp(`### Contract amendment ${opened.id}`));
    assert.match(ledgerAfterSecond, /- input: parallel goal from a new session/);
    assert.equal(
      (ledgerAfterSecond.match(/### Goal Contract gc-/g) ?? []).length,
      1,
      "a second open must not append a second contract",
    );
    console.log("AMENDMENT_CAPTURED_OK");

    // The first contract is still the only one; close it so the marker clears.
    const closed = (await goalTool.execute({ action: "close", id: opened.id }, { sessionID })).output;
    assert.equal(closed.status, "FAIL", "the check still prints BROKEN");
    // Real OpenCode kv storage rejects a null value, so the cleared marker must
    // be a plain object with no id — open only reads `.id`.
    const marker = fake.storage.get(`goal/active/${sessionID}`) as any;
    assert.equal(typeof marker, "object");
    assert.equal(marker?.id, undefined);
    assert.equal((fake.storage.get(`goal/result/${opened.id}`) as any)?.status, "FAIL");
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("goal_contract close survives storage that rejects null", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const goalTool = fake.tools.find((tool) => tool.name === "goal_contract");
    assert.ok(goalTool, "goal_contract tool missing");
    const sessionID = "ses_not_null";
    fake.permissionState.mode = "allow";

    const opened = (await goalTool.execute(
      {
        action: "open",
        goal: "marker clear",
        input: "marker clear check-null.mjs",
        expected: "FIXED",
        check: 'node -e "console.log(\'BROKEN\')"',
        pass: "token changes",
        intentChecklist: [{ requirement: "marker clear check-null.mjs", check: 'node -e "console.log(\'BROKEN\')"', expected: "NEEDS_FIX" }],
      },
      { sessionID },
    )).output;
    assert.equal(opened.status, "open");

    // Node's sqlite kv store enforces NOT NULL; a null marker write throws.
    const set = fake.ctx.storage.set;
    fake.ctx.storage.set = async (key: string, value: unknown) => {
      if (value === null) throw new Error("kv: NOT NULL constraint failed");
      return set(key, value);
    };

    const closed = (await goalTool.execute({ action: "close", id: opened.id }, { sessionID })).output;
    assert.equal(closed.status, "FAIL");
    const marker = fake.storage.get(`goal/active/${sessionID}`) as any;
    assert.equal(typeof marker, "object");
    assert.equal(marker?.id, undefined, "a cleared marker must not look active");
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a slow checklist row check uses the contract timeout instead of a five second cap", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const goalTool = fake.tools.find((tool) => tool.name === "goal_contract");
    assert.ok(goalTool, "goal_contract tool missing");
    const opened = (await goalTool.execute(
      {
        action: "open",
        goal: "slow row check already passes",
        input: "slow-row.txt",
        expected: "MAIN_FIXED",
        check: 'node -e "console.log(\'MAIN_PENDING\')"',
        pass: "main check prints the fixed marker",
        timeout_ms: 8000,
        intentChecklist: [{
          requirement: "slow-row.txt row check finishes inside the contract timeout",
          check: 'node -e "setTimeout(()=>console.log(\'ROW_DONE\'), 5500)"',
          expected: "ROW_DONE",
        }],
      },
      { sessionID: "ses_slow_row_timeout" },
    )).output;
    assert.equal(
      opened.status,
      "intent-already-passing",
      "a row that finishes within timeout_ms must be refused before work, not killed at five seconds",
    );
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a baseline timeout is audited instead of silently skipping the already-passes guard", async () => {
  const root = tempProject();
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const goalTool = fake.tools.find((tool) => tool.name === "goal_contract");
    assert.ok(goalTool, "goal_contract tool missing");
    const opened = (await goalTool.execute(
      {
        action: "open",
        goal: "slow row timeout is visible",
        input: "slow-row-timeout.txt",
        expected: "MAIN_FIXED",
        check: 'node -e "console.log(\'MAIN_PENDING\')"',
        pass: "main check prints the fixed marker",
        timeout_ms: 5000,
        intentChecklist: [{
          requirement: "slow-row-timeout.txt row times out at the contract limit",
          check: 'node -e "setTimeout(()=>console.log(\'ROW_LATE\'), 8000)"',
          expected: "ROW_LATE",
        }],
      },
      { sessionID: "ses_baseline_timeout_audit" },
    )).output;
    assert.equal(opened.status, "open");
    const audit = fs.readFileSync(
      path.join(root, ".zombiecoder", ".state", "audit.jsonl"),
      "utf8",
    );
    assert.match(audit, /"kind":"goal_contract\.baseline_timeout"/);
    assert.match(audit, /"scope":"row"/);
    assert.match(audit, /"requirement":"R1"/);
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("context adoption keeps the open contract scope so out-of-scope writes stay blocked", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 1;\n", "utf8");
  fs.mkdirSync(path.join(root, "test"), { recursive: true });
  fs.writeFileSync(path.join(root, "test", "b.test.ts"), "// test\n", "utf8");
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const goalTool = fake.tools.find((tool) => tool.name === "goal_contract");
    assert.ok(goalTool, "goal_contract tool missing");
    const sessionID = "ses_scope_adoption";
    const opened = (await goalTool.execute(
      {
        action: "open",
        goal: "keep the contract scope after context adoption",
        input: "src/a.ts scope guard",
        scope: "src",
        expected: "SCOPE_FIXED",
        check: 'node -e "console.log(\'SCOPE_PENDING\')"',
        pass: "the scope marker prints",
        intentChecklist: [{
          requirement: "src/a.ts scope guard stays enforced after context adoption",
          check: 'node -e "process.exit(1)"',
          expected: "SCOPE_ROW_PENDING",
        }],
      },
      { sessionID },
    )).output;
    assert.equal(opened.status, "open");

    await fake.sessionHooks["context"]({
      agent: "manu",
      sessionID,
      model: { providerID: "opencode", modelID: "big-pickle" },
      messages: [
        {
          role: "user",
          id: "msg_scope",
          content: [{ type: "text", text: "fix src/a.ts within the scope guard" }],
        },
      ],
      system: [],
    });

    const marker = fake.storage.get(`goal/active/${sessionID}`) as any;
    assert.equal(marker?.scope, "src", "context adoption must keep the contract scope");

    const before = fake.toolHooks["execute.before"];
    assert.equal(typeof before, "function", "execute.before hook was not registered");
    await assert.rejects(
      () => before({ sessionID, agent: "manu", tool: "edit", input: { filePath: "test/b.test.ts" } }),
      /outside contract/,
      "an out-of-scope edit must stay blocked after context adoption",
    );
    await before({ sessionID, agent: "manu", tool: "edit", input: { filePath: "src/a.ts" } });
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("all eleven roster agents get their persona at runtime and it is audited", async () => {
  const root = tempProject();
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"persona-probe"}', "utf8");
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 60));
    for (const agent of ROSTER) {
      const system: Array<{ type: string; text: string }> = [];
      await fake.sessionHooks.context({
        agent: agent.id,
        sessionID: `ses_persona_${agent.id}`,
        model: { providerID: "opencode", modelID: "big-pickle" },
        messages: [],
        system,
      });
      const text = system.map((part) => part.text).join("\n");
      assert.match(
        text,
        /## ZombieCoder Shared Rules/,
        `${agent.id} did not receive the shared persona`,
      );
      assert.ok(text.includes(agent.callSign), `${agent.id} prompt lost its call sign`);
    }

    const rows = fs
      .readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((row) => row.kind === "context");
    assert.equal(rows.length, ROSTER.length);
    for (const row of rows) {
      assert.equal(row.personaEnforced, true, `${row.sessionID} ran without a persona`);
      assert.equal(row.personaSource, "runtime", `${row.sessionID} missed runtime injection`);
      assert.ok(row.personaBytes > 0, `${row.sessionID} pushed no persona bytes`);
    }
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("every session receives the core intel binding with live MCP inventory", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "opencode.json"),
    JSON.stringify({
      mcp: {
        servers: {
          "code-intel": { type: "local", command: ["node", "server.mjs"] },
          cdp: { type: "local", command: ["node", "cdp.mjs"], disabled: true },
        },
      },
    }),
  );
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "config.json"),
    JSON.stringify({ mcpAllow: ["code-intel"] }),
  );
  const fake = makeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    const system: any[] = [];
    await fake.sessionHooks["context"]({
      agent: "manu",
      sessionID: "ses_bind",
      model: { providerID: "opencode", modelID: "big-pickle" },
      messages: [
        { role: "user", id: "msg_bind", content: [{ type: "text", text: "Inspect the MCP wiring for this project." }] },
      ],
      system,
    });
    const text = system.map((part: any) => part.text).join("\n");
    assert.match(text, /### Core intel \(session binding/);
    assert.match(text, /zombiecoder\/manu; persona sha256:[0-9a-f]{12}/);
    assert.match(text, /MCP declared on this host: 2 \(1 enabled, disabled: cdp\)/);
    assert.match(text, /MCP gated by mcpAllow: code-intel\./);
    const row = fs
      .readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((entry) => entry.kind === "context" && entry.sessionID === "ses_bind");
    assert.ok(row, "the context audit row is missing");
    assert.equal(row.mcpDeclared, 1);
    assert.equal(row.mcpGated, 1);
    assert.ok(row.bindingBytes > 0, "the binding block was not pushed");
    console.log("CORE_INTEL_SESSION_INJECTED");
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
