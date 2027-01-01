// Compact context engineering for every model call.
//
// The provider should not receive the whole repository or the whole session.
// It receives a bounded pack: project goal, allowed root, SSOT excerpt,
// syllabus excerpt and the most recent session memory. The full files remain
// available through tools; the pack is the cheap default.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readJson, readText, sha256 } from "./io.ts";
import { KEEP_RECENT, readIndex, type MemoryMessage } from "./memory.ts";
import { readSyllabus } from "./syllabus.ts";
import { memoryArchiveFile, memoryCompactFile, memoryDir, memoryIndexFile, ssotFile, syllabusFile } from "./paths.ts";
import { extractTerms, FOCUS_LIMITS, listProjectFiles, resolveFocus, type FocusPlan } from "./focus.ts";
import { contractAmendments, openContracts } from "./goalContract.ts";
import { classifyIntent, type Intent } from "./intent.ts";
import type { JudgeRuntimeState } from "./intentJudge.ts";
import { discoverTechnologyProfiles } from "./projectProfile.ts";
import { roadmapSummary } from "./roadmap.ts";
import { originFlagFile, originFlagLine, readOriginFlag } from "./originFlag.ts";
import { stripUnexpectedScripts } from "./sanitize.ts";
import { isTrivialMessage } from "./taskClass.ts";
import { skillLiteSection, type SkillLiteSection } from "./skillLibrary.ts";
import { reportPromptBudget } from "./promptBudget.ts";
import { syllabusCheckpointView } from "./syllabusCheckpoint.ts";
import { allowedSpecialistTargets, canDelegate, MAX_PARALLEL_SPECIALISTS } from "../roster.ts";

export const CONTEXT_LIMITS = {
  // Only the slices an agent needs for the current task. The full SSOT and
  // syllabus stay on disk and are read on demand through tools. The budgets are
  // large enough that the standing rules and the project identity are not cut:
  // a 2-7% excerpt made the model answer without ever seeing the matrix.
  ssot: 1600,
  // An explicitly requested section is bigger than the pack slice but is still
  // bounded: a deep structure tree is not permission to resend the whole file.
  ssotSection: 4000,
  syllabus: 1000,
  rules: 1600,
  // The onboarding record is the project's identity, not the newest lesson.
  // Keep it visible even after later agent notes push it up the append-only file.
  onboarding: 650,
  // An explicit lesson request is bounded too; the tool reports truncation.
  syllabusLesson: 2000,
  request: 1100,
  focus: 600,
  memoryPerMessage: 80,
  memoryTotal: 1100,
  // Two YAML skill-lite cards: the trigger, the first steps and provenance.
  skillLite: 700,
  // The checkpoint line, contract template and budget report are governance
  // text, not project bulk. Keep 600 chars of headroom so the stewards and
  // memory tail are not clipped by them.
  total: 9600,
} as const;

// Which SSOT sections each role actually needs. A documentation agent does not
// need the technology census; an architecture agent does not need the whole
// structure tree. Unknown agents get the three cheap essentials.
const SSOT_FOCUS: Record<string, string[]> = {
  manu: ["## 1. Project", "## 3. Structure"],
  jarin: ["## 1. Project", "## 2. Detected technologies", "## 3. Structure"],
  brishti: ["## 1. Project", "## 2. Detected technologies"],
  rashed: ["## 1. Project", "## 2. Detected technologies", "## 3. Structure"],
  halim: ["## 1. Project", "## 3. Structure"],
  majnu: ["## 1. Project", "## 2. Detected technologies"],
  nila: ["## 1. Project", "## 3. Structure"],
  tuhin: ["## 1. Project", "## 2. Detected technologies"],
  zombiecoder: ["## 1. Project", "## 2. Detected technologies"],
  "regex-mad": ["## 1. Project", "## 2. Detected technologies", "## 3. Structure"],
};
const DEFAULT_SSOT_FOCUS = ["## 1. Project", "## 2. Detected technologies", "## 3. Structure"];
const SSOT_SECTION_BUDGET: Record<string, number> = {
  "## 1. Project": 350,
  "## 2. Detected technologies": 260,
  "## 3. Structure": 420,
};

// The validator is strict: the exact request line, real commands, distinct
// observable markers. A worked card in the pack is cheaper than a rejected
// open call and a lost turn.
const GOAL_CONTRACT_TEMPLATE = [
  "### Goal contract template (replace every <...>)",
  "goal: <one-line outcome> | input: <the user's exact request>",
  "scope: src/..., test/...",
  "expected: PACK_OK",
  "check: <real command> && printf 'PACK_OK\\n'",
  "match: contains",
  "intentChecklist:",
  "  - requirement: <request term plus outcome>",
  "    check: <real command for this row>",
  "    expected: ROW1_OK",
  "    match: contains",
].join("\n");

// Who owns each context surface. The UI line names them so a user can see that
// SSOT, syllabus and memory are being managed, not silently assumed.
export const CONTEXT_OWNERS = {
  ssot: { agent: "manu", role: "Chief Systems Architect" },
  syllabus: { agent: "halim", role: "Documentation & Knowledge Engineer" },
  memory: { agent: "zombiecoder", role: "Chief Arbiter" },
  skills: { agent: "tuhin", role: "AIML & Model Auditor" },
  gate: { agent: "brishti", role: "Chief Security & Trust Analyst" },
} as const;

