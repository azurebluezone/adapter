/**
 * Convention-aware PHP and Laravel parsing for code-intel Phase 2.
 *
 * This module is deliberately dependency-free and read-only. It understands
 * the shapes a Laravel project uses every day:
 * - namespaces, classes, interfaces, traits and methods;
 * - `use` imports and PSR-4 class-to-file resolution from composer.json;
 * - `Route::get/post/...`, `Route::resource`, `Route::prefix(...)->group(...)`;
 * - route middleware chains such as `->middleware(['web', 'auth'])`;
 * - `$table`, `view(...)`, `config(...)`, `env(...)` and `route(...)` usages;
 * - Eloquent relationship calls such as `$this->hasMany(Post::class)`.
 *
 * Precision is syntactic plus convention. It does not evaluate PHP, resolve
 * dependency injection, or follow inheritance beyond the declared file.
 */

import fs from "node:fs";
import path from "node:path";

export const PHP_PARSER_VERSION = "3";

const RELATION_KINDS = new Set([
  "hasMany",
  "hasOne",
  "belongsTo",
  "belongsToMany",
  "morphMany",
  "morphOne",
  "morphToMany",
  "morphTo",
]);

const BUILTIN_TYPES = new Set([
  "self",
  "static",
  "parent",
  "array",
  "bool",
  "boolean",
  "int",
  "integer",
  "float",
  "string",
  "void",
  "mixed",
  "object",
  "iterable",
  "callable",
  "null",
  "false",
  "true",
  "never",
]);

function trimLeadingBackslash(name) {
  return String(name ?? "").replace(/^\\+/, "");
}

export function shortName(fqn) {
  const name = trimLeadingBackslash(fqn);
  const index = name.lastIndexOf("\\");
  return index === -1 ? name : name.slice(index + 1);
}

