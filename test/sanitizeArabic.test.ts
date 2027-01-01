// Arabic/Persian script rejection tests: every Arabic block is blocked from
// text, replaced by a visible watermark, and never reaches the model through
// user input, tool results, focus terms, the context pack or accepted output.

import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  detectInvisible,
  detectUnexpectedScripts,
  sanitizeUserMessages,
  stripInvisible,
  stripUnexpectedScripts,
} from "../src/zombie/sanitize.ts";
import { extractTerms } from "../src/zombie/focus.ts";
import { buildContextPack } from "../src/zombie/context.ts";
import { applyResponseGate } from "../src/zombie/responseGate.ts";

const ARABIC_ANY =
  /[\u0600-\u06FF\u0750-\u077F\u0870-\u089F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u{10EC0}-\u{10EFF}\u{1EE00}-\u{1EEFF}]/u;

// Persian gaf followed by Bengali ya-phala/matra: the leaked "gap" token.
const PERSIAN_TOKEN = "\u06AF\u09CD\u09AF\u09BE\u09AA";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("every Arabic/Persian block becomes the visible watermark and is idempotent", () => {
  const blocks = [
    "\u0627\u0644\u0633\u0644\u0627\u0645", // Arabic
    "\u0750\u0751", // Arabic Supplement
    "\u0870\u0871", // Arabic Extended-B
    "\u08A0\u08A1", // Arabic Extended-A
    "\uFB50\uFB51", // Arabic Presentation Forms-A
    "\uFE70\uFE71", // Arabic Presentation Forms-B
    "\u{1EE00}\u{1EE01}", // Arabic Mathematical Alphabetic Symbols
  ];
  for (const block of blocks) {
    const clean = stripUnexpectedScripts(`before ${block} after`);
    assert.equal(clean, "before [blocked-script:arabic] after");
    assert.equal(ARABIC_ANY.test(clean), false);
    assert.equal(stripUnexpectedScripts(clean), clean, "watermark replacement is idempotent");
  }

  const leaked = `pattern=baki ${PERSIAN_TOKEN} gap remaining known`;
  const cleaned = stripUnexpectedScripts(leaked);
  assert.equal(cleaned.includes("[blocked-script:arabic]"), true);
  assert.equal(ARABIC_ANY.test(cleaned), false);
  assert.equal(cleaned.includes("gap remaining known"), true);
  assert.equal(cleaned.includes("\u09CD\u09AF\u09BE\u09AA"), true, "Bengali script stays intact");
  console.log("AR_WATERMARK_OK");
});

test("Arabic Extended-C is rejected with the visible watermark", () => {
  const extendedC = "\u{10EC0}\u{10EC2}";
  const clean = stripUnexpectedScripts(`x ${extendedC} y`);
  assert.equal(clean, "x [blocked-script:arabic] y");
  assert.equal(detectUnexpectedScripts(extendedC).scripts.includes("arabic"), true);
  assert.equal(stripUnexpectedScripts(clean), clean);
  console.log("AR_EXTENDED_C_OK");
});

test("detection reports arabic from the raw message and counts it as affected", () => {
  const detected = detectUnexpectedScripts("hi \u06AF\u0627\u067E");
  assert.equal(detected.count, 3);
  assert.equal(detected.scripts.includes("arabic"), true);

  const result = sanitizeUserMessages([
    { role: "user", content: [{ type: "text", text: "fix \u06AF\u06CC\u0645 now" }] },
  ]);
  assert.equal(result.affected.length, 1);
  assert.equal(result.affected[0].count, 3);
  assert.equal(result.affected[0].kinds.includes("blocked script: arabic"), true);
  console.log("AR_DETECT_OK");
});

