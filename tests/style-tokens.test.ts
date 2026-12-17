import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const stylesDir = join(root, "src", "styles");
const ruling = readFileSync(join(stylesDir, "ruling.css"), "utf8");
const tokens = readFileSync(join(stylesDir, "tokens.css"), "utf8");

// Split tokens.css into its blocks: the bare :root block first, then each
// selector block that follows. Returns [selector, body] pairs.
function blocks(css: string): Array<[string, string]> {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Array<[string, string]> = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bare)) !== null) {
    out.push([m[1].trim(), m[2]]);
  }
  return out;
}

function tokenNames(body: string): string[] {
  return [...body.matchAll(/(--[\w-]+)\s*:/g)].map((x) => x[1]).sort();
}

describe("ruling.css carries no raw visual values", () => {
  test("no hex colour or rgba()", () => {
    const hex = ruling.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(hex).toEqual([]);
    expect(ruling.includes("rgba(")).toBe(false);
  });

  test("no numeric border-radius", () => {
    const radii = [...ruling.matchAll(/border-radius\s*:\s*([^;]+);/g)].map((x) => x[1].trim());
    const numeric = radii.filter((v) => /\d/.test(v) && !/var\(/.test(v));
    expect(numeric).toEqual([]);
  });

  test("no numeric font-size", () => {
    const sizes = [...ruling.matchAll(/font-size\s*:\s*([^;]+);/g)].map((x) => x[1].trim());
    const numeric = sizes.filter((v) => /\d/.test(v) && !/var\(/.test(v));
    expect(numeric).toEqual([]);
  });
});

describe("tokens.css", () => {
  test("the two dark blocks define the same token set", () => {
    const dark = blocks(tokens).filter(([sel]) => /data-theme/.test(sel));
    expect(dark.length).toBe(2);
    const [a, b] = dark.map(([, body]) => tokenNames(body));
    expect(a).toEqual(b);
  });

  test("the bare :root defines every required non-colour token", () => {
    const bare = blocks(tokens).find(([sel]) => sel === ":root");
    expect(bare).toBeDefined();
    const names = new Set(tokenNames(bare![1]));
    const required = [
      "--radius-xs", "--radius-s", "--radius-m", "--radius-l", "--radius-pill",
      "--text-2xs", "--text-xs", "--text-s", "--text-m", "--text-l", "--text-xl", "--text-2xl",
      "--space-1", "--space-2", "--space-3", "--space-4", "--space-5",
      "--backdrop", "--shadow-card", "--motion-fast", "--motion-settle",
    ];
    const missing = required.filter((r) => !names.has(r));
    expect(missing).toEqual([]);
  });
});

describe("class names", () => {
  test("no CSS class contains -tag-", () => {
    const srcFiles = readdirSync(join(root, "src"), { recursive: true }) as string[];
    const cssFiles = srcFiles.filter((f) => f.endsWith(".css")).map((f) => join(root, "src", f));
    const offenders: string[] = [];
    for (const file of cssFiles) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/\.([A-Za-z_][\w-]*)/g)) {
        if (m[1].includes("-tag-")) offenders.push(`${file}: .${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
