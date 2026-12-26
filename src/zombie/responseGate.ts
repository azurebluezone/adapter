// Response gate — the last line between a model claim and the user.
//
// Structural evidence only: a claim must carry a file path, test result, exit
// code or equivalent artifact inside the allowed project root. The gate cannot
// prove real-world truth, so it must never pretend to. Its guarantee is narrower
// and honest: an unproven claim is replaced by an explicit UNVERIFIED message
// that stops the agent and gives the user a clear next step.
//
// The hook uses the provider protocol only to extract the assistant text and to
// rebuild a valid response. Unsupported protocols are passed through and marked
// NOT_TESTED in the audit log instead of being silently called safe.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  contractCompares,
  isComparativeClaim,
  mutationTouched,
  numericClaimObserved,
  phraseObserved,
  type ContractScope,
  type TurnEvidence,
} from "./claimEvidence.ts";
import { stripUnexpectedScripts } from "./sanitize.ts";

export const DEFAULT_MIN_RESPONSE_LENGTH = 40;

export type ResponseVerdict = {
  passed: boolean;
  supported: boolean;
  matched: string[];
  violations: string[];
  reason: string;
  truth: string;
};

export type ParsedResponse = {
  protocol:
    | "openai-chat"
    | "openai-sse"
    | "anthropic"
    | "anthropic-sse"
    | "responses"
    | "responses-sse"
    | "unknown";
  supported: boolean;
  /** True when this payload carries a tool/function call instead of a final answer. */
  toolCalls: boolean;
  text: string;
};

const EVIDENCE_PATTERNS: RegExp[] = [
  // Test output with a count: "78/78 pass", "tests 78", "0 fail".
  /\b\d+\s*\/\s*\d+\s*(?:tests?|cases?|pass(?:ed|es)?|fail(?:ed|s)?|ok)\b/i,
  /\btests?\s*(?:[:=]\s*|\s+)\d+\b/i,
  /\b\d+\s+tests?\s+(?:pass(?:ed|es)?|fail(?:ed|s)?)\b/i,
  /\b\d+\s+(?:pass(?:ed|es)?|fail(?:ed|ures?)?|errors?)\b/i,
  // Exit status has to say "code"/"status" or use assignment form.
  /\bexit(?:ed)?[\s_-]*(?:with\s+)?(?:code|status)\s*[:=]?\s*\d+\b/i,
  /\bexit[_=]\s*\d+\b/i,
  // A test command only counts when the same breath carries its result.
  /(?:npm test|npm run (?:typecheck|test)|pytest|go test|cargo test|node --test)[^\n]{0,120}\b(?:pass(?:ed|es)?|fail(?:ed|s)?|ok|clean|exit(?:ed)?)\b/i,
];

const CLAIM_MARKERS: RegExp[] = [
  // Only *action / success* claims are gated. A diagnosis ("the problem is X",
  // "সমস্যা হলো Y") is not a success claim and must not be replaced by the
  // UNVERIFIED message: that turned ordinary explanations into wrong answers.
  // A one-word success report is still a claim. "OK" remains a conversational
  // acknowledgement; "installed", "fixed", "done" need evidence in the text.
  /^(?:ভাইয়া[\s,:-]*)?(?:done|fixed|installed|configured|updated|created|added|removed|solved|completed|complete|success|passed|deployed|committed|pushed)\b/i,
  /\b(i|we)\s+(fixed|changed|added|removed|updated|implemented|created|deleted|refactored|moved|renamed|replaced|rewrote|wrote|built|installed|configured|enabled|disabled|patched|solved|resolved)\b/i,
  // Passive success: "the bug is fixed", "it has been resolved". The bare verb
  // ("fixes", "broke") stays conversational and is deliberately not matched.
  /\b(?:is|are|was|were|has\s+been|have\s+been)\s+(?:fixed|patched|resolved|solved|installed|configured|updated|deployed)\b/i,
  /(?:আমি|আমরা)\s+(?:ঠিক|বদল|যোগ|মুছে|আপডেট|তৈরি|ইনস্টল|কনফিগার|সমাধান|লিখ|শেষ)\S*/,
  /(?:সব|সবকিছু)\s+(?:ঠিক|ভালো|ঠিকঠাক|কাজ\s+করছে)/,
  /(?:ফিক্স|ঠিক|সমাধান|শেষ|পাস|ইনস্টল|কনফিগার|আপডেট|তৈরি|বদল|যোগ|মুছে)\S*\s*(?:করেছি|করে\s+ফেলেছি|হয়ে\s+গেছে|হয়েছে|সম্পন্ন\s+হয়েছে)/,
  /(?:টেস্ট|বিল্ড|কাজ|সেটআপ)\S*\s*(?:পাস\s+করেছে|শেষ\s+হয়েছে|সম্পন্ন\s+হয়েছে|সফল\s+হয়েছে)/,
  // Passive change claims: "বসানো হয়েছে", "রাখা হয়েছে", "করা হয়েছে".
  // Without these the real #148 answer ("ডিজাইন ... রাখা হয়েছে") was not a
  // claim at all, so the provenance rules never ran and a prose test phrase
  // was accepted as proof.
  /(?:বসানো|রাখা|বদলানো|তৈরি|যোগ|মুছে\s+ফেলা|লেখা|করা|ঠিক\s+করা|ইনস্টল\s+করা|আপডেট\s+করা|কনফিগার\s+করা|ডিপ্লয়\s+করা)\s+হয়েছে/,
  /কাজ\s+(?:শেষ|হয়ে\s+গেছে|সম্পন্ন)/,
  /\b(?:everything|all)\s+(?:works?|is\s+fixed|is\s+done|is\s+ready)\b/i,
];

