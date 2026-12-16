/**
 * Pure focus decisions for the shortcuts dialog (imports nothing, so the blind page can use it).
 */

/**
 * The index Tab (or Shift+Tab) moves focus to inside a dialog with `count` focusable elements,
 * from `current`. Wraps at both ends. A `current` outside the list (focus left the dialog) goes to
 * the first element on Tab and the last on Shift+Tab. Returns -1 when there is nothing to focus.
 */
export function nextTrapIndex(current: number, count: number, shift: boolean): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return shift ? count - 1 : 0;
  return shift ? (current - 1 + count) % count : (current + 1) % count;
}

/** The element to focus when the dialog closes: the opener, only if it is still in the document. */
export function focusReturnTarget<T extends { isConnected: boolean }>(opener: T | null): T | null {
  return opener && opener.isConnected ? opener : null;
}

/** Keys that close the shortcuts dialog. Every other key is ignored while it is open. */
export function dialogClosesOn(key: string): boolean {
  return key === "Escape" || key === "?";
}
