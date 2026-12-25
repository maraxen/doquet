import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { plugin } from "bun";
import { compile, compileModule } from "svelte/compiler";
import { getBlindAnswerStatus } from "../src/ruling/blind-filter";
import { savedEntryIsFine } from "../src/ruling/draft-state";
import { choicesFor } from "../src/ruling/choices";
import {
  computeWordDiff,
  filterTriageItems,
  formatSeriesAssertionSummary,
  formatSeriesExpectedBound,
  getFreshnessBadgeLabel,
  getTriageAnswerStatus,
  getTriageItemId,
  getTriageWorkflowStatus,
  isBatchEligible,
} from "../src/ruling/triage-filter";
import type {
  RulingAnswerSpec,
  SeriesAssertionFailure,
  TriageMeta,
  TriageRulingItem,
} from "../src/ruling/types";
import { CATALOG_ID } from "../src/ruling/v2/catalog";
import { loadPacket } from "../src/ruling/v2/load";
import type { ItemV2, PacketV2, RulingSpecV2 } from "../src/ruling/v2/types";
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

function origin() {
  return { host: "local", store_kind: "x", store_path: "y", session_id: "s", task_id: "t" };
}

function makeTriageItems(): TriageRulingItem[] {
  const raw = JSON.parse(
    readFileSync(root + "/fixtures/ruling/triage-mixed.json", "utf8"),
  ) as { items: TriageRulingItem[] };
  return raw.items;
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function rulingFromAnswer(answer: RulingAnswerSpec, meta: TriageMeta | undefined): RulingSpecV2 {
  if (answer.kind === "binary" || answer.kind === "classify") {
    const built = choicesFor(answer);
    const ruling: RulingSpecV2 & {
      positive?: string;
      negative?: string;
      options?: string[];
      labels?: Record<string, string>;
    } = {
      kind: "choice",
      choices: built.map((choice) => {
        const next: { value: string; label: string; key?: string } = {
          value: choice.value,
          label: choice.label,
        };
        if (answer.kind === "binary") {
          if (choice.value === answer.positive) next.key = "y";
          if (choice.value === answer.negative) next.key = "n";
        }
        return next;
      }),
    };
    if (answer.kind === "binary") {
      ruling.positive = answer.positive;
      ruling.negative = answer.negative;
    } else {
      ruling.options = built.map((choice) => choice.value);
    }
    if (answer.labels) ruling.labels = answer.labels;
    return ruling;
  }
  if (answer.kind === "tags") {
    const { kind: _kind, ...rest } = answer;
    return { kind: "tags", ...rest };
  }
  if (answer.kind === "conflict_choice") {
    const { kind: _kind, ...rest } = answer;
    const ruling: RulingSpecV2 = { kind: "conflict", ...rest };
    const source = meta?.relayed_candidates;
    if (ruling.kind === "conflict" && Array.isArray(source) && source.length > 0) {
      ruling.candidates = source
        .filter((entry) => typeof entry.ruling_id === "string" && entry.ruling_id !== "")
        .map((entry) => ({
          ruling_id: entry.ruling_id,
          verdicts: entry.verdicts ?? {},
          ...(typeof entry.rewrite === "string" || entry.rewrite === null ? { rewrite: entry.rewrite } : {}),
          ...(typeof entry.owner_rewrite === "string" || entry.owner_rewrite === null
            ? { owner_rewrite: entry.owner_rewrite }
            : {}),
        }));
    }
    return ruling;
  }
  if (answer.kind === "ack") {
    const { kind: _kind, ...rest } = answer;
    const ruling: RulingSpecV2 = { kind: "ack", ...rest };
    if (answer.require_note === true && ruling.kind === "ack") ruling.note = "required";
    if (ruling.kind === "ack" && ruling.needs_quote === undefined && meta?.needs_quote === true) {
      ruling.needs_quote = true;
    }
    return ruling;
  }
  if (answer.kind === "approve") {
    const { kind: _kind, ...rest } = answer;
    const ruling: RulingSpecV2 = { kind: "approve", ...rest };
    if (ruling.kind === "approve" && ruling.flow_lock === undefined && meta?.flow_lock === true) {
      ruling.flow_lock = true;
    }
    return ruling;
  }
  const command = textOf(answer.command) ?? textOf(meta?.cli_command);
  return command !== undefined ? { kind: "preview", command } : { kind: "preview" };
}

function v2ItemFromTriage(item: TriageRulingItem): ItemV2 {
  const show = (item.show ?? {}) as Record<string, unknown>;
  const meta = item.triage_meta;
  const itemId = item.client_id || item.item_id;
  const card: ItemV2["card"] = [];
  const children: string[] = [];
  const addText = (id: string, text: string) => {
    card.push({ id, component: "Text", text });
    children.push(id);
  };
  const title = textOf(show.text) ?? itemId;
  if (textOf(show.text)) addText("text", show.text as string);
  if (textOf(show.context)) addText("context", show.context as string);
  if (textOf(item.adapter)) addText("adapter", item.adapter);
  if (item.answer.kind === "approve") {
    const runId = textOf(show.run_id) ?? textOf(meta?.run_id);
    const outputPath = textOf(show.output_path) ?? textOf(meta?.output_path);
    const sha = textOf(show.sha256) ?? textOf(meta?.sha256);
    const fresh = show.fresh ?? meta?.fresh;
    if (runId) addText("run-id", runId);
    if (outputPath) addText("output-path", outputPath);
    if (sha) addText("sha256", sha);
    if (fresh === true) addText("fresh", "fresh");
    if (fresh === false) addText("fresh", "stale");
  }
  if (item.answer.kind === "classify") {
    const rule = textOf(show.rule) ?? textOf(meta?.rule);
    const match = textOf(show.match) ?? textOf(meta?.match);
    const field = textOf(show.field) ?? textOf(meta?.field);
    const panel = textOf(show.panel) ?? textOf(meta?.panel);
    if (rule) addText("rule", rule);
    if (match) addText("match", match);
    if (field) addText("field", field);
    if (panel) addText("panel", panel);
  }
  if (meta) {
    if (textOf(meta.workflow_status)) addText("workflow", meta.workflow_status);
    if (textOf(meta.source)) addText("source", meta.source);
    if (textOf(meta.tag)) addText("tag", meta.tag);
    if (textOf(meta.severity)) addText("severity", meta.severity);
    if (textOf(meta.reason)) addText("reason", meta.reason);
    if (meta.source_freshness) {
      const sf = meta.source_freshness;
      addText("fresh-state", sf.state);
      addText("fresh-figure", sf.figure_id);
      if (textOf(sf.source_path)) addText("fresh-path", sf.source_path);
      for (const [i, fa] of (sf.failed_assertions ?? []).entries()) {
        addText(`fresh-count-${i}`, fa.name);
        const op = fa.op === "eq" ? "" : `${fa.op} `;
        addText(`fresh-count-detail-${i}`, `expected ${op}${fa.expected}, actual ${fa.actual}`);
      }
      for (const [i, fa] of (sf.failed_series_assertions ?? []).entries()) {
        addText(`fresh-series-${i}`, fa.name);
        addText(`fresh-series-detail-${i}`, formatSeriesAssertionSummary(fa));
      }
      for (const [i, err] of (sf.errors ?? []).entries()) {
        addText(`fresh-err-${i}`, err);
      }
    }
    if (Array.isArray(meta.relayed_candidates)) {
      for (const [i, cand] of meta.relayed_candidates.entries()) {
        if (typeof cand.ruling_id !== "string" || cand.ruling_id === "") continue;
        addText(`relay-id-${i}`, cand.ruling_id);
        if (cand.verdicts) addText(`relay-verdicts-${i}`, JSON.stringify(cand.verdicts));
        const rewrite = textOf(cand.rewrite) ?? textOf(cand.owner_rewrite);
        if (rewrite) addText(`relay-rewrite-${i}`, rewrite);
      }
    }
  }
  const ruling = rulingFromAnswer(item.answer, meta);
  if (ruling.kind === "tags") {
    card.push({ id: "tags", component: "TagVerdicts" });
    children.push("tags");
    if (ruling.allow_rewrite !== false) {
      card.push({ id: "rewrite", component: "ProseRewrite" });
      children.push("rewrite");
    }
  } else if (ruling.kind === "conflict") {
    card.push({ id: "conflict", component: "ConflictSides" });
    children.push("conflict");
    if (ruling.allow_rewrite !== false) {
      card.push({ id: "rewrite", component: "ProseRewrite" });
      children.push("rewrite");
    }
  } else if (ruling.kind === "approve") {
    if (ruling.candidates?.length) {
      card.push({ id: "candidates", component: "Candidates" });
      children.push("candidates");
    }
    card.push({ id: "choices", component: "Choices" });
    children.push("choices");
  } else if (ruling.kind === "preview") {
    card.push({ id: "preview", component: "CommandPreview" });
    children.push("preview");
  } else {
    card.push({ id: "choices", component: "Choices" });
    children.push("choices");
  }
  card.unshift({
    id: "root",
    component: "Card",
    title: { "@path": "/item/title" },
    children,
  });
  return {
    item_id: itemId,
    inputs_sha256: item.inputs_sha256,
    ruling,
    data: {
      item: { title, ...(textOf(show.text) ? { text: show.text } : {}) },
      agent: meta ? { triage_meta: meta } : {},
    },
    card,
  };
}

function sheetItemsOf(extra: Record<string, unknown>): Array<{ item_id: string; text: string }> {
  const items = Array.isArray(extra.sheet_items) ? extra.sheet_items : [];
  return items.map((entry) => {
    const rec = entry as { client_id?: string; item_id?: string; show?: { text?: string } };
    const id = rec.client_id || rec.item_id || "";
    const text = textOf(rec.show?.text) ?? "(figure)";
    return { item_id: id, text };
  });
}

function triagePacket(
  items: TriageRulingItem[],
  extra: Record<string, unknown> = {},
): PacketV2 & Record<string, unknown> {
  const { sheet_items: _sheetItems, items: _ignored, ...rest } = extra;
  const packet: PacketV2 & Record<string, unknown> = {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    packet_id: "p",
    created_at: "2026-12-18T00:00:00Z",
    origin: origin(),
    items: items.map(v2ItemFromTriage),
    ...rest,
  };
  const sheets = sheetItemsOf(extra);
  if (sheets.length > 0) packet.sheet_items = sheets;
  return packet;
}

async function renderTriage(
  items: TriageRulingItem[],
  extra: Record<string, unknown> = {},
  ruledCards = false,
): Promise<string> {
  return (await renderPacketHtml(triagePacket(items, extra), { stack: true, ruledCards })).html;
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
  const approve = { kind: "approve", actions: ["graduate_to_figure"] } as TriageRulingItem["answer"];
  const withFlags = await renderTriage([flagged("prose.flow", approve, { needs_quote: true, flow_lock: true })]);
  expect(withFlags).toContain("Lock quote");
  const without = await renderTriage([flagged("prose.flow", approve, {})]);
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
    expect(loaded.translated).toBe(false);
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
      show: { text: "Original prose sentence." },
      triage_meta: {
        batch_kind: "promote_relayed",
        workflow_status: "conflict",
        relayed_candidates: [
          { ruling_id: "rel-a", verdicts: { claim_scope: "clear" }, owner_rewrite: "Fallback owner rewrite." },
          { ruling_id: "rel-b", verdicts: { claim_scope: "mild" }, owner_rewrite: "Second rewrite." },
        ],
      },
    },
    {
      client_id: "s4_repin",
      item_id: "prose.repin_requests|rk1",
      feature: "prose.repin_requests",
      adapter: "prose.repin_requests",
      inputs_sha256: "2".repeat(64),
      answer: { kind: "approve", actions: ["graduate_to_figure", "dismiss_request"], candidates: [] },
      show: { text: "Repin fig_a" },
      triage_meta: { run_id: "run-9", output_path: "out/fig.svg", sha256: "abcd", fresh: true },
    },
    {
      client_id: "s4_reader",
      item_id: "prose.reader_text|rt1",
      feature: "prose.reader_text",
      adapter: "prose.reader_text",
      inputs_sha256: "3".repeat(64),
      answer: { kind: "classify", options: ["fixed", "false_positive", "accepted"] },
      show: { text: "Reader text hit" },
      triage_meta: { batch_kind: "classify", rule: "R3", match: "truncate", field: "takeaway", panel: "A" },
    },
    {
      client_id: "s4_flow",
      item_id: "prose.flow|fl1",
      feature: "prose.flow",
      adapter: "prose.flow",
      inputs_sha256: "4".repeat(64),
      answer: { kind: "approve", actions: ["lock_outline"] },
      show: { text: "Lock outline" },
      triage_meta: {
        needs_quote: true,
        flow_lock: true,
        quote: "Approved outline quote",
        reviewed: "v1",
        candidate: "cand-1",
      },
    },
    {
      client_id: "s4_waiver",
      item_id: "prose.waivers|wv1",
      feature: "prose.waivers",
      adapter: "prose.waivers",
      inputs_sha256: "5".repeat(64),
      answer: { kind: "preview" },
      show: { text: "Waiver W-01" },
      triage_meta: { cli_command: "! mrx waive W-01 --target s1" },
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
    const html = await renderTriage([it]);
    if (it.client_id === "s4_prose_conflict") {
      expect(html).toContain("Fallback owner rewrite.");
      expect(html).toContain("Scoped prose default.");
    } else if (it.client_id === "s4_repin") {
      expect(html).toContain("run-9");
      expect(html).toContain("out/fig.svg");
    } else if (it.client_id === "s4_reader") {
      expect(html).toContain("R3");
      expect(html).toContain("truncate");
      expect(html).toContain("takeaway");
    } else if (it.client_id === "s4_flow") {
      expect(html).toContain("Lock quote");
      expect(html).toContain("Approved outline quote");
    } else if (it.client_id === "s4_waiver") {
      expect(html).toContain("! mrx waive W-01 --target s1");
      expect(html).toContain("Copy command");
    } else if (it.client_id === "s4_audit_preview") {
      expect(html).toContain("Read-only audit item (already owner-confirmed).");
      expect(html).not.toContain("Read-only CLI command");
    }
  }
});

