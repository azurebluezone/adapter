// Dated syllabus checkpoints: the index is derived from the append-only ledger,
// and the context pack shows the latest checkpoint plus its delta.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  parseSyllabusLessons,
  readSyllabusIndex,
  writeSyllabusIndex,
} from "../src/zombie/syllabusCheckpoint.ts";
import { appendSyllabus } from "../src/zombie/syllabus.ts";
import { buildContextPack } from "../src/zombie/context.ts";

function seedLedger(count = 9): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-checkpoint-"));
  fs.mkdirSync(path.join(root, ".zombiecoder", "memory"), { recursive: true });
  const lines = ["# ZombieCoder Syllabus", "", "## 6. Lessons (append-only)", ""];
  for (let index = 1; index <= count; index += 1) {
    lines.push(`### Lesson ${index}`, `BODY-${index}`, "", `_recorded 2026-12-${String(index).padStart(2, "0")}T00:00:00.000Z_`, "");
  }
  fs.writeFileSync(path.join(root, ".zombiecoder", "syllabus.md"), lines.join("\n"));
  return root;
}

test("dated syllabus checkpoint index records sha256 lesson ranges", () => {
  const root = seedLedger(9);
  const result = writeSyllabusIndex(root);
  assert.ok(result);
  assert.equal(result.changed, true);
  const index = readSyllabusIndex(root);
  assert.ok(index);
  assert.equal(index.version, 1);
  assert.equal(index.lessonCount, 9);
  assert.deepEqual(index.checkpoints.map((checkpoint) => [checkpoint.from, checkpoint.to]), [[1, 4], [5, 8]]);

  const text = fs.readFileSync(path.join(root, ".zombiecoder", "syllabus.md"), "utf8");
  const lessons = parseSyllabusLessons(text);
  for (const checkpoint of index.checkpoints) {
    const joined = lessons
      .slice(checkpoint.from - 1, checkpoint.to)
      .map((lesson) => lesson.text)
      .join("");
    assert.equal(checkpoint.sha256, createHash("sha256").update(joined).digest("hex"));
    assert.equal(checkpoint.bytes, Buffer.byteLength(joined, "utf8"));
  }

  const indexFile = path.join(root, ".zombiecoder", "syllabus-index.json");
  const before = fs.readFileSync(indexFile, "utf8");
  writeSyllabusIndex(root);
  assert.equal(fs.readFileSync(indexFile, "utf8"), before, "an unchanged ledger must not churn the index");

  appendSyllabus(root, "Lesson 10", "BODY-10");
  const updated = readSyllabusIndex(root);
  assert.ok(updated);
  assert.equal(updated.lessonCount, 10);
  assert.deepEqual(
    updated.checkpoints.map((checkpoint) => checkpoint.sha256),
    index.checkpoints.map((checkpoint) => checkpoint.sha256),
    "appending a lesson must not invalidate an old checkpoint",
  );
  assert.equal(fs.existsSync(path.join(root, ".zombiecoder", "memory", "compact.json")), false);
  console.log("SYLLABUS_CHECKPOINT_ROW_OK");
});

test("pack shows latest checkpoint plus delta lessons", () => {
  const root = seedLedger(9);
  writeSyllabusIndex(root);
  const pack = buildContextPack(root, "manu", [], "");
  assert.match(pack.text, /Latest checkpoint: lessons 5-8/);
  assert.match(pack.text, /delta: lesson 9/);
  assert.match(pack.text, /BODY-9/);
  assert.doesNotMatch(pack.text, /BODY-1\b/);
  console.log("PACK_DELTA_ROW_OK");
});
