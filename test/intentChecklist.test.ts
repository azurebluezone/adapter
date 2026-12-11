import test from "node:test";
import assert from "node:assert/strict";
import { renderIntentChecklist, verifyIntentChecklist } from "../src/zombie/intentChecklist.ts";

const request = "তুই আমাদের এখানে থাকা ডকুমেন্টগুলোকে গুলোকে চেক কর, এবং টেস্ট রান করে দেখ কোন টেস্টগুলো ফেল আছে। আর আমাদের অ্যাডমিন রিপোর্ট সেকশনের কাজের বর্তমান অবস্থা একটু আমাকে বলতো।";

const requirements = [
  {
    requirement: "প্রজেক্ট ডকুমেন্টগুলো চেক করা হয়েছে",
    check: "node -e \"console.log('DOCS_OK')\"",
    expected: "DOCS_OK",
    match: "contains" as const,
  },
  {
    requirement: "টেস্ট রান করে ফেল করা টেস্টগুলো চিহ্নিত",
    check: "node -e \"console.log('TESTS_OK')\"",
    expected: "TESTS_OK",
    match: "contains" as const,
  },
  {
    requirement: "অ্যাডমিন রিপোর্ট সেকশনের কাজের বর্তমান অবস্থা যাচাই",
    check: "node -e \"console.log('REPORT_OK')\"",
    expected: "REPORT_OK",
    match: "contains" as const,
  },
];

test("Bengali intent checklist preserves vowel signs and covers inflected request words", () => {
  const syllabus = renderIntentChecklist({
    contractID: "gc-bengali",
    request,
    requirements: requirements.map((item, index) => ({ id: `R${index + 1}`, ...item })),
  });

  const result = verifyIntentChecklist(request, syllabus, "gc-bengali");
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.deepEqual(result.missingTerms, []);
});

test("Bengali checklist still rejects a missing substantive request term", () => {
  const incomplete = requirements.slice(0, 2);
  const syllabus = renderIntentChecklist({
    contractID: "gc-bengalimissing",
    request,
    requirements: incomplete.map((item, index) => ({ id: `R${index + 1}`, ...item })),
  });

  const result = verifyIntentChecklist(request, syllabus, "gc-bengalimissing");
  assert.equal(result.ok, false);
  assert.ok(result.missingTerms.includes("অ্যাডমিন"));
});

test("a sentence-ending full stop is not a request term", () => {
  const sentence = "Read TASK.md and complete it exactly.";
  const syllabus = renderIntentChecklist({
    contractID: "gc-punctuation",
    request: sentence,
    requirements: [
      {
        id: "R1",
        requirement: "read task.md complete exactly",
        check: "node --test add.test.mjs",
        expected: "pass 2",
        match: "contains" as const,
      },
    ],
  });

  const result = verifyIntentChecklist(sentence, syllabus, "gc-punctuation");
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.deepEqual(result.missingTerms, []);
});

test("a rejected checklist reports the real row error, not phantom missing terms", () => {
  const sentence = "Read TASK.md and complete it exactly.";
  const syllabus = renderIntentChecklist({
    contractID: "gc-duplicate",
    request: sentence,
    requirements: [
      {
        id: "R1",
        requirement: "read task.md complete exactly",
        check: "node --test add.test.mjs",
        expected: "pass 2",
        match: "contains" as const,
      },
      {
        id: "R2",
        requirement: "read task.md complete exactly",
        check: "node --test add.test.mjs",
        expected: "pass 2",
        match: "contains" as const,
      },
    ],
  });

  const result = verifyIntentChecklist(sentence, syllabus, "gc-duplicate");
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingTerms, []);
  assert.ok(
    result.errors.some((error) => error.includes("distinct expected marker")),
    result.errors.join("; "),
  );
});