test("Wave 22 §2.4: v2 cards render source_freshness state, figure, path, and failed assertions", async () => {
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
        failed_assertions: [{ name: "total_tubes", expected: 19, actual: 31, op: "eq" }],
      },
    },
  };

  const html = await renderTriage([staleItem]);
  expect(html).toContain("stale");
  expect(html).toContain("backup_grid");
  expect(html).toContain("data/signed_table.csv");
  expect(html).toContain("total_tubes");
  expect(html).toContain("expected 19, actual 31");
  expect(html).toContain("Open in Editor");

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
    const out = await renderTriage([item]);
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

  const seriesOnlyHtml = await renderTriage([seriesOnlyItem]);
  expect(seriesOnlyHtml).toContain("stale");
  expect(seriesOnlyHtml).toContain("s8_run07_stays_intact");
  expect(seriesOnlyHtml).toContain("stays intact");
  expect(seriesOnlyHtml).toContain("expected max_abs_delta_from_t0 5");
  expect(seriesOnlyHtml).toContain("actual 46 A");
  expect(seriesOnlyHtml).toContain("baseline 35 A");
  expect(seriesOnlyHtml).toContain("at t=100");
  expect(seriesOnlyHtml).toContain("both/frames");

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

  const combinedHtml = await renderTriage([combinedItem]);
  expect(combinedHtml).toContain("stale");
  expect(combinedHtml).toContain("n_runs");
  expect(combinedHtml).toContain("expected 8, actual 7");
  expect(combinedHtml).toContain("s8_envelope_bounds");
  expect(combinedHtml).toContain("expected between [30, 40], actual 46");
  expect(combinedHtml).toContain("full_series/envelope");
  expect(combinedHtml).toContain("s8_zero_origin");
  expect(combinedHtml).toContain("expected max_rise_from_t0 0, actual 2 nm");
  expect(combinedHtml).toContain("shown_frames/frames");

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
  const noSeriesHtml = await renderTriage([noSeriesItem]);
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
  const id = item.client_id!;
  return renderV2List(
    loadOrThrow(
      triagePacket(
        [item],
        entry ? { answers: { [id]: entry }, revs: { [id]: entry.rev } } : {},
      ),
    ),
  );
}

