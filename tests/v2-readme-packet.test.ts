import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { loadPacket } from "../src/ruling/v2/load";

const README = join(import.meta.dir, "..", "README.md");
const ROOT = dirname(README);

function packetV2Section(markdown: string): string {
  const start = markdown.search(/^## Packet v2\s*$/m);
  expect(start).toBeGreaterThan(-1);
  const rest = markdown.slice(start);
  const next = rest.slice(1).search(/^## /m);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

function firstJsonFence(section: string): string {
  const match = section.match(/```json\n([\s\S]*?)\n```/);
  expect(match).not.toBeNull();
  return match![1]!;
}

function pythonApiSection(markdown: string): string {
  const start = markdown.search(/^## Python API\s*$/m);
  expect(start).toBeGreaterThan(-1);
  const rest = markdown.slice(start);
  const next = rest.slice(1).search(/^## /m);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

function buildingV2PacketsSubsection(section: string): string {
  const start = section.search(/^### Building v2 packets\s*$/m);
  expect(start).toBeGreaterThan(-1);
  const rest = section.slice(start);
  const next = rest.slice(1).search(/^### /m);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

function firstPythonFence(section: string): string {
  const match = section.match(/```python\n([\s\S]*?)\n```/);
  expect(match).not.toBeNull();
  return match![1]!;
}

function uvOnPath(): boolean {
  const pathEnv = process.env.PATH;
  if (pathEnv === undefined || pathEnv === "") return false;
  for (const dir of pathEnv.split(delimiter)) {
    if (dir !== "" && existsSync(join(dir, "uv"))) return true;
  }
  return false;
}

function githubHeadingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-");
}

test("README has a heading whose anchor is moving-from-rulingv1", () => {
  const markdown = readFileSync(README, "utf8");
  const headings = [...markdown.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((match) => match[1]!);
  const slugs = headings.map(githubHeadingSlug);
  expect(slugs).toContain("moving-from-rulingv1");
  expect(markdown).toMatch(/^### Moving from ruling\.v1\s*$/m);
});

test("B2-11: README says identity keys are refused anywhere in a blind packet", () => {
  const markdown = readFileSync(README, "utf8");
  expect(markdown).toContain(
    "refused anywhere in the packet (every top-level key, sheet items and saved answers)",
  );
});

test("README Packet v2 example loads with ok:true", () => {
  const markdown = readFileSync(README, "utf8");
  const section = packetV2Section(markdown);
  expect(section).toContain("doquet/2");

  const raw = JSON.parse(firstJsonFence(section));
  expect(raw.schema).toBe("doquet/2");
  expect(Array.isArray(raw.items)).toBe(true);
  expect(raw.items).toHaveLength(1);
  expect(raw.items[0].ruling.kind).toBe("choice");

  const card = raw.items[0].card as Array<Record<string, unknown>>;
  expect(card.some((node) => node.component === "Card")).toBe(true);
  expect(JSON.stringify(card)).toContain('"@path"');
  const reveal = card.find((node) => node.component === "Reveal");
  expect(reveal).toBeDefined();
  expect(JSON.stringify(reveal?.when)).toContain("isRuled");
  const childId = reveal?.child;
  expect(typeof childId).toBe("string");
  const suggestion = card.find((node) => node.id === childId);
  expect(suggestion?.component).toBe("Suggestion");

  const result = loadPacket(raw);
  expect(result.ok).toBe(true);
});

test.skipIf(!uvOnPath())("README Building v2 packets example prints a packet loadPacket accepts", () => {
  const markdown = readFileSync(README, "utf8");
  const section = pythonApiSection(markdown);
  const subsection = buildingV2PacketsSubsection(section);
  const code = firstPythonFence(subsection);

  const ran = spawnSync("uv", ["run", "--project", "python", "python", "-c", code], {
    cwd: ROOT,
    encoding: "utf8",
    env: process.env,
  });
  expect(ran.status).toBe(0);
  expect(ran.stderr).not.toContain("Traceback");

  const raw = JSON.parse(ran.stdout) as unknown;
  const result = loadPacket(raw);
  expect(result.ok).toBe(true);
});

test("README says a card listing any box cannot join a batch and when the no-figure message shows", () => {
  const markdown = readFileSync(README, "utf8");
  const contract = packetV2Section(markdown);
  expect(contract).toContain(
    "A card that lists any box cannot be selected for a batch action, and a batch save or relayed promotion that includes one saves nothing.",
  );
  expect(markdown).toContain(
    "when the list is empty and `graduate_to_figure` is one of its actions, the `graduate_to_figure` button is disabled",
  );
  const start = markdown.indexOf("### 0.4.1");
  const entry = markdown.slice(start, markdown.indexOf("### 0.4.0"));
  expect(start).toBeGreaterThan(-1);
  expect(entry).toContain("A card that lists any box cannot be selected for a batch action");
  expect(entry).toContain("relayed promotion");
  expect(entry).toContain("when `graduate_to_figure` is one of its actions");
  expect(markdown).not.toContain("when the action of any selected card lists a box");
  expect(markdown).not.toContain("when a selected card's action needs a box");
});
