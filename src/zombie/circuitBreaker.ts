// Circuit breaker for agent turns.
//
// A blocked answer is a failure, not a dead end. The same agent retries with
// the failure evidence attached; after the limit the breaker stops and tells
// the user what is missing. There is deliberately no cross-agent fallback:
// handing the task to someone else is how accountability disappears.

export const BREAKER_LIMIT = 2;
export const BREAKER_RETRY_LIMIT = BREAKER_LIMIT - 1;
export const BREAKER_WINDOW_MS = 5 * 60 * 1000;

export type BreakerFailureKind =
  | "response_gate"
  | "tool_error"
  | "provider_error"
  | "contract_failure"
  | "docs_failure";

export type BreakerContext = {
  model?: string;
  protocol?: string;
  violations?: string[];
  matched?: string[];
  blockedChars?: number;
  blockedPreview?: string;
  detail?: string;
  userIntent?: string;
  userIntentHash?: string;
};

export type BreakerFailure = {
  agent: string;
  kind: BreakerFailureKind;
  reason: string;
  at: string;
  context?: BreakerContext;
};

export type BreakerState = {
  sessionID: string;
  /** Agents that failed, oldest first. Usually one; kept for audit compatibility. */
  agents: string[];
  failures: BreakerFailure[];
};

export type BreakerDecision =
  | { action: "retry"; attempt: number; limit: number }
  | { action: "stop"; limit: number; tried: string[] };

const PREVIEW_LIMIT = 240;

function preview(text: string): string {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_LIMIT ? `${flat.slice(0, PREVIEW_LIMIT)}…` : flat;
}

export function readBreakerState(raw: unknown, sessionID: string): BreakerState {
  const value = raw as Partial<BreakerState> | undefined;
  const failures = Array.isArray(value?.failures)
    ? value!.failures.filter((item): item is BreakerFailure => Boolean(item && typeof item === "object" && typeof item.agent === "string" && typeof item.reason === "string"))
    : [];
  const agents = Array.isArray(value?.agents)
    ? value!.agents.filter((item): item is string => typeof item === "string")
    : [];
  return { sessionID, agents, failures };
}

function failureTime(failure: BreakerFailure): number {
  const t = Date.parse(failure.at);
  return Number.isFinite(t) ? t : 0;
}

/**
 * Failures that still count toward the limit: inside the five-minute window
 * and, when the caller names a user request, belonging to that request (or to
 * an unknown request, which cannot be attributed elsewhere). The same rule
 * decides the stop verdict and the tool-block gate, so the two can never
 * disagree.
 */
export function breakerWindowFailures(
  state: BreakerState,
  options: { now?: number; intentHash?: string } = {},
): BreakerFailure[] {
  const now = options.now ?? Date.now();
  const intentHash = options.intentHash ?? "";
  return state.failures.filter((failure) => {
    const t = failureTime(failure);
    // A failure with no parseable timestamp predates the policy and stays
    // visible for audit; it cannot be placed inside or outside the window.
    if (t !== 0 && t < now - BREAKER_WINDOW_MS) return false;
    if (!intentHash) return true;
    const hash = failure.context?.userIntentHash;
    return !hash || hash === intentHash;
  });
}

/**
 * True when the breaker is open for this agent and this user request inside the
 * window. The tool-block gate uses this helper so it follows exactly the same
 * rule as decideBreaker.
 */
export function breakerStoppedFor(
  state: BreakerState,
  options: { agent: string; intentHash: string; now?: number; limit?: number },
): boolean {
  const latest = state.failures.at(-1);
  if (!latest || latest.agent !== options.agent) return false;
  const latestHash = latest.context?.userIntentHash;
  if (latestHash && options.intentHash && latestHash !== options.intentHash) return false;
  const limit = Math.max(1, options.limit ?? BREAKER_LIMIT);
  return (
    breakerWindowFailures(state, { now: options.now, intentHash: options.intentHash }).length >=
    limit
  );
}

export function decideBreaker(
  state: BreakerState,
  failure: BreakerFailure,
  limit: number = BREAKER_LIMIT,
): { state: BreakerState; decision: BreakerDecision } {
  const agents = state.agents.includes(failure.agent)
    ? [...state.agents]
    : [...state.agents, failure.agent];
  const failures = [...state.failures, failure];
  const cappedLimit = Math.max(1, limit);
  // Failures older than the window, and failures from another user request,
  // do not count toward the limit; persistent loss stays visible in
  // state.failures for audit.
  const inWindow = breakerWindowFailures(
    { sessionID: state.sessionID, agents, failures },
    { intentHash: failure.context?.userIntentHash ?? "" },
  );
  const next: BreakerState = { sessionID: state.sessionID, agents, failures };
  if (inWindow.length >= cappedLimit) {
    return { state: next, decision: { action: "stop", limit: cappedLimit, tried: agents } };
  }
  return {
    state: next,
    decision: { action: "retry", attempt: inWindow.length, limit: cappedLimit },
  };
}

