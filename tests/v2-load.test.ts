import { expect, test } from "bun:test";
import { loadPacket } from "../src/ruling/v2/load";
import type { PacketV2 } from "../src/ruling/v2/types";

const CATALOG = "https://github.com/maraxen/doquet/catalogs/ruling/v1";

function validChoicePacket(): PacketV2 {
  return {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: CATALOG,
    a2ui_version: "1.0",
    items: [
      {
        item_id: "item-1",
        inputs_sha256: "abc123",
        facets: { date: "2026-06-14", n: 2, probe: false },
        ruling: {
          kind: "choice",
          choices: [
            { value: "promote", label: "Promote", key: "y", swipe: "right" },
            { value: "defer", label: "Defer", key: "h", swipe: "left" },
          ],
          note: "optional",
        },
        data: { item: { title: "A card" } },
        card: [
          { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["body", "link"] },
          { id: "body", component: "Text", text: "Hello" },
          {
            id: "link",
            component: "OpenLink",
            url: "https://example.com/docs",
            label: "Docs",
            action: { event: { name: "open" } },
          },
        ],
      },
    ],
  };
}

function expectLoadError(
  raw: unknown,
  code: string,
  offender: string,
): void {
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.code).toBe(code);
  expect(result.errors[0]?.message).toContain(offender);
}

test("a valid choice packet loads with translated === false", () => {
  const packet = validChoicePacket();
  const result = loadPacket(packet);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.translated).toBe(false);
  expect(result.packet.schema).toBe("doquet/2");
  expect(result.packet.items[0]?.ruling.kind).toBe("choice");
});

test("unsupported_schema: a packet whose schema is not doquet/2 is refused", () => {
  const raw = { ...validChoicePacket(), schema: "doquet/1" };
  expectLoadError(raw, "unsupported_schema", "doquet/1");
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.path).toBe("$.schema");
});

test("unsupported_a2ui_version: a2ui_version other than 1.0 is refused", () => {
  const raw = { ...validChoicePacket(), a2ui_version: "0.9" };
  expectLoadError(raw, "unsupported_a2ui_version", "0.9");
});

test("unknown_catalog: a catalog id other than the ruling catalog is refused", () => {
  const raw = { ...validChoicePacket(), catalog: "https://example.com/other-catalog" };
  expectLoadError(raw, "unknown_catalog", "https://example.com/other-catalog");
});

test("ruling_in_data: a packet that sets data.ruling is refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [{ ...item, data: { ...item.data, ruling: { status: "ruled", value: "promote" } } }],
  };
  expectLoadError(raw, "ruling_in_data", "ruling");
});

test("duplicate_id: two components sharing an id are refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      {
        ...item,
        card: [
          { id: "root", component: "Card", children: ["body"] },
          { id: "body", component: "Text", text: "one" },
          { id: "body", component: "Text", text: "two" },
        ],
      },
    ],
  };
  expectLoadError(raw, "duplicate_id", "body");
});

test("missing_root: a card tree with no component id root is refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      {
        ...item,
        card: [{ id: "body", component: "Text", text: "Hello" }],
      },
    ],
  };
  expectLoadError(raw, "missing_root", "root");
});

test("dangling_child: a children id that does not resolve is refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      {
        ...item,
        card: [{ id: "root", component: "Card", children: ["ghost"] }],
      },
    ],
  };
  expectLoadError(raw, "dangling_child", "ghost");
});

test("dangling_child: a child id that does not resolve is refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      {
        ...item,
        card: [
          { id: "root", component: "Reveal", when: true, child: "missing-child" },
        ],
      },
    ],
  };
  expectLoadError(raw, "dangling_child", "missing-child");
});

test("cycle: a child reference loop is refused and names a component id", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      {
        ...item,
        card: [
          { id: "root", component: "Card", children: ["loop"] },
          { id: "loop", component: "Column", children: ["root"] },
        ],
      },
    ],
  };
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.code).toBe("cycle");
  const message = result.errors[0]?.message ?? "";
  expect(message.includes("root") || message.includes("loop")).toBe(true);
});

test("unknown_action: an action event name other than rule, open or copy is refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      {
        ...item,
        card: [
          { id: "root", component: "Card", children: ["btn"] },
          {
            id: "btn",
            component: "OpenLink",
            url: "https://example.com",
            action: { event: { name: "submit" } },
          },
        ],
      },
    ],
  };
  expectLoadError(raw, "unknown_action", "submit");
});

test("key_collision: two choices sharing a key are refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      {
        ...item,
        ruling: {
          kind: "choice" as const,
          choices: [
            { value: "promote", label: "Promote", key: "y" },
            { value: "defer", label: "Defer", key: "y" },
          ],
        },
      },
    ],
  };
  expectLoadError(raw, "key_collision", "y");
});

test("swipe_collision: two choices sharing a swipe direction are refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      {
        ...item,
        ruling: {
          kind: "choice" as const,
          choices: [
            { value: "promote", label: "Promote", swipe: "left" as const },
            { value: "defer", label: "Defer", swipe: "left" as const },
          ],
        },
      },
    ],
  };
  expectLoadError(raw, "swipe_collision", "left");
});

test("bad_url: an OpenLink javascript URL is refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      {
        ...item,
        card: [
          { id: "root", component: "Card", children: ["link"] },
          { id: "link", component: "OpenLink", url: "javascript:alert(1)", label: "Bad" },
        ],
      },
    ],
  };
  expectLoadError(raw, "bad_url", "javascript:alert(1)");
});

test("the loader collects every error rather than stopping at the first", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    a2ui_version: "0.9",
    catalog: "https://example.com/other-catalog",
    items: [
      {
        ...item,
        data: { ...item.data, ruling: { status: "unruled", value: null } },
        card: [
          { id: "root", component: "Card", children: ["ghost"] },
          { id: "dup", component: "Text", text: "a" },
          { id: "dup", component: "Text", text: "b" },
        ],
      },
    ],
  };
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.errors.map((error) => error.code);
  expect(codes).toContain("unsupported_a2ui_version");
  expect(codes).toContain("unknown_catalog");
  expect(codes).toContain("ruling_in_data");
  expect(codes).toContain("duplicate_id");
  expect(codes).toContain("dangling_child");
});
