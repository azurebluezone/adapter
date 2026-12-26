// External payload hygiene.
//
// Pasted documents and model-generated pages often carry invisible characters:
// zero-width space/joiners, bidi controls, soft hyphens, BOMs. They are used as
// carriage for watermarking, and a zero-width joiner inside "create" is also a
// real bug source (copy-pasted identifiers stop matching). We treat them as data
// noise, never as signal.

const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u206A-\u206F\uFEFF]/g;

// Conversation text is expected in Arabic, English (Latin) and Bengali. Other
// scripts (CJK, Hangul, Kana, Cyrillic, Thai, Devanagari, ...) that sneak into
// a prompt or a model answer are noise or injected payload, so we drop their
// letters and combining marks. Punctuation, digits, spaces and symbols stay.
const ALLOWED_SCRIPT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x024f], // Basic Latin, Latin-1 Supplement, Latin Extended-A/B
  [0x0300, 0x036f], // combining diacritics
  [0x0600, 0x06ff], // Arabic
  [0x0750, 0x077f], // Arabic Supplement
  [0x08a0, 0x08ff], // Arabic Extended-A
  [0x0980, 0x09ff], // Bengali
  [0x1e00, 0x1eff], // Latin Extended Additional
  [0xfb50, 0xfdff], // Arabic Presentation Forms-A
  [0xfe70, 0xfeff], // Arabic Presentation Forms-B
];

const BLOCKED_SYMBOL_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x3000, 0x303f], // CJK symbols and punctuation
  [0xff00, 0xffef], // Halfwidth and Fullwidth Forms
];

function inRanges(codePoint: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  return ranges.some(([start, end]) => codePoint >= start && codePoint <= end);
}

/**
 * Remove letters and combining marks from unexpected scripts while keeping
 * Arabic, Latin/English and Bengali plus digits, punctuation and symbols.
 * Idempotent.
 */
export function stripUnexpectedScripts(text: string): string {
  let out = "";
  for (const char of String(text ?? "")) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (inRanges(codePoint, BLOCKED_SYMBOL_RANGES)) continue;
    if (/[\p{L}\p{M}]/u.test(char) && !inRanges(codePoint, ALLOWED_SCRIPT_RANGES)) continue;
    out += char;
  }
  return out;
}

export function detectUnexpectedScripts(text: string): { count: number; scripts: string[] } {
  let count = 0;
  const scripts = new Set<string>();
  for (const char of String(text ?? "")) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (inRanges(codePoint, BLOCKED_SYMBOL_RANGES)) {
      count += 1;
      scripts.add("CJK symbol");
      continue;
    }
    if (/[\p{L}\p{M}]/u.test(char) && !inRanges(codePoint, ALLOWED_SCRIPT_RANGES)) {
      count += 1;
      scripts.add(codePoint >= 0x4e00 && codePoint <= 0x9fff ? "CJK ideograph" : "unexpected script");
    }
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
  { re: /[\u202A-\u202E]/g, label: "bidi control" },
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
    if (role !== "user") return message;
    const raw = JSON.stringify(message);
    const report = detectInvisible(raw);
    const scripts = detectUnexpectedScripts(JSON.stringify(cleanValue(message)));
    const kinds = [...report.kinds, ...scripts.scripts.map((label) => `unexpected script: ${label}`)];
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
