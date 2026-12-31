import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertBlindSafePacket,
  BlindIsolationError,
  BLIND_IDENTITY_KEYS,
  FORBIDDEN_SHOW_KEYS,
  foldBlindKey,
} from "../src/ruling/blind-filter";
import { findBlindLeaks } from "../src/ruling/v2/blind";
import { loadPacket } from "../src/ruling/v2/load";
import type { PacketV2 } from "../src/ruling/v2/types";

const CATALOG = "https://github.com/maraxen/doquet/catalogs/ruling/v1";

function cleanBlindPacket(): PacketV2 {
  return {
    schema: "doquet/2",
    epistemic_mode: "blind",
    catalog: CATALOG,
    a2ui_version: "1.0",
    packet_id: "pkt-v2-blind",
    items: [
      {
        item_id: "item-1",
        inputs_sha256: "abc123",
        facets: { deck: "alpha", surface: "prose", adapter: "plain", feature: "tone" },
        ruling: {
          kind: "choice",
          choices: [
            { value: "promote", label: "Promote", key: "y" },
            { value: "defer", label: "Defer", key: "h" },
          ],
        },
        data: { item: { title: "A card" } },
        card: [
          { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["body"] },
          { id: "body", component: "Text", text: "Hello" },
        ],
      },
    ],
  };
}

function withItem(overrides: Record<string, unknown>, mode: "blind" | "triage" = "blind"): PacketV2 {
  const packet = cleanBlindPacket();
  const item = packet.items[0]!;
  return {
    ...packet,
    epistemic_mode: mode,
    items: [{ ...item, ...overrides } as PacketV2["items"][number]],
  };
}

function leakyItem(): Record<string, unknown> {
  return {
    facets: {
      deck: "alpha",
      severity: "high",
      date: "2026-06-14",
      prediction: "promote",
    },
    data: {
      item: { title: "A card", prediction: "promote" },
      agent: { suggested: "promote" },
    },
    card: [
      { id: "root", component: "Card", children: ["sugg", "reveal"] },
      {
        id: "sugg",
        component: "Suggestion",
        value: { "@path": "/agent/suggested" },
        text: "Agent suggests promote",
      },
      {
        id: "reveal",
        component: "Reveal",
        when: {
          "@call": "and",
          args: {
            x: { "@path": "/agent/x" },
            values: [
              { "@call": "agreesWithSuggestion" },
              { "@call": "isRuledAs", args: { value: "promote" } },
            ],
          },
        },
        child: "body",
      },
      { id: "body", component: "Text", text: "Hello" },
    ],
  };
}

function expectBlindRefusal(raw: unknown, path: string, offender: string): void {
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.code === "blind_leak" && error.path === path);
  expect(match).toBeDefined();
  expect(match?.path).toBe(path);
  expect(match?.message.toLowerCase()).toContain(offender.toLowerCase());

  const leaks = findBlindLeaks(raw as PacketV2);
  expect(leaks.length).toBeGreaterThan(0);
  expect(leaks.every((error) => error.code === "blind_leak")).toBe(true);
  expect(leaks.some((error) => error.path === path)).toBe(true);
}

test("a clean blind packet passes findBlindLeaks and loadPacket", () => {
  const packet = cleanBlindPacket();
  expect(findBlindLeaks(packet)).toEqual([]);
  const result = loadPacket(packet);
  expect(result.ok).toBe(true);
});

test("blind_leak: non-empty /agent is refused", () => {
  const raw = withItem({ data: { item: { title: "A card" }, agent: { suggested: "promote" } } });
  expectBlindRefusal(raw, "$.items[0].data.agent", "agent");
});

test("blind_leak: a Suggestion node is refused", () => {
  const raw = withItem({
    card: [
      { id: "root", component: "Card", children: ["sugg"] },
      {
        id: "sugg",
        component: "Suggestion",
        value: "promote",
        text: "Agent suggests promote",
      },
    ],
  });
  expectBlindRefusal(raw, "$.items[0].card[1]", "Suggestion");
});

test("blind_leak: an agreesWithSuggestion call is refused", () => {
  const raw = withItem({
    card: [
      {
        id: "root",
        component: "Reveal",
        when: { "@call": "agreesWithSuggestion" },
        child: "body",
      },
      { id: "body", component: "Text", text: "Hello" },
    ],
  });
  expectBlindRefusal(raw, "$.items[0].card[0].when", "agreesWithSuggestion");
});

test("blind_leak: an isRuledAs call is refused", () => {
  const raw = withItem({
    card: [
      {
        id: "root",
        component: "Reveal",
        when: { "@call": "isRuledAs", args: { value: "promote" } },
        child: "body",
      },
      { id: "body", component: "Text", text: "Hello" },
    ],
  });
  expectBlindRefusal(raw, "$.items[0].card[0].when", "isRuledAs");
});

test("blind_leak: a binding to /agent/x nested inside Reveal.when args is refused", () => {
  const raw = withItem({
    card: [
      { id: "root", component: "Card", children: ["reveal"] },
      { id: "body", component: "Text", text: "Hello" },
      {
        id: "reveal",
        component: "Reveal",
        when: {
          "@call": "and",
          args: {
            x: { "@path": "/agent/x" },
            values: [true, true],
          },
        },
        child: "body",
      },
    ],
  });
  expectBlindRefusal(raw, "$.items[0].card[2].when.args.x", "/agent/x");
});

