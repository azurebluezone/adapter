// The plugin-side prompt budget report: every prepared component is measured,
// the total is printed, and a cap is enforced only when one is declared.

import test from "node:test";
import assert from "node:assert/strict";
import { reportPromptBudget } from "../src/zombie/promptBudget.ts";

test("prompt budget report totals every component and flags an explicit cap", () => {
  const report = reportPromptBudget(
    [
      { name: "persona", bytes: 100 },
      { name: "context", bytes: 250 },
      { name: "user", bytes: 50 },
    ],
    300,
  );
  assert.equal(report.totalBytes, 400);
  assert.equal(report.capBytes, 300);
  assert.equal(report.overBudget, true);
  assert.match(report.text, /persona 100B \+ context 250B \+ user 50B = 400B \/ 300B \(OVER\)/);

  const open = reportPromptBudget([{ name: "context", bytes: 900 }]);
  assert.equal(open.totalBytes, 900);
  assert.equal(open.overBudget, false);
  assert.match(open.text, /no global cap declared/);
  console.log("PROMPT_BUDGET_ROW_OK");
});
