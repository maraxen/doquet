import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { plugin } from "bun";
import { compile, compileModule } from "svelte/compiler";
import { getBlindAnswerStatus } from "../src/ruling/blind-filter";
import { savedEntryIsFine } from "../src/ruling/draft-state";
import {
  computeWordDiff,
  filterTriageItems,
  formatSeriesExpectedBound,
  getFreshnessBadgeLabel,
  getTriageAnswerStatus,
  getTriageItemId,
  getTriageWorkflowStatus,
  isBatchEligible,
} from "../src/ruling/triage-filter";
import type { SeriesAssertionFailure, TriageRulingItem } from "../src/ruling/types";
import { loadPacket } from "../src/ruling/v2/load";
import type { PacketV2 } from "../src/ruling/v2/types";
import { loadOrThrow, renderPacketHtml, renderV2List, renderV2Shell } from "./helpers/v2-ssr";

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

function makeTriageItems(): TriageRulingItem[] {
  return [
    {
      client_id: "triage_item_001",
      item_id: "prose.rubric|run1-f1",
      feature: "prose.rubric",
      subject_key: "run1-f1",
      adapter: "prose.triage",
      inputs_sha256: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      is_probe: false,
      answer_status: "unruled",
      answer: {
        kind: "conflict_choice",
        tags: ["claim_scope", "evidence_gap"],
        severities: ["clear", "mild"],
        allow_rewrite: true,
      },
      show: {
        text: "The benchmark proves 10x speedup on every hardware target.",
        context: "Deck: demo-deck. Surface: slide_text.",
      },
      facets: {
        deck: "demo-deck",
        surface: "slide_text",
        adapter: "prose.triage",
        severity: "clear",
        tag: "claim_scope",
        source: "session_relayed",
        disagreement: "conflict",
      },
      triage_meta: {
        batch_kind: "promote_relayed",
        workflow_status: "conflict",
        source: "session_relayed",
        tag: "claim_scope",
        severity: "clear",
        quote: "proves 10x speedup on every hardware target",
        reason: "Generalizes beyond tested A100 hardware.",
        suggestion: "Scope to A100 measurements.",
        detector_rules: ["R_UNIVERSAL_QUANTIFIER"],
        disagreement: "conflict",
        is_probe: false,
        pattern_cluster: {
          cluster_id: "cl_scope_1",
          label: "Universal hardware claim",
          tag: "claim_scope",
          surface: "slide_text",
          sentence_shape: "proves <X> on every <Y>",
          n: 4,
          n_clear: 3,
          n_mild: 1,
          cohort_share: 0.25,
        },
        relayed_candidates: [
          {
            ruling_id: "rel-1",
            verdicts: { claim_scope: "clear" },
            rewrite: "The benchmark achieves 10x speedup on A100 GPUs.",
          },
          {
            ruling_id: "rel-2",
            verdicts: { claim_scope: "mild" },
            rewrite: "The benchmark shows up to 10x speedup on A100 GPUs.",
          },
        ],
        editor_ref: {
          deck_dir: "presentation/demo-deck",
          slide_id: "slide-04",
        },
      },
    },
    {
      client_id: "triage_item_002",
      item_id: "prose.rubric|run1-f2",
      feature: "prose.rubric",
      subject_key: "run1-f2",
      adapter: "prose.triage",
      inputs_sha256: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      is_probe: false,
      answer_status: "unruled",
      answer: {
        kind: "tags",
        tags: ["hedge_discipline"],
        severities: ["clear", "mild"],
        allow_rewrite: true,
      },
      show: {
        text: "Latency drops noticeably after quantization.",
        context: "Deck: demo-deck. Surface: speaker_notes.",
      },
      facets: {
        deck: "demo-deck",
        surface: "speaker_notes",
        adapter: "prose.triage",
        severity: "mild",
        tag: "hedge_discipline",
        source: "session_relayed",
        disagreement: "tp",
      },
      triage_meta: {
        batch_kind: "promote_relayed",
        workflow_status: "relayed",
        source: "session_relayed",
        tag: "hedge_discipline",
        severity: "mild",
        quote: "drops noticeably",
        reason: "Vague qualifier without percentage.",
        disagreement: "tp",
        is_probe: false,
        relayed_candidates: [
          {
            ruling_id: "rel-3",
            verdicts: { hedge_discipline: "mild" },
            rewrite: "Latency drops by 34% after INT8 quantization.",
          },
        ],
      },
    },
  ] as unknown as TriageRulingItem[];
}

