// Goal contract verification.
//
// `open` pre-registers the outcome. `close` must verify that outcome against a
// real command run, not against the agent's own claim. This module holds the
// pure pieces: parse the recorded contract, run the check command, and match
// the observed output with the declared mode.

import { spawn } from "node:child_process";

export type MatchMode = "contains" | "equals" | "regex" | "json";

/** Default and hard bounds for one goal-contract check command. */
export const DEFAULT_CHECK_TIMEOUT_MS = 120_000;
export const MIN_CHECK_TIMEOUT_MS = 5_000;
export const MAX_CHECK_TIMEOUT_MS = 300_000;

/** Clamp an explicit timeout or env value into the safe window. */
export function resolveCheckTimeout(value: unknown, fallback = DEFAULT_CHECK_TIMEOUT_MS): number {
  const raw = typeof value === "string" ? value.trim() : value;
  if (raw === undefined || raw === null || raw === "") return fallback;
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(MAX_CHECK_TIMEOUT_MS, Math.max(MIN_CHECK_TIMEOUT_MS, Math.trunc(numeric)));
}

export type GoalContractFields = {
  goal: string;
  input: string;
  expected: string;
  check: string;
  pass: string;
  match: MatchMode;
  /** v2 contracts are closed under the immutable-expected guard. */
  guard: string;
  /** What the user receives, not only which command runs. */
  deliverable: string;
  /** Current outcome: "pending" while open, then the observed result. */
  result: string;
  /** Path prefixes a mutating tool may touch for this contract. */
  scope: string;
  /** ISO timestamp of open; the intent judge counts 180s from here. */
  openedAt: string;
  /** Per-check timeout used by close; omitted by pre-timeout contracts. */
  timeoutMs?: number;
};

export type FailedContract = {
  id: string;
  check: string;
  expected: string;
  match: MatchMode;
};

export type CheckResult = {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string;
};

const MATCH_MODES: MatchMode[] = ["contains", "equals", "regex", "json"];

// Captured check output is evidence, not a terminal rendering. A command that
// paints colour (or inherits FORCE_COLOR) must still match the text the user
// pre-registered, otherwise the verdict depends on the caller's TTY.
const ANSI_ESCAPE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g;

function stripAnsi(value: string): string {
  return value.replace(ANSI_ESCAPE, "");
}

export function normalizeMatch(value: unknown): MatchMode {
  const mode = String(value ?? "").trim().toLowerCase();
  return (MATCH_MODES as string[]).includes(mode) ? (mode as MatchMode) : "contains";
}

