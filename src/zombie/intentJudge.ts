// Backward-compatible module path for deterministic intent verification.
// The model-driven intent-judge workflow has been removed.

export {
  assessIntentCheck,
  judgeGate,
  judgeVerdictFromClose,
  judgeDue,
  contractJudgeDue,
  matches,
  runCheck,
  verifyIntentChecklist,
} from "./intentChecklistRuntime.ts";
export { mutationInScope } from "./scopeGuard.ts";
export type {
  CloseVerdictInput,
  JudgeGateInput,
  JudgeGateResult,
  JudgeRuntimeState,
  JudgeStatus,
  JudgeVerdict,
} from "./intentChecklistRuntime.ts";
export type {
  IntentCheckOutcome,
  IntentChecklist,
  IntentChecklistResult,
  IntentRequirement,
} from "./intentChecklist.ts";