// Provenance is about the subject of the check, not about the directory.
//
// A file under test/ is not a mock. Authentic test output ("npm test -> 113/113")
// is evidence of a real run and must never be downgraded for being a test. What
// this gate rejects is an *outcome* claim whose only cited artifact is an
// explicit stand-in: a file named mock/fixture/fake/stub/demo, or a mocks/ or
// fixtures/ path. Location under test/ proves nothing either way, so it is not
// used as a signal.
const STAND_IN_DIRS = new Set(["fixtures", "__fixtures__", "mocks", "__mocks__"]);

const STAND_IN_BASENAMES: RegExp[] = [
  /^(?:mock|fixture|fake|stub|demo)[-_.]/i,
  /[-_.](?:mock|fixture|fake|stub|demo)\./i,
];

/**
 * True when a file is *explicitly named* as a stand-in (mock/fixture/demo).
 * A genuine test file is real evidence of a real run and returns false.
 */
export function isStandInPath(file: string, root: string): boolean {
  let relative = file;
  try {
    const rel = path.relative(root, file);
    if (rel && !rel.startsWith("..")) relative = rel;
  } catch {
    // Keep the absolute path; the segment test still works.
  }
  const segments = relative.replace(/\\/g, "/").split("/");
  const base = segments.pop() ?? "";
  if (segments.some((segment) => STAND_IN_DIRS.has(segment.toLowerCase()))) return true;
  return STAND_IN_BASENAMES.some((pattern) => pattern.test(base));
}

// Completion claims only. "The test passes" is not a product outcome; "it
// works"/"fixed"/"done" is. Keeping this list narrow stops an honest test
// report from being mistaken for a success claim.
const OUTCOME_CLAIM_MARKERS: RegExp[] = [
  /\b(?:fixed|solved|resolved|works?|working|done|installed|deployed|configured|completed?|ready)\b/i,
  /(?:ঠিক|সমাধান|ফিক্স|ইনস্টল|কনফিগার|আপডেট|তৈরি)\S*\s*(?:করেছি|করে\s+ফেলেছি|হয়ে\s+গেছে|হয়েছে|সম্পন্ন\s+হয়েছে)/,
  /(?:বসানো|রাখা|বদলানো|তৈরি|যোগ|মুছে\s+ফেলা|লেখা|করা)\s+হয়েছে/,
  /কাজ\s+(?:শেষ|হয়ে\s+গেছে|সম্পন্ন)/,
  /(?:সব|সবকিছু)\s+(?:ঠিক|ভালো|ঠিকঠাক|কাজ\s+করছে)/,
];

const TRUTH_PATTERNS: RegExp[] = [
  /প্রমাণ নেই/,
  /প্রমাণ ছাড়া/,
  /নিশ্চিত না/,
  /জানি না/,
  /এই তথ্য বর্তমানে SSOT এ নেই/,
  /\bUNVERIFIED\b/,
  /\bNOT_TESTED\b/,
  /\bunable to verify\b|\bno verified answer\b|\bno proof\b|\bno evidence\b|\bcan'?t verify\b|\bcannot verify\b|\bdon'?t know\b/i,
];

function collectText(value: unknown, out: string[], depth = 0): void {
  if (depth > 10 || value === null || value === undefined) return;
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectText(item, out, depth + 1);
    return;
  }
  if (typeof value !== "object") return;
  const record = value as Record<string, unknown>;

  if (Array.isArray(record.choices)) {
    for (const choice of record.choices) {
      if (!choice || typeof choice !== "object") continue;
      const c = choice as Record<string, unknown>;
      collectText(c.message, out, depth + 1);
      collectText(c.delta, out, depth + 1);
      if (typeof c.text === "string") out.push(c.text);
    }
    return;
  }
  if (Array.isArray(record.content)) {
    collectText(record.content, out, depth + 1);
    return;
  }
  if (Array.isArray(record.output)) {
    collectText(record.output, out, depth + 1);
    return;
  }
  if (Array.isArray(record.parts)) {
    collectText(record.parts, out, depth + 1);
    return;
  }
  if (record.tool_calls || record.function_call) return;
  if (record.delta && typeof record.delta === "object") collectText(record.delta, out, depth + 1);
  for (const key of ["text", "content", "output_text", "message", "delta"]) {
    if (typeof record[key] === "string") out.push(record[key] as string);
  }
}