test("A2: ack shows the chosen action and moves aria-pressed", async () => {
  const item = a2Item({
    kind: "ack",
    actions: ["ack", "dismiss"],
    labels: { dismiss: "Dismiss it" },
  });
  const unruled = await renderA2(item);
  expect(pressedOf(unruled, "Dismiss it")).toBe("false");

  const dismissed = await renderA2(item, { answer: { action: "dismiss" }, rev: 3 });
  expect(pressedOf(dismissed, "Dismiss it")).toBe("true");
  expect(pressedOf(dismissed, "Ack")).toBe("false");

  const acked = await renderA2(item, { answer: { action: "ack" }, rev: 4 });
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
  expect(pressedOf(html, "Approve it")).toBe("true");
  expect(pressedOf(html, "Dismiss")).toBe("false");
  expect(html).toMatch(/class="rl-choice [^"]*"[^>]*aria-pressed="true"[^>]*>\s*Approve it/);

  const moved = await renderA2(item, { answer: { action: "dismiss" }, rev: 3 });
  expect(pressedOf(moved, "Dismiss")).toBe("true");
  expect(pressedOf(moved, "Approve it")).toBe("false");
});

test("A2: classify shows the chosen classification on buttons", async () => {
  const item = a2Item({
    kind: "classify",
    options: ["fixed", "false_positive"],
    labels: { fixed: "Fixed in source" },
  });
  const html = await renderA2(item, { answer: { classification: "fixed" }, rev: 2 });
  expect(pressedOf(html, "Fixed in source")).toBe("true");
  expect(pressedOf(html, "False positive")).toBe("false");
});