function loadTriageFixture(name: string): PacketV2 {
  return JSON.parse(readFileSync(root + "/fixtures/ruling/triage-ui-v2/" + name, "utf8")) as PacketV2;
}

function withSavedAnswers(
  packet: PacketV2,
  answers: Record<string, { answer: Record<string, unknown>; rev: number; skipped?: boolean }>,
): PacketV2 {
  const saved_answers = Object.entries(answers).map(([id, entry]) => ({
    ...entry,
    item_id: id,
  }));
  const revs = Object.fromEntries(Object.entries(answers).map(([id, entry]) => [id, entry.rev]));
  return { ...packet, answers, revs, saved_answers } as PacketV2;
}

async function renderTriage(packet: PacketV2, ruledCards = false): Promise<string> {
  return (await renderPacketHtml(packet, { stack: true, ruledCards })).html;
}

test("filterTriageItems supports full triage facets and keyword search", () => {
  const items = makeTriageItems();
  expect(filterTriageItems(items, { severity: "clear" })).toHaveLength(1);
  expect(filterTriageItems(items, { tag: "hedge_discipline" })).toHaveLength(1);
  expect(filterTriageItems(items, { disagreement: "conflict" })).toHaveLength(1);
  expect(filterTriageItems(items, { pattern_cluster: "cl_scope_1" })).toHaveLength(1);
  expect(filterTriageItems(items, { is_probe: "finding" })).toHaveLength(2);
  expect(filterTriageItems(items, { is_probe: "probe" })).toHaveLength(0);
  expect(filterTriageItems(items, { search: "quantization" })).toHaveLength(1);
});

test("isBatchEligible excludes ambiguous_multiple_relayed conflicts and allows single relayed", () => {
  const items = makeTriageItems();
  expect(isBatchEligible(items[0]!, {})).toBe(false);
  expect(isBatchEligible(items[1]!, {})).toBe(true);
});

function flagged(
  adapter: string,
  answer: TriageRulingItem["answer"],
  meta: Record<string, unknown>,
): TriageRulingItem {
  return {
    client_id: "flag_" + Math.random().toString(36).slice(2),
    item_id: "x|1",
    feature: "x",
    adapter,
    inputs_sha256: "9".repeat(64),
    answer,
    show: { text: "t" },
    triage_meta: meta,
  } as unknown as TriageRulingItem;
}

test("batch eligibility follows triage_meta.batch_kind", () => {
  const ack = { kind: "ack" } as TriageRulingItem["answer"];
  const classify = { kind: "classify", options: ["a"] } as TriageRulingItem["answer"];
  const tags = { kind: "tags", tags: ["t"], severities: ["clear"] } as TriageRulingItem["answer"];
  const one = [{ ruling_id: "r1", verdicts: {} }];
  expect(isBatchEligible(flagged("a", ack, { batch_kind: "promote_relayed" }), {})).toBe(true);
  expect(
    isBatchEligible(
      flagged("a", tags, { batch_kind: "promote_relayed", workflow_status: "relayed", relayed_candidates: one }),
      {},
    ),
  ).toBe(true);
  expect(isBatchEligible(flagged("a", tags, { batch_kind: "promote_relayed" }), {})).toBe(false);
  expect(isBatchEligible(flagged("a", ack, { batch_kind: "ack" }), {})).toBe(true);
  expect(isBatchEligible(flagged("a", classify, { batch_kind: "ack" }), {})).toBe(false);
  expect(isBatchEligible(flagged("a", classify, { batch_kind: "classify" }), {})).toBe(true);
  expect(isBatchEligible(flagged("a", ack, { batch_kind: "classify" }), {})).toBe(false);
  expect(isBatchEligible(flagged("a", ack, {}), {})).toBe(false);
  expect(isBatchEligible(flagged("a", classify, {}), {})).toBe(false);
});

test("adapter name alone grants nothing", () => {
  const ack = { kind: "ack" } as TriageRulingItem["answer"];
  const classify = { kind: "classify", options: ["a"] } as TriageRulingItem["answer"];
  for (const name of ["prose.triage", "prose.feedback", "prose.reader_text", "prose.text"]) {
    expect(isBatchEligible(flagged(name, ack, {}), {})).toBe(false);
    expect(isBatchEligible(flagged(name, classify, {}), {})).toBe(false);
  }
});