// A tool/function call means the model is still working, not answering the user.
// Gating such a turn rewrote finish_reason to "stop" and killed the tool chain,
// so detection has to run before any verdict is produced.
function detectToolCalls(value: unknown, depth = 0): boolean {
  if (depth > 10 || value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.some((item) => detectToolCalls(item, depth + 1));
  if (typeof value !== "object") return false;
  const record = value as Record<string, unknown>;

  if (Array.isArray(record.tool_calls) && record.tool_calls.length > 0) return true;
  if (record.function_call && typeof record.function_call === "object") return true;
  if (record.type === "tool_use" || record.type === "function_call") return true;
  if (record.stop_reason === "tool_use" || record.stop_reason === "tool_calls") return true;
  if (
    typeof record.type === "string" &&
    /^response\.(?:output_item\.added|function_call_arguments\.)/.test(record.type) &&
    (record.item as Record<string, unknown> | undefined)?.type === "function_call"
  ) {
    return true;
  }
  if (/^response\.function_call_arguments\./.test(String(record.type ?? ""))) return true;

  // Only structural keys are walked: message content strings are prose, and a
  // mention of "function_call" inside them is not a real call.
  for (const key of ["choices", "delta", "message", "content", "content_block", "output", "item"]) {
    if (record[key] !== undefined && detectToolCalls(record[key], depth + 1)) return true;
  }
  return false;
}

export function parseResponseBody(raw: string, contentType = ""): ParsedResponse {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return { protocol: "unknown", supported: false, toolCalls: false, text: "" };
  }

  const looksSse = /text\/event-stream/i.test(contentType) || /^data:/m.test(trimmed);
  if (looksSse) {
    const parts: string[] = [];
    let sawData = false;
    let sawAnthropic = false;
    let sawResponses = false;
    let toolCalls = false;
    for (const line of trimmed.split(/\r?\n/)) {
      if (!/^data:\s*/.test(line)) continue;
      const data = line.replace(/^data:\s*/, "").trim();
      if (!data || data === "[DONE]") continue;
      sawData = true;
      if (/"type"\s*:\s*"(?:message_start|message_delta|message_stop|content_block_start|content_block_delta|content_block_stop)"/.test(data)) {
        sawAnthropic = true;
      }
      if (/"type"\s*:\s*"response\./.test(data)) sawResponses = true;
      try {
        const chunk = JSON.parse(data);
        if (detectToolCalls(chunk)) toolCalls = true;
        collectText(chunk, parts);
      } catch {
        parts.push(data);
      }
    }
    const protocol = sawAnthropic ? "anthropic-sse" : sawResponses ? "responses-sse" : "openai-sse";
    return {
      protocol,
      supported: protocol === "openai-sse" && sawData,
      toolCalls,
      text: parts.join("").trim(),
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as any;
    const parts: string[] = [];
    collectText(parsed, parts);
    const protocol =
      Array.isArray(parsed?.choices) && parsed.choices.length > 0
        ? "openai-chat"
        : Array.isArray(parsed?.output)
          ? "responses"
          : Array.isArray(parsed?.content) && parsed?.type
            ? "anthropic"
            : "unknown";
    return {
      protocol,
      supported: protocol !== "unknown",
      toolCalls: detectToolCalls(parsed),
      text: parts.join("").trim(),
    };
  } catch {
    return { protocol: "unknown", supported: false, toolCalls: false, text: trimmed };
  }
}

// Node ESM/CJS and TypeScript module variants are ordinary evidence files.
// Without them a real `indexer.mjs:45` citation was invisible to the gate, so an
// honest, fully cited answer was replaced by "claim without evidence".
const PATH_EXTENSIONS =
  "ts|tsx|mts|cts|js|jsx|mjs|cjs|py|java|go|rs|php|rb|json|md|css|html|yml|yaml|sh|sql|toml|ini";

function pathCandidates(text: string): string[] {
  // Absolute ("/tmp/x.json"), home ("~/x.json"), relative ("a/b.ts") and parent
  // ("../x.ts") citations are all evidence candidates. The lookbehind keeps
  // matches from starting mid-word or mid-path.
  const pattern = new RegExp(
    `(?<![\\w.\\/-:])(?:~\\/|\\.{1,2}\\/|\\/)?[\\w.\\/-]+\\.(?:${PATH_EXTENSIONS})(?![\\w])(?::\\d+(?:-\\d+)?)?`,
    "g",
  );
  // Extension-less files (/etc/hostname) are real evidence too, but only when
  // the citation carries an explicit line. Without `:line` an absolute path is
  // too close to an API route to treat as a file reference.
  const bareAbsolute = /(?<![\w.\/-:])(?:~\/|\/)[\w.\/-]+:\d+(?:-\d+)?/g;
  const out = new Set<string>();
  for (const match of text.matchAll(pattern)) out.add(match[0]);
  for (const match of text.matchAll(bareAbsolute)) out.add(match[0]);
  return [...out];
}

export type PathResolution =
  | { status: "ok"; file: string; exact: boolean }
  | { status: "missing" };

const BASENAME_INDEX_TTL_MS = 30_000;
const BASENAME_INDEX_MAX_FILES = 50_000;
const BASENAME_INDEX_MAX_DEPTH = 10;
const BASENAME_INDEX_SKIP = new Set([
  ".git",
  "node_modules",
  ".zombiecoder",
  ".next",
  ".turbo",
  ".cache",
  "dist",
  "out",
  "build",
  "vendor",
  "coverage",
  "target",
  "__pycache__",
]);

const basenameIndexCache = new Map<string, { at: number; files: Set<string> }>();

// Root-relative first, then the places OpenCode itself keeps config and data.
// The gate verifies that cited evidence exists, it does not sandbox the agent.
function globalSearchRoots(): string[] {
  const home = os.homedir();
  const configHome = process.env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  const dataHome = process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share");
  return [
    path.join(configHome, "opencode"),
    path.join(home, ".opencode"),
    path.join(dataHome, "opencode"),
  ];
}

// A final answer often names a file the way a human would ("edit.blade.php")
// without its directory. Blocking that as "outside the allowed root" was a false
// positive, so a bare basename is resolved against a bounded, cached index of
// the project and of the OpenCode config/data roots.
function basenameIndex(root: string): Set<string> {
  const cached = basenameIndexCache.get(root);
  const now = Date.now();
  if (cached && now - cached.at < BASENAME_INDEX_TTL_MS) return cached.files;

  const files = new Set<string>();
  let seen = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > BASENAME_INDEX_MAX_DEPTH || seen >= BASENAME_INDEX_MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen++ >= BASENAME_INDEX_MAX_FILES) return;
      if (entry.isDirectory()) {
        if (!BASENAME_INDEX_SKIP.has(entry.name)) walk(path.join(dir, entry.name), depth + 1);
      } else if (entry.isFile()) {
        files.add(entry.name);
      }
    }
  };
  walk(root, 0);
  basenameIndexCache.set(root, { at: now, files });
  return files;
}