test("A2: binary shows the chosen value and moves aria-pressed", async () => {
  const item = a2Item({ kind: "binary", positive: "present", negative: "absent" });
  const html = await renderA2(item, { answer: { value: "absent" }, rev: 2 });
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

const a3Binary = { kind: "binary", positive: "present", negative: "absent" } as const;

test("A3: list groups sit under headings for To rule, Decide later and Done", async () => {
  const items = [
    a3Item("open_1", a3Binary),
    a3Item("open_2", a3Binary),
    a3Item("done_1", a3Binary),
    a3Item("later_1", a3Binary),
  ];
  const html = await renderV2List(
    loadOrThrow(
      triagePacket(items, {
        answers: {
          done_1: { answer: { value: "present" }, rev: 1 },
          later_1: { answer: { skipped: true }, skipped: true, rev: 1 },
        },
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
  const html = await renderTriage([a3Item("open_1", a3Binary)]);
  expect(html).toContain('aria-label="Search and filters"');
  expect(html).not.toContain("wb-filters-body");
  expect(html).not.toContain('aria-label="Filter by deck"');
});

test("A3: a binary card has a Your ruling region", async () => {
  const html = await renderTriage([a3Item("open_1", a3Binary)]);
  expect(html).toContain('aria-label="Your ruling"');
});

test("A3: a packet title is carried on the loaded packet", () => {
  const packet = loadOrThrow(triagePacket([a3Item("open_1", a3Binary)], { title: "Ideas to triage" }));
  expect(packet.title).toBe("Ideas to triage");
});

test("A3: a packet title is drawn in the v2 shell header", async () => {
  const html = await renderV2List(
    loadOrThrow(triagePacket([a3Item("open_1", a3Binary)], { title: "Ideas to triage" })),
  );
  expect(html).toContain("Ideas to triage");
});

test("A3: producer metadata is visible on the card", async () => {
  const item = a3Item("open_1", a3Binary, {
    triage_meta: {
      reason: "REASON_TEXT_A3",
      severity: "clear",
      source_freshness: { state: "stale", figure_id: "fig_x", errors: [] },
    },
  });
  const html = await renderTriage([item]);
  expect(html).toContain("REASON_TEXT_A3");
  expect(html).toContain("stale");
  expect(html).toContain("fig_x");
});

test("A3: queue rows drop the answer-status chip", async () => {
  const html = await renderV2List(
    loadOrThrow(
      triagePacket([a3Item("done_1", a3Binary)], {
        answers: { done_1: { answer: { value: "present" }, rev: 1 } },
      }),
    ),
  );
  expect(html).not.toMatch(/class="wb-chip">ruled<\/span>/);
});

test("A3: skip is not labelled (skip) [s]", async () => {
  const html = await renderTriage([a3Item("open_1", a3Binary)]);
  expect(html).not.toContain("(skip) [s]");
});

test("A3 fix 3: no empty warnings box when the item has no warnings", async () => {
  const html = await renderTriage([a3Item("open_1", a3Binary, { triage_meta: { reason: "plain" } })]);
  expect(html).not.toContain("wb-warnings");
});

test("A3 fix 3: a stale source is visible on the card", async () => {
  const html = await renderTriage([
    a3Item("open_1", a3Binary, {
      triage_meta: { source_freshness: { state: "stale", figure_id: "fig_x", errors: [] } },
    }),
  ]);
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
  const ack = await renderTriage([a3Item("ack_1", { kind: "ack", actions: ["ack", "dismiss"] } as TriageRulingItem["answer"])]);
  expect(ack).toContain('aria-label="Your ruling"');
  const approve = await renderTriage([
    a3Item("approve_1", { kind: "approve", actions: ["approve", "dismiss"] } as TriageRulingItem["answer"]),
  ]);
  expect(approve).toContain('aria-label="Your ruling"');
  const classify = await renderTriage([
    a3Item("classify_1", { kind: "classify", options: ["fixed", "false_positive"] } as TriageRulingItem["answer"]),
  ]);
  expect(classify).toContain('aria-label="Your ruling"');
});

test("A4: sheet-only ids stay out of the v2 DOM", async () => {
  const html = await renderTriage([], {
    sheet_only: ["sheet_id_a4_one", "sheet_id_a4_two"],
    sheet_items: [
      {
        client_id: "sheet_id_a4_one",
        feature: "prose.flow",
        adapter: "prose.flow",
        inputs_sha256: "8".repeat(64),
        answer: { kind: "approve", actions: ["graduate_to_figure"] },
        show: { text: "First sheet figure" },
        triage_meta: {},
      },
    ],
  });
  expect(html).not.toContain("sheet_id_a4_one");
  expect(html).not.toContain("sheet_id_a4_two");
});

test("A4: triage sheet-only items show their text in every view and hide ids", async () => {
  const extra = {
    sheet_only: ["sheet_id_a4_one", "sheet_id_a4_two"],
    sheet_items: [
      {
        client_id: "sheet_id_a4_one",
        feature: "prose.flow",
        adapter: "prose.flow",
        inputs_sha256: "8".repeat(64),
        answer: { kind: "approve", actions: ["graduate_to_figure"] },
        show: { text: "First sheet figure" },
        triage_meta: {},
      },
      {
        client_id: "sheet_id_a4_two",
        feature: "prose.flow",
        adapter: "prose.flow",
        inputs_sha256: "9".repeat(64),
        answer: { kind: "approve", actions: ["graduate_to_figure"] },
        show: {},
        triage_meta: {},
      },
    ],
  };
  const packet = loadOrThrow(triagePacket([a3Item("open_1", a3Binary)], extra));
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
  const html = await renderTriage([a3Item("open_1", a3Binary)]);
  expect(html).toContain("Open in Editor");
});