test("blind_leak: a facet key outside BlindFacets is refused", () => {
  const raw = withItem({
    facets: { deck: "alpha", surface: "prose", adapter: "plain", feature: "tone", severity: "high" },
  });
  expectBlindRefusal(raw, "$.items[0].facets.severity", "severity");
});

test("blind_leak: a forbidden key under /item is refused", () => {
  const raw = withItem({
    data: { item: { title: "A card", prediction: "promote" } },
  });
  expectBlindRefusal(raw, "$.items[0].data.item.prediction", "prediction");
});

test("blind_leak: a forbidden key under facets is refused", () => {
  const raw = withItem({
    facets: { deck: "alpha", prediction: "promote" },
  });
  expectBlindRefusal(raw, "$.items[0].facets.prediction", "prediction");
});

test("blind_leak: a non-identity facet key is refused", () => {
  const raw = withItem({
    facets: { deck: "alpha", surface: "prose", adapter: "plain", feature: "tone", date: "2026-06-14" },
  });
  expectBlindRefusal(raw, "$.items[0].facets.date", "date");
});

test("blind_leak: a nested forbidden key under /item is refused case-insensitively", () => {
  const raw = withItem({
    data: { item: { title: "A card", nested: { Prediction: "promote" } } },
  });
  expectBlindRefusal(raw, "$.items[0].data.item.nested.Prediction", "Prediction");
});

test("blind_leak: a v1 identity key anywhere in a blind item is refused", () => {
  const raw = withItem({
    data: { item: { title: "A card", extra: { subject_key: "hidden" } } },
  });
  expectBlindRefusal(raw, "$.items[0].data.item.extra.subject_key", "subject_key");
});

test("blind_leak: /agent, null agent and empty agent object are allowed", () => {
  expect(findBlindLeaks(withItem({ data: { item: { title: "A card" } } }))).toEqual([]);
  expect(findBlindLeaks(withItem({ data: { item: { title: "A card" }, agent: null } }))).toEqual([]);
  expect(findBlindLeaks(withItem({ data: { item: { title: "A card" }, agent: {} } }))).toEqual([]);
  expect(loadPacket(withItem({ data: { item: { title: "A card" }, agent: {} } })).ok).toBe(true);
});

test("a triage packet holding every leak still loads", () => {
  const raw = withItem(leakyItem(), "triage");
  const result = loadPacket(raw);
  expect(result.ok).toBe(true);
});

test("loadPacket does not call findBlindLeaks for triage packets", () => {
  const raw = withItem({ data: { item: { title: "A card" }, agent: { suggested: "promote" } } }, "triage");
  expect(findBlindLeaks(raw).length).toBeGreaterThan(0);
  expect(loadPacket(raw).ok).toBe(true);
});

test("blind_leak: a sibling data key with a binding to that root is refused", () => {
  const raw = withItem({
    data: { item: {}, agent: {}, hint: { prediction: "promote" } },
    card: [
      { id: "root", component: "Card", title: { "@path": "/hint/prediction" }, children: ["body"] },
      { id: "body", component: "Text", text: "Hello" },
    ],
  });
  expectBlindRefusal(raw, "$.items[0].data.hint", "hint");
  const leaks = findBlindLeaks(raw);
  expect(leaks.some((error) => error.path === "$.items[0].card[0].title")).toBe(true);
});

test("blind_leak: a binding to /hint/x is refused", () => {
  const raw = withItem({
    card: [
      { id: "root", component: "Card", title: { "@path": "/hint/x" }, children: ["body"] },
      { id: "body", component: "Text", text: "Hello" },
    ],
  });
  expectBlindRefusal(raw, "$.items[0].card[0].title", "/hint/x");
});

test("blind_leak: empty and slash @path bindings are refused", () => {
  for (const pointer of ["", "/"]) {
    const raw = withItem({
      card: [
        { id: "root", component: "Card", title: { "@path": pointer }, children: ["body"] },
        { id: "body", component: "Text", text: "Hello" },
      ],
    });
    const result = loadPacket(raw);
    expect(result.ok).toBe(false);
    if (result.ok) continue;
    const match = result.errors.find(
      (error) => error.code === "blind_leak" && error.path === "$.items[0].card[0].title",
    );
    expect(match).toBeDefined();
    expect(match?.message).toContain(pointer === "" ? '""' : '"/"');
    const leaks = findBlindLeaks(raw);
    expect(leaks.some((error) => error.path === "$.items[0].card[0].title")).toBe(true);
  }
});

test("blind_leak: a binding to /agent/ is refused", () => {
  const raw = withItem({
    card: [
      { id: "root", component: "Card", title: { "@path": "/agent/" }, children: ["body"] },
      { id: "body", component: "Text", text: "Hello" },
    ],
  });
  expectBlindRefusal(raw, "$.items[0].card[0].title", "/agent/");
});