test("needs_quote and flow_lock flags drive the controls", async () => {
  const withFlags = await renderTriage(loadTriageFixture("flags-with.json"));
  expect(withFlags).toContain("Lock quote");
  const without = await renderTriage(loadTriageFixture("flags-without.json"));
  expect(without).not.toContain("Lock quote");
});

test("computeWordDiff computes word-level insertions and deletions", () => {
  const tokens = computeWordDiff("Models always fail here.", "Models sometimes fail here.");
  expect(tokens.some((t) => t.kind === "del" && t.text === "always")).toBe(true);
  expect(tokens.some((t) => t.kind === "ins" && t.text === "sometimes")).toBe(true);
  expect(tokens.some((t) => t.kind === "equal" && t.text === "Models")).toBe(true);
});

test("v2 triage cards render triage context and a read-only waivers preview (OQ-3)", async () => {
  const raw = JSON.parse(readFileSync(root + "/fixtures/ruling/producers-v2/triage-mixed.json", "utf8"));
  const html = (await renderPacketHtml(raw, { stack: true })).html;

  expect(html).toContain("Universal hardware claim");
  expect(html).toContain("R_UNIVERSAL_QUANTIFIER");
  expect(html).toContain("W-PROSE-01");
  expect(html).toContain("! mrx waive W-PROSE-01");
  expect(html).not.toContain("Apply waiver");
  expect(html).not.toContain("Finalize --approve");
  expect(html).toContain("Open in Editor");
});

test("a blind v2 packet loads onto the v2 shell", () => {
  const loaded = loadPacket(
    JSON.parse(readFileSync(root + "/fixtures/ruling/producers-v2/blind-prose.json", "utf8")),
  );
  expect(loaded.ok).toBe(true);
  if (loaded.ok) {
    expect(loaded.packet.epistemic_mode).toBe("blind");
  }
});

test("M4: getBlindAnswerStatus and getTriageAnswerStatus classify skip_* ruling_id and skipped flag as skipped", () => {
  const tItem = makeTriageItems()[0]!;
  expect(
    getTriageAnswerStatus(
      tItem,
      { [tItem.client_id!]: { answer: { skipped: true }, ruling_id: "skip_123" } },
      new Set(),
    ),
  ).toBe("skipped");
  expect(
    getBlindAnswerStatus(
      {
        client_id: "blind_1",
        feature: "prose.rubric",
        adapter: "prose.text",
        inputs_sha256: "a".repeat(64),
        answer: { kind: "tags", tags: ["claim_scope"], severities: ["clear", "mild"] },
        show: { text: "t" },
      },
      { blind_1: { answer: {}, ruling_id: "skip_abc" } },
      new Set(),
    ),
  ).toBe("skipped");
});

test("B2, B3, M3, m1, m4: v2 cards render S4 metadata, owner_rewrite fallback, default rewrite, flow inputs, and non-CLI preview audit", async () => {
  const cases: Array<{ file: string; id: string }> = [
    { file: "s4-prose-conflict.json", id: "s4_prose_conflict" },
    { file: "s4-repin.json", id: "s4_repin" },
    { file: "s4-reader.json", id: "s4_reader" },
    { file: "s4-flow.json", id: "s4_flow" },
    { file: "s4-waiver.json", id: "s4_waiver" },
    { file: "s4-audit-preview.json", id: "s4_audit_preview" },
  ];

  for (const entry of cases) {
    const html = await renderTriage(loadTriageFixture(entry.file));
    if (entry.id === "s4_prose_conflict") {
      expect(html).toContain("Fallback owner rewrite.");
      expect(html).toContain("Scoped prose default.");
    } else if (entry.id === "s4_repin") {
      expect(html).toContain("run-9");
      expect(html).toContain("out/fig.svg");
    } else if (entry.id === "s4_reader") {
      expect(html).toContain("R3");
      expect(html).toContain("truncate");
      expect(html).toContain("takeaway");
    } else if (entry.id === "s4_flow") {
      expect(html).toContain("Lock quote");
      expect(html).toContain("Approved outline quote");
    } else if (entry.id === "s4_waiver") {
      expect(html).toContain("! mrx waive W-01 --target s1");
      expect(html).toContain("Copy command");
    } else if (entry.id === "s4_audit_preview") {
      expect(html).toContain("Read-only audit item (already owner-confirmed).");
      expect(html).not.toContain("Read-only CLI command");
    }
  }
});

