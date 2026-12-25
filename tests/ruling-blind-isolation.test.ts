import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plugin } from "bun";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { loadOrThrow, renderPacketHtml, renderV2List } from "./helpers/v2-ssr";
import {
  assertBlindSafePacket,
  BlindIsolationError,
  filterBlindItems,
  FORBIDDEN_SHOW_KEYS,
  projectBlindItem,
} from "../src/ruling/blind-filter";
import { severityForKey } from "../src/ruling/severity-keys";
import type { BlindRulingItem } from "../src/ruling/types";
import { findBlindLeaks } from "../src/ruling/v2/blind";
import { CATALOG_ID } from "../src/ruling/v2/catalog";
import { loadPacket } from "../src/ruling/v2/load";
import type { ItemV2, PacketV2, RulingSpecV2 } from "../src/ruling/v2/types";

plugin({
  name: "svelte-server-compile",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const { js } = compile(source, { filename: path, generate: "server" });
      return { contents: js.code, loader: "js" };
    });
    build.onLoad({ filter: /\.svelte\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const transpiled = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
      const { js } = compileModule(transpiled, {
        filename: path.replace(/\.ts$/, ".js"),
        generate: "client",
      });
      return { contents: js.code, loader: "js" };
    });
  },
});

const root = import.meta.dir + "/..";

function makeBlindItem(overrides: Partial<BlindRulingItem> = {}): BlindRulingItem {
  return {
    client_id: "blind_0123456789abcdef",
    feature: "prose.rubric",
    adapter: "prose.text",
    inputs_sha256: "a".repeat(64),
    answer_status: "unruled",
    answer: {
      kind: "tags",
      tags: ["claim_scope", "hedge_discipline"],
      severities: ["clear", "mild"],
      allow_rewrite: true,
    },
    show: {
      text: "The method improves accuracy on every benchmark.",
      context: "Deck: demo. Surface: slide_text.",
    },
    facets: {
      deck: "demo",
      surface: "slide_text",
      adapter: "prose.text",
    },
    ...overrides,
  };
}

function v2BlindItem(
  over: {
    item_id?: string;
    ruling?: RulingSpecV2;
    text?: string;
    context?: string | null;
    surface?: string | null;
    facets?: ItemV2["facets"];
  } = {},
): ItemV2 {
  const item_id = over.item_id ?? "blind_0123456789abcdef";
  const text = over.text ?? "The method improves accuracy on every benchmark.";
  const context = over.context === undefined ? "Deck: demo. Surface: slide_text." : over.context;
  const surface = over.surface === undefined ? "slide_text" : over.surface;
  const ruling: RulingSpecV2 = over.ruling ?? {
    kind: "tags",
    tags: ["claim_scope", "hedge_discipline"],
    severities: ["clear", "mild"],
    allow_rewrite: true,
  };
  const children = ["text"];
  const card: ItemV2["card"] = [{ id: "text", component: "Text", text }];
  if (typeof context === "string" && context !== "") {
    children.push("context");
    card.push({ id: "context", component: "Text", text: context });
  }
  if (typeof surface === "string" && surface !== "") {
    children.push("surface");
    card.push({ id: "surface", component: "Text", text: surface });
  }
  if (ruling.kind === "tags") {
    children.push("tags");
    card.push({ id: "tags", component: "TagVerdicts" });
    if (ruling.allow_rewrite !== false) {
      children.push("rewrite");
      card.push({ id: "rewrite", component: "ProseRewrite" });
    }
  } else {
    children.push("choices");
    card.push({ id: "choices", component: "Choices" });
  }
  card.unshift({
    id: "root",
    component: "Card",
    title: { "@path": "/item/title" },
    children,
  });
  return {
    item_id,
    inputs_sha256: "a".repeat(64),
    ruling,
    data: {
      item: {
        title: text,
        text,
        ...(typeof context === "string" && context !== "" ? { context } : {}),
        ...(typeof surface === "string" && surface !== "" ? { surface } : {}),
      },
    },
    card,
    facets: over.facets ?? { deck: "demo", surface: "slide_text", adapter: "prose.text" },
  };
}