export function detectPhpProject(root) {
  const out = { frameworks: [], psr4: [], hasComposer: false };
  let composer = null;
  try {
    composer = JSON.parse(fs.readFileSync(path.join(root, "composer.json"), "utf8"));
  } catch {
    composer = null;
  }
  if (composer && typeof composer === "object") {
    out.hasComposer = true;
    const requires = {
      ...(typeof composer.require === "object" ? composer.require : {}),
      ...(typeof composer["require-dev"] === "object" ? composer["require-dev"] : {}),
    };
    if (requires["laravel/framework"] || fs.existsSync(path.join(root, "artisan"))) {
      out.frameworks.push("laravel");
    }
    if (requires["symfony/framework-bundle"]) out.frameworks.push("symfony");
    const maps = [
      composer.autoload && composer.autoload["psr-4"],
      composer["autoload-dev"] && composer["autoload-dev"]["psr-4"],
    ];
    for (const map of maps) {
      if (!map || typeof map !== "object") continue;
      for (const [rawPrefix, value] of Object.entries(map)) {
        const prefix = rawPrefix.endsWith("\\") ? rawPrefix : `${rawPrefix}\\`;
        for (const dir of Array.isArray(value) ? value : [value]) {
          if (typeof dir !== "string") continue;
          out.psr4.push({ prefix, dir: dir.replace(/^\.?\//, "").replace(/\/+$/, "") });
        }
      }
    }
  }
  if (out.psr4.length === 0 && fs.existsSync(path.join(root, "app", "Http", "Controllers"))) {
    if (!out.frameworks.includes("laravel")) out.frameworks.push("laravel");
    out.psr4.push({ prefix: "App\\", dir: "app" });
  }
  out.psr4.sort((a, b) => b.prefix.length - a.prefix.length || a.prefix.localeCompare(b.prefix));
  out.frameworks.sort();
  return out;
}

export function resolveClassPath(root, psr4, fqn) {
  const name = trimLeadingBackslash(fqn);
  if (!name) return null;
  for (const entry of psr4) {
    if (!name.startsWith(entry.prefix)) continue;
    const rest = name.slice(entry.prefix.length).split("\\").join("/");
    const candidate = path.join(root, entry.dir, `${rest}.php`);
    try {
      if (fs.statSync(candidate).isFile()) {
        return path.relative(root, candidate).split(path.sep).join("/");
      }
    } catch {
      // try the next PSR-4 prefix
    }
  }
  return null;
}

/**
 * Mask PHP comments, and optionally string bodies, while preserving newlines
 * so every remaining offset still maps to the original line number.
 */
export function maskPhp(source, { strings = false } = {}) {
  const out = [];
  const text = String(source ?? "");
  const length = text.length;
  let index = 0;
  while (index < length) {
    const ch = text[index];
    const next = text[index + 1];
    if (ch === "/" && next === "/") {
      out.push(" ", " ");
      index += 2;
      while (index < length && text[index] !== "\n") {
        out.push(" ");
        index += 1;
      }
      continue;
    }
    if (ch === "#" && next !== "[") {
      out.push(" ");
      index += 1;
      while (index < length && text[index] !== "\n") {
        out.push(" ");
        index += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out.push(" ", " ");
      index += 2;
      while (index < length && !(text[index] === "*" && text[index + 1] === "/")) {
        out.push(text[index] === "\n" ? "\n" : " ");
        index += 1;
      }
      if (index < length) {
        out.push(" ", " ");
        index += 2;
      }
      continue;
    }
    if (ch === "<" && text.startsWith("<<<", index)) {
      const lineEnd = text.indexOf("\n", index);
      const header = lineEnd === -1 ? text.slice(index) : text.slice(index, lineEnd);
      const heredoc = /^<<<\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?$/.exec(header.trim());
      if (heredoc) {
        const close = new RegExp(`(^|\\n)[ \\t]*${heredoc[1]}\\s*;?[ \\t]*(?=\\n|$)`, "g");
        close.lastIndex = lineEnd === -1 ? length : lineEnd;
        const found = close.exec(text);
        const end = found
          ? (() => {
              const terminatorEnd = found.index + found[0].length;
              const nextLine = text.indexOf("\n", terminatorEnd);
              return nextLine === -1 ? length : nextLine + 1;
            })()
          : length;
        for (; index < end; index += 1) out.push(text[index] === "\n" ? "\n" : " ");
        continue;
      }
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out.push(quote);
      index += 1;
      while (index < length) {
        const current = text[index];
        if (current === "\\") {
          out.push(strings ? " " : current);
          index += 1;
          if (index < length) {
            out.push(strings ? " " : text[index]);
            index += 1;
          }
          continue;
        }
        if (current === quote) {
          out.push(quote);
          index += 1;
          break;
        }
        out.push(strings && current !== "\n" ? " " : current);
        index += 1;
      }
      continue;
    }
    out.push(ch);
    index += 1;
  }
  return out.join("");
}

export function lineAt(text, index) {
  let line = 1;
  const limit = Math.min(Math.max(index, 0), text.length);
  for (let i = 0; i < limit; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

function blockEnd(masked, start) {
  const open = masked.indexOf("{", start);
  if (open === -1) return -1;
  let depth = 0;
  for (let i = open; i < masked.length; i += 1) {
    if (masked[i] === "{") depth += 1;
    else if (masked[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function routeJoin(prefix, uri) {
  const joined = `${prefix ?? ""}/${uri ?? ""}`
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
  return joined.length === 0 ? "/" : joined;
}

/** Extract quoted middleware names from a `->middleware(...)` call. */
function extractMiddleware(text) {
  const out = [];
  const callRe = /->\s*middleware\s*\(\s*(\[[^\]]*\]|(['"])[^'"]*\2)\s*\)/g;
  let call;
  while ((call = callRe.exec(text)) !== null) {
    const stringRe = /(['"])([^'"]+)\1/g;
    let value;
    while ((value = stringRe.exec(call[1])) !== null) out.push(value[2]);
  }
  return out;
}

function parseRouteLevel(code, offsetLine, prefix, routes, groupMiddleware = []) {
  const masked = maskPhp(code, { strings: true });
  const groupRe =
    /->\s*group\s*\(\s*(?:function\s*\([^)]*\)(?:\s*use\s*\([^)]*\))?|fn\s*\([^)]*\)\s*=>)\s*\{/g;
  let group;
  const consumed = [];
  while ((group = groupRe.exec(code)) !== null) {
    if (consumed.some(([start, end]) => group.index >= start && group.index < end)) continue;
    const open = group.index + group[0].length - 1;
    const close = blockEnd(masked, open);
    if (close === -1) continue;
    const boundary = Math.max(
      masked.lastIndexOf(";", group.index),
      masked.lastIndexOf("{", group.index),
      masked.lastIndexOf("}", group.index),
    );
    const chainStart = boundary + 1;
    const chain = code.slice(chainStart, group.index);
    const prefixMatches = [...chain.matchAll(/\bprefix\s*\(\s*(['"])(.*?)\1\s*\)/g)];
    const groupPrefix = prefixMatches.length > 0 ? prefixMatches[prefixMatches.length - 1][2] : "";
    const groupOwnMiddleware = extractMiddleware(chain);
    const body = code.slice(open + 1, close);
    parseRouteLevel(
      body,
      offsetLine + lineAt(code, open) - 1,
      routeJoin(prefix, groupPrefix),
      routes,
      [...new Set([...groupMiddleware, ...groupOwnMiddleware])],
    );
    consumed.push([chainStart, close + 1]);
  }
  let skeleton = code;
  if (consumed.length > 0) {
    const chars = [...code];
    for (const [start, end] of consumed) {
      for (let i = start; i < end; i += 1) if (chars[i] !== "\n") chars[i] = " ";
    }
    skeleton = chars.join("");
  }
  const routeRe =
    /Route::(get|post|put|patch|delete|options|any|resource|apiResource)\s*\(\s*(['"])(.*?)\2\s*,\s*/gi;
  let route;
  while ((route = routeRe.exec(skeleton)) !== null) {
    const verb = route[1].toLowerCase();
    const uri = route[3];
    // A match that spans the opening delimiter is a concatenation, not a
    // literal. Quotes of the other kind are legal inside a PHP string and stay;
    // the Mermaid renderer sanitizes them.
    if (uri.includes(route[2])) continue;
    const actionStart = route.index + route[0].length;
    const tail = skeleton.slice(actionStart, actionStart + 400);
    let action = { kind: "unresolved" };
    let match;
    if ((match = /^\[\s*([A-Za-z_\\][A-Za-z0-9_\\\\]*)\s*::class\s*,\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\2\s*\]/.exec(tail))) {
      action = { kind: "method", class: match[1], method: match[3] };
    } else if ((match = /^([A-Za-z_\\][A-Za-z0-9_\\\\]*)\s*::class/.exec(tail))) {
      action = { kind: "class", class: match[1] };
    } else if ((match = /^(['"])([A-Za-z_\\][A-Za-z0-9_\\\\]*)@([A-Za-z_][A-Za-z0-9_]*)\1/.exec(tail))) {
      action = { kind: "method", class: match[2], method: match[3] };
    } else if (/^(?:function|fn)\b/.test(tail)) {
      action = { kind: "closure" };
    }
    const semicolon = skeleton.indexOf(";", route.index);
    const statement = skeleton.slice(route.index, semicolon === -1 ? route.index + 400 : semicolon + 1);
    const nameMatch = /->name\s*\(\s*(['"])(.*?)\1/.exec(statement);
    const routeMiddleware = [...new Set([...groupMiddleware, ...extractMiddleware(statement)])];
    const resource = verb === "resource" || verb === "apiresource";
    const fullUri = routeJoin(prefix, uri);
    const nodeName = resource ? `RESOURCE ${fullUri}` : `${verb.toUpperCase()} ${fullUri}`;
    routes.push({
      nodeName,
      namePath: nameMatch ? nameMatch[2] : nodeName,
      method: resource ? "RESOURCE" : verb.toUpperCase(),
      uri: fullUri,
      name: nameMatch ? nameMatch[2] : null,
      line: offsetLine + lineAt(skeleton, route.index) - 1,
      action,
      resource,
      middleware: routeMiddleware,
    });
  }
}

export function resolvePhpClassFqn(parsed, rawClass) {
  const name = trimLeadingBackslash(rawClass);
  if (!name) return null;
  if (name.includes("\\")) return name;
  if (parsed.importMap?.has(name)) return parsed.importMap.get(name).fqn;
  if (parsed.localClasses?.has(name)) {
    return parsed.namespace ? `${parsed.namespace}\\${name}` : name;
  }
  if (parsed.namespace) return `${parsed.namespace}\\${name}`;
  return name;
}

export function parsePhp(rel, source) {
  const text = String(source ?? "");
  const code = maskPhp(text);
  const noStrings = maskPhp(text, { strings: true });
  const nodes = [];
  const imports = [];
  const importMap = new Map();
  const localClasses = new Set();
  const references = [];
  const routes = [];
  const relations = [];

  try {
    let namespace = null;
    const namespaceMatch = /^[ \t]*namespace\s+([A-Za-z_][A-Za-z0-9_\\]*)\s*;/m.exec(noStrings);
    if (namespaceMatch) namespace = namespaceMatch[1];

    let segment;
    const useRe =
      /^use\s+(?!function\s|const\s)([A-Za-z_][A-Za-z0-9_\\]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?\s*;/gm;
    while ((segment = useRe.exec(noStrings)) !== null) {
      const fqn = segment[1];
      const alias = segment[2] ?? shortName(fqn);
      const line = lineAt(noStrings, segment.index);
      imports.push({ fqn, alias, line });
      importMap.set(alias, { fqn, line });
    }

    const classRe =
      /^[ \t]*(?:(?:final|abstract|readonly)\s+)*(class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+extends\s+([A-Za-z_\\][A-Za-z0-9_\\]*))?(?:\s+implements\s+([A-Za-z_\\][A-Za-z0-9_\\, ]*))?/gm;
    const classStarts = [];
    let classMatch;
    while ((classMatch = classRe.exec(noStrings)) !== null) {
      const kind = classMatch[1];
      const className = classMatch[2];
      const start = classMatch.index;
      const line = lineAt(noStrings, start);
      const open = noStrings.indexOf("{", start);
      const close = open === -1 ? -1 : blockEnd(noStrings, open);
      const endLine = close === -1 ? line : lineAt(noStrings, close);
      const fqn = namespace ? `${namespace}\\${className}` : className;
      localClasses.add(className);
      const classNode = {
        type: kind === "class" ? "class" : kind,
        name: className,
        name_path: className,
        line,
        end_line: endLine,
        extra: {
          exported: true,
          kind,
          namespace: namespace ?? null,
          fqn,
          extends: classMatch[3] ?? null,
        },
      };
      nodes.push(classNode);
      classStarts.push({
        className,
        start,
        open,
        close,
        line,
        node: classNode,
        bodyLine: open === -1 ? line : lineAt(noStrings, open),
      });
    }

    for (const current of classStarts) {
      if (current.open === -1 || current.close === -1) continue;
      const body = noStrings.slice(current.open + 1, current.close);
      const methodRe =
        /^[ \t]*(?:(?:public|protected|private|static|final|abstract)\s+)*function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm;
      let methodMatch;
      while ((methodMatch = methodRe.exec(body)) !== null) {
        const methodStart = current.open + 1 + methodMatch.index;
        const methodLine = current.bodyLine + lineAt(body, methodMatch.index) - 1;
        const methodClose = blockEnd(noStrings, methodStart);
        nodes.push({
          type: "method",
          name: methodMatch[1],
          name_path: `${current.className}::${methodMatch[1]}`,
          line: methodLine,
          end_line: methodClose === -1 ? methodLine : lineAt(noStrings, methodClose),
          extra: {
            exported: true,
            kind: "method",
            class: current.className,
            namespace: namespace ?? null,
          },
        });
      }
      const bodyCode = code.slice(current.open + 1, current.close);
      const tableMatch = /\$table\s*=\s*(['"])([^'"]+)\1/.exec(bodyCode);
      if (tableMatch) current.node.extra.table = tableMatch[2];

      const constRe =
        /^[ \t]*(?:(?:public|protected|private|final)\s+)*const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/gm;
      let constMatch;
      while ((constMatch = constRe.exec(body)) !== null) {
        const constLine = current.bodyLine + lineAt(body, constMatch.index) - 1;
        nodes.push({
          type: "constant",
          name: constMatch[1],
          name_path: `${current.className}::${constMatch[1]}`,
          line: constLine,
          end_line: constLine,
          extra: { exported: true, kind: "constant", class: current.className, namespace: namespace ?? null },
        });
      }

      const propertyRe =
        /^[ \t]*(?:(?:public|protected|private|static|readonly)\s+)+(?:(?:\??[A-Za-z_\\][A-Za-z0-9_\\]*)\s+)?\$([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|;)/gm;
      let propertyMatch;
      while ((propertyMatch = propertyRe.exec(body)) !== null) {
        const propertyLine = current.bodyLine + lineAt(body, propertyMatch.index) - 1;
        nodes.push({
          type: "property",
          name: propertyMatch[1],
          name_path: `${current.className}::$${propertyMatch[1]}`,
          line: propertyLine,
          end_line: propertyLine,
          extra: { exported: true, kind: "property", class: current.className, namespace: namespace ?? null },
        });
      }

      const relationRe =
        /\$this->(hasMany|hasOne|belongsTo|belongsToMany|morphMany|morphOne|morphToMany|morphTo)\s*\(\s*([A-Za-z_\\][A-Za-z0-9_\\]*)::class/g;
      let relationMatch;
      while ((relationMatch = relationRe.exec(body)) !== null) {
        relations.push({
          sourceClass: current.className,
          kind: relationMatch[1],
          target: relationMatch[2],
          line: current.bodyLine + lineAt(body, relationMatch.index) - 1,
        });
      }
    }

    const ownerFor = (index) =>
      classStarts.find(
        (entry) => entry.open !== -1 && index > entry.open && (entry.close === -1 || index < entry.close),
      )?.className ?? null;

    const seenReference = new Set();
    const addReference = (raw, index, call) => {
      const name = trimLeadingBackslash(raw);
      if (!name) return;
      if (BUILTIN_TYPES.has(name.toLowerCase())) return;
      if (BUILTIN_TYPES.has(shortName(name).toLowerCase())) return;
      let fqn;
      if (name.includes("\\")) fqn = name;
      else if (importMap.has(name)) fqn = importMap.get(name).fqn;
      else if (localClasses.has(name)) fqn = namespace ? `${namespace}\\${name}` : name;
      else if (namespace) fqn = `${namespace}\\${name}`;
      else fqn = name;
      const line = lineAt(noStrings, index);
      const owner = ownerFor(index);
      const key = `${fqn}:${line}:${call ? 1 : 0}`;
      if (seenReference.has(key)) return;
      seenReference.add(key);
      references.push({ name: shortName(fqn), fqn, line, call, fromClass: owner });
    };

    let referenceMatch;
    const newRe = /\bnew\s+([A-Za-z_\\][A-Za-z0-9_\\]*)/g;
    while ((referenceMatch = newRe.exec(noStrings)) !== null) {
      addReference(referenceMatch[1], referenceMatch.index, true);
    }
    const staticRe = /\b([A-Z][A-Za-z0-9_\\]*)::\s*([A-Za-z_][A-Za-z0-9_]*)?/g;
    while ((referenceMatch = staticRe.exec(noStrings)) !== null) {
      addReference(referenceMatch[1], referenceMatch.index, referenceMatch[2] !== "class");
    }
    for (const current of classStarts) {
      const header = noStrings.slice(current.start, current.open === -1 ? current.start + 200 : current.open);
      const extendsMatch = /extends\s+([A-Za-z_\\][A-Za-z0-9_\\]*)/.exec(header);
      if (extendsMatch) addReference(extendsMatch[1], current.start, false);
      const implementsMatch = /implements\s+([A-Za-z_\\][A-Za-z0-9_\\, ]+)/.exec(header);
      if (implementsMatch) {
        for (const name of implementsMatch[1].split(",").map((item) => item.trim()).filter(Boolean)) {
          addReference(name, current.start, false);
        }
      }
    }

    const views = [];
    const configs = [];
    const configKeys = [];
    const envs = [];
    const routeRefs = [];
    const collectCallRefs = (pattern, target, key) => {
      pattern.lastIndex = 0;
      let match;
      const seen = new Set();
      while ((match = pattern.exec(code)) !== null) {
        const value = match[2];
        const line = lineAt(code, match.index);
        const fromClass = ownerFor(match.index);
        const id = `${value}:${line}:${fromClass ?? ""}`;
        if (seen.has(id)) continue;
        seen.add(id);
        target.push({ [key]: value, line, fromClass });
      }
    };
    collectCallRefs(/\bview\s*\(\s*(['"])([^'"]+)\1/g, views, "name");
    collectCallRefs(/\bView::make\s*\(\s*(['"])([^'"]+)\1/g, views, "name");
    collectCallRefs(/\bconfig\s*\(\s*(['"])([^'"]+)\1/g, configs, "key");
    collectCallRefs(/\benv\s*\(\s*(['"])([^'"]+)\1/g, envs, "name");
    collectCallRefs(/\broute\s*\(\s*(['"])([^'"]+)\1/g, routeRefs, "name");

    // Top-level keys of config/<file>.php become config definitions, so
    // `config('app.name')` has a real definition site next to its usages.
    if (/(^|\/)config\/[^/]+\.php$/.test(rel)) {
      const base = path.basename(rel, ".php");
      const keyRe = /^(?: {4}|\t)(['"])([A-Za-z0-9_.-]+)\1\s*=>/gm;
      let keyMatch;
      while ((keyMatch = keyRe.exec(code)) !== null) {
        const full = `${base}.${keyMatch[2]}`;
        if (configKeys.some((entry) => entry.key === full)) continue;
        configKeys.push({ key: full, line: lineAt(code, keyMatch.index) });
      }
    }

    if (/(^|\/)routes\/[^/]+\.php$/.test(rel)) {
      parseRouteLevel(code, 1, "", routes);
    }

    return {
      nodes,
      imports,
      importMap,
      references,
      routes,
      relations,
      views,
      configs,
      configKeys,
      envs,
      routeRefs,
      namespace,
      localClasses,
      parser: "php",
      error: null,
    };
  } catch (error) {
    return {
      nodes: [],
      imports: [],
      importMap: new Map(),
      references: [],
      routes: [],
      relations: [],
      views: [],
      configs: [],
      configKeys: [],
      envs: [],
      routeRefs: [],
      namespace: null,
      localClasses: new Set(),
      parser: "php",
      error: `PHP_PARSE_ERROR: ${String(error?.message ?? error)}`,
    };
  }
}