test("Wave 22 §2.4: v2 cards render source_freshness state, figure, path, and failed assertions", async () => {
  const html = await renderTriage(loadTriageFixture("w22-stale.json"));
  expect(html).toContain("stale");
  expect(html).toContain("backup_grid");
  expect(html).toContain("data/signed_table.csv");
  expect(html).toContain("total_tubes");
  expect(html).toContain("expected 19, actual 31");
  expect(html).toContain("Open in Editor");

  for (const state of ["fresh", "error", "unpinned"] as const) {
    const out = await renderTriage(loadTriageFixture(`w22-${state}.json`));
    expect(out).toContain(state);
    expect(out).toContain(`fig_${state}`);
    if (state === "error") {
      expect(out).toContain("source path escapes project root");
    }
  }
});

test("Wave 25 I5 (AC-5): freshness badge helpers distinguish series-only vs combined failures and format bounds", () => {
  const seriesFailure: SeriesAssertionFailure = {
    name: "s8_run07_stays_intact",
    caption_label: "stays intact",
    op: "max_abs_delta_from_t0",
    scope: "both",
    mode: "frames",
    threshold: 5,
    actual_value: 46,
    offending_time: 100,
    baseline_value: 35,
    unit: "A",
    source_id: "s8_subunit_dist",
    source_path: "data/s8_dist.csv",
  };

  expect(
    getFreshnessBadgeLabel({
      state: "stale",
      figure_id: "fig_s8",
      source_path: "data/s8_dist.csv",
      pinned_sha256: "a".repeat(64),
      current_sha256: "a".repeat(64),
      failed_assertions: [],
      failed_series_assertions: [seriesFailure],
    }),
  ).toBe("series check failed");

  expect(
    getFreshnessBadgeLabel({
      state: "stale",
      figure_id: "fig_s8",
      failed_series_assertions: [seriesFailure],
    }),
  ).toBe("series check failed");

  expect(
    getFreshnessBadgeLabel({
      state: "stale",
      figure_id: "fig_s8",
      pinned_sha256: "a".repeat(64),
      current_sha256: "b".repeat(64),
      failed_series_assertions: [seriesFailure],
    }),
  ).toBe("stale + series check failed");

  expect(
    getFreshnessBadgeLabel({
      state: "stale",
      figure_id: "fig_s8",
      pinned_sha256: "a".repeat(64),
      current_sha256: "a".repeat(64),
      failed_assertions: [{ name: "n_rows", expected: 10, actual: 9, op: "eq" }],
      failed_series_assertions: [seriesFailure],
    }),
  ).toBe("stale + series check failed");

  expect(
    getFreshnessBadgeLabel({
      state: "stale",
      figure_id: "fig_s8",
      pinned_sha256: "a".repeat(64),
      current_sha256: "b".repeat(64),
      failed_series_assertions: [],
    }),
  ).toBe("stale");
  expect(
    getFreshnessBadgeLabel({
      state: "fresh",
      figure_id: "fig_s8",
    }),
  ).toBe("fresh");
  expect(
    getFreshnessBadgeLabel({
      state: "error",
      figure_id: "fig_s8",
      errors: ["unreadable"],
    }),
  ).toBe("error");

  expect(formatSeriesExpectedBound(seriesFailure)).toBe("max_abs_delta_from_t0 5");
  expect(
    formatSeriesExpectedBound({
      name: "env_range",
      op: "between",
      scope: "full_series",
      mode: "envelope",
      min_value: 30,
      max_value: 40,
      actual_value: 46,
      source_path: "data/s8_env.csv",
    }),
  ).toBe("between [30, 40]");
  expect(
    formatSeriesExpectedBound({
      name: "zero_rise",
      op: "max_rise_from_t0",
      scope: "shown_frames",
      mode: "frames",
      threshold: 0,
      actual_value: 1.5,
      source_path: "data/s8_dist.csv",
    }),
  ).toBe("max_rise_from_t0 0");
});