/** A check command's identity: no wrapping backticks, no incidental spacing. */
export function normalizeCommand(value: unknown): string {
  return String(value ?? "")
    .replace(/^`+/, "")
    .replace(/`+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function expectedKey(expected: string, mode: MatchMode): string {
  const value = String(expected ?? "").trim();
  if (mode === "json") {
    try {
      return "json:" + JSON.stringify(canon(JSON.parse(value)));
    } catch {
      // validateExpected rejects this at open; keep the comparison literal.
    }
  }
  return `${mode}:${value}`;
}

/** Compile-time validation so a broken contract fails at open, not at close. */
export function validateExpected(expected: string, mode: MatchMode): string | null {
  const value = String(expected ?? "").trim();
  if (!value) return "expected must not be empty";
  if (mode === "regex") {
    try {
      new RegExp(value);
    } catch (error: any) {
      return `expected is not a valid regex: ${String(error?.message ?? error)}`;
    }
  }
  if (mode === "json") {
    try {
      JSON.parse(value);
    } catch {
      return "expected must be valid JSON for match=json";
    }
  }
  if (!MATCH_MODES.includes(mode)) {
    return `match must be one of: ${MATCH_MODES.join(", ")}`;
  }
  return null;
}

/**
 * A check that cannot distinguish "before" from "after" is not a check.
 * Printing a constant, sleeping or exiting 0 passes before any work is done,
 * which is exactly the self-approved PASS this gate must refuse.
 */
export function validateCheck(check: string): string | null {
  const value = normalizeCommand(check);
  if (!value) return "check must not be empty";
  if (value.length < 4) return "check is too short to verify anything";
  if (/^(?:true|false|:|exit\s+0)$/i.test(value)) return "check must run a real verification, not a no-op";
  if (/^(?:echo|printf|sleep)\b/i.test(value)) {
    return "check must verify the outcome, not print a constant or sleep";
  }
  return null;
}

/** Status words are not observable values; a mock can satisfy them. */
export function trivialExpected(expected: string, mode: MatchMode): string | null {
  const value = String(expected ?? "").trim();
  if (value.length < 2) return "expected is too short to be observable";
  if (mode !== "json" && /^(?:ok|done|yes|no|true|false|pass|passed|success|green)$/i.test(value)) {
    return "expected must name an observable value, not a status word";
  }
  return null;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Read the open block for `id` from the append-only syllabus. The result block
 * has the same id plus "— result", so the heading must match exactly.
 */
export function parseContract(syllabus: string, id: string): GoalContractFields | null {
  const text = String(syllabus ?? "");
  const key = String(id ?? "").trim();
  if (!key) return null;
  const heading = new RegExp(`^### Goal Contract ${escapeRegex(key)}[ \\t]*$`, "m");
  const match = heading.exec(text);
  if (!match || match.index === undefined) return null;
  const start = match.index;
  const next = text.indexOf("\n### ", start + match[0].length);
  const block = text.slice(start, next < 0 ? undefined : next);
  const field = (name: string): string => {
    const line = new RegExp(`^- ${name}: (.*)$`, "m").exec(block);
    if (!line) return "";
    return line[1].replace(/^`+|`+$/g, "").trim();
  };
  return {
    goal: field("goal"),
    input: field("input"),
    expected: field("expected"),
    check: field("check"),
    pass: field("pass"),
    match: normalizeMatch(field("match")),
    guard: field("guard"),
    deliverable: field("deliverable"),
    result: field("result"),
    scope: field("scope"),
    openedAt: field("openedAt"),
    ...(Number(field("timeoutMs")) >= MIN_CHECK_TIMEOUT_MS
      ? { timeoutMs: resolveCheckTimeout(field("timeoutMs")) }
      : {}),
  };
}

export type ContractBlockInput = GoalContractFields & {
  id: string;
  status?: string;
  session?: string;
  consent?: string;
  baseline?: string;
  baselineObserved?: string;
};

/**
 * Serialize one contract block. `parseContract` is its inverse for the fields
 * the judge and the scope monitor consume, so the syllabus stays the single
 * ledger instead of a second, hand-formatted copy.
 */
export function formatContractBlock(input: ContractBlockInput): string {
  const line = (name: string, value: string) => `- ${name}: ${String(value ?? "")}`;
  return [
    `### Goal Contract ${input.id}`,
    line("status", input.status ?? "open"),
    ...(input.session ? [line("session", input.session)] : []),
    ...(input.consent ? [line("consent", input.consent)] : []),
    line("goal", input.goal),
    line("input", input.input),
    line("deliverable", input.deliverable),
    line("result", input.result),
    line("scope", input.scope),
    line("openedAt", input.openedAt),
    ...(input.timeoutMs ? [line("timeoutMs", String(resolveCheckTimeout(input.timeoutMs)))] : []),
    line("expected", input.expected),
    line("check", `\`${input.check}\``),
    line("pass", input.pass),
    line("match", input.match),
    line("guard", input.guard),
    ...(input.baseline ? [line("baseline", input.baseline)] : []),
    ...(input.baselineObserved ? [line("baselineObserved", input.baselineObserved)] : []),
  ].join("\n");
}

/**
 * Serialize input captured while a contract is still open. The syllabus is
 * append-only, so an amendment is its own lesson under the same contract id
 * rather than an edit of the original block.
 */
export function formatContractAmendment(input: {
  id: string;
  input: string;
  goal?: string;
  session?: string;
  at?: string;
}): string {
  const line = (name: string, value: string) =>
    `- ${name}: ${String(value ?? "").replace(/\s+/g, " ").trim()}`;
  return [
    line("contract", input.id),
    line("at", input.at ?? new Date().toISOString()),
    ...(input.session ? [line("session", input.session)] : []),
    ...(input.goal ? [line("goal", input.goal)] : []),
    line("input", input.input),
  ].join("\n");
}

export type ContractAmendment = {
  id: string;
  input: string;
  goal: string;
  session: string;
  at: string;
};

/**
 * Inputs captured between open and close for one contract, oldest first.
 * A contract with no amendment returns an empty list, never a guess.
 */
export function contractAmendments(syllabus: string, id: string): ContractAmendment[] {
  const text = String(syllabus ?? "");
  const key = String(id ?? "").trim();
  if (!key) return [];
  const heading = new RegExp(`^### Contract amendment ${escapeRegex(key)}[ \\t]*$`);
  const found: Record<string, string>[] = [];
  let current: Record<string, string> | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (heading.test(line)) {
      if (current) found.push(current);
      current = {};
      continue;
    }
    if (/^#{1,3} /.test(line)) {
      if (current) found.push(current);
      current = null;
      continue;
    }
    if (!current) continue;
    const field = /^- ([a-z]+): (.*)$/.exec(line);
    if (field) current[field[1]] = field[2].replace(/\s+/g, " ").trim();
  }
  if (current) found.push(current);
  return found.map((fields) => ({
    id: key,
    input: fields.input ?? "",
    goal: fields.goal ?? "",
    session: fields.session ?? "",
    at: fields.at ?? "",
  }));
}

/**
 * Verdict already recorded for `id` by a previous close, or null.
 * A PASS is final: closing again must not re-run the check or ask for consent.
 */
export function contractStatus(syllabus: string, id: string): "PASS" | "FAIL" | null {
  const text = String(syllabus ?? "");
  const key = String(id ?? "").trim();
  if (!key) return null;
  const heading = new RegExp(`^### Goal Contract ${escapeRegex(key)} — result[ \\t]*$`, "m");
  const match = heading.exec(text);
  if (!match || match.index === undefined) return null;
  const start = match.index;
  const next = text.indexOf("\n### ", start + match[0].length);
  const block = text.slice(start, next < 0 ? undefined : next);
  const status = /^- status: (PASS|FAIL)$/m.exec(block)?.[1];
  return status === "PASS" || status === "FAIL" ? status : null;
}

export type OpenContract = {
  /** Contract id returned by open. */
  id: string;
  /** What the user asked for, as recorded at open. */
  goal: string;
  /** Session that opened it (older contracts have no session line). */
  session: string;
};

type ContractBlock = { id: string; result: boolean; fields: Record<string, string> };

function contractBlocks(text: string): ContractBlock[] {
  const blocks: ContractBlock[] = [];
  let current: ContractBlock | null = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^### Goal Contract (gc-[A-Za-z0-9]+)( — result)?[ \t]*$/.exec(line);
    if (heading) {
      if (current) blocks.push(current);
      current = { id: heading[1], result: Boolean(heading[2]), fields: {} };
      continue;
    }
    if (/^#{1,3} /.test(line)) {
      if (current) blocks.push(current);
      current = null;
      continue;
    }
    if (!current) continue;
    const field = /^- ([a-z]+): (.*)$/.exec(line);
    if (field) current.fields[field[1]] = field[2].replace(/^`+|`+$/g, "").trim();
  }
  if (current) blocks.push(current);
  return blocks;
}

/**
 * Contracts opened in a working directory whose result block is still
 * missing. The project syllabus is the shared ledger across sessions: open
 * appends a block, close appends `<id> — result`.
 * Anything else (a chat claim, an agent's memory) is not evidence.
 */
export function openContracts(syllabus: string): OpenContract[] {
  const blocks = contractBlocks(String(syllabus ?? ""));
  const closed = new Set(blocks.filter((block) => block.result).map((block) => block.id));
  return blocks
    .filter((block) => !block.result && !closed.has(block.id))
    .filter((block) => block.fields.status === "open")
    .map((block) => ({
      id: block.id,
      goal: block.fields.goal ?? "",
      session: block.fields.session ?? "",
    }));
}

/**
 * The exact gaming pattern this guard exists for: a contract FAILED, then a new
 * contract reuses the same check command with a different expected value so the
 * failed output becomes a pre-registered PASS. A FAIL verdict is evidence; it
 * cannot be rewritten by editing the expectation. Retrying the same check with
 * the same expected remains allowed after a real code fix.
 */
export function failedExpectedRewrite(
  syllabus: string,
  candidate: { id?: string; check: string; expected: string; match: MatchMode },
): FailedContract | null {
  const check = normalizeCommand(candidate.check);
  if (!check) return null;
  const wanted = expectedKey(candidate.expected, candidate.match);
  for (const block of contractBlocks(String(syllabus ?? ""))) {
    if (!block.result || block.fields.status !== "FAIL") continue;
    if (candidate.id && block.id === candidate.id) continue;
    const priorCheck = normalizeCommand(block.fields.command ?? block.fields.check ?? "");
    if (!priorCheck || priorCheck !== check) continue;
    const priorExpected = String(block.fields.expected ?? "").trim();
    const priorMode = normalizeMatch(block.fields.match);
    if (expectedKey(priorExpected, priorMode) !== wanted) {
      return { id: block.id, check: priorCheck, expected: priorExpected, match: priorMode };
    }
  }
  return null;
}

/** First JSON object/array in the text, balanced and string-aware. */
export function extractJson(text: string): string | null {
  const value = String(text ?? "");
  const start = value.search(/[[{]/);
  if (start < 0) return null;
  const open = value[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < value.length; index += 1) {
    const char = value[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return value.slice(start, index + 1);
    }
  }
  return null;
}

function canon(value: any): any {
  if (Array.isArray(value)) return value.map(canon);
  if (value && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const key of Object.keys(value).sort()) out[key] = canon(value[key]);
    return out;
  }
  return value;
}

const WORD_CHAR = "\\p{L}\\p{N}_";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A marker is a word, not a substring. `MARKER_2`, `NOT_MARKER` and `MARKERAY`
 * are different words; punctuation and whitespace around the marker are fine.
 * This is the word-level guard the contract gate needs: a longer identifier
 * must never turn into a false PASS.
 */
export function containsMarker(observed: string, expected: string): boolean {
  const want = String(expected ?? "").trim();
  if (!want) return false;
  const pattern = new RegExp(
    `(?:^|[^${WORD_CHAR}])${escapeRegExp(want)}(?![${WORD_CHAR}])`,
    "u",
  );
  return pattern.test(String(observed ?? ""));
}

/** Compare the real output with the pre-registered expectation. */
export function matches(observed: string, expected: string, mode: MatchMode): boolean {
  const out = String(observed ?? "");
  const want = String(expected ?? "");
  switch (mode) {
    case "equals":
      return out.trim() === want.trim();
    case "regex":
      try {
        return new RegExp(want, "m").test(out);
      } catch {
        return false;
      }
    case "json": {
      const extracted = extractJson(out);
      if (!extracted) return false;
      try {
        return JSON.stringify(canon(JSON.parse(extracted))) === JSON.stringify(canon(JSON.parse(want)));
      } catch {
        return false;
      }
    }
    case "contains":
    default:
      return containsMarker(out, want);
  }
}

/**
 * Run the recorded check command in the project root. The agent's own
 * "observed/exitCode" claim is never used for the verdict.
 */
export function runCheck(
  cwd: string,
  command: string,
  options: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<CheckResult> {
  const timeoutMs = Math.max(1, Number(options.timeoutMs ?? 120_000));
  const maxBytes = Math.max(1, Number(options.maxBytes ?? 64 * 1024));
  const commandText = String(command ?? "").trim();
  if (!commandText) {
    return Promise.resolve({
      exitCode: null,
      signal: null,
      stdout: "",
      stderr: "",
      timedOut: false,
      error: "check command is empty",
    });
  }
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    // Detached on POSIX so a timeout can kill the whole process group; killing
    // only the shell leaves the real command running.
    const child = spawn(commandText, {
      cwd,
      shell: true,
      // Keep the child's output plain even when the host exports FORCE_COLOR.
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
      detached: process.platform !== "win32",
    });
    const finish = (exitCode: number | null, signal: string | null, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, signal, stdout: stripAnsi(stdout), stderr: stripAnsi(stderr), timedOut, error });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < maxBytes) stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < maxBytes) stderr += chunk.toString();
    });
    child.on("error", (error: Error) => finish(null, null, error.message));
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      finish(code, signal ?? null);
    });
  });
}
