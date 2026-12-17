// Pure helpers for the shared ruling layout. Imports nothing, so the blind page can use them
// without pulling in the triage modules.

/** The media query under which the layout is a phone feed with floating tabs. */
export const NARROW_QUERY = "(max-width: 1023px)";

type MatchMedia = (query: string) => { matches: boolean };

/** Whether to start narrow. False when `matchMedia` is missing (server render) or throws. */
export function initialNarrow(matchMedia?: MatchMedia): boolean {
  if (typeof matchMedia !== "function") return false;
  try {
    return matchMedia(NARROW_QUERY).matches === true;
  } catch {
    return false;
  }
}

/** The browser's `matchMedia`, bound to `window`; undefined outside a browser. */
export function browserMatchMedia(): MatchMedia | undefined {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
  return window.matchMedia.bind(window);
}

/** Call `onChange` whenever the narrow state flips. Returns the unsubscribe function. */
export function watchNarrow(onChange: (narrow: boolean) => void): () => void {
  const mm = browserMatchMedia();
  if (!mm) return () => {};
  try {
    const mql = mm(NARROW_QUERY) as MediaQueryList;
    const handler = (ev: MediaQueryListEvent) => onChange(ev.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  } catch {
    return () => {};
  }
}

/** `selectedId` if it is among `items`, else the first item's id, else null. */
export function currentItemId<T extends { id: string }>(
  items: T[],
  selectedId: string | null,
): string | null {
  if (selectedId !== null && items.some((it) => it.id === selectedId)) return selectedId;
  return items.length > 0 ? items[0]!.id : null;
}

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

/** Which of `count` focus stops to move to on Tab (or Shift+Tab); `at` is -1 when focus is outside. */
export function cycleIndex(count: number, at: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (at < 0) return backwards ? count - 1 : 0;
  return backwards ? (at - 1 + count) % count : (at + 1) % count;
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

/** A stable identity colour index (1..8) from a source label. */
export function identityIndex(label: string): number {
  let h = 5381;
  for (let i = 0; i < label.length; i++) {
    h = ((h << 5) + h + label.charCodeAt(i)) >>> 0;
  }
  return (h % 8) + 1;
}