function v2BlindPacket(over: Record<string, unknown> = {}): PacketV2 & Record<string, unknown> {
  return {
    schema: "doquet/2",
    epistemic_mode: "blind",
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    views: [
      { id: "list", type: "list" },
      { id: "stack", type: "stack" },
    ],
    default_view: "list",
    packet_id: "p-h1",
    created_at: "2026-12-15T00:00:00Z",
    origin: { host: "local", store_kind: "x", store_path: "y", session_id: "s", task_id: "t" },
    items: [v2BlindItem()],
    ...over,
  };
}

const BINARY_PRESENT_ABSENT: RulingSpecV2 = {
  kind: "choice",
  choices: [
    { value: "present", label: "Yes, defect present", key: "y" },
    { value: "absent", label: "No, absent", key: "n" },
  ],
};

test("Negative Control #1: projectBlindItem & assertBlindSafePacket reject triage_meta and nested forbidden keys", () => {
  expect(() =>
    projectBlindItem({
      ...makeBlindItem(),
      triage_meta: { workflow_status: "open" },
    }),
  ).toThrow(BlindIsolationError);

  for (const key of [
    "verdict",
    "tag",
    "severity",
    "quote",
    "prediction",
    "is_probe",
    "detector_rules",
    "source_freshness",
    "freshness_state",
  ]) {
    expect(FORBIDDEN_SHOW_KEYS.has(key)).toBe(true);
    expect(() =>
      projectBlindItem({
        ...makeBlindItem(),
        show: {
          text: "Sentence",
          meta: { nested: { [key]: "leaked" } },
        },
      }),
    ).toThrow(/forbidden show key/i);
  }
  expect(FORBIDDEN_SHOW_KEYS.has("suggested_value")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("suggestion_reveal")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("suggested")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("suggested_action")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("suggested_label")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("predicted_value")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("agent_guess")).toBe(true);

  // Non-escalation: triage packet rejected in blind projection
  expect(() =>
    assertBlindSafePacket({
      packet_id: "p1",
      created_at: "2026-12-03T00:00:00Z",
      epistemic_mode: "triage",
      origin: { host: "local", store_kind: "x", store_path: "y", session_id: "s", task_id: "t" },
      items: [],
    }),
  ).toThrow(/epistemic_mode_mismatch/i);
});

test("Negative Control #5 (I5): projectBlindItem & assertBlindSafePacket reject source_freshness with failed_series_assertions", () => {
  const seriesFreshness = {
    state: "stale",
    figure_id: "s8_strip",
    source_path: "data/s8_subunit_dist.csv",
    pinned_sha256: "a".repeat(64),
    current_sha256: "a".repeat(64),
    failed_assertions: [],
    failed_series_assertions: [
      {
        name: "s8_run07_stays_intact",
        caption_label: "stays intact",
        op: "max_abs_delta_from_t0",
        scope: "both",
        mode: "frames",
        threshold: 5.0,
        actual_value: 46.0,
        offending_time: 100.0,
        baseline_value: 35.0,
        unit: "A",
        source_id: "s8_subunit_dist",
        source_path: "data/s8_subunit_dist.csv",
      },
    ],
  };

  // Directly in show
  expect(() =>
    projectBlindItem({
      ...makeBlindItem(),
      show: {
        text: "S8 trajectory strip",
        source_freshness: seriesFreshness,
      },
    }),
  ).toThrow(BlindIsolationError);

  // Nested inside show
  expect(() =>
    projectBlindItem({
      ...makeBlindItem(),
      show: {
        text: "S8 trajectory strip",
        nested: { source_freshness: seriesFreshness },
      },
    }),
  ).toThrow(BlindIsolationError);

  // Inside facets
  expect(() =>
    projectBlindItem({
      ...makeBlindItem(),
      facets: {
        deck: "demo",
        source_freshness: seriesFreshness,
      },
    }),
  ).toThrow(BlindIsolationError);

  // Inside triage_meta on a blind packet
  expect(() =>
    assertBlindSafePacket({
      packet_id: "p-i5-blind-triage-meta",
      created_at: "2026-12-07T00:00:00Z",
      epistemic_mode: "blind",
      origin: { host: "local", store_kind: "x", store_path: "y", session_id: "s", task_id: "t" },
      items: [
        {
          ...makeBlindItem(),
          triage_meta: { source_freshness: seriesFreshness },
        },
      ],
    }),
  ).toThrow(BlindIsolationError);

  // Inside show on a blind packet
  expect(() =>
    assertBlindSafePacket({
      packet_id: "p-i5-blind-show",
      created_at: "2026-12-07T00:00:00Z",
      epistemic_mode: "blind",
      origin: { host: "local", store_kind: "x", store_path: "y", session_id: "s", task_id: "t" },
      items: [
        {
          ...makeBlindItem(),
          show: {
            text: "S8 trajectory strip",
            source_freshness: seriesFreshness,
          },
        },
      ],
    }),
  ).toThrow(BlindIsolationError);
});

