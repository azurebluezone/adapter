#!/usr/bin/env node
// Visible-surface check: footprint health, automatic roadmap, the UI payload shape
// and the context-pack sections.
//
//   node --experimental-strip-types scripts/check-ui-surface.mjs
//
// Every assertion below imports the real module or calls the real tool; a
// source scan is used only for the "no raw synthetic card" rule, where the
// point is the call site itself.
//
// Final line: UI_SURFACE_OK

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AGENT_CONTROLLERS } from "../src/agents/index.ts";
import { buildContextPack } from "../src/zombie/context.ts";
import { memoryCompactFile, ssotFile, syllabusFile } from "../src/zombie/paths.ts";
import { ROADMAP_MIN_FILES, roadmapFile, roadmapSummary } from "../src/zombie/roadmap.ts";
import { recordProjectFootprint } from "../src/zombie/syllabus.ts";
import { hasEmojiOrIcon, uiCard } from "../src/zombie/uiCard.ts";

const failures = [];

function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

const tmpRoots = [];
function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zc-ui-"));
  tmpRoots.push(root);
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  return root;
}

function fingerprint(root, files) {
  return {
    root,
    scannedAt: "2026-11-23T00:00:00.000Z",
    totalFiles: files.length,
    totalDirs: 8,
    totalBytes: files.length * 120,
    truncated: false,
    languages: [{ name: "TypeScript", files: files.length, bytes: files.length * 120 }],
    topLevel: [{ name: "src", kind: "dir" }],
    markers: ["package.json", ".git", "README.md"],
    manifests: { package: { name: "demo", version: "1.0.0" } },
    tree: [],
    files,
    indexedFiles: files.length,
    indexTruncated: false,
    ignored: [],
  };
}

