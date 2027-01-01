// Another-directory greeting flow: the first "hi" in a session whose project
// directory differs from the plugin setup root must carry persona traits, the
// template-origin greeting and the SSOT/syllabus footprint. Covers a fresh
// directory and a legacy memory-only `.zombiecoder` layout (no origin flag).

import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type * as PluginModule from "../src/plugin.ts";
import { ROSTER, agentMarkdown } from "../src/roster.ts";
import { buildContextPack } from "../src/zombie/context.ts";
import { readOriginFlag } from "../src/zombie/originFlag.ts";
import { watchProject } from "../src/zombie/watchdog.ts";
import { makeFakeContext, tempProject } from "./pluginHarness.ts";

process.env.ZOMBIECODER_ORIGIN_URL = "off";
process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-crossdir-config-"));

let pluginModule!: typeof PluginModule;

before(async () => {
  pluginModule = await import("../src/plugin.ts");
});

test("legacy memory-only directory gets template origin, greeting block and footprint", () => {
  const root = tempProject();
  try {
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), '{"name":"songbadpata"}', "utf8");
    fs.writeFileSync(path.join(root, "src", "main.ts"), "export const ok = true;\n", "utf8");
    // Simulate a directory left by the old plugin: memory + state only.
    fs.mkdirSync(path.join(root, ".zombiecoder", "memory"), { recursive: true });
    fs.mkdirSync(path.join(root, ".zombiecoder", ".state"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".zombiecoder", "memory", "index.json"),
      JSON.stringify({ projectRoot: root, updatedAt: new Date().toISOString(), sessions: {}, archives: [] }, null, 2) + "\n",
    );
    fs.writeFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "");

    watchProject(root, ["manu"]);

    const flag = readOriginFlag(root);
    assert.equal(flag?.template, true, "a layout without an agent roadmap is the template");
    assert.equal(flag?.source, "auto-template");

    const pack = buildContextPack(root, "manu", [], "hi", "ses_legacy_hi");
    assert.match(pack.text, /### Project origin \(template flag\)/);
    assert.match(pack.text, /Flag: `auto-template`/);
    assert.match(pack.text, /### First greeting on a template project/);
    assert.match(pack.text, /### SSOT excerpt \(/);
    assert.match(pack.text, /### Syllabus excerpt \(/);
    assert.doesNotMatch(pack.text, /### SSOT \(missing\)/);
    assert.doesNotMatch(pack.text, /### Syllabus \(missing\)/);

    const manu = ROSTER.find((agent) => agent.id === "manu");
    assert.ok(manu, "manu roster entry missing");
    assert.match(agentMarkdown(manu), /### Persona traits/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("context hook in another directory with 'hi' pushes persona traits, greeting and footprint", async () => {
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

  const fake = makeFakeContext(setupRoot);
  const cleanup = await pluginModule.setup(fake.ctx);
  const otherRoot = tempProject();
  try {
    await new Promise((resolve) => setTimeout(resolve, 60));
    fs.mkdirSync(path.join(otherRoot, "src"), { recursive: true });
    fs.writeFileSync(path.join(otherRoot, "package.json"), '{"name":"other-project"}', "utf8");
    fs.writeFileSync(path.join(otherRoot, "src", "app.ts"), "export const x = 1;\n", "utf8");
    const sessionID = "ses_cross_dir_hi";
    fake.sessionLocations.set(sessionID, otherRoot);

    const system: Array<{ type: string; text: string }> = [];
    await fake.sessionHooks.context({
      agent: "manu",
      sessionID,
      model: { providerID: "opencode", modelID: "big-pickle" },
      system,
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    });

    const pushed = system.map((part) => String(part?.text ?? "")).join("\n");
    assert.match(pushed, /### Project origin \(template flag\)/);
    assert.match(pushed, /Flag: `auto-template`/);
    assert.match(pushed, /### First greeting on a template project/);
    assert.match(pushed, /### Persona traits/);
    assert.match(pushed, /### SSOT excerpt \(/);
    assert.match(pushed, /### Syllabus excerpt \(/);

    const auditRows = fs
      .readFileSync(path.join(otherRoot, ".zombiecoder", ".state", "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const contextRow = auditRows.filter((row) => row.kind === "context").at(-1);
    assert.ok(contextRow, "the context hook must audit the session project");
    assert.ok(Number(contextRow.ssotBytes) > 0, "SSOT bytes must be non-zero");
    assert.ok(Number(contextRow.syllabusBytes) > 0, "syllabus bytes must be non-zero");
    assert.equal(contextRow.persona, "roster");
    console.log("CROSS_DIR_TEST_OK");
  } finally {
    await cleanup();
    fs.rmSync(setupRoot, { recursive: true, force: true });
    fs.rmSync(otherRoot, { recursive: true, force: true });
  }
});

test("context hook in the setup directory with 'hi' records template origin, greeting and footprint", async () => {
  const root = tempProject();
  fs.mkdirSync(path.join(root, ".zombiecoder", "memory"), { recursive: true });
  fs.mkdirSync(path.join(root, ".zombiecoder", ".state"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".zombiecoder", "memory", "index.json"),
    JSON.stringify({ projectRoot: root, updatedAt: new Date().toISOString(), sessions: {}, archives: [] }, null, 2) + "\n",
  );
  fs.writeFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "");
  fs.writeFileSync(path.join(root, ".environment"), "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL=\n");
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

  const fake = makeFakeContext(root);
  const cleanup = await pluginModule.setup(fake.ctx);
  try {
    await new Promise((resolve) => setTimeout(resolve, 60));
    const flag = readOriginFlag(root);
    assert.equal(flag?.template, true, "setup must backfill the template flag for a legacy layout");
    assert.equal(flag?.source, "auto-template");

    const sessionID = "ses_setup_dir_hi";
    fake.sessionLocations.set(sessionID, root);
    const system: Array<{ type: string; text: string }> = [];
    await fake.sessionHooks.context({
      agent: "manu",
      sessionID,
      model: { providerID: "opencode", modelID: "big-pickle" },
      system,
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    });

    const pushed = system.map((part) => String(part?.text ?? "")).join("\n");
    assert.match(pushed, /### Project origin \(template flag\)/);
    assert.match(pushed, /Flag: `auto-template`/);
    assert.match(pushed, /### First greeting on a template project/);
    assert.match(pushed, /### Persona traits/);
    assert.match(pushed, /### SSOT excerpt \(/);
    assert.match(pushed, /### Syllabus excerpt \(/);

    const auditRows = fs
      .readFileSync(path.join(root, ".zombiecoder", ".state", "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const contextRow = auditRows.filter((row) => row.kind === "context").at(-1);
    assert.ok(contextRow, "the context hook must audit the setup project");
    assert.ok(Number(contextRow.ssotBytes) > 0, "SSOT bytes must be non-zero");
    assert.ok(Number(contextRow.syllabusBytes) > 0, "syllabus bytes must be non-zero");
    assert.equal(contextRow.persona, "roster");
    console.log("CROSS_DIR_SETUP_ROOT_OK");
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