export function resolveEvidencePath(
  root: string,
  candidate: string,
  extraRoots: string[] = globalSearchRoots(),
): PathResolution {
  const cleaned = String(candidate ?? "")
    .trim()
    .replace(/:\d+(?:-\d+)?$/, "")
    .replace(/[),.;]+$/, "");
  if (!cleaned) return { status: "missing" };
  // A remote URL is a reference, not local evidence.
  if (/^https?:\/\//i.test(cleaned)) return { status: "missing" };

  let target = cleaned;
  if (target === "~") target = os.homedir();
  else if (target.startsWith("~/")) target = path.join(os.homedir(), target.slice(2));

  const normalized = target.replace(/\\/g, "/");
  const roots = [root, ...extraRoots.filter((entry) => entry && entry !== root)];

  if (path.isAbsolute(target)) {
    if (fs.existsSync(target)) return { status: "ok", file: target, exact: true };
    return { status: "missing" };
  }

  // The agent may read any file, so a citation outside the working directory is
  // still evidence when the file exists. Project root wins, then the OpenCode
  // config/data roots (global config, global install, data dir).
  for (const base of roots) {
    const resolved = path.resolve(base, target);
    if (fs.existsSync(resolved)) {
      return { status: "ok", file: resolved, exact: base === root };
    }
  }

  // A bare basename is only looked up in the project (bounded index); extra
  // roots are matched by their real relative path, never scanned.
  if (!normalized.includes("/") && basenameIndex(root).has(normalized)) {
    return { status: "ok", file: path.join(root, normalized), exact: false };
  }
  return { status: "missing" };
}

const MAX_LINE_CHECK_BYTES = 2 * 1024 * 1024;

// "path:line" is only evidence if the line exists. Checking it stops a shape-only
// citation like "src/plugin.ts:99999" from passing as proof.
function countFileLines(file: string): number | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_LINE_CHECK_BYTES) return null;
    const text = fs.readFileSync(file, "utf8");
    if (!text) return 0;
    const lines = text.split("\n").length;
    return text.endsWith("\n") ? lines - 1 : lines;
  } catch {
    return null;
  }
}

function validLineCitation(file: string, start: number, end: number): boolean {
  const total = countFileLines(file);
  // Binary/oversized/unreadable files: existence is all that can be checked.
  if (total === null) return true;
  return start >= 1 && end >= start && end <= total;
}

