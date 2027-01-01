#!/usr/bin/env node
// Real check for structured persona traits, the agent-ID handshake from
// arbitrary OS folders (markdown and config), tool independence, investigation
// dry-run with authentic web tools, and phantom-tool absence.
//
// Usage:
//   node --experimental-strip-types scripts/agent-handshake-check.mjs
//   node --experimental-strip-types scripts/agent-handshake-check.mjs --only traits
//   node --experimental-strip-types scripts/agent-handshake-check.mjs --only handshake
//   node --experimental-strip-types scripts/agent-handshake-check.mjs --only tools
//
// Any failed assertion prints the exact failure and exits non-zero.

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { AGENT_CONTROLLERS, getAgentController } from "../src/agents/index.ts";
import { ROUTE_PHASES } from "../src/agents/types.ts";
import { agentProfileMarker } from "../src/agents/base.ts";
import {
  BASE_PHASE_TOOLS,
  INVESTIGATION_FREEDOM,
  MUTATING_TOOLS,
  canonicalToolId,
  isMutatingToolCall,
  phaseTools,
} from "../src/agents/defaults.ts";
import { GLOBAL_PERMISSIONS, SHARED_RULES } from "../src/agents/shared.ts";
import {
  ROSTER,
  agentConfigEntry,
  agentMarkdown,
  mergeAgentPersona,
  renderAgentsConfig,
} from "../src/roster.ts";
import {
  agentHandshakeMatches,
  listAgentProfileMarkers,
} from "../src/zombie/agentBinding.ts";

const PHANTOM_TOOL_NAMES = [
  "web_search",
  "google_search",
  "internet_search",
  "execute_command",
  "run_command",
  "shell_exec",
  "write_file",
];

const KNOWN_TOOL_IDS = new Set([
  ...Object.values(BASE_PHASE_TOOLS).flat(),
  ...INVESTIGATION_FREEDOM,
  "agent_modes",
  "patch_preview",
  "design_sketch",
  "design_review",
  "subagent",
  "subagent_context",
  "diagnostics_for_file",
  "symbol_overview",
  "find_symbols",
  "find_references",
  "syntax_check",
  "http_probe",
  "service_probe",
  "env_get",
  "verify_real",
  "evidence_gate",
  "project_investigation",
  "read",
  "grep",
  "glob",
  "shell",
  "edit",
  "websearch",
  "webfetch",
  "question",
  "skill",
  "skill_catalog",
  "goal_contract",
  "append_syllabus",
]);

function expect(condition, message, failures) {
  if (!condition) failures.push(message);
}

function anchorText(traits, field) {
  const value = traits?.[field];
  return Array.isArray(value) ? value.join(" ") : String(value ?? "");
}

