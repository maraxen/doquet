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

/** Whether a saved entry is a skip, under either flag the channels write. */
export function isSavedSkip(saved: SavedAnswerEntry | undefined): boolean {
  return saved?.skipped === true || saved?.answer?.skipped === true;
}

/**
 * The packet default for a form field (quote, reviewed, candidate), given the saved entry. A saved,
 * non-skipped answer never takes the packet default: a field it does not hold stays empty.
 * With no saved answer, or a skipped one, the packet default applies.
 */
export function packetPrefill(saved: SavedAnswerEntry | undefined, packetValue: string): string {
  if (saved?.answer && !isSavedSkip(saved)) return "";
  return packetValue;
}

export interface RestoredDrafts {
  quote?: string;
  reviewed?: string;
  candidate?: string;
  figureId?: string;
  /**
   * A saved figure_id that is not among the item's candidates. It is not selected: the picker
   * shows it as unavailable and graduate stays disabled until a listed figure is picked.
   */
  unavailableFigureId?: string;
}

/**
 * The text and figure a saved answer holds, for restoring into the form. Only string values are
 * restored; a figure is selected only when it is one of the item's candidates.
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
  if (typeof figure === "string" && figure !== "") {
    if (candidates?.some((c) => c.figure_id === figure)) out.figureId = figure;
    else out.unavailableFigureId = figure;
  }
  return out;
}
