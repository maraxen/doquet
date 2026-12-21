import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveDynamic } from "../src/ruling/v2/a2ui/resolve";
import {
  CATALOG_ID,
  COMPONENT_NAMES,
  FUNCTION_NAMES,
  rulingCatalog,
  validateProps,
} from "../src/ruling/v2/catalog";
import { FUNCTION_REQUIRED_ARGS, loadPacket } from "../src/ruling/v2/load";
import type { A2uiComponent, PacketV2 } from "../src/ruling/v2/types";

const CATALOG_JSON_PATH = join(import.meta.dir, "..", "src", "ruling", "v2", "catalog.json");

const PROP_KINDS = new Set([
  "string",
  "number",
  "boolean",
  "dynamicString",
  "dynamicBoolean",
  "dynamicValue",
  "dynamicBooleanList",
  "componentId",
  "childList",
  "action",
  "stringList",
]);

type CatalogArgSpec = { kind: string; required?: boolean };

function readCatalogJson(): {
  id: string;
  components: Record<string, unknown>;
  functions: Record<string, { args?: unknown; returns?: unknown }>;
} {
  return JSON.parse(readFileSync(CATALOG_JSON_PATH, "utf8")) as {
    id: string;
    components: Record<string, unknown>;
    functions: Record<string, { args?: unknown; returns?: unknown }>;
  };
}

function isArgSpec(value: unknown): value is CatalogArgSpec {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { kind?: unknown }).kind === "string"
  );
}

const CATALOG = "https://github.com/maraxen/doquet/catalogs/ruling/v1";

const COMPONENT_LIST = [
  "Card",
  "Column",
  "Row",
  "Section",
  "Divider",
  "Text",
  "Markdown",
  "Quote",
  "Code",
  "Diff",
  "Image",
  "Metric",
  "Tags",
  "Evidence",
  "Suggestion",
  "Reveal",
  "Choices",
  "OpenLink",
  "Copy",
  "TagVerdicts",
  "ProseRewrite",
  "ConflictSides",
  "Candidates",
  "CommandPreview",
  "Waivers",
] as const;

const FUNCTION_LIST = [
  "isRuled",
  "isUnruled",
  "isSkipped",
  "isRuledAs",
  "agreesWithSuggestion",
  "isBlind",
  "isTriage",
  "facetEquals",
  "and",
  "or",
  "not",
] as const;

const MINIMAL_PROPS: Record<(typeof COMPONENT_LIST)[number], Record<string, unknown>> = {
  Card: { title: "Title", children: ["body"] },
  Column: { children: ["body"] },
  Row: { children: ["body"] },
  Section: { title: "Heading", children: ["body"] },
  Divider: {},
  Text: { text: "Hello" },
  Markdown: { text: "Hello" },
  Quote: { text: "Quoted", cite: "Source" },
  Code: { text: "const x = 1", language: "ts" },
  Diff: { before: "old", after: "new" },
  Image: { src: "/pic.png", alt: "A picture" },
  Metric: { label: "Count", value: 3, unit: "items" },
  Tags: { values: ["a", "b"] },
  Evidence: { items: [{ href: "file.ts:1" }] },
  Suggestion: { value: "promote", text: "Agent suggests promote" },
  Reveal: { when: true, child: "body" },
  Choices: {},
  OpenLink: { url: "https://example.com", label: "Docs" },
  Copy: { text: "copy me", label: "Copy" },
  TagVerdicts: {},
  ProseRewrite: {},
  ConflictSides: {},
  Candidates: {},
  CommandPreview: {},
  Waivers: { items: [] },
};

const WRONG_PROPS: Record<(typeof COMPONENT_LIST)[number], Record<string, unknown>> = {
  Card: { title: 1 },
  Column: { children: "body" },
  Row: { children: [1] },
  Section: { title: true },
  Divider: { extra: true },
  Text: { text: 5 },
  Markdown: { text: false },
  Quote: { text: "Quoted", cite: 9 },
  Code: { text: "x", language: 1 },
  Diff: { before: "old", after: 2 },
  Image: { src: "/pic.png", alt: 0 },
  Metric: { label: 1, value: 3 },
  Tags: {},
  Evidence: { items: ["a"], extra: true },
  Suggestion: { value: 1 },
  Reveal: { when: "yes", child: "body" },
  Choices: { extra: true },
  OpenLink: { url: "https://example.com", label: 1 },
  Copy: { text: "copy me" },
  TagVerdicts: { extra: true },
  ProseRewrite: { extra: true },
  ConflictSides: { extra: true },
  Candidates: { extra: true },
  CommandPreview: { extra: true },
  Waivers: { items: [], extra: true },
};

