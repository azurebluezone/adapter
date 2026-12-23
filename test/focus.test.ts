// Focus resolver tests.
//
// The contract: a sentence about one screen must resolve to that screen's slice
// (view + controller + model + route + test), stay deterministic, and never
// invent a file that is not in the tree.

import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  clearFocusCache,
  detectExtensionHints,
  extractTerms,
  listProjectFiles,
  relatedTo,
  resolveFocus,
} from "../src/zombie/focus.ts";

const LARAVEL = [
  "app/Http/Controllers/Admin/UserController.php",
  "app/Models/User.php",
  "app/Models/Role.php",
  "routes/web.php",
  "database/migrations/2024_01_01_create_users_table.php",
  "resources/views/admin/users/index.blade.php",
  "resources/views/admin/users/create.blade.php",
  "resources/views/admin/roles/index.blade.php",
  "tests/Feature/UserCrudTest.php",
];

function tempProject(files: string[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-focus-"));
  for (const file of files) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "// fixture\n", "utf8");
  }
  clearFocusCache();
  return root;
}

test("extractTerms keeps paths and identifiers, drops chat glue", () => {
  const terms = extractTerms(
    "ভাইয়া admin users view-তে error দেখাচ্ছে, UserController আর index.blade.php চেক করো",
  );
  assert.ok(terms.includes("UserController"));
  assert.ok(terms.includes("index.blade.php"));
  assert.ok(!terms.includes("চেক"));
});

test("zero-width characters do not break term matching", () => {
  const terms = extractTerms("us\u200Ber\u200Dcontroller");
  assert.ok(terms.some((term) => term.toLowerCase().includes("usercontroller")));
});

test("a path outside the project does not leak its folder into focus terms", () => {
  const terms = extractTerms('open "/home/u/Music/mp3" and fix src/plugin.ts');
  assert.ok(terms.includes("src/plugin.ts"), JSON.stringify(terms));
  assert.ok(!terms.some((term) => term.toLowerCase() === "music"), JSON.stringify(terms));
});

test("a Bengali request produces searchable terms and a content hit", () => {
  const root = tempProject(["resources/views/invoice.blade.php", "src/alpha.ts"]);
  fs.writeFileSync(path.join(root, "resources/views/invoice.blade.php"), "<p>মোট ইনভয়েস</p>\n", "utf8");
  const message = "ভাঙাচোরা প্রশ্ন: ইনভয়েস কোথায় দেখাবে?";
  const terms = extractTerms(message);
  assert.ok(terms.includes("ইনভয়েস"), JSON.stringify(terms));
  const plan = resolveFocus(listProjectFiles(root), message, root);
  assert.equal(
    plan.primary[0]?.path,
    "resources/views/invoice.blade.php",
    JSON.stringify(plan.primary),
  );
  console.log("BENGALI_TERM_OK");
  fs.rmSync(root, { recursive: true, force: true });
});

test("view wording pulls in the whole slice, not the whole repo", () => {
  const files = LARAVEL;
  const plan = resolveFocus(files, "admin users index.blade.php view-এ ডেটা দেখাচ্ছে না");
  const paths = plan.primary.map((hit) => hit.path);
  const related = plan.related.map((hit) => hit.path);
  assert.ok(paths.includes("resources/views/admin/users/index.blade.php"), JSON.stringify(paths));
  assert.ok(related.includes("app/Http/Controllers/Admin/UserController.php"), JSON.stringify(related));
  assert.ok(related.includes("app/Models/User.php"), JSON.stringify(related));
  assert.ok(!plan.related.some((hit) => hit.path.endsWith("roles/index.blade.php")));
  assert.ok(plan.bytes <= 700 + 64);
});

test("unknown topic says so instead of scanning blindly", () => {
  const plan = resolveFocus(LARAVEL, "hello there");
  assert.equal(plan.primary.length, 0);
  assert.match(plan.text, /Do not scan the repository blindly/);
});

test("content fallback finds a symbol when no filename matches", () => {
  const root = tempProject(["src/alpha.ts", "src/beta.ts"]);
  fs.writeFileSync(path.join(root, "src/alpha.ts"), "export function createInvoice() { return 1; }\n", "utf8");
  fs.writeFileSync(path.join(root, "src/beta.ts"), "export const unrelated = true;\n", "utf8");
  const files = listProjectFiles(root);
  const plan = resolveFocus(files, "createInvoice কোথায় defined?", root);
  assert.equal(plan.primary[0]?.path, "src/alpha.ts");
  assert.match(plan.primary[0]?.reason ?? "", /content "createinvoice"/);
  const again = resolveFocus(files, "createInvoice কোথায় defined?", root);
  assert.deepEqual(plan.primary.map((hit) => hit.path), again.primary.map((hit) => hit.path));
  fs.rmSync(root, { recursive: true, force: true });
});

test("an explicit filename still wins over content search", () => {
  const root = tempProject(["src/alpha.ts", "src/beta.ts"]);
  fs.writeFileSync(path.join(root, "src/alpha.ts"), "export function createInvoice() { return 1; }\n", "utf8");
  const plan = resolveFocus(listProjectFiles(root), "beta.ts", root);
  assert.equal(plan.primary[0]?.path, "src/beta.ts");
  assert.doesNotMatch(plan.primary[0]?.reason ?? "", /^content /);
  fs.rmSync(root, { recursive: true, force: true });
});

test("resolver is deterministic", () => {
  const message = "routes/web.php আর UserController";
  const a = resolveFocus(LARAVEL, message);
  const b = resolveFocus(LARAVEL, message);
  assert.deepEqual(a.primary.map((h) => h.path), b.primary.map((h) => h.path));
  assert.deepEqual(a.related.map((h) => h.path), b.related.map((h) => h.path));
});

test("extension hints follow the wording", () => {
  assert.ok(detectExtensionHints("view ঠিক করো").includes(".blade.php"));
  assert.ok(detectExtensionHints("migration দেখো").includes(".sql"));
});

test("relatedTo links a model to its migration", () => {
  const related = relatedTo("app/Models/User.php", LARAVEL).map((hit) => hit.path);
  assert.ok(related.includes("database/migrations/2024_01_01_create_users_table.php"), JSON.stringify(related));
});

test("a top-level folder slug does not link unrelated files", () => {
  const related = relatedTo("possible/main.ts", ["possible/sub/other.ts"]).map((hit) => hit.path);
  assert.ok(!related.includes("possible/sub/other.ts"), JSON.stringify(related));
});

test("listProjectFiles walks real files and ignores node_modules", () => {
  const root = tempProject(["src/a.ts", "node_modules/x/index.js", "src/b.ts"]);
  const files = listProjectFiles(root);
  assert.ok(files.includes("src/a.ts"));
  assert.ok(!files.some((file) => file.startsWith("node_modules/")));
  fs.rmSync(root, { recursive: true, force: true });
});
