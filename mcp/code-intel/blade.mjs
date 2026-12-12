/**
 * Convention-aware Blade parsing for code-intel Phase 4.
 *
 * Blade is a template language, not executable PHP. This parser is read-only
 * and syntactic: it records the view name, the views it extends/includes, and
 * the route/config/env names it references, each with a line number. It never
 * evaluates a template and never stores template text.
 */

import { lineAt } from "./php.mjs";

export const BLADE_PARSER_VERSION = "1";

const VIEW_DIRECTIVES = [
  "extends",
  "include",
  "includeIf",
  "includeWhen",
  "includeUnless",
  "each",
  "component",
  "livewire",
];

/** Convert `resources/views/a/b.blade.php` to the Laravel view name `a.b`. */
export function bladeViewName(rel) {
  const normalized = String(rel ?? "").replace(/\\/g, "/");
  const marker = "resources/views/";
  const at = normalized.indexOf(marker);
  const tail = at === -1 ? normalized : normalized.slice(at + marker.length);
  return tail.replace(/\.blade\.php$/i, "").split("/").join(".");
}

/** Convert a Laravel view name to its repository-relative Blade path. */
export function bladeViewPath(name) {
  const clean = String(name ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!clean) return null;
  return `resources/views/${clean.split(".").join("/")}.blade.php`;
}

export function parseBlade(rel, source) {
  const text = String(source ?? "");
  const viewName = bladeViewName(rel);
  const nodes = [
    {
      type: "view",
      name: viewName,
      name_path: viewName,
      line: 1,
      end_line: 1,
      extra: { exported: true, kind: "view", blade: true },
    },
  ];
  const includes = [];
  const routeRefs = [];
  const urlRefs = [];
  const configs = [];
  const envs = [];

  const collect = (pattern, target, key) => {
    pattern.lastIndex = 0;
    let match;
    const seen = new Set();
    while ((match = pattern.exec(text)) !== null) {
      const value = match[2].trim();
      if (!value) continue;
      const line = lineAt(text, match.index);
      const id = `${value}:${line}`;
      if (seen.has(id)) continue;
      seen.add(id);
      target.push({ [key]: value, line });
    }
  };

  for (const directive of VIEW_DIRECTIVES) {
    collect(
      new RegExp(`@${directive}\\s*\\(\\s*(['"])([^'"]+)\\1`, "g"),
      includes,
      "name",
    );
  }
  collect(/\broute\s*\(\s*(['"])([^'"]+)\1/g, routeRefs, "name");
  collect(/\burl\s*\(\s*(['"])([^'"]+)\1/g, urlRefs, "path");
  collect(/\bconfig\s*\(\s*(['"])([^'"]+)\1/g, configs, "key");
  collect(/\benv\s*\(\s*(['"])([^'"]+)\1/g, envs, "name");

  return {
    nodes,
    imports: [],
    importMap: new Map(),
    references: [],
    routes: [],
    relations: [],
    localClasses: new Set(),
    includes,
    routeRefs,
    urlRefs,
    configs,
    envs,
    parser: "blade",
    error: null,
  };
}
