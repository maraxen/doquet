// Pure helpers for the ruling layout. The generic ones live in ../ui/layout and are re-exported here.
// Imports nothing from triage, so the blind page can use them.

export {
  NARROW_QUERY,
  browserMatchMedia,
  currentItemId,
  cycleIndex,
  identityIndex,
  initialNarrow,
  initialTabsAt,
  tabsAtForWidth,
  watchNarrow,
  watchTabsAt,
} from "../ui/layout";
export type { TabsAt } from "../ui/layout";

/**
 * The id to move to after ruling or deferring `currentId` on a Later or Done tab: the next id in
 * that tab's list, or the one before it when the current id is last. Null when there is no other
 * id (or `currentId` is not in the list); the caller then stays on the current item.
 */
export function nextInTab(ids: string[], currentId: string): string | null {
  const at = ids.indexOf(currentId);
  if (at < 0 || ids.length < 2) return null;
  return at + 1 < ids.length ? ids[at + 1]! : ids[at - 1]!;
}

/** While the narrow search sheet is open, the ruling and moving keys do nothing; the sheet owns the keyboard. */
export function sheetBlocksKeys(narrow: boolean, toolsOpen: boolean): boolean {
  return narrow && toolsOpen;
}

/** y, n and s rule the selected item only when it is one of the active tab's items. */
export function canRuleByKey(selectedId: string | null | undefined, tabIds: readonly string[]): boolean {
  return selectedId != null && tabIds.includes(selectedId);
}

const NAV_AND_UI_KEYS: ReadonlySet<string> = new Set(["j", "k", "ArrowDown", "ArrowUp", "/", "?", "Escape", "Tab"]);

/** The keys that still work when the selected item is not in the active tab: navigation and UI only. */
export function keyAllowedWithoutItem(key: string): boolean {
  return NAV_AND_UI_KEYS.has(key);
}