export function evaluateResponse(
  text: string,
  options: {
    allowedRoot: string;
    minLength?: number;
    evidence?: TurnEvidence;
    contract?: ContractScope | null;
  },
): ResponseVerdict {
  const trimmed = String(text ?? "").trim();
  const minLength = options.minLength ?? DEFAULT_MIN_RESPONSE_LENGTH;
  const truth = truthMessage(trimmed.length);
  const base = { supported: true, matched: [] as string[], violations: [] as string[], truth };

  if (trimmed.length < minLength) {
    // A short sentence can still be a false success claim ("সব ঠিক আছে").
    // The trivial shortcut applies only when no claim marker is present.
    const shortClaim = CLAIM_MARKERS.some((pattern) => pattern.test(trimmed));
    const shortEvidence =
      EVIDENCE_PATTERNS.some((pattern) => pattern.test(trimmed)) ||
      pathCandidates(trimmed).some((candidate) => {
        const lineMatch = candidate.match(/:(\d+)(?:-(\d+))?$/);
        if (!lineMatch) return false;
        const resolution = resolveEvidencePath(options.allowedRoot, candidate);
        if (resolution.status !== "ok") return false;
        const start = Number(lineMatch[1]);
        const end = lineMatch[2] ? Number(lineMatch[2]) : start;
        return validLineCitation(resolution.file, start, end);
      });
    if (shortClaim && !shortEvidence) {
      return {
        ...base,
        passed: false,
        reason: `short claim without evidence (${trimmed.length} chars < min ${minLength})`,
      };
    }
    return {
      ...base,
      passed: true,
      reason: `trivial (${trimmed.length} chars < min ${minLength})`,
    };
  }
  if (TRUTH_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return { ...base, passed: true, reason: "agent stated lack of proof" };
  }

  // Persona surface gate: every final answer carries the voice contract,
  // otherwise the persona was never injected and the answer is drift.
  // Length-trivial turns were handled above; here the answer is substantive.
  // Exempt only data the user already knows is not prose: synthetic breaker
  // retries (already marked) and raw file dumps. A fenced code block after a
  // prose paragraph is still prose — keep prose on the leash.
  // Persona surface gate: every final answer carries the voice contract,
  // otherwise the persona was never injected and the answer is drift.
  // Length-trivial turns were handled above; here the answer is substantive.
  // Exempt only data the user already knows is not prose: synthetic breaker
  // retries (already marked) and raw file dumps. A fenced code block after a
  // prose paragraph is still prose — keep prose on the leash.
  // Persona surfaces only on claim-shaped prose. An explanation/diagnosis may
  // legitimately run without the greeting; a claim is the point where the
  // contract must hold — persona drift hides in success claims, not in topic
  // sentences. Evidence-backed prose is therefore tested first; persona only
  // surfaces when the claim would otherwise pass untouched. A claim that is
  // already blocked for a real reason (ghost path, bad line) keeps that reason;
  // we report the persona violation alongside it, not instead of it.
  const isDataDump = /^\/\*\*/.test(trimmed) || /^[^ভাইয়া\n]{800,}$/.test(trimmed);
  const isSynthetic = trimmed.includes("[zombiecoder circuit breaker]");
  const hasEvidence = EVIDENCE_PATTERNS.some((p) => p.test(trimmed)) || pathCandidates(trimmed).some((c) => {
    const m = c.match(/:(\d+)(?:-(\d+))?$/);
    if (!m) return false;
    const res = resolveEvidencePath(options.allowedRoot, c);
    return res.status === "ok" && validLineCitation(res.file, Number(m[1]), m[2] ? Number(m[2]) : Number(m[1]));
  });
  const isClaim = CLAIM_MARKERS.some((p) => p.test(trimmed));
  const personaDrift = !isSynthetic && !isDataDump && isClaim && !hasEvidence && !/^ভাইয়া/.test(trimmed);
  if (personaDrift) {
    // Cheap ghost-line check first so the precise reason is not masked by the
    // generic persona one.
    const ghost = pathCandidates(trimmed).filter((c) => resolveEvidencePath(options.allowedRoot, c).status !== "ok");
    const badLine = pathCandidates(trimmed).some((c) => {
      const m = c.match(/:(\d+)(?:-(\d+))?$/);
      if (!m) return false;
      const res = resolveEvidencePath(options.allowedRoot, c);
      return res.status === "ok" && !validLineCitation(res.file, Number(m[1]), m[2] ? Number(m[2]) : Number(m[1]));
    });
    if (ghost.length) {
      return {
        ...base,
        passed: false,
        violations: ["persona:missing-ভাইয়া"],
        reason: `file path does not exist: ${ghost.slice(0, 3).join(", ")}`,
      };
    }
    if (badLine) {
      return {
        ...base,
        passed: false,
        violations: ["persona:missing-ভাইয়া"],
        reason: "line out of range",
      };
    }
    return {
      ...base,
      passed: false,
      violations: ["persona:missing-ভাইয়া", "claim:without-evidence"],
      reason: "claim without evidence; persona drift: claim without ভাইয়া voice contract",
    };
  }
  // Persona surface gate: every final answer carries the voice contract,
  // otherwise the persona was never injected and the answer is drift.
  // Length-trivial turns were handled above; here the answer is substantive.
  // Exempt only data the user already knows is not prose: synthetic breaker
  // retries (already marked) and raw file dumps. A fenced code block after a
  // prose paragraph is still prose — keep prose on the leash.
  const isDataDumpDup = /^\/\*\*/.test(trimmed) || /^[^ভাইয়া\n]{800,}$/.test(trimmed);
  const isSyntheticDup = trimmed.includes("[zombiecoder circuit breaker]");
  if (!isSyntheticDup && !isDataDumpDup && !/^ভাইয়া/.test(trimmed) && trimmed.length >= Math.max(minLength * 6, 360)) {
    return {
      ...base,
      passed: false,
      violations: ["persona:missing-ভাইয়া"],
      reason: "persona drift: substantive answer does not start with ভাইয়া",
    };
  }

  // URLs are references, not local file evidence. Remove them before path and
  // evidence checks so a remote link cannot satisfy the allowlist.
  const scannable = trimmed.replace(/https?:\/\/[^\s)]+/gi, " ");

  const paths = pathCandidates(scannable);
  const resolvedPaths = paths.map((candidate) => ({
    candidate,
    resolution: resolveEvidencePath(options.allowedRoot, candidate),
  }));
  // A path-shaped reference must resolve to a real file. Otherwise
  // "src/ghost.ts:42" would satisfy the gate by shape alone. The file may live
  // anywhere the agent can read: the working directory, the OpenCode config
  // root or an absolute path.
  const existingPaths = resolvedPaths
    .filter((entry) => entry.resolution.status === "ok")
    .map((entry) => entry.candidate);
  if (paths.length > 0 && existingPaths.length === 0) {
    return {
      ...base,
      passed: false,
      reason: `file path does not exist: ${paths.slice(0, 3).join(", ")}`,
    };
  }

  // Stand-in-only success claim: every cited artifact is explicitly a
  // mock/fixture/demo. A stand-in can prove a code path, never an outcome; the
  // claim is downgraded even if it carries a label, because "fixed" is false.
  const citedFiles = resolvedPaths
    .map((entry) =>
      entry.resolution.status === "ok"
        ? { candidate: entry.candidate, file: entry.resolution.file }
        : null,
    )
    .filter((entry): entry is { candidate: string; file: string } => entry !== null);
  const outcomeClaim = OUTCOME_CLAIM_MARKERS.some((pattern) => pattern.test(trimmed));
  if (
    outcomeClaim &&
    citedFiles.length > 0 &&
    citedFiles.every((entry) => isStandInPath(entry.file, options.allowedRoot))
  ) {
    return {
      ...base,
      passed: false,
      reason: `stand-in only: ${citedFiles
        .slice(0, 3)
        .map((entry) => entry.candidate)
        .join(", ")} — a mock/demo cannot prove a done claim; run real input or report NOT_TESTED`,
    };
  }

  // Strong evidence first: a cited path:line whose file and line both exist.
  const matched: string[] = [];
  const invalidLines: string[] = [];
  for (const { candidate, resolution } of resolvedPaths) {
    if (resolution.status !== "ok") continue;
    const lineMatch = candidate.match(/:(\d+)(?:-(\d+))?$/);
    if (!lineMatch) continue;
    const start = Number(lineMatch[1]);
    const end = lineMatch[2] ? Number(lineMatch[2]) : start;
    const total = countFileLines(resolution.file);
    if (total === null) {
      // Binary/oversized file: existence is all that can be checked.
      matched.push(candidate);
      continue;
    }
    if (start >= 1 && end >= start && end <= total) matched.push(candidate);
    else invalidLines.push(`${candidate} (file has ${total} lines)`);
  }

  // Then test output and exit status. A bare file path, a bare "line 177" or a
  // bare "5/10" is a reference, not proof, and must not satisfy the gate.
  if (matched.length === 0) {
    for (const pattern of EVIDENCE_PATTERNS) {
      const hit = scannable.match(pattern);
      if (hit?.[0]) {
        matched.push(hit[0]);
        break;
      }
    }
  }

  // The processor's record outranks the model's prose. A cited phrase counts
  // only when a tool result actually contained it; a "changed this file" claim
  // needs a mutation in this turn; and "same / পুরো / হুবহু" needs a check that
  // compares. Without these three rules a model passes by writing its own
  // evidence — which is exactly how "34 checks run, 0 failed" certified a
  // design that was not the same.
  const processorClaim = CLAIM_MARKERS.some((pattern) => pattern.test(trimmed));
  if (
    processorClaim &&
    options.contract !== undefined &&
    isComparativeClaim(trimmed) &&
    !contractCompares(options.contract)
  ) {
    return {
      ...base,
      passed: false,
      violations: ["claim:beyond-contract-scope"],
      reason: "comparative/global claim without a comparison check in the contract",
    };
  }
  if (options.evidence !== undefined) {
    const cited = new Set(resolvedPaths.map((entry) => entry.candidate));
    for (const phrase of matched) {
      if (cited.has(phrase)) continue;
      if (
        !phraseObserved(phrase, options.evidence) &&
        !numericClaimObserved(phrase, options.evidence)
      ) {
        return {
          ...base,
          passed: false,
          violations: ["evidence:not-observed"],
          reason: `evidence not observed in a tool result: ${phrase}`,
        };
      }
    }
    if (
      processorClaim &&
      OUTCOME_CLAIM_MARKERS.some((pattern) => pattern.test(trimmed)) &&
      paths.length > 0 &&
      !paths.some((candidate) => mutationTouched(candidate, options.evidence))
    ) {
      return {
        ...base,
        passed: false,
        violations: ["claim:no-mutation"],
        reason: "mutation missing: change claim cites a file that no mutating tool touched in this turn",
      };
    }
  }

  if (matched.length > 0) {
    return { ...base, passed: true, matched, reason: `evidence: ${matched[0]}` };
  }

  if (invalidLines.length > 0) {
    return {
      ...base,
      passed: false,
      reason: `line out of range: ${invalidLines.slice(0, 3).join(", ")}`,
    };
  }

  if (CLAIM_MARKERS.some((pattern) => pattern.test(trimmed))) {
    return {
      ...base,
      passed: false,
      reason: "claim without evidence: no file ref, test output or exit code found",
    };
  }

  return { ...base, passed: true, reason: "explanatory/conversational (no claim markers)" };
}

