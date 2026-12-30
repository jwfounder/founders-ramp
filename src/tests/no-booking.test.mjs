import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
test("public pages and scripts contain no Cal.com booking links", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).trim().split(String.fromCharCode(10));
  const bad = files.filter(f => (f.endsWith(".html") || f === "js/lead-form.js" || f === "llms.txt") &&
    /cal\.com/i.test(readFileSync(join(root, f), "utf8")));
  assert.deepEqual(bad, []);
});
