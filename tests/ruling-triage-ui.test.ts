import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { plugin } from "bun";
import { compile } from "svelte/compiler";
import { render } from "svelte/server";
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
import type {
  SeriesAssertionFailure,
  TriageRulingItem,
  WorkbenchSnapshot,
} from "../src/ruling/types";

plugin({
  name: "svelte-server-compile",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const { js } = compile(source, { filename: path, generate: "server" });
      return { contents: js.code, loader: "js" };
    });
  },
});

const root = import.meta.dir + "/..";

function makeTriageItems(): TriageRulingItem[] {
  const raw = JSON.parse(
    readFileSync(root + "/fixtures/ruling/triage-mixed.json", "utf8"),
  ) as { items: TriageRulingItem[] };
  return raw.items;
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
  // First item is conflict with 2 relayed_candidates -> NOT batch eligible
  expect(isBatchEligible(items[0]!, {})).toBe(false);
  // Second item has 1 relayed candidate -> batch eligible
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
  // promote_relayed: ack, or relayed with exactly one candidate
  expect(isBatchEligible(flagged("a", ack, { batch_kind: "promote_relayed" }), {})).toBe(true);
  expect(
    isBatchEligible(
      flagged("a", tags, { batch_kind: "promote_relayed", workflow_status: "relayed", relayed_candidates: one }),
      {},
    ),
  ).toBe(true);
  expect(isBatchEligible(flagged("a", tags, { batch_kind: "promote_relayed" }), {})).toBe(false);
  // ack
  expect(isBatchEligible(flagged("a", ack, { batch_kind: "ack" }), {})).toBe(true);
  expect(isBatchEligible(flagged("a", classify, { batch_kind: "ack" }), {})).toBe(false);
  // classify
  expect(isBatchEligible(flagged("a", classify, { batch_kind: "classify" }), {})).toBe(true);
  expect(isBatchEligible(flagged("a", ack, { batch_kind: "classify" }), {})).toBe(false);
  // absent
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
  const { default: TriageWorkbench } = await import(
    "../src/ruling/components/TriageWorkbench.svelte"
  );
  const renderOne = (it: TriageRulingItem) =>
    render(TriageWorkbench, {
      props: {
        initialSnapshot: {
          packet_v: 2,
          packet_id: "p",
          epistemic_mode: "triage",
          read_only: false,
          total_open_count: 1,
          remaining_count: 0,
          items: [it],
          revs: {},
          answers: {},
        } as WorkbenchSnapshot,
      },
    }).body;
  const approve = { kind: "approve", actions: ["graduate_to_figure"] } as TriageRulingItem["answer"];
  const withFlags = renderOne(flagged("prose.flow", approve, { needs_quote: true, flow_lock: true }));
  expect(withFlags).toContain("Lock quote");
  const without = renderOne(flagged("prose.flow", approve, {}));
  expect(without).not.toContain("Lock quote");
});

test("computeWordDiff computes word-level insertions and deletions", () => {
  const tokens = computeWordDiff("Models always fail here.", "Models sometimes fail here.");
  expect(tokens.some((t) => t.kind === "del" && t.text === "always")).toBe(true);
  expect(tokens.some((t) => t.kind === "ins" && t.text === "sometimes")).toBe(true);
  expect(tokens.some((t) => t.kind === "equal" && t.text === "Models")).toBe(true);
});

test("TriageWorkbench.svelte renders full triage context, Open in Editor, and read-only waivers preview (OQ-3)", async () => {
  const { default: TriageWorkbench } = await import(
    "../src/ruling/components/TriageWorkbench.svelte"
  );
  const raw = JSON.parse(readFileSync(root + "/fixtures/ruling/triage-mixed.json", "utf8"));
  const snap: WorkbenchSnapshot = {
    packet_v: 2,
    packet_id: raw.packet_id,
    epistemic_mode: "triage",
    read_only: false,
    total_open_count: 2,
    remaining_count: 0,
    items: raw.items,
    revs: {},
    answers: {},
    waivers: raw.waivers,
  };

  const rendered = render(TriageWorkbench, { props: { initialSnapshot: snap } });
  const html = rendered.body;

  expect(html).toContain('data-epistemic-mode="triage"');
  expect(html).toContain("Open in Editor");
  expect(html).toContain("Universal hardware claim");
  expect(html).toContain("R_UNIVERSAL_QUANTIFIER");
  expect(html).toContain("W-PROSE-01");
  expect(html).toContain("! mrx waive W-PROSE-01");
  expect(html).toContain("Copy command");
  // OQ-3: zero mutating waiver or finalize buttons
  expect(html).not.toContain("Apply waiver");
  expect(html).not.toContain("Finalize --approve");
});

