// Scope guard for project mutations under an approved goal contract.

const MUTATING_TOOL_NAMES = new Set([
  "edit",
  "write",
  "patch",
  "multiedit",
  "apply_patch",
  "shell",
  "bash",
  "command",
  "execute",
  "design_sketch",
  "patch_preview",
]);

function canonicalName(tool: string): string {
  return String(tool ?? "")
    .trim()
    .toLowerCase()
    .replace(/^zombiecoder[._:/-]/, "");
}

function normalizePath(value: string): string {
  return String(value ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

/** Split a contract scope into normalized path prefixes. `.` means no bound. */
export function parseScope(scope: string): string[] {
  return String(scope ?? "")
    .split(/[;,]/)
    .flatMap((chunk) => {
      const trimmed = chunk.trim();
      return trimmed.startsWith("/") && /\s/.test(trimmed) ? [trimmed] : trimmed.split(/\s+/);
    })
    .map((entry) => normalizePath(entry))
    .filter((entry) => entry.length > 0 && entry !== ".");
}

/** A mutating tool must target a path inside one of the contract prefixes. */
export function mutationInScope(scope: string, tool: string, target: string, base = ""): boolean {
  if (!MUTATING_TOOL_NAMES.has(canonicalName(tool))) return true;
  const entries = parseScope(scope);
  if (entries.length === 0) return true;
  const basePath = normalizePath(base);
  const anchored = (value: string) => {
    const normalized = normalizePath(value);
    if (!normalized || !basePath) return normalized;
    if (normalized === basePath || normalized.startsWith(`${basePath}/`)) return normalized;
    if (String(value).trim().startsWith("/")) return normalized;
    return normalizePath(`${basePath}/${normalized}`);
  };
  const normalized = anchored(target);
  if (!normalized) return false;
  return entries.some((entry) => {
    const bound = anchored(entry);
    return normalized === bound || normalized.startsWith(`${bound}/`);
  });
}
