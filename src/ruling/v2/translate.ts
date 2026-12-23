import { choicesFor } from "../choices";
import { FORBIDDEN_SHOW_KEYS, foldBlindKey } from "../blind-filter";
import { formatSeriesAssertionSummary } from "../triage-filter";
import type {
  AckAnswerSpec,
  AnyRulingItem,
  ApproveAnswerSpec,
  BinaryAnswerSpec,
  ClassifyAnswerSpec,
  ConflictChoiceAnswerSpec,
  EpistemicMode,
  PreviewAnswerSpec,
  RulingAnswerSpec,
  RulingPacket,
  SavedAnswerEntry,
  TagsAnswerSpec,
  TriageMeta,
  TriageRulingItem,
  WaiverPreview,
} from "../types";
import { CATALOG_ID } from "./catalog";
import type {
  A2uiComponent,
  ChoiceSpec,
  ConflictCandidate,
  FacetValue,
  ItemV2,
  PacketV2,
  RulingSpecV2,
} from "./types";

const BLIND_FACET_KEYS = new Set(["deck", "surface", "adapter", "feature"]);
const BLIND_SHOW_KEYS = new Set([
  "text",
  "context",
  "surface",
  "image_svg",
  "image_png",
  "target_width_px",
]);

/**
 * v1 field paths today's BlindWorkbench and TriageWorkbench render.
 * Read from those two components before Task 10 deletes them.
 */