test("blind allows /ruling/status, /mode and /facets/deck bindings", () => {
  const raw = withItem({
    card: [
      {
        id: "root",
        component: "Card",
        title: { "@path": "/ruling/status" },
        children: ["mode", "deck"],
      },
      { id: "mode", component: "Text", text: { "@path": "/mode" } },
      { id: "deck", component: "Text", text: { "@path": "/facets/deck" } },
    ],
  });
  expect(findBlindLeaks(raw)).toEqual([]);
  expect(loadPacket(raw).ok).toBe(true);
});

test("blind_leak: ſuggestion and PREDICTION keys under /item are refused", () => {
  const longS = withItem({
    data: { item: { title: "A card", ſuggestion: "promote" } },
  });
  expectBlindRefusal(longS, "$.items[0].data.item.ſuggestion", "ſuggestion");

  const upper = withItem({
    data: { item: { title: "A card", PREDICTION: "promote" } },
  });
  expectBlindRefusal(upper, "$.items[0].data.item.PREDICTION", "PREDICTION");
});

test("blind_leak: top-level seed, client_id_map and packet_salt are refused", () => {
  for (const key of ["seed", "client_id_map", "packet_salt"] as const) {
    const raw = { ...cleanBlindPacket(), [key]: key === "seed" ? 1 : { hidden: true } };
    expectBlindRefusal(raw, `$.${key}`, key);
  }
});

function reviewerProbePacket(): PacketV2 & Record<string, unknown> {
  const packet = cleanBlindPacket();
  const item = packet.items[0]!;
  return {
    ...packet,
    packet_id: "pkt-blind-probe",
    suggestion: "keep it",
    waivers: [{ code: "W1", target: "item-1", reason: "keep it" }],
    items: [
      {
        ...item,
        triage_meta: { suggestion: "keep it", predicted: "keep" },
        prediction: "keep",
        ruling: { ...item.ruling, suggested_value: "keep" },
      } as PacketV2["items"][number],
    ],
  };
}

test("blind_leak: the reviewer probe packet is refused", () => {
  const raw = reviewerProbePacket();
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "blind_leak")).toBe(true);
  expect(findBlindLeaks(raw).some((error) => error.code === "blind_leak")).toBe(true);
});

test("blind_leak: a forbidden key on any item field except card is refused", () => {
  const raw = withItem({ prediction: "keep" });
  expectBlindRefusal(raw, "$.items[0].prediction", "prediction");
});

test("blind_leak: item triage_meta is refused", () => {
  const raw = withItem({ triage_meta: { suggestion: "keep it", predicted: "keep" } });
  expectBlindRefusal(raw, "$.items[0].triage_meta", "triage_meta");
});

test("blind_leak: ruling.suggested_value is refused", () => {
  const packet = cleanBlindPacket();
  const item = packet.items[0]!;
  const raw = withItem({ ruling: { ...item.ruling, suggested_value: "keep" } });
  expectBlindRefusal(raw, "$.items[0].ruling.suggested_value", "suggested_value");
});

test("blind_leak: ruling.candidates is refused", () => {
  const packet = cleanBlindPacket();
  const item = packet.items[0]!;
  const raw = withItem({ ruling: { ...item.ruling, candidates: [{ figure_id: "f1" }] } });
  expectBlindRefusal(raw, "$.items[0].ruling.candidates", "candidates");
});

test("blind_leak: a top-level suggestion key is refused", () => {
  const raw = { ...cleanBlindPacket(), suggestion: "keep it" };
  expectBlindRefusal(raw, "$.suggestion", "suggestion");
});

test("blind_leak: non-empty waivers are refused", () => {
  const raw = { ...cleanBlindPacket(), waivers: [{ code: "W1" }] };
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "blind_leak")).toBe(true);
  expect(findBlindLeaks(raw as PacketV2).length).toBeGreaterThan(0);
});

test("blind_leak: empty waivers are allowed", () => {
  const raw = { ...cleanBlindPacket(), packet_id: "pkt-blind-empty-waivers", waivers: [] };
  expect(findBlindLeaks(raw as PacketV2)).toEqual([]);
});

test("blind_leak: an answers entry key outside the v1 allowlist is refused", () => {
  const raw = {
    ...cleanBlindPacket(),
    answers: { "item-1": { answer: { value: "promote" }, hint: "nope" } },
  };
  expectBlindRefusal(raw, "answers.item-1.hint", "hint");
});

test("blind_leak: a forbidden key inside answers is refused", () => {
  const raw = {
    ...cleanBlindPacket(),
    answers: { "item-1": { answer: { verdict: "pass" } } },
  };
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "blind_leak")).toBe(true);
});

test("blind_leak: a saved_answers entry key outside the v1 allowlist is refused", () => {
  const raw = {
    ...cleanBlindPacket(),
    saved_answers: [{ item_id: "item-1", answer: { value: "promote" }, hint: "nope" }],
  };
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "blind_leak")).toBe(true);
});