export function truthMessage(originalLength: number): string {
  return [
    "**প্রমাণ ছাড়া উত্তর আটকে দেওয়া হয়েছে (response without proof)**",
    "",
    "এআই মডেলটি উত্তর প্রস্তুত করলেও প্রজেক্টের নিয়ম অনুযায়ী কোনো যাচাইযোগ্য প্রমাণ (Verifiable Evidence) প্রদান করতে ব্যর্থ হয়েছে। এতে কোনো নির্দিষ্ট ফাইল রেফারেন্স (`path:line`), টেস্ট আউটপুট বা exit code যুক্ত ছিল না। ZombieCoder গাইডলাইন অনুযায়ী, যাচাইহীন দাবি সরাসরি ব্যবহারকারীকে প্রদর্শন করা নিষিদ্ধ। তাই উক্ত উত্তরের স্ট্যাটাস চিহ্নিত করা হয়েছে `UNVERIFIED` হিসেবে।",
    "",
    `Model ${originalLength} characters produced করেছে, কিন্তু verifiable evidence নেই।`,
    "",
    "**এই turn-এ এজেন্টকে থামানো হয়েছে।** প্রমাণ ছাড়া সে নিজে থেকে আর এগোবে না; অনুমান দিয়ে উত্তর পূরণ করা হবে না।",
    "",
    "**ভাইয়া, কাজ তো এই সমস্যা হয়েছে — এখন কী করব?**",
    "",
    "আপনি একটি পথ বেছে নিন:",
    "1. **প্রমাণ দিন** — `path:line`, test output, exit code বা কোড কোটেশন। আমি সেটা যাচাই করে আবার উত্তর দেব।",
    "2. **শুধু ব্যাখ্যা চান** — লিখুন: `evidence ছাড়া ব্যাখ্যা করো`। উত্তর `UNVERIFIED` লেবেল নিয়ে আসবে, success/PASS দাবি ছাড়া।",
    "3. **নতুন নির্দেশ দিন** — নতুন session বা সংশ্লিষ্ট agent দিয়ে শুরু করুন; আগের অনুমানকে সত্য ধরে নেওয়া হবে না।",
    "",
    "সংক্ষেপে: প্রমাণ আছে তো? থাকলে দিন, নাহলে `UNVERIFIED` লেবেলেই থাকব।",
  ].join("\n");
}

function sanitizeScriptsDeep(value: unknown): unknown {
  if (typeof value === "string") return stripUnexpectedScripts(value);
  if (Array.isArray(value)) return value.map(sanitizeScriptsDeep);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, sanitizeScriptsDeep(child)]),
  );
}

/** Clean one SSE frame's data payload without changing its framing. */
function sanitizeSseFrame(frame: string): string {
  if (!/[^\x00-\x7f]/.test(frame) && !/\\u[0-9a-fA-F]{4}/.test(frame)) return frame;
  return frame.replace(/^data:[ \t]*([^\r\n]*)/gm, (whole, payload) => {
    const text = String(payload ?? "");
    const trimmed = text.trim();
    if (!trimmed || trimmed === "[DONE]") return whole;
    const prefix = whole.slice(0, whole.length - text.length);
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
      return prefix + stripUnexpectedScripts(text);
    }
    try {
      const cleaned = sanitizeScriptsDeep(JSON.parse(trimmed));
      return prefix + JSON.stringify(cleaned);
    } catch {
      return prefix + stripUnexpectedScripts(text);
    }
  });
}

function rewriteJson(raw: string, truth: string): string | null {
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (Array.isArray(body?.choices) && body.choices[0]) {
    const choice = body.choices[0];
    if (choice.message && typeof choice.message === "object") choice.message.content = truth;
    else if (choice.delta && typeof choice.delta === "object") choice.delta.content = truth;
    else choice.text = truth;
    // A replaced answer is terminal: never leave finish_reason as tool_calls or
    // length, or the client may keep the stopped turn alive.
    choice.finish_reason = "stop";
  } else if (Array.isArray(body?.content)) {
    body.content = [{ type: "text", text: truth }];
    body.stop_reason = "end_turn";
    body.stop_sequence = null;
  } else if (Array.isArray(body?.output)) {
    body.output = [{ type: "message", content: [{ type: "output_text", text: truth }] }];
    body.status = "completed";
    delete body.incomplete_details;
  } else {
    return null;
  }
  return JSON.stringify(body);
}

