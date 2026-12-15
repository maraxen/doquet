import type { SavedAnswerEntry } from "./types";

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
