// Real checks for structured persona traits, the agent-ID handshake from
// arbitrary OS folders (markdown and config), tool independence, and the
// investigation dry-run / authentic web + execution policy.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { AGENT_CONTROLLERS, AGENT_PROFILES } from "../src/agents/index.ts";
import { agentProfileMarker } from "../src/agents/base.ts";
import { SHARED_RULES } from "../src/agents/shared.ts";
import { isMutatingToolCall, phaseTools } from "../src/agents/defaults.ts";
import {
  ROSTER,
  agentConfigEntry,
  agentMarkdown,
  mergeAgentPersona,
} from "../src/roster.ts";
import { agentHandshakeMatches } from "../src/zombie/agentBinding.ts";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, "scripts", "agent-handshake-check.mjs");

function runCheck(only: string) {
  return spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--only", only], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
}

test("agent-handshake-check traits passes for all twelve agents", () => {
  const run = runCheck("traits");
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /AGENT_TRAITS_OK/);
  assert.equal(AGENT_PROFILES.length, 12);
  for (const controller of AGENT_CONTROLLERS) {
    const { traits, id } = controller.profile;
    assert.ok(traits.method.length >= 3, `${id}: method`);
    assert.ok(traits.outputFormat.length >= 2, `${id}: outputFormat`);
    assert.ok(traits.collaboration.length >= 2, `${id}: collaboration`);
    assert.ok(traits.ethics.length >= 2, `${id}: ethics`);
    assert.ok(traits.mischief.trim().length > 0, `${id}: mischief`);
    const prompt = controller.prompt();
    assert.match(prompt, /### Persona traits/);
    assert.doesNotMatch(prompt, /\bweb_search\b/, `${id}: phantom web_search must not appear`);
  }
  assert.match(
    AGENT_PROFILES.find((profile) => profile.id === "manu")!.traits.method.join(" "),
    /SSOT\.md/,
  );
  assert.match(
    AGENT_PROFILES.find((profile) => profile.id === "jarin")!.traits.outputFormat.join(" "),
    /websearch/,
  );
  assert.match(
    AGENT_PROFILES.find((profile) => profile.id === "brishti")!.traits.method.join(" "),
    /responsible disclosure/,
  );
  assert.match(
    AGENT_PROFILES.find((profile) => profile.id === "rashed")!.traits.method.join(" "),
    /Big-O/,
  );
  assert.match(
    AGENT_PROFILES.find((profile) => profile.id === "halim")!.traits.outputFormat.join(" "),
    /OpenAPI 3\.0/,
  );
});

test("agent-handshake-check handshake passes from arbitrary OS folders", () => {
  const run = runCheck("handshake");
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /AGENT_HANDSHAKE_OK/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zc-handshake-test-"));
  try {
    const root = path.join(tmp, "Program Files", "zombie root");
    fs.mkdirSync(path.join(root, "agents"), { recursive: true });
    for (const controller of AGENT_CONTROLLERS) {
      const id = controller.id;
      const marker = agentProfileMarker(controller.profile);
      const agent = ROSTER.find((entry) => entry.id === id);
      assert.ok(agent, `${id}: roster entry`);
      const markdown = agentMarkdown(agent!, undefined, false);
      const entry = agentConfigEntry(agent!, undefined, false);
      assert.equal(agentHandshakeMatches(markdown, id, marker), true, `${id}: markdown marker`);
      assert.equal(
        agentHandshakeMatches(String(entry.system ?? ""), id, marker),
        true,
        `${id}: config system marker`,
      );
      const persona = mergeAgentPersona(id);
      assert.equal(persona.kind, "roster");
      assert.equal(agentHandshakeMatches(persona.text, id, marker), true, `${id}: runtime persona marker`);
      const file = path.join(root, "agents", `${id}.md`);
      fs.writeFileSync(file, markdown, "utf8");
      const loaded = fs.readFileSync(file, "utf8");
      assert.equal(agentHandshakeMatches(loaded, id, marker), true, `${id}: disk round-trip marker`);
      assert.equal(marker.includes(tmp), false, `${id}: marker must not embed an OS path`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("agent-handshake-check tools proves independence, dry-run investigate, real web and authentic execution", () => {
  const run = runCheck("tools");
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /AGENT_TOOLS_OK/);
  for (const controller of AGENT_CONTROLLERS) {
    assert.equal(controller.allows("websearch", "investigate"), true, `${controller.id}: real websearch`);
    assert.equal(controller.allows("webfetch", "investigate"), true, `${controller.id}: real webfetch`);
    assert.equal(controller.allows("edit", "investigate"), false, `${controller.id}: dry-run blocks edit`);
    assert.equal(
      Object.isFrozen(controller.profile.tools.phases.investigate),
      true,
      `${controller.id}: frozen tool list`,
    );
  }
  assert.equal(isMutatingToolCall("websearch"), false);
  assert.equal(isMutatingToolCall("patch_preview", { apply: false }), false);
  assert.equal(isMutatingToolCall("patch_preview", { apply: true }), true);
  const first = phaseTools();
  const second = phaseTools();
  (first.phases.investigate as string[]).push("only_first_tool");
  assert.equal(second.phases.investigate.includes("only_first_tool"), false);
  assert.match(SHARED_RULES, /shared baseline/);
  assert.match(SHARED_RULES, /websearch/);
  assert.match(SHARED_RULES, /any OS folder/);
});