export type GateSettlement = { verdict: ResponseVerdict; parsed: ParsedResponse };

export type GateOutcome = {
  response: Response;
  verdict: ResponseVerdict;
  parsed: ParsedResponse;
  /** True when the body streams through live instead of being buffered first. */
  streamed: boolean;
  /**
   * Final verdict. Resolves immediately for a buffered body, and when the
   * stream ends for a streamed body. A streamed body must be consumed (or
   * cancelled) or this never settles.
   */
  settled: Promise<GateSettlement>;
};

/** Event payload types that end an Anthropic or Responses stream. */
const TERMINAL_EVENT_TYPES = new Set(["message_stop", "response.completed"]);

/**
 * True only for a complete SSE frame whose payload is a terminal marker.
 * Matching the raw chunk text held content that merely quoted `[DONE]` or
 * "message_stop" and reordered the held bytes to the end of the stream.
 */
function isTerminalSseFrame(frame: string): boolean {
  for (const line of frame.split(/\r?\n/)) {
    if (/^event:\s*/.test(line)) {
      const eventName = line.replace(/^event:\s*/, "").trim();
      if (TERMINAL_EVENT_TYPES.has(eventName)) return true;
      continue;
    }
    if (!/^data:\s*/.test(line)) continue;
    const payload = line.replace(/^data:\s*/, "").trim();
    if (!payload) continue;
    if (payload === "[DONE]") return true;
    if (!payload.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(payload);
      if (TERMINAL_EVENT_TYPES.has(parsed?.type)) return true;
    } catch {
      // Partial or non-JSON data lines are not terminal frames.
    }
  }
  return false;
}

function splitSseFrame(buffer: string): { frame: string; rest: string } | null {
  const match = /\r?\n\r?\n/.exec(buffer);
  if (!match || match.index === undefined) return null;
  const end = match.index + match[0].length;
  return { frame: buffer.slice(0, end), rest: buffer.slice(end) };
}

function pendingVerdict(reason: string): ResponseVerdict {
  return {
    passed: true,
    supported: true,
    matched: [],
    violations: [],
    reason,
    truth: truthMessage(0),
  };
}

// A streamed answer is already on the wire when the gate learns its verdict, so
// it cannot be retracted. It is annotated instead: the user keeps the real
// answer and still sees the explicit UNVERIFIED correction.
function sseAdvisory(verdict: ResponseVerdict): string {
  const chunk = {
    id: "zombiecoder-response-gate",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "zombiecoder-response-gate",
    choices: [
      {
        index: 0,
        delta: { role: "assistant", content: `\n\n---\n\n${verdict.truth}` },
        finish_reason: null,
      },
    ],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

// Streaming path: forward every content chunk immediately and only retain the
// terminal marker, so latency stays at the provider's speed instead of the
// gate's. The old `await response.clone().text()` drained the whole body before
// the caller saw a single token, which is what made every answer feel slow.
function gateStream(response: Response, options: GateOptions): GateOutcome {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");
  if (!headers.get("content-type")) headers.set("content-type", "text/event-stream; charset=utf-8");

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let raw = "";
  let held = "";
  let buffer = "";
  let settle!: (value: GateSettlement) => void;
  const settled = new Promise<GateSettlement>((resolve) => {
    settle = resolve;
  });

  const keepFrame = (
    frame: string,
    controller: TransformStreamDefaultController<Uint8Array>,
  ) => {
    raw += frame;
    const cleanFrame = sanitizeSseFrame(frame);
    if (isTerminalSseFrame(cleanFrame)) {
      held += cleanFrame;
      return;
    }
    controller.enqueue(encoder.encode(cleanFrame));
  };

  const body = response.body!.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        for (;;) {
          const next = splitSseFrame(buffer);
          if (!next) break;
          buffer = next.rest;
          keepFrame(next.frame, controller);
        }
      },
      flush(controller) {
        const rest = buffer + decoder.decode();
        buffer = "";
        if (rest) {
          // A stream that ends without the blank separator is still ordered
          // line by line so its terminal line lands after the advisory.
          for (const line of rest.match(/[^\r\n]*(?:\r?\n|$)/g) ?? [rest]) {
            if (line) keepFrame(line, controller);
          }
        }
        const parsed = parseResponseBody(raw, "text/event-stream");
        const route = parsed.toolCalls ? null : safeRoute(options.route, parsed);
        const verdict = parsed.toolCalls
          ? pendingVerdict("tool-call turn (intermediate); not user-facing, gate skipped")
          : route && !route.passed
            ? routeFailure(route.reason, parsed.text.length)
            : evaluateResponse(parsed.text, options);
        if (!verdict.passed && parsed.protocol === "openai-sse") {
          controller.enqueue(encoder.encode(sseAdvisory(verdict)));
        }
        if (held) controller.enqueue(encoder.encode(held));
        settle({ verdict, parsed });
      },
    }),
  );

  return {
    response: new Response(body, { status: response.status, statusText: response.statusText, headers }),
    verdict: pendingVerdict("streaming: verdict settles when the body ends"),
    parsed: { protocol: "openai-sse", supported: true, toolCalls: false, text: "" },
    streamed: true,
    settled,
  };
}