test("Negative Control #1: filterBlindItems searches only show.text/context and refuses non-neutral facets", () => {
  const items = [
    makeBlindItem({
      client_id: "blind_secret_handle_1111",
      show: { text: "Alpha sentence", context: "Deck: deckA. Surface: slide_text." },
      facets: { deck: "deckA", surface: "slide_text", adapter: "prose.text" },
    }),
    makeBlindItem({
      client_id: "blind_secret_handle_2222",
      show: { text: "Beta sentence", context: "Deck: deckB. Surface: speaker_notes." },
      facets: { deck: "deckB", surface: "speaker_notes", adapter: "figure.check" },
      adapter: "figure.check",
      answer_status: "ruled",
    }),
  ];

  // Searching by hidden client_id returns 0 matches (only show.text and show.context are searched)
  expect(filterBlindItems(items, { search: "secret_handle" })).toHaveLength(0);
  expect(filterBlindItems(items, { search: "alpha" })).toHaveLength(1);
  expect(filterBlindItems(items, { deck: "deckB", answer_status: "ruled" })).toHaveLength(1);

  for (const badFacet of ["severity", "tag", "source", "disagreement", "pattern_cluster", "is_probe", "relayed"]) {
    expect(() => filterBlindItems(items, { [badFacet]: "anything" })).toThrow(BlindIsolationError);
  }
});

const FORBIDDEN_DOM = [
  "severity",
  "quote",
  "prediction",
  "is_probe",
  "session_relayed",
  "triage_meta",
  "disagreement",
  "pattern_cluster",
  "open in editor",
  "data-tag",
];

function assertBlindDom(html: string): void {
  const lower = html.toLowerCase();
  for (const forbidden of FORBIDDEN_DOM) {
    expect(lower).not.toContain(forbidden);
  }
  expect(html).not.toMatch(/\btag\b/i);
}

async function renderBlindPacket(packet: Record<string, unknown>, ruledCards = false): Promise<string> {
  const { html } = await renderPacketHtml(packet, { stack: true, ruledCards });
  return html;
}

test("Negative Control #1: blind v2 path imports zero triage code and renders zero forbidden strings/attrs in DOM", async () => {
  const shell = readFileSync(join(root, "src/ruling/components/RulingShell.svelte"), "utf8");
  const v2 = readFileSync(join(root, "src/ruling/v2/V2Shell.svelte"), "utf8");
  expect(shell).not.toContain("TriageWorkbench");
  expect(v2).not.toContain("triage-filter");
  expect(v2).not.toContain("WaiversPreview");
  expect(v2).not.toContain("Open in Editor");

  const html = await renderBlindPacket(blindPacketForDom());
  expect(html).toContain("The method improves accuracy on every benchmark.");
  assertBlindDom(html);
});

function blindPacketForDom(): Record<string, unknown> {
  return v2BlindPacket({
    packet_id: "pkt-blind-ssr",
    created_at: "2026-12-18T00:00:00Z",
  });
}

