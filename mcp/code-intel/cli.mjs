#!/usr/bin/env node
/**
 * code-intel CLI (Phase 3).
 *
 * The CLI is the first query surface from the build plan; the MCP server wraps
 * the same functions. Every command prints JSON so another agent or a shell can
 * consume the evidence without re-parsing prose.
 */

import {
  CodeIntelError,
  callGraphProject,
  flowProject,
  impactSymbol,
  indexProject,
  mapProject,
  staleProject,
  statusProject,
  toErrorPayload,
  whereSymbol,
} from "./indexer.mjs";
import { writeReport } from "./report.mjs";

const HELP = `code-intel CLI

Usage:
  node cli.mjs <command> [options]

Commands:
  index                 Build or refresh the graph
  where <symbol>        Definition file:line plus references
  impact <symbol>       Reverse-edge blast radius
  map                   File map (or --domain for a context map)
  flow [route]          Laravel route -> middleware -> controller -> model -> table -> view
  callgraph <symbol>    Focused call graph
  stale                 Files changed since the last index
  status                Index metadata and counts
  report                Write a static HTML report

Options:
  --root <path>         Project root (default: ZOMBIECODER_PROJECT_ROOT or cwd)
  --force               Reparse every file (index)
  --domain <name>       Context-map filter (map)
  --depth <n>           Depth limit (impact/callgraph)
  --limit <n>           Result limit (where/impact/graph report)
  --max-nodes <n>       Diagram node limit
  --max-edges <n>       Diagram edge limit
  --out <path>          HTML output path (report; default .zombiecoder/code-intel/report.html)
  --title <text>        HTML report title
  --strict              Refuse to answer from a stale graph (queries only)
  --help                Show this help

Exit code 0 on success, 1 on a code-intel error, 3 on --strict with a stale graph. Output is JSON.
`;

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  const valueFlags = new Set([
    "root",
    "domain",
    "depth",
    "limit",
    "max-nodes",
    "max-edges",
    "out",
    "title",
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg === "--force") {
      flags.force = true;
      continue;
    }
    if (arg === "--strict") {
      flags.strict = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (valueFlags.has(key)) {
        const value = argv[index + 1];
        if (value === undefined || value.startsWith("--")) {
          throw new CodeIntelError("BAD_ARGUMENT", `--${key} needs a value`);
        }
        flags[key] = value;
        index += 1;
        continue;
      }
      throw new CodeIntelError("BAD_ARGUMENT", `unknown option --${key}`);
    }
    positional.push(arg);
  }
  return { flags, positional };
}

function numberFlag(flags, key, fallback) {
  if (flags[key] === undefined) return fallback;
  const value = Number(flags[key]);
  if (!Number.isFinite(value)) {
    throw new CodeIntelError("BAD_ARGUMENT", `--${key} must be a number`);
  }
  return value;
}

function requireArgument(positional, name) {
  const value = positional[1];
  if (!value) throw new CodeIntelError("ARGUMENT_REQUIRED", `${name} requires a symbol`);
  return value;
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  if (flags.help || positional.length === 0) {
    process.stdout.write(HELP);
    return;
  }
  const command = positional[0];
  const root = flags.root;
  let result;

  switch (command) {
    case "index":
      result = indexProject({ root, force: Boolean(flags.force) });
      break;
    case "where":
      result = whereSymbol(root, requireArgument(positional, "where"), {
        limit: numberFlag(flags, "limit", 200),
      });
      break;
    case "impact":
      result = impactSymbol(root, requireArgument(positional, "impact"), {
        depth: numberFlag(flags, "depth", 1),
        limit: numberFlag(flags, "limit", 500),
      });
      break;
    case "map":
      result = mapProject(root, {
        domain: flags.domain ?? "",
        maxNodes: numberFlag(flags, "max-nodes", 80),
        maxEdges: numberFlag(flags, "max-edges", 200),
      });
      break;
    case "flow":
      result = flowProject(root, {
        route: positional[1] ?? "",
        maxNodes: numberFlag(flags, "max-nodes", 120),
        maxEdges: numberFlag(flags, "max-edges", 300),
      });
      break;
    case "callgraph":
      result = callGraphProject(root, {
        symbol: requireArgument(positional, "callgraph"),
        depth: numberFlag(flags, "depth", 2),
        maxNodes: numberFlag(flags, "max-nodes", 80),
        maxEdges: numberFlag(flags, "max-edges", 200),
      });
      break;
    case "stale":
      result = staleProject(root);
      break;
    case "status":
      result = statusProject(root);
      break;
    case "report":
      result = writeReport(root, flags.out ?? ".zombiecoder/code-intel/report.html", {
        limit: numberFlag(flags, "limit", 800),
        title: flags.title,
      });
      break;
    default:
      throw new CodeIntelError(
        "UNKNOWN_COMMAND",
        `unknown command ${JSON.stringify(command)}`,
        "Run with --help for the command list.",
      );
  }

  const staleInfo = result?.stale;
  const isStale =
    staleInfo === true ||
    (staleInfo !== null && typeof staleInfo === "object" && staleInfo.stale === true);
  if (isStale) {
    const warning =
      (staleInfo !== null &&
        typeof staleInfo === "object" &&
        typeof staleInfo.warning === "string" &&
        staleInfo.warning) ||
      "Graph is stale: run index before trusting this answer.";
    if (flags.strict) {
      throw new CodeIntelError(
        "STALE_INDEX",
        warning,
        "Run `index` first, or drop --strict.",
      );
    }
    process.stderr.write(`WARN ${warning}\n`);
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

main().catch((error) => {
  if (error instanceof CodeIntelError) {
    process.stderr.write(`${JSON.stringify(toErrorPayload(error), null, 2)}\n`);
  } else {
    process.stderr.write(`${JSON.stringify({ ok: false, error: String(error?.message ?? error) }, null, 2)}\n`);
  }
  process.exitCode = error instanceof CodeIntelError && error.code === "STALE_INDEX" ? 3 : 1;
});
