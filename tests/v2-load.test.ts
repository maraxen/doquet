import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isSafeUrl, loadPacket, loadReply, packetFromReply } from "../src/ruling/v2/load";
import type { PacketV2 } from "../src/ruling/v2/types";

const CATALOG = "https://github.com/maraxen/doquet/catalogs/ruling/v1";

const REFUSED_URLS = [
  "java\tscript:alert(1)",
  "\u0001javascript:x",
  " javascript:x",
  "JAVASCRIPT:x",
  "data:text/html,x",
  "file:///etc/passwd",
  "mailto:a@b",
  "//evil.com",
  "\\\\evil.com",
  "/\\evil.com",
];

const ACCEPTED_URLS = [
  "https://ok.example",
  "http://ok.example",
  "/relative/path",
  "relative",
  "#frag",
];

function validChoicePacket(): PacketV2 {
  return {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: CATALOG,
    a2ui_version: "1.0",
    packet_id: "pkt-v2-load",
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

function packetWithItem(overrides: Record<string, unknown>): unknown {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  return {
    ...packet,
    items: [{ ...item, ...overrides }],
  };
}

function packetWithRuling(ruling: unknown): unknown {
  return packetWithItem({ ruling });
}

function packetWithOpenLink(url: unknown): unknown {
  return packetWithItem({
    card: [
      { id: "root", component: "Card", children: ["link"] },
      { id: "link", component: "OpenLink", url, label: "Docs" },
    ],
  });
}

function packetMissingOpenLinkUrl(): unknown {
  return packetWithItem({
    card: [
      { id: "root", component: "Card", children: ["link"] },
      { id: "link", component: "OpenLink", label: "Docs" },
    ],
  });
}

function expectLoadError(
  raw: unknown,
  code: string,
  offender: string,
  path: string,
): void {
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.code === code && error.path === path);
  expect(match).toBeDefined();
  expect(match?.path).toBe(path);
  expect(match?.message).toContain(offender);
}

test("a valid choice packet loads", () => {
  const packet = validChoicePacket();
  const result = loadPacket(packet);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.packet.schema).toBe("doquet/2");
  expect(result.packet.items[0]?.ruling.kind).toBe("choice");
});

test("unsupported_schema: a packet whose schema is not doquet/2 is refused", () => {
  const raw = { ...validChoicePacket(), schema: "doquet/1" };
  expectLoadError(raw, "unsupported_schema", "doquet/1", "$.schema");
});

test("unsupported_a2ui_version: a2ui_version other than 1.0 is refused", () => {
  const raw = { ...validChoicePacket(), a2ui_version: "0.9" };
  expectLoadError(raw, "unsupported_a2ui_version", "0.9", "$.a2ui_version");
});

test("unknown_catalog: a catalog id other than the ruling catalog is refused", () => {
  const raw = { ...validChoicePacket(), catalog: "https://example.com/other-catalog" };
  expectLoadError(raw, "unknown_catalog", "https://example.com/other-catalog", "$.catalog");
});

test("ruling_in_data: a packet that sets data.ruling is refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const raw = {
    ...packet,
    items: [{ ...item, data: { ...item.data, ruling: { status: "ruled", value: "promote" } } }],
  };
  expectLoadError(raw, "ruling_in_data", "item-1", "$.items[0].data.ruling");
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
  expectLoadError(raw, "duplicate_id", "body", "$.items[0].card[2]");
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
  expectLoadError(raw, "missing_root", "root", "$.items[0].card");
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
  expectLoadError(raw, "dangling_child", "ghost", "$.items[0].card[0].children");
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
  expectLoadError(raw, "dangling_child", "missing-child", "$.items[0].card[0].child");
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
  const match = result.errors.find((error) => error.code === "cycle");
  expect(match).toBeDefined();
  expect(match?.path).toBe("$.items[0].card");
  const message = match?.message ?? "";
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
  expectLoadError(raw, "unknown_action", "submit", "$.items[0].card[1].action");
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
  expectLoadError(raw, "key_collision", "item-1", "$.items[0].ruling.choices[1].key");
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.code === "key_collision");
  expect(match?.message).toContain("y");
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
  expectLoadError(raw, "swipe_collision", "item-1", "$.items[0].ruling.choices[1].swipe");
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.code === "swipe_collision");
  expect(match?.message).toContain("left");
});

test("bad_url: an OpenLink javascript URL is refused", () => {
  const raw = packetWithOpenLink("javascript:alert(1)");
  expectLoadError(raw, "bad_url", "javascript:alert(1)", "$.items[0].card[1].url");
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
  expect(result.errors.find((error) => error.code === "unsupported_a2ui_version")?.path).toBe("$.a2ui_version");
  expect(result.errors.find((error) => error.code === "unknown_catalog")?.path).toBe("$.catalog");
  expect(result.errors.find((error) => error.code === "ruling_in_data")?.path).toBe("$.items[0].data.ruling");
  expect(result.errors.find((error) => error.code === "duplicate_id")?.path).toBe("$.items[0].card[2]");
  expect(result.errors.find((error) => error.code === "dangling_child")?.path).toBe("$.items[0].card[0].children");
});

