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

/** A stable identity colour index (1..8) from a source label. */
export function identityIndex(label: string): number {
  let h = 5381;
  for (let i = 0; i < label.length; i++) {
    h = ((h << 5) + h + label.charCodeAt(i)) >>> 0;
  }
  return (h % 8) + 1;
}
