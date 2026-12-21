import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ASSETS = join(import.meta.dir, "..", "python", "doquet", "shell", "artifact", "assets");
// 421,447 B is the plan's size budget for the artifact JS bundle
// (sum of python/doquet/shell/artifact/assets/*.js).
const SIZE_LIMIT = 421_447;

test("built artifact JS is at most 421447 bytes and has no eval( or new Function(", () => {
  const names = readdirSync(ASSETS).filter((name) => name.endsWith(".js"));
  expect(names.length).toBeGreaterThan(0);

  let total = 0;
  for (const name of names) {
    const path = join(ASSETS, name);
    const bytes = statSync(path).size;
    total += bytes;
    const text = readFileSync(path, "utf8");
    expect(text.includes("eval(")).toBe(false);
    expect(text.includes("new Function(")).toBe(false);
  }

  expect(total).toBeLessThanOrEqual(SIZE_LIMIT);
});
