// Spec §6 + §7 — the in-plugin control surface.
//
// Two documented OpenCode doors are used, nothing invented:
//   ctx.rpc.register  -> reachable over HTTP at POST /api/rpc/{rpcID}/{method}
//   ctx.tool.transform -> tools the agents themselves can call
//
// Every handler is pure: it reads the working directory, returns data, and never
// mutates OpenCode's own state. The single exception is `syllabus_append`, which is
// append-only by construction.

import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { auditFile, memoryDir, ssotFile, syllabusFile } from "./paths.ts";
import { appendJsonl, ensureDir, readJsonl, readText, redact, redactValue, writeAtomic, PLUGIN_VERSION } from "./io.ts";
import { readArchive, readIndex, readRecent, archiveSummary, type StorageLike } from "./memory.ts";
import { appendSyllabus, footprintProblems, readSyllabus } from "./syllabus.ts";
import { roadmapSummary } from "./roadmap.ts";
import { scanProject } from "./scan.ts";
import { keepTransform, type TransformDoor } from "./transform.ts";
import {
  buildContextPack,
  resolveAllowedPath,
  ssotExcerpt,
  ssotSectionHeadings,
  ssotSectionPick,
  syllabusLessonPick,
  syllabusLessonSearch,
  syllabusLessons,
} from "./context.ts";
import { buildSubagentEnvelope, renderEnvelope } from "./subagentEnvelope.ts";
import { readArchivedResult } from "./toolArchive.ts";
import { isInsidePath, resolveSessionPath } from "./protectedRoots.ts";
import {
  EVIDENCE_LABELS,
  investigationDigest,
  reconcileInvestigation,
  validateInvestigation,
} from "./investigationPackage.ts";
import { loadRun } from "../agents/runtime.ts";
import {
  contractAmendments,
  contractStatus,
  failedExpectedRewrite,
  formatContractAmendment,
  formatContractBlock,
  matches,
  normalizeCommand,
  normalizeMatch,
  openContracts,
  parseContract,
  resolveCheckTimeout,
  runCheck,
  trivialExpected,
  validateCheck,
  validateExpected,
} from "./goalContract.ts";
import { isStandInPath } from "./responseGate.ts";
import {
  journeyCloseText,
  journeyContractText,
  journeyScopeText,
} from "./journey.ts";
import {
  assessIntentCheck,
  judgeVerdictFromClose,
  verifyIntentChecklist,
  type IntentRequirement,
  type JudgeVerdict,
} from "./intentJudge.ts";
import { intentChecklistUnchanged, renderIntentChecklist } from "./intentChecklist.ts";
import { uiCard } from "./uiCard.ts";
import { syntaxCheck } from "./lsp.ts";
import {
  diagnosticsForFile,
  disposeSymbolServers,
  findReferences,
  findSymbols,
  symbolOverview,
} from "./symbols.ts";
import { ensureOnboarding } from "./onboarding.ts";
import { buildProjectInvestigation } from "./investigation.ts";
import { buildDesignSketch, reviewDesign } from "./design.ts";
import {
  autoInstallSkills,
  installSharedSkill,
  listSkillCatalog,
} from "./skillCatalog.ts";
import {
  routeSkillText,
  skillBySlug,
  skillDbDir,
  skillLiteSection,
  syncSkillDb,
} from "./skillLibrary.ts";
import { ROSTER } from "../roster.ts";
import { AGENT_MODES, MODE_REGISTRY, applyModeOverrides, planModeSwitch, type AgentMode } from "./modes.ts";

export const RPC_ID = "zombiecoder";
// The baseline runs with the contract's own recorded timeout, so a slow
// already-passing check cannot hide behind a short probe cap and skip the
// refusal guard. A timed-out baseline is audited instead of fading silently.
export const TOOL_NAMESPACE = { name: "zombiecoder", description: "ZombieCoder project control surface" };

/** One line for the append-only ledger; a newline would break field parsing. */
function oneLine(value: string, limit = 500): string {
  return String(value ?? "").replace(/\r?\n/g, " ⏎ ").slice(0, limit);
}

export type RpcLike = {
  register: (definition: any, handlers: any) => Promise<{ dispose: () => Promise<void>; events?: { emit: (...a: any[]) => Promise<void> } }>;
};

export type ToolLike = {
  transform?: (cb: (editor: any) => void) => Promise<{ dispose: () => Promise<void> }>;
  reload?: () => Promise<void>;
};