test("Wave 25 I5 (AC-5): v2 cards render failed series assertions and omit the series text when absent", async () => {
  const seriesOnlyHtml = await renderTriage(loadTriageFixture("w25-series-only.json"));
  expect(seriesOnlyHtml).toContain("stale");
  expect(seriesOnlyHtml).toContain("s8_run07_stays_intact");
  expect(seriesOnlyHtml).toContain("stays intact");
  expect(seriesOnlyHtml).toContain("expected max_abs_delta_from_t0 5");
  expect(seriesOnlyHtml).toContain("actual 46 A");
  expect(seriesOnlyHtml).toContain("baseline 35 A");
  expect(seriesOnlyHtml).toContain("at t=100");
  expect(seriesOnlyHtml).toContain("both/frames");

  const combinedHtml = await renderTriage(loadTriageFixture("w25-combined.json"));
  expect(combinedHtml).toContain("stale");
  expect(combinedHtml).toContain("n_runs");
  expect(combinedHtml).toContain("expected 8, actual 7");
  expect(combinedHtml).toContain("s8_envelope_bounds");
  expect(combinedHtml).toContain("expected between [30, 40], actual 46");
  expect(combinedHtml).toContain("full_series/envelope");
  expect(combinedHtml).toContain("s8_zero_origin");
  expect(combinedHtml).toContain("expected max_rise_from_t0 0, actual 2 nm");
  expect(combinedHtml).toContain("shown_frames/frames");

  const noSeriesHtml = await renderTriage(loadTriageFixture("w25-no-series.json"));
  expect(noSeriesHtml).toContain("stale");
  expect(noSeriesHtml).not.toContain("s8_run07_stays_intact");
  expect(noSeriesHtml).not.toContain("series check failed");
});

test("I-2: a skipped saved entry never preselects Fine; an empty-tags answer does", () => {
  expect(savedEntryIsFine({ answer: { skipped: true } }, true)).toBe(false);
  expect(savedEntryIsFine({ answer: {}, skipped: true }, true)).toBe(false);
  expect(savedEntryIsFine({ answer: { tags: {} }, skipped: true }, true)).toBe(false);
  expect(savedEntryIsFine({ answer: { tags: {} } }, true)).toBe(true);
  expect(savedEntryIsFine({ answer: { tags: { a: "clear" } } }, true)).toBe(false);
  expect(savedEntryIsFine({ answer: { tags: {} } }, false)).toBe(false);
  expect(savedEntryIsFine(undefined, true)).toBe(false);
});

test("M-1: a skipped triage entry is not confirmed", () => {
  const item = makeTriageItems()[0]!;
  const id = getTriageItemId(item);
  const open = getTriageWorkflowStatus(item, {});
  expect(getTriageWorkflowStatus(item, { [id]: { answer: { skipped: true }, skipped: true } })).toBe(open);
  expect(getTriageWorkflowStatus(item, { [id]: { answer: { skipped: true } } })).toBe(open);
  expect(getTriageWorkflowStatus(item, { [id]: { answer: { tags: {} } } })).toBe("confirmed");
});

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pressedOf(html: string, text: string): string | undefined {
  const m = html.match(
    new RegExp(`<button[^>]*aria-pressed="(true|false)"[^>]*>\\s*${escapeRe(text)}(?: \\[[yn]\\])?\\s*</button>`),
  );
  return m?.[1];
}

async function renderA2(file: string, entry?: { answer: Record<string, unknown>; rev: number }) {
  const packet = loadTriageFixture(file);
  const id = packet.items[0]!.item_id;
  return renderV2List(loadOrThrow(entry ? withSavedAnswers(packet, { [id]: entry }) : packet));
}

test("A2: ack shows the chosen action and moves aria-pressed", async () => {
  const unruled = await renderA2("a2-ack.json");
  expect(pressedOf(unruled, "Dismiss it")).toBe("false");

  const dismissed = await renderA2("a2-ack.json", { answer: { action: "dismiss" }, rev: 3 });
  expect(pressedOf(dismissed, "Dismiss it")).toBe("true");
  expect(pressedOf(dismissed, "Ack")).toBe("false");

  const acked = await renderA2("a2-ack.json", { answer: { action: "ack" }, rev: 4 });
  expect(pressedOf(acked, "Ack")).toBe("true");
  expect(pressedOf(acked, "Dismiss it")).toBe("false");
});