test("findBlindLeaks maps a deep chain to nesting_too_deep", () => {
  let nested: Record<string, unknown> = { title: "A card" };
  for (let i = 0; i < 20000; i++) nested = { n: nested };
  const raw = withItem({ data: { item: nested } });
  const leaks = findBlindLeaks(raw);
  expect(leaks.some((error) => error.code === "nesting_too_deep" || error.message.includes("nesting"))).toBe(
    true,
  );
});

test("H1: blind v2 sheet_items identity keys and extra keys are refused", () => {
  for (const extra of [
    { subject_key: "SECRET-SUBJECT" },
    { client_id_map: { a: "b" } },
    { packet_salt: "salt" },
    { SUBJECT_KEY: "SECRET" },
    { suggestion: "keep" },
    { note: "extra" },
  ]) {
    const raw = {
      ...cleanBlindPacket(),
      sheet_items: [{ item_id: "s1", text: "offline", ...extra }],
    };
    const result = loadPacket(raw);
    expect(result.ok).toBe(false);
    if (result.ok) continue;
    expect(result.errors.some((error) => error.code === "blind_leak")).toBe(true);
    expect(findBlindLeaks(raw as PacketV2).length).toBeGreaterThan(0);
  }
  const cleanSheet = {
    ...cleanBlindPacket(),
    sheet_items: [{ item_id: "s1", text: "offline figure" }],
  };
  expect(findBlindLeaks(cleanSheet as PacketV2)).toEqual([]);
  expect(loadPacket(cleanSheet).ok).toBe(true);
});

test("H2: a reviewer's quote and note inside saved answers are allowed", () => {
  const answers = {
    ...cleanBlindPacket(),
    answers: { "item-1": { answer: { action: "ack", quote: "verbatim reviewer quote", note: "ok" }, rev: 1 } },
  };
  expect(findBlindLeaks(answers as PacketV2)).toEqual([]);
  expect(loadPacket(answers).ok).toBe(true);

  const saved = {
    ...cleanBlindPacket(),
    saved_answers: [{ item_id: "item-1", answer: { action: "ack", quote: "verbatim" }, rev: 1 }],
  };
  expect(findBlindLeaks(saved as PacketV2)).toEqual([]);
  expect(loadPacket(saved).ok).toBe(true);

  const judgeQuote = withItem({ data: { item: { title: "A card", quote: "judge said keep" } } });
  expectBlindRefusal(judgeQuote, "$.items[0].data.item.quote", "quote");
});

test("M2/L1: fullwidth and zero-width forbidden keys are refused on v2", () => {
  const fullwidth = withItem({ data: { item: { title: "A card", "ｖｅｒｄｉｃｔ": "keep" } } });
  expectBlindRefusal(fullwidth, "$.items[0].data.item.ｖｅｒｄｉｃｔ", "ｖｅｒｄｉｃｔ");
  const zw = withItem({ data: { item: { title: "A card", "verdict\u200b": "keep" } } });
  expectBlindRefusal(zw, "$.items[0].data.item.verdict\u200b", "verdict");
});

test("M3: data.item.suggested is refused on a blind packet", () => {
  const raw = withItem({
    data: { item: { title: "A card", suggested: "promote" } },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["body"] },
      { id: "body", component: "Text", text: { "@path": "/item/suggested" } },
    ],
  });
  expectBlindRefusal(raw, "$.items[0].data.item.suggested", "suggested");
});

test("A2-1: non-text quote or note inside a saved answer is refused", () => {
  const quoteObject = {
    ...cleanBlindPacket(),
    answers: { "item-1": { answer: { action: "ack", quote: { judge_quote: "LEAK" } }, rev: 1 } },
  };
  expect(findBlindLeaks(quoteObject as PacketV2).length).toBeGreaterThan(0);
  expect(loadPacket(quoteObject).ok).toBe(false);

  const noteObject = {
    ...cleanBlindPacket(),
    answers: { "item-1": { answer: { action: "ack", note: { verdict: "LEAK" } }, rev: 1 } },
  };
  expect(findBlindLeaks(noteObject as PacketV2).length).toBeGreaterThan(0);
  expect(loadPacket(noteObject).ok).toBe(false);

  const savedQuoteObject = {
    ...cleanBlindPacket(),
    saved_answers: [{ item_id: "item-1", answer: { action: "ack", quote: { suggested: "x" } }, rev: 1 }],
  };
  expect(findBlindLeaks(savedQuoteObject as PacketV2).length).toBeGreaterThan(0);
  expect(loadPacket(savedQuoteObject).ok).toBe(false);

  const textStillOk = {
    ...cleanBlindPacket(),
    answers: { "item-1": { answer: { action: "ack", quote: "verbatim", note: "ok" }, rev: 1 } },
  };
  expect(findBlindLeaks(textStillOk as PacketV2)).toEqual([]);
  expect(loadPacket(textStillOk).ok).toBe(true);

  const nullStillOk = {
    ...cleanBlindPacket(),
    answers: { "item-1": { answer: { action: "ack", quote: null, note: null }, rev: 1 } },
  };
  expect(findBlindLeaks(nullStillOk as PacketV2)).toEqual([]);
  expect(loadPacket(nullStillOk).ok).toBe(true);
});