function component(name: string, props: Record<string, unknown> = {}): A2uiComponent {
  return { id: "node", component: name, ...props };
}

function dataModel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ruling: { status: "ruled", value: "promote" },
    agent: { suggested: "promote" },
    facets: { date: "2026-06-14", n: 2 },
    mode: "triage",
    ...overrides,
  };
}

function resolveCall(
  call: unknown,
  data: Record<string, unknown> = dataModel(),
): unknown {
  return resolveDynamic(call, data, rulingCatalog.functions);
}

function validChoicePacket(): PacketV2 {
  return {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: CATALOG,
    a2ui_version: "1.0",
    packet_id: "pkt-v2-catalog",
    items: [
      {
        item_id: "item-1",
        inputs_sha256: "abc123",
        facets: { date: "2026-06-14" },
        ruling: {
          kind: "choice",
          choices: [{ value: "promote", label: "Promote" }],
        },
        data: { item: { title: "A card" }, agent: { suggested: "promote" } },
        card: [
          { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["body"] },
          { id: "body", component: "Text", text: "Hello" },
        ],
      },
    ],
  };
}

function packetWithCard(card: A2uiComponent[]): unknown {
  const packet = validChoicePacket();
  const item = packet.items[0]!;
  return { ...packet, items: [{ ...item, card }] };
}

function expectLoadError(raw: unknown, code: string, offender: string): void {
  const result = loadPacket(raw);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.code === code);
  expect(match).toBeDefined();
  expect(match?.message).toContain(offender);
}

test("CATALOG_ID is the ruling catalog v1 id", () => {
  expect(CATALOG_ID).toBe(CATALOG);
});

test("COMPONENT_NAMES lists every catalog component", () => {
  expect([...COMPONENT_NAMES].sort()).toEqual([...COMPONENT_LIST].sort());
  expect(COMPONENT_NAMES).toHaveLength(25);
});

test("FUNCTION_NAMES lists every catalog function including and/or/not", () => {
  expect([...FUNCTION_NAMES].sort()).toEqual([...FUNCTION_LIST].sort());
  for (const name of FUNCTION_LIST) {
    expect(rulingCatalog.functions.has(name)).toBe(true);
  }
});

test("rulingCatalog.components has a prop spec for every component", () => {
  for (const name of COMPONENT_LIST) {
    expect(rulingCatalog.components[name]).toBeDefined();
    expect(rulingCatalog.components[name]?.props).toBeDefined();
  }
});

for (const name of COMPONENT_LIST) {
  test(`${name} accepts minimal valid props`, () => {
    const errors = validateProps(component(name, MINIMAL_PROPS[name]));
    expect(errors).toEqual([]);
  });

  test(`${name} rejects wrong props with bad_props`, () => {
    const errors = validateProps(component(name, WRONG_PROPS[name]));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((error) => error.code === "bad_props")).toBe(true);
    expect(errors.some((error) => error.message.includes("node"))).toBe(true);
  });
}

test("validateProps names the missing required prop and the component id", () => {
  const errors = validateProps(component("Text", {}));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
  expect(errors.some((error) => error.message.includes("node") && error.message.includes("text"))).toBe(
    true,
  );
});