test("user and tool messages are watermarked while assistant text stays untouched", () => {
  const result = sanitizeUserMessages([
    { role: "user", content: [{ type: "text", text: "see \u06AF\u0627" }] },
    { role: "tool", content: [{ type: "text", text: "result \u067E\u06CC" }] },
    { role: "assistant", content: [{ type: "text", text: "keep \u0645\u0631" }] },
  ]);
  assert.equal(result.messages[0].content[0].text, "see [blocked-script:arabic]");
  assert.equal(result.messages[1].content[0].text, "result [blocked-script:arabic]");
  assert.equal(result.messages[2].content[0].text, "keep \u0645\u0631");
  assert.deepEqual(
    result.affected.map((row) => row.index),
    [0, 1],
  );
  console.log("AR_INPUT_OK");
});

test("bidi isolates and the Arabic letter mark are stripped as invisible controls", () => {
  const dirty = "a\u2066b\u2067c\u2068d\u2069e\u061Cf";
  assert.equal(stripInvisible(dirty), "abcdef");
  const report = detectInvisible(dirty);
  assert.equal(report.count, 5);
  assert.equal(report.suspicious, true);
  assert.equal(report.kinds.includes("arabic letter mark"), true);
  assert.equal(report.kinds.includes("bidi isolate"), true);
  console.log("AR_BIDI_OK");
});

test("the context pack never carries Arabic/Persian script and shows the watermark", () => {
  const root = tempDir("zombiecoder-arabic-context-");
  fs.mkdirSync(path.join(root, ".zombiecoder", "memory"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }), "utf8");
  fs.writeFileSync(path.join(root, "src.ts"), "export const x = 1;\n", "utf8");
  const request = `pattern=baki ${PERSIAN_TOKEN} gap remaining known`;
  const pack = buildContextPack(root, "brishti", [], request, "ses_arabic");
  assert.equal(ARABIC_ANY.test(pack.text), false, "no Arabic/Persian codepoint in the pack");
  assert.equal(pack.text.includes("[blocked-script:arabic]"), true);
  assert.equal(pack.text.includes("gap remaining known"), true);
  console.log("AR_CONTEXT_OK");
  fs.rmSync(root, { recursive: true, force: true });
});

test("focus term extraction skips Arabic/Persian script and its placeholder", () => {
  const terms = extractTerms(`fix ${PERSIAN_TOKEN} remaining in src/zombie/sanitize.ts`);
  assert.equal(terms.includes("remaining"), true);
  assert.equal(terms.includes("src/zombie/sanitize.ts"), true);
  assert.equal(terms.some((term) => ARABIC_ANY.test(term)), false);
  assert.equal(terms.includes("blocked-script"), false);
  const leaked = extractTerms(`pattern=baki|${PERSIAN_TOKEN}|gap|remaining|known`);
  assert.equal(leaked.some((term) => ARABIC_ANY.test(term)), false);
  assert.equal(leaked.some((term) => /blocked-script|blocked/.test(term)), false);
  assert.equal(leaked.includes("remaining"), true);
  console.log("AR_FOCUS_OK");
});

test("accepted model output is rewritten with the visible watermark", async () => {
  const root = tempDir("zombiecoder-arabic-gate-");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src", "plugin.ts"),
    Array.from({ length: 20 }, (_, index) => `// line ${index + 1}`).join("\n") + "\n",
    "utf8",
  );
  const claim = `The fix is in src/plugin.ts:2 and the suite passed 45/45 tests. Extra \u06AF\u0627\u067E text.`;
  const response = new Response(
    JSON.stringify({ choices: [{ message: { role: "assistant", content: claim } }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
  const outcome = await applyResponseGate(response, { allowedRoot: root });
  assert.equal(outcome.verdict.passed, true);
  const body = await outcome.response.text();
  const content = JSON.parse(body).choices[0].message.content as string;
  assert.equal(content.includes("[blocked-script:arabic]"), true);
  assert.equal(ARABIC_ANY.test(body), false);
  console.log("AR_GATE_OK");
  fs.rmSync(root, { recursive: true, force: true });
});