// 1. A complete big project: the roadmap file is generated with real
//    checkboxes, and the syllabus lesson carries the health block.
const bigRoot = makeProject();
const bigFiles = [
  "package.json",
  "README.md",
  "docs/guide.md",
  "test/unit.test.ts",
  "scripts/check-demo.mjs",
  ".github/workflows/ci.yml",
  ...Array.from({ length: ROADMAP_MIN_FILES + 30 }, (_, index) => `src/mod${index % 7}/file${index}.ts`),
];
const big = recordProjectFootprint(bigRoot, fingerprint(bigRoot, bigFiles));
const bigSyllabus = fs.readFileSync(syllabusFile(bigRoot), "utf8");
const roadmapText = fs.readFileSync(roadmapFile(bigRoot), "utf8");
check("a big project writes the roadmap file", big.roadmap.big === true && big.roadmap.written === true);
check("the roadmap file carries real checkboxes", /^- \[[ x]\] /m.test(roadmapText));
check("the roadmap file names the next open item", /^## Next$/m.test(roadmapText));
check("the roadmap digest is stable and non-empty", roadmapText.includes("auto-generated"));
check(
  "the syllabus lesson carries the health block",
  bigSyllabus.includes("**Problems found**") && bigSyllabus.includes("**Roadmap**"),
);
check("a healthy big project reports no scan problem", big.problems.length === 0, big.problems.join(" | "));
const again = recordProjectFootprint(bigRoot, fingerprint(bigRoot, bigFiles));
check("the same fingerprint does not append twice", again.appended === false);

// 2. A sparse project: the real gaps are written into the syllabus.
const sparseRoot = makeProject();
const sparse = recordProjectFootprint(sparseRoot, fingerprint(sparseRoot, ["src/index.ts", "src/util.ts"]));
const sparseSyllabus = fs.readFileSync(syllabusFile(sparseRoot), "utf8");
check("a sparse project reports missing tests", sparse.problems.some((item) => /test/i.test(item)));
check("a sparse project reports the missing README", sparse.problems.some((item) => /README/i.test(item)));
check(
  "every reported problem is written to the syllabus",
  sparse.problems.every((item) => sparseSyllabus.includes(item)),
  `${sparse.problems.length} problems`,
);
check("a small project does not get a roadmap", sparse.roadmap.big === false && !fs.existsSync(roadmapFile(sparseRoot)));
check(
  "the small-project lesson says why the roadmap is absent",
  sparseSyllabus.includes(`below the ${ROADMAP_MIN_FILES}-file big-project threshold`),
);

// 3. One UI payload shape: full text in `description`, source `goal`, no
//    emoji/icon, and every synthetic call site goes through the helper.
const card = uiCard({ sessionID: "ses_ui", kind: "demo", text: "Footprint check\n\nProblems found: 2" });
check("the card keeps the full text", card.description === "Footprint check\n\nProblems found: 2");
check("the card uses the full-message source", card.metadata.source === "goal");
check("the card carries its semantic kind", card.metadata.kind === "demo");
const emojiCard = uiCard({ sessionID: "ses_ui", kind: "demo", text: "🧭 check 👋 done" });
check("emoji and icons are stripped from cards", emojiCard.text === "check  done" || emojiCard.text === "check done");
check("the emoji detector sees a real emoji", hasEmojiOrIcon("🧭 check") === true);
check("the emoji detector passes plain Bengali text", hasEmojiOrIcon("ফুটপ্রিন্ট দেখে নিলাম") === false);

for (const file of ["src/zombie/server.ts", "src/plugin.ts"]) {
  const source = fs.readFileSync(file, "utf8");
  const calls = [...source.matchAll(/deps\.synthetic\(\s*([\s\S]{0,20})/g)];
  check(
    `${file}: every synthetic call builds a uiCard`,
    calls.every((match) => match[1].trimStart().startsWith("uiCard(")),
    `${calls.length} call(s)`,
  );
  check(`${file}: no raw short description card remains`, !/description:\s*"zombiecoder/.test(source));
}

// 4. Every agent prompt carries the tone, narration, no-symbol and
//    one-question rules through the shared block.
const prompts = AGENT_CONTROLLERS.map((agent) => [agent.id, agent.prompt()]);
const requiredRules = [
  "Barishal",
  "one short Bengali line",
  "No emoji, icon, arrow, check mark or decorative symbol",
  "at most one precise question",
  "Complexity budget",
];
check("the roster still has twelve agents", prompts.length === 12, `${prompts.length}`);
for (const rule of requiredRules) {
  const missing = prompts.filter(([, prompt]) => !prompt.includes(rule)).map(([id]) => id);
  check(`every prompt carries the rule: ${rule}`, missing.length === 0, missing.join(", "));
}

// 5. The context pack shows the original intent, judge state, latest
//    investigation, roadmap and the archive pointer.
const contextRoot = bigRoot;
fs.writeFileSync(
  syllabusFile(contextRoot),
  [
    "# Syllabus",
    "",
    "### Investigation — preview bug",
    "",
    "- Root cause: the synthetic description was truncated to one line.",
    "",
    "### Goal Contract gc-ui",
    "",
    "- status: open",
    "- goal: Ship the visible surface",
    "",
  ].join("\n"),
);
fs.writeFileSync(ssotFile(contextRoot), "# SSOT\n\n## 1. Project\n\n- Name: demo\n");
fs.mkdirSync(path.dirname(memoryCompactFile(contextRoot)), { recursive: true });
fs.writeFileSync(
  memoryCompactFile(contextRoot),
  JSON.stringify({ sessions: { ses_ctx: { request: "ORIGINAL_INTENT_SENTINEL: footprint and roadmap" } } }),
);
const pack = buildContextPack(
  contextRoot,
  "zombiecoder",
  [],
  "current turn request",
  "ses_ctx",
  "",
  {
    judge: {
      due: true,
      contractID: "gc-ui",
      verdict: null,
      pendingQuestion: "Which file proves the roadmap?",
      questions: 1,
    },
  },
);
check("the pack shows the stored original intent", pack.text.includes("ORIGINAL_INTENT_SENTINEL"));
check(
  "the pack shows the deterministic judge state",
  pack.text.includes("### Judge state") && pack.text.includes("Release: final response requires PASS"),
);
check("the pack shows the latest investigation lesson", pack.text.includes("### Latest investigation (syllabus)"));
check("the pack shows the roadmap", pack.text.includes("### Roadmap (auto)") && pack.text.includes(roadmapFile(contextRoot)));
check("the pack points at the append-only archive", pack.text.includes("append-only at"));
check("the pack still keeps the current request authoritative", pack.text.includes("### Current user request (source of truth)"));
const summary = roadmapSummary(contextRoot);
check("the roadmap summary exposes the next open item", Boolean(summary) && typeof summary.next === "string");

for (const root of tmpRoots) fs.rmSync(root, { recursive: true, force: true });

if (failures.length > 0) {
  console.error(`\nui-surface check failed: ${failures.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("\nUI_SURFACE_OK");
}