test("Negative Control #10: TriageWorkbench.svelte refuses a blind snapshot", async () => {
  const { default: TriageWorkbench } = await import(
    "../src/ruling/components/TriageWorkbench.svelte"
  );
  const blindSnap: WorkbenchSnapshot = {
    packet_v: 2,
    packet_id: "pkt-blind",
    epistemic_mode: "blind",
    read_only: false,
    total_open_count: 0,
    remaining_count: 0,
    items: [],
    revs: {},
    answers: {},
  };
  expect(() => render(TriageWorkbench, { props: { initialSnapshot: blindSnap } }).body).toThrow(
    /epistemic_mode_mismatch/i,
  );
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

test("B2, B3, M3, m1, m4: TriageWorkbench renders S4 metadata, owner_rewrite fallback, default_verdicts, flow inputs, and non-CLI preview audit", async () => {
  const { default: TriageWorkbench } = await import(
    "../src/ruling/components/TriageWorkbench.svelte"
  );

  const s4Items: TriageRulingItem[] = [
    {
      client_id: "s4_prose_conflict",
      item_id: "prose.rubric|conflict:run1:u1:slide_text",
      feature: "prose.rubric",
      adapter: "prose.triage",
      inputs_sha256: "1".repeat(64),
      answer: {
        kind: "conflict_choice",
        tags: ["claim_scope"],
        severities: ["clear", "mild"],
        default_verdicts: { claim_scope: "clear" },
        default_rewrite: "Scoped prose default.",
      },
      show: {
        text: "Original prose sentence.",
        triage_meta: {
          batch_kind: "promote_relayed",
          workflow_status: "conflict",
          relayed_candidates: [
            { ruling_id: "rel-a", verdicts: { claim_scope: "clear" }, owner_rewrite: "Fallback owner rewrite." },
            { ruling_id: "rel-b", verdicts: { claim_scope: "mild" }, owner_rewrite: "Second rewrite." },
          ],
        },
      },
    },
    {
      client_id: "s4_repin",
      item_id: "prose.repin_requests|rk1",
      feature: "prose.repin_requests",
      adapter: "prose.repin_requests",
      inputs_sha256: "2".repeat(64),
      answer: { kind: "approve", actions: ["graduate_to_figure", "dismiss_request"], candidates: [] },
      show: {
        text: "Repin fig_a",
        triage_meta: { run_id: "run-9", output_path: "out/fig.svg", sha256: "abcd", fresh: true },
      },
    },
    {
      client_id: "s4_reader",
      item_id: "prose.reader_text|rt1",
      feature: "prose.reader_text",
      adapter: "prose.reader_text",
      inputs_sha256: "3".repeat(64),
      answer: { kind: "classify", options: ["fixed", "false_positive", "accepted"] },
      show: {
        text: "Reader text hit",
        triage_meta: { batch_kind: "classify",  rule: "R3", match: "truncate", field: "takeaway", panel: "A" },
      },
    },
    {
      client_id: "s4_flow",
      item_id: "prose.flow|fl1",
      feature: "prose.flow",
      adapter: "prose.flow",
      inputs_sha256: "4".repeat(64),
      answer: { kind: "approve", actions: ["lock_outline"] },
      show: {
        text: "Lock outline",
        triage_meta: { needs_quote: true, flow_lock: true,  quote: "Approved outline quote", reviewed: "v1", candidate: "cand-1" },
      },
    },
    {
      client_id: "s4_waiver",
      item_id: "prose.waivers|wv1",
      feature: "prose.waivers",
      adapter: "prose.waivers",
      inputs_sha256: "5".repeat(64),
      answer: { kind: "preview" },
      show: {
        text: "Waiver W-01",
        triage_meta: { cli_command: "! mrx waive W-01 --target s1" },
      },
    },
    {
      client_id: "s4_audit_preview",
      item_id: "prose.rubric|audit:u2",
      feature: "prose.rubric",
      adapter: "prose.triage",
      inputs_sha256: "6".repeat(64),
      answer: { kind: "preview" },
      show: { text: "Confirmed audit sentence." },
    },
  ];

  for (const it of s4Items) {
    const snap: WorkbenchSnapshot = {
      packet_v: 2,
      packet_id: "pkt-s4",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: s4Items.length,
      remaining_count: 0,
      items: [it],
      revs: {},
      answers: {},
    };
    const html = render(TriageWorkbench, { props: { initialSnapshot: snap } }).body;
    if (it.client_id === "s4_prose_conflict") {
      expect(html).toContain("Fallback owner rewrite.");
      expect(html).toContain("Scoped prose default.");
    } else if (it.client_id === "s4_repin") {
      expect(html).toContain("run-9");
      expect(html).toContain("out/fig.svg");
      expect(html).toContain("disabled");
    } else if (it.client_id === "s4_reader") {
      expect(html).toContain("R3");
      expect(html).toContain("truncate");
      expect(html).toContain("takeaway");
    } else if (it.client_id === "s4_flow") {
      expect(html).toContain("Lock quote");
      expect(html).toContain("Approved outline quote");
      expect(html).toContain("cand-1");
    } else if (it.client_id === "s4_waiver") {
      expect(html).toContain("! mrx waive W-01 --target s1");
      expect(html).toContain("Copy command");
    } else if (it.client_id === "s4_audit_preview") {
      expect(html).toContain("Read-only audit item (already owner-confirmed).");
      expect(html).not.toContain("Read-only CLI command");
    }
  }
});

test("Wave 22 §2.4: TriageWorkbench renders source_freshness status chips, queue badge, and failed assertions", async () => {
  const { default: TriageWorkbench } = await import(
    "../src/ruling/components/TriageWorkbench.svelte"
  );

  const staleItem: TriageRulingItem = {
    client_id: "w22_stale_fig",
    item_id: "prose.flow|freshness:backup_grid",
    feature: "prose.flow",
    adapter: "prose.flow",
    inputs_sha256: "7".repeat(64),
    answer: {
      kind: "preview",
      command: "mrx flow figure update backup_grid --file new.svg",
    },
    show: {
      text: "Figure 'backup_grid' source artifact is stale",
      context: "Deck: wave1 | Figure: backup_grid | State: stale",
    },
    triage_meta: {
      editor_ref: { deck_dir: "/tmp/deck", slide_id: "sl-00000001" },
      source_freshness: {
        state: "stale",
        figure_id: "backup_grid",
        source_path: "data/signed_table.csv",
        pinned_sha256: "a1b2c3d4e5f60000",
        current_sha256: "e5f6071899990000",
        failed_assertions: [
          { name: "total_tubes", expected: 19, actual: 31, op: "eq" },
        ],
      },
    },
  };

  const snap: WorkbenchSnapshot = {
    packet_v: 2,
    packet_id: "pkt-w22-freshness",
    epistemic_mode: "triage",
    read_only: false,
    total_open_count: 1,
    remaining_count: 0,
    items: [staleItem],
    revs: {},
    answers: {},
  };

  const html = render(TriageWorkbench, { props: { initialSnapshot: snap } }).body;
  expect(html).toContain('data-freshness-state="stale"');
  expect(html).toContain("source: stale");
  expect(html).toContain("backup_grid");
  expect(html).toContain("data/signed_table.csv");
  expect(html).toContain("total_tubes");
  expect(html).toContain("expected 19, actual 31");
  expect(html).toContain("Open in Editor [o]");

  for (const state of ["fresh", "error", "unpinned"] as const) {
    const item: TriageRulingItem = {
      ...staleItem,
      client_id: `w22_${state}`,
      triage_meta: {
        source_freshness: {
          state,
          figure_id: `fig_${state}`,
          ...(state === "error" ? { errors: ["source path escapes project root"] } : {}),
        },
      },
    };
    const out = render(TriageWorkbench, {
      props: { initialSnapshot: { ...snap, items: [item] } },
    }).body;
    expect(out).toContain(`data-freshness-state="${state}"`);
    expect(out).toContain(`source: ${state}`);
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

  // Series-only failure on fresh bytes (matching SHAs, no failed count assertions)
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

  // Series-only failure when SHAs are omitted
  expect(
    getFreshnessBadgeLabel({
      state: "stale",
      figure_id: "fig_s8",
      failed_series_assertions: [seriesFailure],
    }),
  ).toBe("series check failed");

  // Combined SHA mismatch + series assertion failure
  expect(
    getFreshnessBadgeLabel({
      state: "stale",
      figure_id: "fig_s8",
      pinned_sha256: "a".repeat(64),
      current_sha256: "b".repeat(64),
      failed_series_assertions: [seriesFailure],
    }),
  ).toBe("stale + series check failed");

  // Combined count assertion failure + series assertion failure on fresh bytes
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

  // Stale without series failures (empty list or omitted) stays "stale"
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

test("Wave 25 I5 (AC-5): TriageWorkbench renders Failed series assertions, series-only vs combined badges, and omits section when absent", async () => {
  const { default: TriageWorkbench } = await import(
    "../src/ruling/components/TriageWorkbench.svelte"
  );

  const seriesOnlyItem: TriageRulingItem = {
    client_id: "w25_series_only",
    item_id: "prose.flow|freshness:s8_strip",
    feature: "prose.flow",
    adapter: "prose.flow",
    inputs_sha256: "8".repeat(64),
    answer: { kind: "preview", command: "mrx flow figure update s8_strip --file s8.svg" },
    show: {
      text: "Figure 's8_strip' featured series assertion failed",
      context: "Deck: wave25 | Figure: s8_strip | State: stale",
    },
    triage_meta: {
      source_freshness: {
        state: "stale",
        figure_id: "s8_strip",
        source_path: "data/s8_subunit_dist.csv",
        pinned_sha256: "f1f2f3f4f5f60000",
        current_sha256: "f1f2f3f4f5f60000",
        failed_assertions: [],
        failed_series_assertions: [
          {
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
            source_path: "data/s8_subunit_dist.csv",
          },
        ],
      },
    },
  };

  const baseSnap: WorkbenchSnapshot = {
    packet_v: 2,
    packet_id: "pkt-w25-series",
    epistemic_mode: "triage",
    read_only: false,
    total_open_count: 1,
    remaining_count: 0,
    items: [seriesOnlyItem],
    revs: {},
    answers: {},
  };

  const seriesOnlyHtml = render(TriageWorkbench, { props: { initialSnapshot: baseSnap } }).body;
  // Keeps data-freshness-state="stale" for chip filter compatibility while displaying series-specific wording
  expect(seriesOnlyHtml).toContain('data-freshness-state="stale"');
  expect(seriesOnlyHtml).toContain("source: series check failed");
  expect(seriesOnlyHtml).not.toContain("source: stale");
  expect(seriesOnlyHtml).not.toContain("stale + series check failed");
  expect(seriesOnlyHtml).toContain("Failed series assertions (1):");
  expect(seriesOnlyHtml).toContain("s8_run07_stays_intact");
  expect(seriesOnlyHtml).toContain("stays intact");
  expect(seriesOnlyHtml).toContain("expected max_abs_delta_from_t0 5");
  expect(seriesOnlyHtml).toContain("actual 46 A");
  expect(seriesOnlyHtml).toContain("baseline 35 A");
  expect(seriesOnlyHtml).toContain("at t=100");
  expect(seriesOnlyHtml).toContain("both/frames");

  // Combined stale SHA + count assertion + envelope between series failure (offending_time = null)
  const combinedItem: TriageRulingItem = {
    ...seriesOnlyItem,
    client_id: "w25_combined",
    triage_meta: {
      source_freshness: {
        state: "stale",
        figure_id: "s8_env_fig",
        source_path: "data/s8_env.csv",
        pinned_sha256: "1111111111111111",
        current_sha256: "2222222222222222",
        failed_assertions: [{ name: "n_runs", expected: 8, actual: 7, op: "eq" }],
        failed_series_assertions: [
          {
            name: "s8_envelope_bounds",
            caption_label: null,
            op: "between",
            scope: "full_series",
            mode: "envelope",
            threshold: null,
            min_value: 30,
            max_value: 40,
            actual_value: 46,
            offending_time: null,
            baseline_value: null,
            unit: null,
            source_id: "s8_env",
            source_path: "data/s8_env.csv",
          },
          {
            name: "s8_zero_origin",
            op: "max_rise_from_t0",
            scope: "shown_frames",
            mode: "frames",
            threshold: 0,
            actual_value: 2,
            offending_time: 0,
            baseline_value: 0,
            unit: "nm",
            source_path: "data/s8_env.csv",
          },
        ],
      },
    },
  };

  const combinedHtml = render(TriageWorkbench, {
    props: { initialSnapshot: { ...baseSnap, items: [combinedItem] } },
  }).body;
  expect(combinedHtml).toContain('data-freshness-state="stale"');
  expect(combinedHtml).toContain("source: stale + series check failed");
  expect(combinedHtml).toContain("Failed count assertions (1):");
  expect(combinedHtml).toContain("Failed series assertions (2):");
  expect(combinedHtml).toContain("s8_envelope_bounds");
  expect(combinedHtml).toContain("expected between [30, 40], actual 46");
  expect(combinedHtml).toContain("full_series/envelope");
  expect(combinedHtml).toContain("s8_zero_origin");
  expect(combinedHtml).toContain("expected max_rise_from_t0 0, actual 2 nm (baseline 0 nm) at t=0");
  expect(combinedHtml).toContain("shown_frames/frames");

  // source_freshness without failed_series_assertions must not render the series section
  const noSeriesItem: TriageRulingItem = {
    ...seriesOnlyItem,
    client_id: "w25_no_series",
    triage_meta: {
      source_freshness: {
        state: "stale",
        figure_id: "legacy_stale_fig",
        source_path: "data/legacy.csv",
        pinned_sha256: "aaaa1111aaaa1111",
        current_sha256: "bbbb2222bbbb2222",
      },
    },
  };
  const noSeriesHtml = render(TriageWorkbench, {
    props: { initialSnapshot: { ...baseSnap, items: [noSeriesItem] } },
  }).body;
  expect(noSeriesHtml).toContain("source: stale");
  expect(noSeriesHtml).not.toContain("Failed series assertions");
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

// --- A2: the chosen verdict shows in the queue and on the buttons -------------------------

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** aria-pressed of the action button whose visible text is `text`, or undefined. */
function pressedOf(html: string, text: string): string | undefined {
  const m = html.match(
    new RegExp(`<button[^>]*aria-pressed="(true|false)"[^>]*>\\s*${escapeRe(text)}\\s*</button>`),
  );
  return m?.[1];
}

/** The data-chosen value of the queue chip whose text is `text`, or undefined. */
function chosenChipOf(html: string, text: string): string | undefined {
  const m = html.match(new RegExp(`data-chosen="([^"]+)"[^>]*>\\s*${escapeRe(text)}\\s*<`));
  return m?.[1];
}

function a2Item(answer: Record<string, unknown>): TriageRulingItem {
  return {
    client_id: "a2_item",
    item_id: "a2|1",
    feature: "a2",
    adapter: "prose.feedback",
    inputs_sha256: "7".repeat(64),
    answer,
    show: { text: "Sample sentence." },
  } as unknown as TriageRulingItem;
}

async function renderA2(item: TriageRulingItem, entry?: { answer: Record<string, unknown>; rev: number }) {
  const { default: TriageWorkbench } = await import(
    "../src/ruling/components/TriageWorkbench.svelte"
  );
  const id = item.client_id!;
  return render(TriageWorkbench, {
    props: {
      // A ruled item is listed on the Done tab, so show that tab to see its chosen chip.
      initialTab: entry ? "done" : "open",
      initialSnapshot: {
        packet_v: 2,
        packet_id: "p-a2",
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: 1,
        remaining_count: 0,
        items: [item],
        revs: entry ? { [id]: entry.rev } : {},
        answers: entry ? { [id]: entry } : {},
      } as WorkbenchSnapshot,
    },
  }).body;
}

test("A2: ack shows the chosen action in the queue and moves aria-pressed", async () => {
  const item = a2Item({
    kind: "ack",
    actions: ["ack", "dismiss"],
    labels: { dismiss: "Dismiss it" },
  });
  const unruled = await renderA2(item);
  expect(unruled).not.toContain("data-chosen");

  const dismissed = await renderA2(item, { answer: { action: "dismiss" }, rev: 3 });
  expect(chosenChipOf(dismissed, "Dismiss it")).toBe("dismiss");
  expect(pressedOf(dismissed, "Dismiss it")).toBe("true");
  expect(pressedOf(dismissed, "Ack")).toBe("false");

  const acked = await renderA2(item, { answer: { action: "ack" }, rev: 4 });
  expect(chosenChipOf(acked, "Ack")).toBe("ack");
  expect(pressedOf(acked, "Ack")).toBe("true");
  expect(pressedOf(acked, "Dismiss it")).toBe("false");
});

test("A2: approve shows the chosen action and moves aria-pressed", async () => {
  const item = a2Item({
    kind: "approve",
    actions: ["approve", "dismiss"],
    labels: { approve: "Approve it" },
  });
  const html = await renderA2(item, { answer: { action: "approve" }, rev: 2 });
  expect(chosenChipOf(html, "Approve it")).toBe("approve");
  expect(pressedOf(html, "Approve it")).toBe("true");
  expect(pressedOf(html, "Dismiss")).toBe("false");
  expect(html).toMatch(/class="rl-choice [^"]*"[^>]*aria-pressed="true"[^>]*>\s*Approve it/);

  const moved = await renderA2(item, { answer: { action: "dismiss" }, rev: 3 });
  expect(chosenChipOf(moved, "Dismiss")).toBe("dismiss");
  expect(pressedOf(moved, "Dismiss")).toBe("true");
  expect(pressedOf(moved, "Approve it")).toBe("false");
});

test("A2: classify shows the chosen classification in the queue and on buttons", async () => {
  const item = a2Item({
    kind: "classify",
    options: ["fixed", "false_positive"],
    labels: { fixed: "Fixed in source" },
  });
  const html = await renderA2(item, { answer: { classification: "fixed" }, rev: 2 });
  expect(chosenChipOf(html, "Fixed in source")).toBe("fixed");
  expect(pressedOf(html, "Fixed in source")).toBe("true");
  expect(pressedOf(html, "False positive")).toBe("false");
});

test("A2: binary shows the chosen value in the queue and moves aria-pressed", async () => {
  const item = a2Item({ kind: "binary", positive: "present", negative: "absent" });
  const html = await renderA2(item, { answer: { value: "absent" }, rev: 2 });
  expect(chosenChipOf(html, "No, absent")).toBe("absent");
  expect(pressedOf(html, "No, absent")).toBe("true");
  expect(pressedOf(html, "Yes, defect present")).toBe("false");
});

// --- A2 fix round 1: a pressed verdict stays distinguishable on primary buttons -----------

/** Declarations of the rule whose selector is exactly `selector`, or undefined. */
function cssRuleBody(css: string, selector: string): string | undefined {
  // The selector may be the first of a comma list, as with the existing pressed rule.
  const head = new RegExp(`(^|\\})\\s*${escapeRe(selector)}\\s*(,[^{]*)?\\{`, "m").exec(css);
  if (!head) return undefined;
  const open = head.index + head[0].length;
  return css.slice(open, css.indexOf("}", open));
}

/** The value of `property` in a declaration block, or undefined. */
function cssDecl(body: string | undefined, property: string): string | undefined {
  const m = body?.match(new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+);`));
  return m?.[1]?.trim();
}

test("A2 fix 1: a chosen verdict is visible among primary buttons", () => {
  const css = (readFileSync(root + "/src/styles/ui.css", "utf8") + readFileSync(root + "/src/styles/ruling.css", "utf8"));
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

  // The unchosen primary must not share the pressed fill.
  expect(cssDecl(unchosenPrimary, "background")).toBe("var(--bg)");
  expect(cssDecl(pressed, "background")).toBe("var(--accent)");
  expect(cssDecl(unchosenPrimary, "background")).not.toBe(cssDecl(pressed, "background"));
  expect(cssDecl(unchosenPrimary, "color")).toBe("var(--fg)");
  expect(cssDecl(unchosenPrimary, "border-color")).toBe("var(--rule-strong)");

  // Hover still shows the accent border on those buttons.
  expect(cssDecl(unchosenHover, "border-color")).toBe("var(--accent)");

  // The check mark gives the pressed state a non-colour cue.
  expect(checkMark).toContain(`content: "✓ "`);
});

// --- A3: grouped queue and separate page areas ---------------------------------------------

function a3Item(id: string, answer: TriageRulingItem["answer"], extra: Record<string, unknown> = {}) {
  return {
    client_id: id,
    item_id: `item|${id}`,
    feature: "prose.feedback",
    adapter: "prose.feedback",
    inputs_sha256: "5".repeat(64),
    answer,
    show: { text: `Text of ${id}.` },
    ...extra,
  } as unknown as TriageRulingItem;
}

async function renderA3(
  items: TriageRulingItem[],
  answers: WorkbenchSnapshot["answers"] = {},
  packetExtra: Record<string, unknown> = {},
  initialTab: "open" | "later" | "done" = "open",
): Promise<string> {
  const { default: TriageWorkbench } = await import(
    "../src/ruling/components/TriageWorkbench.svelte"
  );
  return render(TriageWorkbench, {
    props: {
      initialTab,
      initialSnapshot: {
        packet_v: 2,
        packet_id: "p-a3",
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: items.length,
        remaining_count: 0,
        items,
        revs: {},
        answers,
        packet: { packet_id: "p-a3", created_at: "", epistemic_mode: "triage", origin: {}, items, ...packetExtra },
      } as unknown as WorkbenchSnapshot,
    },
  }).body;
}

const a3Binary = { kind: "binary", positive: "present", negative: "absent" } as const;

test("A3: queue groups sit under real headings with counts of the list", async () => {
  const items = [
    a3Item("open_1", a3Binary),
    a3Item("open_2", a3Binary),
    a3Item("done_1", a3Binary),
    a3Item("later_1", a3Binary),
  ];
  const html = await renderA3(items, {
    done_1: { answer: { value: "present" }, rev: 1 },
    later_1: { answer: { skipped: true }, skipped: true, rev: 1 },
  });
  // The groups are now tabs, in the same order, each with the count of its list.
  const tab = (label: string, n: number) =>
    new RegExp(`<button[^>]*class="rl-tab"[^>]*>\\s*<span class="rl-tab-label">${label}</span>\\s*(?:<!--[^>]*-->)?<span class="rl-tab-count">${n}</span>`);
  expect(html).toMatch(tab("To rule", 2));
  expect(html).toMatch(tab("Later", 1));
  expect(html).toMatch(tab("Done", 1));
  expect(html.indexOf(">To rule<")).toBeLessThan(html.indexOf(">Later<"));
  expect(html.indexOf(">Later<")).toBeLessThan(html.indexOf(">Done<"));
});

test("A3: search and filters are a button, closed until pressed, with the filters out of the page", async () => {
  const html = await renderA3([a3Item("open_1", a3Binary)]);
  expect(html).toContain('aria-label="Search and filters"');
  expect(html).not.toContain("wb-filters-body");
  expect(html).not.toContain('aria-label="Filter by deck"');
});

test("A3: the page has Queue, This item and Your ruling regions", async () => {
  const html = await renderA3([a3Item("open_1", a3Binary)]);
  expect(html).toContain('aria-label="Queue"');
  expect(html).toContain('aria-label="This item"');
  expect(html).toContain('aria-label="Your ruling"');
});

test("A3: header shows the title, the open count, the status pill and the mode badge", async () => {
  const items = [a3Item("open_1", a3Binary), a3Item("open_2", a3Binary), a3Item("done_1", a3Binary)];
  const html = await renderA3(items, { done_1: { answer: { value: "present" }, rev: 1 } }, { title: "Ideas to triage" });
  expect(html).toContain("Ideas to triage");
  expect(html).toContain("2 to rule");
  expect(html).toContain("wb-status-pill");
  expect(html).toContain("Triage Mode");
});

test("A3: without a packet title the header keeps today's title", async () => {
  const html = await renderA3([a3Item("open_1", a3Binary)]);
  expect(html).toContain("Triage &amp; Audit Workbench");
});

test("A3: producer metadata is in a closed Details; warnings stay visible outside it", async () => {
  const item = a3Item("open_1", a3Binary, {
    triage_meta: {
      reason: "REASON_TEXT_A3",
      severity: "clear",
      source_freshness: { state: "stale", figure_id: "fig_x", errors: [] },
    },
  });
  const html = await renderA3([item]);
  const start = html.indexOf('<details class="wb-meta-details"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("</details>", start);
  const inside = html.slice(start, end);
  expect(inside).toContain("<summary");
  expect(inside).toContain("Details");
  expect(inside).toContain("REASON_TEXT_A3");
  expect(inside).not.toMatch(/<details[^>]*\sopen/);
  expect(html.slice(0, start)).toContain("source: stale");
});

test("A3: queue rows drop the answer-status chip; the chosen chip is ok, not accent", async () => {
  const html = await renderA3(
    [a3Item("done_1", a3Binary)],
    { done_1: { answer: { value: "present" }, rev: 1 } },
    {},
    "done",
  );
  expect(html).not.toMatch(/class="wb-chip">ruled<\/span>/);
  expect(html).toMatch(/<span class="wb-chip ok" data-chosen="present">/);
});

test("A3: skip is labelled Decide later [s]", async () => {
  const html = await renderA3([a3Item("open_1", a3Binary)]);
  expect(html).toContain("Decide later [s]");
  expect(html).not.toContain("(skip) [s]");
});

// --- A3 fix round 1 ------------------------------------------------------------------------

test("A3 fix 3: no empty warnings box when the item has no warnings", async () => {
  const html = await renderA3([a3Item("open_1", a3Binary, { triage_meta: { reason: "plain" } })]);
  expect(html).not.toContain("wb-warnings");
});

test("A3 fix 3: the warnings box renders when a source is stale", async () => {
  const html = await renderA3([
    a3Item("open_1", a3Binary, {
      triage_meta: { source_freshness: { state: "stale", figure_id: "fig_x", errors: [] } },
    }),
  ]);
  expect(html).toContain("wb-warnings");
});

test("A3 fix 4: the Details summary carries a disclosure marker that changes when open", () => {
  const css = (readFileSync(root + "/src/styles/ui.css", "utf8") + readFileSync(root + "/src/styles/ruling.css", "utf8"));
  expect(css).toMatch(/\.wb-meta-details > summary::before\s*\{\s*content:\s*"▸"/);
  expect(css).toMatch(/\.wb-meta-details\[open\] > summary::before\s*\{\s*content:\s*"▾"/);
  expect(css).not.toContain(".wb-filters-summary");
});

test("A3 fix 5: ack, approve and classify rows end with a plain Decide later button", async () => {
  const ack = await renderA3([a3Item("ack_1", { kind: "ack", actions: ["ack", "dismiss"] } as TriageRulingItem["answer"])]);
  expect(ack).toMatch(/<button[^>]*class="wb-btn"[^>]*>\s*Decide later \[s\]\s*<\/button>\s*<\/div>/);
  const approve = await renderA3([
    a3Item("approve_1", { kind: "approve", actions: ["approve", "dismiss"] } as TriageRulingItem["answer"]),
  ]);
  expect(approve).toMatch(/<button[^>]*class="wb-btn"[^>]*>\s*Decide later \[s\]\s*<\/button>\s*<\/div>/);
  const classify = await renderA3([
    a3Item("classify_1", { kind: "classify", options: ["fixed", "false_positive"] } as TriageRulingItem["answer"]),
  ]);
  expect(classify).toMatch(/<button[^>]*class="wb-btn"[^>]*>\s*Decide later \[s\]\s*<\/button>\s*<\/div>/);
});

test("A3 fix 7: the keyboard legend describes the displayed order, not the filtered list", () => {
  const legend = readFileSync(root + "/src/ruling/components/KeyboardLegend.svelte", "utf8");
  expect(legend).not.toContain("in filtered list");
  expect(legend).toContain("in the order the queue shows");
});

// --- A4: sheet-only items are listed, and the labels download is offered offline -----------

type A4Packet = NonNullable<WorkbenchSnapshot["packet"]>;

function a4Item(client_id: string, text: string | undefined): TriageRulingItem {
  return {
    client_id,
    feature: "prose.flow",
    adapter: "prose.flow",
    inputs_sha256: "8".repeat(64),
    answer: { kind: "approve", actions: ["graduate_to_figure"] },
    show: text === undefined ? {} : { text },
    triage_meta: {},
  } as unknown as TriageRulingItem;
}

function a4Packet(sheet_only: string[], sheet_items: TriageRulingItem[]): A4Packet {
  return {
    packet_id: "pkt-a4",
    created_at: "2026-12-16T00:00:00Z",
    epistemic_mode: "triage",
    origin: { host: "local", store_kind: "x", store_path: "y", session_id: "s", task_id: "t" },
    items: [],
    sheet_only,
    sheet_items,
  } as unknown as A4Packet;
}

async function renderTriageA4(packet: A4Packet): Promise<string> {
  const { default: TriageWorkbench } = await import(
    "../src/ruling/components/TriageWorkbench.svelte"
  );
  return render(TriageWorkbench, {
    props: {
      initialSnapshot: {
        packet_v: 2,
        packet_id: "pkt-a4",
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: 0,
        remaining_count: 0,
        items: [],
        revs: {},
        answers: {},
        packet,
      } as WorkbenchSnapshot,
    },
  }).body;
}

test("A4: triage page lists sheet-only items under a count heading, as plain text, with no ids", async () => {
  const html = await renderTriageA4(
    a4Packet(
      ["sheet_id_a4_one", "sheet_id_a4_two"],
      [a4Item("sheet_id_a4_one", "First sheet figure"), a4Item("sheet_id_a4_two", undefined)],
    ),
  );
  expect(html).toContain("2 items need the offline sheet");
  expect(html).toContain("First sheet figure");
  expect(html).toContain("(figure)");
  expect(html).not.toContain("sheet_id_a4_one");
  expect(html).not.toContain("sheet_id_a4_two");
  // Inside the Queue region, after the queue, and before the detail pane.
  const queueAt = html.indexOf('aria-label="Queue"');
  const headingAt = html.indexOf("2 items need the offline sheet");
  const detailAt = html.indexOf('aria-label="This item"');
  expect(queueAt).toBeGreaterThan(-1);
  expect(headingAt).toBeGreaterThan(queueAt);
  expect(headingAt).toBeLessThan(detailAt);
});

test("A4: sheet-only heading is singular for one item and escapes item text", async () => {
  const html = await renderTriageA4(
    a4Packet(["sheet_id_a4_solo"], [a4Item("sheet_id_a4_solo", "<b>bold</b> claim")]),
  );
  expect(html).toContain("1 item needs the offline sheet");
  expect(html).toContain("&lt;b>bold&lt;/b> claim");
  expect(html).not.toContain("<b>bold</b>");
});

test("A4: count heading uses the larger of sheet_only and sheet_items, and shows the rows it has", async () => {
  const html = await renderTriageA4(
    a4Packet(["sheet_id_a4_x", "sheet_id_a4_y", "sheet_id_a4_z"], [a4Item("sheet_id_a4_x", "Kept row")]),
  );
  expect(html).toContain("3 items need the offline sheet");
  expect(html).toContain("Kept row");
  expect(html).not.toContain("sheet_id_a4_");
});

test("A4: no sheet items means no sheet section, even with an empty queue", async () => {
  const html = await renderTriageA4(a4Packet([], []));
  expect(html).not.toContain("need the offline sheet");
  expect(html).not.toContain("needs the offline sheet");
});

test("A4: the sheet section stays visible when the queue is empty", async () => {
  const html = await renderTriageA4(a4Packet(["sheet_id_a4_v"], [a4Item("sheet_id_a4_v", "Visible row")]));
  expect(html).toContain("No items match the current filters.");
  expect(html).toContain("1 item needs the offline sheet");
  expect(html).toContain("Visible row");
});
