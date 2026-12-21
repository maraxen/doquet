import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error generator is a JS module without a declaration file
import { generatePyComponents } from "../scripts/gen-py-components.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const COMMITTED = join(ROOT, "python", "doquet", "v2", "components.py");

test("generated components.py matches the committed file", () => {
  const generated = generatePyComponents();
  const committed = readFileSync(COMMITTED, "utf8");
  assert.equal(generated, committed);
});