export type ContextOwners = typeof CONTEXT_OWNERS;

export type ContextFileStatus = {
  file: string;
  exists: boolean;
  bytes: number;
  lines: number;
  sha256: string;
  headings: string[];
};

export type MemoryStatus = {
  indexFile: string;
  sessions: number;
  archives: number;
  recent: number;
};

export type ContextPack = {
  text: string;
  bytes: number;
  uiLine: string;
  allowedRoot: string;
  ssot: ContextFileStatus;
  syllabus: ContextFileStatus;
  /** Bytes of the SSOT excerpt actually prepared for the prompt, not the file. */
  ssotExcerptBytes: number;
  /** Bytes of the syllabus excerpt actually prepared for the prompt, not the file. */
  syllabusExcerptBytes: number;
  /** Target files resolved from the user's message, when one was available. */
  focus: FocusPlan | null;
  /** Deterministic routing hint; never replaces the user's literal request. */
  intent: Intent;
  /** YAML skill-lite cards routed from this turn's request (null when no install root). */
  skillLite: SkillLiteSection | null;
  /** Open goal contracts for this working directory, shared across sessions. */
  openContractIDs: string[];
  memory: MemoryStatus;
  owners: ContextOwners;
};

// Provider-facing text must not carry the OS home directory. `/home/<user>` (or
// `C:\Users\<user>`) reveals the account name and device layout on every
// request, and a model provider is a third party. Tools still receive the real
// absolute paths — evidence quality is unchanged; only the copy that leaves the
// machine is rewritten to `~`.
const HOME_DIR = (() => {
  try {
    return os.homedir();
  } catch {
    return "";
  }
})();