test("A2: approve shows the chosen action and moves aria-pressed", async () => {
  const html = await renderA2("a2-approve.json", { answer: { action: "approve" }, rev: 2 });
  expect(pressedOf(html, "Approve it")).toBe("true");
  expect(pressedOf(html, "Dismiss")).toBe("false");
  expect(html).toMatch(/class="rl-choice [^"]*"[^>]*aria-pressed="true"[^>]*>\s*Approve it/);

  const moved = await renderA2("a2-approve.json", { answer: { action: "dismiss" }, rev: 3 });
  expect(pressedOf(moved, "Dismiss")).toBe("true");
  expect(pressedOf(moved, "Approve it")).toBe("false");
});

test("A2: classify shows the chosen classification on buttons", async () => {
  const html = await renderA2("a2-classify.json", { answer: { classification: "fixed" }, rev: 2 });
  expect(pressedOf(html, "Fixed in source")).toBe("true");
  expect(pressedOf(html, "False positive")).toBe("false");
});

test("A2: binary shows the chosen value and moves aria-pressed", async () => {
  const html = await renderA2("a2-binary.json", { answer: { value: "absent" }, rev: 2 });
  expect(pressedOf(html, "No, absent")).toBe("true");
  expect(pressedOf(html, "Yes, defect present")).toBe("false");
});

function cssRuleBody(css: string, selector: string): string | undefined {
  const head = new RegExp(`(^|\\})\\s*${escapeRe(selector)}\\s*(,[^{]*)?\\{`, "m").exec(css);
  if (!head) return undefined;
  const open = head.index + head[0].length;
  return css.slice(open, css.indexOf("}", open));
}

