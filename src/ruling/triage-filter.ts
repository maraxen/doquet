import type {
  AnswerStatus,
  SavedAnswerEntry,
  SeriesAssertionFailure,
  SourceFreshnessInfo,
  TriageMeta,
  TriageRulingItem,
  WorkflowStatus,
} from "./types";
import { isSavedSkip } from "./draft-state";

export { computeWordDiff, type DiffToken } from "./word-diff";

export interface TriageFilterQuery {
  deck?: string;
  surface?: string;
  adapter?: string;
  answer_status?: "" | AnswerStatus;
  severity?: string;
  tag?: string;
  source?: string;
  disagreement?: string;
  pattern_cluster?: string;
  is_probe?: "" | "probe" | "finding";
  workflow_status?: "" | WorkflowStatus;
  search?: string;
}

export function getTriageItemId(item: TriageRulingItem): string {
  return item.client_id ?? item.item_id;
}

export function getTriageAnswerStatus(
  item: TriageRulingItem,
  answers: Record<string, SavedAnswerEntry>,
  localSkipped: ReadonlySet<string>,
): AnswerStatus {
  const id = getTriageItemId(item);
  if (localSkipped.has(id)) return "skipped";
  const saved = answers[id];
  if (saved) {
    return isSavedSkip(saved) || saved.ruling_id?.startsWith("skip_") ? "skipped" : "ruled";
  }
  return item.answer_status ?? "unruled";
}

/**
 * How many items are waiting to be ruled. Preview items are shown but cannot be ruled, so they
 * never count.
 */
export function countToRule(
  items: readonly TriageRulingItem[],
  answers: Record<string, SavedAnswerEntry>,
  localSkipped: ReadonlySet<string>,
): number {
  return items.filter(
    (it) => it.answer.kind !== "preview" && getTriageAnswerStatus(it, answers, localSkipped) === "unruled",
  ).length;
}

export function getTriageDeck(item: TriageRulingItem): string {
  if (item.facets?.deck) return item.facets.deck;
  const ctx = item.show.context ?? "";
  const m = ctx.match(/Deck:\s*([^.\n]+)/i);
  return m ? m[1]!.trim() : "";
}

export function getTriageSurface(item: TriageRulingItem): string {
  if (item.facets?.surface) return item.facets.surface;
  if (item.show.surface) return item.show.surface;
  const ctx = item.show.context ?? "";
  const m = ctx.match(/Surface:\s*([^.\n]+)/i);
  return m ? m[1]!.trim() : "";
}

export function getTriageMeta(item: TriageRulingItem): TriageMeta | undefined {
  if (item.triage_meta) return item.triage_meta;
  const nested = item.show?.triage_meta;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    return nested as TriageMeta;
  }
  return undefined;
}

export function getTriageWorkflowStatus(
  item: TriageRulingItem,
  answers: Record<string, SavedAnswerEntry>,
): WorkflowStatus {
  const id = getTriageItemId(item);
  const metaStatus = getTriageMeta(item)?.workflow_status ?? item.facets?.workflow_status ?? "open";
  const saved = answers[id];
  if (saved) {
    const skipped = saved.skipped === true || saved.answer?.skipped === true;
    return skipped ? metaStatus : "confirmed";
  }
  return metaStatus;
}

export function getFreshnessBadgeLabel(sf: SourceFreshnessInfo): string {
  const hasSeriesFailures = Boolean(sf.failed_series_assertions?.length);
  if (sf.state === "stale" && hasSeriesFailures) {
    const hasShaMismatch = Boolean(
      sf.pinned_sha256 && sf.current_sha256 && sf.pinned_sha256 !== sf.current_sha256,
    );
    const hasCountFailures = Boolean(sf.failed_assertions?.length);
    if (hasShaMismatch || hasCountFailures) {
      return "stale + series check failed";
    }
    return "series check failed";
  }
  return sf.state;
}

export function formatSeriesExpectedBound(fa: SeriesAssertionFailure): string {
  if (fa.op === "between") {
    const lo = fa.min_value ?? "?";
    const hi = fa.max_value ?? "?";
    return `${fa.op} [${lo}, ${hi}]`;
  }
  if (fa.threshold !== undefined && fa.threshold !== null) {
    return `${fa.op} ${fa.threshold}`;
  }
  return fa.op;
}

export function formatSeriesAssertionSummary(fa: SeriesAssertionFailure): string {
  const label = fa.caption_label ? ` ("${fa.caption_label}")` : "";
  const unitSuffix = fa.unit ? ` ${fa.unit}` : "";
  const parts: string[] = [
    `expected ${formatSeriesExpectedBound(fa)}, actual ${fa.actual_value}${unitSuffix}`,
  ];
  if (fa.baseline_value !== undefined && fa.baseline_value !== null) {
    parts.push(`(baseline ${fa.baseline_value}${unitSuffix})`);
  }
  if (fa.offending_time !== undefined && fa.offending_time !== null) {
    parts.push(`at t=${fa.offending_time}`);
  }
  return `${label}: ${parts.join(" ")} · ${fa.scope}/${fa.mode}`;
}

