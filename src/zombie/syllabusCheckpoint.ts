// Dated syllabus checkpoints.
//
// The syllabus is append-only. A checkpoint is a derived, dated index over a
// stable range of lessons: the exact lesson text, its byte size and a SHA-256
// over that range. Old checkpoints are reused only while their hash still
// matches the live ledger, so a stale index can never become a second source
// of truth.

import { readJson, readText, sha256, writeJson } from "./io.ts";
import { syllabusFile, syllabusIndexFile } from "./paths.ts";

export const SYLLABUS_INDEX_VERSION = 1;
export const CHECKPOINT_LESSON_SIZE = 4;

export type SyllabusLesson = {
  /** 1-based position among real lessons (Goal Contract blocks excluded). */
  index: number;
  heading: string;
  /** Exact bytes from the `### ` heading to the next heading or EOF. */
  text: string;
  recordedAt: string;
};

export type SyllabusCheckpoint = {
  id: string;
  from: number;
  to: number;
  lessons: number;
  bytes: number;
  sha256: string;
  recordedFrom: string;
  recordedTo: string;
  createdAt: string;
};

export type SyllabusIndex = {
  version: number;
  file: string;
  generatedAt: string;
  lessonCount: number;
  checkpoints: SyllabusCheckpoint[];
};

export type SyllabusIndexResult = {
  file: string;
  index: SyllabusIndex;
  changed: boolean;
};

export type SyllabusCheckpointView = {
  lessons: SyllabusLesson[];
  checkpoint: SyllabusCheckpoint;
  /** 0-based index of the first lesson after the checkpoint. */
  deltaStart: number;
  delta: SyllabusLesson[];
};

const LESSONS_HEADING = /^## \d+\. Lessons[^\n]*$/m;
const LESSON_HEADING = /^### (.+)$/gm;
const GOAL_CONTRACT_HEADING = /^Goal Contract\b/i;

function recordedAt(heading: string, text: string): string {
  const marker = /_recorded ([^\s_]+)_/.exec(text)?.[1] ?? "";
  if (marker) return marker;
  const dated = /(\d{4}-\d{2}-\d{2})/.exec(heading)?.[1] ?? "";
  return dated;
}

/**
 * Parse the lessons section into exact slices. `Goal Contract` blocks are
 * written into the same section by the plugin but are not lessons: they are
 * filtered out before the lesson indexes are assigned.
 */
export function parseSyllabusLessons(text: string): SyllabusLesson[] {
  const value = String(text ?? "");
  const section = LESSONS_HEADING.exec(value);
  if (!section) return [];
  const bodyStart = section.index + section[0].length;
  const body = value.slice(bodyStart);
  const blocks: { heading: string; start: number; end: number }[] = [];
  LESSON_HEADING.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LESSON_HEADING.exec(body)) !== null) {
    blocks.push({ heading: match[1].trim(), start: bodyStart + match.index, end: body.length + bodyStart });
  }
  for (let index = 0; index < blocks.length; index += 1) {
    blocks[index].end = index + 1 < blocks.length ? blocks[index + 1].start : value.length;
  }
  return blocks
    .filter((block) => !GOAL_CONTRACT_HEADING.test(block.heading))
    .map((block, index) => {
      const slice = value.slice(block.start, block.end);
      return {
        index: index + 1,
        heading: block.heading,
        text: slice,
        recordedAt: recordedAt(block.heading, slice),
      };
    });
}

function checkpointID(from: number, to: number): string {
  return `cp-${from}-${to}`;
}

function buildCheckpoints(
  lessons: SyllabusLesson[],
  existing?: SyllabusIndex | null,
): SyllabusCheckpoint[] {
  const reuse = new Map((Array.isArray(existing?.checkpoints) ? existing.checkpoints : []).map((entry) => [entry.id, entry]));
  const now = new Date().toISOString();
  const out: SyllabusCheckpoint[] = [];
  // A checkpoint always leaves at least one newer lesson outside it, so the
  // pack can show the checkpoint plus a real delta instead of hiding the newest.
  for (let start = 0; start + CHECKPOINT_LESSON_SIZE < lessons.length; start += CHECKPOINT_LESSON_SIZE) {
    const chunk = lessons.slice(start, start + CHECKPOINT_LESSON_SIZE);
    const joined = chunk.map((lesson) => lesson.text).join("");
    const hash = sha256(joined);
    const from = start + 1;
    const to = start + chunk.length;
    const id = checkpointID(from, to);
    const prior = reuse.get(id);
    out.push({
      id,
      from,
      to,
      lessons: chunk.length,
      bytes: Buffer.byteLength(joined, "utf8"),
      sha256: hash,
      recordedFrom: chunk[0]?.recordedAt ?? "",
      recordedTo: chunk[chunk.length - 1]?.recordedAt ?? "",
      createdAt: prior && prior.sha256 === hash ? prior.createdAt : now,
    });
  }
  return out;
}

export function writeSyllabusIndex(projectRoot: string): SyllabusIndexResult | null {
  const file = syllabusFile(projectRoot);
  const text = readText(file);
  if (text === undefined) return null;
  const indexFile = syllabusIndexFile(projectRoot);
  const existing = readJson<SyllabusIndex>(indexFile);
  const lessons = parseSyllabusLessons(text);
  const checkpoints = buildCheckpoints(lessons, existing);
  const unchanged =
    existing?.version === SYLLABUS_INDEX_VERSION &&
    existing.lessonCount === lessons.length &&
    JSON.stringify(existing.checkpoints) === JSON.stringify(checkpoints);
  const index: SyllabusIndex = {
    version: SYLLABUS_INDEX_VERSION,
    file,
    generatedAt: unchanged ? existing!.generatedAt : new Date().toISOString(),
    lessonCount: lessons.length,
    checkpoints,
  };
  if (unchanged) return { file: indexFile, index, changed: false };
  writeJson(indexFile, index);
  return { file: indexFile, index, changed: true };
}

export function readSyllabusIndex(projectRoot: string): SyllabusIndex | null {
  const value = readJson<SyllabusIndex>(syllabusIndexFile(projectRoot));
  if (!value || value.version !== SYLLABUS_INDEX_VERSION || !Array.isArray(value.checkpoints)) return null;
  return value;
}

/** Latest valid checkpoint plus the lessons that came after it. */
export function syllabusCheckpointView(text: string): SyllabusCheckpointView | null {
  const lessons = parseSyllabusLessons(text);
  const checkpoints = buildCheckpoints(lessons, null);
  const checkpoint = checkpoints[checkpoints.length - 1];
  if (!checkpoint) return null;
  const joined = lessons
    .slice(checkpoint.from - 1, checkpoint.to)
    .map((lesson) => lesson.text)
    .join("");
  // The index is derived; if the ledger no longer matches the recorded hash,
  // the checkpoint is stale and the caller must fall back to the full excerpt.
  if (sha256(joined) !== checkpoint.sha256) return null;
  return {
    lessons,
    checkpoint,
    deltaStart: checkpoint.to,
    delta: lessons.slice(checkpoint.to),
  };
}