function cssDecl(body: string | undefined, property: string): string | undefined {
  const m = body?.match(new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+);`));
  return m?.[1]?.trim();
}

test("A2 fix 1: a chosen verdict is visible among primary buttons", () => {
  const css = readFileSync(root + "/src/styles/ruling.css", "utf8");
  const pressed = cssRuleBody(css, `.wb-btn[aria-pressed="true"]`);
  const unchosenPrimary = cssRuleBody(
    css,
    `.wb-action-row:has(.wb-btn[aria-pressed="true"]) .wb-btn.primary[aria-pressed="false"]`,
  );
  const unchosenHover = cssRuleBody(
    css,
    `.wb-action-row:has(.wb-btn[aria-pressed="true"]) .wb-btn.primary[aria-pressed="false"]:hover:not(:disabled)`,
  );
  const checkMark = cssRuleBody(css, `.wb-action-row .wb-btn[aria-pressed="true"]::before`);

  expect(pressed).toBeDefined();
  expect(unchosenPrimary).toBeDefined();
  expect(unchosenHover).toBeDefined();
  expect(checkMark).toBeDefined();

  expect(cssDecl(unchosenPrimary, "background")).toBe("var(--bg)");
  expect(cssDecl(pressed, "background")).toBe("var(--accent)");
  expect(cssDecl(unchosenPrimary, "background")).not.toBe(cssDecl(pressed, "background"));
  expect(cssDecl(unchosenPrimary, "color")).toBe("var(--fg)");
  expect(cssDecl(unchosenPrimary, "border-color")).toBe("var(--rule-strong)");
  expect(cssDecl(unchosenHover, "border-color")).toBe("var(--accent)");
  expect(checkMark).toContain(`content: "✓ "`);
});

test("A3: list groups sit under headings for To rule, Decide later and Done", async () => {
  const html = await renderV2List(
    loadOrThrow(
      withSavedAnswers(loadTriageFixture("a3-groups.json"), {
        done_1: { answer: { value: "present" }, rev: 1 },
        later_1: { answer: { skipped: true }, skipped: true, rev: 1 },
      }),
    ),
  );
  expect(html).toContain("To rule");
  expect(html).toContain("Decide later");
  expect(html).toContain("Done");
  const headings = [...html.matchAll(/class="v2-list-group-title[^"]*">([^<]+)</g)].map((match) => match[1]);
  expect(headings).toEqual(["To rule", "Decide later", "Done"]);
  expect(html.indexOf('aria-label="To rule"')).toBeLessThan(html.indexOf('aria-label="Decide later"'));
  expect(html.indexOf('aria-label="Decide later"')).toBeLessThan(html.indexOf('aria-label="Done"'));
});

test("A3: search and filters are a button, closed until pressed, with the filters out of the page", async () => {
  const html = await renderTriage(loadTriageFixture("a3-open.json"));
  expect(html).toContain('aria-label="Search and filters"');
  expect(html).not.toContain("wb-filters-body");
  expect(html).not.toContain('aria-label="Filter by deck"');
});

test("A3: a binary card has a Your ruling region", async () => {
  const html = await renderTriage(loadTriageFixture("a3-open.json"));
  expect(html).toContain('aria-label="Your ruling"');
});

test("A3: a packet title is carried on the translated packet", () => {
  const packet = loadOrThrow(loadTriageFixture("a3-title.json"));
  expect(packet.title).toBe("Ideas to triage");
});

test("A3: a packet title is drawn in the v2 shell header", async () => {
  const html = await renderV2List(loadOrThrow(loadTriageFixture("a3-title.json")));
  expect(html).toContain("Ideas to triage");
});

test("A3: producer metadata is visible on the card", async () => {
  const html = await renderTriage(loadTriageFixture("a3-meta.json"));
  expect(html).toContain("REASON_TEXT_A3");
  expect(html).toContain("stale");
  expect(html).toContain("fig_x");
});

test("A3: queue rows drop the answer-status chip", async () => {
  const html = await renderV2List(
    loadOrThrow(
      withSavedAnswers(loadTriageFixture("a3-done.json"), {
        done_1: { answer: { value: "present" }, rev: 1 },
      }),
    ),
  );
  expect(html).not.toMatch(/class="wb-chip">ruled<\/span>/);
});

test("A3: skip is not labelled (skip) [s]", async () => {
  const html = await renderTriage(loadTriageFixture("a3-open.json"));
  expect(html).not.toContain("(skip) [s]");
});

test("A3 fix 3: no empty warnings box when the item has no warnings", async () => {
  const html = await renderTriage(loadTriageFixture("a3-plain.json"));
  expect(html).not.toContain("wb-warnings");
});

test("A3 fix 3: a stale source is visible on the card", async () => {
  const html = await renderTriage(loadTriageFixture("a3-stale.json"));
  expect(html).toContain("stale");
  expect(html).toContain("fig_x");
});

test("A3 fix 4: the Details summary carries a disclosure marker that changes when open", () => {
  const css = readFileSync(root + "/src/styles/ruling.css", "utf8");
  expect(css).toMatch(/\.wb-meta-details > summary::before\s*\{\s*content:\s*"▸"/);
  expect(css).toMatch(/\.wb-meta-details\[open\] > summary::before\s*\{\s*content:\s*"▾"/);
  expect(css).not.toContain(".wb-filters-summary");
});

test("A3 fix 5: ack, approve and classify cards show their choice buttons", async () => {
  const ack = await renderTriage(loadTriageFixture("a3-ack.json"));
  expect(ack).toContain('aria-label="Your ruling"');
  const approve = await renderTriage(loadTriageFixture("a3-approve.json"));
  expect(approve).toContain('aria-label="Your ruling"');
  const classify = await renderTriage(loadTriageFixture("a3-classify.json"));
  expect(classify).toContain('aria-label="Your ruling"');
});

test("A4: sheet-only ids stay out of the v2 DOM", async () => {
  const html = await renderTriage(loadTriageFixture("a4-ids.json"));
  expect(html).not.toContain("sheet_id_a4_one");
  expect(html).not.toContain("sheet_id_a4_two");
});

test("A4: triage sheet-only items show their text in every view and hide ids", async () => {
  const packet = loadOrThrow(loadTriageFixture("a4-views.json"));
  for (const view of ["list", "stack", "board"] as const) {
    const html = await renderV2Shell({
      ...packet,
      views: [{ id: view, type: view }],
      default_view: view,
    });
    expect(html).toContain("2 items need the offline sheet");
    expect(html).toContain("First sheet figure");
    expect(html).toContain("(figure)");
    expect(html).not.toContain("sheet_id_a4_one");
    expect(html).not.toContain("sheet_id_a4_two");
  }
});

test("triage cards offer Open in Editor", async () => {
  const html = await renderTriage(loadTriageFixture("a3-open.json"));
  expect(html).toContain("Open in Editor");
});
