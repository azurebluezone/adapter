// Minimal host double for integration tests that exercise the plugin's real
// tool-before gate. It implements only the OpenCode doors the plugin touches;
// it is test scaffolding, never production code.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

export type Harness = ReturnType<typeof makeFakeContext>;

export function tempProject(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-gate-"));
}

export function isolateGlobals(): void {
  process.env.ZOMBIECODER_ORIGIN_URL = "off";
  process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-gate-config-"));
}

export function makeFakeContext(root: string, options: { models?: any[] } = {}) {
  const catalog = options.models ?? DEFAULT_TEST_MODELS;
  const tools: any[] = [];
  const skills: any[] = [];
  const hooks: string[] = [];
  const toolHooks: Record<string, (event: any) => any> = {};
  const sessionHooks: Record<string, (event: any) => any> = {};
  const agentSwitches: Array<{ sessionID: string; agent: string }> = [];
  const modelSwitches: Array<{ sessionID: string; model: any }> = [];
  const synthetics: Array<{ sessionID: string; text: string; metadata?: Record<string, unknown> }> = [];
  const permissions: Array<Record<string, unknown>> = [];
  const permissionState: { mode: "allow" | "reject" } = { mode: "allow" };
  const prompts: Array<{ sessionID: string; text: string; delivery?: string }> = [];
  const storage = new Map<string, unknown>();
  const sessionLocations = new Map<string, string>();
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
          cb({ namespace: () => undefined, list: () => tools, add: (tool: any) => tools.push(tool) }),
        );
        return registration;
      },
    },
    rpc: { register: async () => ({ ...registration, events: { emit: async () => undefined } }) },
    permission: {
      assert: async (input: Record<string, unknown>) => {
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
      get: async (input: { sessionID: string }) => ({
        location: { directory: sessionLocations.get(input.sessionID) ?? root },
      }),
      hook: async (name: string, fn: (event: any) => any) => {
        hooks.push(name);
        sessionHooks[name] = fn;
        return registration;
      },
      switchAgent: async (input: { sessionID: string; agent: string }) => {
        agentSwitches.push(input);
      },
      switchModel: async (input: { sessionID: string; model: any }) => {
        modelSwitches.push(input);
      },
      synthetic: async (input: { sessionID: string; text: string; metadata?: Record<string, unknown> }) => {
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
    sessionLocations,
  };
}

export async function seedToolRoute(
  fake: Harness,
  sessionID: string,
  agentID: string,
  message: string,
  openContract = false,
  focus: string[] = [],
): Promise<void> {
  const [{ beginTurn, runStorageKey }, { getAgentController }] = await Promise.all([
    import("../src/agents/runtime.ts"),
    import("../src/agents/index.ts"),
  ]);
  let run = beginTurn({ sessionID, agentID, message, focus, freshSyllabus: false }).run;
  const controller = getAgentController(agentID);
  if (!controller) throw new Error(`${agentID} controller missing`);
  if (openContract) {
    run = controller.noteContract(run, { id: `gc-${sessionID}`, status: "open", at: run.updatedAt });
    await fake.storage.set(`goal/active/${sessionID}`, { id: `gc-${sessionID}` });
  }
  await fake.storage.set(runStorageKey(sessionID), run);
}
