import { isSavedSkip, packetPrefill, restoredDrafts, savedEntryIsFine } from "../draft-state";
import type { SavedAnswerEntry } from "../types";
import type { RulingSpecV2 } from "./types";

export type AnswerDraft = {
  note: string;
  rewrite: string;
  tags: Record<string, string>;
  fine: boolean;
  quote: string;
  reviewed: string;
  candidate: string;
  figureId: string;
  unavailableFigureId: string;
  noteError: string;
  promotedFromRulingId: string;
};

function emptyDraft(): AnswerDraft {
  return {
    note: "",
    rewrite: "",
    tags: {},
    fine: false,
    quote: "",
    reviewed: "",
    candidate: "",
    figureId: "",
    unavailableFigureId: "",
    noteError: "",
    promotedFromRulingId: "",
  };
}

/** Seed tags/conflict drafts the same way v1 TriageWorkbench.syncDraftFromItem does. */
function seedFromRuling(draft: AnswerDraft, spec: RulingSpecV2): void {
  if (spec.kind !== "tags" && spec.kind !== "conflict") return;
  if (spec.default_verdicts && typeof spec.default_verdicts === "object") {
    const dv = spec.default_verdicts;
    draft.tags = { ...dv };
    draft.fine = Object.keys(dv).length === 0;
    draft.rewrite = typeof spec.default_rewrite === "string" ? spec.default_rewrite : "";
    return;
  }
  draft.fine = false;
  draft.tags = {};
  draft.rewrite = typeof spec.default_rewrite === "string" ? spec.default_rewrite : "";
}

function packetField(itemData: unknown, agentData: unknown, key: string): string {
  if (itemData !== null && typeof itemData === "object" && !Array.isArray(itemData)) {
    const value = (itemData as Record<string, unknown>)[key];
    if (typeof value === "string") return value;
  }
  if (agentData !== null && typeof agentData === "object" && !Array.isArray(agentData)) {
    const meta = (agentData as { triage_meta?: unknown }).triage_meta;
    if (meta !== null && typeof meta === "object" && !Array.isArray(meta)) {
      const value = (meta as Record<string, unknown>)[key];
      if (typeof value === "string") return value;
    }
  }
  return "";
}

/**
 * Restore a saved answer into the form the same way v1 syncDraftFromItem does,
 * using restoredDrafts / savedEntryIsFine.
 */
export function restoreDraftFromSaved(
  draft: AnswerDraft,
  spec: RulingSpecV2,
  saved: SavedAnswerEntry | undefined,
  itemData: unknown,
  agentData: unknown,
): void {
  if (saved && saved.answer) {
    const savedTags =
      saved.answer.tags && typeof saved.answer.tags === "object"
        ? { ...(saved.answer.tags as Record<string, string>) }
        : {};
    draft.tags = savedTags;
    draft.fine = savedEntryIsFine(saved, spec.kind === "tags" || spec.kind === "conflict");
    draft.rewrite = saved.rewrite ?? "";
    draft.note = typeof saved.answer.note === "string" ? saved.answer.note : "";
    draft.promotedFromRulingId =
      typeof saved.answer.promoted_from_ruling_id === "string" ? saved.answer.promoted_from_ruling_id : "";
  } else {
    seedFromRuling(draft, spec);
    draft.note = "";
    draft.promotedFromRulingId = "";
  }
  const candidates = spec.kind === "approve" ? spec.candidates : undefined;
  const restored = restoredDrafts(saved, candidates);
  draft.quote = restored.quote ?? packetPrefill(saved, packetField(itemData, agentData, "quote"));
  draft.reviewed =
    restored.reviewed ?? packetPrefill(saved, packetField(itemData, agentData, "reviewed"));
  draft.candidate =
    restored.candidate ?? packetPrefill(saved, packetField(itemData, agentData, "candidate"));
  draft.unavailableFigureId = restored.unavailableFigureId ?? "";
  if (restored.figureId !== undefined) {
    draft.figureId = restored.figureId;
  } else if (
    restored.unavailableFigureId === undefined &&
    spec.kind === "approve" &&
    spec.candidates?.length
  ) {
    draft.figureId = spec.candidates[0]!.figure_id;
  } else {
    draft.figureId = "";
  }
  draft.noteError = "";
  if (saved && isSavedSkip(saved)) {
    draft.fine = false;
  }
}

/** Reactive draft owned by one ItemSurface; a new surface always starts from the spec defaults. */
export function createAnswerDraft(spec: RulingSpecV2): AnswerDraft {
  const draft = $state(emptyDraft());
  seedFromRuling(draft, spec);
  return draft;
}