export function breakerContext(
  verdict: { protocol?: string; violations?: string[]; matched?: string[] },
  text: string,
  extra: { model?: string; detail?: string; userIntent?: string } = {},
): BreakerContext {
  return {
    model: extra.model,
    protocol: verdict.protocol,
    violations: verdict.violations?.slice(0, 5),
    matched: verdict.matched?.slice(0, 5),
    blockedChars: text.length,
    blockedPreview: preview(text),
    detail: extra.detail,
    userIntent: extra.userIntent,
  };
}

function kindGuidance(kind: BreakerFailureKind): string {
  switch (kind) {
    case "contract_failure":
      return "goal contract-এর observed output আর expected মিলেনি। expected বদলে নয় — আসল output/আচরণ ঠিক করো, অথবা ভিন্ন check দিয়ে নতুন contract খোলো।";
    case "docs_failure":
      return "documentation consistency check fail করেছে। stale claim মুছে code-এর বাস্তব আচরণ লেখো; test চুপ করিয়ে দিও না।";
    default:
      return "প্রমাণ ছাড়া দাবি বা tool error। একই কাজ নিজে শেষ করো; প্রমাণ ছাড়া PASS বলো না। একই ভুল উত্তর বারবার রিপিট কোরো না; ফিডব্যাক দাও।";
  }
}

export function statusMessage(
  failure: BreakerFailure,
  decision: Extract<BreakerDecision, { action: "retry" }>,
): string {
  return [
    `**Circuit breaker:** \`${failure.agent}\` এই attempt-এ আটকে গেছে — ${failure.reason}`,
    failure.context?.userIntent ? `মূল অনুরোধ: ${preview(failure.context.userIntent)}` : "",
    "",
    `একই এজেন্ট আবার চেষ্টা করবে (পুনঃচেষ্টা ${decision.attempt}/${BREAKER_RETRY_LIMIT})। অন্য এজেন্টে handoff হবে না; কাজ ও দায়িত্ব একই এজেন্টের।`,
    kindGuidance(failure.kind),
  ].join("\n");
}

export function retryPrompt(
  failure: BreakerFailure,
  blockedText: string,
  decision: Extract<BreakerDecision, { action: "retry" }>,
): string {
  return [
    "[zombiecoder circuit breaker]",
    `আগের attempt (\`${failure.agent}\`) প্রমাণ ছাড়া আটকে গেছে: ${failure.reason}`,
    failure.context?.violations?.length
      ? `সমস্যাযুক্ত path: ${failure.context.violations.join(", ")}`
      : "",
    failure.context?.detail ? `failure detail: ${failure.context.detail}` : "",
    failure.context?.userIntent ? `Original user request:\n${failure.context.userIntent}` : "",
    "",
    kindGuidance(failure.kind),
    "",
    "আগের উত্তরটি (কাটা):",
    preview(blockedText) || "(খালি)",
    "",
    `তুমি এখনো \`${failure.agent}\`; পুনঃচেষ্টা ${decision.attempt}/${BREAKER_RETRY_LIMIT}।`,
    "একই কাজটি নিজে শেষ করো, অন্য কোনো এজেন্টে সরাও না। প্রতিটি দাবির সাথে যাচাইযোগ্য প্রমাণ দাও: `path:line` (ফাইল ও লাইন সত্যিই আছে), test output-এর count, অথবা exit code।",
    "প্রমাণ না থাকলে স্পষ্ট লিখো UNVERIFIED — ভুয়া success দাবি কোরো না।",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

export function unresolvedMessage(state: BreakerState, limit: number = BREAKER_LIMIT): string {
  const last = state.failures[state.failures.length - 1];
  const agent = last?.agent ? `\`${last.agent}\`` : "(অজানা এজেন্ট)";
  const attempts = Math.max(limit, state.failures.length);
  return [
    "**কাজটি সমাধান হয়নি — circuit breaker খুলে গেছে।**",
    "",
    `${agent} মোট ${attempts}টি ব্যর্থ attempt পেয়েছে; এতে প্রাথমিক attempt ও ${BREAKER_RETRY_LIMIT}টি পুনঃচেষ্টা ছিল। এখন এই অনুরোধে আর কোনো tool execution হবে না। কোনো অন্য এজেন্টে দায়িত্ব সরানো হয়নি।`,
    last?.context?.userIntent ? `মূল অনুরোধ: ${preview(last.context.userIntent)}` : "",
    last ? `শেষ failure: ${last.reason}` : "",
    last?.context?.detail ? `শেষ detail: ${last.context.detail}` : "",
    "",
    "মডেলের বারবার ভুলের জন্য আর retry হবে না; উপরের ফিডব্যাক নিয়ে পরের ধাপ নিন।",
    "",
    "**ভাইয়া, এখন কী করবেন:**",
    "1. **প্রমাণ দিন** — `path:line`, test output বা exit code; আমি সেটা দিয়ে আবার চালাব।",
    "2. **কাজটা ছোট করুন** — এক ফাইল/এক behavior-এ ভাগ করুন, যাতে প্রতিটি ধাপ যাচাই করা যায়।",
    "3. **নতুন নির্দেশ দিন** — নতুন session-এ শুরু করুন; আগের অনুমান সত্য ধরে নেওয়া হবে না।",
  ]
    .filter((line) => line !== "")
    .join("\n");
}
