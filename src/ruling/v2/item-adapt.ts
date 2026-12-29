import {
  collectBlindFacetOptions,
  filterBlindItems,
  type BlindFilterQuery,
} from "../blind-filter";
import {
  collectTriageFacetOptions,
  filterTriageItems,
  isBatchEligible,
  type TriageFilterQuery,
} from "../triage-filter";
import type {
  AnswerStatus,
  BlindRulingItem,
  SavedAnswerEntry,
  TriageMeta,
  TriageRulingItem,
} from "../types";
import { listsRequiredField } from "./answer";
import type { ItemV2, PacketV2, RulingSpecV2, RulingState } from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function itemData(item: ItemV2): Record<string, unknown> {
  return isRecord(item.data.item) ? item.data.item : {};
}

function agentData(item: ItemV2): Record<string, unknown> {
  return isRecord(item.data.agent) ? item.data.agent : {};
}

function textField(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function metaOf(item: ItemV2): TriageMeta | undefined {
  const agent = agentData(item);
  const raw = agent.triage_meta;
  const meta: TriageMeta = isRecord(raw) ? ({ ...raw } as TriageMeta) : {};
  const rulingBatch = (item.ruling as { batch_kind?: TriageMeta["batch_kind"] }).batch_kind;
  if (rulingBatch && meta.batch_kind === undefined) {
    meta.batch_kind = rulingBatch;
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

function answerOf(ruling: RulingSpecV2): TriageRulingItem["answer"] {
  if (ruling.kind === "choice") {
    const origin = ruling as RulingSpecV2 & {
      positive?: string;
      negative?: string;
      options?: string[];
    };
    if (typeof origin.positive === "string" && typeof origin.negative === "string") {
      return { kind: "binary", positive: origin.positive, negative: origin.negative };
    }
    if (Array.isArray(origin.options)) {
      return { kind: "classify", options: origin.options };
    }
    return {
      kind: "classify",
      options: ruling.choices.map((choice) => choice.value),
    };
  }
  if (ruling.kind === "ack") {
    return {
      kind: "ack",
      ...(ruling.actions ? { actions: ruling.actions } : {}),
      ...(ruling.batch_kind ? { batch_kind: ruling.batch_kind } : {}),
    };
  }
  if (ruling.kind === "approve") {
    return { kind: "approve", ...(ruling.actions ? { actions: ruling.actions } : {}) };
  }
  if (ruling.kind === "tags") {
    return { kind: "tags", tags: ruling.tags, severities: ruling.severities };
  }
  if (ruling.kind === "conflict") {
    return {
      kind: "conflict_choice",
      ...(ruling.tags ? { tags: ruling.tags } : {}),
      ...(ruling.severities ? { severities: ruling.severities } : {}),
    };
  }
  return { kind: "preview", ...(ruling.command ? { command: ruling.command } : {}) };
}

export function statusOf(item: ItemV2, states: Map<string, RulingState>): AnswerStatus {
  return states.get(item.item_id)?.status ?? "unruled";
}

export function answersFromStates(states: Map<string, RulingState>): Record<string, SavedAnswerEntry> {
  const out: Record<string, SavedAnswerEntry> = {};
  for (const [id, state] of states) {
    if (state.status === "ruled") {
      out[id] = {
        answer:
          state.value !== null && typeof state.value === "object" && !Array.isArray(state.value)
            ? (state.value as Record<string, unknown>)
            : typeof state.value === "string"
              ? { value: state.value }
              : {},
        rev: 1,
      };
    } else if (state.status === "skipped") {
      out[id] = { answer: { skipped: true }, skipped: true, rev: 1 };
    }
  }
  return out;
}

export function asTriageItem(item: ItemV2, status: AnswerStatus): TriageRulingItem {
  const data = itemData(item);
  const adapter =
    (typeof item.facets?.adapter === "string" ? item.facets.adapter : undefined) ??
    textField(data, "adapter") ??
    "";
  const meta = metaOf(item);
  return {
    item_id: item.item_id,
    client_id: item.item_id,
    feature: "",
    adapter,
    inputs_sha256: item.inputs_sha256,
    answer: answerOf(item.ruling),
    show: {
      text: textField(data, "text") ?? textField(data, "title") ?? "",
      ...(textField(data, "context") ? { context: textField(data, "context") } : {}),
      ...(textField(data, "surface") ? { surface: textField(data, "surface") } : {}),
    },
    ...(item.facets ? { facets: item.facets as TriageRulingItem["facets"] } : {}),
    ...(meta ? { triage_meta: meta } : {}),
    answer_status: status,
    ...(meta?.is_probe === true ? { is_probe: true } : {}),
  };
}

export function asBlindItem(item: ItemV2, status: AnswerStatus): BlindRulingItem {
  const data = itemData(item);
  const adapter =
    (typeof item.facets?.adapter === "string" ? item.facets.adapter : undefined) ??
    textField(data, "adapter") ??
    "";
  return {
    client_id: item.item_id,
    feature: "",
    adapter,
    inputs_sha256: item.inputs_sha256,
    answer: answerOf(item.ruling) as BlindRulingItem["answer"],
    show: {
      text: textField(data, "text") ?? textField(data, "title") ?? "",
      ...(textField(data, "context") ? { context: textField(data, "context") } : {}),
      ...(textField(data, "surface") ? { surface: textField(data, "surface") } : {}),
    },
    ...(item.facets ? { facets: item.facets as BlindRulingItem["facets"] } : {}),
    answer_status: status,
  };
}

export type FilterQuery = TriageFilterQuery;

export function filterPacketItems(
  packet: PacketV2,
  query: FilterQuery,
  states: Map<string, RulingState>,
): ItemV2[] {
  const answers = answersFromStates(states);
  if (packet.epistemic_mode === "blind") {
    const adapted = packet.items.map((item) => asBlindItem(item, statusOf(item, states)));
    const blindQuery: BlindFilterQuery = {
      deck: query.deck,
      surface: query.surface,
      adapter: query.adapter,
      answer_status: query.answer_status,
      search: query.search,
    };
    const kept = new Set(
      filterBlindItems(adapted, blindQuery, answers).map((item) => item.client_id),
    );
    return packet.items.filter((item) => kept.has(item.item_id));
  }
  const adapted = packet.items.map((item) => asTriageItem(item, statusOf(item, states)));
  const kept = new Set(
    filterTriageItems(adapted, query, answers).map((item) => item.item_id),
  );
  return packet.items.filter((item) => kept.has(item.item_id));
}

export function facetOptionsOf(packet: PacketV2): {
  decks: string[];
  surfaces: string[];
  adapters: string[];
  severities: string[];
  sources: string[];
  clusters: string[];
  probes: boolean;
} {
  if (packet.epistemic_mode === "blind") {
    const opts = collectBlindFacetOptions(packet.items.map((item) => asBlindItem(item, "unruled")));
    return {
      decks: opts.decks,
      surfaces: opts.surfaces,
      adapters: opts.adapters,
      severities: [],
      sources: [],
      clusters: [],
      probes: false,
    };
  }
  const opts = collectTriageFacetOptions(packet.items.map((item) => asTriageItem(item, "unruled")));
  const probes = packet.items.some((item) => metaOf(item)?.is_probe === true);
  return {
    decks: opts.decks,
    surfaces: opts.surfaces,
    adapters: opts.adapters,
    severities: opts.severities,
    sources: opts.sources,
    clusters: opts.clusters,
    probes,
  };
}

/**
 * A conflict ruling that requires a note cannot be bulk-promoted: the batch
 * path has no per-card note. Used by the Promote relayed button and by
 * batch selection.
 */
function refusesRequiredNoteConflictPromote(item: ItemV2): boolean {
  return (
    metaOf(item)?.batch_kind === "promote_relayed" &&
    item.ruling.kind === "conflict" &&
    item.ruling.note === "required"
  );
}

/**
 * Promote-relayed button: counts ruling.batch_kind when workflow_status is
 * absent or "relayed".
 */
export function promoteRelayedEligible(item: ItemV2): boolean {
  const meta = metaOf(item);
  if (meta?.batch_kind !== "promote_relayed") return false;
  if (refusesRequiredNoteConflictPromote(item)) return false;
  if (listsRequiredField(item.ruling)) return false;
  return meta.workflow_status === undefined || meta.workflow_status === "relayed";
}

/** A card that lists any required box is answered on its own, never in a batch. */
export function batchEligible(item: ItemV2, states: Map<string, RulingState>): boolean {
  if (listsRequiredField(item.ruling)) return false;
  if (isBatchEligible(asTriageItem(item, statusOf(item, states)), answersFromStates(states))) {
    if (refusesRequiredNoteConflictPromote(item)) return false;
    return true;
  }
  if (statusOf(item, states) === "ruled") return false;
  return promoteRelayedEligible(item);
}

export function sheetItemsOf(packet: PacketV2): Array<{ item_id: string; text: string }> {
  return Array.isArray(packet.sheet_items) ? packet.sheet_items : [];
}

export function sheetCountOf(packet: PacketV2): number {
  const items = sheetItemsOf(packet);
  const only = Array.isArray(packet.sheet_only) ? packet.sheet_only.length : 0;
  return Math.max(items.length, only);
}
