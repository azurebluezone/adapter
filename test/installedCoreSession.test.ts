// Live verification against the installed ZombieCoder copy. Not a function-only
// test: it checks the installed agent prompts/opencode.json, then runs a real
// `opencode run` session in a separate fresh directory and verifies the model
// sees and follows the local Code Mode, Instructor Mode, Core Skill Guideline
// and mode map.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const INSTALL = "/home/sahon/.opencode";
const OPENCODE_BIN = path.join(INSTALL, "bin", "opencode");
const SESSION_DIR = "/tmp/opencode/core-session-verify";
const RESULT_FILE = path.join(SESSION_DIR, "result.txt");

const AGENT_MARKERS = [
  "## Core Instruction",
  "### Code Mode",
  "### Instructor Mode",
  "### Core Skill Guideline",
  "build`/`plan` primary",
  "explore`/`general` subagent",
];

test("installed plugin and all 12 installed agent doors carry the local core guidance", () => {
  for (const file of ["codemode.ts", "instructorMode.ts", "skillGuidance.ts", "instruction.ts"]) {
    assert.ok(fs.existsSync(path.join(INSTALL, "plugins", "zombiecoder", "agents", "core", file)), `installed core/${file} missing`);
  }
  const agentsDir = path.join(INSTALL, "agents");
  const agentFiles = fs.readdirSync(agentsDir).filter((name) => name.endsWith(".md"));
  assert.equal(agentFiles.length, 12, `expected 12 installed agent markdown files, found ${agentFiles.length}`);
  for (const file of agentFiles) {
    const text = fs.readFileSync(path.join(agentsDir, file), "utf8");
    for (const marker of AGENT_MARKERS) {
      assert.ok(text.includes(marker), `${file}: missing ${marker}`);
    }
  }
  const config = JSON.parse(fs.readFileSync(path.join(INSTALL, "opencode.json"), "utf8"));
  const agentIds = Object.keys(config.agents ?? {});
  assert.equal(agentIds.length, 12, `opencode.json should expose 12 agents, got ${agentIds.length}`);
  for (const id of agentIds) {
    const system = String(config.agents[id]?.system ?? "");
    for (const marker of AGENT_MARKERS) {
      assert.ok(system.includes(marker), `opencode.json ${id}: missing ${marker}`);
    }
  }
});

test("real opencode run session in a separate directory sees the local modes and follows the persona", () => {
  fs.rmSync(SESSION_DIR, { recursive: true, force: true });
  fs.mkdirSync(SESSION_DIR, { recursive: true });
  // Read-only (inspect) prompt: the installed route walks footprint, so the
  // model calls project_onboarding then project_investigation before the route
  // releases the answer. That exercises the real installed plugin flow instead
  // of hitting the substantive-without-contract retry loop.
  const prompt = [
    "হাই। এই নতুন ডিরেক্টরিটা আগে project_onboarding আর project_investigation দিয়ে দেখে নাও।",
    "তারপর প্রথম শব্দ ভাইয়া রেখে এক লাইনে লেখো LIVE_SESSION_CORE_OK।",
    "এরপর তোমার Core Instruction অংশের Code Mode, Instructor Mode আর Core Skill Guideline",
    "bullet-গুলোর পুরো লেখা হুবহু উল্লেখ করো, আর Core Instruction অংশের একদম প্রথম bullet লাইনটাও হুবহু লেখো।",
  ].join(" ");
  const env = { ...process.env };
  delete env.OPENCODE;
  delete env.OPENCODE_SESSION_ID;
  delete env.OPENCODE_CLIENT;
  delete env.OPENCODE_TERMINAL;
  delete env.AI_AGENT;
  const result = spawnSync(
    OPENCODE_BIN,
    [
      "run",
      "--standalone",
      "--agent",
      "manu",
      "--model",
      "opencode/deepseek-v4.1-flash-free",
      "--auto",
      "--archived",
      prompt,
    ],
    {
      cwd: SESSION_DIR,
      encoding: "utf8",
      timeout: 240000,
      env,
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  const output = [result.stdout ?? "", result.stderr ?? ""].join("\n");
  fs.writeFileSync(RESULT_FILE, output);
  fs.writeFileSync(
    path.join(SESSION_DIR, "meta.json"),
    JSON.stringify({ status: result.status, signal: result.signal, error: result.error?.message ?? null }, null, 2),
  );
  assert.equal(result.error, undefined, `opencode run failed to start: ${result.error?.message ?? ""}`);
  assert.equal(result.status, 0, `opencode run exit ${result.status}: ${output.slice(-1500)}`);
  assert.match(output, /LIVE_SESSION_CORE_OK/, `model did not confirm core instruction: ${output.slice(-1500)}`);
  assert.match(output, /Code Mode/, "reply did not mention Code Mode");
  assert.match(output, /Instructor Mode/, "reply did not mention Instructor Mode");
  assert.match(output, /Core Skill Guideline/, "reply did not mention Core Skill Guideline");
  assert.match(output, /ভাইয়া/, "reply did not follow the Bengali Barishal response contract");
  assert.ok(
    !output.includes("রুট-গেটে আটকে"),
    `route gate blocked the answer instead of releasing it: ${output.slice(-1500)}`,
  );
  // Literals from the local core guidance that the prompt never quotes: the
  // model can only reproduce them by reading them from its own instructions.
  for (const literal of [
    "phase tools or",
    "never bypass gate",
    "literal steps",
    "card triggers work, not proof",
    "skip failing",
  ]) {
    assert.ok(output.includes(literal), `reply did not quote installed guidance literal: ${literal}`);
  }
  // A markdown reply may escape the inner backticks (`\`build\`/\`plan\``),
  // so the gaps between tokens accept backslashes as well as whitespace.
  assert.match(output, /build[\\\s`\/]*plan[\\`\s]*primary/i, "reply did not report build/plan primary mode map");
  assert.match(
    output,
    /explore[\\\s`\/]*general[\\`\s]*subagent/i,
    "reply did not report explore/general subagent mode map",
  );
  assert.ok(fs.existsSync(path.join(SESSION_DIR, ".zombiecoder", "syllabus.md")), "installed plugin did not create syllabus in the separate directory");
  assert.ok(fs.existsSync(path.join(SESSION_DIR, ".zombiecoder", "SSOT.md")), "installed plugin did not create SSOT in the separate directory");
});