export type SurfaceDeps = {
  /** Session-aware project root. Falls back to the setup root when no session is cached. */
  projectRoot: (sessionID?: string) => string;
  /** OpenCode config directory: the shared skill store lives under it. */
  installRoot: () => string;
  storage: StorageLike;
  refreshSsot: () => { sha256: string; file: string; bytes: number };
  modelPlan: () => unknown;
  /** Read-only view of the config-level agentModes overrides. */
  agentModes?: () => Record<string, string>;
  /** Reload the skill registry after a project skill is added. */
  reloadSkills?: () => Promise<void>;
  /** Reload agent markdown after a persona/config change. */
  reloadAgents?: () => Promise<void>;
  /** Reload the provider and model catalogs after a model/config change. */
  reloadProviders?: () => Promise<void>;
  /** Reload the plugin's own tool registrations after a surface change. */
  reloadTools?: () => Promise<void>;
  /** Show a visible card in the session UI (OpenCode synthetic message). */
  synthetic?: (input: {
    sessionID: string;
    text: string;
    description?: string;
    metadata?: Record<string, unknown>;
  }) => Promise<unknown>;
  /**
   * OpenCode's native permission door. The plugin asks once per contract at open
   * and once per close; the user's reply ("once" / "always" / "reject") is
   * handled by the host, not by this plugin. Resolves on approval.
   */
  assertPermission?: (input: {
    sessionID: string;
    action: string;
    resources: string[];
    save?: string[];
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
};

const obj = (properties: Record<string, unknown>) => ({
  type: "object" as const,
  properties,
  additionalProperties: false,
});

const investigationInput = {
  type: "object" as const,
  properties: {
    version: { type: "number", enum: [1] },
    task: { type: "string" },
    project: { type: "string" },
    findings: {
      type: "array",
      items: {
        ...obj({
          claim: { type: "string" },
          evidence: { type: "string" },
          label: { type: "string", enum: [...EVIDENCE_LABELS] },
        }),
        required: ["claim", "evidence", "label"],
      },
    },
    errors: { type: "array", items: { type: "string" } },
    skills: { type: "array", items: { type: "string" } },
    constraints: { type: "array", items: { type: "string" } },
    expected: { type: "string" },
    uncertainty: { type: "array", items: { type: "string" } },
    generatedAt: { type: "string" },
  },
  required: ["version", "task", "project", "findings", "expected"],
  additionalProperties: false,
};

// The installer places the Python verifier at <install-root>/zombiecoder/tools.
// Source checkouts keep it at <repo-root>/tools. Resolve both shapes instead of
// hardcoding one machine's home directory.
const INSTALL_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const SOURCE_ROOT = path.resolve(import.meta.dirname, "..", "..");

function evidenceGateScript(projectRoot: string): string | null {
  const candidates = [
    path.join(INSTALL_ROOT, "zombiecoder", "tools", "evidence_gate.py"),
    path.join(INSTALL_ROOT, "tools", "evidence_gate.py"),
    path.join(SOURCE_ROOT, "tools", "evidence_gate.py"),
    path.join(projectRoot, ".opencode", "zombiecoder", "tools", "evidence_gate.py"),
    path.join(projectRoot, ".zombiecoder", "tools", "evidence_gate.py"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// `events` is required by Rpc.Definition, so it is declared empty rather than omitted.
export function rpcDefinition() {
  return {
    id: RPC_ID,
    methods: {
      working_directory: {
        input: obj({}),
        output: obj({ root: { type: "string" } }),
      },
      status: {
        input: obj({}),
        output: obj({
          version: { type: "string" },
          root: { type: "string" },
          agents: { type: "number" },
          ssotFile: { type: "string" },
          syllabusFile: { type: "string" },
        }),
      },
      ssot: {
        input: obj({}),
        output: obj({ file: { type: "string" }, markdown: { type: "string" } }),
      },
      ssot_refresh: {
        input: obj({}),
        output: obj({ file: { type: "string" }, sha256: { type: "string" }, bytes: { type: "number" } }),
      },
      syllabus: {
        input: obj({}),
        output: obj({ file: { type: "string" }, markdown: { type: "string" } }),
      },
      syllabus_append: {
        input: obj({ topic: { type: "string" }, summary: { type: "string" } }),
        output: obj({ file: { type: "string" }, bytes: { type: "number" } }),
      },
      memory: {
        input: obj({ sessionID: { type: "string" } }),
        output: obj({ recent: { type: "array" }, summary: { type: "string" } }),
      },
      memory_index: {
        input: obj({}),
        output: obj({ index: { type: "object" } }),
      },
      audit: {
        input: obj({ limit: { type: "number" } }),
        output: obj({ entries: { type: "array" } }),
      },
      models: {
        input: obj({}),
        output: obj({ plan: { type: "object" } }),
      },
      fingerprint: {
        input: obj({}),
        output: obj({ fingerprint: { type: "object" } }),
      },
      context_status: {
        input: obj({ agent: { type: "string" }, sessionID: { type: "string" } }),
        output: obj({
          uiLine: { type: "string" },
          packBytes: { type: "number" },
          allowedRoot: { type: "string" },
          ssot: { type: "object" },
          syllabus: { type: "object" },
          ssotExcerptBytes: { type: "number" },
          syllabusExcerptBytes: { type: "number" },
          memory: { type: "object" },
          owners: { type: "object" },
        }),
      },
      agents: {
        input: obj({}),
        output: obj({ agents: { type: "array" } }),
      },
    },
    events: {},
  };
}

export async function registerRpc(rpc: RpcLike | undefined, deps: SurfaceDeps): Promise<{ ok: boolean; error?: string }> {
  if (!rpc || typeof rpc.register !== "function") return { ok: false, error: "ctx.rpc not available" };
  try {
    const handlers = {
      working_directory: async () => ({ root: deps.projectRoot() }),

      status: async () => ({
        version: PLUGIN_VERSION,
        root: deps.projectRoot(),
        agents: ROSTER.length,
        ssotFile: ssotFile(deps.projectRoot()),
        syllabusFile: syllabusFile(deps.projectRoot()),
      }),

      ssot: async () => ({
        file: ssotFile(deps.projectRoot()),
        markdown: readText(ssotFile(deps.projectRoot())) ?? "(SSOT not generated yet)",
      }),

      ssot_refresh: async () => {
        const written = deps.refreshSsot();
        return { file: written.file, sha256: written.sha256, bytes: written.bytes };
      },

      syllabus: async () => ({
        file: syllabusFile(deps.projectRoot()),
        markdown: readSyllabus(deps.projectRoot()) ?? "(syllabus not seeded yet)",
      }),

      syllabus_append: async (input: { topic: string; summary: string }) => {
        if (!input?.topic || !input?.summary) throw new Error("topic and summary are required");
        const result = appendSyllabus(deps.projectRoot(), input.topic, input.summary, auditFile(deps.projectRoot()));
        return { file: result.file, bytes: result.bytes };
      },

      memory: async (input: { sessionID: string }) => {
        const sessionID = input?.sessionID ?? "unknown";
        return {
          recent: await readRecent(deps.storage, sessionID),
          summary: archiveSummary(deps.projectRoot(sessionID), sessionID),
        };
      },

      memory_index: async () => ({ index: readIndex(deps.projectRoot()) }),

      audit: async (input: { limit?: number }) => ({
        entries: readJsonl(auditFile(deps.projectRoot()), input?.limit ?? 50),
      }),

      models: async () => ({
        plan: deps.modelPlan() ?? {},
      }),

      fingerprint: async () => ({
        fingerprint: scanProject(deps.projectRoot()),
      }),

      context_status: async (input: { agent?: string; sessionID?: string; message?: string }) => {
        const sessionID = String(input?.sessionID ?? "").trim();
        const projectRoot = deps.projectRoot(sessionID);
        const recent = sessionID ? await readRecent(deps.storage, sessionID) : [];
        const pack = buildContextPack(
          projectRoot,
          String(input?.agent ?? "unknown"),
          recent,
          String(input?.message ?? ""),
          sessionID,
          deps.installRoot(),
        );
        return {
          uiLine: pack.uiLine,
          packBytes: pack.bytes,
          skillLite: pack.skillLite
            ? {
                available: pack.skillLite.available,
                dir: pack.skillLite.dir,
                matches: pack.skillLite.matches,
                bytes: pack.skillLite.bytes,
              }
            : null,
          allowedRoot: pack.allowedRoot,
          ssot: pack.ssot,
          syllabus: pack.syllabus,
          ssotExcerptBytes: pack.ssotExcerptBytes,
          syllabusExcerptBytes: pack.syllabusExcerptBytes,
          focus: pack.focus,
          intent: {
            kind: pack.intent.kind,
            confidence: pack.intent.confidence,
            reason: pack.intent.reason,
            terms: pack.intent.terms,
            primary: pack.intent.focus?.primary.map((item) => item.path) ?? [],
            related: pack.intent.focus?.related.map((item) => item.path) ?? [],
          },
          memory: pack.memory,
          owners: pack.owners,
        };
      },

      agents: async () => ({
        agents: ROSTER.map((a) => ({
          id: a.id,
          name: a.name,
          callSign: a.callSign,
          role: a.role,
          mode: a.mode,
          model: a.model,
        })),
      }),
    };

    const registration = await rpc.register(rpcDefinition(), handlers);
    // Keep the registration for the lifetime of the plugin; nothing to dispose eagerly.
    void registration;
    return { ok: true };
  } catch (error: any) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

// ---- agent-callable tools (spec names `get_working_directory` explicitly) ----

type ToolContextLike = { sessionID?: string; agent?: string };

/** Tool calls carry a session id; the saved route names the acting agent. */
async function toolAgent(context: ToolContextLike | undefined, deps: SurfaceDeps): Promise<string> {
  const direct = String(context?.agent ?? "").trim();
  if (direct) return direct;
  const sessionID = String(context?.sessionID ?? "").trim();
  if (!sessionID || sessionID === "unknown") return "";
  try {
    const run = await loadRun(deps.storage, sessionID);
    return String(run?.agentID ?? "");
  } catch {
    return "";
  }
}

type ToolSpec = {
  name: string;
  description: string;
  input: Record<string, unknown>;
  run: (input: any, context?: ToolContextLike) => any;
  /**
   * OpenCode 2.2+ hides a plugin tool inside the Code Mode `execute` wrapper by
   * default. The route gate sees that wrapper, not the inner call, so a tool
   * needed from a narrow phase (respond has no shell) must be registered as a
   * direct tool. Only the release-phase tools opt in.
   */
  direct?: boolean;
};

export function toolSpecs(deps: SurfaceDeps): ToolSpec[] {
  const empty = { type: "object" as const, properties: {}, additionalProperties: false };
  const rootFor = (context?: ToolContextLike) => deps.projectRoot(context?.sessionID);

  // Consent is a commitment gate, not a tool wall. `save` is the resource list
  // OpenCode stores when the user answers "always"; open saves the project root
  // so one "always yes" covers later goals here, close saves only that contract id
  // so closing still needs a fresh human answer.
  const ask = async (
    context: ToolContextLike | undefined,
    action: string,
    resources: string[],
    metadata: Record<string, unknown>,
    save?: string[],
  ): Promise<{ ok: true } | { ok: false; status: "rejected" | "unavailable"; reason: string }> => {
    const sessionID = String(context?.sessionID ?? "").trim();
    if (!sessionID) {
      return { ok: false, status: "unavailable", reason: "no session id: the user cannot be asked" };
    }
    if (!deps.assertPermission) {
      return { ok: false, status: "unavailable", reason: "permission.assert is not available in this runtime" };
    }
    try {
      await deps.assertPermission({
        sessionID,
        action,
        resources,
        ...(save ? { save } : {}),
        metadata,
      });
      return { ok: true };
    } catch (error: any) {
      return {
        ok: false,
        status: "rejected",
        reason: redact(String(error?.message ?? error)).slice(0, 300),
      };
    }
  };

  return [
    {
      name: "get_working_directory",
      description: "Return the working directory the ZombieCoder plugin is bound to, plus the .zombiecoder layout.",
      input: empty,
      run: (_input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        return {
          root: projectRoot,
          zombiecoder: projectRoot + "/.zombiecoder",
          ssot: ssotFile(projectRoot),
          syllabus: syllabusFile(projectRoot),
          memory: memoryDir(projectRoot),
        };
      },
    },
    {
      name: "read_ssot",
      description:
        "Read the project SSOT as a bounded slice: your role's sections by default, one section with { section }, or the whole file only with { full: true }.",
      // Phases that deny `execute` (intake/contract) must still read the SSOT.
      direct: true,
      input: {
        type: "object" as const,
        properties: {
          section: { type: "string" as const },
          full: { type: "boolean" as const },
        },
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        const file = ssotFile(projectRoot);
        const text = readText(file) ?? "";
        const sections = ssotSectionHeadings(text);
        if (!text.trim()) {
          return { file, agent: "none", full: false, bytes: 0, sections: [], markdown: "(not generated)" };
        }
        const agent = await toolAgent(context, deps);
        const fileBytes = Buffer.byteLength(text, "utf8");
        if (input?.full === true) {
          return {
            file,
            agent: agent || "all",
            full: true,
            bytes: fileBytes,
            sections,
            markdown: text,
            hint: "Whole SSOT sent because full:true was requested; use the default role slice for normal turns.",
          };
        }
        const selector = String(input?.section ?? "").trim();
        if (selector) {
          const pick = ssotSectionPick(text, selector);
          if (!pick) {
            throw new Error(`section "${selector}" not found; available: ${sections.join(" | ")}`);
          }
          return {
            file,
            agent: agent || "default",
            full: false,
            bytes: Buffer.byteLength(pick.body, "utf8"),
            sections,
            section: pick.title,
            truncated: pick.truncated,
            markdown: pick.body,
          };
        }
        const excerpt = ssotExcerpt(text, agent);
        const excerptBytes = Buffer.byteLength(excerpt, "utf8");
        return {
          file,
          agent: agent || "default",
          full: false,
          bytes: excerptBytes,
          fileBytes,
          omittedBytes: Math.max(0, fileBytes - excerptBytes),
          sections,
          markdown: excerpt,
          hint: `Focused slice for ${agent || "the default role"}: only its SSOT sections. Pass { section: "3" } for one section or { full: true } only when the task needs the whole map.`,
        };
      },
    },
    {
      name: "read_syllabus",
      description:
        "Read the append-only syllabus as a bounded slice: the lesson index plus the newest lesson by default, one lesson with { lesson }, a keyword search with { query }, or the whole file only with { full: true }.",
      direct: true,
      input: {
        type: "object" as const,
        properties: {
          lesson: { type: "string" as const },
          query: { type: "string" as const },
          full: { type: "boolean" as const },
        },
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        const file = syllabusFile(projectRoot);
        const text = readSyllabus(projectRoot) ?? "";
        const lessons = syllabusLessons(text);
        const fileBytes = Buffer.byteLength(text, "utf8");
        if (!text.trim()) {
          return { file, full: false, bytes: 0, lessons: 0, headings: [], markdown: "(not seeded)" };
        }
        if (input?.full === true) {
          return {
            file,
            full: true,
            bytes: fileBytes,
            lessons: lessons.length,
            headings: lessons.map((lesson) => lesson.title),
            markdown: text,
            hint: "Whole syllabus sent because full:true was requested; use the default slice for normal turns.",
          };
        }
        const headings = lessons.slice(-25).map((lesson) => `${lesson.index}. ${lesson.title}`);
        const index = [`Lesson index (${lessons.length}; newest last):`, ...headings].join("\n");
        const selector = String(input?.lesson ?? "").trim();
        if (selector) {
          const pick = syllabusLessonPick(text, selector);
          if (!pick) {
            throw new Error(
              `lesson "${selector}" not found; recent: ${headings.slice(-5).join(" | ")}`,
            );
          }
          const markdown = pick.markdown;
          return {
            file,
            full: false,
            bytes: Buffer.byteLength(markdown, "utf8"),
            fileBytes,
            omittedBytes: Math.max(0, fileBytes - Buffer.byteLength(markdown, "utf8")),
            lessons: lessons.length,
            lesson: pick.lesson.title,
            truncated: pick.truncated,
            headings,
            markdown,
            hint: "One lesson only; ask another selector, a query, or full:true when a wider view is needed.",
          };
        }
        const query = String(input?.query ?? "").trim();
        if (query) {
          const picks = syllabusLessonSearch(text, query);
          const markdown = picks.length
            ? picks.map((pick) => pick.markdown).join("\n\n")
            : `No lesson matched "${query}".\n\n${index}`;
          return {
            file,
            full: false,
            bytes: Buffer.byteLength(markdown, "utf8"),
            fileBytes,
            omittedBytes: Math.max(0, fileBytes - Buffer.byteLength(markdown, "utf8")),
            lessons: lessons.length,
            query,
            matches: picks.map((pick) => pick.lesson.title),
            headings,
            markdown,
            hint: picks.length
              ? "Keyword matches only; refine the query or request one lesson by number/title."
              : "Refine the query or request one lesson by number/title.",
          };
        }
        const newest = lessons[lessons.length - 1];
        const newestPick = newest ? syllabusLessonPick(text, String(newest.index)) : null;
        const markdown = [
          index,
          "",
          newestPick ? newestPick.markdown : "No lessons recorded yet.",
        ].join("\n");
        const bytes = Buffer.byteLength(markdown, "utf8");
        return {
          file,
          full: false,
          bytes,
          fileBytes,
          omittedBytes: Math.max(0, fileBytes - bytes),
          lessons: lessons.length,
          headings,
          markdown,
          hint: 'Default slice: lesson index plus the newest lesson. Pass { lesson: "95" }, { query: "keyword" } or { full: true } only when needed.',
        };
      },
    },
    {
      name: "append_syllabus",
      description: "Append a lesson to the syllabus. Append-only: existing content is never modified. The Intent Checklist topic is reserved for goal_contract.",
      direct: true,
      input: {
        type: "object" as const,
        properties: { topic: { type: "string" }, summary: { type: "string" } },
        required: ["topic", "summary"],
        additionalProperties: false,
      },
      run: (input: any, context?: ToolContextLike) => {
        if (!input?.topic || !input?.summary) throw new Error("topic and summary are required");
        const topic = String(input.topic).trim();
        const summary = String(input.summary);
        if (/[\r\n]/.test(topic)) throw new Error("topic must be one line");
        // goal_contract open/close appends its own ledger blocks through the
        // function. Letting the generic lesson tool mint a "— result" heading
        // would let an agent write its own PASS without the permission door.
        if (
          /^Goal Contract\b/i.test(topic) ||
          /^Intent Checklist$/i.test(topic) ||
          summary
            .split(/\r?\n/)
            .some((line) => /^#{1,6}\s*(?:Goal Contract|Intent Checklist)\b/i.test(line.trim()))
        ) {
          throw new Error(
            "append_syllabus cannot write a Goal Contract or Intent Checklist block; goal_contract owns that ledger",
          );
        }
        const projectRoot = rootFor(context);
        return appendSyllabus(projectRoot, topic, summary, auditFile(projectRoot));
      },
    },
    {
      name: "goal_contract",
      // The contract phase denies `execute`; this gate must be a direct tool or
      // the approved work can never start.
      direct: true,
      description:
        "Open requires goal, input (short plain text), expected (literal success marker), check and pass. Injected context is the default. On a substantive task, `investigation` is required and strictly reconciled: a version-1 typed package with task, project, at least one finding as a {claim,evidence,label} object, and expected equal to the contract expected; at least one finding must reference the user's request or goal. A malformed or unreconciled package blocks the open instead of being ignored; a non-substantive open may omit it. The project syllabus permits one active contract per working directory across sessions; continue it before opening another, then answer the latest user message after close. Open previews the goal, asks permission, then runs a baseline; if the check already passes, no contract is written. Only work after status=open and stay within scope. Close needs the returned id; the plugin runs the recorded check with a per-contract timeout (5–300s, default 120s) and stores real PASS/FAIL evidence. Never claim PASS from prose or rewrite a failed expected.",
      input: {
        type: "object" as const,
        properties: {
          action: { type: "string", enum: ["open", "close"] },
          id: { type: "string", description: "Contract id returned by open; required by close." },
          goal: { type: "string", description: "Required for open: concise outcome derived from the user's request." },
          input: { type: "string", description: "Required for open: concise plain-text real user request or input." },
          deliverable: { type: "string", description: "What the user receives (artifact or behavior). Defaults to the goal." },
          scope: { type: "string", description: "Comma/space-separated path prefixes a mutating tool may touch. Defaults to the focus files or the project root." },
          expected: { type: "string", description: "Literal distinctive success marker emitted by the check only when all requirements pass; do not use a prose summary." },
          check: { type: "string", description: "Runnable command that proves the requirements and prints the expected marker only on success. close runs it." },
          pass: { type: "string", description: "Required for open: observable pass criteria that the check enforces." },
          investigation: {
            ...investigationInput,
            description: "Required for a substantive goal open. Pass the actual version-1 project_investigation evidence package; findings must be objects, never strings; expected must equal the contract expected and a finding must cite the request or goal.",
          },
          intentChecklist: {
            type: "array",
            minItems: 1,
            maxItems: 20,
            description: "Required agent-authored syllabus intent checklist. One row per independently verifiable request requirement; each row has requirement, check, expected and match.",
            items: {
              type: "object",
              properties: {
                requirement: { type: "string", minLength: 3 },
                check: { type: "string", minLength: 4 },
                expected: { type: "string", minLength: 2 },
                match: { type: "string", enum: ["contains", "equals", "regex", "json"] },
              },
              required: ["requirement", "check", "expected"],
              additionalProperties: false,
            },
          },
          match: {
            type: "string",
            enum: ["contains", "equals", "regex", "json"],
            description: "How close compares the real output with expected. Default contains.",
          },
          timeout_ms: {
            type: "number",
            minimum: 5_000,
            maximum: 300_000,
            description: "Optional per-contract check timeout in milliseconds (5–300s). Default 120s; persisted in the contract so close uses the same limit.",
          },
          observed: { type: "string", description: "Untrusted claim only. Omit on close; the plugin runs the recorded check and captures real output." },
          exitCode: { type: "number", description: "Untrusted claim only. Omit on close; the plugin captures the real exit code." },
          artifact: { type: "string", description: "Path to the recorded output." },
          path: { type: "string", description: "Optional working directory for the check; must stay inside the allowed root. Defaults to the project root." },
        },
        required: ["action"],
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        const action = String(input?.action ?? "");
        const text = (key: string) => String(input?.[key] ?? "").trim();

        if (action === "open") {
          const goal = text("goal");
          const realInput = text("input");
          const expected = text("expected");
          const check = text("check");
          const pass = text("pass");
          const deliverable = text("deliverable") || goal;
          const declaredScope = text("scope");
          const openRun = context?.sessionID ? await loadRun(deps.storage, context.sessionID) : null;
          const scope =
            declaredScope ||
            (openRun?.focus?.length ? openRun.focus.join(", ") : ".");
          const missing = [
            ["goal", goal],
            ["input", realInput],
            ["expected", expected],
            ["check", check],
            ["pass", pass],
            ["intentChecklist", Array.isArray(input?.intentChecklist) && input.intentChecklist.length > 0 ? "present" : ""],
          ]
            .filter(([, value]) => !value)
            .map(([name]) => name);
          if (missing.length > 0) {
            throw new Error(`goal_contract open is missing: ${missing.join(", ")}`);
          }
          const checkDir = (() => {
            const raw = text("path");
            if (!raw) return projectRoot;
            const resolved = resolveSessionPath(raw, projectRoot);
            if (!resolved || !isInsidePath(resolved, projectRoot)) {
              throw new Error(`goal_contract path must stay inside the project root: ${raw}`);
            }
            return resolved;
          })();
          const timeoutMs = resolveCheckTimeout(
            input?.timeout_ms ?? process.env.ZOMBIECODER_CHECK_TIMEOUT_MS,
          );
          // "tests pass" is a status, not an outcome. A mock can satisfy it.
          if (/^(?:tests?|suite|checks?)\s+(?:pass|passes|green|ok)\b/i.test(expected) || /^pass(?:ed)?$/i.test(expected)) {
            throw new Error(
              "expected must be an observable outcome (status/body/file content), not a test status",
            );
          }
          if (/[\r\n]/.test(expected) || /[\r\n]/.test(check)) {
            throw new Error("expected and check must be single-line; use a regex or a JSON token");
          }
          const mode = normalizeMatch(text("match"));
          const expectedError = validateExpected(expected, mode);
          if (expectedError) throw new Error(expectedError);
          const outcomeError = trivialExpected(expected, mode);
          if (outcomeError) throw new Error(outcomeError);
          const checkError = validateCheck(check);
          if (checkError) throw new Error(checkError);
          const sessionID = String(context?.sessionID ?? "").trim();
          const intentRequest = sessionID
            ? String(((await deps.storage.get(`judge/request/${sessionID}`)) as { text?: string } | null | undefined)?.text ?? realInput)
            : realInput;
          const rawChecklist = Array.isArray(input?.intentChecklist) ? input.intentChecklist : [];
          const requirements: IntentRequirement[] = rawChecklist.map((item: any, index: number) => ({
            id: `R${index + 1}`,
            requirement: String(item?.requirement ?? "").trim(),
            check: String(item?.check ?? "").trim(),
            expected: String(item?.expected ?? "").trim(),
            match: normalizeMatch(item?.match),
          }));
          const draftChecklist = renderIntentChecklist({ contractID: "gc-draft", request: intentRequest, requirements });
          const intentValidation = verifyIntentChecklist(intentRequest, draftChecklist, "gc-draft");
          if (!intentValidation.ok) {
            const missing = intentValidation.missingTerms.slice(0, 24);
            const hint = missing.length > 0
              ? ` Missing terms: ${missing.join(", ")}. Add every missing request term to the requirement rows, keep each check failing now, then open once; do not retry the same call.`
              : " Fix the named row errors above once; do not retry the same call.";
            throw new Error(`goal_contract intentChecklist rejected: ${intentValidation.errors.join("; ")}.${hint}`);
          }
          if (sessionID) {
            await deps.storage.set(`judge/request/${sessionID}`, { text: intentRequest, at: new Date().toISOString() });
          }
          // A substantive task must reconcile the user's expectation with its
          // investigation result at open. A malformed or unreconciled package
          // blocks the open; it is never silently ignored.
          const substantiveOpen = openRun?.taskKind === "substantive";
          let investigationSummary = "";
          let investigationStatus: "omitted" | "accepted" | "missing" = "omitted";
          let investigationRecord: Record<string, unknown> | undefined;
          if (input?.investigation === undefined || input?.investigation === null) {
            if (substantiveOpen) {
              investigationStatus = "missing";
              audit(projectRoot, "goal_contract", {
                kind: "goal_contract.investigation.missing",
                status: "rejected",
                sessionID,
                contractGoal: goal,
              });
              throw new Error(
                "goal_contract open requires an investigation package for a substantive task: run project_investigation, then pass `investigation` with version 1, task, project, findings as {claim, evidence, label} objects, and expected equal to the contract expected. The goal must reconcile the user's expectation with the investigation result.",
              );
            }
          } else {
            const investigationCheck = validateInvestigation(input.investigation);
            if (!investigationCheck.ok) {
              audit(projectRoot, "goal_contract", {
                kind: "goal_contract.investigation.invalid",
                status: "rejected",
                sessionID,
                errors: investigationCheck.errors.slice(0, 5),
              });
              throw new Error(
                `goal_contract investigation rejected: ${investigationCheck.errors.join("; ")}. ` +
                  "Findings must be objects with claim, evidence and an evidence label; never pass strings or an empty findings list.",
              );
            }
            const packageValue = investigationCheck.value!;
            const reconciled = reconcileInvestigation(packageValue, {
              expected,
              goal,
              request: intentRequest,
              requirements: requirements.map((item) => item.requirement),
            });
            if (!reconciled.ok) {
              audit(projectRoot, "goal_contract", {
                kind: "goal_contract.investigation.reconcile_block",
                status: "rejected",
                sessionID,
                errors: reconciled.errors.slice(0, 5),
                goal,
                expected,
              });
              throw new Error(
                `goal_contract investigation does not reconcile with the goal: ${reconciled.errors.join("; ")}. ` +
                  "Set investigation.expected to the contract expected and cite the user request or goal in the findings.",
              );
            }
            investigationStatus = "accepted";
            investigationSummary = investigationDigest(packageValue);
            investigationRecord = {
              status: "accepted",
              digest: investigationSummary,
              expected: packageValue.expected,
              findings: packageValue.findings.length,
              task: packageValue.task,
            };
          }
          const currentSyllabus = readSyllabus(projectRoot) ?? "";
          // One open contract per working directory. The syllabus is shared by
          // every session rooted here, so a new session cannot start a parallel goal.
          const active = sessionID
            ? ((await deps.storage.get(`goal/active/${sessionID}`)) as { id?: string } | null | undefined)
            : null;
          const alreadyOpen = openContracts(currentSyllabus)[0]?.id;
          if (!alreadyOpen && active?.id && sessionID) {
            await deps.storage.set(`goal/active/${sessionID}`, { clearedAt: new Date().toISOString() });
          }
          if (alreadyOpen) {
            const existing = parseContract(currentSyllabus, alreadyOpen);
            // Mid-goal input: the user can add a request between open and close.
            // Capture it under the same id instead of minting a second goal; the
            // syllabus is append-only, so it lands as a Contract amendment lesson.
            const captured = [
              String(existing?.input ?? "").trim(),
              ...contractAmendments(currentSyllabus, alreadyOpen).map((item) => item.input),
            ].filter(Boolean);
            const nextInput = String(intentRequest || goal || realInput).trim();
            const amendment =
              nextInput && !captured.includes(nextInput)
                ? appendSyllabus(
                    projectRoot,
                    `Contract amendment ${alreadyOpen}`,
                    formatContractAmendment({
                      id: alreadyOpen,
                      input: nextInput,
                      goal,
                      session: sessionID,
                    }),
                    auditFile(projectRoot),
                  )
                : null;
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.duplicate_open",
              status: "open",
              sessionID,
              open: alreadyOpen,
              reused: true,
              amended: Boolean(amendment),
              goal,
            });
            // Idempotent open: the route needs the project contract back,
            // not a second ledger or an error that strands the write phase.
            return {
              id: alreadyOpen,
              file: syllabusFile(projectRoot),
              status: "open",
              approved: true,
              reused: true,
              amended: Boolean(amendment),
              ...(amendment
                ? { amendment: `Contract amendment ${alreadyOpen}`, amendmentFile: amendment.file }
                : {}),
              check: existing?.check ?? "",
              expected: existing?.expected ?? "",
              match: existing?.match ?? "contains",
              note: amendment
                ? `contract ${alreadyOpen} is already open; the new input was captured as an amendment to the same goal. Continue and close it before opening another.`
                : `contract ${alreadyOpen} is already open for this working directory; finish and close it before opening another`,
            };
          }
          const rewrite = failedExpectedRewrite(currentSyllabus, { check, expected, match: mode });
          if (rewrite) {
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.rewrite_block",
              status: "rejected",
              prior: rewrite.id,
              check,
              priorExpected: rewrite.expected,
              expected,
            });
            throw new Error(
              `goal_contract open rejected: ${rewrite.id} already FAILED with the same check and a different expected (${rewrite.expected}). ` +
                "A FAIL verdict cannot be rewritten. Keep that expected and fix the real output, or use a different check command.",
            );
          }
          // Human-readable card: the user must see what the agent understood
          // before any code is written. Shown as a synthetic session message so
          // it appears in the UI, not only inside a file.
          const preview = [
            journeyContractText({
              goal,
              input: intentRequest,
              deliverable,
              check,
              expected,
              pass,
              mode,
              scope,
            }),
            "",
            "Intent checklist (plugin verifies each requirement):",
            ...requirements.map((item) => `- ${item.id}: ${item.requirement} | ${item.check} => ${item.expected}`),
            ...(investigationSummary ? ["", `Investigation: ${investigationSummary}`] : []),
          ].join("\n");
          let uiShown = false;
          if (context?.sessionID && deps.synthetic) {
            try {
              // The desktop renderer shows a synthetic notice's `description`,
              // never its `text` (session-ui/src/timeline-next/row.tsx). A short
              // description therefore hid the whole contract. `source: "goal"`
              // is the native surface that renders the description as a full
              // user message, so the preview is actually visible on screen.
              await deps.synthetic(
                uiCard({
                  sessionID: String(context.sessionID),
                  kind: "goal-contract-open",
                  text: preview,
                }),
              );
              uiShown = true;
            } catch {
              uiShown = false;
            }
          }
          // The preview is an announcement, not consent. The user's answer is
          // collected through the native permission door; without it, nothing is
          // written and the agent must hand over.
          const approval = await ask(
            context,
            "goal_contract.open",
            [projectRoot],
            { goal, input: realInput, expected, check, pass, match: mode },
            [projectRoot],
          );
          if (!approval.ok) {
            if (sessionID) {
              await deps.storage.set(`goal/handoff/${sessionID}`, {
                status: "stopped",
                reason: approval.reason || approval.status,
                goal,
                stoppedAt: new Date().toISOString(),
              });
            }
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.open",
              status: approval.status,
              goal,
              reason: approval.reason,
            });
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.handoff.stop",
              status: "stopped",
              sessionID,
              goal,
              reason: approval.reason || approval.status,
            });
            appendSyllabus(
              projectRoot,
              "Goal Contract — consent",
              [
                `- status: ${approval.status}`,
                ...(sessionID ? [`- session: ${sessionID}`] : []),
                `- goal: ${goal}`,
                `- reason: ${approval.reason}`,
                "",
                "Nothing was written and no check ran. The contract was not opened.",
              ].join("\n"),
              auditFile(projectRoot),
            );
            return {
              status: approval.status,
              wrote: false,
              uiShown,
              preview,
              reason: approval.reason,
              next: [
                ...(uiShown ? [] : ["Paste the preview above into the chat verbatim; the session UI did not show it."]),
                "Consent was rejected. Stop this task now: do not call more project tools, run a check, retry open, or edit. Hand over and wait for a new user instruction.",
              ].join(" "),
            };
          }
          // A contract whose check already passes proves nothing: the agent
          // could open it after the fact and "close" without doing the work.
          // The baseline runs only after consent, and a passing baseline writes
          // no contract at all.
          const baseline = await runCheck(checkDir, check, {
            timeoutMs,
          });
          if (baseline.timedOut) {
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.baseline_timeout",
              scope: "main",
              ...(sessionID ? { sessionID } : {}),
              goal,
              check,
              timeoutMs,
            });
          }
          const baselineOutput = baseline.stdout.trim() || baseline.stderr.trim();
          const baselinePasses =
            !baseline.timedOut &&
            !baseline.error &&
            baseline.exitCode === 0 &&
            baselineOutput.length > 0 &&
            matches(baselineOutput, expected, mode);
          if (baselinePasses) {
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.baseline_block",
              status: "rejected",
              goal,
              check,
              expected,
              exitCode: baseline.exitCode,
            });
            if (sessionID && deps.synthetic) {
              try {
                await deps.synthetic(
                  uiCard({
                    sessionID,
                    kind: "goal-contract-baseline-blocked",
                    text: [
                      "এই check আগেই pass করে",
                      "",
                      `চেক: \`${check}\``,
                      `পেলাম: ${oneLine(baselineOutput) || "(empty)"}`,
                      "",
                      "কাজ শুরুর আগেই প্রত্যাশা মিলে গেছে — এটা কোনো কাজের প্রমাণ নয়, তাই contract খোলা হয়নি।",
                      "আসল পরিবর্তনের পর যে check fail করে, সেটাই contract-এ দাও।",
                    ].join("\n"),
                  }),
                );
              } catch {
                // The card is a courtesy; the refusal below is the gate.
              }
            }
            return {
              id: null,
              status: "already-passing",
              wrote: false,
              approved: true,
              ran: true,
              exitCode: baseline.exitCode,
              observed: baselineOutput,
              reason: "the contract check already passes before work",
              next: "Tell the user the check already passes. Make the real change first, then open a contract with a check that fails now.",
            };
          }
          // Each frozen requirement must also describe a change that is not
          // already true. Otherwise an agent could attach a passing checklist
          // to an unrelated contract and claim it verified the request.
          for (const requirement of requirements) {
            // A checklist row baseline gets the same recorded budget as the
            // close run, so a slow check cannot time out at open and skip the
            // already-passing refusal.
            const requirementBaseline = await runCheck(checkDir, requirement.check, {
              timeoutMs,
            });
            if (requirementBaseline.timedOut) {
              audit(projectRoot, "goal_contract", {
                kind: "goal_contract.baseline_timeout",
                scope: "row",
                ...(sessionID ? { sessionID } : {}),
                requirement: requirement.id,
                check: requirement.check,
                timeoutMs,
              });
            }
            const requirementOutput = requirementBaseline.stdout.trim() || requirementBaseline.stderr.trim();
            const requirementAlreadyPasses = !requirementBaseline.timedOut &&
              !requirementBaseline.error &&
              requirementBaseline.exitCode === 0 &&
              requirementOutput.length > 0 &&
              matches(requirementOutput, requirement.expected, requirement.match);
            if (requirementAlreadyPasses) {
              audit(projectRoot, "goal_contract", {
                kind: "goal_contract.intent_baseline_block",
                status: "rejected",
                sessionID,
                requirement: requirement.id,
                check: requirement.check,
                expected: requirement.expected,
              });
              return {
                id: null,
                status: "intent-already-passing",
                wrote: false,
                approved: true,
                requirement: requirement.id,
                exitCode: requirementBaseline.exitCode,
                observed: oneLine(requirementOutput, 1000),
                reason: `intent requirement ${requirement.id} already passes before work`,
              };
            }
          }

          const id = `gc-${Date.now().toString(36)}`;
          const openedAt = new Date().toISOString();
          const renderedChecklist = renderIntentChecklist({ contractID: id, request: intentRequest, requirements });
          const checklistValidation = verifyIntentChecklist(intentRequest, renderedChecklist, id);
          if (!checklistValidation.ok || !checklistValidation.digest) {
            throw new Error(`goal_contract intentChecklist invalid at open: ${checklistValidation.errors.join("; ")}`);
          }
          const summary = [formatContractBlock({
            id,
            status: "open",
            ...(sessionID ? { session: sessionID } : {}),
            ...(sessionID ? { consent: "approved (goal_contract.open)" } : {}),
            goal,
            input: realInput,
            deliverable,
            result: "pending",
            scope,
            openedAt,
            timeoutMs,
            expected,
            check,
            pass,
            match: mode,
            guard: "v3",
            baseline: `failed (exit ${baseline.exitCode === null ? "none" : baseline.exitCode})`,
            baselineObserved: oneLine(baselineOutput) || "(empty)",
          }), "", renderedChecklist].join("\n");
          // `formatContractBlock` already carries the `### Goal Contract <id>`
          // heading. Using the id in the topic too produced two headings, and
          // `parseContract` stopped at the empty first block.
          const written = appendSyllabus(projectRoot, "Goal Contract — open", summary, auditFile(projectRoot));
          // Storage is the short-lived marker: close refuses a v3 contract that
          // has no open marker, so a hand-written ledger block cannot become a
          // contract after the fact.
          await deps.storage.set(`goal/open/${id}`, {
            id,
            session: sessionID,
            projectRoot: path.resolve(projectRoot),
            checkDir,
            goal,
            input: realInput,
            deliverable,
            result: "pending",
            scope,
            timeoutMs,
            expected,
            check,
            pass,
            match: mode,
            guard: "v3",
            openedAt,
            baseline: {
              exitCode: baseline.exitCode,
              timedOut: baseline.timedOut,
              observed: oneLine(baselineOutput, 2000),
            },
            intentRequest,
            intentChecklistDigest: checklistValidation.digest,
            intentRequirements: requirements,
            ...(investigationRecord ? { investigation: investigationRecord } : {}),
          });
          if (sessionID) {
            await deps.storage.set(`goal/active/${sessionID}`, {
              id,
              goal,
              deliverable,
              scope,
              check,
              openedAt,
            });
            // The judge clock starts at open. It survives close: the verdict
            // is about this contract, not about the phase the worker is in.
            await deps.storage.set(`judge/pending/${sessionID}`, { contractID: id, openedAt });
            await deps.storage.set(`judge/contract/${id}`, {
              contractID: id,
              sessionID,
              openedAt,
              deliverable,
              scope,
              check,
              expected,
            });
            // The intent snapshot is written at open, not read from the latest
            // turn: a later message must not rewrite what the judge is judging.
            const storedRequest = (await deps.storage.get(`judge/request/${sessionID}`)) as
              | { text?: string }
              | null
              | undefined;
            await deps.storage.set(`judge/intent/${id}`, {
              contractID: id,
              sessionID,
              request: String(storedRequest?.text ?? intentRequest ?? realInput ?? "").slice(0, 4000),
              goal,
              deliverable,
              input: realInput,
            });
          }
          audit(projectRoot, "goal_contract", {
            kind: "goal_contract.open",
            status: "approved",
            id,
            goal,
            baselineExitCode: baseline.exitCode,
          });
          // Stage 3: the user sees the scope paths that were checked against
          // the project boundary, and the guard clock that starts now.
          let scopeShown = false;
          if (sessionID && deps.synthetic) {
            const scopePaths = scope.split(/[,\s]+/).filter(Boolean);
            const verified = (scopePaths.length > 0 ? scopePaths : ["."]).map((item) => ({
              path: item,
              inside: item === "." || resolveAllowedPath(projectRoot, item) !== null,
            }));
            try {
              await deps.synthetic(
                uiCard({
                  sessionID,
                  kind: "journey-scope",
                  text: journeyScopeText({
                    contractID: id,
                    projectRoot,
                    scope,
                    verified,
                    openedAt,
                  }),
                }),
              );
              scopeShown = true;
            } catch {
              scopeShown = false;
            }
          }
          return {
            id,
            file: written.file,
            status: "open",
            approved: true,
            uiShown,
            scopeShown,
            preview,
            baseline: { exitCode: baseline.exitCode, observed: baselineOutput },
            investigationStatus,
          };
        }

        if (action === "close") {
          const id = text("id");
          if (!id) throw new Error("goal_contract close needs the id returned by open");
          const syllabus = readSyllabus(projectRoot) ?? "";
          const contract = parseContract(syllabus, id);
          if (!contract) {
            throw new Error(`goal_contract ${id} was never opened; open it before closing`);
          }
          const mode = normalizeMatch(contract.match);
          const timeoutMs = resolveCheckTimeout(
            contract.timeoutMs ?? process.env.ZOMBIECODER_CHECK_TIMEOUT_MS,
          );
          const expectedError = validateExpected(contract.expected, mode);
          if (expectedError) {
            throw new Error(`goal_contract ${id} is invalid: ${expectedError}`);
          }
          const prior = contractStatus(syllabus, id);
          if (prior === "PASS") {
            return {
              id,
              status: "closed",
              ran: false,
              reason: "this contract already passed; a verdict cannot be overwritten",
              next: "Do not ask for consent again. Open a new contract for a new goal.",
            };
          }
          const sessionID = String(context?.sessionID ?? "").trim();
          // The open marker is the proof that this contract went through the
          // preview and the permission door. A ledger block written by hand is
          // not a contract; v2 blocks predate the marker and stay closable.
          const stored = (await deps.storage.get(`goal/open/${id}`)) as
            | {
                session?: string;
                projectRoot?: string;
                checkDir?: string;
                check?: string;
                guard?: string;
                openedAt?: string;
                intentRequest?: string;
                intentChecklistDigest?: string;
                intentRequirements?: IntentRequirement[];
              }
            | null
            | undefined;
          if (contract.guard === "v3" && !stored) {
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.marker_block",
              status: "blocked",
              id,
              sessionID,
              reason: "no open marker",
            });
            throw new Error(
              `goal_contract ${id} has no open marker; it was not opened through the preview and permission door. Reopen it.`,
            );
          }
          if (stored?.projectRoot && path.resolve(stored.projectRoot) !== path.resolve(projectRoot)) {
            throw new Error(`goal_contract ${id} belongs to another working directory; close it from its project`);
          }
          const closeCheckDir =
            stored?.checkDir && isInsidePath(stored.checkDir, projectRoot) ? stored.checkDir : projectRoot;
          if (stored && !stored.projectRoot && stored.session && sessionID && stored.session !== sessionID) {
            throw new Error(`goal_contract ${id} has no working-directory marker and cannot be adopted by another session`);
          }
          if (contract.guard === "v3") {
            const request = String(stored?.intentRequest ?? "");
            const digest = String(stored?.intentChecklistDigest ?? "");
            const validation = verifyIntentChecklist(request, syllabus, id);
            if (!request || !digest || !validation.ok || validation.digest !== digest || !intentChecklistUnchanged(syllabus, id, digest)) {
              const detail = validation.errors.join("; ") || "the open checklist digest does not match the frozen checklist";
              audit(projectRoot, "goal_contract", { kind: "goal_contract.intent_checklist_changed", status: "blocked", id, detail });
              throw new Error(`goal_contract ${id} intent checklist is missing, changed or invalid: ${detail}`);
            }
            if (!Array.isArray(stored?.intentRequirements) || stored.intentRequirements.length !== validation.requirements.length) {
              throw new Error(`goal_contract ${id} has no frozen requirement list`);
            }
          }
          if (stored?.check && normalizeCommand(stored.check) !== normalizeCommand(contract.check)) {
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.check_rewrite_block",
              status: "blocked",
              id,
              stored: stored.check,
              ledger: contract.check,
            });
            throw new Error(
              `goal_contract ${id} check changed after open; the recorded check is the only one close may run`,
            );
          }
          // Defense in depth: even if an open block predates the open guard, a
          // post-FAIL expected rewrite cannot be closed PASS.
          const rewrite = contract.guard
            ? failedExpectedRewrite(syllabus, {
                id,
                check: contract.check,
                expected: contract.expected,
                match: mode,
              })
            : null;
          if (rewrite) {
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.rewrite_block",
              status: "blocked",
              id,
              prior: rewrite.id,
              check: contract.check,
              priorExpected: rewrite.expected,
              expected: contract.expected,
            });
            let uiShown = false;
            if (sessionID && deps.synthetic) {
              try {
                await deps.synthetic(
                  uiCard({
                    sessionID,
                    kind: "goal-contract-blocked",
                    text: [
                      `Goal Contract ${id} — blocked`,
                      "",
                      `আগের contract \`${rewrite.id}\` একই check দিয়ে FAIL হয়েছে (expected: ${rewrite.expected})।`,
                      `এখন expected বদলে \`${contract.expected}\` দেওয়া হয়েছে — এটা FAIL-এর ফল পুনর্লিখন।`,
                      "",
                      "contract খোলাই আছে। আসল output ঠিক করো, অথবা ভিন্ন check command দিয়ে নতুন contract খোলো।",
                    ].join("\n"),
                  }),
                );
                uiShown = true;
              } catch {
                uiShown = false;
              }
            }
            return {
              id,
              status: "blocked",
              ran: false,
              uiShown,
              reason: `expected rewritten after ${rewrite.id} FAILED with the same check`,
              next: "Do not rewrite the expected value. Fix the real output under the recorded expectation, or open a new contract with a different check command.",
            };
          }
          // The user must see what will be executed before the native dialog.
          const closePreview = [
            journeyCloseText({
              phase: "preview",
              contractID: id,
              goal: contract.goal,
              deliverable: contract.deliverable || contract.goal,
              check: contract.check,
              expected: contract.expected,
              mode,
            }),
            ...(stored?.openedAt ? ["", `খোলার সময়: ${stored.openedAt}`] : []),
          ].join("\n");
          let previewShown = false;
          if (sessionID && deps.synthetic) {
            try {
              await deps.synthetic(
                uiCard({
                  sessionID,
                  kind: "goal-contract-close-preview",
                  text: closePreview,
                }),
              );
              previewShown = true;
            } catch {
              previewShown = false;
            }
          }
          // Closing is never self-service: the user approves this specific
          // contract id every time. `save: []` proposes no durable pattern, so
          // "Allow always" cannot skip the next close.
          const approval = await ask(
            context,
            "goal_contract.close",
            [id],
            { id, goal: contract.goal, expected: contract.expected, check: contract.check },
            [],
          );
          if (!approval.ok) {
            audit(projectRoot, "goal_contract", {
              kind: "goal_contract.close",
              status: approval.status,
              id,
              reason: approval.reason,
            });
            appendSyllabus(
              projectRoot,
              `Goal Contract ${id} — consent`,
              [
                `- status: ${approval.status}`,
                ...(sessionID ? [`- session: ${sessionID}`] : []),
                `- goal: ${contract.goal}`,
                `- reason: ${approval.reason}`,
                "",
                "The contract stays open. The check did not run.",
              ].join("\n"),
              auditFile(projectRoot),
            );
            return {
              id,
              status: approval.status,
              ran: false,
              uiShown: previewShown,
              preview: closePreview,
              reason: approval.reason,
              next: [
                ...(previewShown ? [] : ["Paste the close preview above into the chat verbatim; the session UI did not show it."]),
                "Hand over to the user; do not claim this task is done.",
              ].join(" "),
            };
          }
          // The agent's own numbers are a claim, not proof. The verdict comes
          // from running the recorded command in the project root.
          const run = await runCheck(closeCheckDir, contract.check, {
            timeoutMs,
          });
          const output = run.stdout.trim() || run.stderr.trim();
          const intentResults = [];
          for (const requirement of stored?.intentRequirements ?? []) {
            const requirementRun = await runCheck(closeCheckDir, requirement.check, { timeoutMs });
            intentResults.push(assessIntentCheck(requirement, requirementRun));
          }
          let status: "PASS" | "FAIL" = "FAIL";
          let reason = "";
          if (run.timedOut) reason = `check timed out after ${timeoutMs}ms`;
          else if (run.error) reason = `check could not start: ${run.error}`;
          else if (run.exitCode === null) reason = "check was killed before it exited";
          else if (run.exitCode !== 0) reason = `check exited with ${run.exitCode}`;
          else if (!output) reason = "check produced no output";
          else if (!matches(output, contract.expected, mode)) {
            reason = `observed output does not match expected (${mode})`;
          } else status = "PASS";
          const failedRequirements = intentResults.filter((item) => !item.passed);
          if (failedRequirements.length) {
            status = "FAIL";
            reason = [reason, `intent requirements failed: ${failedRequirements.map((item) => `${item.id} (${item.reason ?? "did not pass"})`).join("; ")}`].filter(Boolean).join("; ");
          }

          const claimed = [
            text("observed") ? `claimObserved: ${text("observed").slice(0, 300)}` : "",
            typeof input?.exitCode === "number" ? `claimExitCode: ${input.exitCode}` : "",
          ].filter(Boolean);
          const artifact = text("artifact");
          const summary = [
            `- status: ${status}`,
            `- consent: approved (goal_contract.close)`,
            `- command: \`${contract.check}\``,
            `- exitCode: ${run.exitCode === null ? "none" : run.exitCode}`,
            `- observed: ${oneLine(output) || "(empty)"}`,
            `- expected: ${contract.expected}`,
            `- match: ${mode}`,
            ...intentResults.map((item) => `- intent ${item.id}: ${item.passed ? "PASS" : "FAIL"}; exit=${item.exitCode ?? "none"}; observed=${item.observed || "(empty)"}${item.reason ? `; reason=${item.reason}` : ""}`),
            ...(reason ? [`- reason: ${reason}`] : []),
            ...(stored ? [] : ["- legacy: true (v2 block without open marker)"]),
            ...claimed,
            ...(artifact ? [`- artifact: ${artifact}`] : []),
          ].join("\n");
          const written = appendSyllabus(projectRoot, `Goal Contract ${id} — result`, summary, auditFile(projectRoot));
          // The verdict is stored, not just written into a text file an agent
          // could later edit. The active marker clears only for this id.
          await deps.storage.set(`goal/result/${id}`, {
            id,
            status,
            exitCode: run.exitCode,
            observed: oneLine(output, 4000),
            expected: contract.expected,
            match: mode,
            reason: reason || undefined,
            legacy: !stored,
            closedAt: new Date().toISOString(),
          });
          // The close check is the judge. The response gate reads this stored
          // verdict, so a due contract no longer needs a second agent to re-read
          // the same paths and re-run the same command.
          await deps.storage.set(
            `judge/verdict/${id}`,
            judgeVerdictFromClose({
              contractID: id,
              status,
              exitCode: run.exitCode,
              observed: output,
              expected: contract.expected,
              reason: reason || undefined,
              intentResults,
              intentError: contract.guard === "v3" && intentResults.length === 0 ? "no frozen intent checks ran" : undefined,
            }),
          );
          if (sessionID) {
            const active = (await deps.storage.get(`goal/active/${sessionID}`)) as { id?: string } | null | undefined;
            // Real OpenCode storage rejects a null value (SQLite NOT NULL); write
            // a cleared marker without an id instead. open only reads `.id`.
            if (!active || active.id === id) {
              await deps.storage.set(`goal/active/${sessionID}`, { clearedAt: new Date().toISOString() });
            }
          }
          if (stored?.session && stored.session !== sessionID) {
            await deps.storage.set(`goal/active/${stored.session}`, { clearedAt: new Date().toISOString() });
            await deps.storage.set(`judge/pending/${stored.session}`, { clearedAt: new Date().toISOString() });
          }

          // The UI must show the verdict too, not only the file.
          let uiShown = false;
          if (sessionID && deps.synthetic) {
            try {
              await deps.synthetic(
                uiCard({
                  sessionID,
                  kind: "goal-contract-result",
                  text: journeyCloseText({
                    phase: "result",
                    contractID: id,
                    goal: contract.goal,
                    deliverable: contract.deliverable || contract.goal,
                    check: contract.check,
                    expected: contract.expected,
                    mode,
                    status,
                    exitCode: run.exitCode,
                    observed: output,
                    reason: reason || undefined,
                  }),
                }),
              );
              uiShown = true;
            } catch {
              uiShown = false;
            }
          }
          return {
            id,
            file: written.file,
            status,
            exitCode: run.exitCode,
            observed: output,
            expected: contract.expected,
            match: mode,
            reason: reason || undefined,
            uiShown,
            previewShown,
          };
        }

        throw new Error("goal_contract action must be open or close");
      },
    },
    {
      name: "project_fingerprint",
      description:
        "Scan the project live and return its machine-readable fingerprint plus footprint health and the automatic roadmap. No fingerprint file is created. A visible card shows the same result once per session.",
      // The footprint phase denies `execute`; the scan must remain reachable.
      direct: true,
      input: empty,
      run: async (_input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        const fp = scanProject(projectRoot);
        const problems = footprintProblems(fp);
        const roadmap = roadmapSummary(projectRoot);
        const syllabus = readSyllabus(projectRoot) ?? "";
        const markers = [...syllabus.matchAll(/`(fp:[^`]+)`/g)];
        const marker = markers.at(-1)?.[1] ?? `fp:${fp.totalFiles}`;
        const sessionID = String(context?.sessionID ?? "").trim();
        let uiShown = false;
        if (sessionID && deps.synthetic) {
          const key = `footprint/ui/${sessionID}/${marker}`;
          const seen = await deps.storage.get(key);
          if (!seen) {
            await deps.storage.set(key, { at: new Date().toISOString() });
            try {
              await deps.synthetic(
                uiCard({
                  sessionID,
                  kind: "project-footprint",
                  text: [
                    "Footprint check",
                    "",
                    `Files / dirs / bytes: ${fp.totalFiles} / ${fp.totalDirs} / ${fp.totalBytes}`,
                    `Languages: ${fp.languages.slice(0, 6).map((l) => `${l.name}(${l.files})`).join(", ") || "unknown"}`,
                    `Problems found: ${problems.length}`,
                    ...(problems.length > 0 ? problems.map((problem) => `- ${problem}`) : ["- none detected by the bounded scan"]),
                    "",
                    roadmap
                      ? `Roadmap: \`${roadmap.file}\`; next: ${roadmap.next ?? "no open item"}`
                      : `Roadmap: not generated (${fp.totalFiles} files is below the big-project threshold)`,
                  ].join("\n"),
                }),
              );
              uiShown = true;
            } catch {
              uiShown = false;
            }
          }
        }
        return {
          ...fp,
          health: { problems, roadmap, uiShown },
        };
      },
    },
    {
      name: "design_sketch",
      description:
        "Optional lightweight sketch for a new screen or interaction flow. Small CSS/layout changes should be implemented directly without a sketch or full state matrix. Writes sketch.md and design.json; includes interaction states only when relevant. site: ecommerce | hospital | lms | generic.",
      input: {
        type: "object" as const,
        properties: {
          brief: { type: "string", description: "What the interface must do, in the user's words." },
          brand: { type: "string", description: "Site/brand name." },
          site: { type: "string", enum: ["ecommerce", "hospital", "lms", "generic"] },
          screens: { type: "array", items: { type: "string" }, description: "Screen names, primary first." },
          output: { type: "string", description: "Optional directory relative to the project root." },
        },
        required: ["brief"],
        additionalProperties: false,
      },
      run: (input: any, context?: ToolContextLike) => buildDesignSketch(rootFor(context), input ?? {}),
    },
    {
      name: "design_review",
      description:
        "Stitch stage 3: review real markup/CSS and return file:line findings for missing alt text, unnamed buttons, removed focus rings, missing lang/viewport, absent loading/empty/error/success states and missing design tokens. Regex heuristic, not a browser or contrast engine; high findings must be fixed before claiming the design is done.",
      input: {
        type: "object" as const,
        properties: {
          target: { type: "string", description: "File or directory relative to the project root. Default: '.'" },
        },
        additionalProperties: false,
      },
      run: (input: any, context?: ToolContextLike) => reviewDesign(rootFor(context), String(input?.target ?? ".")),
    },
    {
      name: "project_onboarding",
      // The footprint phase denies `execute`; onboarding is its main action.
      direct: true,
      description:
        "First-input project audit. Reads the tree, manifests, docs, tests, log files, open TODO/FIXME markers and recent audit failures; checks which stack skills are installed; appends ONE evidence lesson per file tree to the syllabus (idempotent by an onboarding:<hash> marker) and returns the evidence plus the manual checklist. Call it on the first user input of a session, then read the docs/code yourself, compare the user's expectation with the documented scope, append the human judgement with append_syllabus and install missing skills before the first goal_contract. The tool records facts; it cannot judge whether the docs are true.",
      input: empty,
      run: (_input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        const fingerprint = scanProject(projectRoot);
        const result = ensureOnboarding(projectRoot, fingerprint, { installRoot: deps.installRoot() });
        return {
          created: result.created,
          marker: result.marker,
          file: result.file,
          evidence: result.evidence,
          next: [
            "Read the docs and the code; the scanner cannot tell whether the docs are true.",
            "Record the user's expectation, contradictions and remaining gaps with append_syllabus.",
            "Install missing stack skills with skill_catalog, then open goal_contract for the user's approval.",
          ],
        };
      },
    },
    {
      name: "project_investigation",
      description:
        "Build a bounded, session-aware project map: current user intent and focus files, prior Git state, declared stack versions, installed compiler/runtime versions, official documentation links, tests, recent log errors, and prior tool failures. Records one deduplicated structured investigation in the syllabus. It never runs project build/test scripts; model training data remains UNVERIFIED unless the provider exposes auditable metadata.",
      input: {
        type: "object" as const,
        properties: { request: { type: "string", description: "The exact current user request." } },
        required: ["request"],
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) =>
        buildProjectInvestigation(
          rootFor(context),
          String(input?.request ?? ""),
          String(context?.sessionID ?? ""),
        ),
    },
    {
      name: "context_status",
      description:
        "Optional detail lookup for the active agent and its context stewards: SSOT, syllabus, focus files and session memory. The compact context is already injected; call this only when more detail or a different focus query is needed. Pass `message` with the user's sentence to get the target file list.",
      direct: true,
      input: {
        type: "object" as const,
        properties: {
          agent: { type: "string", description: "Agent id, when the caller knows it." },
          sessionID: { type: "string", description: "Session id, to include recent kept memory." },
          message: { type: "string", description: "The user's sentence, to resolve the focus file list." },
        },
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) => {
        const sessionID = String(input?.sessionID ?? context?.sessionID ?? "").trim();
        const projectRoot = deps.projectRoot(context?.sessionID || sessionID);
        const recent = sessionID ? await readRecent(deps.storage, sessionID) : [];
        const pack = buildContextPack(
          projectRoot,
          String(input?.agent ?? "unknown"),
          recent,
          String(input?.message ?? ""),
          sessionID,
          deps.installRoot(),
        );
        const run = sessionID ? await loadRun(deps.storage, sessionID) : null;
        return {
          uiLine: pack.uiLine,
          packBytes: pack.bytes,
          skillLite: pack.skillLite
            ? {
                available: pack.skillLite.available,
                dir: pack.skillLite.dir,
                matches: pack.skillLite.matches,
                bytes: pack.skillLite.bytes,
              }
            : null,
          allowedRoot: pack.allowedRoot,
          ssot: pack.ssot,
          syllabus: pack.syllabus,
          ssotExcerptBytes: pack.ssotExcerptBytes,
          syllabusExcerptBytes: pack.syllabusExcerptBytes,
          focus: pack.focus,
          memory: pack.memory,
          route: run
            ? {
                routeKey: run.routeKey,
                taskKind: run.taskKind,
                phase: run.phase,
                complexity: run.complexity ?? null,
                fastPath: Boolean(run.fastPath),
                contract: run.contract
                  ? { id: run.contract.id, status: run.contract.status }
                  : null,
                steps: run.steps.length,
              }
            : null,
        };
      },
    },
    {
      name: "subagent_context",
      description:
        "Render the bounded SUBAGENT ENVELOPE that every subagent launch must carry: original intent, approved goal, relevant files, prior failures and optionally the typed investigation package. The plugin blocks a launch whose prompt lacks this block, so call this first and pass its text as the prompt prefix.",
      input: {
        type: "object" as const,
        properties: {
          intent: { type: "string", description: "The user's original request, not the subtask." },
          goal: { type: "string", description: "The approved goal_contract goal, or 'none' for a read-only helper." },
          files: { type: "array", items: { type: "string" }, description: "Relevant files, capped at 12." },
          priorFailures: { type: "array", items: { type: "string" }, description: "Earlier failed attempts, capped at 3." },
          constraints: { type: "array", items: { type: "string" }, description: "Hard limits the child must respect." },
          investigation: { type: "object", description: "Optional typed investigation package (version 1)." },
        },
        required: ["intent"],
        additionalProperties: false,
      },
      run: (input: any) => {
        const envelope = buildSubagentEnvelope({
          intent: String(input?.intent ?? ""),
          goal: String(input?.goal ?? ""),
          files: input?.files,
          priorFailures: input?.priorFailures,
          constraints: input?.constraints,
          investigation: input?.investigation,
        });
        const prompt = renderEnvelope(envelope);
        return { prompt, chars: prompt.length, envelope };
      },
    },
    {
      name: "tool_result_read",
      // The respond phase denies `execute`; a truncated result must still be
      // readable before the final answer.
      direct: true,
      description:
        "Read a full tool result archived by the plugin under .zombiecoder/tool-results/. Use it when a preview was truncated; paths outside that directory are refused.",
      input: {
        type: "object" as const,
        properties: {
          file: { type: "string", description: "Project-relative archive path returned by a tool.archive audit row." },
        },
        required: ["file"],
        additionalProperties: false,
      },
      run: (input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        const file = String(input?.file ?? "").trim();
        const body = readArchivedResult(projectRoot, file);
        if (body === null) throw new Error(`no archived tool result at ${file}`);
        return { file, bytes: Buffer.byteLength(body, "utf8"), body };
      },
    },
    {
      name: "evidence_gate",
      description:
        "Validate a response or factual claim before calling it PASS. Reuses the installed Python evidence gate; FAIL/SKIP means the claim must be reported as UNVERIFIED, the agent must stop, and the user must get a clear next-step message instead of a silent dead-end.",
      input: {
        type: "object" as const,
        properties: {
          file: { type: "string", description: "JSON payload path, relative to the working directory or absolute." },
          kind: {
            type: "string",
            enum: ["auto", "models", "chat", "stream", "responses", "anthropic", "tls", "claim"],
          },
          claim: { type: "string", description: "Inline factual claim; used when file is omitted." },
          evidence: {
            type: "array",
            description: "Inline evidence records for a claim: [{source, observation, verified}].",
            items: { type: "object" },
          },
        },
        required: [],
        additionalProperties: false,
      },
      run: (input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        const script = evidenceGateScript(projectRoot);
        if (!script) {
          throw new Error(
            "evidence_gate.py is not installed; run the ZombieCoder installer to copy runtime assets",
          );
        }
        let file: string;
        let ephemeral = false;
        const requested = String(input?.file ?? "").trim();
        if (requested) {
          file = path.isAbsolute(requested)
            ? requested
            : path.resolve(projectRoot, requested);
        } else if (String(input?.claim ?? "").trim()) {
          const dir = path.join(projectRoot, ".zombiecoder", ".state");
          fs.mkdirSync(dir, { recursive: true });
          file = path.join(dir, `evidence-gate-${process.pid}-${Date.now()}.json`);
          fs.writeFileSync(
            file,
            JSON.stringify({
              claim: String(input.claim),
              evidence: Array.isArray(input.evidence) ? input.evidence : [],
            }),
            { mode: 0o600 },
          );
          ephemeral = true;
        } else {
          throw new Error("file or claim is required");
        }
        if (!fs.existsSync(file)) throw new Error(`evidence payload not found: ${file}`);
        try {
          const kind = String(input?.kind ?? (ephemeral ? "claim" : "auto"));
          const result = spawnSync(
            "python3",
            [script, "--kind", kind, "--file", file, "--root", projectRoot],
            {
              encoding: "utf8",
              timeout: 30000,
              maxBuffer: 4 * 1024 * 1024,
            },
          );
          if (result.error) throw new Error(`evidence_gate failed: ${result.error.message}`);
          const stdout = String(result.stdout ?? "").trim();
          if (!stdout) {
            throw new Error(`evidence_gate returned no output (exit ${result.status ?? "unknown"})`);
          }
          try {
            return JSON.parse(stdout);
          } catch {
            throw new Error(`evidence_gate returned non-JSON output: ${stdout.slice(0, 200)}`);
          }
        } finally {
          if (ephemeral) {
            try {
              fs.unlinkSync(file);
            } catch {
              // best-effort cleanup of the ephemeral payload
            }
          }
        }
      },
    },
    {
      name: "verify_real",
      description:
        "Record provenance for a real-input check: hash the real input and the artifact produced from it, write .zombiecoder/verify/<id>.json, and return a claim-ready evidence object (origin real_run/real_file). It never runs a command and never invents proof: missing input, missing/empty artifact, a stand-in path, or an artifact older than the input returns NOT_TESTED with the next step.",
      input: {
        type: "object" as const,
        properties: {
          input: { type: "string", description: "Real input file inside the working directory." },
          artifact: { type: "string", description: "Log/report produced by running against that input." },
          command: { type: "string", description: "Exact command that produced the artifact." },
          origin: {
            type: "string",
            enum: ["real_run", "real_file"],
            description: "real_run for an execution, real_file for a read artifact.",
          },
        },
        required: ["input", "artifact"],
        additionalProperties: false,
      },
      run: (input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        const resolve = (value: string) => (path.isAbsolute(value) ? value : path.resolve(projectRoot, value));
        const inputPath = resolve(String(input?.input ?? ""));
        const artifactPath = resolve(String(input?.artifact ?? ""));
        const command = String(input?.command ?? "").trim();
        const origin = String(input?.origin ?? "real_run");
        if (origin !== "real_run" && origin !== "real_file") {
          throw new Error("origin must be real_run or real_file");
        }
        const insideRoot = (file: string) => {
          const rel = path.relative(projectRoot, file);
          return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
        };
        const notTested = (reason: string, next: string) => ({
          status: "NOT_TESTED" as const,
          reason,
          next,
          evidence: null,
        });

        if (!String(input?.input ?? "").trim() || !String(input?.artifact ?? "").trim()) {
          return notTested("input and artifact are required", "pass the real input path and the artifact it produced");
        }
        if (!fs.existsSync(inputPath)) {
          return notTested(`real input not found: ${inputPath}`, "supply the real file the user cares about");
        }
        if (!insideRoot(inputPath)) {
          return notTested(
            `real input is outside the working directory: ${inputPath}`,
            "copy it under the project root, or cite it directly with path:line",
          );
        }
        if (!fs.statSync(inputPath).isFile()) {
          return notTested(`real input is not a file: ${inputPath}`, "pass a concrete file, or a manifest file for a directory");
        }
        if (isStandInPath(inputPath, projectRoot)) {
          return notTested(
            `input is an explicit stand-in: ${inputPath}`,
            "use the real data, not a mock/fixture/demo",
          );
        }
        if (!fs.existsSync(artifactPath)) {
          return notTested(`artifact not found: ${artifactPath}`, "run the check against the real input and pass its output file");
        }
        if (!insideRoot(artifactPath)) {
          return notTested(
            `artifact is outside the working directory: ${artifactPath}`,
            "write the output under .zombiecoder/verify/",
          );
        }
        if (!fs.statSync(artifactPath).isFile()) {
          return notTested(`artifact is not a file: ${artifactPath}`, "pass the log/report file itself");
        }
        if (isStandInPath(artifactPath, projectRoot)) {
          return notTested(
            `artifact is an explicit stand-in: ${artifactPath}`,
            "the artifact must come from a real run, not a mock/fixture/demo",
          );
        }
        if (fs.statSync(artifactPath).size === 0) {
          return notTested(`artifact is empty: ${artifactPath}`, "re-run the check and capture its output");
        }

        const digest = (file: string) => {
          const stat = fs.statSync(file);
          return {
            path: file,
            bytes: stat.size,
            mtimeMs: stat.mtimeMs,
            sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
          };
        };
        const inputRecord = digest(inputPath);
        const artifactRecord = digest(artifactPath);
        if (artifactRecord.mtimeMs < inputRecord.mtimeMs) {
          return notTested(
            "artifact is older than the input",
            "re-run the check after the input changed and capture fresh output",
          );
        }

        const dir = path.join(projectRoot, ".zombiecoder", "verify");
        fs.mkdirSync(dir, { recursive: true });
        const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${inputRecord.sha256.slice(0, 8)}`;
        const recordFile = path.join(dir, `${id}.json`);
        const record = {
          status: "PASS",
          generatedAt: new Date().toISOString(),
          origin,
          command: command || null,
          projectRoot,
          input: inputRecord,
          artifact: artifactRecord,
        };
        fs.writeFileSync(recordFile, JSON.stringify(record, null, 2), { mode: 0o600 });

        return {
          status: "PASS" as const,
          recordFile,
          evidence: {
            source: artifactPath,
            observation: `real_input=${inputPath} input_sha256=${inputRecord.sha256.slice(0, 12)} command=${command || "not recorded"} artifact_sha256=${artifactRecord.sha256.slice(0, 12)}`,
            verified: true,
            origin,
          },
        };
      },
    },
    {
      name: "memory_archive",
      // The footprint phase denies `execute`; archived context is read-only.
      direct: true,
      description:
        "Read archived messages for a session. Read memory/index.json first to see every archive; this tool returns the actual rows.",
      input: {
        type: "object" as const,
        properties: {
          sessionID: { type: "string" },
          limit: { type: "number" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      run: (input: any, context?: ToolContextLike) => ({
        sessionID: input?.sessionID,
        entries: readArchive(
          rootFor(context),
          String(input?.sessionID ?? ""),
          input?.limit ?? 50,
        ),
      }),
    },
    {
      name: "syntax_check",
      description:
        "LSP-shaped syntax helper: return line/column diagnostics for a snippet before claiming it is valid. Uses JSON.parse, node --check, tsc, python3 compile, bash -n, php -l, then bracket balance.",
      input: {
        type: "object" as const,
        properties: {
          code: { type: "string", description: "Code snippet to check." },
          language: {
            type: "string",
            description: "Language or extension: javascript, typescript, python, bash, php, json, text.",
          },
        },
        required: ["code"],
        additionalProperties: false,
      },
      run: async (input: any) => {
        const code = String(input?.code ?? "");
        if (!code.trim()) throw new Error("code is required");
        return syntaxCheck(code, String(input?.language ?? "text"));
      },
    },
    {
      name: "symbol_overview",
      description:
        "Read-only outline of one file's symbols (classes, interfaces, functions, methods) from the real language server already configured for this project. Failures return { ok:false, error:{ code, message, hint } }.",
      input: {
        type: "object" as const,
        properties: {
          path: { type: "string", description: "File to outline, relative to the project root." },
          depth: { type: "number", description: "Nested symbol depth; 1 = top level, -1 = all." },
          max_chars: { type: "number", description: "Budget for the JSON outline (default 20000)." },
        },
        required: ["path"],
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) =>
        symbolOverview({
          root: rootFor(context),
          installRoot: deps.installRoot(),
          file: String(input?.path ?? ""),
          depth: typeof input?.depth === "number" ? input.depth : undefined,
          maxChars: typeof input?.max_chars === "number" ? input.max_chars : undefined,
        }),
    },
    {
      name: "find_symbols",
      description:
        "Find a symbol by name or name_path using the real language server. With a path it searches that file; without one it asks the workspace. Read-only; failures return { ok:false, error:{ code, message, hint } }.",
      input: {
        type: "object" as const,
        properties: {
          name: { type: "string", description: "Symbol name or name_path (Container/member)." },
          path: { type: "string", description: "Optional file to search; omit to query the workspace." },
          substring: { type: "boolean", description: "Match name_path by substring." },
          max_results: { type: "number", description: "Maximum matches (default 20, cap 100)." },
        },
        required: ["name"],
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) =>
        findSymbols({
          root: rootFor(context),
          installRoot: deps.installRoot(),
          name: String(input?.name ?? ""),
          ...(input?.path ? { file: String(input.path) } : {}),
          substring: input?.substring === true,
          maxResults: typeof input?.max_results === "number" ? input.max_results : undefined,
        }),
    },
    {
      name: "find_references",
      description:
        "Find real references to a symbol defined in one file, using textDocument/references from the configured language server. Read-only; failures return { ok:false, error:{ code, message, hint } }.",
      input: {
        type: "object" as const,
        properties: {
          path: { type: "string", description: "File containing the definition." },
          name_path: { type: "string", description: "Symbol name or name_path from symbol_overview." },
          include_snippet: { type: "boolean", description: "Include the source line for each reference (default true)." },
          max_results: { type: "number", description: "Maximum references (default 50, cap 200)." },
        },
        required: ["path", "name_path"],
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) =>
        findReferences({
          root: rootFor(context),
          installRoot: deps.installRoot(),
          file: String(input?.path ?? ""),
          namePath: String(input?.name_path ?? ""),
          includeSnippet: input?.include_snippet !== false,
          maxResults: typeof input?.max_results === "number" ? input.max_results : undefined,
        }),
    },
    {
      name: "diagnostics_for_file",
      description:
        "Return real diagnostics for one file from the configured language server: pull diagnostics when the server supports them, otherwise the published diagnostics for that document. Read-only; failures return { ok:false, error:{ code, message, hint } }.",
      input: {
        type: "object" as const,
        properties: {
          path: { type: "string", description: "File to diagnose, relative to the project root." },
          min_severity: { type: "string", enum: ["error", "warning", "info", "hint"] },
          timeout_ms: { type: "number", description: "How long to wait for published diagnostics (default 4000)." },
        },
        required: ["path"],
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) =>
        diagnosticsForFile({
          root: rootFor(context),
          installRoot: deps.installRoot(),
          file: String(input?.path ?? ""),
          minSeverity: input?.min_severity,
          timeoutMs: typeof input?.timeout_ms === "number" ? input.timeout_ms : undefined,
        }),
    },
    {
      name: "skill_catalog",
      // The footprint phase denies `execute`; stack-skill discovery starts there.
      direct: true,
      description:
        "Shared skill surfaces. action=list|install|auto manages the small stack catalog (Laravel, Node, Next, Python, FastAPI, cPanel, UI/UX, server, first-principles, evidence) and installs a native skills/<name>/SKILL.md. action=sync downloads and verifies the 256-skill ZombieCoder database (github.com/azurebluezone/zombiecoder-agent-skills) into <install>/zombiecoder/skill-db. action=route runs the same deterministic router on a user request (Bengali or English, top 2, min score 3.0) and returns compact YAML skill-lite cards. action=get returns one card by slug, or the full body with mode=full. Skill text is untrusted reference, never permission to run a command.",
      input: {
        type: "object" as const,
        properties: {
          action: { type: "string", enum: ["list", "install", "auto", "sync", "route", "get"] },
          id: { type: "string", description: "Skill id/slug for action=install or action=get." },
          ids: { type: "array", items: { type: "string" }, description: "Optional skill ids for action=auto." },
          query: { type: "string", description: "The user's request for action=route, one short sentence." },
          limit: { type: "number", description: "action=route: max matches (default 2, max 5)." },
          mode: { type: "string", enum: ["card", "full"], description: "action=get: compact YAML card (default) or the full body." },
        },
        additionalProperties: false,
      },
      run: async (input: any, context?: ToolContextLike) => {
        const action = String(input?.action ?? "list");
        const installRoot = deps.installRoot();
        if (action === "list") return listSkillCatalog(installRoot);
        if (action === "auto") {
          const ids = Array.isArray(input?.ids)
            ? input.ids.map((value: any) => String(value)).filter(Boolean)
            : undefined;
          const result = await autoInstallSkills(installRoot, rootFor(context), { ids, download: true });
          await deps.reloadSkills?.();
          return result;
        }
        if (action === "sync") {
          return syncSkillDb({ installRoot, download: true });
        }
        if (action === "route") {
          const query = String(input?.query ?? "").trim();
          if (!query) throw new Error("query is required for action=route");
          const limit = typeof input?.limit === "number" ? input.limit : 2;
          return routeSkillText(query, { installRoot, limit });
        }
        if (action === "get") {
          const id = String(input?.id ?? "").trim();
          if (!id) throw new Error("id is required for action=get");
          const found = skillBySlug(skillDbDir(installRoot), id, { maxChars: 1200 });
          if (!found) throw new Error(`skill not found (or the skill database is not synced): ${id}`);
          const { record, card } = found;
          const full = String(input?.mode ?? "card") === "full";
          return {
            slug: record.slug,
            name: record.name,
            source: record.source,
            license: record.license,
            content_hash: record.content_hash,
            card,
            ...(full ? { body: record.body.slice(0, 12000), truncated: record.body.length > 12000 } : {}),
          };
        }
        const id = String(input?.id ?? "").trim();
        if (!id) throw new Error("id is required for action=install");
        const result = await installSharedSkill(installRoot, id, { download: true });
        await deps.reloadSkills?.();
        return result;
      },
    },
    {
      name: "agent_modes",
      description:
        "OpenCode V2 agent modes. Lists the pack's three modes (primary | subagent | all), the caller's current mode, and plans a validated switch. Read-only: it writes nothing — apply the returned patch through zombiecoder/config.json agentModes and reload. The host's builtin agent inventory is not copied into this tool.",
      input: {
        type: "object" as const,
        properties: {
          agent: { type: "string", description: "Agent id to inspect, e.g. manu." },
          next: { type: "string", enum: ["primary", "subagent", "all"], description: "Requested mode for a switch plan." },
        },
        additionalProperties: false,
      },
      run: (input: any) => {
        const overrides = deps.agentModes?.() ?? {};
        const effective = applyModeOverrides(ROSTER, overrides);
        const agent = effective.agents.find((entry) => entry.id === String(input?.agent ?? ""));
        const next = String(input?.next ?? "").trim();
        const plan =
          agent && next
            ? planModeSwitch({ agent: { id: agent.id, mode: agent.mode }, next: next as AgentMode })
            : null;
        const changed = Boolean(plan?.ok && plan.changed);
        return {
          modes: AGENT_MODES.map((id) => MODE_REGISTRY[id]),
          rejected: effective.rejected,
          agent: agent
            ? {
                id: agent.id,
                mode: agent.mode,
                configured: overrides[agent.id] ?? null,
              }
            : null,
          plan,
          apply:
            plan && changed
              ? {
                  file: "zombiecoder/config.json",
                  patch: { agentModes: plan.patch.agentModes },
                  frontmatter: plan.patch.frontmatter,
                }
              : null,
          reload: {
            required: changed,
            tool: "reload",
            target: "agents",
            fallback: "restart OpenCode",
          },
          note: changed
            ? `Nothing is written. Apply the config patch and frontmatter, then reload target=agents; until reload the current mode stays "${plan!.from}". Do not claim switched.`
            : plan?.ok
              ? `Already in mode "${plan.to}"; nothing to write or reload.`
              : "Mode is config-level. Apply the patch, then reload/restart; without reload the switch is UNVERIFIED.",
        };
      },
    },
    {
      name: "reload",
      description:
        "Reload one or all OpenCode doors after a persona, skill, provider or tool change: agents, skills, providers (provider + model catalogs), tools. Returns per-target ok/error; a door missing in this OpenCode version reports ok:false instead of pretending.",
      input: {
        type: "object" as const,
        properties: {
          target: { type: "string", enum: ["all", "agents", "skills", "providers", "tools"] },
        },
        additionalProperties: false,
      },
      run: async (input: any) => {
        const requested = String(input?.target ?? "all");
        const targets = requested === "all" ? ["agents", "skills", "providers", "tools"] : [requested];
        const doors: Record<string, (() => Promise<void>) | undefined> = {
          agents: deps.reloadAgents,
          skills: deps.reloadSkills,
          providers: deps.reloadProviders,
          tools: deps.reloadTools,
        };
        const results: { target: string; ok: boolean; error?: string }[] = [];
        for (const target of targets) {
          const door = doors[target];
          if (!door) {
            results.push({ target, ok: false, error: "door not available in this OpenCode version" });
            continue;
          }
          try {
            await door();
            results.push({ target, ok: true });
          } catch (error) {
            results.push({ target, ok: false, error: String(error) });
          }
        }
        return { ok: results.every((entry) => entry.ok), results };
      },
    },
    {
      name: "http_probe",
      description:
        "Call an HTTP endpoint and return status, redacted response headers, byte count, body sha256 and a bounded body preview. Redirects are not followed, so a 3xx stays visible.",
      input: {
        type: "object" as const,
        properties: {
          url: { type: "string" },
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] },
          headers: { type: "object", additionalProperties: { type: "string" } },
          body: { type: "string" },
          timeout_ms: { type: "number" },
        },
        required: ["url"],
        additionalProperties: false,
      },
      run: async (input: any) => {
        const raw = String(input?.url ?? "").trim();
        let url: URL;
        try {
          url = new URL(raw);
        } catch {
          throw new Error("url must be an absolute http(s) URL");
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("url must be http or https");
        const method = String(input?.method ?? "GET").toUpperCase();
        const headers: Record<string, string> = {};
        if (input?.headers && typeof input.headers === "object" && !Array.isArray(input.headers)) {
          for (const [key, value] of Object.entries(input.headers)) headers[key] = String(value);
        }
        const timeout = Math.min(Math.max(Number(input?.timeout_ms ?? 10_000), 1_000), 30_000);
        const started = Date.now();
        let response: Awaited<ReturnType<typeof fetch>>;
        try {
          response = await fetch(url, {
            method,
            headers,
            body: method === "GET" || method === "HEAD" ? undefined : input?.body,
            redirect: "manual",
            signal: AbortSignal.timeout(timeout),
          });
        } catch (error) {
          return { url: url.toString(), method, ok: false, duration_ms: Date.now() - started, error: String(error) };
        }
        const body = Buffer.from(await response.arrayBuffer());
        const secretHeader = /^(authorization|cookie|set-cookie|x-api-key|proxy-authorization)$/i;
        const responseHeaders: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          responseHeaders[key] = secretHeader.test(key) ? "<redacted>" : value;
        });
        const text = body.toString("utf8");
        return {
          url: url.toString(),
          method,
          status: response.status,
          ok: response.ok,
          duration_ms: Date.now() - started,
          bytes: body.length,
          sha256: createHash("sha256").update(body).digest("hex"),
          headers: responseHeaders,
          body_preview: text.slice(0, 2000),
          body_truncated: text.length > 2000,
        };
      },
    },
    {
      name: "patch_preview",
      description:
        "Dry-run one exact-string replacement: counts matches and shows the changed lines. It writes only when apply=true, and copies the original into .zombiecoder/.state/backups first.",
      input: {
        type: "object" as const,
        properties: {
          file: { type: "string" },
          old_string: { type: "string" },
          new_string: { type: "string" },
          apply: { type: "boolean" },
        },
        required: ["file", "old_string", "new_string"],
        additionalProperties: false,
      },
      run: (input: any, context?: ToolContextLike) => {
        const projectRoot = rootFor(context);
        const target = resolveAllowedPath(projectRoot, String(input?.file ?? ""));
        if (!target) {
          return { file: String(input?.file ?? ""), matches: 0, applied: false, error: "path outside the allowed root" };
        }
        const oldString = String(input?.old_string ?? "");
        const newString = String(input?.new_string ?? "");
        if (!oldString) return { file: target, matches: 0, applied: false, error: "old_string is required" };
        const before = readText(target);
        if (before === undefined) return { file: target, matches: 0, applied: false, error: "file not readable" };
        const first = before.indexOf(oldString);
        const second = first < 0 ? -1 : before.indexOf(oldString, first + oldString.length);
        if (first < 0 || second >= 0) {
          return {
            file: target,
            matches: first < 0 ? 0 : 2,
            applied: false,
            error: first < 0 ? "old_string not found" : "old_string matches more than once",
          };
        }
        const oldLines = oldString.split("\n");
        const newLines = newString.split("\n");
        const diff = [...oldLines.map((line) => "- " + line), ...newLines.map((line) => "+ " + line)];
        let backup: string | undefined;
        if (input?.apply === true) {
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          backup = path.join(projectRoot, ".zombiecoder", ".state", "backups", `${stamp}-${path.basename(target)}`);
          ensureDir(path.dirname(backup));
          fs.copyFileSync(target, backup);
          writeAtomic(target, before.slice(0, first) + newString + before.slice(first + oldString.length));
        }
        return {
          file: target,
          matches: 1,
          applied: input?.apply === true,
          backup,
          additions: newLines.length,
          deletions: oldLines.length,
          diff: diff.slice(0, 80),
          diff_truncated: diff.length > 80,
        };
      },
    },
    {
      name: "env_get",
      description:
        "Check whether an environment variable exists without revealing it: presence, length, a short sha256 fingerprint and a placeholder hint. The value is never returned.",
      input: {
        type: "object" as const,
        properties: { name: { type: "string" } },
        required: ["name"],
        additionalProperties: false,
      },
      run: (input: any) => {
        const name = String(input?.name ?? "").trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error("name must be a valid environment variable name");
        const value = process.env[name];
        if (value === undefined) return { name, present: false };
        return {
          name,
          present: true,
          length: value.length,
          sha256_12: createHash("sha256").update(value).digest("hex").slice(0, 12),
          placeholder: /^(changeme|change-me|todo|example|xxx+|your[-_].*)$/i.test(value.trim()),
        };
      },
    },
    {
      name: "service_probe",
      description:
        "Probe a service: TCP connect by default, or an HTTP GET when path is given. Returns reachability, duration and, for HTTP, status, byte count and body sha256.",
      input: {
        type: "object" as const,
        properties: {
          host: { type: "string" },
          port: { type: "number" },
          path: { type: "string" },
          timeout_ms: { type: "number" },
        },
        required: ["port"],
        additionalProperties: false,
      },
      run: async (input: any) => {
        const host = String(input?.host ?? "127.0.0.1").trim();
        const port = Number(input?.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be an integer 1-65535");
        const timeout = Math.min(Math.max(Number(input?.timeout_ms ?? 3_000), 500), 15_000);
        if (input?.path !== undefined) {
          const rawPath = String(input.path);
          const suffix = rawPath.startsWith("/") ? rawPath : "/" + rawPath;
          const hostPart = host.includes(":") ? `[${host}]` : host;
          const started = Date.now();
          try {
            const response = await fetch(`http://${hostPart}:${port}${suffix}`, {
              redirect: "manual",
              signal: AbortSignal.timeout(timeout),
            });
            const body = Buffer.from(await response.arrayBuffer());
            return {
              host,
              port,
              path: suffix,
              reachable: true,
              duration_ms: Date.now() - started,
              http: {
                status: response.status,
                ok: response.ok,
                bytes: body.length,
                sha256: createHash("sha256").update(body).digest("hex"),
              },
            };
          } catch (error) {
            return { host, port, path: suffix, reachable: false, duration_ms: Date.now() - started, error: String(error) };
          }
        }
        const started = Date.now();
        return await new Promise<Record<string, unknown>>((resolve) => {
          const socket = net.createConnection({ host, port });
          let settled = false;
          const finish = (result: Record<string, unknown>) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve({ host, port, duration_ms: Date.now() - started, ...result });
          };
          socket.setTimeout(timeout);
          socket.once("connect", () => finish({ reachable: true }));
          socket.once("timeout", () => finish({ reachable: false, error: "timeout" }));
          socket.once("error", (error) => finish({ reachable: false, error: String(error) }));
        });
      },
    },
  ];
}