test("A2-4: identity keys are refused at any depth of every top-level key except items", () => {
  const raw = { ...cleanBlindPacket(), meta: { subject_key: "SECRET-SUBJECT" } };
  expectBlindRefusal(raw, "$.meta.subject_key", "subject_key");
});

test("a forbidden key hidden behind an invisible character is refused", () => {
  for (const ch of ["\u034f", "\ufe0f", "\u3164", "\u{e0100}"]) {
    const key = `ver${ch}dict`;
    expectBlindRefusal(withItem({ data: { item: { title: "A card", [key]: "keep" } } }), `$.items[0].data.item.${key}`, key);
  }
});

test("a forbidden key disguised by NUL, U+2800, a space, a tab or U+3000 is refused", () => {
  for (const ch of ["\u0000", "\u2800", " ", "\t", "\u3000"]) {
    for (const key of [`ver${ch}dict`, `verdict${ch}`, `${ch}verdict`]) {
      expectBlindRefusal(withItem({ data: { item: { title: "A card", [key]: "keep" } } }), `$.items[0].data.item.${key}`, key);
    }
  }
});

test("the wider fold leaves every forbidden and identity key unchanged", () => {
  for (const key of [...FORBIDDEN_SHOW_KEYS, ...BLIND_IDENTITY_KEYS]) {
    expect(foldBlindKey(key)).toBe(key);
  }
});

test("the fold removes exactly the code points in the shared fixture, which the Python fold also matches", () => {
  const { ranges } = JSON.parse(
    readFileSync(join(import.meta.dir, "../fixtures/ruling/blind-fold-ranges.json"), "utf8"),
  ) as { ranges: [string, string][] };
  const expected = new Set<number>();
  for (const [from, to] of ranges) {
    for (let c = parseInt(from, 16); c <= parseInt(to, 16); c++) expected.add(c);
  }
  const removed: number[] = [];
  for (let c = 0; c <= 0x10ffff; c++) {
    if (foldBlindKey(`a${String.fromCodePoint(c)}b`) === "ab") removed.push(c);
  }
  expect(removed.length).toBe(expected.size);
  expect(removed.every((c) => expected.has(c))).toBe(true);
});

test("the fold maps the same characters to plain letters as the Python fold", () => {
  const { letters } = JSON.parse(
    readFileSync(join(import.meta.dir, "../fixtures/ruling/blind-fold-ranges.json"), "utf8"),
  ) as { letters: { skip: [string, string]; count: number; sha256: string } };
  const [first, last] = letters.skip.map((code) => parseInt(code, 16)) as [number, number];
  const lines: string[] = [];
  for (let c = 0; c <= 0x10ffff; c++) {
    if (c >= first && c <= last) continue;
    const folded = foldBlindKey(String.fromCodePoint(c));
    if (/^[a-z_]+$/.test(folded)) lines.push(`${c.toString(16)}:${folded}\n`);
  }
  expect(lines.length).toBe(letters.count);
  expect(new Bun.CryptoHasher("sha256").update(lines.join("")).digest("hex")).toBe(letters.sha256);
});

test("the shared range list is exactly the invisible characters outside Cf, and all of them fold away", () => {
  const { ranges } = JSON.parse(
    readFileSync(join(import.meta.dir, "../fixtures/ruling/default-ignorable.json"), "utf8"),
  ) as { ranges: [string, string][] };
  const listed = new Set<number>();
  for (const [from, to] of ranges) {
    for (let c = parseInt(from, 16); c <= parseInt(to, 16); c++) listed.add(c);
  }
  const wrong: string[] = [];
  for (let c = 0; c <= 0x10ffff; c++) {
    const ch = String.fromCodePoint(c);
    const ignorable = /\p{Default_Ignorable_Code_Point}/u.test(ch) && !/\p{Cf}/u.test(ch);
    if (ignorable !== listed.has(c)) wrong.push(c.toString(16));
    if (listed.has(c) && foldBlindKey(`a${ch}b`) !== "ab") wrong.push(`fold ${c.toString(16)}`);
  }
  expect(wrong).toEqual([]);
});

const LOOSE = JSON.parse(
  readFileSync(join(import.meta.dir, "../fixtures/ruling/blind-loose-names.json"), "utf8"),
) as {
  forbidden: string[];
  identity: string[];
  top_level: string[];
  accepted: string[];
  answer_exception_accepted: string[];
  answer_refused: string[];
  folds: Record<string, string>;
};

function hasLeakNaming(raw: unknown, key: string): boolean {
  return findBlindLeaks(raw as PacketV2).some(
    (e) => e.code === "blind_leak" && e.message.includes(`"${key}"`),
  );
}

test("blind v2: near-miss forbidden names from the shared fixture are refused", () => {
  for (const key of LOOSE.forbidden) {
    const raw = withItem({ data: { item: { title: "A card", [key]: "keep" } } });
    expect(hasLeakNaming(raw, key)).toBe(true);
    expect(loadPacket(raw).ok).toBe(false);
  }
});

test("blind v2: near-miss identity names from the shared fixture are refused at any depth", () => {
  for (const key of LOOSE.identity) {
    expect(hasLeakNaming(withItem({ data: { item: { title: "A card", [key]: "x" } } }), key)).toBe(true);
  }
});

