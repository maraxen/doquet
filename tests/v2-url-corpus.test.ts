import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isSafeUrl } from "../src/ruling/v2/load";

type CorpusEntry = { url: string; ts: boolean };

const CORPUS_PATH = join(import.meta.dir, "..", "fixtures", "ruling", "url-corpus.json");

test("url corpus matches TypeScript isSafeUrl", () => {
  const corpus = JSON.parse(readFileSync(CORPUS_PATH, "utf8")) as CorpusEntry[];
  expect(Array.isArray(corpus)).toBe(true);
  expect(corpus.length).toBeGreaterThan(0);
  for (const entry of corpus) {
    expect(typeof entry.url).toBe("string");
    expect(typeof entry.ts).toBe("boolean");
    expect(isSafeUrl(entry.url)).toBe(entry.ts);
  }
});