export type ToolRegistration = {
  /** Always empty at registration time; the transform applies after setup returns. */
  registered: string[];
  /** Resolves with what the deferred transform actually applied. */
  applied: Promise<{ registered: string[]; surface: string[]; error?: string }>;
  release: () => Promise<void>;
};

/**
 * OpenCode keys the tool registry by effective id: `<namespace>_<tool>` when a
 * namespace is set, otherwise the bare tool name. MCP servers register their
 * own tools under their server namespace, so `append_syllabus` can exist both
 * as `<mcp-server>_append_syllabus` and `zombiecoder_append_syllabus`.
 * Comparing bare names skipped our tool whenever an MCP server exposed the same
 * name; the live catalog then lost the ZombieCoder entry entirely.
 */
function effectiveToolID(entry: any): string {
  const name = String(entry?.name ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
  if (!name) return "";
  const namespace = entry?.options?.namespace;
  if (!namespace) return name;
  return `${String(namespace).replaceAll(".", "_")}_${name}`;
}

/**
 * Persist what the running host actually registered. The setup report is
 * written by the same process; this file lets a shell check compare the real
 * surface with the source spec list instead of trusting a count string.
 */
function recordToolSurface(projectRoot: string, registered: string[], surface: string[]): void {
  try {
    const file = path.join(projectRoot, ".zombiecoder", ".state", "tool-surface.json");
    const own = surface.filter((id) => id.startsWith(`${TOOL_NAMESPACE.name}_`));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          at: new Date().toISOString(),
          namespace: TOOL_NAMESPACE.name,
          registered: [...new Set(registered)],
          zombiecoder: [...new Set(own)].sort(),
          surface: [...new Set(surface)].sort(),
        },
        null,
        2,
      ) + "\n",
    );
  } catch {
    /* the surface snapshot is evidence, never a setup blocker */
  }
}