// --- H1: one blind gate over the whole packet ---------------------------------------------

function blindPacket(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    packet_id: "p-h1",
    created_at: "2026-12-15T00:00:00Z",
    epistemic_mode: "blind",
    origin: { host: "local", store_kind: "x", store_path: "y", session_id: "s", task_id: "t" },
    items: [makeBlindItem()],
    ...over,
  };
}

test("H1: blind refuses forbidden key in answers", () => {
  expect(() =>
    assertBlindSafePacket(blindPacket({ answers: { c1: { answer: { verdict: "pass" } } } })),
  ).toThrow(/answers\.c1\.answer\.verdict/);
});

test("H1: blind refuses waivers, accepts empty waivers", () => {
  expect(() => assertBlindSafePacket(blindPacket({ waivers: [{ reason: "x" }] }))).toThrow(
    /waivers/,
  );
  expect(() => assertBlindSafePacket(blindPacket({ waivers: [] }))).not.toThrow();
});

test("H1: blind refuses forbidden key in item.answer", () => {
  const item = makeBlindItem();
  (item.answer as Record<string, unknown>).verdict = "pass";
  expect(() => assertBlindSafePacket(blindPacket({ items: [item] }))).toThrow(
    /items\[0\]\.answer\.verdict/,
  );
  expect(() => assertBlindSafePacket(blindPacket({ sheet_items: [item], items: [] }))).toThrow(
    /sheet_items\[0\]\.answer\.verdict/,
  );
});

