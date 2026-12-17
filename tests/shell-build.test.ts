import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
// @ts-expect-error plain .mjs without types
import { checkPage, checkPaths } from "../scripts/artifact-checks.mjs";

const ROOT = join(import.meta.dir, "..");
const PLACEHOLDER = '<script type="application/json" id="mrx-ruling-packet">{"shell_mode":"runtime"}</script>';

let out = "";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const count = (s: string, needle: string) => s.split(needle).length - 1;

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), "doquet-shell-"));
  const r = Bun.spawnSync(["bun", "scripts/build-shell.mjs", "--out", out], { cwd: ROOT, stderr: "pipe", stdout: "pipe" });
  if (r.exitCode !== 0) throw new Error(`build-shell failed: ${r.stderr.toString()}${r.stdout.toString()}`);
}, 120_000);

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true });
});

describe("artifact target", () => {
  test("ruling.html is a skeleton-free page with one placeholder and a title", () => {
    const page = readFileSync(join(out, "artifact/ruling.html"), "utf8");
    expect(checkPage(page)).toEqual([]);
    expect(page).toContain("<title>HITL Ruling Workbench</title>");
    expect(count(page, PLACEHOLDER)).toBe(1);
    expect(page).toContain('id="app"');
  });

  test("file list passes checkPaths", () => {
    const files = walk(join(out, "artifact")).map((p) => relative(join(out, "artifact"), p));
    expect(checkPaths(files)).toEqual([]);
  });

  test("capabilities.json is {db,user}", () => {
    expect(JSON.parse(readFileSync(join(out, "artifact/capabilities.json"), "utf8"))).toEqual({ db: true, user: true });
  });

  test("every assets/ reference in ruling.html resolves to a built file", () => {
    const page = readFileSync(join(out, "artifact/ruling.html"), "utf8");
    const refs = [...page.matchAll(/(?:\.\/)?(assets\/[^"'()\s>]+)/g)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(existsSync(join(out, "artifact", ref))).toBe(true);
  });
});

describe("site target", () => {
  test("index.html is a full document with relative assets", () => {
    const html = readFileSync(join(out, "site/index.html"), "utf8");
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<title>HITL Ruling Workbench</title>");
    expect(count(html, PLACEHOLDER)).toBe(1);
    const refs = [...html.matchAll(/(?:src|href)="(\.\/)?(assets\/[^"]+)"/g)].map((m) => m[2]);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(existsSync(join(out, "site", ref))).toBe(true);
  });
});

describe("standalone target", () => {
  const read = () => readFileSync(join(out, "standalone/ruling.html"), "utf8");

  test("is one document with inline JS, CSS and fonts", () => {
    const html = read();
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).not.toMatch(/src="(\.\/)?assets\//);
    expect(html).not.toMatch(/href="(\.\/)?assets\//);
    expect(html).not.toMatch(/url\(["']?(\.\/)?assets\//);
    expect(html).not.toMatch(/import\(\s*["'`]\.{0,2}\//);
    expect(html).toContain("data:font/woff2;base64,");
    expect(count(html, PLACEHOLDER)).toBe(1);
    expect(readdirSync(join(out, "standalone"))).toEqual(["ruling.html"]);
  });

  test("carries the full font licence text in a head comment", () => {
    const html = read();
    expect(html).toContain("SIL OPEN FONT LICENSE");
    // The leading comments, in order: the notice, then the full licence. Each must be a valid
    // comment: no "--" in its body, and the first "-->" after it opens is the one that closes it.
    const comments: string[] = [];
    let rest = html.slice("<!DOCTYPE html>".length);
    for (;;) {
      const m = rest.match(/^\s*<!--/);
      if (!m) break;
      const bodyStart = m[0].length;
      const end = rest.indexOf("-->", bodyStart);
      expect(end).toBeGreaterThan(-1);
      comments.push(rest.slice(bodyStart, end));
      rest = rest.slice(end + 3);
    }
    expect(comments).toHaveLength(2);
    for (const body of comments) expect(body).not.toContain("--");
    expect(comments[1]).toContain("SIL OPEN FONT LICENSE");
    // The licence comment ends exactly at its own terminator: the page continues with markup, not licence text.
    expect(rest.trimStart().startsWith("<")).toBe(true);
    expect(rest).not.toContain("SIL OPEN FONT LICENSE");
  });

  test("the font licence notice names Roboto Flex and IBM Plex Mono, and no removed Plex Sans", () => {
    const html = read();
    expect(html).toContain(
      "Roboto Flex, Copyright 2017 The Roboto Flex Project Authors (https://github.com/googlefonts/roboto-flex)",
    );
    expect(html).toContain("IBM Plex Mono, Copyright 2017 IBM Corp. All rights reserved.");
    expect(html).not.toContain("IBM Plex Sans");
  });
});

test("no built file references Google Fonts", () => {
  for (const p of walk(out)) {
    if (/\.(woff2)$/.test(p)) continue;
    const text = readFileSync(p, "utf8");
    expect(text.includes("fonts.googleapis.com") || text.includes("fonts.gstatic.com")).toBe(false);
  }
});

describe("committed shells", () => {
  test("committed shells equal a fresh build", () => {
    const committedDir = join(ROOT, "python", "doquet", "shell");
    const keep = (rel: string) =>
      !rel.split("/").includes("__pycache__") && !rel.endsWith(".pyc") && rel !== "__init__.py";
    const list = (dir: string) =>
      walk(dir).map((p) => relative(dir, p)).filter(keep).sort();
    const fresh = list(out);
    const committed = list(committedDir);
    const committedSet = new Set(committed);
    const freshSet = new Set(fresh);

    const problems: string[] = [];
    for (const p of fresh) if (!committedSet.has(p)) problems.push(`missing from python/doquet/shell: ${p}`);
    for (const p of committed) if (!freshSet.has(p)) problems.push(`not produced by a fresh build: ${p}`);
    for (const p of fresh) {
      if (!committedSet.has(p)) continue;
      const a = readFileSync(join(out, p));
      const b = readFileSync(join(committedDir, p));
      if (!a.equals(b)) problems.push(`content differs: ${p}`);
    }
    expect(problems).toEqual([]);
  });
});
