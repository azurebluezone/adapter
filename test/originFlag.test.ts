// Template-origin flag tests: a fresh directory records whether its
// .zombiecoder template was auto-created or agent-authored, the context pack
// gates the first greeting on that flag, and a verified roadmap section
// survives a template re-scan.

import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { scanProject } from "../src/zombie/scan.ts";
import { ensureSyllabus, recordProjectFootprint } from "../src/zombie/syllabus.ts";
import { buildContextPack } from "../src/zombie/context.ts";
import { recordRoadmap, roadmapFile } from "../src/zombie/roadmap.ts";
import {
  agentClaimedRoadmap,
  extractAgentVerifiedSection,
  markTemplateOrigin,
  originFlagFile,
  readOriginFlag,
  syncOriginFromRoadmap,
  writeOriginFlag,
} from "../src/zombie/originFlag.ts";

const TEMPLATE_FLAG = {
  template: true,
  source: "auto-template" as const,
  createdAt: "2027-01-01T00:00:00.000Z",
  updatedAt: "2027-01-01T00:00:00.000Z",
};

function tempProject(files = 1): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-origin-"));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }), "utf8");
  for (let i = 0; i < files; i++) {
    fs.writeFileSync(path.join(root, "src", `module${i}.ts`), `export const value${i} = ${i};\n`, "utf8");
  }
  return root;
}

test("a freshly created layout records the template flag once and never over an existing flag", () => {
  const root = tempProject();
  const first = markTemplateOrigin(root, [path.join(root, ".zombiecoder")]);
  assert.equal(first?.template, true);
  assert.equal(first?.source, "auto-template");
  assert.equal(fs.existsSync(originFlagFile(root)), true);

  writeOriginFlag(root, {
    template: false,
    source: "agent",
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
  });
  const kept = markTemplateOrigin(root, [path.join(root, ".zombiecoder")]);
  assert.equal(kept?.source, "agent", "an existing flag is not overwritten by a new directory creation");

  const other = tempProject();
  assert.equal(markTemplateOrigin(other, []), null, "an existing directory without new dirs stays unset");
  assert.equal(readOriginFlag(other), null);

  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(other, { recursive: true, force: true });
});

test("an agent-authored roadmap or an Agent verified section flips the flag to agent", () => {
  const root = tempProject();
  writeOriginFlag(root, TEMPLATE_FLAG);

  const auto = "# Roadmap (auto-generated)\n\n## Next\n\n- none\n";
  assert.equal(agentClaimedRoadmap(auto), false);
  assert.equal(agentClaimedRoadmap(null), false);
  assert.equal(readOriginFlag(root)?.template, true, "the auto template leaves the flag alone");

  const verified = auto.replace("## Next", "## Agent verified\n\n- practical flow passed\n\n## Next");
  const flipped = syncOriginFromRoadmap(root, verified);
  assert.equal(flipped?.template, false);
  assert.equal(flipped?.source, "agent");
  assert.equal(readOriginFlag(root)?.source, "agent");
  assert.equal(agentClaimedRoadmap("# Custom plan\n"), true);
  assert.match(extractAgentVerifiedSection(verified) ?? "", /practical flow passed/);

  fs.rmSync(root, { recursive: true, force: true });
});

test("the footprint sync flips the flag when the roadmap carries an agent verified section", () => {
  const root = tempProject();
  const fp = scanProject(root);
  ensureSyllabus(root, fp, ["manu"]);
  writeOriginFlag(root, TEMPLATE_FLAG);
  fs.writeFileSync(
    roadmapFile(root),
    "# Project roadmap\n\n## Agent verified\n\n- practical flow passed\n",
    "utf8",
  );
  recordProjectFootprint(root, fp);
  assert.equal(readOriginFlag(root)?.source, "agent");
  assert.equal(readOriginFlag(root)?.template, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a template rewrite keeps the Agent verified section", () => {
  const root = tempProject(125);
  const fp = scanProject(root);
  const first = recordRoadmap(root, fp);
  assert.equal(first.roadmap.big, true);
  const file = roadmapFile(root);
  assert.match(fs.readFileSync(file, "utf8"), /# Roadmap \(auto-generated\)/);
  fs.appendFileSync(file, "\n## Agent verified\n\n- practical flow passed\n", "utf8");
  recordRoadmap(root, fp);
  assert.match(fs.readFileSync(file, "utf8"), /## Agent verified\n\n- practical flow passed/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("the context pack shows the origin flag and gates the first greeting on a template project", () => {
  const root = tempProject();
  writeOriginFlag(root, TEMPLATE_FLAG);

  const greeting = buildContextPack(root, "brishti", [], "hi", "ses_greeting");
  assert.match(greeting.text, /### Project origin \(template flag\)/);
  assert.match(greeting.text, /Flag: `auto-template`/);
  assert.match(greeting.text, /### First greeting on a template project/);
  assert.match(greeting.text, /Do not open a goal contract/);
  assert.match(greeting.text, /### Decision rules \(every input\)/);
  assert.match(greeting.text, /Per-input check:/);
  assert.match(greeting.text, /never stop to ask confirmation/);

  const task = buildContextPack(root, "brishti", [], "fix the invoice rounding bug", "ses_task");
  assert.doesNotMatch(task.text, /First greeting on a template project/);

  writeOriginFlag(root, {
    template: false,
    source: "agent",
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
  });
  const agentGreeting = buildContextPack(root, "brishti", [], "hi", "ses_greeting");
  assert.match(agentGreeting.text, /Flag: `agent`/);
  assert.doesNotMatch(agentGreeting.text, /First greeting on a template project/);

  fs.rmSync(root, { recursive: true, force: true });
});

test("a fresh directory user flow: scaffold flag, greeting block, verified roadmap flips it", async () => {
  const root = tempProject();
  const { ensureZombieDirs } = await import("../src/plugin.ts");
  const created = ensureZombieDirs(root);
  assert.ok(created.length > 0, "the layout really was created");
  const flag = readOriginFlag(root);
  assert.equal(flag?.template, true, "a freshly scaffolded directory is marked template");
  assert.equal(flag?.source, "auto-template");

  const first = buildContextPack(root, "brishti", [], "hi", "ses_fresh");
  assert.match(first.text, /First greeting on a template project/);
  assert.match(first.text, /Flag: `auto-template`/);

  const fp = scanProject(root);
  ensureSyllabus(root, fp, ["manu"]);
  fs.writeFileSync(
    roadmapFile(root),
    "# Project roadmap\n\n## Agent verified\n\n- user flow verified in a real directory\n",
    "utf8",
  );
  recordProjectFootprint(root, fp);
  assert.equal(readOriginFlag(root)?.source, "agent");

  const second = buildContextPack(root, "brishti", [], "hi", "ses_fresh");
  assert.doesNotMatch(second.text, /First greeting on a template project/);
  assert.match(second.text, /Flag: `agent`/);
  console.log("ORIGIN_E2E_OK");

  fs.rmSync(root, { recursive: true, force: true });
  console.log("ORIGIN_FLAG_TESTS_OK");
});