test("H1: blind refuses casefolded item keys and top-level forbidden keys", () => {
  for (const key of ["Triage_Meta", "Is_Probe", "Subject_Key"]) {
    const item = { ...makeBlindItem(), [key]: {} };
    let err: unknown;
    try {
      assertBlindSafePacket(blindPacket({ items: [item] }));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(BlindIsolationError);
  }
  expect(() => assertBlindSafePacket(blindPacket({ Verdict: "x" }))).toThrow(BlindIsolationError);
});

test("H1: blind refuses missing mode with epistemic_mode_mismatch", () => {
  const p = blindPacket();
  delete p.epistemic_mode;
  expect(() => assertBlindSafePacket(p)).toThrow(/epistemic_mode_mismatch/);
});

test("H1: blind answers entries allow only the saved-answer keys", () => {
  expect(() =>
    assertBlindSafePacket(blindPacket({ answers: { c1: { answer: { kind: "x" }, hint: "h" } } })),
  ).toThrow(/answers\.c1\.hint/);
  expect(() =>
    assertBlindSafePacket(
      blindPacket({
        answers: {
          c1: { answer: { kind: "x" }, rewrite: null, ruled_at: "t", rev: 1, skipped: false, ruling_id: "r", epistemic_mode: "blind" },
        },
      }),
    ),
  ).not.toThrow();
});

test("H1: clean blind fixture passes", () => {
  const fixture = JSON.parse(
    readFileSync(join(root, "fixtures/ruling/producers-v2/blind-prose.json"), "utf8"),
  );
  const loaded = loadPacket(fixture);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  expect(findBlindLeaks(loaded.packet)).toEqual([]);
});

test("H1: shell shows banner on bad blind item", async () => {
  const bad = v2BlindPacket({
    items: [{ ...v2BlindItem(), triage_meta: { workflow_status: "open" } }],
  });
  const g = globalThis as Record<string, unknown>;
  const prev = g.document;
  g.document = {
    getElementById: (id: string) =>
      id === "mrx-ruling-packet" ? { textContent: JSON.stringify(bad) } : null,
    querySelector: () => null,
  };
  try {
    const { default: RulingShell } = await import("../src/ruling/components/RulingShell.svelte");
    const html = render(RulingShell, { props: {} }).body;
    expect(html).toContain('role="alert"');
    expect(html).toContain(
      "This page can't be shown because its data failed the calibration check.",
    );
    expect(html).not.toContain("triage_meta");
    expect(html).not.toContain("items[0]");
    expect(html).not.toContain("data-epistemic-mode");
    expect(html).not.toContain("Blind Calibration");
  } finally {
    g.document = prev;
  }
});

test("H1: blind allows triage_meta null, refuses non-null casefolded", () => {
  const ok = { ...makeBlindItem(), triage_meta: null, Triage_Meta: null };
  expect(() => assertBlindSafePacket(blindPacket({ items: [ok] }))).not.toThrow();
  const bad = { ...makeBlindItem(), Triage_Meta: {} };
  expect(() => assertBlindSafePacket(blindPacket({ items: [bad] }))).toThrow(BlindIsolationError);
});

test("H1: blind waivers: only absent/null/[] allowed", () => {
  for (const bad of [{}, "", 0, false, [{ reason: "x" }]]) {
    expect(() => assertBlindSafePacket(blindPacket({ waivers: bad }))).toThrow(/waivers/);
  }
  for (const ok of [null, []]) {
    expect(() => assertBlindSafePacket(blindPacket({ waivers: ok }))).not.toThrow();
  }
});

test("H1: blind refuses non-object items with invalid_packet", () => {
  for (const list of ["items", "sheet_items"]) {
    for (const bad of [null, "x", 3, []]) {
      let err: unknown;
      try {
        assertBlindSafePacket(blindPacket({ [list]: [makeBlindItem(), bad] }));
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(BlindIsolationError);
      expect((err as BlindIsolationError).reason).toBe("invalid_packet");
      expect((err as Error).message).toContain(`${list}[1]`);
    }
  }
});

test("H3: truncated embedded packet shows error, no fetch", async () => {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevFetch = g.fetch;
  let fetched = 0;
  g.fetch = () => {
    fetched += 1;
    throw new Error("fetch must not be called for an invalid embedded packet");
  };
  g.document = {
    getElementById: (id: string) =>
      id === "mrx-ruling-packet" ? { textContent: '{"packet_id": "x", "items": [' } : null,
    querySelector: () => null,
  };
  try {
    const { default: RulingShell } = await import("../src/ruling/components/RulingShell.svelte");
    const html = render(RulingShell, { props: {} }).body;
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("data-epistemic-mode");
    expect(html).not.toContain("Loading workbench");
    await new Promise((r) => setTimeout(r, 0));
    expect(fetched).toBe(0);
  } finally {
    g.document = prevDoc;
    g.fetch = prevFetch;
  }
});

test("H3: c/m map to the item's first and second severity; absent is a no-op", () => {
  expect(severityForKey("c", ["minor", "major"])).toBe("minor");
  expect(severityForKey("m", ["minor", "major"])).toBe("major");
  expect(severityForKey("m", ["minor"])).toBeNull();
  expect(severityForKey("c", [])).toBeNull();
  expect(severityForKey("c", undefined)).toBe("clear");
  expect(severityForKey("m", undefined)).toBe("mild");
  expect(severityForKey("x", ["a", "b"])).toBeNull();
});

test("M-3: blind refuses top-level client_id_map, packet_salt and seed", () => {
  for (const key of ["client_id_map", "packet_salt", "seed"]) {
    expect(() => assertBlindSafePacket(blindPacket({ [key]: key === "seed" ? 7 : "x" }))).toThrow(
      BlindIsolationError,
    );
  }
  expect(() => assertBlindSafePacket(blindPacket({ seed: null }))).not.toThrow();
});

// --- A2: a blind binary answer shows its chosen label and moves aria-pressed ---------------

test("A2: blind v2 shows the chosen binary label and moves aria-pressed", async () => {
  const html = await renderV2List(
    loadOrThrow(
      v2BlindPacket({
        packet_id: "pkt-blind-a2",
        created_at: "2026-12-18T00:00:00Z",
        items: [v2BlindItem({ item_id: "blind_binary_a2", ruling: BINARY_PRESENT_ABSENT })],
        answers: { blind_binary_a2: { answer: { value: "present" }, rev: 2 } },
        revs: { blind_binary_a2: 2 },
      }),
    ),
  );
  expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>\s*Yes, defect present(?: \[y\])?\s*<\/button>/);
  expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>\s*No, absent(?: \[n\])?\s*<\/button>/);
  expect(html).not.toMatch(/\btag\b/i);
  assertBlindDom(html);
});