test("isSafeUrl refuses the listed unsafe URLs", () => {
  for (const url of REFUSED_URLS) {
    expect(isSafeUrl(url)).toBe(false);
  }
});

test("isSafeUrl accepts http(s), relative, and fragment URLs", () => {
  for (const url of ACCEPTED_URLS) {
    expect(isSafeUrl(url)).toBe(true);
  }
});

test("bad_url: loadPacket refuses each listed unsafe OpenLink URL", () => {
  for (const url of REFUSED_URLS) {
    expectLoadError(packetWithOpenLink(url), "bad_url", url, "$.items[0].card[1].url");
  }
});

test("loadPacket accepts each listed safe OpenLink URL", () => {
  for (const url of ACCEPTED_URLS) {
    const result = loadPacket(packetWithOpenLink(url));
    expect(result.ok).toBe(true);
  }
});

test("loadPacket accepts an OpenLink url that is a @path binding", () => {
  const result = loadPacket(packetWithOpenLink({ "@path": "/item/url" }));
  expect(result.ok).toBe(true);
});

test("loadPacket accepts an OpenLink url that is a @call binding", () => {
  const result = loadPacket(packetWithOpenLink({ "@call": "isTriage" }));
  expect(result.ok).toBe(true);
});

test("bad_url: OpenLink with no url is refused", () => {
  expectLoadError(packetMissingOpenLinkUrl(), "bad_url", "link", "$.items[0].card[1].url");
});

test("bad_url: OpenLink with url 5 is refused", () => {
  expectLoadError(packetWithOpenLink(5), "bad_url", "5", "$.items[0].card[1].url");
});

