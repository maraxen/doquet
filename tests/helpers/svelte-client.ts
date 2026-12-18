import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compile, compileModule } from "svelte/compiler";

const REPO_ROOT = resolve(import.meta.dir, "../..");

function existingPath(abs: string): string | undefined {
  const candidates = [abs, abs + ".ts", abs + ".js", abs + ".mjs"];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      // try next
    }
  }
  return undefined;
}

function rewriteSpecifier(fromFile: string, specifier: string, outRoot: string): string {
  if (!specifier.startsWith(".")) return specifier;
  const abs = resolve(dirname(fromFile), specifier);
  const svelteAbs = specifier.endsWith(".svelte") || abs.endsWith(".svelte")
    ? abs
    : specifier.endsWith(".svelte.ts") || abs.endsWith(".svelte.ts")
      ? abs.replace(/\.ts$/, "")
      : undefined;
  if (svelteAbs !== undefined) {
    const compiled = join(outRoot, relative(REPO_ROOT, svelteAbs) + ".js");
    const fromOut = join(outRoot, relative(REPO_ROOT, fromFile) + ".js");
    let rel = relative(dirname(fromOut), compiled);
    if (!rel.startsWith(".")) rel = "./" + rel;
    return rel.replaceAll("\\", "/");
  }
  const found = existingPath(abs);
  const resolved = found ?? abs;
  if (resolved.endsWith(`${join("src/ruling/v2/components", "answers.ts")}`) || resolved.endsWith("answers.ts")) {
    const compiled = join(outRoot, relative(REPO_ROOT, resolved) + ".js");
    const fromOut = join(outRoot, relative(REPO_ROOT, fromFile) + ".js");
    let rel = relative(dirname(fromOut), compiled);
    if (!rel.startsWith(".")) rel = "./" + rel;
    return rel.replaceAll("\\", "/");
  }
  return pathToFileURL(resolved).href;
}

function rewriteImports(code: string, fromFile: string, outRoot: string): string {
  return code.replace(
    /((?:from|import)\s*\(?\s*)(["'])(\.[^"']+)\2/g,
    (_match, prefix: string, quote: string, specifier: string) => {
      return `${prefix}${quote}${rewriteSpecifier(fromFile, specifier, outRoot)}${quote}`;
    },
  );
}

function compileSvelteFile(absPath: string, outRoot: string): void {
  const source = readFileSync(absPath, "utf8");
  const { js } = compile(source, { filename: absPath, generate: "client" });
  const outPath = join(outRoot, relative(REPO_ROOT, absPath) + ".js");
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, rewriteImports(js.code, absPath, outRoot));
}

function compileSvelteModule(absPath: string, outRoot: string): void {
  const source = readFileSync(absPath, "utf8");
  const transpiled = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
  const { js } = compileModule(transpiled, {
    filename: absPath.replace(/\.ts$/, ".js"),
    generate: "client",
  });
  const outPath = join(outRoot, relative(REPO_ROOT, absPath.replace(/\.ts$/, "")) + ".js");
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, rewriteImports(js.code, absPath, outRoot));
}

function compileTsModule(absPath: string, outRoot: string): void {
  const source = readFileSync(absPath, "utf8");
  const transpiled = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
  const outPath = join(outRoot, relative(REPO_ROOT, absPath) + ".js");
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, rewriteImports(transpiled, absPath, outRoot));
}

const CLIENT_SVELTE_FILES = [
  "src/ruling/v2/components/A2uiCard.svelte",
  "src/ruling/v2/components/NodeView.svelte",
  "src/ruling/v2/components/Card.svelte",
  "src/ruling/v2/components/Column.svelte",
  "src/ruling/v2/components/Row.svelte",
  "src/ruling/v2/components/Section.svelte",
  "src/ruling/v2/components/Divider.svelte",
  "src/ruling/v2/components/Text.svelte",
  "src/ruling/v2/components/Markdown.svelte",
  "src/ruling/v2/components/Quote.svelte",
  "src/ruling/v2/components/Code.svelte",
  "src/ruling/v2/components/Diff.svelte",
  "src/ruling/v2/components/Image.svelte",
  "src/ruling/v2/components/Metric.svelte",
  "src/ruling/v2/components/Tags.svelte",
  "src/ruling/v2/components/Evidence.svelte",
  "src/ruling/v2/components/Suggestion.svelte",
  "src/ruling/v2/components/Reveal.svelte",
  "src/ruling/v2/components/OpenLink.svelte",
  "src/ruling/v2/components/Copy.svelte",
  "src/ruling/v2/components/Choices.svelte",
  "src/ruling/v2/components/TagVerdicts.svelte",
  "src/ruling/v2/components/ProseRewrite.svelte",
  "src/ruling/v2/components/ConflictSides.svelte",
  "src/ruling/v2/components/Candidates.svelte",
  "src/ruling/v2/components/CommandPreview.svelte",
  "src/ruling/v2/components/Waivers.svelte",
  "src/ruling/components/ImageViewer.svelte",
  "src/ruling/components/VerdictGroup.svelte",
  "src/ruling/components/ProseDiffEditor.svelte",
  "src/ruling/components/WaiversPreview.svelte",
  "src/ruling/components/TabBar.svelte",
  "src/ruling/components/FeedCard.svelte",
  "src/ruling/v2/views/StackView.svelte",
  "src/ruling/v2/views/ListView.svelte",
  "src/ruling/v2/views/BoardView.svelte",
  "src/ruling/v2/views/ViewHost.svelte",
  "src/ruling/components/KeyboardLegend.svelte",
  "src/ruling/components/RulingLayout.svelte",
  "src/ruling/components/SheetOnlyList.svelte",
  "src/ruling/components/TriageWorkbench.svelte",
  "src/ruling/components/BlindWorkbench.svelte",
  "src/ruling/components/RulingShell.svelte",
  "src/ruling/v2/V2Shell.svelte",
];

/**
 * Compiles the v2 card tree as client components into `outRoot`.
 * Returns a file URL for `A2uiCard.svelte`.
 */
export function compileClientCardTree(outRoot: string): string {
  mkdirSync(outRoot, { recursive: true });
  compileSvelteModule(join(REPO_ROOT, "src/ruling/v2/a2ui/data-model.svelte.ts"), outRoot);
  compileSvelteModule(join(REPO_ROOT, "src/ruling/v2/answer-draft.svelte.ts"), outRoot);
  compileTsModule(join(REPO_ROOT, "src/ruling/v2/components/answers.ts"), outRoot);
  for (const rel of CLIENT_SVELTE_FILES) {
    compileSvelteFile(join(REPO_ROOT, rel), outRoot);
  }
  compileTsModule(join(REPO_ROOT, "src/ruling/v2/views/view-model.ts"), outRoot);
  compileTsModule(join(REPO_ROOT, "src/ruling/v2/answer.ts"), outRoot);
  return pathToFileURL(join(outRoot, "src/ruling/v2/components/A2uiCard.svelte.js")).href;
}

/** File URL of the client-compiled `answers.ts` module. */
export function compileClientAnswers(outRoot: string): string {
  return pathToFileURL(join(outRoot, "src/ruling/v2/components/answers.ts.js")).href;
}
