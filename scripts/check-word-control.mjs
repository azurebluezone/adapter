#!/usr/bin/env node
// Word-control check: the contract gate's contains mode must match the expected
// marker as a whole word, never inside a longer identifier. The same word rule
// is proved for the visible card and the shipped markers.
//
//   node --experimental-strip-types scripts/check-word-control.mjs
//
// Final line: WORD_CONTROL_OK

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { containsMarker, matches } from "../src/zombie/goalContract.ts";
import { hasEmojiOrIcon, uiCard } from "../src/zombie/uiCard.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

// 1. The marker is a whole word.
const MARKER = "UI_SURFACE_OK";
check("exact marker passes", matches(MARKER, MARKER, "contains"));
check("marker in a sentence passes", matches(`result: ${MARKER}\n`, MARKER, "contains"));
check("marker before punctuation passes", matches(`${MARKER}.`, MARKER, "contains"));
check("marker with a suffix fails", !matches(`${MARKER}AY`, MARKER, "contains"));
check("marker with a prefix fails", !matches(`NOT_${MARKER}`, MARKER, "contains"));
check("marker with an underscore suffix fails", !matches(`${MARKER}_2`, MARKER, "contains"));
check("plain word suffix fails", !matches("worldwide", "world", "contains"));
check("plain word prefix fails", !matches("underworld", "world", "contains"));
check("unicode word suffix fails", !matches("মার্কারগুলো", "মার্কার", "contains"));
check("unicode exact marker passes", matches("মার্কার", "মার্কার", "contains"));
check("blank expected never matches", !matches("anything", "   ", "contains"));
check(
  "containsMarker agrees with matches",
  containsMarker(`a ${MARKER} b`, MARKER) && !containsMarker(`${MARKER}_x`, MARKER),
);

// 2. The other match modes keep their word rules.
check("equals stays exact", matches("ok", "ok", "equals") && !matches("okay", "ok", "equals"));
check(
  "regex stays anchored when asked",
  matches("id=7", "^id=\\d+$", "regex") && !matches("xid=7", "^id=\\d+$", "regex"),
);
check(
  "json stays exact",
  matches('{"a":1}', '{"a":1}', "json") && !matches('{"a":1,"b":2}', '{"a":1}', "json"),
);

// 3. The visible card keeps the full words and drops symbols.
const longText = `কাজের ফল ${"ধাপ ".repeat(200)}শেষ`;
const card = uiCard({ sessionID: "ses_word", kind: "word-control", text: longText });
check("card keeps the full text", card.description === longText.trim(), `${card.description.length} chars`);
check("card has no emoji or icon", !hasEmojiOrIcon(card.description));
check(
  "card uses the goal surface",
  card.metadata.source === "goal" && card.metadata.kind === "word-control",
);
const decorated = uiCard({
  sessionID: "ses_word",
  kind: "word-control",
  text: "hello 🚀 world → done ✅",
});
check(
  "card strips decorative symbols but keeps the words",
  !hasEmojiOrIcon(decorated.description) &&
    decorated.description.includes("hello") &&
    decorated.description.includes("world") &&
    decorated.description.includes("done"),
  decorated.description,
);

// 4. Every shipped check prints its marker as a whole word.
const markerScripts = {
  "scripts/check-claim-gate.mjs": "CLAIM_GATE_OK",
  "scripts/check-release.mjs": "RELEASE_GATE_OK",
  "scripts/check-clone-install.mjs": "CLONE_INSTALL_OK",
  "scripts/check-install-assets.mjs": "INSTALL_ASSETS_PRUNE_OK",
  "scripts/check-skill-library-yaml.mjs": "SKILL_LIBRARY_YAML_OK",
  "scripts/check-ui-surface.mjs": "UI_SURFACE_OK",
  "scripts/check-install-surface.mjs": "INSTALL_SURFACE_OK",
  "scripts/check-word-control.mjs": "WORD_CONTROL_OK",
};
for (const [file, marker] of Object.entries(markerScripts)) {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  const whole = containsMarker(text, marker);
  const printed = /console\.(?:log|error)\(/.test(text);
  check(`${file} prints ${marker} as a whole word`, whole && printed);
}

if (failures.length === 0) {
  console.log("WORD_CONTROL_OK");
} else {
  console.error(`WORD_CONTROL_FAILED ${failures.join(", ")}`);
  process.exitCode = 1;
}