test("blind v2: near-miss top-level names from the shared fixture are refused", () => {
  for (const key of LOOSE.top_level) {
    const raw = { ...cleanBlindPacket(), [key]: key === "SEED" ? 1 : { hidden: true } };
    expect(hasLeakNaming(raw, key)).toBe(true);
  }
});

test("blind v2: accepted names from the shared fixture load with no leak", () => {
  for (const key of LOOSE.accepted) {
    const raw = withItem({ data: { item: { title: "A card", [key]: "keep" } } });
    expect(findBlindLeaks(raw as PacketV2)).toEqual([]);
    expect(loadPacket(raw).ok).toBe(true);
  }
});

test("blind v2: quote and note inside a saved answer stay allowed; near misses of them are refused", () => {
  for (const key of LOOSE.answer_exception_accepted) {
    const raw = { ...cleanBlindPacket(), answers: { "item-1": { answer: { action: "ack", [key]: "text" }, rev: 1 } } };
    expect(findBlindLeaks(raw as PacketV2)).toEqual([]);
  }
  for (const key of LOOSE.answer_refused) {
    const raw = { ...cleanBlindPacket(), answers: { "item-1": { answer: { action: "ack", [key]: "text" }, rev: 1 } } };
    expect(hasLeakNaming(raw, key)).toBe(true);
  }
});

test("blind v1: near-miss forbidden and identity names are refused, accepted names load", () => {
  const v1 = (extra: Record<string, unknown>, where: "show" | "item") => ({
    epistemic_mode: "blind",
    packet_id: "pkt-v1-loose",
    items: [where === "show" ? { client_id: "c1", show: { text: "t", ...extra } } : { client_id: "c1", show: { text: "t" }, ...extra }],
  });
  for (const key of LOOSE.forbidden) {
    expect(() => assertBlindSafePacket(v1({ [key]: "keep" }, "show"))).toThrow();
  }
  for (const key of LOOSE.identity) {
    expect(() => assertBlindSafePacket(v1({ [key]: "x" }, "item"))).toThrow();
  }
  for (const key of LOOSE.accepted) {
    expect(() => assertBlindSafePacket(v1({ [key]: "keep" }, "show"))).not.toThrow();
  }
});

test("the loose fold of the shared sample keys gives the expected key", async () => {
  const mod = (await import("../src/ruling/blind-filter")) as unknown as {
    looseBlindKey: (key: string) => string;
  };
  for (const [key, expected] of Object.entries(LOOSE.folds)) {
    expect(mod.looseBlindKey(key)).toBe(expected);
  }
});

// Data positions: their direct keys are item ids, tag names and option values, compared exactly.
const DATA_POSITIONS: { name: string; good: unknown; make: (key: string, value: unknown) => unknown }[] = [
  { name: "revs", good: 1, make: (k, v) => ({ ...cleanBlindPacket(), revs: { [k]: v } }) },
  {
    name: "answers",
    good: { answer: { action: "ack" }, rev: 1 },
    make: (k, v) => ({ ...cleanBlindPacket(), answers: { [k]: v } }),
  },
  {
    name: "saved_answers as an object",
    good: { answer: { action: "ack" }, rev: 1 },
    make: (k, v) => ({ ...cleanBlindPacket(), saved_answers: { [k]: v } }),
  },
  {
    name: "answer.tags",
    good: true,
    make: (k, v) => ({
      ...cleanBlindPacket(),
      answers: { "item-1": { answer: { action: "ack", tags: { [k]: v } }, rev: 1 } },
    }),
  },
  {
    name: "ruling.labels",
    good: "Keep",
    make: (k, v) => withItem({ ruling: { kind: "choice", labels: { [k]: v } } }),
  },
];

function leakNames(raw: unknown, key: string): boolean {
  return findBlindLeaks(raw as PacketV2).some((e) => e.code === "blind_leak" && e.message.includes(`"${key}"`));
}

test("data positions accept item ids and tag names that are near misses of a name", () => {
  for (const pos of DATA_POSITIONS) {
    for (const key of ["finding-id", "subject-key"]) {
      expect({ pos: pos.name, leaks: findBlindLeaks(pos.make(key, pos.good) as PacketV2) }).toEqual({
        pos: pos.name,
        leaks: [],
      });
    }
  }
});

const ANSWER_POSITIONS = ["answers", "saved_answers as an object"];

test("an item id in answers may equal a forbidden name", () => {
  for (const pos of DATA_POSITIONS.filter((p) => ANSWER_POSITIONS.includes(p.name))) {
    expect(findBlindLeaks(pos.make("source", pos.good) as PacketV2)).toEqual([]);
  }
  expect(() =>
    assertBlindSafePacket({ epistemic_mode: "blind", packet_id: "p", items: [], answers: { source: { answer: { action: "ack" } } } }),
  ).not.toThrow();
});

test("other data positions still refuse an exact forbidden name", () => {
  for (const pos of DATA_POSITIONS.filter((p) => !ANSWER_POSITIONS.includes(p.name))) {
    expect({ pos: pos.name, refused: leakNames(pos.make("source", pos.good), "source") }).toEqual({
      pos: pos.name,
      refused: true,
    });
  }
});

