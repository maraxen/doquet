import type { ChannelStatus, SavedAnswerEntry } from "./types";

/**
 * Whether a saved entry should reload with "Fine" pre-selected: only a saved, non-skipped
 * answer whose tag map is empty. A skip never preselects Fine (it would anchor the reviewer).
 */
export function savedEntryIsFine(
  saved: SavedAnswerEntry | undefined,
  itemSupportsFine: boolean,
): boolean {
  if (!saved || !saved.answer) return false;
  if (saved.skipped === true || saved.answer.skipped === true) return false;
  const tags = saved.answer.tags;
  const dims = tags && typeof tags === "object" ? Object.keys(tags as object) : [];
  return dims.length === 0 && itemSupportsFine;
}

/**
 * Whether this channel report is the first one that can carry the saved answers: a snapshot
 * while the channel is live or offline. The caller re-syncs the selected draft on that report
 * only, and never again, so text typed afterwards is not overwritten.
 */
export function isFirstSavedAnswerReport(
  alreadyLoaded: boolean,
  status: ChannelStatus,
  hasSnapshot: boolean,
): boolean {
  return !alreadyLoaded && hasSnapshot && (status === "live" || status === "offline");
}

/** Whether an item has a saved answer to reload into its form. */
export function hasSavedAnswer(
  answers: Readonly<Record<string, SavedAnswerEntry>>,
  id: string,
): boolean {
  return Boolean(answers[id]?.answer);
}

export interface RestoredDrafts {
  quote?: string;
  reviewed?: string;
  candidate?: string;
  figureId?: string;
}

/**
 * The text and figure a saved answer holds, for restoring into the form. Only string values are
 * restored; a figure is restored only when it is one of the item's candidates.
 */
export function restoredDrafts(
  saved: SavedAnswerEntry | undefined,
  candidates: ReadonlyArray<{ figure_id: string }> | undefined,
): RestoredDrafts {
  const answer = saved?.answer as Record<string, unknown> | undefined;
  if (!answer) return {};
  const out: RestoredDrafts = {};
  if (typeof answer.quote === "string") out.quote = answer.quote;
  if (typeof answer.reviewed === "string") out.reviewed = answer.reviewed;
  if (typeof answer.candidate === "string") out.candidate = answer.candidate;
  const figure = answer.figure_id;
  if (typeof figure === "string" && candidates?.some((c) => c.figure_id === figure)) {
    out.figureId = figure;
  }
  return out;
}