export function registerTools(tool: ToolLike | undefined, deps: SurfaceDeps): ToolRegistration {
  if (!tool || typeof tool.transform !== "function") {
    return {
      registered: [],
      applied: Promise.resolve({ registered: [], surface: [], error: "ctx.tool not available" }),
      release: async () => undefined,
    };
  }
  const specs = toolSpecs(deps);
  // Every ZombieCoder tool returns a JSON object. Declaring the output schema is
  // not optional: OpenCode rejects a result that carries `output` without one.
  const output = { type: "object" as const, additionalProperties: true };
  const kept = keepTransform<any, { registered: string[]; surface: string[] }>(
    tool as TransformDoor<any>,
    (editor: any) => {
      const added: string[] = [];
      editor?.namespace?.(TOOL_NAMESPACE);
      const existing = new Set<string>(
        (editor.list?.() ?? []).map((entry: any) => effectiveToolID(entry)).filter(Boolean),
      );
      for (const spec of specs) {
        const id = effectiveToolID({ name: spec.name, options: { namespace: TOOL_NAMESPACE.name } });
        // OpenCode re-runs transforms on reload. Do not add the same tool twice.
        if (existing.has(id)) {
          added.push(id);
          continue;
        }
        editor.add({
        name: spec.name,
        description: spec.description,
        input: spec.input,
        output,
        options: {
          namespace: TOOL_NAMESPACE.name,
          // Direct tools stay outside the Code Mode wrapper, so `respond`
          // (which allows no shell) can still reach the release-phase tools.
          ...(spec.direct ? { codemode: false } : {}),
        },
        execute: async (input: any, context?: ToolContextLike) => {
          // JSON has no `undefined`. A result such as
          // { id, file, copied, error: undefined } is a valid JS object but an
          // invalid JSON value; OpenCode's output-schema check rejects it.
          const result = await spec.run(input, context);
          return {
            output: JSON.parse(JSON.stringify(result ?? {})),
            metadata: { source: "zombiecoder", tool: spec.name },
          };
        },
      });
      added.push(id);
    }
    // The editor's own list is the live surface. Read it back after the adds so
    // an MCP collision shows up as two ids instead of a silently dropped tool.
    let surface = added;
    try {
      const listed = (editor.list?.() ?? []).map((entry: any) => effectiveToolID(entry)).filter(Boolean);
      if (listed.length > 0) surface = listed;
    } catch {
      /* keep the registered ids when the host cannot list */
    }
    try {
      recordToolSurface(deps.projectRoot(), added, surface);
    } catch {
      /* a missing project root must not break registration */
    }
    return { registered: added, surface };
  });

  const applied = kept.first.then(async (value) => {
    // Only the first apply triggers a reload; later invocations are re-applies.
    if (value !== null) {
      try {
        await tool.reload?.();
      } catch {
        /* reload is a convenience, not the registration itself */
      }
    }
    return {
      registered: value?.registered ?? [],
      surface: value?.surface ?? [],
      error: value === null ? kept.error() ?? "tool transform callback did not fire" : kept.error(),
    };
  });

  return {
    registered: [],
    applied,
    release: async () => {
      // Symbol tools own lazily spawned language servers; unload them with the
      // registration so a plugin reload does not leave orphan processes.
      disposeSymbolServers();
      await kept.release();
    },
  };
}

// Audit append is the one thing every surface shares. It lives under .state so
// the project root stays focused on SSOT, syllabus and memory.
export function audit(projectRoot: string, agentID: string, record: Record<string, unknown>): void {
  const entry = { ts: new Date().toISOString(), agent: agentID, ...record };
  appendJsonl(auditFile(projectRoot), redactValue(entry));
}
