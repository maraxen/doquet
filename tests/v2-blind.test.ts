import { expect, test } from "bun:test";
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
      { id: "root", component: "Card", children: ["body", "reveal"] },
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