// Buffered SSE fallback: a body that looks like SSE but was not declared as
// `text/event-stream` cannot be streamed, so it is rewritten as a complete
// truthful event stream.
function sseBody(truth: string): string {
  const base = {
    id: "zombiecoder-response-gate",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "zombiecoder-response-gate",
  };
  const first = {
    ...base,
    choices: [{ index: 0, delta: { role: "assistant", content: truth }, finish_reason: null }],
  };
  const last = { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
  return `data: ${JSON.stringify(first)}\n\ndata: ${JSON.stringify(last)}\n\ndata: [DONE]\n\n`;
}

export type RouteDecision = {
  passed: boolean;
  reason: string;
};

export type GateOptions = {
  allowedRoot: string;
  minLength?: number;
  /** Plugin-owned route check. Runs after parsing, before release. */
  route?: (parsed: ParsedResponse) => RouteDecision;
  /**
   * Tool results the plugin observed in this turn. When present, a phrase in
   * the answer is evidence only if a real tool output contained it. The plugin
   * always passes this; a bare unit test may omit it.
   */
  evidence?: TurnEvidence;
  /**
   * Contract snapshot for this run. A comparative/global claim needs a check
   * that compares; `null` means no contract proved a comparison.
   */
  contract?: ContractScope | null;
};

function safeRoute(
  route: GateOptions["route"],
  parsed: ParsedResponse,
): RouteDecision | null {
  if (!route) return null;
  try {
    return route(parsed);
  } catch (error: any) {
    return { passed: false, reason: `route check failed: ${String(error?.message ?? error)}` };
  }
}

function routeFailureMessage(reason: string, originalLength: number): string {
  return [
    "**উত্তরটি রুট-গেটে আটকে গেছে — UNVERIFIED (route release blocked)**",
    "",
    `কারণ: ${reason}`,
    "",
    "এটি প্রমাণ-গেটের ব্যর্থতা নয়; রুট বা contract এখনো উত্তরটি ছাড়েনি।",
    "",
    `Model ${originalLength} characters produced করেছে।`,
    "",
    "পরবর্তী ধাপ: উপরের কারণ অনুযায়ী investigation, intent-checklist বা contract সম্পূর্ণ করে আবার চেষ্টা করুন। " +
      "এই বার্তার বিষয়ে তর্ক বা পুনরাবৃত্তি করবেন না; শুধু প্রয়োজনীয় টুল চালিয়ে সংক্ষিপ্ত উত্তর দিন।",
  ].join("\n");
}

function routeFailure(reason: string, originalLength: number): ResponseVerdict {
  return {
    passed: false,
    supported: true,
    matched: [],
    violations: [`route: ${reason}`],
    reason,
    truth: routeFailureMessage(reason, originalLength),
  };
}

export async function applyResponseGate(
  response: Response,
  options: GateOptions,
): Promise<GateOutcome> {
  const contentType = response.headers.get("content-type") ?? "";
  if (/text\/event-stream/i.test(contentType) && response.body !== null) {
    return gateStream(response, options);
  }

  const raw = await response.clone().text();
  const parsed = parseResponseBody(raw, contentType);
  if (!parsed.supported) {
    const verdict: ResponseVerdict = {
      passed: true,
      supported: false,
      matched: [],
      violations: [],
      reason: `unsupported protocol (${parsed.protocol}); marked NOT_TESTED`,
      truth: truthMessage(parsed.text.length),
    };
    return { response, parsed, verdict, streamed: false, settled: Promise.resolve({ verdict, parsed }) };
  }

  // Intermediate tool-call turn: the agent is still working, so there is no
  // user-facing claim to gate yet. Blocking it replaced finish_reason with
  // "stop" and terminated the tool chain mid-task.
  if (parsed.toolCalls) {
    const verdict = pendingVerdict(
      "tool-call turn (intermediate); not user-facing, gate skipped",
    );
    return { response, parsed, verdict, streamed: false, settled: Promise.resolve({ verdict, parsed }) };
  }

  const route = safeRoute(options.route, parsed);
  const verdict =
    route && !route.passed
      ? routeFailure(route.reason, parsed.text.length)
      : evaluateResponse(parsed.text, options);
  if (verdict.passed) {
    const cleanText = stripUnexpectedScripts(parsed.text);
    if (cleanText !== parsed.text) {
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      headers.delete("content-encoding");
      headers.delete("transfer-encoding");
      if (parsed.protocol === "openai-chat" || parsed.protocol === "anthropic" || parsed.protocol === "responses") {
        const body = rewriteJson(raw, cleanText);
        if (body !== null) {
          const cleanParsed: ParsedResponse = { ...parsed, text: cleanText };
          headers.set("content-type", "application/json; charset=utf-8");
          return {
            response: new Response(body, { status: response.status, headers }),
            verdict,
            parsed: cleanParsed,
            streamed: false,
            settled: Promise.resolve({ verdict, parsed: cleanParsed }),
          };
        }
      }
    }
    return { response, verdict, parsed, streamed: false, settled: Promise.resolve({ verdict, parsed }) };
  }
  const settled = Promise.resolve({ verdict, parsed });

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");

  if (parsed.protocol === "openai-sse") {
    headers.set("content-type", "text/event-stream; charset=utf-8");
    return {
      response: new Response(sseBody(verdict.truth), { status: response.status, headers }),
      verdict,
      parsed,
      streamed: false,
      settled,
    };
  }

  if (parsed.protocol === "openai-chat" || parsed.protocol === "anthropic" || parsed.protocol === "responses") {
    const body = rewriteJson(raw, verdict.truth);
    if (body !== null) {
      headers.set("content-type", "application/json; charset=utf-8");
      return {
        response: new Response(body, { status: response.status, headers }),
        verdict,
        parsed,
        streamed: false,
        settled,
      };
    }
  }

  headers.set("content-type", "text/plain; charset=utf-8");
  return {
    response: new Response(verdict.truth, { status: response.status, headers }),
    verdict,
    parsed,
    streamed: false,
    settled,
  };
}