test("validateProps names an unknown prop and the component id", () => {
  const errors = validateProps(component("Divider", { colour: "red" }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
  expect(errors.some((error) => error.message.includes("node") && error.message.includes("colour"))).toBe(
    true,
  );
});

test("validateProps accepts a well-formed @path binding on a dynamicString", () => {
  expect(validateProps(component("Text", { text: { "@path": "/item/title" } }))).toEqual([]);
});

test("validateProps accepts a well-formed @call on a dynamicString", () => {
  expect(validateProps(component("Text", { text: { "@call": "isRuled" } }))).toEqual([]);
});

test("validateProps refuses a malformed binding whose @path is not a string", () => {
  const errors = validateProps(component("Text", { text: { "@path": 1 } }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
});

test("validateProps refuses {path} without @path on a DynamicString and names the @path trap", () => {
  const errors = validateProps(component("Text", { text: { path: "/item/title" } }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
  expect(errors.some((error) => error.message.includes("@path"))).toBe(true);
});

test("validateProps refuses {path} without @path on a DynamicBoolean and names the @path trap", () => {
  const errors = validateProps(component("Reveal", { when: { path: "/ruling/status" }, child: "body" }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
  expect(errors.some((error) => error.message.includes("@path"))).toBe(true);
});

test("validateProps accepts the {componentId} childList form", () => {
  expect(validateProps(component("Column", { children: { componentId: "body" } }))).toEqual([]);
});

test("validateProps accepts a binding on a dynamicBoolean", () => {
  expect(validateProps(component("Reveal", { when: { "@path": "/flag" }, child: "body" }))).toEqual([]);
});

test("isRuled is true when ruling.status is ruled", () => {
  expect(
    resolveCall(
      { "@call": "isRuled", args: { ruling: { "@path": "/ruling" } } },
      dataModel({ ruling: { status: "ruled", value: "promote" } }),
    ),
  ).toBe(true);
});

test("isRuled is false when ruling.status is not ruled", () => {
  expect(
    resolveCall(
      { "@call": "isRuled", args: { ruling: { "@path": "/ruling" } } },
      dataModel({ ruling: { status: "unruled", value: null } }),
    ),
  ).toBe(false);
});

test("isUnruled is true when ruling.status is unruled", () => {
  expect(
    resolveCall(
      { "@call": "isUnruled", args: { ruling: { "@path": "/ruling" } } },
      dataModel({ ruling: { status: "unruled", value: null } }),
    ),
  ).toBe(true);
});

test("isUnruled is true when ruling is missing", () => {
  expect(
    resolveCall({ "@call": "isUnruled", args: { ruling: { "@path": "/ruling" } } }, dataModel({ ruling: undefined })),
  ).toBe(true);
});

test("isUnruled is false when ruling.status is ruled", () => {
  expect(
    resolveCall(
      { "@call": "isUnruled", args: { ruling: { "@path": "/ruling" } } },
      dataModel({ ruling: { status: "ruled", value: "promote" } }),
    ),
  ).toBe(false);
});

test("isSkipped is true when ruling.status is skipped", () => {
  expect(
    resolveCall(
      { "@call": "isSkipped", args: { ruling: { "@path": "/ruling" } } },
      dataModel({ ruling: { status: "skipped", value: null } }),
    ),
  ).toBe(true);
});

test("isSkipped is false when ruling.status is ruled", () => {
  expect(
    resolveCall(
      { "@call": "isSkipped", args: { ruling: { "@path": "/ruling" } } },
      dataModel({ ruling: { status: "ruled", value: "promote" } }),
    ),
  ).toBe(false);
});

test("isRuledAs is true when ruled and the value matches", () => {
  expect(
    resolveCall(
      { "@call": "isRuledAs", args: { ruling: { "@path": "/ruling" }, value: "promote" } },
      dataModel({ ruling: { status: "ruled", value: "promote" } }),
    ),
  ).toBe(true);
});

test("isRuledAs is false when the ruled value differs", () => {
  expect(
    resolveCall(
      { "@call": "isRuledAs", args: { ruling: { "@path": "/ruling" }, value: "defer" } },
      dataModel({ ruling: { status: "ruled", value: "promote" } }),
    ),
  ).toBe(false);
});

test("isRuledAs is false when the item is not ruled", () => {
  expect(
    resolveCall(
      { "@call": "isRuledAs", args: { ruling: { "@path": "/ruling" }, value: "promote" } },
      dataModel({ ruling: { status: "unruled", value: "promote" } }),
    ),
  ).toBe(false);
});

test("agreesWithSuggestion is true when ruled value equals suggested", () => {
  expect(
    resolveCall(
      {
        "@call": "agreesWithSuggestion",
        args: { ruling: { "@path": "/ruling" }, suggested: { "@path": "/agent/suggested" } },
      },
      dataModel({
        ruling: { status: "ruled", value: "promote" },
        agent: { suggested: "promote" },
      }),
    ),
  ).toBe(true);
});

test("agreesWithSuggestion is false when ruled value differs from suggested", () => {
  expect(
    resolveCall(
      {
        "@call": "agreesWithSuggestion",
        args: { ruling: { "@path": "/ruling" }, suggested: { "@path": "/agent/suggested" } },
      },
      dataModel({
        ruling: { status: "ruled", value: "defer" },
        agent: { suggested: "promote" },
      }),
    ),
  ).toBe(false);
});

test("isBlind is true when mode is blind", () => {
  expect(
    resolveCall({ "@call": "isBlind", args: { mode: { "@path": "/mode" } } }, dataModel({ mode: "blind" })),
  ).toBe(true);
});

test("isBlind is false when mode is triage", () => {
  expect(
    resolveCall({ "@call": "isBlind", args: { mode: { "@path": "/mode" } } }, dataModel({ mode: "triage" })),
  ).toBe(false);
});

test("isTriage is true when mode is triage", () => {
  expect(
    resolveCall({ "@call": "isTriage", args: { mode: { "@path": "/mode" } } }, dataModel({ mode: "triage" })),
  ).toBe(true);
});

test("isTriage is false when mode is blind", () => {
  expect(
    resolveCall({ "@call": "isTriage", args: { mode: { "@path": "/mode" } } }, dataModel({ mode: "blind" })),
  ).toBe(false);
});

test("facetEquals is true when the facet matches", () => {
  expect(
    resolveCall(
      {
        "@call": "facetEquals",
        args: { facets: { "@path": "/facets" }, key: "date", value: "2026-06-14" },
      },
      dataModel({ facets: { date: "2026-06-14" } }),
    ),
  ).toBe(true);
});

test("facetEquals is false when the facet differs", () => {
  expect(
    resolveCall(
      {
        "@call": "facetEquals",
        args: { facets: { "@path": "/facets" }, key: "date", value: "2026-01-01" },
      },
      dataModel({ facets: { date: "2026-06-14" } }),
    ),
  ).toBe(false);
});

test("and is true when every value is true", () => {
  expect(resolveCall({ "@call": "and", args: { values: [true, true] } })).toBe(true);
});

test("and is false when any value is false", () => {
  expect(resolveCall({ "@call": "and", args: { values: [true, false] } })).toBe(false);
});

test("or is true when any value is true", () => {
  expect(resolveCall({ "@call": "or", args: { values: [false, true] } })).toBe(true);
});

test("or is false when every value is false", () => {
  expect(resolveCall({ "@call": "or", args: { values: [false, false] } })).toBe(false);
});

test("not is true when the value is false", () => {
  expect(resolveCall({ "@call": "not", args: { value: false } })).toBe(true);
});

test("not is false when the value is true", () => {
  expect(resolveCall({ "@call": "not", args: { value: true } })).toBe(false);
});

test("loadPacket refuses an unknown component and names it", () => {
  expectLoadError(
    packetWithCard([
      { id: "root", component: "Card", children: ["ghost"] },
      { id: "ghost", component: "Sparkline", text: "nope" },
    ]),
    "unknown_component",
    "Sparkline",
  );
});

test("loadPacket refuses an unknown @call and names it", () => {
  expectLoadError(
    packetWithCard([
      { id: "root", component: "Reveal", when: { "@call": "mysteryFn" }, child: "body" },
      { id: "body", component: "Text", text: "Hello" },
    ]),
    "unknown_function",
    "mysteryFn",
  );
});

test("loadPacket refuses an unknown @call nested inside args and names it", () => {
  expectLoadError(
    packetWithCard([
      {
        id: "root",
        component: "Reveal",
        when: { "@call": "and", args: { values: [{ "@call": "nestedMystery" }, true] } },
        child: "body",
      },
      { id: "body", component: "Text", text: "Hello" },
    ]),
    "unknown_function",
    "nestedMystery",
  );
});

test("loadPacket refuses bad_props and names the component id and prop", () => {
  const result = loadPacket(
    packetWithCard([
      { id: "root", component: "Card", children: ["body"] },
      { id: "body", component: "Text", text: 12 },
    ]),
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.code === "bad_props");
  expect(match).toBeDefined();
  expect(match?.message).toContain("body");
  expect(match?.message).toContain("text");
});

test("loadPacket refuses {path} without @path as bad_props naming the @path trap", () => {
  const result = loadPacket(
    packetWithCard([
      { id: "root", component: "Card", children: ["body"] },
      { id: "body", component: "Text", text: { path: "/item/title" } },
    ]),
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const match = result.errors.find((error) => error.code === "bad_props");
  expect(match).toBeDefined();
  expect(match?.message).toContain("@path");
});

test("isRuled works with omitted args after loadPacket normalization", () => {
  const raw = packetWithCard([
    { id: "root", component: "Reveal", when: { "@call": "isRuled" }, child: "body" },
    { id: "body", component: "Text", text: "Hello" },
  ]);
  const result = loadPacket(raw);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const when = result.packet.items[0]?.card[0]?.when;
  expect(when).toEqual({
    "@call": "isRuled",
    args: { ruling: { "@path": "/ruling" } },
  });
  expect(resolveDynamic(when, dataModel({ ruling: { status: "ruled", value: "promote" } }), rulingCatalog.functions)).toBe(
    true,
  );
  expect(resolveDynamic(when, dataModel({ ruling: { status: "unruled", value: null } }), rulingCatalog.functions)).toBe(
    false,
  );
});

test("loadPacket injects agreesWithSuggestion defaults without mutating the input", () => {
  const when = { "@call": "agreesWithSuggestion" };
  const raw = packetWithCard([
    { id: "root", component: "Reveal", when, child: "body" },
    { id: "body", component: "Text", text: "Hello" },
  ]);
  const result = loadPacket(raw);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(when).toEqual({ "@call": "agreesWithSuggestion" });
  expect(result.packet.items[0]?.card[0]?.when).toEqual({
    "@call": "agreesWithSuggestion",
    args: {
      ruling: { "@path": "/ruling" },
      suggested: { "@path": "/agent/suggested" },
    },
  });
});

test("loadPacket injects isBlind, isTriage and facetEquals defaults", () => {
  const raw = packetWithCard([
    {
      id: "root",
      component: "Column",
      children: ["blind", "triage", "facet"],
    },
    { id: "blind", component: "Reveal", when: { "@call": "isBlind" }, child: "blindText" },
    { id: "blindText", component: "Text", text: "blind" },
    { id: "triage", component: "Reveal", when: { "@call": "isTriage" }, child: "triageText" },
    { id: "triageText", component: "Text", text: "triage" },
    {
      id: "facet",
      component: "Reveal",
      when: { "@call": "facetEquals", args: { key: "date", value: "2026-06-14" } },
      child: "facetText",
    },
    { id: "facetText", component: "Text", text: "facet" },
  ]);
  const result = loadPacket(raw);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const card = result.packet.items[0]!.card;
  expect(card.find((node) => node.id === "blind")?.when).toEqual({
    "@call": "isBlind",
    args: { mode: { "@path": "/mode" } },
  });
  expect(card.find((node) => node.id === "triage")?.when).toEqual({
    "@call": "isTriage",
    args: { mode: { "@path": "/mode" } },
  });
  expect(card.find((node) => node.id === "facet")?.when).toEqual({
    "@call": "facetEquals",
    args: {
      facets: { "@path": "/facets" },
      key: "date",
      value: "2026-06-14",
    },
  });
});

test("a valid choice packet still loads after catalog checks", () => {
  const result = loadPacket(validChoicePacket());
  expect(result.ok).toBe(true);
});

const PROTOTYPE_COMPONENT_NAMES = ["constructor", "__proto__", "toString", "hasOwnProperty"] as const;
const PROTOTYPE_FUNCTION_NAMES = ["constructor", "__proto__", "toString"] as const;

for (const name of PROTOTYPE_COMPONENT_NAMES) {
  test(`loadPacket refuses prototype-key component "${name}" as unknown_component without throwing`, () => {
    expect(() => {
      expectLoadError(packetWithCard([{ id: "root", component: name }]), "unknown_component", name);
    }).not.toThrow();
  });

  test(`validateProps refuses prototype-key component "${name}" as unknown_component without throwing`, () => {
    let errors: ReturnType<typeof validateProps> | undefined;
    expect(() => {
      errors = validateProps(component(name));
    }).not.toThrow();
    expect(errors?.some((error) => error.code === "unknown_component")).toBe(true);
    expect(errors?.some((error) => error.message.includes(name))).toBe(true);
  });
}

for (const name of PROTOTYPE_FUNCTION_NAMES) {
  test(`loadPacket refuses @call named "${name}" as unknown_function without throwing`, () => {
    expect(() => {
      expectLoadError(
        packetWithCard([
          { id: "root", component: "Reveal", when: { "@call": name }, child: "body" },
          { id: "body", component: "Text", text: "Hello" },
        ]),
        "unknown_function",
        name,
      );
    }).not.toThrow();
  });
}

test('validateProps refuses prop "__proto__" on a known component as bad_props', () => {
  const node = JSON.parse('{"id":"node","component":"Text","text":"Hello","__proto__":{}}') as A2uiComponent;
  let errors: ReturnType<typeof validateProps> | undefined;
  expect(() => {
    errors = validateProps(node);
  }).not.toThrow();
  expect(errors?.some((error) => error.code === "bad_props")).toBe(true);
  expect(errors?.some((error) => error.message.includes("__proto__"))).toBe(true);
});

test('validateProps refuses prop "constructor" on a known component as bad_props', () => {
  let errors: ReturnType<typeof validateProps> | undefined;
  expect(() => {
    errors = validateProps(component("Text", { text: "Hello", constructor: 1 }));
  }).not.toThrow();
  expect(errors?.some((error) => error.code === "bad_props")).toBe(true);
  expect(errors?.some((error) => error.message.includes("constructor"))).toBe(true);
});

test("loadPacket never throws on odd JSON inputs", () => {
  const oddInputs: unknown[] = [
    null,
    [],
    5,
    "x",
    { items: null },
    true,
    undefined,
    { schema: "doquet/2" },
    { schema: "doquet/2", items: [null] },
    { schema: "doquet/2", items: [5] },
    { schema: "doquet/2", items: [[]] },
    {
      schema: "doquet/2",
      a2ui_version: "1.0",
      catalog: CATALOG,
      epistemic_mode: "triage",
      items: [
        {
          item_id: "item-1",
          inputs_sha256: "abc123",
          ruling: { kind: "choice", choices: [{ value: "promote", label: "Promote" }] },
          data: {},
          card: [null],
        },
      ],
    },
    {
      schema: "doquet/2",
      a2ui_version: "1.0",
      catalog: CATALOG,
      epistemic_mode: "triage",
      items: [
        {
          item_id: "item-1",
          inputs_sha256: "abc123",
          ruling: { kind: "choice", choices: [{ value: "promote", label: "Promote" }] },
          data: {},
          card: [5],
        },
      ],
    },
    {
      schema: "doquet/2",
      a2ui_version: "1.0",
      catalog: CATALOG,
      epistemic_mode: "triage",
      items: [
        {
          item_id: "item-1",
          inputs_sha256: "abc123",
          ruling: { kind: "choice", choices: [{ value: "promote", label: "Promote" }] },
          data: {},
          card: [[]],
        },
      ],
    },
    packetWithCard([
      { id: "root", component: "Card", children: ["body"], title: [[["nested"]]] },
      { id: "body", component: "Text", text: [[["nested"]]] },
    ]),
    packetWithCard([{ id: "root", component: "constructor" }]),
    packetWithCard([{ id: "root", component: "__proto__" }]),
    packetWithCard([
      { id: "root", component: "Reveal", when: { "@call": "toString" }, child: "body" },
      { id: "body", component: "Text", text: "Hello" },
    ]),
    packetWithCard([
      { id: "root", component: "Metric", label: "Count", value: { nested: [1, [2, [3]]] } },
    ]),
    { schema: "doquet/2", items: { not: "an array" } },
    [],
    Number.NaN,
  ];
  expect(oddInputs.length).toBeGreaterThanOrEqual(20);
  for (const input of oddInputs) {
    expect(() => loadPacket(input)).not.toThrow();
  }
});

test("validateProps refuses Metric.value {\"@path\": 5} as bad_props", () => {
  const errors = validateProps(component("Metric", { label: "Count", value: { "@path": 5 } }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
});

test("validateProps refuses Metric.value {\"@call\": 7} as bad_props", () => {
  const errors = validateProps(component("Metric", { label: "Count", value: { "@call": 7 } }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
});

test("validateProps refuses Tags.values {\"@path\": 5} as bad_props", () => {
  const errors = validateProps(component("Tags", { values: { "@path": 5 } }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
});

test("validateProps refuses Tags.values {\"@call\": 7} as bad_props", () => {
  const errors = validateProps(component("Tags", { values: { "@call": 7 } }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
});

test("validateProps refuses Evidence.items {\"@path\": 5} as bad_props", () => {
  const errors = validateProps(component("Evidence", { items: { "@path": 5 } }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
});

test("validateProps refuses Evidence.items {\"@call\": 7} as bad_props", () => {
  const errors = validateProps(component("Evidence", { items: { "@call": 7 } }));
  expect(errors.some((error) => error.code === "bad_props")).toBe(true);
});

test("validateProps still accepts a free dynamicValue that is not a binding or call", () => {
  expect(validateProps(component("Metric", { label: "Count", value: { n: 3 } }))).toEqual([]);
  expect(validateProps(component("Tags", { values: ["a", "b"] }))).toEqual([]);
  expect(validateProps(component("Evidence", { items: [{ href: "file.ts:1" }] }))).toEqual([]);
});

test("agreesWithSuggestion is false when ruling.value is undefined", () => {
  expect(
    resolveCall(
      {
        "@call": "agreesWithSuggestion",
        args: { ruling: { "@path": "/ruling" }, suggested: { "@path": "/agent/suggested" } },
      },
      dataModel({
        ruling: { status: "ruled" },
        agent: { suggested: "promote" },
      }),
    ),
  ).toBe(false);
});

test("agreesWithSuggestion is false when suggested is undefined", () => {
  expect(
    resolveCall(
      {
        "@call": "agreesWithSuggestion",
        args: { ruling: { "@path": "/ruling" }, suggested: { "@path": "/agent/suggested" } },
      },
      dataModel({
        ruling: { status: "ruled", value: "promote" },
        agent: {},
      }),
    ),
  ).toBe(false);
});

test("agreesWithSuggestion is false when both ruling.value and suggested are undefined", () => {
  expect(
    resolveCall(
      {
        "@call": "agreesWithSuggestion",
        args: { ruling: { "@path": "/ruling" }, suggested: { "@path": "/agent/suggested" } },
      },
      dataModel({
        ruling: { status: "ruled" },
        agent: {},
      }),
    ),
  ).toBe(false);
});

test("isRuledAs is false when args.value is undefined", () => {
  expect(
    resolveCall(
      { "@call": "isRuledAs", args: { ruling: { "@path": "/ruling" } } },
      dataModel({ ruling: { status: "ruled" } }),
    ),
  ).toBe(false);
});

test("isRuledAs is false when args.value is undefined even if the item is ruled with a value", () => {
  expect(
    resolveCall(
      { "@call": "isRuledAs", args: { ruling: { "@path": "/ruling" } } },
      dataModel({ ruling: { status: "ruled", value: "promote" } }),
    ),
  ).toBe(false);
});

test("catalog.json lists exactly COMPONENT_NAMES and FUNCTION_NAMES", () => {
  const catalog = readCatalogJson();
  expect(catalog.id).toBe(CATALOG_ID);
  expect(Object.keys(catalog.components).sort()).toEqual([...COMPONENT_NAMES].sort());
  expect(Object.keys(catalog.functions).sort()).toEqual([...FUNCTION_NAMES].sort());
});

const FUNCTION_SAMPLE_ARGS: Record<(typeof FUNCTION_LIST)[number], Record<string, unknown>> = {
  isRuled: { ruling: { status: "ruled", value: "promote" } },
  isUnruled: { ruling: { status: "unruled", value: null } },
  isSkipped: { ruling: { status: "skipped", value: null } },
  isRuledAs: { ruling: { status: "ruled", value: "promote" }, value: "promote" },
  agreesWithSuggestion: {
    ruling: { status: "ruled", value: "promote" },
    suggested: "promote",
  },
  isBlind: { mode: "blind" },
  isTriage: { mode: "triage" },
  facetEquals: { facets: { date: "2026-06-14" }, key: "date", value: "2026-06-14" },
  and: { values: [true, true] },
  or: { values: [false, true] },
  not: { value: false },
};

test("every function entry has args and a returns kind", () => {
  const catalog = readCatalogJson();
  const names = Object.keys(catalog.functions);
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) {
    const entry = catalog.functions[name];
    expect(entry).toBeDefined();
    expect(entry?.args).toBeDefined();
    expect(entry?.args !== null && typeof entry?.args === "object" && !Array.isArray(entry?.args)).toBe(
      true,
    );
    expect(typeof entry?.returns).toBe("string");
    expect(PROP_KINDS.has(entry?.returns as string)).toBe(true);
    for (const spec of Object.values(entry?.args as Record<string, unknown>)) {
      expect(isArgSpec(spec)).toBe(true);
      if (!isArgSpec(spec)) continue;
      expect(PROP_KINDS.has(spec.kind)).toBe(true);
      if ("required" in spec) expect(typeof spec.required).toBe("boolean");
    }
  }
});

/**
 * Required args that `checkCallShape` actually enforces in load.ts:
 * `and`/`or` return early and require `values`; `not` returns early and
 * requires `"value"` present; every other name uses `FUNCTION_REQUIRED_ARGS`.
 * `and`/`or`/`not` are also listed in `FUNCTION_REQUIRED_ARGS`, but the early
 * returns mean the lookup is not what load uses for those three names.
 */
function loadEnforcedRequiredArgs(name: string): readonly string[] {
  if (name === "and" || name === "or") return ["values"];
  if (name === "not") return ["value"];
  return FUNCTION_REQUIRED_ARGS[name] ?? [];
}

const CALL_DEFAULTS: Record<string, Record<string, { "@path": string }>> = {
  isRuled: { ruling: { "@path": "/ruling" } },
  isUnruled: { ruling: { "@path": "/ruling" } },
  isSkipped: { ruling: { "@path": "/ruling" } },
  isRuledAs: { ruling: { "@path": "/ruling" } },
  agreesWithSuggestion: {
    ruling: { "@path": "/ruling" },
    suggested: { "@path": "/agent/suggested" },
  },
  isBlind: { mode: { "@path": "/mode" } },
  isTriage: { mode: { "@path": "/mode" } },
  facetEquals: { facets: { "@path": "/facets" } },
};

test("catalog required args equal the set load.ts enforces", () => {
  const catalog = readCatalogJson();
  for (const name of FUNCTION_LIST) {
    const specs = catalog.functions[name]?.args as Record<string, CatalogArgSpec>;
    const catalogRequired = Object.entries(specs)
      .filter(([, spec]) => spec.required === true)
      .map(([arg]) => arg)
      .sort();
    expect(catalogRequired).toEqual([...loadEnforcedRequiredArgs(name)].sort());
  }
});

for (const name of FUNCTION_LIST) {
  test(`${name} catalog signature matches the implementation`, () => {
    const catalog = readCatalogJson();
    const entry = catalog.functions[name];
    expect(entry).toBeDefined();
    const specs = entry?.args as Record<string, CatalogArgSpec>;
    const impl = rulingCatalog.functions.get(name);
    expect(impl).toBeDefined();
    if (impl === undefined) return;

    const sample = FUNCTION_SAMPLE_ARGS[name];
    expect(Object.keys(specs).sort()).toEqual(Object.keys(sample).sort());

    const present = impl(sample);
    expect(present).toBe(true);

    for (const [arg, spec] of Object.entries(specs)) {
      expect(arg in sample).toBe(true);
      if (spec.required === true) {
        const omitted = { ...sample };
        delete omitted[arg];
        if (name === "and" || name === "or") {
          expect(() => impl(omitted)).toThrow();
        } else if (name === "not") {
          // coerceDynamicBoolean(undefined) is false, so not(omitted) is true.
          // Load still requires the key; the implementation does not return false.
          expect(impl(omitted)).toBe(true);
          const result = loadPacket(
            packetWithCard([
              { id: "root", component: "Reveal", when: { "@call": "not", args: {} }, child: "body" },
              { id: "body", component: "Text", text: "Hello" },
            ]),
          );
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.errors.some((error) => error.code === "bad_props")).toBe(true);
          }
        } else {
          expect(impl(omitted)).toBe(false);
        }
        continue;
      }
      const defaults = CALL_DEFAULTS[name];
      if (defaults !== undefined && arg in defaults) {
        const omittedCall = {
          "@call": name,
          args: Object.fromEntries(
            Object.entries(sample)
              .filter(([key]) => key !== arg)
              .map(([key, value]) => [key, value]),
          ),
        };
        const injectedCall = {
          "@call": name,
          args: { ...omittedCall.args, [arg]: defaults[arg] },
        };
        const omittedLoad = loadPacket(
          packetWithCard([
            { id: "root", component: "Reveal", when: omittedCall, child: "body" },
            { id: "body", component: "Text", text: "Hello" },
          ]),
        );
        const injectedLoad = loadPacket(
          packetWithCard([
            { id: "root", component: "Reveal", when: injectedCall, child: "body" },
            { id: "body", component: "Text", text: "Hello" },
          ]),
        );
        expect(omittedLoad.ok).toBe(true);
        expect(injectedLoad.ok).toBe(true);
        if (!omittedLoad.ok || !injectedLoad.ok) return;
        const model = dataModel();
        const omittedResolved = resolveDynamic(
          omittedLoad.packet.items[0]?.card[0]?.when,
          model,
          rulingCatalog.functions,
        );
        const injectedResolved = resolveDynamic(
          injectedLoad.packet.items[0]?.card[0]?.when,
          model,
          rulingCatalog.functions,
        );
        expect(omittedResolved).toBe(injectedResolved);
      } else {
        const omitted = { ...sample };
        delete omitted[arg];
        expect(typeof impl(omitted)).toBe("boolean");
      }
    }
  });
}