test("below a data position the loose match still applies", () => {
  const nested = { x: { suggestedLabel: 1 } };
  for (const pos of DATA_POSITIONS) {
    const value = pos.name === "answers" || pos.name === "saved_answers as an object"
      ? { answer: { action: "ack", x: { suggestedLabel: 1 } }, rev: 1 }
      : nested;
    expect({ pos: pos.name, refused: leakNames(pos.make("finding-id", value), "suggestedLabel") }).toEqual({
      pos: pos.name,
      refused: true,
    });
  }
});

test("a made-up labels object outside ruling is still checked loosely", () => {
  expect(leakNames(withItem({ data: { item: { title: "A card", labels: { "finding-id": 1 } } } }), "finding-id")).toBe(true);
  expect(leakNames(withItem({ labels: { "finding-id": 1 } }), "finding-id")).toBe(true);
});

test("waivers follow the loose match: a near miss with content is refused, null and empty lists are allowed", () => {
  expect(leakNames({ ...cleanBlindPacket(), Waivers: [{ x: 1 }] }, "Waivers")).toBe(true);
  expect(leakNames({ ...cleanBlindPacket(), waiver_s: ["x"] }, "waiver_s")).toBe(true);
  for (const extra of [{ waivers: null }, { waivers: [] }, { Waivers: [] }]) {
    expect(findBlindLeaks({ ...cleanBlindPacket(), ...extra } as PacketV2)).toEqual([]);
  }
});

const V1_BASE = { epistemic_mode: "blind", packet_id: "pkt-v1-follow-up", items: [] };

test("blind v1: near-miss top-level names are refused", () => {
  for (const key of LOOSE.top_level) {
    expect(() => assertBlindSafePacket({ ...V1_BASE, [key]: key === "SEED" ? 1 : { hidden: true } })).toThrow();
  }
});

test("blind v1: near-miss answer names are refused, quote and note are not", () => {
  for (const key of LOOSE.answer_refused) {
    expect(() =>
      assertBlindSafePacket({ ...V1_BASE, answers: { "item-1": { answer: { action: "ack", [key]: "text" } } } }),
    ).toThrow();
  }
  for (const key of LOOSE.answer_exception_accepted) {
    expect(() =>
      assertBlindSafePacket({ ...V1_BASE, answers: { "item-1": { answer: { action: "ack", [key]: "text" } } } }),
    ).not.toThrow();
  }
});

test("blind v1: data positions and waivers follow the same rules", () => {
  expect(() => assertBlindSafePacket({ ...V1_BASE, revs: { "finding-id": 1 } })).not.toThrow();
  expect(() => assertBlindSafePacket({ ...V1_BASE, revs: { source: 1 } })).toThrow();
  expect(() => assertBlindSafePacket({ ...V1_BASE, revs: { "finding-id": { x: { suggestedLabel: 1 } } } })).toThrow();
  expect(() =>
    assertBlindSafePacket({ ...V1_BASE, answers: { "item-1": { answer: { action: "ack", tags: { "finding-id": true } } } } }),
  ).not.toThrow();
  expect(() =>
    assertBlindSafePacket({
      ...V1_BASE,
      items: [{ client_id: "c1", show: { text: "t" }, ruling: { labels: { "finding-id": "Keep" } } }],
    }),
  ).not.toThrow();
  expect(() => assertBlindSafePacket({ ...V1_BASE, Waivers: [{ x: 1 }] })).toThrow();
  expect(() => assertBlindSafePacket({ ...V1_BASE, waiver_s: ["x"] })).toThrow();
  expect(() => assertBlindSafePacket({ ...V1_BASE, waivers: [] })).not.toThrow();
  expect(() => assertBlindSafePacket({ ...V1_BASE, waivers: null })).not.toThrow();
});

// Prefilled answers: a blind item may not carry a verdict or rewrite the page would select on open.
const PREFILL_TAGS = { kind: "tags", tags: ["claim_scope"], severities: ["clear", "mild"] };
const PREFILLED_VERDICTS: unknown[] = [{ claim_scope: "clear" }, {}, "keep"];
const PREFILLED_REWRITES: unknown[] = ["Scoped prose default.", " ", 0];

test("blind v2: a prefilled verdict on an item is refused, an empty one included", () => {
  for (const value of PREFILLED_VERDICTS) {
    const raw = withItem({ ruling: { ...PREFILL_TAGS, default_verdicts: value } });
    expect(hasLeakNaming(raw, "default_verdicts")).toBe(true);
    expect(loadPacket(raw).ok).toBe(false);
  }
});

test("blind v2: a prefilled rewrite on an item is refused unless it is null or empty", () => {
  for (const value of PREFILLED_REWRITES) {
    const raw = withItem({ ruling: { ...PREFILL_TAGS, default_rewrite: value } });
    expect(hasLeakNaming(raw, "default_rewrite")).toBe(true);
  }
  for (const ruling of [
    { ...PREFILL_TAGS },
    { ...PREFILL_TAGS, default_verdicts: null, default_rewrite: null },
    { ...PREFILL_TAGS, default_rewrite: "" },
  ]) {
    expect(findBlindLeaks(withItem({ ruling }))).toEqual([]);
  }
});

