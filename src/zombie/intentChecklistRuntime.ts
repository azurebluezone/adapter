// Plugin-owned deterministic intent verification for goal-contract close.
import {
  assessIntentCheck,
  parseIntentChecklist,
  verifyIntentChecklist,
  type IntentCheckOutcome,
} from "./intentChecklist.ts";
import { matches, runCheck } from "./goalContract.ts";
export type JudgeStatus = "PASS" | "FAIL";
export type JudgeVerdict = {
  contractID: string;
  status: JudgeStatus;
  reason: string;
  at: string;
  judge: "plugin:syllabus-checklist";
  source: "deterministic-checklist";
};

export type CloseVerdictInput = {
  contractID: string;
  status: JudgeStatus;
  exitCode: number | null;
  observed: string;
  expected: string;
  reason?: string;
  at?: string;
  intentResults?: readonly IntentCheckOutcome[];
  intentError?: string;
};

export type JudgeGateInput = {
  due?: boolean;
  verdict?: JudgeVerdict | null;
  contractID?: string;
};
export type JudgeGateResult = { ok: boolean; blocked: boolean; reason: string };
export type JudgeRuntimeState = { due: boolean; contractID: string; verdict: JudgeStatus | null };

export type OpenIntentStepInput = {
  syllabus: string;
  contractID: string;
  request?: string;
  expectedDigest?: string;
};
export type OpenIntentStepResult = { ok: boolean; errors: string[]; digest: string | null };

/**
 * Per-step intent check: while a contract is open, every tool step re-verifies
 * the frozen Intent Checklist in the syllabus. The checklist must still exist,
 * still match the exact request recorded at open, and still keep the digest
 * frozen at open. A missing or edited checklist blocks the step immediately
 * instead of waiting for close.
 */
export function verifyOpenIntentStep(input: OpenIntentStepInput): OpenIntentStepResult {
  const syllabus = String(input.syllabus ?? "");
  const contractID = String(input.contractID ?? "").trim();
  const checklist = parseIntentChecklist(syllabus, contractID);
  if (!checklist) {
    return {
      ok: false,
      errors: [`no valid Intent Checklist for ${contractID} in the syllabus`],
      digest: null,
    };
  }
  const request = String(input.request ?? checklist.request ?? "");
  const validation = verifyIntentChecklist(request, syllabus, contractID);
  const errors = [...validation.errors];
  if (validation.digest && input.expectedDigest && validation.digest !== input.expectedDigest) {
    errors.push("the open checklist digest does not match the checklist frozen at open");
  }
  return { ok: errors.length === 0, errors, digest: validation.digest };
}

export function judgeDue(openedAt: string | number | Date | null | undefined): boolean {
  if (openedAt instanceof Date) return !Number.isNaN(openedAt.getTime());
  if (typeof openedAt === "number") return Number.isFinite(openedAt);
  return typeof openedAt === "string" && openedAt.trim().length > 0 && !Number.isNaN(Date.parse(openedAt));
}

/**
 * The deterministic checklist is due only while a contract is actually open.
 * A closed FAIL/PASS record still has an `openedAt` clock in storage; using
 * that clock alone kept every later answer blocked by an old verdict.
 */
export function contractJudgeDue(
  contract: { id?: string; status?: string } | null | undefined,
  openedAt: string | number | Date | null | undefined,
): boolean {
  if (!contract || String(contract.status ?? "").toUpperCase() !== "OPEN") return false;
  return judgeDue(openedAt);
}

export function judgeVerdictFromClose(input: CloseVerdictInput): JudgeVerdict {
  const requirements = input.intentResults ?? [];
  const checklistPass = requirements.length > 0 && requirements.every((item) => item.passed) && !input.intentError;
  const passed = input.status === "PASS" && input.exitCode === 0 && checklistPass;
  const failed = requirements.filter((item) => !item.passed);
  const detail = [
    `contract check exit ${input.exitCode === null ? "none" : input.exitCode}`,
    `intent requirements ${requirements.length ? `${requirements.filter((item) => item.passed).length}/${requirements.length} passed` : "missing"}`,
    input.intentError ? `intent checklist: ${input.intentError}` : "",
    failed.length ? `failed: ${failed.map((item) => `${item.id} (${item.reason ?? "did not pass"})`).join("; ")}` : "",
    input.reason ? `contract: ${input.reason}` : "",
  ].filter(Boolean).join("; ");
  return {
    contractID: input.contractID,
    status: passed ? "PASS" : "FAIL",
    reason: detail.slice(0, 1000),
    at: input.at ?? new Date().toISOString(),
    judge: "plugin:syllabus-checklist",
    source: "deterministic-checklist",
  };
}

export function judgeGate(input: JudgeGateInput): JudgeGateResult {
  // A verdict is required only while a contract is actually open. Conversational
  // and read-only turns have no contract, so their judge is idle and must not
  // block the answer. This exact bug rejected a web-research answer with
  // "no deterministic intent-checklist verdict exists" even though the route
  // release had already passed.
  if (!input.due) return { ok: true, blocked: false, reason: "no intent-checklist verdict is due" };
  const verdict = input.verdict;
  if (!verdict) return { ok: false, blocked: true, reason: "no deterministic intent-checklist verdict exists" };
  if (input.contractID && verdict.contractID !== input.contractID) {
    return { ok: false, blocked: true, reason: `the stored verdict belongs to ${verdict.contractID}, not ${input.contractID}` };
  }
  if (verdict.source !== "deterministic-checklist" || verdict.judge !== "plugin:syllabus-checklist") {
    return { ok: false, blocked: true, reason: "verdict was not produced by the plugin's deterministic checklist" };
  }
  if (verdict.status !== "PASS") return { ok: false, blocked: true, reason: `deterministic intent verification failed: ${verdict.reason}` };
  return { ok: true, blocked: false, reason: "deterministic intent checklist PASS" };
}

export { assessIntentCheck, verifyIntentChecklist, matches, runCheck };
