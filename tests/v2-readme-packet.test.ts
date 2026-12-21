import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadPacket } from "../src/ruling/v2/load";

const README = join(import.meta.dir, "..", "README.md");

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

test("B2-11: README says identity keys are refused anywhere in a blind packet", () => {
  const markdown = readFileSync(README, "utf8");
  expect(markdown).toContain(
    "refused anywhere in the packet (every top-level key, sheet items and saved answers)",
  );
});

test("README Packet v2 example loads with ok:true", () => {
  const markdown = readFileSync(README, "utf8");
  const section = packetV2Section(markdown);
  expect(section).toContain("translator");
  expect(section).toContain("src/ruling/v2/TRANSLATOR_MAP.md");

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