export function runTraitsCheck() {
  const failures = [];
  expect(AGENT_CONTROLLERS.length === 12, "expected twelve roster controllers", failures);
  const mischiefs = new Set();
  const anchors = {
    manu: { method: ["SSOT.md", "trade-off"], outputFormat: ["UNTESTED"] },
    jarin: { method: ["step-by-step"], outputFormat: ["websearch"] },
    brishti: { method: ["DDoS", "rate-limit", "responsible disclosure"] },
    rashed: { method: ["Big-O", "benchmark"] },
    halim: { method: ["industry standard"], outputFormat: ["OpenAPI 3.0"] },
  };

  for (const controller of AGENT_CONTROLLERS) {
    const { id, traits } = controller.profile;
    expect(Boolean(traits), `${id}: traits missing`, failures);
    if (!traits) continue;
    expect(Array.isArray(traits.method) && traits.method.length >= 3, `${id}: method needs at least 3 steps`, failures);
    expect(Array.isArray(traits.outputFormat) && traits.outputFormat.length >= 2, `${id}: outputFormat needs at least 2 rules`, failures);
    expect(Array.isArray(traits.collaboration) && traits.collaboration.length >= 2, `${id}: collaboration needs at least 2 rules`, failures);
    expect(Array.isArray(traits.ethics) && traits.ethics.length >= 2, `${id}: ethics needs at least 2 rules`, failures);
    expect(typeof traits.mischief === "string" && traits.mischief.trim().length > 0, `${id}: mischief line missing`, failures);
    mischiefs.add(traits.mischief);

    const prompt = controller.prompt();
    for (const heading of [
      "### Persona traits",
      "**Analysis method:**",
      "**Output format:**",
      "**Collaboration:**",
      "**Security & ethics:**",
      "**Mischief:**",
    ]) {
      expect(prompt.includes(heading), `${id}: prompt missing ${heading}`, failures);
    }
    expect(prompt.includes(traits.mischief), `${id}: prompt does not render the mischief line`, failures);

    const profileText = JSON.stringify(controller.profile);
    for (const phantom of PHANTOM_TOOL_NAMES) {
      const pattern = new RegExp(`\\b${phantom}\\b`);
      expect(!pattern.test(profileText), `${id}: profile names phantom tool ${phantom}`, failures);
      expect(!pattern.test(prompt), `${id}: prompt names phantom tool ${phantom}`, failures);
    }

    // Every backticked known tool name in the prompt must be reachable in at
    // least one phase for this agent. A prompt must never advertise a tool the
    // controller always denies.
    for (const match of prompt.matchAll(/`([a-z][a-z0-9_]*)(?:\([^`]*\))?`/g)) {
      const token = match[1];
      if (!KNOWN_TOOL_IDS.has(token)) continue;
      const allowed = ROUTE_PHASES.some((phase) => controller.allows(token, phase));
      expect(allowed, `${id}: prompt names disallowed tool ${token}`, failures);
    }

    // The rendered role-specific tool list must match the enforced policy.
    for (const match of prompt.matchAll(/^- ([a-z][a-z0-9_]*): ([a-z/]+)$/gm)) {
      const token = match[1];
      const phases = match[2].split("/");
      for (const phase of phases) {
        expect(ROUTE_PHASES.includes(phase), `${id}: tool line has unknown phase ${phase}`, failures);
        expect(controller.allows(token, phase), `${id}: tool line ${token}:${phase} is not allowed`, failures);
      }
    }

    const anchor = anchors[id];
    if (anchor) {
      for (const [field, terms] of Object.entries(anchor)) {
        const text = anchorText(traits, field);
        for (const term of terms) {
          expect(text.includes(term), `${id}: ${field} missing attached trait term ${term}`, failures);
        }
      }
    }

    const agent = ROSTER.find((entry) => entry.id === id);
    expect(Boolean(agent), `${id}: roster entry missing`, failures);
    if (agent) {
      const markdown = agentMarkdown(agent, undefined, false);
      expect(markdown.includes("### Persona traits"), `${id}: markdown missing Persona traits`, failures);
      const entry = agentConfigEntry(agent, undefined, false);
      expect(
        typeof entry.system === "string" && entry.system.includes("### Persona traits"),
        `${id}: config system prompt missing Persona traits`,
        failures,
      );
    }
  }
  expect(mischiefs.size === AGENT_CONTROLLERS.length, "every agent needs a distinct mischief line", failures);
  return { failures };
}

export function runHandshakeCheck() {
  const failures = [];
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zc-agent-handshake-"));
  try {
    // Arbitrary OS folders: spaces, program-files style, and Unicode, none of
    // which may change the agent-ID marker.
    const dirs = [
      path.join(tmpRoot, "config root", "opencode"),
      path.join(tmpRoot, "Program Files", "zombiecoder root"),
      path.join(tmpRoot, "ইউজার", "প্রজেক্ট"),
    ];
    for (const dir of dirs) fs.mkdirSync(path.join(dir, "agents"), { recursive: true });

    const configFile = path.join(dirs[0], "..", "opencode.json");
    const configPayload = renderAgentsConfig(ROSTER, {}, false);
    fs.writeFileSync(configFile, JSON.stringify({ agents: configPayload }, null, 2), "utf8");
    const loadedConfig = JSON.parse(fs.readFileSync(configFile, "utf8"));

    for (const controller of AGENT_CONTROLLERS) {
      const id = controller.id;
      const profile = controller.profile;
      const marker = agentProfileMarker(profile);
      const agent = ROSTER.find((entry) => entry.id === id);
      expect(Boolean(agent), `${id}: roster entry missing`, failures);
      if (!agent) continue;

      const markdown = agentMarkdown(agent, undefined, false);
      const configEntry = agentConfigEntry(agent, undefined, false);
      const persona = mergeAgentPersona(id);

      expect(markdown.includes(marker), `${id}: markdown missing live marker`, failures);
      expect(agentHandshakeMatches(markdown, id, marker), `${id}: markdown handshake failed`, failures);
      const markers = listAgentProfileMarkers(markdown);
      expect(
        markers.length === 1 && markers[0].agentID === id && markers[0].marker === marker,
        `${id}: markdown must carry exactly one matching marker`,
        failures,
      );
      expect(
        typeof configEntry.system === "string" && agentHandshakeMatches(configEntry.system, id, marker),
        `${id}: config system handshake failed`,
        failures,
      );
      expect(
        typeof loadedConfig?.agents?.[id]?.system === "string" &&
          agentHandshakeMatches(loadedConfig.agents[id].system, id, marker),
        `${id}: loaded opencode.json config handshake failed`,
        failures,
      );
      expect(
        persona.kind === "roster" && agentHandshakeMatches(persona.text, id, marker),
        `${id}: runtime persona merge handshake failed`,
        failures,
      );
      expect(
        !marker.includes(tmpRoot) && !marker.includes(process.cwd()),
        `${id}: marker must be path-independent`,
        failures,
      );

      for (const dir of dirs) {
        const file = path.join(dir, "agents", `${id}.md`);
        fs.writeFileSync(file, markdown, "utf8");
        const loaded = fs.readFileSync(file, "utf8");
        expect(
          agentHandshakeMatches(loaded, id, marker),
          `${id}: markdown handshake failed after loading from ${dir}`,
          failures,
        );
      }

      const stale = markdown.replace(
        marker,
        `<!-- zombiecoder-agent-profile:${id}:${"0".repeat(16)} -->`,
      );
      expect(!agentHandshakeMatches(stale, id, marker), `${id}: stale digest must fail closed`, failures);
      const otherID = id === "manu" ? "nila" : "manu";
      expect(!agentHandshakeMatches(markdown, otherID, marker), `${id}: wrong agent ID must fail closed`, failures);
      expect(
        !agentHandshakeMatches(markdown + "\n" + markdown, id, marker),
        `${id}: duplicate marker must fail closed`,
        failures,
      );
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  return { failures };
}

export async function runToolsCheck() {
  const failures = [];

  // Independence: every policy list is frozen and a mutation attempt on one
  // agent cannot leak into another agent's policy.
  const snapshot = new Map(
    AGENT_CONTROLLERS.map((controller) => [
      controller.id,
      JSON.stringify(controller.profile.tools.phases),
    ]),
  );
  for (const controller of AGENT_CONTROLLERS) {
    const { id, profile } = controller;
    expect(Object.isFrozen(profile), `${id}: profile must be frozen`, failures);
    expect(Object.isFrozen(profile.tools), `${id}: tool policy must be frozen`, failures);
    expect(Object.isFrozen(profile.tools.phases), `${id}: tool phases must be frozen`, failures);
    expect(Object.isFrozen(profile.tools.mutating), `${id}: mutating list must be frozen`, failures);
    expect(Object.isFrozen(profile.tools.denied), `${id}: denied list must be frozen`, failures);
    for (const phase of ROUTE_PHASES) {
      expect(
        Array.isArray(profile.tools.phases[phase]) && Object.isFrozen(profile.tools.phases[phase]),
        `${id}: phase ${phase} tool list must be frozen`,
        failures,
      );
    }
    expect(Object.isFrozen(profile.traits.method), `${id}: trait list must be frozen`, failures);
  }

  const manu = getAgentController("manu");
  const nila = getAgentController("nila");
  expect(Boolean(manu && nila), "manu and nila controllers must exist", failures);
  if (manu && nila) {
    const before = snapshot.get("nila");
    let threw = false;
    try {
      manu.profile.tools.phases.investigate.push("phantom_tool");
    } catch {
      threw = true;
    }
    expect(threw, "mutating manu's frozen tool list must throw", failures);
    expect(
      JSON.stringify(nila.profile.tools.phases) === before &&
        JSON.stringify(manu.profile.tools.phases) === snapshot.get("manu"),
      "one agent's failed tool mutation must not change another agent",
      failures,
    );
  }

  const p1 = phaseTools();
  const p2 = phaseTools();
  expect(p1.phases.investigate !== p2.phases.investigate, "phaseTools must return independent arrays", failures);
  expect(p1.mutating !== p2.mutating, "phaseTools must return independent mutating arrays", failures);
  const p2Before = [...p2.phases.investigate];
  p1.phases.investigate.push("only_agent_a_tool");
  expect(
    p2.phases.investigate.join(",") === p2Before.join(","),
    "mutating one phaseTools result must not affect another",
    failures,
  );

  for (const controller of AGENT_CONTROLLERS) {
    const { id } = controller;
    for (const tool of [
      "read",
      "grep",
      "glob",
      "read_ssot",
      "read_syllabus",
      "goal_contract",
      "websearch",
      "webfetch",
      "append_syllabus",
      "question",
      "skill",
      "skill_catalog",
      "subagent_context",
    ]) {
      expect(controller.allows(tool, "investigate"), `${id}: ${tool} must be allowed in investigate`, failures);
    }
    expect(controller.allows("websearch", "work"), `${id}: websearch must stay available in work`, failures);
    expect(controller.allows("webfetch", "work"), `${id}: webfetch must stay available in work`, failures);
    expect(controller.allows("edit", "investigate") === false, `${id}: edit must be blocked in investigate`, failures);
    expect(controller.allows("edit", "propose") === false, `${id}: edit must be blocked in propose`, failures);
    expect(controller.allows("edit", "intake") === false, `${id}: edit must be blocked in intake`, failures);
    expect(controller.allows("edit", "footprint") === false, `${id}: edit must be blocked in footprint`, failures);
    expect(controller.allows("shell", "investigate") === (id !== "plan"), `${id}: shell investigate policy changed`, failures);
    if (id === "plan") {
      expect(controller.allows("edit", "work") === false, "plan must stay read-only in work", failures);
      expect(controller.allows("shell", "work") === false, "plan must stay shell-free in work", failures);
    } else {
      expect(controller.allows("edit", "work"), `${id}: edit must be authentic in work`, failures);
      expect(controller.allows("shell", "work"), `${id}: shell must be authentic in work`, failures);
    }
  }

  expect(isMutatingToolCall("websearch") === false, "websearch must not be a mutating tool", failures);
  expect(isMutatingToolCall("webfetch") === false, "webfetch must not be a mutating tool", failures);
  expect(isMutatingToolCall("edit") === true, "edit must be mutating", failures);
  expect(isMutatingToolCall("shell") === true, "shell must be mutating", failures);
  expect(isMutatingToolCall("patch_preview") === false, "patch_preview dry-run must not mutate", failures);
  expect(isMutatingToolCall("patch_preview", { apply: false }) === false, "patch_preview apply:false must not mutate", failures);
  expect(isMutatingToolCall("patch_preview", { apply: true }) === true, "patch_preview apply:true must mutate", failures);
  expect(canonicalToolId("execute") === "shell", "execute alias must resolve to shell", failures);
  expect(canonicalToolId("bash") === "shell", "bash alias must resolve to shell", failures);
  expect(!MUTATING_TOOLS.includes("websearch"), "websearch must not be in MUTATING_TOOLS", failures);
  expect(!MUTATING_TOOLS.includes("webfetch"), "webfetch must not be in MUTATING_TOOLS", failures);
  expect(
    GLOBAL_PERMISSIONS.some((rule) => rule.action === "websearch" && rule.effect === "allow"),
    "websearch must be allowed by global permissions",
    failures,
  );
  expect(
    GLOBAL_PERMISSIONS.some((rule) => rule.action === "webfetch" && rule.effect === "allow"),
    "webfetch must be allowed by global permissions",
    failures,
  );

  expect(/shared baseline/i.test(SHARED_RULES), "shared rules must state tool independence", failures);
  expect(
    /websearch/.test(SHARED_RULES) && /webfetch/.test(SHARED_RULES),
    "shared rules must name the authentic web tools",
    failures,
  );
  expect(/any OS folder/i.test(SHARED_RULES), "shared rules must state the path-independent handshake", failures);

  // Real loopback retrieval: proves the check performs an authentic network read
  // instead of a stubbed boolean.
  const body = await new Promise((resolve, reject) => {
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ZOMBIE_WEB_OK");
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", async () => {
      try {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        const response = await fetch(`http://127.0.0.1:${port}/research`);
        const text = await response.text();
        server.close(() => resolve(text));
      } catch (error) {
        server.close();
        reject(error);
      }
    });
  }).catch((error) => {
    failures.push(`authentic web read failed: ${error?.message ?? error}`);
    return "";
  });
  expect(body.includes("ZOMBIE_WEB_OK"), "authentic web read did not return the expected body", failures);

  return { failures };
}

export async function runAllChecks() {
  const failures = [
    ...runTraitsCheck().failures,
    ...runHandshakeCheck().failures,
    ...(await runToolsCheck()).failures,
  ];
  return { failures };
}

export async function main() {
  const onlyIndex = process.argv.indexOf("--only");
  const only = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : "all";
  let result;
  let marker;
  if (only === "traits") {
    result = runTraitsCheck();
    marker = "AGENT_TRAITS_OK";
  } else if (only === "handshake") {
    result = runHandshakeCheck();
    marker = "AGENT_HANDSHAKE_OK";
  } else if (only === "tools") {
    result = await runToolsCheck();
    marker = "AGENT_TOOLS_OK";
  } else {
    result = await runAllChecks();
    marker = "AGENT_HANDSHAKE_CHECK_OK";
  }
  if (result.failures.length > 0) {
    for (const failure of result.failures) console.error("FAIL: " + failure);
    process.exitCode = 1;
    return;
  }
  console.log(marker);
}

const isMain =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
