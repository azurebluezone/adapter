// Footprint lesson tests: a new directory leaves one trace, a restart leaves none.

import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { scanProject } from "../src/zombie/scan.ts";
import { appendSyllabus, ensureSyllabus, readSyllabus, recordProjectFootprint } from "../src/zombie/syllabus.ts";
import { auditFile } from "../src/zombie/paths.ts";

function project(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-footprint-"));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const x = 1;\n", "utf8");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }), "utf8");
  return root;
}

test("first run appends one footprint lesson with the audit summary", () => {
  const root = project();
  const fp = scanProject(root);
  ensureSyllabus(root, fp, ["manu"]);
  fs.mkdirSync(path.dirname(auditFile(root)), { recursive: true });
  fs.appendFileSync(
    auditFile(root),
    JSON.stringify({ kind: "tool", tool: "shell", status: "error" }) + "\n",
    "utf8",
  );
  const first = recordProjectFootprint(root, fp);
  assert.equal(first.appended, true);
  const text = readSyllabus(root) ?? "";
  assert.match(text, /Project footprint \(auto\)/);
  assert.match(text, new RegExp(first.marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(text, /Tool failures: shell×1/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a restart with the same tree does not append again", () => {
  const root = project();
  const fp = scanProject(root);
  ensureSyllabus(root, fp, ["manu"]);
  assert.equal(recordProjectFootprint(root, fp).appended, true);
  const second = recordProjectFootprint(root, fp);
  assert.equal(second.appended, false);
  const count = (readSyllabus(root) ?? "").split("Project footprint (auto)").length - 1;
  assert.equal(count, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a changed tree produces a new marker", () => {
  const root = project();
  const before = scanProject(root);
  ensureSyllabus(root, before, ["manu"]);
  const first = recordProjectFootprint(root, before);
  fs.writeFileSync(path.join(root, "src", "extra.ts"), "export const y = 2;\n", "utf8");
  const after = scanProject(root);
  const record = recordProjectFootprint(root, after);
  assert.equal(record.appended, true);
  assert.notEqual(record.marker, first.marker);
  assert.match(record.marker, new RegExp(`^fp:${after.totalFiles}/`));
  fs.rmSync(root, { recursive: true, force: true });
});

test("a growing log changes bytes but not the footprint marker", () => {
  const root = project();
  fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  fs.writeFileSync(path.join(root, "logs", "server.log"), "boot\n", "utf8");
  const before = scanProject(root);
  const first = recordProjectFootprint(root, before);
  assert.equal(first.appended, true);

  fs.appendFileSync(path.join(root, "logs", "server.log"), "heartbeat ".repeat(200), "utf8");
  const after = scanProject(root);
  assert.notEqual(after.totalBytes, before.totalBytes, "the byte count really moved");
  const second = recordProjectFootprint(root, after);
  assert.equal(second.appended, false, "same tree shape must not append a second footprint");
  const count = (readSyllabus(root) ?? "").split("Project footprint (auto)").length - 1;
  assert.equal(count, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a fresh project indexes every file and says the footprint is complete", () => {
  const root = project();
  fs.mkdirSync(path.join(root, "src", "deep"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "deep", "mod.ts"), "export const z = 3;\n", "utf8");
  fs.writeFileSync(path.join(root, "docs", "readme.md"), "# docs\n", "utf8");

  const fp = scanProject(root);
  assert.equal(fp.totalFiles, 4);
  assert.equal(fp.indexedFiles, 4, "every file must be named in the index");
  assert.equal(fp.indexTruncated, false);
  assert.deepEqual(
    [...fp.files].sort(),
    ["docs/readme.md", "package.json", "src/app.ts", "src/deep/mod.ts"],
  );

  ensureSyllabus(root, fp, ["manu"]);
  const text = readSyllabus(root) ?? "";
  assert.match(text, /File index \| 4 \/ 4 \(complete\)/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("the seed carries read-only health hints from the real tree", () => {
  const root = project();
  fs.mkdirSync(path.join(root, "tests"), { recursive: true });
  fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  fs.mkdirSync(path.join(root, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(root, "tests", "app.test.ts"), "// test\n", "utf8");
  fs.writeFileSync(path.join(root, "logs", "server.log"), "ERROR: refused\n", "utf8");
  fs.writeFileSync(path.join(root, ".github", "workflows", "ci.yml"), "name: ci\n", "utf8");
  fs.writeFileSync(path.join(root, "README.md"), "# fixture\n", "utf8");

  ensureSyllabus(root, scanProject(root), ["manu"]);
  const text = readSyllabus(root) ?? "";
  assert.match(text, /### Health hints \(auto\)/);
  assert.match(text, /\| Test files \| 1 \|/);
  assert.match(text, /\| Log files \| 1 \|/);
  assert.match(text, /\| CI config \| 1 \|/);
  assert.match(text, /\| Docs \| 1 \|/);
  assert.match(text, /no test command ran/);
  assert.match(text, /project_onboarding/);

  const again = ensureSyllabus(root, scanProject(root), ["manu"]);
  assert.equal(again.created, false);
  assert.equal(again.upgraded, undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a lesson appended before the seed survives the first seed upgrade", () => {
  const root = project();
  // A contract or onboarding lesson can land before the watchdog seeds the
  // file; the later upgrade must not replace that content with the placeholder.
  appendSyllabus(root, "Goal Contract gc-preseed", "- status: open\n- goal: keep me\n");
  const fp = scanProject(root);
  ensureSyllabus(root, fp, ["manu"]);
  const text = readSyllabus(root) ?? "";
  assert.match(text, /### Goal Contract gc-preseed/);
  assert.match(text, /- status: open/);
  assert.match(text, /## 6\. Lessons \(append-only\)/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a capped scan reports truncation instead of pretending completeness", () => {
  const root = project();
  fs.writeFileSync(path.join(root, "extra.ts"), "export const y = 2;\n", "utf8");
  fs.writeFileSync(path.join(root, "extra.md"), "# extra\n", "utf8");
  const fp = scanProject(root, { maxIndexedFiles: 2 });
  assert.equal(fp.totalFiles, 4);
  assert.equal(fp.indexedFiles, 2);
  assert.equal(fp.indexTruncated, true);

  ensureSyllabus(root, fp, ["manu"]);
  const text = readSyllabus(root) ?? "";
  assert.match(text, /File index \| 2 \/ 4 \(truncated/);
  fs.rmSync(root, { recursive: true, force: true });
});