export function isBatchEligible(
  item: TriageRulingItem,
  answers: Record<string, SavedAnswerEntry>,
): boolean {
  const wf = getTriageWorkflowStatus(item, answers);
  if (wf === "conflict" || wf === "confirmed" || wf === "acked") return false;
  const candidates = getTriageMeta(item)?.relayed_candidates ?? [];
  if (candidates.length > 1) return false;
  switch (getTriageMeta(item)?.batch_kind) {
    case "promote_relayed":
      // Only an unambiguous single relayed candidate, or an ack.
      if (item.answer.kind === "ack") return true;
      return wf === "relayed" && candidates.length === 1;
    case "ack":
      return item.answer.kind === "ack";
    case "classify":
      return item.answer.kind === "classify";
    default:
      return false;
  }
}

export function filterTriageItems(
  items: readonly TriageRulingItem[],
  query: TriageFilterQuery,
  answers: Record<string, SavedAnswerEntry> = {},
  localSkipped: ReadonlySet<string> = new Set(),
): TriageRulingItem[] {
  const needle = (query.search ?? "").trim().toLowerCase();
  return items.filter((item) => {
    const meta = getTriageMeta(item);
    const facets = item.facets;
    if (query.deck && getTriageDeck(item) !== query.deck) return false;
    if (query.surface && getTriageSurface(item) !== query.surface) return false;
    if (query.adapter && item.adapter !== query.adapter) return false;
    if (
      query.answer_status &&
      getTriageAnswerStatus(item, answers, localSkipped) !== query.answer_status
    ) {
      return false;
    }
    const sev = meta?.severity ?? facets?.severity ?? "";
    if (query.severity && sev !== query.severity) return false;
    const tag = meta?.tag ?? facets?.tag ?? "";
    if (query.tag && tag !== query.tag) return false;
    const source = meta?.source ?? facets?.source ?? "";
    if (query.source && source !== query.source) return false;
    const disagreement = meta?.disagreement ?? facets?.disagreement ?? "";
    if (query.disagreement && disagreement !== query.disagreement) return false;
    const cluster = meta?.pattern_cluster?.cluster_id ?? meta?.pattern_cluster?.label ?? facets?.pattern_cluster ?? "";
    if (query.pattern_cluster && cluster !== query.pattern_cluster) return false;
    if (query.is_probe) {
      const probeBool = meta?.is_probe ?? item.is_probe ?? false;
      const probeKind = probeBool ? "probe" : "finding";
      if (probeKind !== query.is_probe) return false;
    }
    if (query.workflow_status && getTriageWorkflowStatus(item, answers) !== query.workflow_status) {
      return false;
    }
    if (needle) {
      const hay = [
        item.show.text ?? "",
        item.show.context ?? "",
        meta?.quote ?? "",
        meta?.reason ?? "",
        meta?.tag ?? "",
        meta?.source_freshness?.figure_id ?? "",
        meta?.source_freshness?.source_path ?? "",
        ...(meta?.source_freshness?.failed_series_assertions ?? []).flatMap((fa) => [
          fa.name,
          fa.caption_label ?? "",
        ]),
        item.item_id,
      ]
        .join("\n")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function collectTriageFacetOptions(items: readonly TriageRulingItem[]): {
  decks: string[];
  surfaces: string[];
  adapters: string[];
  severities: string[];
  tags: string[];
  sources: string[];
  disagreements: string[];
  clusters: string[];
} {
  const decks = new Set<string>();
  const surfaces = new Set<string>();
  const adapters = new Set<string>();
  const severities = new Set<string>();
  const tags = new Set<string>();
  const sources = new Set<string>();
  const disagreements = new Set<string>();
  const clusters = new Set<string>();

  for (const item of items) {
    const d = getTriageDeck(item);
    if (d) decks.add(d);
    const s = getTriageSurface(item);
    if (s) surfaces.add(s);
    if (item.adapter) adapters.add(item.adapter);
    const meta = getTriageMeta(item);
    const f = item.facets;
    if (meta?.severity ?? f?.severity) severities.add((meta?.severity ?? f?.severity)!);
    if (meta?.tag ?? f?.tag) tags.add((meta?.tag ?? f?.tag)!);
    if (meta?.source ?? f?.source) sources.add((meta?.source ?? f?.source)!);
    if (meta?.disagreement ?? f?.disagreement) disagreements.add((meta?.disagreement ?? f?.disagreement)!);
    const c = meta?.pattern_cluster?.cluster_id ?? meta?.pattern_cluster?.label ?? f?.pattern_cluster;
    if (c) clusters.add(c);
  }

  return {
    decks: [...decks].sort(),
    surfaces: [...surfaces].sort(),
    adapters: [...adapters].sort(),
    severities: [...severities].sort(),
    tags: [...tags].sort(),
    sources: [...sources].sort(),
    disagreements: [...disagreements].sort(),
    clusters: [...clusters].sort(),
  };
}
