// Build the three ruling shells outside Astro (spike A11).
//   bun scripts/build-shell.mjs [--out <dir>]     (default: python/doquet/shell)
// Writes <out>/artifact/{ruling.html,capabilities.json,assets/**}, <out>/site/{index.html,assets/**}
// and <out>/standalone/ruling.html (one self-contained document).
import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkPage, checkPaths, reshape } from "./artifact-checks.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FONT_DIR = join(ROOT, "public", "assets", "fonts");

function fail(lines) {
  for (const l of [].concat(lines)) console.error(l);
  process.exit(1);
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

function viteBuild(target, outDir) {
  const r = spawnSync("bun", ["--bun", "node_modules/vite/bin/vite.js", "build", "--logLevel", "warn"], {
    cwd: ROOT,
    // NODE_ENV is forced: Vite output hashes depend on it, and bun test sets NODE_ENV=test.
    env: { ...process.env, NODE_ENV: "production", DOQUET_SHELL_TARGET: target, DOQUET_SHELL_OUT: outDir },
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (r.status !== 0) fail(`vite build failed for target ${target}`);
  // The template is artifact.html / site.html; the published names are fixed here.
  const built = join(outDir, target === "site" ? "site.html" : "artifact.html");
  return built;
}

function replaceDir(src, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  rmSync(dest, { recursive: true, force: true });
  renameSync(src, dest);
}

function buildArtifact(tmp, out) {
  const dist = join(tmp, "artifact-dist");
  const html = readFileSync(viteBuild("artifact", dist), "utf8");
  const page = reshape(html);
  const stage = join(tmp, "artifact-stage");
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, "ruling.html"), page);
  cpSync(join(dist, "assets"), join(stage, "assets"), { recursive: true });
  cpSync(join(ROOT, "src", "ruling", "capabilities.json"), join(stage, "capabilities.json"));
  const files = walk(stage).map((p) => p.slice(stage.length + 1));
  const problems = [...checkPage(page), ...checkPaths(files)];
  if (problems.length) fail(problems.map((p) => `artifact: ${p}`));
  replaceDir(stage, join(out, "artifact"));
}

function buildSite(tmp, out) {
  const dist = join(tmp, "site-dist");
  const built = viteBuild("site", dist);
  renameSync(built, join(dist, "index.html"));
  replaceDir(dist, join(out, "site"));
}

// The standalone page embeds Roboto Flex and IBM Plex Mono as base64 woff2, so it carries the font licence notice itself.
const OFL_NOTICE =
  "<!-- Embedded fonts: Roboto Flex, Copyright 2017 The Roboto Flex Project Authors (https://github.com/googlefonts/roboto-flex);\n" +
  "     IBM Plex Mono, Copyright 2017 IBM Corp. All rights reserved.\n" +
  "     Licensed under the SIL Open Font License, Version 1.1 (https://openfontlicense.org);\n" +
  "     the next comment carries the full OFL text, with runs of hyphens spaced out so it stays a valid comment;\n" +
  "     OFL.txt is also in the doquet source repository. -->";

function buildStandalone(tmp, out) {
  const dist = join(tmp, "standalone-dist");
  let html = readFileSync(viteBuild("standalone", dist), "utf8");
  const read = (ref) => readFileSync(join(dist, ref.replace(/^\.\//, "")), "utf8");

  // Inline the one CSS file, with the woff2 files as data URIs.
  html = html.replace(/<link\b[^>]*rel="stylesheet"[^>]*href="(\.\/)?(assets\/[^"]+\.css)"[^>]*>/g, (_m, _d, ref) => {
    let css = read(ref).replace(/url\(\s*["']?[^)"']*?([^/"')]+\.woff2)["']?\s*\)/g, (_u, name) => {
      const f = join(FONT_DIR, name);
      if (!existsSync(f)) fail(`standalone: font not found: ${name}`);
      return `url(data:font/woff2;base64,${readFileSync(f).toString("base64")})`;
    });
    css = css.replace(/<\/style/gi, "<\\/style");
    return `<style>${css}</style>`;
  });

  // Inline the one JS file as a module script.
  let scripts = 0;
  html = html.replace(/<script\b[^>]*type="module"[^>]*src="(\.\/)?(assets\/[^"]+\.js)"[^>]*><\/script>/g, (_m, _d, ref) => {
    scripts += 1;
    return `<script type="module">${read(ref).replace(/<\/script/gi, "<\\/script")}</script>`;
  });
  if (scripts !== 1) fail(`standalone: expected one module script, found ${scripts}`);

  const problems = [];
  if (!html.startsWith("<!DOCTYPE html>")) problems.push("standalone: does not start with <!DOCTYPE html>");
  if (/(?:src|href)="(?:\.\/)?assets\//.test(html) || /url\(["']?(?:\.\/)?assets\//.test(html)) {
    problems.push("standalone: external assets/ reference left");
  }
  if (/import\(\s*["'`]\.{0,2}\//.test(html)) problems.push("standalone: relative dynamic import left");
  if (/\bfrom\s*["']\.\.?\//.test(html)) problems.push("standalone: relative static import left");
  if (problems.length) fail(problems);

  // The full licence text follows the notice, as a second comment. "--" cannot appear inside an
  // HTML comment, so each run of hyphens gets a space between its characters.
  const oflText = readFileSync(join(FONT_DIR, "OFL.txt"), "utf8").replace(/-(?=-)/g, "- ");
  const oflComment = `<!--\n${oflText.trimEnd()}\n-->`;
  html = html.replace(/^<!DOCTYPE html>/, `<!DOCTYPE html>\n${OFL_NOTICE}\n${oflComment}`);

  const stage = join(tmp, "standalone-stage");
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, "ruling.html"), html);
  replaceDir(stage, join(out, "standalone"));
}

function main() {
  const argv = process.argv.slice(2);
  let out = join(ROOT, "python", "doquet", "shell");
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] !== "--out" || argv[i + 1] == null) fail(`bad argument: ${argv[i]}`);
    out = resolve(argv[i + 1]);
  }
  mkdirSync(out, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "doquet-shell-build-"));
  try {
    buildArtifact(tmp, out);
    buildSite(tmp, out);
    buildStandalone(tmp, out);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`shells written to ${out}`);
}

main();
