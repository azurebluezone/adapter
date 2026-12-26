// Deterministic intent checklist verification.
//
// The agent writes one exact user-request snapshot plus independently checked
// requirements into the append-only syllabus through goal_contract. Each row
// has a real command and expected marker. The plugin freezes the ledger block
// at open and executes all requirement checks at close; no model supplies a
// verdict. Lexical coverage is intentionally explicit rather than pretending
// to solve semantic intent with a heuristic.

import { createHash } from "node:crypto";
import {
  normalizeMatch,
  trivialExpected,
  validateCheck,
  validateExpected,
  type MatchMode,
} from "./goalContract.ts";
import { matches } from "./goalContract.ts";

export type IntentRequirement = {
  id: string;
  requirement: string;
  check: string;
  expected: string;
  match: MatchMode;
};

export type IntentChecklist = {
  contractID: string;
  request: string;
  requirements: IntentRequirement[];
  digest: string;
  block: string;
};

export type IntentChecklistResult = {
  ok: boolean;
  digest: string | null;
  requirements: IntentRequirement[];
  missingTerms: string[];
  errors: string[];
};

export type IntentCheckOutcome = {
  id: string;
  requirement: string;
  check: string;
  expected: string;
  match: MatchMode;
  exitCode: number | null;
  observed: string;
  passed: boolean;
  reason?: string;
};

const MAX_REQUIREMENTS = 20;
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "have", "how", "i", "in", "into", "is", "it", "its", "of", "on", "or", "our", "please", "should", "so", "that", "the", "their", "this", "to", "was", "we", "what", "when", "where", "which", "with", "you", "your",
  "একটা", "একটি", "এবং", "এটা", "এটি", "এর", "ও", "করে", "করতে", "করা", "কর", "দেখ", "কী", "কি", "যে", "জন্য", "থেকে", "দিয়ে", "দিয়ে", "সহ", "হবে", "হয়", "হয়", "হলো", "হল", "আমি", "আমার", "তুমি", "আপনি", "আমরা", "আমাকে", "আমাদের", "তুই", "তার", "এই", "ওই", "এখানে", "থাকা", "কোন", "আছে", "আর", "একটু", "বলতো", "গুলো", "গুলোকে", "না", "নয়", "নয়",
]);

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const BENGALI_SUFFIXES = ["গুলোকে", "গুলোর", "গুলোতে", "গুলিতে", "গুলিকে", "দেরকে", "গুলো", "গুলি", "দের", "টির", "টিকে", "ের", "কে", "তে"];
const BENGALI_VERB_FORMS = new Map([
  ["কর", "কর"], ["করা", "কর"], ["করে", "কর"], ["করতে", "কর"], ["করো", "কর"],
  ["দেখ", "দেখ"], ["দেখা", "দেখ"], ["দেখে", "দেখ"], ["দেখতে", "দেখ"], ["দেখাও", "দেখ"],
]);

function normalizeTerm(token: string): string {
  // Bengali letters can contain combining marks (্, া, ে, ো, ু, ী, etc.).
  // Preserve them during tokenization and fold common noun inflections so a
  // checklist's "ডকুমেন্টগুলো" covers the request's "ডকুমেন্টগুলোকে".
  if (!/[\u0980-\u09FF]/u.test(token)) return token;
  const verb = BENGALI_VERB_FORMS.get(token);
  if (verb) return verb;
  for (const suffix of BENGALI_SUFFIXES) {
    if (token.endsWith(suffix) && [...token.slice(0, -suffix.length)].length >= 2) {
      return token.slice(0, -suffix.length);
    }
  }
  return token;
}

/**
 * Sentence punctuation is not part of a request term. The tokenizer allows
 * dots inside identifiers such as `task.md` or `src/plugin.ts`, so a trailing
 * full stop used to become part of the last word ("exactly."), which no
 * checklist row could ever match. Trim only the edges; keep inner dots.
 */
