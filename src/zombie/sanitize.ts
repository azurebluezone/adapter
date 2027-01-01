// External payload hygiene.
//
// Pasted documents and model-generated pages often carry invisible characters:
// zero-width space/joiners, bidi controls, soft hyphens, BOMs. They are used as
// carriage for watermarking, and a zero-width joiner inside "create" is also a
// real bug source (copy-pasted identifiers stop matching). We treat them as data
// noise, never as signal.

const INVISIBLE = /[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u206A-\u206F\uFEFF]/g;
const INVISIBLE_CHAR = /^[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u206A-\u206F\uFEFF]$/;

// Conversation text is expected in English (Latin) and Bengali. Every
// Arabic/Persian block (base, supplement, extended, presentation forms and
// mathematical symbols) is rejected payload: when it appears in a prompt, a
// tool result or a model answer it is replaced by a visible watermark so the
// reader sees the block and the original characters never reach the model.
// Other scripts (CJK, Hangul, Kana, Cyrillic, Thai, Devanagari, ...) get the
// same treatment. Punctuation, digits, spaces and symbols stay.
const ALLOWED_SCRIPT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x024f], // Basic Latin, Latin-1 Supplement, Latin Extended-A/B
  [0x0300, 0x036f], // combining diacritics
  [0x0980, 0x09ff], // Bengali
  [0x1e00, 0x1eff], // Latin Extended Additional
];

const ARABIC_SCRIPT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0600, 0x06ff], // Arabic
  [0x0750, 0x077f], // Arabic Supplement
  [0x0870, 0x089f], // Arabic Extended-B
  [0x08a0, 0x08ff], // Arabic Extended-A
  [0xfb50, 0xfdff], // Arabic Presentation Forms-A
  [0xfe70, 0xfeff], // Arabic Presentation Forms-B
  [0x10ec0, 0x10eff], // Arabic Extended-C
  [0x1ee00, 0x1eeff], // Arabic Mathematical Alphabetic Symbols
];

const BLOCKED_SYMBOL_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x3000, 0x303f], // CJK symbols and punctuation
  [0xff00, 0xffef], // Halfwidth and Fullwidth Forms
];

export const BLOCKED_SCRIPT_MARKER = (label: string): string => `[blocked-script:${label}]`;

function inRanges(codePoint: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  return ranges.some(([start, end]) => codePoint >= start && codePoint <= end);
}

/** Label for one rejected code point, or null when the character stays. */
function blockedScriptLabel(codePoint: number, char: string): string | null {
  if (inRanges(codePoint, ARABIC_SCRIPT_RANGES)) return "arabic";
  if (inRanges(codePoint, BLOCKED_SYMBOL_RANGES)) return "cjk-symbol";
  if (/[\p{L}\p{M}]/u.test(char) && !inRanges(codePoint, ALLOWED_SCRIPT_RANGES)) return "unexpected";
  return null;
}

/**
 * Replace rejected script runs with a visible watermark and drop invisible
 * controls. Arabic/Persian blocks become `[blocked-script:arabic]`. Keeps
 * Latin/English, Bengali, digits, punctuation and symbols. Idempotent.
 */
export function stripUnexpectedScripts(text: string): string {
  const source = stripInvisible(String(text ?? ""));
  let out = "";
  let pending: string | null = null;
  const flush = () => {
    if (pending !== null) {
      out += BLOCKED_SCRIPT_MARKER(pending);
      pending = null;
    }
  };
  for (const char of source) {
    const codePoint = char.codePointAt(0) ?? 0;
    const label = blockedScriptLabel(codePoint, char);
    if (label !== null) {
      if (pending !== label) {
        flush();
        pending = label;
      }
      continue;
    }
    flush();
    out += char;
  }
  flush();
  return out;
}

export function detectUnexpectedScripts(text: string): { count: number; scripts: string[] } {
  let count = 0;
  const scripts = new Set<string>();
  for (const char of String(text ?? "")) {
    if (INVISIBLE_CHAR.test(char)) continue;
    const codePoint = char.codePointAt(0) ?? 0;
    const label = blockedScriptLabel(codePoint, char);
    if (label === null) continue;
    count += 1;
    scripts.add(
      label === "unexpected"
        ? codePoint >= 0x4e00 && codePoint <= 0x9fff
          ? "CJK ideograph"
          : "unexpected script"
        : label,
    );
  }
  return { count, scripts: [...scripts] };
}

export type InvisibleReport = {
  count: number;
  suspicious: boolean;
  kinds: string[];
};

export type SanitizedMessages = { messages: any[]; affected: Array<{ index: number; count: number; kinds: string[] }> };

const NAMED: Array<{ re: RegExp; label: string }> = [
  { re: /\u200B/g, label: "zero-width space" },
  { re: /\u200C/g, label: "zero-width non-joiner" },
  { re: /\u200D/g, label: "zero-width joiner" },
  { re: /\uFEFF/g, label: "byte-order mark" },
  { re: /\u00AD/g, label: "soft hyphen" },
  { re: /\u061C/g, label: "arabic letter mark" },
  { re: /[\u202A-\u202E]/g, label: "bidi control" },
  { re: /[\u2066-\u2069]/g, label: "bidi isolate" },
  { re: /[\u2060-\u2064\u206A-\u206F]/g, label: "invisible operator" },
];

/** Remove invisible formatting characters. Idempotent. */
export function stripInvisible(text: string): string {
  return String(text ?? "").replace(INVISIBLE, "");
}

/** Clone a context payload and clean user-authored text. */
export function sanitizeUserMessages(messages: readonly any[]): SanitizedMessages {
  const affected: SanitizedMessages["affected"] = [];
  const cleanValue = (value: any): any => {
    if (typeof value === "string") return stripUnexpectedScripts(stripInvisible(value));
    if (Array.isArray(value)) return value.map(cleanValue);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, cleanValue(child)]));
  };
  const result = messages.map((message, index) => {
    const role = String(message?.role ?? message?.type ?? message?.info?.role ?? "").toLowerCase();
    if (role !== "user" && role !== "tool") return message;
    const raw = JSON.stringify(message);
    const report = detectInvisible(raw);
    const scripts = detectUnexpectedScripts(raw);
    const kinds = [...report.kinds, ...scripts.scripts.map((label) => `blocked script: ${label}`)];
    const count = report.count + scripts.count;
    if (count) affected.push({ index, count, kinds: [...new Set(kinds)] });
    return cleanValue(message);
  });
  return { messages: result, affected };
}

/** Report invisible characters without changing the text. */
export function detectInvisible(text: string): InvisibleReport {
  const value = String(text ?? "");
  const matches = value.match(INVISIBLE) ?? [];
  const kinds = NAMED.filter((entry) => new RegExp(entry.re.source, "g").test(value)).map((entry) => entry.label);
  return { count: matches.length, suspicious: matches.length >= 3, kinds };
}

/**
 * Trailing whitespace steganography: many lines ending in exactly two spaces is a
 * classic markdown-side channel. Two or three such lines happen by accident;
 * a sustained pattern does not.
 */
export function detectTrailingMark(text: string): boolean {
  const lines = String(text ?? "").split(/\r?\n/);
  const marked = lines.filter((line) => /[^ \t] {2,}$/.test(line)).length;
  return lines.length >= 12 && marked >= Math.ceil(lines.length * 0.4);
}

export function isExternallyMarked(text: string): InvisibleReport & { trailing: boolean } {
  return { ...detectInvisible(text), trailing: detectTrailingMark(text) };
}
