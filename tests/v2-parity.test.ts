import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadPacket } from "../src/ruling/v2/load";
import type { LoadErrorCode } from "../src/ruling/v2/types";

const FIXTURE_DIR = join(import.meta.dir, "..", "fixtures", "ruling", "v2-parity");

/** Codes the parity fixtures do not cover: v1/garbage input, language-dependent nesting, Python-only size. */
const EXCLUDED_CODES: readonly LoadErrorCode[] = [
  "unsupported_schema",
  "nesting_too_deep",
  "packet_too_large",
];

/**
 * Extra LoadErrorCodes a refuse fixture may emit besides `expect.refuse`.
 * The fixture format records a single code; this map is the only place extras are allowed.
 */
const ALLOWED_EXTRA_CODES: Readonly<Record<string, readonly LoadErrorCode[]>> = {
  "props-reserved-prop.json": ["bad_props"],
};

const ALL_CODES: readonly LoadErrorCode[] = [
  "unsupported_schema",
  "unsupported_a2ui_version",
  "unknown_catalog",
  "ruling_in_data",
  "duplicate_id",
  "missing_root",
  "dangling_child",
  "cycle",
  "shared_child",
  "unknown_component",
  "unknown_function",
  "unknown_action",
  "reserved_prop",
  "bad_props",
  "key_collision",
  "swipe_collision",
  "bad_url",
  "bad_ruling",
  "blind_leak",
  "missing_packet_id",
  "duplicate_item",
  "duplicate_view",
  "bad_default_view",
  "nesting_too_deep",
  "too_many_items",
  "too_many_nodes",
  "packet_too_large",
];

type FixtureExpect = "accept" | { refuse: LoadErrorCode };

type ParityFixture = {
  name: string;
  expect: FixtureExpect;
  packet: unknown;
};

function isRefuse(value: unknown): value is { refuse: LoadErrorCode } {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { refuse?: unknown }).refuse === "string"
  );
}

function loadFixtures(): Array<{ file: string; fixture: ParityFixture }> {
  const files = readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
  return files.map((file) => {
    const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, file), "utf8")) as ParityFixture;
    return { file, fixture: raw };
  });
}

const fixtures = loadFixtures();

for (const { file, fixture } of fixtures) {
  test(`${file}: ${fixture.name}`, () => {
    expect(typeof fixture.name).toBe("string");
    expect(fixture.packet).toBeDefined();
    const result = loadPacket(fixture.packet);
    if (fixture.expect === "accept") {
      expect(result.ok).toBe(true);
      return;
    }
    expect(isRefuse(fixture.expect)).toBe(true);
    if (!isRefuse(fixture.expect)) return;
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const actualCodes = [...new Set(result.errors.map((error) => error.code))].sort();
    const expectedCodes = [
      ...new Set<LoadErrorCode>([fixture.expect.refuse, ...(ALLOWED_EXTRA_CODES[file] ?? [])]),
    ].sort();
    expect(actualCodes).toEqual(expectedCodes);
  });
}

test("every reachable LoadErrorCode has a refuse fixture", () => {
  const refused = new Set<string>();
  for (const { fixture } of fixtures) {
    if (isRefuse(fixture.expect)) refused.add(fixture.expect.refuse);
  }
  const reachable = ALL_CODES.filter((code) => !EXCLUDED_CODES.includes(code));
  for (const code of reachable) {
    expect(refused.has(code)).toBe(true);
  }
});