// --- A3: grouped queue and separate page areas ---------------------------------------------

test("A3: assertBlindSafePacket keeps a string packet title and drops nothing else", () => {
  const kept = assertBlindSafePacket(blindPacket({ title: "Ideas to triage" })) as unknown as Record<string, unknown>;
  expect(kept.title).toBe("Ideas to triage");
  expect(() => assertBlindSafePacket(blindPacket({ title: "ok" }))).not.toThrow();
});

test("A3: blind queue groups under headings, has the three regions, and labels skip Decide later", async () => {
  const items = [
    v2BlindItem({ item_id: "blind_open_a3", ruling: BINARY_PRESENT_ABSENT }),
    v2BlindItem({ item_id: "blind_done_a3", ruling: BINARY_PRESENT_ABSENT }),
    v2BlindItem({ item_id: "blind_later_a3", ruling: BINARY_PRESENT_ABSENT }),
  ];
  const { html } = await renderPacketHtml(
    v2BlindPacket({
      packet_id: "pkt-blind-a3",
      created_at: "2026-12-18T00:00:00Z",
      items,
      answers: {
        blind_done_a3: { answer: { value: "present" }, rev: 1 },
        blind_later_a3: { answer: { skipped: true }, skipped: true, rev: 1 },
      },
    }),
    { stack: false },
  );

  expect(html).toContain("To rule");
  expect(html).toContain("Decide later");
  expect(html).toContain("Done");
  expect(html).toContain('aria-label="Your ruling"');
  expect(html).not.toContain("(skip) [s]");
  expect(html).not.toMatch(/class="wb-chip">ruled<\/span>/);
  expect(html).not.toMatch(/\btag\b/i);
  assertBlindDom(html);
});

// --- A4: sheet-only items on the blind page: text only, no ids, nothing selectable -------

test("A4: blind page lists sheet-only items as plain text with no ids and no tag words", async () => {
  const packet = JSON.parse(
    readFileSync(join(root, "fixtures/ruling/blind-isolation-v2/a4-sheet.json"), "utf8"),
  ) as PacketV2;
  const html = await renderBlindPacket(packet);
  expect(html).toContain("The method improves accuracy on every benchmark.");
  expect(html).toContain("2 items need the offline sheet");
  expect(html).toContain("Sheet claim about scope.");
  expect(html).toContain("(figure)");
  expect(html).not.toContain("blind_a4_main");
  expect(html).not.toContain("blind_a4_sheet_one");
  expect(html).not.toContain("blind_a4_sheet_two");
  expect(html).not.toMatch(/\btag\b/i);
  expect(html).not.toMatch(/-tag-/);
  assertBlindDom(html);
});

test("A4: blind sheet-only text is present in every view and ids stay out of text and attributes", async () => {
  const packet = JSON.parse(
    readFileSync(join(root, "fixtures/ruling/blind-isolation-v2/a4-sheet.json"), "utf8"),
  ) as PacketV2;
  const loaded = (await import("./helpers/v2-ssr")).loadOrThrow(packet);
  for (const view of ["list", "stack", "board"] as const) {
    const html = await (await import("./helpers/v2-ssr")).renderV2Shell({
      ...loaded,
      views: [{ id: view, type: view }],
      default_view: view,
    });
    expect(html).toContain("Sheet claim about scope.");
    expect(html).toContain("(figure)");
    expect(html).not.toContain("blind_a4_sheet_one");
    expect(html).not.toContain("blind_a4_sheet_two");
    expect(html).not.toContain("blind_a4_main");
    assertBlindDom(html);
  }
});

test("A4: the v2 blind shell takes nothing triage-side", () => {
  const src = readFileSync(join(root, "src/ruling/v2/V2Shell.svelte"), "utf8");
  expect(src).not.toContain("triage-filter");
  expect(src).not.toContain("TriageWorkbench");
  expect(src).not.toContain("WaiversPreview");
  expect(src).not.toContain("Open in Editor");
});

