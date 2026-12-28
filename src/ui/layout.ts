// Pure helpers for the card layout (FeedHost, FeedCard, StackCard, TabBar). Imports nothing, so any page can use them.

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

/** Which of `count` focus stops to move to on Tab (or Shift+Tab); `at` is -1 when focus is outside. */
export function cycleIndex(count: number, at: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (at < 0) return backwards ? count - 1 : 0;
  return backwards ? (at - 1 + count) % count : (at + 1) % count;
}

/** A stable identity colour index (1..8) from a source label. */
export function identityIndex(label: string): number {
  let h = 5381;
  for (let i = 0; i < label.length; i++) {
    h = ((h << 5) + h + label.charCodeAt(i)) >>> 0;
  }
  return (h % 8) + 1;
}

/** Whether a key or pointer event's target is a text field, where page keys and swipes do nothing. */
export function keysBlockedByTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const node = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = node.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (node.isContentEditable === true) return true;
  if (typeof node.closest === "function") {
    return node.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']") !== null;
  }
  return false;
}

/** How far a pointer must travel sideways, in CSS pixels, to count as a swipe. */
export const SWIPE_PX = 48;

/** A swipe starts only from a finger or a pen. Empty or unknown types do not count. */
export function isSwipePointerType(pointerType: string): boolean {
  return pointerType === "touch" || pointerType === "pen";
}

/** Selecting text at pointer up means the drag was a selection, not a swipe. */
export function selectionAllowsSwipe(selection: Selection | null): boolean {
  if (selection === null) return true;
  if (selection.rangeCount === 0) return true;
  return selection.isCollapsed;
}

/** The swipe a pointer moved `dx` pixels made, or null for none. */
export function swipeDirection(dx: number): "left" | "right" | null {
  if (dx >= SWIPE_PX) return "right";
  if (dx <= -SWIPE_PX) return "left";
  return null;
}