export const SHOWN_V1_FIELDS: readonly string[] = [
  "show.text",
  "show.context",
  "show.surface",
  "show.image_svg",
  "show.image_png",
  "show.target_width_px",
  "show.run_id",
  "show.output_path",
  "show.sha256",
  "show.fresh",
  "show.rule",
  "show.match",
  "show.field",
  "show.panel",
  "triage_meta.workflow_status",
  "triage_meta.source",
  "triage_meta.tag",
  "triage_meta.severity",
  "triage_meta.quote",
  "triage_meta.reason",
  "triage_meta.suggestion",
  "triage_meta.detector_rules",
  "triage_meta.disagreement",
  "triage_meta.pattern_cluster",
  "triage_meta.is_probe",
  "triage_meta.relayed_candidates",
  "triage_meta.waivers",
  "triage_meta.cli_command",
  "triage_meta.run_id",
  "triage_meta.output_path",
  "triage_meta.sha256",
  "triage_meta.fresh",
  "triage_meta.rule",
  "triage_meta.match",
  "triage_meta.field",
  "triage_meta.panel",
  "triage_meta.source_freshness",
  "answer.labels",
  "answer.positive",
  "answer.negative",
  "answer.options",
  "answer.tags",
  "answer.severities",
  "answer.actions",
  "answer.candidates",
  "answer.command",
  "answer.feedback_kind",
  "answer.require_note",
  "waivers",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTriageItem(item: AnyRulingItem): item is TriageRulingItem {
  return "item_id" in item && typeof (item as TriageRulingItem).item_id === "string";
}

function itemIdOf(item: AnyRulingItem): string {
  if (typeof item.client_id === "string" && item.client_id !== "") return item.client_id;
  if (isTriageItem(item) && item.item_id !== "") return item.item_id;
  return "";
}

function metaOf(item: AnyRulingItem): TriageMeta | undefined {
  if (!("triage_meta" in item) || item.triage_meta == null) return undefined;
  return item.triage_meta;
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function firstText(...values: unknown[]): string | undefined {
  for (const value of values) {
    const text = textOf(value);
    if (text !== undefined) return text;
  }
  return undefined;
}

function conflictCandidatesOf(source: unknown): ConflictCandidate[] {
  if (!Array.isArray(source)) return [];
  const out: ConflictCandidate[] = [];
  const seenIds = new Set<string>();
  for (const entry of source) {
    if (!isRecord(entry) || typeof entry.ruling_id !== "string" || entry.ruling_id === "") continue;
    if (seenIds.has(entry.ruling_id)) continue;
    if (!isRecord(entry.verdicts)) continue;
    const verdicts: Record<string, string> = {};
    let verdictsOk = true;
    for (const [tag, severity] of Object.entries(entry.verdicts)) {
      if (typeof severity !== "string") {
        verdictsOk = false;
        break;
      }
      verdicts[tag] = severity;
    }
    if (!verdictsOk) continue;
    const candidate: ConflictCandidate = { ruling_id: entry.ruling_id, verdicts };
    if (typeof entry.rewrite === "string" || entry.rewrite === null) candidate.rewrite = entry.rewrite;
    if (typeof entry.owner_rewrite === "string" || entry.owner_rewrite === null) {
      candidate.owner_rewrite = entry.owner_rewrite;
    }
    if (typeof entry.made_at === "string") candidate.made_at = entry.made_at;
    seenIds.add(entry.ruling_id);
    out.push(candidate);
  }
  return out;
}

function svgSrc(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function pngSrc(png: string): string {
  return png.startsWith("data:") ? png : `data:image/png;base64,${png}`;
}

function facetRecord(
  facets: Record<string, unknown> | undefined,
  mode: EpistemicMode,
): Record<string, FacetValue> | undefined {
  if (!facets) return undefined;
  const out: Record<string, FacetValue> = {};
  for (const [key, value] of Object.entries(facets)) {
    if (mode === "blind" && !BLIND_FACET_KEYS.has(key)) continue;
    if (mode === "blind" && FORBIDDEN_SHOW_KEYS.has(foldBlindKey(key))) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function swipeOf(spec: RulingAnswerSpec, value: string): "left" | "right" | undefined {
  if (spec.kind === "preview") return undefined;
  if (spec.swipe?.left === value) return "left";
  if (spec.swipe?.right === value) return "right";
  return undefined;
}

function keyOf(spec: RulingAnswerSpec, value: string): string | undefined {
  if (spec.kind !== "binary") return undefined;
  if (value === spec.positive) return "y";
  if (value === spec.negative) return "n";
  return undefined;
}

function choiceRuling(spec: BinaryAnswerSpec | ClassifyAnswerSpec): RulingSpecV2 {
  const built = choicesFor(spec);
  const choices: ChoiceSpec[] = built.map((choice) => {
    const next: ChoiceSpec = { value: choice.value, label: choice.label };
    const key = keyOf(spec, choice.value);
    const swipe = swipeOf(spec, choice.value);
    if (key !== undefined) next.key = key;
    if (swipe !== undefined) next.swipe = swipe;
    return next;
  });
  const ruling: RulingSpecV2 & {
    positive?: string;
    negative?: string;
    options?: string[];
    labels?: Record<string, string>;
    swipe?: { left?: string; right?: string };
    irreversible?: string[];
  } = {
    kind: "choice",
    choices,
  };
  if (spec.kind === "binary") {
    ruling.positive = spec.positive;
    ruling.negative = spec.negative;
  } else {
    // Always carry options so classify saves stay {classification}. choicesFor
    // already applied orDefault(spec.options, DEFAULT_CLASSIFY_OPTIONS).
    ruling.options = built.map((choice) => choice.value);
  }
  if (spec.labels) ruling.labels = spec.labels;
  if (spec.swipe) ruling.swipe = spec.swipe;
  if (spec.irreversible) ruling.irreversible = spec.irreversible;
  return ruling;
}

function translateRuling(item: AnyRulingItem, meta: TriageMeta | undefined): RulingSpecV2 {
  const spec = item.answer;
  if (spec.kind === "binary" || spec.kind === "classify") {
    return choiceRuling(spec);
  }
  if (spec.kind === "tags") {
    const { kind: _kind, ...rest } = spec as TagsAnswerSpec;
    return { kind: "tags", ...rest };
  }
  if (spec.kind === "conflict_choice") {
    const { kind: _kind, ...rest } = spec as ConflictChoiceAnswerSpec & { candidates?: unknown };
    const ruling: RulingSpecV2 = { kind: "conflict", ...rest };
    if (ruling.kind === "conflict") {
      const fromAnswer = (spec as { candidates?: unknown }).candidates;
      const source = Array.isArray(fromAnswer) ? fromAnswer : meta?.relayed_candidates;
      const candidates = conflictCandidatesOf(source);
      if (candidates.length > 0) ruling.candidates = candidates;
      else delete ruling.candidates;
    }
    return ruling;
  }
  if (spec.kind === "ack") {
    const { kind: _kind, ...rest } = spec as AckAnswerSpec;
    const ruling: RulingSpecV2 = { kind: "ack", ...rest };
    if (spec.require_note === true) ruling.note = "required";
    if (ruling.kind === "ack") {
      if (ruling.needs_quote === undefined && meta?.needs_quote === true) ruling.needs_quote = true;
      if (ruling.batch_kind === undefined && typeof meta?.batch_kind === "string") {
        ruling.batch_kind = meta.batch_kind as AckAnswerSpec["batch_kind"];
      }
      if (ruling.feedback_kind === undefined && meta?.feedback_kind) {
        ruling.feedback_kind = meta.feedback_kind;
      }
    }
    return ruling;
  }
  if (spec.kind === "approve") {
    const { kind: _kind, ...rest } = spec as ApproveAnswerSpec;
    const ruling: RulingSpecV2 = { kind: "approve", ...rest };
    if (ruling.kind === "approve" && ruling.flow_lock === undefined && meta?.flow_lock === true) {
      ruling.flow_lock = true;
    }
    return ruling;
  }
  const preview = spec as PreviewAnswerSpec & { read_only?: unknown };
  const command = firstText(preview.command, meta?.cli_command);
  const ruling: RulingSpecV2 =
    command !== undefined ? { kind: "preview", command } : { kind: "preview" };
  if (ruling.kind === "preview" && preview.read_only === true) ruling.read_only = true;
  return ruling;
}

type CardBuild = {
  card: A2uiComponent[];
  childIds: string[];
};

function push(build: CardBuild, component: A2uiComponent, asRootChild = true): void {
  build.card.push(component);
  if (asRootChild && component.id !== "root") build.childIds.push(component.id);
}

function addText(build: CardBuild, id: string, text: string, asRootChild = true): void {
  push(build, { id, component: "Text", text }, asRootChild);
}

function buildCard(
  item: AnyRulingItem,
  mode: EpistemicMode,
  packetWaivers: WaiverPreview[] | undefined,
): { card: A2uiComponent[]; itemData: Record<string, unknown>; agentData: Record<string, unknown> } {
  const show = (item.show ?? {}) as Record<string, unknown>;
  const meta = mode === "triage" ? metaOf(item) : undefined;
  const itemData: Record<string, unknown> = {};
  const agentData: Record<string, unknown> = {};
  const build: CardBuild = { card: [], childIds: [] };

  const title = textOf(show.text) ?? itemIdOf(item);
  itemData.title = title;
  if (textOf(show.text)) {
    itemData.text = show.text;
    addText(build, "text", show.text as string);
  }
  if (textOf(show.context)) {
    itemData.context = show.context;
    addText(build, "context", show.context as string);
  }
  const surface = firstText(item.facets?.surface, show.surface);
  if (surface !== undefined) {
    itemData.surface = surface;
    addText(build, "surface", surface);
  }
  if (textOf(show.idea_body)) {
    itemData.idea_body = show.idea_body;
  }

  const svg = textOf(show.image_svg);
  const png = textOf(show.image_png);
  if (svg !== undefined || png !== undefined) {
    const src = svg !== undefined ? svgSrc(svg) : pngSrc(png!);
    itemData.image_src = src;
    push(build, {
      id: "image",
      component: "Image",
      src,
      alt: "Visual subject under review",
      ...(typeof show.target_width_px === "number" ? { targetWidthPx: show.target_width_px } : {}),
    });
  }
  if (typeof show.target_width_px === "number") {
    itemData.target_width_px = show.target_width_px;
    // The Image toolbar already shows Target Npx when a figure is present.
    if (svg === undefined && png === undefined) {
      addText(build, "target-width", `Target ${show.target_width_px}px`);
    }
  }

  if (mode === "triage") {
    if (textOf(item.adapter)) {
      itemData.adapter = item.adapter;
      addText(build, "adapter", item.adapter);
    }
    const kind = item.answer.kind;
    if (kind === "approve") {
      const runId = firstText(show.run_id, meta?.run_id);
      const outputPath = firstText(show.output_path, meta?.output_path);
      const sha = firstText(show.sha256, meta?.sha256);
      const fresh = show.fresh ?? meta?.fresh;
      if (runId) addText(build, "run-id", runId);
      if (outputPath) addText(build, "output-path", outputPath);
      if (sha) addText(build, "sha256", sha);
      if (fresh === true) addText(build, "fresh", "fresh");
      if (fresh === false) addText(build, "fresh", "stale");
    }
    if (kind === "classify") {
      const rule = firstText(show.rule, meta?.rule);
      const match = firstText(show.match, meta?.match);
      const field = firstText(show.field, meta?.field);
      const panel = firstText(show.panel, meta?.panel);
      if (rule) addText(build, "rule", rule);
      if (match) addText(build, "match", match);
      if (field) addText(build, "field", field);
      if (panel) addText(build, "panel", panel);
    }

    if (meta) {
      agentData.triage_meta = meta;
      if (textOf(meta.workflow_status)) addText(build, "workflow", meta.workflow_status);
      if (textOf(meta.source)) addText(build, "source", meta.source);
      if (textOf(meta.tag)) addText(build, "tag", meta.tag);
      if (textOf(meta.severity)) addText(build, "severity", meta.severity);
      if (textOf(meta.disagreement)) addText(build, "disagreement", meta.disagreement);
      if (meta.is_probe === true || ("is_probe" in item && item.is_probe === true)) {
        addText(build, "probe", "probe");
      }
      if (textOf(meta.quote)) {
        push(build, { id: "quote", component: "Quote", text: meta.quote });
      }
      if (textOf(meta.reason)) addText(build, "reason", meta.reason);
      if (Array.isArray(meta.detector_rules) && meta.detector_rules.length > 0) {
        push(build, { id: "rules", component: "Tags", values: meta.detector_rules });
      }
      if (meta.pattern_cluster) {
        const pc = meta.pattern_cluster;
        const label = firstText(pc.label, pc.cluster_id, pc.tag);
        if (label) addText(build, "cluster-label", label);
        if (textOf(pc.sentence_shape)) addText(build, "cluster-shape", pc.sentence_shape);
        if (typeof pc.n === "number") addText(build, "cluster-n", `n=${pc.n}`);
        if (typeof pc.n_clear === "number") {
          addText(build, "cluster-clear", `clear=${pc.n_clear}, mild=${pc.n_mild ?? 0}`);
        }
        if (typeof pc.cohort_share === "number") {
          addText(build, "cluster-share", `share=${(pc.cohort_share * 100).toFixed(1)}%`);
        }
      }
      if (meta.source_freshness) {
        const sf = meta.source_freshness;
        addText(build, "fresh-state", sf.state);
        addText(build, "fresh-figure", sf.figure_id);
        if (textOf(sf.source_path)) addText(build, "fresh-path", sf.source_path);
        if (textOf(sf.pinned_sha256)) addText(build, "fresh-pinned", sf.pinned_sha256.slice(0, 12));
        if (textOf(sf.current_sha256)) addText(build, "fresh-current", sf.current_sha256.slice(0, 12));
        for (const [i, fa] of (sf.failed_assertions ?? []).entries()) {
          addText(build, `fresh-count-${i}`, fa.name);
          const op = fa.op === "eq" ? "" : `${fa.op} `;
          addText(build, `fresh-count-detail-${i}`, `expected ${op}${fa.expected}, actual ${fa.actual}`);
        }
        for (const [i, fa] of (sf.failed_series_assertions ?? []).entries()) {
          addText(build, `fresh-series-${i}`, fa.name);
          addText(build, `fresh-series-detail-${i}`, formatSeriesAssertionSummary(fa));
        }
        for (const [i, err] of (sf.errors ?? []).entries()) {
          addText(build, `fresh-err-${i}`, err);
        }
      }
      if (Array.isArray(meta.relayed_candidates)) {
        for (const [i, cand] of meta.relayed_candidates.entries()) {
          if (!isRecord(cand) || typeof cand.ruling_id !== "string" || cand.ruling_id === "") continue;
          addText(build, `relay-id-${i}`, cand.ruling_id);
          if (cand.verdicts) addText(build, `relay-verdicts-${i}`, JSON.stringify(cand.verdicts));
          const rewrite = firstText(cand.rewrite, cand.owner_rewrite);
          if (rewrite) addText(build, `relay-rewrite-${i}`, rewrite);
        }
      }
      if (textOf(meta.suggestion)) {
        const suggested = firstText(meta.suggested_value) ?? meta.suggestion;
        agentData.suggested = suggested;
        agentData.reason = meta.suggestion;
        const hideUntilRuled = meta.suggestion_reveal === "after_ruling";
        push(
          build,
          {
            id: "suggestion",
            component: "Suggestion",
            value: { "@path": "/agent/suggested" },
            text: { "@path": "/agent/reason" },
          },
          !hideUntilRuled,
        );
        if (hideUntilRuled) {
          push(build, {
            id: "suggestion-reveal",
            component: "Reveal",
            when: { "@call": "isRuled", args: { ruling: { "@path": "/ruling" } } },
            child: "suggestion",
          });
        }
      }
    }

    const waivers = [...(packetWaivers ?? []), ...(meta?.waivers ?? [])];
    if (waivers.length > 0) {
      itemData.waivers = waivers;
      const waiverChildren: string[] = [];
      for (const [i, waiver] of waivers.entries()) {
        const bits = [waiver.code, waiver.target, waiver.reason ?? "", waiver.command].filter(
          (bit) => bit !== "",
        );
        for (const [j, bit] of bits.entries()) {
          const id = `waiver-${i}-${j}`;
          addText(build, id, bit, false);
          waiverChildren.push(id);
        }
      }
      push(build, {
        id: "waivers",
        component: "Section",
        title: "Waivers preview (read-only · run in terminal with ! prefix)",
        children: waiverChildren,
      });
    }
  } else {
    for (const key of BLIND_SHOW_KEYS) {
      if (show[key] !== undefined) itemData[key] = show[key];
    }
  }

  const ruling = translateRuling(item, meta);
  if (ruling.kind === "tags") {
    push(build, { id: "tags", component: "TagVerdicts" });
    if (ruling.allow_rewrite !== false) push(build, { id: "rewrite", component: "ProseRewrite" });
  } else if (ruling.kind === "conflict") {
    push(build, { id: "conflict", component: "ConflictSides" });
    if (ruling.allow_rewrite !== false) push(build, { id: "rewrite", component: "ProseRewrite" });
  } else if (ruling.kind === "approve") {
    if (ruling.candidates?.length) push(build, { id: "candidates", component: "Candidates" });
    push(build, { id: "choices", component: "Choices" });
  } else if (ruling.kind === "preview") {
    push(build, { id: "preview", component: "CommandPreview" });
  } else {
    push(build, { id: "choices", component: "Choices" });
  }

  build.card.unshift({
    id: "root",
    component: "Card",
    title: { "@path": "/item/title" },
    children: build.childIds,
  });

  if (mode === "blind") {
    return { card: build.card, itemData, agentData: {} };
  }
  return { card: build.card, itemData, agentData };
}

function translateItem(item: AnyRulingItem, packet: RulingPacket): ItemV2 {
  const mode = packet.epistemic_mode;
  const built = buildCard(item, mode, packet.waivers);
  const facets = facetRecord(
    isRecord(item.facets) ? (item.facets as Record<string, unknown>) : undefined,
    mode,
  );
  const translated: ItemV2 = {
    item_id: itemIdOf(item),
    inputs_sha256: item.inputs_sha256,
    ruling: translateRuling(item, mode === "triage" ? metaOf(item) : undefined),
    data: {
      item: built.itemData,
      ...(mode === "blind" ? {} : { agent: built.agentData }),
    },
    card: built.card,
  };
  if (facets) translated.facets = facets;
  return translated;
}

function savedAnswersArray(packet: RulingPacket): SavedAnswerEntry[] | undefined {
  if (!packet.answers) return undefined;
  return Object.entries(packet.answers).map(([id, entry]) => ({
    ...entry,
    item_id: id,
  })) as SavedAnswerEntry[];
}

/**
 * Pure translation of a v1 ruling packet into a doquet/2 packet.
 */
export function translateV1(packet: RulingPacket): PacketV2 {
  const items = (packet.items ?? []).map((item) => translateItem(item, packet));
  const translated: PacketV2 & {
    packet_id?: string;
    created_at?: string;
    read_only?: boolean;
    answers?: Record<string, SavedAnswerEntry>;
    revs?: Record<string, number>;
    title?: string;
    sheet_items?: Array<{ item_id: string; text: string }>;
    sheet_only?: string[];
  } = {
    schema: "doquet/2",
    epistemic_mode: packet.epistemic_mode,
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    views: [
      { id: "list", type: "list" },
      { id: "stack", type: "stack" },
    ],
    default_view: "list",
    items,
    origin: packet.origin,
  };
  translated.packet_id = packet.packet_id;
  if (typeof packet.created_at === "string") translated.created_at = packet.created_at;
  if (packet.read_only === true) translated.read_only = true;
  if (typeof packet.title === "string") translated.title = packet.title;
  if (packet.answers) translated.answers = packet.answers;
  if (packet.revs) translated.revs = packet.revs;
  const saved = savedAnswersArray(packet);
  if (saved) translated.saved_answers = saved;
  const sheetItems = translateSheetItems(packet);
  if (sheetItems.length > 0) translated.sheet_items = sheetItems;
  if (Array.isArray(packet.sheet_only) && packet.sheet_only.length > 0) {
    translated.sheet_only = packet.sheet_only.filter((id) => typeof id === "string");
  }
  return translated;
}

function sheetTextOf(item: AnyRulingItem): string {
  const text = item.show?.text;
  return typeof text === "string" && text.trim() !== "" ? text : "(figure)";
}

function translateSheetItems(packet: RulingPacket): Array<{ item_id: string; text: string }> {
  const items = Array.isArray(packet.sheet_items) ? packet.sheet_items : [];
  return items.map((item) => ({
    item_id: itemIdOf(item),
    text: sheetTextOf(item),
  }));
}

function isV1Item(item: unknown): boolean {
  if (!isRecord(item)) return false;
  if (!isRecord(item.answer) || typeof item.answer.kind !== "string") return false;
  return isRecord(item.show) || typeof item.client_id === "string";
}

/** True when `raw` looks like a v1 ruling packet rather than a mistyped v2 envelope. */
export function isV1Packet(raw: unknown): raw is RulingPacket {
  if (!isRecord(raw)) return false;
  if (raw.schema === "doquet/2") return false;
  if (typeof raw.schema === "string" && raw.schema !== "") return false;
  if (raw.epistemic_mode !== "blind" && raw.epistemic_mode !== "triage") return false;
  if (typeof raw.packet_id !== "string" || raw.packet_id === "") return false;
  if (!Array.isArray(raw.items)) return false;
  return raw.items.every(isV1Item);
}