test("M2: v2 blind gate refuses a fullwidth forbidden key", () => {
  const packet = v2BlindPacket({
    items: [
      {
        ...v2BlindItem(),
        data: { item: { text: "hello", "ｖｅｒｄｉｃｔ": "LEAKED" } },
      },
    ],
  });
  expect(findBlindLeaks(packet).length).toBeGreaterThan(0);
  expect(loadPacket(packet).ok).toBe(false);
});

test("L1: v2 blind gate refuses a zero-width forbidden key", () => {
  const packet = v2BlindPacket({
    items: [
      {
        ...v2BlindItem(),
        data: { item: { text: "hello", "verdict\u200b": "LEAKED" } },
      },
    ],
  });
  expect(findBlindLeaks(packet).length).toBeGreaterThan(0);
  expect(loadPacket(packet).ok).toBe(false);
});

test("H2: v2 blind gate allows a reviewer's quote inside a saved answer", () => {
  const allowed = v2BlindPacket({
    answers: { "blind_0123456789abcdef": { answer: { value: "keep", quote: "verbatim", note: "ok" }, rev: 1 } },
  });
  expect(findBlindLeaks(allowed)).toEqual([]);
  expect(loadPacket(allowed).ok).toBe(true);
  const leaked = v2BlindPacket({
    items: [
      {
        ...v2BlindItem(),
        data: { item: { text: "hello", quote: "judge quote" } },
      },
    ],
  });
  expect(findBlindLeaks(leaked).length).toBeGreaterThan(0);
  expect(loadPacket(leaked).ok).toBe(false);
});

test("M3: v2 blind gate refuses data.item.suggested", () => {
  const packet = v2BlindPacket({
    items: [
      {
        ...v2BlindItem(),
        data: { item: { text: "hello", suggested: "promote" } },
      },
    ],
  });
  expect(findBlindLeaks(packet).length).toBeGreaterThan(0);
  expect(loadPacket(packet).ok).toBe(false);
});

test("A2-1: v2 blind gate refuses a non-text quote or note inside a saved answer", () => {
  const quoteObject = v2BlindPacket({
    answers: {
      "blind_0123456789abcdef": { answer: { value: "keep", quote: { judge_quote: "LEAK" } }, rev: 1 },
    },
  });
  expect(findBlindLeaks(quoteObject).length).toBeGreaterThan(0);
  expect(loadPacket(quoteObject).ok).toBe(false);
  const noteObject = v2BlindPacket({
    answers: {
      "blind_0123456789abcdef": { answer: { value: "keep", note: { verdict: "LEAK" } }, rev: 1 },
    },
  });
  expect(findBlindLeaks(noteObject).length).toBeGreaterThan(0);
  expect(loadPacket(noteObject).ok).toBe(false);
  const savedQuoteObject = v2BlindPacket({
    saved_answers: [
      {
        item_id: "blind_0123456789abcdef",
        answer: { value: "keep", quote: { suggested: "x" } },
        rev: 1,
      },
    ],
  });
  expect(findBlindLeaks(savedQuoteObject).length).toBeGreaterThan(0);
  expect(loadPacket(savedQuoteObject).ok).toBe(false);
  const textOk = v2BlindPacket({
    answers: {
      "blind_0123456789abcdef": { answer: { value: "keep", quote: "verbatim", note: "ok" }, rev: 1 },
    },
  });
  expect(findBlindLeaks(textOk)).toEqual([]);
  expect(loadPacket(textOk).ok).toBe(true);
});

test("A2-4: v2 blind gate refuses identity keys at any depth of every top-level key except items", () => {
  const packet = v2BlindPacket({ meta: { subject_key: "SECRET-SUBJECT" } });
  expect(findBlindLeaks(packet).length).toBeGreaterThan(0);
  expect(loadPacket(packet).ok).toBe(false);
});