export function stripHomePath(text: string, home = HOME_DIR): string {
  const value = String(text ?? "");
  const target = String(home ?? "").trim();
  if (!target || target === "/" || target === "\\") return value;
  const variants = new Set([
    target,
    target.replace(/\\/g, "/"),
    target.replace(/\//g, "\\"),
  ]);
  let out = value;
  for (const variant of variants) {
    if (variant) out = out.split(variant).join("~");
  }
  return out;
}

// A message may name a directory this session cannot touch. The pack has to say
// that out loud; otherwise the model treats a folder it cannot read as if it had
// inspected it, and the error rate climbs with distance from the working tree.
const CITED_PATH =
  /(?:~\/|\/)?(?:home|Users)\/[\w.@-]+(?:\/[\w.@-]+)+|\/(?:tmp|var|etc|opt|mnt|media|srv|root)\/[\w.@-]+(?:\/[\w.@-]+)*/g;

function absoluteCitation(token: string): string | null {
  const raw = token.trim().replace(/[.,:;]+$/, "");
  if (!raw) return null;
  if (raw.startsWith("~/")) return HOME_DIR ? path.join(HOME_DIR, raw.slice(2)) : null;
  // A path pasted without its leading slash ("home/u/project") is still that
  // absolute path; treating it as relative to the project would hide it.
  return raw.startsWith("/") ? raw : "/" + raw;
}

/** Paths from the request that resolve outside the allowed root, in order. */
export function outsideRootPaths(message: string, projectRoot: string): string[] {
  const text = String(message ?? "").replace(/https?:\/\/\S+/gi, " ");
  const root = path.resolve(projectRoot);
  const out: string[] = [];
  for (const match of text.matchAll(CITED_PATH)) {
    const token = match[0];
    const absolute = absoluteCitation(token);
    if (!absolute) continue;
    const rel = path.relative(root, path.resolve(absolute));
    const inside = rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    if (!inside && !out.includes(token)) out.push(token);
  }
  return out;
}

function clip(text: string, limit: number, from: "head" | "tail" = "head"): string {
  const value = String(text ?? "").trim();
  if (value.length <= limit) return value;
  const sliced = from === "head" ? value.slice(0, limit) : value.slice(value.length - limit);
  return `${from === "head" ? sliced.trimEnd() : sliced.trimStart()}\n[... truncated: ${value.length - limit} chars ...]`;
}

function headings(text: string): string[] {
  return String(text ?? "")
    .split(/\r?\n/)
    .filter((line) => /^##\s+/.test(line))
    .map((line) => line.replace(/^##\s+/, "").trim())
    .slice(0, 20);
}

function fileStatus(file: string, text: string | undefined): ContextFileStatus {
  const value = text ?? "";
  return {
    file,
    exists: text !== undefined,
    bytes: Buffer.byteLength(value, "utf8"),
    lines: value ? value.split(/\r?\n/).length : 0,
    sha256: value ? sha256(value) : "",
    headings: headings(value),
  };
}

// The `context` hook fires on every model request, so re-reading and re-hashing
// a 26 KB SSOT file each time is pure latency. Cache by (path, mtime, size):
// the file is re-read only when it actually changes on disk.
type Snapshot = { mtimeMs: number; size: number; text: string | undefined; status: ContextFileStatus };
const snapshotCache = new Map<string, Snapshot>();

function statKey(file: string): { mtimeMs: number; size: number } | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return null;
  }
}

function snapshot(file: string, read: () => string | undefined): Snapshot {
  const key = statKey(file);
  const cached = snapshotCache.get(file);
  if (key && cached && cached.mtimeMs === key.mtimeMs && cached.size === key.size) return cached;
  const text = read();
  const value: Snapshot = {
    mtimeMs: key?.mtimeMs ?? 0,
    size: key?.size ?? -1,
    text,
    status: fileStatus(file, text),
  };
  snapshotCache.set(file, value);
  return value;
}

function section(text: string, prefix: string, limit: number): string {
  const start = text.indexOf(prefix);
  if (start < 0) return "";
  const next = text.indexOf("\n## ", start + prefix.length);
  const body = next >= 0 ? text.slice(start, next) : text.slice(start);
  return clip(body, limit);
}

export function ssotExcerpt(text: string, agentID: string): string {
  const focus = SSOT_FOCUS[agentID] ?? DEFAULT_SSOT_FOCUS;
  const parts = focus
    .map((prefix) => section(text, prefix, SSOT_SECTION_BUDGET[prefix] ?? 300))
    .filter(Boolean);
  const joined = clip(parts.join("\n\n"), CONTEXT_LIMITS.ssot);
  // A hand-edited SSOT without the numbered headings must still give the model
  // a bounded view: the fallback is the clipped head, never the whole file.
  return joined || clip(text, CONTEXT_LIMITS.ssot);
}

/** Section headings in order: the index an agent may request a slice from. */
export function ssotSectionHeadings(text: string): string[] {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^##\s+/.test(line));
}

export type SsotSectionPick = { title: string; body: string; truncated: boolean };

/**
 * One SSOT section by number ("3"), heading ("## 3. Structure") or title
 * substring (case-insensitive). Null when nothing matches; the caller reports
 * the real headings instead of falling back to the whole file.
 */
export function ssotSectionPick(
  text: string,
  selector: string,
  limit = CONTEXT_LIMITS.ssotSection,
): SsotSectionPick | null {
  const key = String(selector ?? "").trim();
  if (!key) return null;
  const lines = String(text ?? "").split(/\r?\n/);
  const headings = lines
    .map((line, index) => ({ line: line.trim(), index }))
    .filter((entry) => /^##\s+/.test(entry.line));
  const wants = key.replace(/^#+\s*/, "").toLowerCase();
  const found =
    headings.find((entry) => {
      const title = entry.line.replace(/^##\s+/, "").trim().toLowerCase();
      const number = /^(\d+)\./.exec(title)?.[1] ?? "";
      return title === wants || number === wants || title.includes(wants);
    }) ?? null;
  if (!found) return null;
  const next = headings.find((entry) => entry.index > found.index);
  const body = lines.slice(found.index, next ? next.index : lines.length).join("\n").trim();
  const clipped = clip(body, limit);
  return { title: found.line, body: clipped, truncated: clipped.length !== body.length };
}

const ONBOARDING_MARKER = /`onboarding:[a-f0-9]{12}`/;
const ONBOARDING_FIELDS = [
  /^- Project:/,
  /^- Project root:/,
  /^- Files \/ bytes:/,
  /^- Languages:/,
  /^- Top level:/,
  /^- Docs:/,
  /^- Tests:/,
  /^- Logs:/,
  /^- Markers:/,
  /^- Git:/,
];

function onboardingSection(lines: string[], heading: string, limit: number): string[] {
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) return [];
  const out: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) {
      if (out.length > 0) break;
      continue;
    }
    if (/^\*\*/.test(line)) break;
    if (line.startsWith("- ")) out.push(line);
    if (out.length >= limit) break;
  }
  return out;
}

function onboardingExcerpt(lesson: string): string {
  const lines = lesson.split(/\r?\n/);
  const picked = lines
    .filter((line) => ONBOARDING_FIELDS.some((pattern) => pattern.test(line)))
    .map((line) => line.trim());
  const logProblems = onboardingSection(lines, "**Log problems (tail)**", 2);
  const gaps = onboardingSection(lines, "**Evidence-backed gaps**", 4);
  const marker = lesson.match(ONBOARDING_MARKER)?.[0] ?? "";
  return [
    "### Project onboarding (current tree)",
    "",
    ...(marker ? [marker] : []),
    ...picked,
    ...(logProblems.length > 0 ? ["", ...logProblems] : []),
    ...(gaps.length > 0 ? ["", "Gaps:", ...gaps] : []),
    "",
    "Agent duty: read the full lesson; if no `Project brief` lesson carries this marker, append one (kind, contents, logs/no logs, gaps, user expectation) before the first `goal_contract`.",
  ].join("\n");
}

// The SSOT/syllabus excerpts below are role-specific and lesson-focused. The
// standing rules are the part the agent must actually obey, and they used to
// live only in the full files — so a fast-path turn could answer without ever
// seeing them. Keep a compact copy in every pack.
function sectionBody(text: string, heading: RegExp): string {
  const match = heading.exec(text);
  if (!match) return "";
  const rest = text.slice(match.index + match[0].length);
  const next = /^## \d+\. /m.exec(rest);
  return (next ? rest.slice(0, next.index) : rest).trim();
}

function standingRules(ssotText: string, syllabusText: string): string {
  // Every numbered rule is part of the contract; the old six-rule cap dropped
  // rules 7-12, including the delegation matrix and the intake/SSOT duty. The
  // byte budget, not an arbitrary count, bounds the copy.
  const rules = sectionBody(syllabusText, /^## 4\. Standing rules[^\n]*$/m)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(?:[1-9]|10|11|12|1[3-9]|20)\.\s/.test(line))
    .map((line) => `- ${line.replace(/^\d+\.\s*/, "")}`);
  const work = sectionBody(ssotText, /^## 8\. Shared operating rules[^\n]*$/m)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) =>
      /^- /.test(line) &&
      /(current user request|Substantive work order|Record verified facts|Evidence:|Writing duty)/.test(line),
    )
    .slice(0, 5);
  return clip([...rules, ...work].join("\n"), CONTEXT_LIMITS.rules);
}

function syllabusExcerpt(text: string, userMessage: string): string {
  // Lessons are the only syllabus content that changes per turn. The seed puts
  // its placeholder and signature above the first lesson, so slicing the raw
  // section used to send "_Nothing recorded yet_" to the model even when the
  // file had 12 lessons. Split on lesson headings instead and keep the newest.
  const at = text.search(/^## \d+\. Lessons[^\n]*$/m);
  if (at < 0) return "No lessons yet; read the full syllabus with read_syllabus before work.";
  const body = text.slice(at).replace(/^## \d+\. Lessons[^\n]*\n/, "");
  const lessons = body
    .split(/^### /m)
    .slice(1)
    .map((entry) => entry.trimEnd())
    .filter((entry) => entry.length > 0 && !/^Goal Contract /i.test(entry));
  if (lessons.length === 0) {
    return "No lessons yet; read the full syllabus with read_syllabus before work.";
  }
  const newestIndex = lessons.length - 1;
  const newest = lessons[newestIndex].trim();
  const onboardingIndex = lessons.findLastIndex((entry) => ONBOARDING_MARKER.test(entry));
  const view = syllabusCheckpointView(text);
  const checkpointLine = view
    ? `Latest checkpoint: lessons ${view.checkpoint.from}-${view.checkpoint.to} (${
        view.checkpoint.recordedFrom || "date unknown"
      } to ${view.checkpoint.recordedTo || "date unknown"}, ${view.checkpoint.bytes}B, sha256 ${view.checkpoint.sha256.slice(0, 12)}); delta: ${
        view.delta.length === 1 ? `lesson ${view.checkpoint.to + 1}` : `lessons ${view.checkpoint.to + 1}-${lessons.length}`
      }.`
    : "";
  const terms = extractTerms(userMessage).map((term) => term.toLowerCase());
  const relevant = lessons
    .map((entry, index) => ({
      entry,
      index,
      score: terms.reduce((score, term) => score + Number(entry.toLowerCase().includes(term)), 0),
    }))
    .filter(
      ({ index, score }) =>
        index !== newestIndex &&
        index !== onboardingIndex &&
        score > 0 &&
        (!view || index >= view.deltaStart),
    )
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);
  const header = [
    `Newest of ${lessons.length} lessons (newest last). Full history: read_syllabus.`,
    ...(checkpointLine ? [checkpointLine] : []),
  ].join("\n");
  const blocks: string[] = [];
  if (onboardingIndex >= 0) {
    blocks.push(clip(onboardingExcerpt(lessons[onboardingIndex]), CONTEXT_LIMITS.onboarding));
  }
  if (relevant.length > 0) {
    const excerpts = relevant.map(({ entry }) => `### ${entry.trim()}`).join("\n\n");
    blocks.push(clip(`Relevant prior lessons (matched current request):\n${excerpts}`, CONTEXT_LIMITS.syllabus));
  }
  if (onboardingIndex !== newestIndex) {
    blocks.push(clip(`${header}\n### ${newest}`, CONTEXT_LIMITS.syllabus));
  } else if (onboardingIndex >= 0) {
    blocks.push(header);
  }
  return blocks.join("\n\n");
}

export type SyllabusLesson = { index: number; title: string; body: string };

/** Every lesson block in file order. Index is 1-based, the number a reader sees. */
export function syllabusLessons(text: string): SyllabusLesson[] {
  const value = String(text ?? "");
  const at = value.search(/^## \d+\. Lessons[^\n]*$/m);
  if (at < 0) return [];
  const body = value.slice(at).replace(/^## \d+\. Lessons[^\n]*\n/, "");
  return body
    .split(/^### /m)
    .slice(1)
    .map((entry, position) => {
      const trimmed = entry.trimEnd();
      const newline = trimmed.indexOf("\n");
      const title = (newline >= 0 ? trimmed.slice(0, newline) : trimmed).trim();
      const rest = newline >= 0 ? trimmed.slice(newline + 1).trim() : "";
      return { index: position + 1, title, body: rest };
    })
    .filter((lesson) => lesson.title.length > 0);
}

export type SyllabusLessonPick = { lesson: SyllabusLesson; markdown: string; truncated: boolean };

function lessonMarkdown(lesson: SyllabusLesson, limit: number): SyllabusLessonPick {
  const body = `### ${lesson.title}${lesson.body ? `\n${lesson.body}` : ""}`;
  const clipped = clip(body, limit);
  return { lesson, markdown: clipped, truncated: clipped.length !== body.length };
}

/** One lesson by 1-based number or title substring; null when nothing matches. */
export function syllabusLessonPick(
  text: string,
  selector: string,
  limit = CONTEXT_LIMITS.syllabusLesson,
): SyllabusLessonPick | null {
  const key = String(selector ?? "").trim();
  if (!key) return null;
  const lessons = syllabusLessons(text);
  const number = /^#?\s*(\d+)$/.exec(key)?.[1] ?? "";
  const wanted = key.replace(/^#+\s*/, "").toLowerCase();
  const found =
    (number ? lessons.find((lesson) => lesson.index === Number(number)) : undefined) ??
    lessons.find((lesson) => lesson.title.toLowerCase().includes(wanted)) ??
    null;
  return found ? lessonMarkdown(found, limit) : null;
}

/** Keyword search over lesson titles and bodies, best match first. */
export function syllabusLessonSearch(
  text: string,
  query: string,
  max = 3,
  limit = CONTEXT_LIMITS.syllabusLesson,
): SyllabusLessonPick[] {
  const terms = extractTerms(query).map((term) => term.toLowerCase());
  if (terms.length === 0) return [];
  return syllabusLessons(text)
    .map((lesson) => {
      const haystack = `${lesson.title}\n${lesson.body}`.toLowerCase();
      const score = terms.reduce((total, term) => total + (haystack.includes(term) ? 1 : 0), 0);
      return { lesson, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.lesson.index - a.lesson.index)
    .slice(0, max)
    .map((entry) => lessonMarkdown(entry.lesson, limit));
}

/** The newest lesson whose heading starts with `prefix`, bounded for the pack. */
function newestLesson(text: string, prefix: string): string | null {
  const marker = `### ${prefix}`;
  const at = text.lastIndexOf(marker);
  if (at < 0) return null;
  const rest = text.slice(at);
  const next = rest.indexOf("\n### ", marker.length);
  return clip(rest.slice(0, next >= 0 ? next : rest.length).trim(), 900);
}

function memorySummary(recent: MemoryMessage[]): string {
  if (recent.length === 0) return "No recent kept exchanges for this session.";
  const lines: string[] = [];
  let used = 0;
  for (const message of recent.slice(-KEEP_RECENT)) {
    const role = message.role ?? "message";
    const text = clip(message.text.replace(/\s+/g, " "), CONTEXT_LIMITS.memoryPerMessage);
    const line = `- ${role}: ${text}`;
    if (used + line.length > CONTEXT_LIMITS.memoryTotal) break;
    lines.push(line);
    used += line.length;
  }
  return lines.join("\n");
}

function exists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export type ContextRuntime = {
  /** Plugin-owned judge clock, verdict and pending contract attached to this session. */
  judge?: JudgeRuntimeState;
  /** Visible turns from the session that opened a project-wide active contract. */
  continuation?: string[];
};

export function buildContextPack(
  projectRoot: string,
  agentID: string,
  recent: MemoryMessage[] = [],
  userMessage = "",
  sessionID = "",
  /** Install root that owns the shared skill database. Empty disables skill routing. */
  installRoot = "",
  runtime: ContextRuntime = {},
): ContextPack {
  const ssotPath = ssotFile(projectRoot);
  const syllabusPath = syllabusFile(projectRoot);
  const ssotSnap = snapshot(ssotPath, () => readText(ssotPath));
  const syllabusSnap = snapshot(syllabusPath, () => readSyllabus(projectRoot));
  const ssotText = ssotSnap.text;
  const syllabusText = syllabusSnap.text;
  const index = readIndex(projectRoot);
  const ssot = ssotSnap.status;
  const syllabus = syllabusSnap.status;
  const memory: MemoryStatus = {
    indexFile: memoryIndexFile(projectRoot),
    sessions: Object.keys(index.sessions).length,
    archives: Array.isArray(index.archives) ? index.archives.length : 0,
    recent: recent.length,
  };

  const ssotBody = ssot.exists
    ? ssotExcerpt(ssotText ?? "", agentID)
    : `Missing: ${ssotPath}. Run the plugin setup before making claims.`;
  const syllabusBody = syllabus.exists
    ? syllabusExcerpt(syllabusText ?? "", userMessage)
    : `Missing: ${syllabusPath}. Run the plugin setup before making claims.`;
  const rules = standingRules(ssotText ?? "", syllabusText ?? "");
  const ssotExcerptBytes = ssot.exists ? Buffer.byteLength(ssotBody, "utf8") : 0;
  const syllabusExcerptBytes = syllabus.exists ? Buffer.byteLength(syllabusBody, "utf8") : 0;

  // The gate is derived from the syllabus ledger, not from the model's memory.
  // An open contract without a result block means work was pre-registered; no
  // open contract means the agent is about to start unregistered.
  const openProjectContracts = openContracts(syllabusText ?? "");
  const capturedInputs = openProjectContracts.flatMap((contract) =>
    contractAmendments(syllabusText ?? "", contract.id)
      .map((item) => clip(item.input, 200))
      .filter(Boolean),
  );
  const gate = openProjectContracts.length
    ? [
        `- open for this working directory: ${openProjectContracts
          .map((contract) => `${contract.id} — ${contract.goal || "(no goal recorded)"}`)
          .join("; ")}`,
        ...(capturedInputs.length
          ? [`- input captured since open (same goal): ${capturedInputs.join(" | ")}`]
          : []),
        "- New user input while this contract is open is an amendment to it; do not open a second goal.",
        "- Finish this contract before starting another project goal. Once its recorded check passes, answer the current user message too.",
        "- close it with the recorded check before claiming success; without that result the claim is UNVERIFIED.",
      ]
    : [
        "- none for this working directory.",
        "- Before the first write/edit/shell that changes the project, call `goal_contract` open: real input, observable expected output, check command, pass criteria.",
      ];
  // Focus: turn the user's sentence into the smallest truthful file set. This is
  // what stops the "plan first, scan everything" loop the audit found.
  let focusPlan: FocusPlan | null = null;
  let projectFiles: string[] = [];
  if (String(userMessage ?? "").trim().length > 0) {
    try {
      projectFiles = listProjectFiles(projectRoot);
      if (projectFiles.length > 0) focusPlan = resolveFocus(projectFiles, userMessage, projectRoot);
    } catch {
      focusPlan = null;
    }
  }
  const intent = classifyIntent(userMessage, projectFiles);
  const outsidePaths = String(userMessage ?? "").trim() ? outsideRootPaths(userMessage, projectRoot) : [];
  const technologies = discoverTechnologyProfiles(projectRoot);
  const focusBody = focusPlan ? clip(focusPlan.text, CONTEXT_LIMITS.focus) : "";
  // Per-input skill routing: the skill database stays data on disk; the model
  // sees at most two compact YAML cards, never a 256-file markdown dump.
  let skillLite: SkillLiteSection | null = null;
  if (installRoot && String(userMessage ?? "").trim().length > 0) {
    try {
      skillLite = skillLiteSection(userMessage, {
        installRoot,
        projectRoot,
        budget: CONTEXT_LIMITS.skillLite,
        limit: 2,
      });
    } catch {
      skillLite = null;
    }
  }

  const compact = readJson<{ sessions?: Record<string, { request?: string }> }>(memoryCompactFile(projectRoot));
  const storedIntent = String(compact?.sessions?.[sessionID]?.request ?? "").trim();
  const roadmap = roadmapSummary(projectRoot);
  const originFlag = readOriginFlag(projectRoot);
  const originLines = [
    `### Project origin (template flag) - \`${originFlagFile(projectRoot)}\``,
    `- Flag: \`${originFlag?.source ?? "unset"}\` - ${originFlagLine(originFlag)}`,
    "- `template` means the plugin auto-created this folder; `agent` means an agent authored or verified the roadmap.",
    "",
  ];
  const greetingOnTemplate =
    originFlag?.template === true && openProjectContracts.length === 0 && isTrivialMessage(userMessage);
  const greetingLines = greetingOnTemplate
    ? [
        "### First greeting on a template project",
        "- The `.zombiecoder` template here was auto-created; no agent has authored this project yet.",
        "- Reply in your own persona: one short playful delay line, then greet the user in their language.",
        "- Do not open a goal contract, do not scan files and do not start work until the user names a task.",
        "",
      ]
    : [];
  const decisionLines = [
    "### Decision rules (every input)",
    "- Per-input check: verify each request against SSOT, syllabus, memory, roadmap and code facts before acting; split feasibility into a numerator/denominator; search official docs when a fact may be stale.",
    "- Code-intel: use the mounted `code-intel` MCP (`index`, `where`, `impact`, `map`) before blind grep; roadmap components stay linked to their callers.",
    "- Code stays English: no Bengali or emoji in code; tests prove practical usability, not only a function pass.",
    "- Mid-contract: never stop to ask confirmation for in-scope steps; decide, act, verify. Only the goal-contract open/close gates ask the user.",
    "- Core philosophy: compare each change with the project's core philosophy and the stated user expectation; record the gap.",
    "- Roadmap: add a `## Agent verified` section only after a real practical test passes; then the origin flag flips to `agent`.",
    "",
  ];
  const investigation = newestLesson(syllabusText ?? "", "Investigation");
  const judge = runtime.judge;
  const judgeLines = judge?.contractID
    ? [
        `- Contract: ${judge.contractID}`,
        `- Verification: ${judge.verdict ?? "pending; goal_contract close runs plugin-owned checks"}`,
        "- Release: final response requires PASS from the deterministic intent checklist and recorded close check.",
      ]
    : ["- No active deterministic-verification contract for this working directory."];
  const roadmapLines = roadmap
    ? [
        `- File: \`${roadmap.file}\``,
        `- Phases: ${roadmap.phases.join(", ") || "none"}`,
        `- Next open item: ${roadmap.next ?? "none"}`,
      ]
    : ["- Not generated: this project is below the big-project threshold."];
  // Delegation is a capability, but the model only uses what it can see: show
  // the bounded targets and the envelope door in every pack.
  const delegationTargets = allowedSpecialistTargets(agentID);
  const delegationLine = canDelegate(agentID)
    ? `- May launch: ${delegationTargets.join(", ")} (max ${MAX_PARALLEL_SPECIALISTS} per batch, never a chair or yourself). Call \`subagent_context\` first, then pass its rendered prefix to \`subagent\`.`
    : "- No delegation targets: finish your own slice.";

  // Report the components this plugin actually prepares for the prompt. The
  // pack's own header/footer bytes are not counted here (the line would have
  // to include itself), so the uiLine carries the final pack size.
  const memoryBody = memorySummary(recent);
  const templateIncluded = openProjectContracts.length === 0;
  const budget = reportPromptBudget([
    { name: "rules", bytes: Buffer.byteLength(rules, "utf8") },
    { name: "ssot", bytes: ssotExcerptBytes },
    { name: "syllabus", bytes: syllabusExcerptBytes },
    {
      name: "request",
      bytes: String(userMessage ?? "").trim()
        ? Buffer.byteLength(clip(userMessage, CONTEXT_LIMITS.request), "utf8")
        : 0,
    },
    { name: "focus", bytes: Buffer.byteLength(focusBody, "utf8") },
    { name: "memory", bytes: Buffer.byteLength(memoryBody, "utf8") },
    { name: "skills", bytes: skillLite ? Buffer.byteLength(skillLite.text, "utf8") : 0 },
    { name: "template", bytes: templateIncluded ? Buffer.byteLength(GOAL_CONTRACT_TEMPLATE, "utf8") : 0 },
  ]);

  const lines = [
    "## ZombieCoder Compact Context Pack",
    "",
    `Agent: ${agentID}`,
    `Allowed root: ${projectRoot}`,
    `Path policy: paths outside the allowed root are denied; a claim with no path/test evidence is UNVERIFIED.`,
    ...(outsidePaths.length
      ? [
          `- Outside the allowed root in this request: ${outsidePaths.slice(0, 3).join(", ")} — writes stay inside ${projectRoot}; a claim about those paths needs a real read (path:line) or it is UNVERIFIED. State the boundary and ask for pasted evidence or a session opened there; never infer what the folder contains.`,
        ]
      : []),
    "",
    ...(String(userMessage ?? "").trim()
      ? ["### Current user request (source of truth)", clip(userMessage, CONTEXT_LIMITS.request), ""]
      : []),
    ...(storedIntent
      ? ["### Original intent (stored for the judge)", clip(storedIntent, CONTEXT_LIMITS.request), ""]
      : []),
    ...(rules ? ["### Standing rules (SSOT + syllabus)", rules, ""] : []),
    ssot.exists
      ? `### SSOT excerpt (${ssotExcerptBytes}B from a ${ssot.bytes}B file, ${ssot.lines} lines)`
      : "### SSOT (missing)",
    ssotBody,
    "",
    syllabus.exists
      ? `### Syllabus excerpt (${syllabusExcerptBytes}B from a ${syllabus.bytes}B file)`
      : "### Syllabus (missing)",
    syllabusBody,
    "",
    ...(investigation ? ["### Latest investigation (syllabus)", investigation, ""] : []),
    "### Pre-work gate — goal contract",
    ...gate,
    ...(templateIncluded ? ["", GOAL_CONTRACT_TEMPLATE] : []),
    "",
    "### Judge state",
    ...judgeLines,
    "",
    ...originLines,
    ...greetingLines,
    ...decisionLines,
    "### Task slice (act on this)",
    `- Intent: ${intent.kind}; focus: ${
      focusPlan ? `${focusPlan.primary.length} primary + ${focusPlan.related.length} related files (below)` : "none matched — restate your understanding of the request in one line, then ask one precise question instead of scanning"
    }.`,
    `- Contract: ${
      openProjectContracts.length
        ? openProjectContracts.map((contract) => `${contract.id} (open)`).join(", ")
        : "none — inspect, propose the goal, then open one with the user's consent"
    }.`,
    "- Everything below this section is reference for this slice, not extra work. Act on the slice only.",
    "",
    "### Delegation (matrix)",
    delegationLine,
    "",
    "### Roadmap (auto)",
    ...roadmapLines,
    "",
    "### Working budget (anti-overthink)",
    "- One request, one contract, the smallest file set; the footprint above is the scan, do not list the tree again.",
    ...(focusPlan
      ? ["- Open the named focus files first; add a file only when the check output or an import line points at it."]
      : ["- No focus file matched: write the one-line interpretation you are acting on; resolve a named path with one bounded lookup, and ask one precise question before scanning the tree."]),
    "- No plan longer than the next action; one reviewer only for a named slice; after two failed attempts stop and report the blocker.",
    "- Reply shape: result, then evidence (path:line, command exit code or marker), then next action. Quote the marker, not the whole tool transcript.",
    "- Writing duty: a substantive result must leave a syllabus lesson (`append_syllabus`) or close the open contract; a result without a lesson is incomplete.",
    `- ${budget.text}`,
    "",
    ...(focusBody ? [`### Focus files — from the user's message (${Buffer.byteLength(focusBody, "utf8")}B)`, focusBody, ""] : []),
    "### Intent routing (deterministic hint)",
    `- kind: ${intent.kind}; reason: ${intent.reason}`,
    `- terms: ${intent.terms.length ? intent.terms.map((term) => `\`${term}\``).join(", ") : "none"}`,
    "- The literal current request above wins if this classification is wrong.",
    "",
    ...(skillLite?.matches.length
      ? [
          `### Skill-lite matches (YAML cards, top ${skillLite.matches.length}) — steward: ${CONTEXT_OWNERS.skills.agent}`,
          skillLite.text,
          "",
        ]
      : []),
    "### Technology map (manifest evidence; run focused checks only)",
    ...(technologies.length
      ? technologies.slice(0, 5).map((profile) =>
          `- ${profile.label} ${profile.version} from ${profile.evidence}; checks: ${profile.checks.slice(0, 3).join(", ") || "none"}; official docs: ${profile.documentation[0] ?? "not mapped"}.`,
        )
      : ["- No supported stack manifest found; infer from focused files and state uncertainty."]),
    "- Provider catalog does not expose model training-data cutoffs: UNVERIFIED; use current official docs for version-sensitive claims.",
    "- Version-sensitive claim: `websearch` the official docs and cite the URL; model memory is UNVERIFIED.",
    "",
    `### Session memory (${memory.recent} in RAM, newest ${KEEP_RECENT} kept; ${memory.archives} archives) — steward: ${CONTEXT_OWNERS.memory.agent}`,
    memoryBody,
    ...(runtime.continuation?.length
      ? [
          "### Active contract continuation from its opening session",
          "Use these visible user/assistant turns as project progress; continue the recorded contract before answering the latest input.",
          ...runtime.continuation.map((line) => `- ${line}`),
        ]
      : []),
    `- Older turns: the full session is append-only at \`${
      sessionID ? memoryArchiveFile(projectRoot, sessionID) : memoryDir(projectRoot)
    }\` — read it when the kept turns are not enough.`,
    "",
    "### Context stewards (not task attribution)",
    `- SSOT steward: ${CONTEXT_OWNERS.ssot.agent}`,
    `- Syllabus steward: ${CONTEXT_OWNERS.syllabus.agent}`,
    `- Memory steward: ${CONTEXT_OWNERS.memory.agent}`,
    `- Skills steward: ${CONTEXT_OWNERS.skills.agent}`,
    `- Evidence steward: ${CONTEXT_OWNERS.gate.agent}`,
  ];
  const text = stripHomePath(clip(stripUnexpectedScripts(lines.join("\n")), CONTEXT_LIMITS.total));
  const uiLine = `Agent: ${agentID} | Context: SSOT ${ssot.exists ? "OK" : "MISSING"} (steward ${CONTEXT_OWNERS.ssot.agent}) | Syllabus ${
    syllabus.exists ? "OK" : "MISSING"
  } (steward ${CONTEXT_OWNERS.syllabus.agent}) | Memory ${memory.recent} recent / ${memory.archives} archives (steward ${
    CONTEXT_OWNERS.memory.agent
  }) | Focus ${focusPlan ? `${focusPlan.primary.length}+${focusPlan.related.length} files` : "off"} | Skill-lite ${
    skillLite?.matches.length ?? 0
  } | Contract ${
    openProjectContracts.length ? openProjectContracts[0].id : "none"
  } | Judge ${
    judge?.verdict ?? (judge?.due ? "due" : "idle")
  } | Pack ${Buffer.byteLength(text, "utf8")}B`;
  return {
    text,
    bytes: Buffer.byteLength(text, "utf8"),
    uiLine,
    allowedRoot: projectRoot,
    ssot,
    syllabus,
    ssotExcerptBytes,
    syllabusExcerptBytes,
    focus: focusPlan,
    intent,
    skillLite,
    openContractIDs: openProjectContracts.map((contract) => contract.id),
    memory,
    owners: CONTEXT_OWNERS,
  };
}

export function contextFilesPresent(projectRoot: string): boolean {
  return exists(ssotFile(projectRoot)) && exists(syllabusFile(projectRoot));
}

export function resolveAllowedPath(projectRoot: string, candidate: string): string | null {
  const raw = String(candidate ?? "").trim();
  if (!raw || /^https?:\/\//i.test(raw)) return null;
  const cleaned = raw.replace(/:\d+(?:-\d+)?$/, "").replace(/[),.;]+$/, "");
  const resolved = path.isAbsolute(cleaned)
    ? path.resolve(cleaned)
    : path.resolve(projectRoot, cleaned);
  const relative = path.relative(path.resolve(projectRoot), resolved);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) return resolved;
  return null;
}
