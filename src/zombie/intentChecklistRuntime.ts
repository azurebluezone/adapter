// Plugin-owned deterministic intent verification for goal-contract close.
import { assessIntentCheck, verifyIntentChecklist, type IntentCheckOutcome } from "./intentChecklist.ts";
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

export function judgeDue(openedAt: string | number | Date | null | undefined): boolean {
  if (openedAt instanceof Date) return !Number.isNaN(openedAt.getTime());
  if (typeof openedAt === "number") return Number.isFinite(openedAt);
  return typeof openedAt === "string" && openedAt.trim().length > 0 && !Number.isNaN(Date.parse(openedAt));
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