test("triage v2: a prefilled verdict and rewrite are not refused", () => {
  const raw = withItem(
    { ruling: { ...PREFILL_TAGS, default_verdicts: { claim_scope: "clear" }, default_rewrite: "Kept." } },
    "triage",
  );
  expect(loadPacket(raw).ok).toBe(true);
});

// The refusal a v1 blind packet gets, so a test can check its reason and path, not just that it throws.
function v1Refusal(packet: unknown): BlindIsolationError {
  try {
    assertBlindSafePacket(packet);
  } catch (err) {
    if (err instanceof BlindIsolationError) return err;
    throw err;
  }
  throw new Error("expected the blind v1 packet to be refused");
}

test("blind v1: a prefilled verdict or rewrite in an item's answer is refused with its key; null and empty are not", () => {
  const v1Item = (answer: Record<string, unknown>) => ({
    epistemic_mode: "blind",
    packet_id: "pkt-v1-prefill",
    items: [{ client_id: "c1", show: { text: "t" }, answer }],
  });
  const refused: [Record<string, unknown>, string][] = [
    [{ default_verdicts: { x: "minor" } }, "default_verdicts"],
    [{ default_verdicts: {} }, "default_verdicts"],
    [{ default_rewrite: "abc" }, "default_rewrite"],
  ];
  for (const [answer, key] of refused) {
    const err = v1Refusal(v1Item(answer));
    expect(err.reason).toBe("forbidden_key");
    expect(err.path).toBe(`items[0].answer.${key}`);
  }
  for (const answer of [{ default_verdicts: null, default_rewrite: "" }, { kind: "tags" }]) {
    expect(() => assertBlindSafePacket(v1Item(answer))).not.toThrow();
  }
});

test("blind v1: a saved answer whose epistemic_mode is not blind is refused, with its path", () => {
  const entry = { answer: { action: "ack" }, rev: 1, epistemic_mode: "triage" };
  const cases: [Record<string, unknown>, string][] = [
    [{ answers: { "item-1": entry } }, "answers.item-1.epistemic_mode"],
    [{ saved_answers: [{ item_id: "item-1", ...entry }] }, "saved_answers[0].epistemic_mode"],
    [{ saved_answers: { "item-1": entry } }, "saved_answers.item-1.epistemic_mode"],
  ];
  for (const [extra, path] of cases) {
    const err = v1Refusal({ ...V1_BASE, ...extra });
    expect(err.reason).toBe("forbidden_key");
    expect(err.path).toBe(path);
  }
});

test("blind v1: a saved answer whose epistemic_mode is blind, null or absent is accepted", () => {
  for (const mode of ["blind", null, undefined]) {
    const entry = { answer: { action: "ack" }, rev: 1, epistemic_mode: mode };
    expect(() => assertBlindSafePacket({ ...V1_BASE, answers: { "item-1": entry } })).not.toThrow();
    expect(() => assertBlindSafePacket({ ...V1_BASE, saved_answers: [{ item_id: "item-1", ...entry }] })).not.toThrow();
    expect(() => assertBlindSafePacket({ ...V1_BASE, saved_answers: { "item-1": entry } })).not.toThrow();
  }
});

test("blind v2: a saved answer whose epistemic_mode is not exactly blind is refused, in every shape", () => {
  for (const mode of ["triage", "promoted_relayed", "Blind"]) {
    const entry = { answer: { action: "ack" }, rev: 1, epistemic_mode: mode };
    const shapes: Record<string, unknown>[] = [
      { answers: { "item-1": entry } },
      { saved_answers: [{ item_id: "item-1", ...entry }] },
      { saved_answers: { "item-1": entry } },
    ];
    for (const extra of shapes) {
      const leaks = findBlindLeaks({ ...cleanBlindPacket(), ...extra } as PacketV2);
      expect(leaks.some((e) => e.code === "blind_leak" && e.path?.endsWith(".epistemic_mode"))).toBe(true);
    }
  }
});

test("blind v2: a saved answer whose epistemic_mode is blind, null or absent is accepted", () => {
  for (const mode of ["blind", null, undefined]) {
    const entry = { answer: { action: "ack" }, rev: 1, epistemic_mode: mode };
    expect(findBlindLeaks({ ...cleanBlindPacket(), answers: { "item-1": entry } } as PacketV2)).toEqual([]);
    expect(findBlindLeaks({ ...cleanBlindPacket(), saved_answers: [{ item_id: "item-1", ...entry }] } as PacketV2)).toEqual([]);
    expect(findBlindLeaks({ ...cleanBlindPacket(), saved_answers: { "item-1": entry } } as PacketV2)).toEqual([]);
  }
});

test("triage v2: a saved answer with epistemic_mode triage loads as before", () => {
  const raw = {
    ...withItem({}, "triage"),
    answers: { "item-1": { answer: { action: "ack" }, rev: 1, epistemic_mode: "triage" } },
  };
  expect(loadPacket(raw).ok).toBe(true);
});