function trimTokenEdges(token: string): string {
  return token
    .replace(/^[^\p{L}\p{M}\p{N}]+/u, "")
    .replace(/[^\p{L}\p{M}\p{N}]+$/u, "");
}

function terms(value: string): string[] {
  const tokens = String(value ?? "")
    .normalize("NFC")
    .toLocaleLowerCase()
    .match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}_+./#-]*/gu) ?? [];
  return [...new Set(tokens
    .map(trimTokenEdges)
    .filter((token) => token.length > 0 && !STOP_WORDS.has(token))
    .map(normalizeTerm)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token)))];
}

function canonical(value: string): string {
  return String(value ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function renderIntentChecklist(input: {
  contractID: string;
  request: string;
  requirements: readonly IntentRequirement[];
}): string {
  const quote = (value: string) => JSON.stringify(String(value ?? ""));
  return [
    `### Intent Checklist ${input.contractID}`,
    `- request: ${quote(input.request)}`,
    ...input.requirements.map((item) => `- requirement: ${JSON.stringify({
      id: item.id,
      requirement: item.requirement.replace(/\s+/g, " ").trim(),
      check: item.check.trim(),
      expected: item.expected.replace(/[\r\n]/g, " ").trim(),
      match: item.match,
    })}`),
  ].join("\n");
}

function checklistBlock(syllabus: string, contractID: string): string | null {
  if (!/^gc-[A-Za-z0-9]+$/.test(String(contractID ?? ""))) return null;
  const text = String(syllabus ?? "");
  const heading = new RegExp(`^### Intent Checklist ${escapeRegex(contractID)}[ \\t]*$`, "m");
  const match = heading.exec(text);
  if (!match || match.index === undefined) return null;
  const start = match.index;
  const nextHeading = text.indexOf("\n### ", start + match[0].length);
  const nextRecorded = text.indexOf("\n_recorded ", start + match[0].length);
  const ends = [nextHeading, nextRecorded].filter((index) => index >= 0);
  const next = ends.length ? Math.min(...ends) : -1;
  return text.slice(start, next < 0 ? undefined : next).trim();
}

export function parseIntentChecklist(syllabus: string, contractID: string): IntentChecklist | null {
  return parseChecklist(syllabus, contractID).checklist;
}

/**
 * Parse and keep the row-level reasons. A rejected checklist used to return
 * only null, so the caller reported every request term as "missing" and the
 * agent spent attempts adding words instead of fixing the real row error.
 */
function parseChecklist(
  syllabus: string,
  contractID: string,
): { checklist: IntentChecklist | null; errors: string[] } {
  const block = checklistBlock(syllabus, contractID);
  if (!block) return { checklist: null, errors: ["missing `### Intent Checklist <id>` block"] };
  const requirements: IntentRequirement[] = [];
  const errors: string[] = [];
  let request = "";
  for (const line of block.split(/\r?\n/).slice(1)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const requestLine = /^- request: (.+)$/i.exec(trimmed);
    if (requestLine) {
      if (request) errors.push("checklist must contain exactly one request line");
      else {
        try {
          request = String(JSON.parse(requestLine[1]));
        } catch {
          errors.push("request line must contain a JSON-quoted original request");
        }
      }
      continue;
    }
    const row = /^- requirement: (\{.+\})$/i.exec(trimmed);
    if (!row) {
      errors.push(`invalid checklist row: ${trimmed.slice(0, 160)}`);
      continue;
    }
    let data: any;
    try {
      data = JSON.parse(row[1]);
    } catch {
      errors.push(`invalid requirement JSON: ${trimmed.slice(0, 160)}`);
      continue;
    }
    const id = String(data?.id ?? "").toUpperCase();
    const requirement = String(data?.requirement ?? "").trim();
    const check = String(data?.check ?? "").trim();
    const expected = String(data?.expected ?? "").trim();
    const match = normalizeMatch(data?.match);
    if (!/^R[1-9][0-9]?$/.test(id)) errors.push(`invalid requirement id: ${id}`);
    if (requirement.length < 3) errors.push(`${id}: requirement must be at least 3 characters`);
    const checkError = validateCheck(check);
    const expectedError = validateExpected(expected, match) ?? trivialExpected(expected, match);
    if (checkError) errors.push(`${id}: ${checkError}`);
    if (expectedError) errors.push(`${id}: ${expectedError}`);
    requirements.push({ id, requirement, check, expected, match });
  }
  if (!request) errors.push("missing `- request:` line with the exact original user request");
  if (requirements.length === 0) errors.push("no requirement rows; add one or more R1 checklist rows");
  if (requirements.length > MAX_REQUIREMENTS) errors.push(`at most ${MAX_REQUIREMENTS} checklist requirements are allowed`);
  const ids = requirements.map((item) => item.id);
  if (new Set(ids).size !== ids.length) errors.push("requirement ids must be unique");
  const expected = requirements.map((item) => item.expected);
  if (new Set(expected).size !== expected.length) errors.push("each requirement needs a distinct expected marker");
  return errors.length === 0
    ? { checklist: { contractID, request, requirements, digest: sha256(block), block }, errors }
    : { checklist: null, errors };
}

/**
 * Verify the agent's syllabus checklist against the exact original request.
 * This is a deterministic token-coverage rule, not semantic interpretation.
 */
export function verifyIntentChecklist(request: string, syllabus: string, contractID: string): IntentChecklistResult {
  const { checklist: parsed, errors: parseErrors } = parseChecklist(syllabus, contractID);
  const errors: string[] = [];
  if (!parsed) {
    errors.push(`the syllabus has no valid Intent Checklist for ${contractID}`, ...parseErrors);
    return { ok: false, digest: null, requirements: [], missingTerms: [], errors };
  }
  if (canonical(parsed.request) !== canonical(request)) {
    errors.push("the checklist request line does not exactly match the original request recorded for this contract");
  }
  const checklistTerms = new Set(terms(parsed.requirements.map((item) => item.requirement).join("\n")));
  const missingTerms = terms(request).filter((term) => !checklistTerms.has(term));
  if (missingTerms.length) errors.push(`syllabus checklist omits request terms: ${missingTerms.slice(0, 24).join(", ")}`);
  return { ok: errors.length === 0, digest: parsed.digest, requirements: parsed.requirements, missingTerms, errors };
}

export function intentChecklistUnchanged(syllabus: string, contractID: string, expectedDigest: string): boolean {
  const current = parseIntentChecklist(syllabus, contractID);
  return Boolean(current && current.digest === expectedDigest);
}

/**
 * Request terms used to reconcile an investigation package with the goal and
 * the frozen intent checklist. Same tokenizer as checklist coverage, so a
 * finding cites the request in the same deterministic vocabulary.
 */
export function intentTerms(value: string): string[] {
  return terms(value);
}

export function assessIntentCheck(
  requirement: IntentRequirement,
  result: { exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean; error?: string },
): IntentCheckOutcome {
  const observed = String(result.stdout ?? "").trim() || String(result.stderr ?? "").trim();
  const passed = !result.timedOut && !result.error && result.exitCode === 0 && Boolean(observed) && matches(observed, requirement.expected, requirement.match);
  const reason = result.timedOut
    ? "requirement check timed out"
    : result.error
      ? `requirement check could not start: ${result.error}`
      : result.exitCode !== 0
        ? `requirement check exited with ${result.exitCode ?? "none"}`
        : !observed
          ? "requirement check produced no output"
          : !passed
            ? `requirement output did not match expected (${requirement.match})`
            : undefined;
  return {
    id: requirement.id,
    requirement: requirement.requirement,
    check: requirement.check,
    expected: requirement.expected,
    match: requirement.match,
    exitCode: result.exitCode,
    observed: observed.replace(/\s+/g, " ").slice(0, 1000),
    passed,
    ...(reason ? { reason } : {}),
  };
}