test("bad_ruling: choice choices must be a non-empty array", () => {
  expectLoadError(
    packetWithRuling({ kind: "choice", choices: [] }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.choices",
  );
  const result = loadPacket(packetWithRuling({ kind: "choice", choices: [] }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("choices");
});

test("bad_ruling: each choice must have string value and string label", () => {
  expectLoadError(
    packetWithRuling({ kind: "choice", choices: [{ value: 1, label: "Promote" }] }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.choices[0]",
  );
  const result = loadPacket(
    packetWithRuling({ kind: "choice", choices: [{ value: 1, label: "Promote" }] }),
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const message = result.errors.find((error) => error.code === "bad_ruling")?.message ?? "";
  expect(message.includes("value") || message.includes("label")).toBe(true);
});

test("bad_ruling: choice key if present must be a non-empty string", () => {
  expectLoadError(
    packetWithRuling({
      kind: "choice",
      choices: [{ value: "promote", label: "Promote", key: "" }],
    }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.choices[0].key",
  );
  const result = loadPacket(
    packetWithRuling({
      kind: "choice",
      choices: [{ value: "promote", label: "Promote", key: "" }],
    }),
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("key");
});

test("bad_ruling: choice swipe if present must be left or right", () => {
  expectLoadError(
    packetWithRuling({
      kind: "choice",
      choices: [{ value: "promote", label: "Promote", swipe: "up" }],
    }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.choices[0].swipe",
  );
  const result = loadPacket(
    packetWithRuling({
      kind: "choice",
      choices: [{ value: "promote", label: "Promote", swipe: "up" }],
    }),
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("swipe");
});

test("bad_ruling: choice detail, if present, must be a non-blank string", () => {
  for (const detail of ["", "   ", 3, null]) {
    expectLoadError(
      packetWithRuling({
        kind: "choice",
        choices: [{ value: "promote", label: "Promote", detail }],
      }),
      "bad_ruling",
      "item-1",
      "$.items[0].ruling.choices[0].detail",
    );
  }
});

test("choice detail: a non-blank string is accepted and loads unchanged", () => {
  const result = loadPacket(
    packetWithRuling({
      kind: "choice",
      choices: [{ value: "promote", label: "Promote", detail: "Costs 2 hours" }],
    }),
  );
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const ruling = result.packet.items[0].ruling;
  expect(ruling.kind === "choice" && ruling.choices[0].detail).toBe("Costs 2 hours");
});

test("bad_ruling: choice values must be unique within the item", () => {
  expectLoadError(
    packetWithRuling({
      kind: "choice",
      choices: [
        { value: "promote", label: "Promote" },
        { value: "promote", label: "Also promote" },
      ],
    }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.choices[1].value",
  );
  const result = loadPacket(
    packetWithRuling({
      kind: "choice",
      choices: [
        { value: "promote", label: "Promote" },
        { value: "promote", label: "Also promote" },
      ],
    }),
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("value");
});

test("bad_ruling: tags and severities must be non-empty string arrays", () => {
  expectLoadError(
    packetWithRuling({ kind: "tags", tags: [], severities: ["low"] }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.tags",
  );
  const result = loadPacket(packetWithRuling({ kind: "tags", tags: [], severities: ["low"] }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("tags");
});

test("bad_ruling: conflict tags and severities if present must be string arrays", () => {
  expectLoadError(
    packetWithRuling({ kind: "conflict", tags: "nope" }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.tags",
  );
  const result = loadPacket(packetWithRuling({ kind: "conflict", tags: "nope" }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("tags");
});

test("bad_ruling: ack actions if present must be a string array", () => {
  expectLoadError(
    packetWithRuling({ kind: "ack", actions: [1] }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.actions",
  );
  const result = loadPacket(packetWithRuling({ kind: "ack", actions: [1] }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("actions");
});

test("bad_ruling: ack feedback_kind if present must be general or algedonic", () => {
  expectLoadError(
    packetWithRuling({ kind: "ack", feedback_kind: "loud" }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.feedback_kind",
  );
  const result = loadPacket(packetWithRuling({ kind: "ack", feedback_kind: "loud" }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("feedback_kind");
});

test("bad_ruling: ack batch_kind if present must be promote_relayed, ack or classify", () => {
  expectLoadError(
    packetWithRuling({ kind: "ack", batch_kind: "other" }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.batch_kind",
  );
  const result = loadPacket(packetWithRuling({ kind: "ack", batch_kind: "other" }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("batch_kind");
});

test("bad_ruling: ack needs_quote, flow_lock and require_note if present must be booleans", () => {
  expectLoadError(
    packetWithRuling({ kind: "ack", needs_quote: "yes" }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.needs_quote",
  );
  const result = loadPacket(packetWithRuling({ kind: "ack", needs_quote: "yes" }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("needs_quote");
});

test("bad_ruling: approve actions if present must be a string array", () => {
  expectLoadError(
    packetWithRuling({ kind: "approve", actions: "dismiss" }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.actions",
  );
  const result = loadPacket(packetWithRuling({ kind: "approve", actions: "dismiss" }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("actions");
});

test("bad_ruling: approve candidates if present must be objects with string figure_id", () => {
  expectLoadError(
    packetWithRuling({ kind: "approve", candidates: [{ figure_id: 3 }] }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.candidates[0]",
  );
  const result = loadPacket(packetWithRuling({ kind: "approve", candidates: [{ figure_id: 3 }] }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("figure_id");
});

test("bad_ruling: approve allow_dismiss if present must be a boolean", () => {
  expectLoadError(
    packetWithRuling({ kind: "approve", allow_dismiss: "yes" }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.allow_dismiss",
  );
  const result = loadPacket(packetWithRuling({ kind: "approve", allow_dismiss: "yes" }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("allow_dismiss");
});

test("bad_ruling: preview command if present must be a string", () => {
  expectLoadError(
    packetWithRuling({ kind: "preview", command: 9 }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.command",
  );
  const result = loadPacket(packetWithRuling({ kind: "preview", command: 9 }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("command");
});

test("bad_ruling: note if present must be none, optional or required", () => {
  expectLoadError(
    packetWithRuling({
      kind: "choice",
      choices: [{ value: "promote", label: "Promote" }],
      note: "maybe",
    }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling.note",
  );
  const result = loadPacket(
    packetWithRuling({
      kind: "choice",
      choices: [{ value: "promote", label: "Promote" }],
      note: "maybe",
    }),
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("note");
});

test("bad_ruling: an unknown ruling kind is refused", () => {
  expectLoadError(
    packetWithRuling({ kind: "binary" }),
    "bad_ruling",
    "item-1",
    "$.items[0].ruling",
  );
  const result = loadPacket(packetWithRuling({ kind: "binary" }));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.find((error) => error.code === "bad_ruling")?.message).toContain("kind");
});

test("cycle: a self-cycle from root to root is refused", () => {
  const raw = packetWithItem({
    card: [{ id: "root", component: "Card", children: ["root"] }],
  });
  expectLoadError(raw, "cycle", "root", "$.items[0].card");
});

test("a mixed items array reports the bad item at a path starting $.items[1]", () => {
  const packet = validChoicePacket();
  const good = packet.items[0]!;
  const raw = {
    ...packet,
    items: [
      good,
      {
        ...good,
        item_id: "item-2",
        card: [
          { id: "root", component: "Card", children: ["link"] },
          { id: "link", component: "OpenLink", url: "javascript:alert(1)", label: "Bad" },
        ],
      },
    ],
  };
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.code === "bad_url");
  expect(match).toBeDefined();
  expect(match?.path.startsWith("$.items[1]")).toBe(true);
  expect(match?.message).toContain("javascript:alert(1)");
});

test("a non-object card entry is refused", () => {
  const raw = packetWithItem({
    card: [
      { id: "root", component: "Card", children: ["body"] },
      "not-a-component",
    ],
  });
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.path === "$.items[0].card[1]");
  expect(match).toBeDefined();
  expect(match?.message.length).toBeGreaterThan(0);
});

test("a bad facet value is refused", () => {
  const raw = packetWithItem({
    facets: { date: "2026-06-14", broken: null },
  });
  expectLoadError(raw, "unsupported_schema", "broken", "$.items[0].facets.broken");
});

test("a string action that is not rule, open or copy is refused", () => {
  const raw = packetWithItem({
    card: [
      { id: "root", component: "Card", children: ["btn"] },
      { id: "btn", component: "Button", action: "submit" },
    ],
  });
  expectLoadError(raw, "unknown_action", "submit", "$.items[0].card[1].action");
});

test("a schema-less v2 packet with packet_id returns ok:false without throwing", () => {
  const raw = {
    ...validChoicePacket(),
    packet_id: "pkt-v2-no-schema",
  } as Record<string, unknown>;
  delete raw.schema;
  expect(() => loadPacket(raw)).not.toThrow();
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "unsupported_schema")).toBe(true);
});

test("a v1 item with no answer returns ok:false without throwing", () => {
  const raw = {
    packet_id: "pkt-no-answer",
    created_at: "2026-12-18T00:00:00Z",
    epistemic_mode: "triage",
    origin: {
      host: "local",
      store_kind: "idea_store",
      store_path: "store/ideas",
      session_id: "sess-ideas",
      task_id: "task-ideas",
    },
    items: [
      {
        client_id: "idea_item_001",
        item_id: "ideas|idea-001",
        feature: "ideas.triage",
        adapter: "ideas.triage",
        inputs_sha256: "1111111111111111111111111111111111111111111111111111111111111111",
        show: { text: "Cache the ruling queue between visits." },
      },
    ],
  };
  expect(() => loadPacket(raw)).not.toThrow();
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
});

test("loadPacket over 10 odd v1-shaped inputs never throws and returns ok:false", () => {
  const origin = {
    host: "local",
    store_kind: "idea_store",
    store_path: "store/ideas",
    session_id: "sess-ideas",
    task_id: "task-ideas",
  };
  const oddInputs: unknown[] = [
    {
      packet_id: "pkt-fuzz-1",
      epistemic_mode: "triage",
      origin,
      items: [null],
    },
    {
      packet_id: "pkt-fuzz-2",
      epistemic_mode: "triage",
      origin,
      items: [5],
    },
    {
      packet_id: "pkt-fuzz-3",
      epistemic_mode: "blind",
      origin,
      items: [{ client_id: "a", show: { text: "x" }, answer: "binary" }],
    },
    {
      packet_id: "pkt-fuzz-4",
      epistemic_mode: "triage",
      origin,
      items: [{ client_id: "a", show: { text: "x" }, answer: { kind: 1 } }],
    },
    {
      packet_id: "pkt-fuzz-5",
      epistemic_mode: "triage",
      origin,
      items: [{ answer: { kind: "binary", positive: "y", negative: "n" } }],
    },
    {
      packet_id: "pkt-fuzz-6",
      epistemic_mode: "triage",
      origin,
      items: "nope",
    },
    {
      packet_id: "pkt-fuzz-7",
      epistemic_mode: "triage",
      origin,
      items: [{ client_id: "a", show: "text", answer: { kind: "binary" } }],
    },
    {
      packet_id: "pkt-fuzz-8",
      epistemic_mode: "triage",
      origin,
      items: [{ client_id: 5, show: [], answer: { kind: "binary", positive: "y", negative: "n" } }],
    },
    {
      packet_id: "pkt-fuzz-9",
      epistemic_mode: "triage",
      origin,
      items: [
        {
          client_id: "a",
          item_id: "a",
          feature: "f",
          adapter: "a",
          inputs_sha256: "00",
          show: { text: "x" },
          answer: { kind: "binary" },
        },
      ],
    },
    {
      packet_id: "pkt-fuzz-10",
      epistemic_mode: "triage",
      origin,
      items: [undefined],
    },
  ];
  expect(oddInputs.length).toBe(10);
  for (const input of oddInputs) {
    expect(() => loadPacket(input)).not.toThrow();
    const result = loadPacket(input);
    expect(result.ok).toBe(false);
  }
});

test("missing_packet_id: a v2 packet without packet_id is refused", () => {
  const packet = validChoicePacket();
  delete (packet as { packet_id?: string }).packet_id;
  const result = loadPacket(packet);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "missing_packet_id")).toBe(true);
});

test("duplicate_item: duplicate item_id names both indices", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  packet.items = [item, { ...item }];
  const result = loadPacket(packet);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.code === "duplicate_item");
  expect(match).toBeDefined();
  expect(match?.message).toContain("0");
  expect(match?.message).toContain("1");
});

test("duplicate view ids are refused", () => {
  const packet = {
    ...validChoicePacket(),
    views: [
      { id: "list", type: "list" as const },
      { id: "list", type: "stack" as const },
    ],
  };
  const result = loadPacket(packet);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.message.toLowerCase().includes("view"))).toBe(true);
});

test("default_view naming no view is refused", () => {
  const packet = {
    ...validChoicePacket(),
    views: [{ id: "list", type: "list" as const }],
    default_view: "missing",
  };
  const result = loadPacket(packet);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.path.includes("default_view"))).toBe(true);
});

test("M-8: board is a valid implicit default_view", () => {
  const omitted = { ...validChoicePacket(), default_view: "board" };
  const omittedResult = loadPacket(omitted);
  expect(omittedResult.ok).toBe(true);
  const emptyViews = { ...validChoicePacket(), views: [], default_view: "board" };
  const emptyResult = loadPacket(emptyViews);
  expect(emptyResult.ok).toBe(true);
});

test("loadPacket maps a deep native v2 chain to nesting_too_deep", () => {
  let nested: Record<string, unknown> = { title: "A card" };
  for (let i = 0; i < 20000; i++) nested = { n: nested };
  const packet = validChoicePacket();
  packet.epistemic_mode = "blind";
  packet.items[0]!.data = { item: nested };
  packet.items[0]!.facets = { deck: "alpha" };
  let thrown: unknown;
  let result: ReturnType<typeof loadPacket> | undefined;
  try {
    result = loadPacket(packet);
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeUndefined();
  expect(result?.ok).toBe(false);
  if (!result || result.ok) return;
  expect(result.errors.some((error) => error.code === "nesting_too_deep")).toBe(true);
});

test("a native v2 packet may carry sheet_items", () => {
  const packet = {
    ...validChoicePacket(),
    sheet_items: [{ item_id: "sheet-1", text: "Offline figure" }],
    sheet_only: ["sheet-1"],
  };
  const result = loadPacket(packet);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect((result.packet as PacketV2 & { sheet_items?: unknown }).sheet_items).toEqual([
    { item_id: "sheet-1", text: "Offline figure" },
  ]);
});

test("M1: loadPacket refuses a leaky v2 blind packet", () => {
  const packet = validChoicePacket();
  const raw = {
    ...packet,
    epistemic_mode: "blind" as const,
    items: [
      {
        ...packet.items[0]!,
        facets: { deck: "review", surface: "card" },
        data: {
          item: {
            title: "hello",
            verdict: "LEAKED-VERDICT",
            prediction: "present",
            subject_key: "SECRET-SUBJECT",
          },
        },
      },
    ],
  };
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "blind_leak")).toBe(true);
});

test("M2: loadPacket refuses a v2 blind packet with a fullwidth forbidden key", () => {
  const packet = validChoicePacket();
  const raw = {
    ...packet,
    epistemic_mode: "blind" as const,
    items: [
      {
        ...packet.items[0]!,
        facets: { deck: "review", surface: "card" },
        data: { item: { title: "hello", "ｖｅｒｄｉｃｔ": "LEAKED" } },
      },
    ],
  };
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "blind_leak")).toBe(true);
});

test("M4: and/or arity and not value are checked at load", () => {
  const badAnd = packetWithItem({
    card: [
      {
        id: "root",
        component: "Reveal",
        when: { "@call": "and", args: { values: [true] } },
        child: "body",
      },
      { id: "body", component: "Text", text: "Hello" },
    ],
  });
  const andResult = loadPacket(badAnd);
  expect(andResult.ok).toBe(false);
  if (!andResult.ok) {
    expect(andResult.errors.some((error) => error.message.includes("at least 2"))).toBe(true);
  }

  const badNot = packetWithItem({
    card: [
      {
        id: "root",
        component: "Reveal",
        when: { "@call": "not", args: {} },
        child: "body",
      },
      { id: "body", component: "Text", text: "Hello" },
    ],
  });
  expect(loadPacket(badNot).ok).toBe(false);

  const missingValue = packetWithItem({
    card: [
      {
        id: "root",
        component: "Reveal",
        when: { "@call": "isRuledAs" },
        child: "body",
      },
      { id: "body", component: "Text", text: "Hello" },
    ],
  });
  expect(loadPacket(missingValue).ok).toBe(false);
});

test("M5: a diamond DAG is refused as shared_child", () => {
  const raw = packetWithItem({
    card: [
      { id: "root", component: "Card", children: ["a0", "b0"] },
      { id: "a0", component: "Column", children: ["leaf"] },
      { id: "b0", component: "Column", children: ["leaf"] },
      { id: "leaf", component: "Text", text: "x" },
    ],
  });
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "shared_child")).toBe(true);
});

test("M6: too many items and too many card nodes are refused", () => {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  const manyItems = {
    ...packet,
    items: Array.from({ length: 10_001 }, (_, i) => ({ ...item, item_id: `item-${i}` })),
  };
  const itemsResult = loadPacket(manyItems);
  expect(itemsResult.ok).toBe(false);
  if (!itemsResult.ok) {
    expect(itemsResult.errors.some((error) => error.code === "too_many_items")).toBe(true);
  }

  const nodes = Array.from({ length: 1_000 }, (_, i) => ({
    id: `n${i}`,
    component: "Text",
    text: "x",
  }));
  const manyNodes = packetWithItem({
    card: [{ id: "root", component: "Card", children: ["n0"] }, ...nodes],
  });
  const nodesResult = loadPacket(manyNodes);
  expect(nodesResult.ok).toBe(false);
  if (!nodesResult.ok) {
    expect(nodesResult.errors.some((error) => error.code === "too_many_nodes")).toBe(true);
  }
});

test("L3: isSafeUrl refuses https:javascript: and accepts https://", () => {
  expect(isSafeUrl("https:javascript:alert(1)")).toBe(false);
  expect(isSafeUrl("http:javascript:alert(1)")).toBe(false);
  expect(isSafeUrl("https://ok.example/x")).toBe(true);
});

test("B4-1: load refuses reserved prop surface on a card node", () => {
  const raw = packetWithItem({
    card: [
      { id: "root", component: "Card", children: ["body"] },
      { id: "body", component: "Text", text: "Hello", surface: {} },
    ],
  });
  expectLoadError(raw, "reserved_prop", "surface", "$.items[0].card[1].surface");
});

test("B4-1: load refuses reserved prop ancestors on a card node", () => {
  const raw = packetWithItem({
    card: [
      { id: "root", component: "Card", children: ["body"] },
      { id: "body", component: "Text", text: "Hello", ancestors: [] },
    ],
  });
  expectLoadError(raw, "reserved_prop", "ancestors", "$.items[0].card[1].ancestors");
});

test("B4-1: load refuses reserved prop actionsLocked on a card node", () => {
  const raw = packetWithItem({
    card: [
      { id: "root", component: "Card", children: ["body"] },
      { id: "body", component: "Text", text: "Hello", actionsLocked: false },
    ],
  });
  expectLoadError(raw, "reserved_prop", "actionsLocked", "$.items[0].card[1].actionsLocked");
});

test("conflict candidates with ruling_id and verdicts load", () => {
  const result = loadPacket(
    packetWithRuling({
      kind: "conflict",
      tags: ["tone"],
      severities: ["mild"],
      candidates: [
        {
          ruling_id: "r-prior",
          verdicts: { tone: "mild" },
          rewrite: "Scoped.",
          extra: true,
        },
      ],
    }),
  );
  expect(result.ok).toBe(true);
});

test("bad_ruling: conflict candidate needs a non-empty ruling_id and object verdicts", () => {
  expectLoadError(
    packetWithRuling({
      kind: "conflict",
      candidates: [{ verdicts: { tone: "mild" } }],
    }),
    "bad_ruling",
    "ruling_id",
    "$.items[0].ruling.candidates[0]",
  );
  expectLoadError(
    packetWithRuling({
      kind: "conflict",
      candidates: [{ ruling_id: "r-prior" }],
    }),
    "bad_ruling",
    "verdicts",
    "$.items[0].ruling.candidates[0]",
  );
});

test("bad_ruling: conflict candidates that repeat a ruling_id are refused", () => {
  expectLoadError(
    packetWithRuling({
      kind: "conflict",
      tags: ["tone"],
      severities: ["mild"],
      candidates: [
        { ruling_id: "r-prior", verdicts: { tone: "mild" } },
        { ruling_id: "r-prior", verdicts: { tone: "clear" } },
      ],
    }),
    "bad_ruling",
    "ruling_id",
    "$.items[0].ruling.candidates[1]",
  );
});

test("bad_ruling: conflict candidate rewrite, owner_rewrite and made_at types", () => {
  expectLoadError(
    packetWithRuling({
      kind: "conflict",
      tags: ["tone"],
      severities: ["mild"],
      candidates: [{ ruling_id: "r-prior", verdicts: { tone: "mild" }, rewrite: 3 }],
    }),
    "bad_ruling",
    "rewrite",
    "$.items[0].ruling.candidates[0].rewrite",
  );
  expectLoadError(
    packetWithRuling({
      kind: "conflict",
      tags: ["tone"],
      severities: ["mild"],
      candidates: [{ ruling_id: "r-prior", verdicts: { tone: "mild" }, owner_rewrite: false }],
    }),
    "bad_ruling",
    "owner_rewrite",
    "$.items[0].ruling.candidates[0].owner_rewrite",
  );
  expectLoadError(
    packetWithRuling({
      kind: "conflict",
      tags: ["tone"],
      severities: ["mild"],
      candidates: [{ ruling_id: "r-prior", verdicts: { tone: "mild" }, made_at: null }],
    }),
    "bad_ruling",
    "made_at",
    "$.items[0].ruling.candidates[0].made_at",
  );
  expect(
    loadPacket(
      packetWithRuling({
        kind: "conflict",
        tags: ["tone"],
        severities: ["mild"],
        candidates: [
          {
            ruling_id: "r-prior",
            verdicts: { tone: "mild" },
            rewrite: null,
            owner_rewrite: "Owner.",
            made_at: "2026-12-01T00:00:00Z",
          },
        ],
      }),
    ).ok,
  ).toBe(true);
});

test("blind conflict with non-empty candidates is a blind_leak", () => {
  const packet = validChoicePacket();
  const raw = {
    ...packet,
    epistemic_mode: "blind" as const,
    items: [
      {
        ...packet.items[0]!,
        facets: { deck: "review", surface: "card" },
        ruling: {
          kind: "conflict",
          tags: ["tone"],
          severities: ["mild"],
          candidates: [{ ruling_id: "r-prior", verdicts: { tone: "mild" } }],
        },
        data: { item: { title: "A card" } },
        card: [
          { id: "root", component: "Card", children: ["sides"] },
          { id: "sides", component: "ConflictSides" },
        ],
      },
    ],
  };
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors.some((error) => error.code === "blind_leak")).toBe(true);
});

test("ack, approve and choice accept note_required_for for their own actions", () => {
  expect(
    loadPacket(
      packetWithRuling({
        kind: "ack",
        actions: ["ack", "reject"],
        note_required_for: ["reject"],
      }),
    ).ok,
  ).toBe(true);
  expect(
    loadPacket(
      packetWithRuling({
        kind: "approve",
        actions: ["approve", "dismiss"],
        note_required_for: ["dismiss"],
      }),
    ).ok,
  ).toBe(true);
  expect(
    loadPacket(
      packetWithRuling({
        kind: "choice",
        choices: [
          { value: "keep", label: "Keep" },
          { value: "revise", label: "Revise" },
        ],
        note_required_for: ["revise"],
      }),
    ).ok,
  ).toBe(true);
  expect(
    loadPacket(packetWithRuling({ kind: "ack", note_required_for: ["ack"] })).ok,
  ).toBe(true);
});

test("bad_ruling: note_required_for is refused on tags, conflict and preview", () => {
  expectLoadError(
    packetWithRuling({
      kind: "tags",
      tags: ["tone"],
      severities: ["mild"],
      note_required_for: ["save"],
    }),
    "bad_ruling",
    "note_required_for",
    "$.items[0].ruling.note_required_for",
  );
  expectLoadError(
    packetWithRuling({ kind: "conflict", note_required_for: ["save"] }),
    "bad_ruling",
    "note_required_for",
    "$.items[0].ruling.note_required_for",
  );
  expectLoadError(
    packetWithRuling({ kind: "preview", note_required_for: ["copy"] }),
    "bad_ruling",
    "note_required_for",
    "$.items[0].ruling.note_required_for",
  );
});

test("bad_ruling: note none with a non-empty note_required_for is refused", () => {
  expectLoadError(
    packetWithRuling({
      kind: "choice",
      choices: [{ value: "keep", label: "Keep" }],
      note: "none",
      note_required_for: ["keep"],
    }),
    "bad_ruling",
    "note_required_for",
    "$.items[0].ruling.note_required_for",
  );
});

test("bad_ruling: note_required_for values must be the ruling's own actions", () => {
  expectLoadError(
    packetWithRuling({
      kind: "choice",
      choices: [{ value: "keep", label: "Keep" }],
      note_required_for: ["revise"],
    }),
    "bad_ruling",
    "note_required_for",
    "$.items[0].ruling.note_required_for",
  );
  expectLoadError(
    packetWithRuling({
      kind: "ack",
      actions: ["ack"],
      note_required_for: ["reject"],
    }),
    "bad_ruling",
    "note_required_for",
    "$.items[0].ruling.note_required_for",
  );
});

const fieldsRequiredForCases = JSON.parse(
  readFileSync(join(import.meta.dir, "../fixtures/ruling/fields-required-for/validation.json"), "utf8"),
) as Array<{ name: string; ruling: unknown; errors: Array<{ code: string; path: string; message: string }> }>;

for (const entry of fieldsRequiredForCases) {
  test(`fields_required_for: ${entry.name}`, () => {
    const result = loadPacket(packetWithRuling(entry.ruling));
    const errors = result.ok ? [] : result.errors.map(({ code, path, message }) => ({ code, path, message }));
    expect(errors).toEqual(entry.errors);
  });
}

test("packetFromReply unwraps a doquet/2 packet and copies reply fields", () => {
  const packet = validChoicePacket();
  const reply = {
    items: [{ item_id: "old-1", show: { text: "OLD-SHAPED-ITEM" }, answer: { kind: "binary" } }],
    packet,
    answers: { "item-1": { answer: { value: "promote" }, rev: 2 } },
    revs: { "item-1": 2 },
    packet_id: "reply-pkt",
    epistemic_mode: "triage",
  };
  const out = packetFromReply(reply) as Record<string, unknown>;
  expect(out.schema).toBe("doquet/2");
  expect(out.packet_id).toBe("reply-pkt");
  expect(out.epistemic_mode).toBe("triage");
  expect(out.answers).toEqual(reply.answers);
  expect(out.revs).toEqual(reply.revs);
  expect(Array.isArray(out.items)).toBe(true);
  expect((out.items as Array<{ item_id: string }>)[0]?.item_id).toBe("item-1");
});

test("packetFromReply returns the raw reply when packet is not doquet/2", () => {
  const raw = {
    items: [{ item_id: "old-1", show: { text: "OLD-SHAPED-ITEM" } }],
    packet_id: "reply-pkt",
    epistemic_mode: "blind",
  };
  expect(packetFromReply(raw)).toBe(raw);
  const other = { packet: { schema: "doquet/3", items: [] }, items: [] };
  expect(packetFromReply(other)).toBe(other);
});

const OLD_PACKET_REFUSAL =
  "ruling.v1 packets are no longer supported; doquet 0.3.x is the last release that reads them. See https://github.com/maraxen/doquet#moving-from-rulingv1";

function oldPacket(mode: "blind" | "triage", extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: "ruling.v1",
    packet_id: "pkt-old",
    created_at: "2026-12-18T00:00:00Z",
    epistemic_mode: mode,
    origin: {
      host: "local",
      store_kind: "rubric_store",
      store_path: "",
      session_id: "s",
      task_id: "t",
    },
    items: [
      {
        item_id: "old-item",
        client_id: "old-item",
        feature: "ideas",
        adapter: "ideas.triage",
        inputs_sha256: "a".repeat(64),
        answer: { kind: "binary", positive: "yes", negative: "no" },
        show: { text: "SECRET-OLD-ITEM-TEXT" },
      },
    ],
    ...extra,
  };
}

test("an old blind packet is refused with unsupported_schema and the exact text", () => {
  const result = loadPacket(oldPacket("blind"));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.code).toBe("unsupported_schema");
  expect(result.errors[0]?.path).toBe("$.schema");
  expect(result.errors[0]?.message).toBe(OLD_PACKET_REFUSAL);
  expect(result.errors[0]?.message).not.toContain("SECRET-OLD-ITEM-TEXT");
});

test("an old triage packet is refused with unsupported_schema and the exact text", () => {
  const result = loadPacket(oldPacket("triage"));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.code).toBe("unsupported_schema");
  expect(result.errors[0]?.path).toBe("$.schema");
  expect(result.errors[0]?.message).toBe(OLD_PACKET_REFUSAL);
});

test("a packet with no schema and an items list is refused as old", () => {
  const raw = oldPacket("triage");
  delete raw.schema_version;
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.code).toBe("unsupported_schema");
  expect(result.errors[0]?.path).toBe("$.schema");
  expect(result.errors[0]?.message).toBe(OLD_PACKET_REFUSAL);
});

test("an unknown schema that is not old keeps the existing unsupported_schema message", () => {
  const raw = { ...validChoicePacket(), schema: "doquet/3" };
  expectLoadError(raw, "unsupported_schema", "doquet/3", "$.schema");
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.message).toBe('Unsupported schema "doquet/3"; expected "doquet/2"');
});

test("schema null with an items list is refused as old", () => {
  const raw = oldPacket("triage");
  delete raw.schema_version;
  raw.schema = null;
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.code).toBe("unsupported_schema");
  expect(result.errors[0]?.path).toBe("$.schema");
  expect(result.errors[0]?.message).toBe(OLD_PACKET_REFUSAL);
});

function leakyBlindPacket(): PacketV2 {
  const packet = validChoicePacket();
  packet.epistemic_mode = "blind";
  packet.packet_id = "pkt-blind-reply";
  packet.items[0] = {
    ...packet.items[0]!,
    data: {
      item: { title: "A card" },
      agent: { suggested: "SECRET-SUGGESTION-TEXT" },
    },
  };
  return packet;
}

test("loadReply refuses a triage reply over a blind packet", () => {
  const packet = leakyBlindPacket();
  const reply = {
    packet,
    answers: {},
    revs: {},
    packet_id: packet.packet_id,
    epistemic_mode: "triage",
  };
  const result = loadReply(reply);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.code).toBe("unsupported_schema");
  expect(result.errors[0]?.path).toBe("$.epistemic_mode");
  expect(result.errors[0]?.message).toBe('epistemic_mode mismatch: reply is "triage", packet is "blind"');
  expect(result.errors[0]?.message).not.toContain("SECRET-SUGGESTION-TEXT");
});

test("loadReply refuses a blind reply over a triage packet", () => {
  const packet = validChoicePacket();
  const reply = {
    packet,
    packet_id: packet.packet_id,
    epistemic_mode: "blind",
  };
  const result = loadReply(reply);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.errors[0]?.code).toBe("unsupported_schema");
  expect(result.errors[0]?.path).toBe("$.epistemic_mode");
  expect(result.errors[0]?.message).toBe('epistemic_mode mismatch: reply is "blind", packet is "triage"');
});

test("a reply without answers keeps the packet answers", () => {
  const packet = validChoicePacket();
  packet.answers = { "item-1": { answer: { value: "promote" }, rev: 3 } };
  const reply = {
    packet,
    revs: { "item-1": 3 },
    packet_id: "reply-pkt",
    epistemic_mode: "triage",
  };
  const result = loadReply(reply);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.packet.answers).toEqual(packet.answers);
});

test("a reply without revs keeps the packet revs", () => {
  const packet = validChoicePacket();
  packet.revs = { "item-1": 4 };
  const reply = {
    packet,
    answers: {},
    packet_id: "reply-pkt",
    epistemic_mode: "triage",
  };
  const result = loadReply(reply);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.packet.revs).toEqual({ "item-1": 4 });
});

test("a reply without packet_id keeps the packet packet_id", () => {
  const packet = validChoicePacket();
  const reply = {
    packet,
    answers: {},
    revs: {},
    epistemic_mode: "triage",
  };
  const result = loadReply(reply);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.packet.packet_id).toBe("pkt-v2-load");
});

test("a reply without epistemic_mode keeps the packet epistemic_mode", () => {
  const packet = validChoicePacket();
  const reply = {
    packet,
    answers: {},
    revs: {},
    packet_id: packet.packet_id,
  };
  const result = loadReply(reply);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.packet.epistemic_mode).toBe("triage");
});

test("a packet over a size limit reports the limit and skips the checks it would have to walk for", () => {
  const packet = validChoicePacket();
  const badItem = { item_id: "", card: "not a card" };
  const items = loadPacket({ ...packet, epistemic_mode: "blind", items: Array.from({ length: 10_001 }, () => badItem) });
  expect(items.ok).toBe(false);
  if (!items.ok) expect(items.errors.map((error) => error.code)).toEqual(["too_many_items"]);

  const card = Array.from({ length: 1_001 }, () => ({ id: "same", component: "Nope" }));
  const nodes = loadPacket(packetWithItem({ card }));
  expect(nodes.ok).toBe(false);
  if (!nodes.ok) expect(nodes.errors.map((error) => error.code)).toEqual(["too_many_nodes"]);
});
