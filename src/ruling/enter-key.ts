// Key and focus decisions shared by both workbenches. Pure and type-only: it imports nothing, so
// the blind page can use it without pulling in the triage modules.

/** The part of a DOM element these checks read. A real Element satisfies it; tests pass a stand-in. */
export interface ElementLike {
  closest(selector: string): ElementLike | null;
  getAttribute(name: string): string | null;
}

/** Controls that would otherwise take a plain Enter press themselves. */
const CONTROL_SELECTOR = "button, summary, a";
/** Controls that still save on plain Enter: a severity button and the Fine button. */
const SAVES_ON_ENTER_SELECTOR = ".wb-seg-btn, [data-fine]";
/** The queue row of the item on screen; it saves on Enter, like the item it shows. */
const QUEUE_ROW_SELECTOR = ".wb-queue-item-btn";
/** The regions whose controls move focus with the selection: the queue and This item. */
const FOCUS_REGION_SELECTOR = ".wb-queue-groups, .wb-detail-pane";

/**
 * Whether a plain Enter should save the tags ruling. False when the focused element is a button,
 * summary or link, so that control keeps its own Enter behaviour. Three exceptions still save: a
 * severity button, the Fine button, and the queue row of the item already on screen.
 */
export function enterSavesTags(target: ElementLike | null): boolean {
  if (!target) return true;
  const control = target.closest(CONTROL_SELECTOR);
  if (!control) return true;
  if (control.closest(SAVES_ON_ENTER_SELECTOR)) return true;
  const row = control.closest(QUEUE_ROW_SELECTOR);
  return row !== null && row.getAttribute("aria-current") === "true";
}

/**
 * Whether the focused element is a button, summary or link inside the queue or This item region.
 * Only these controls keep focus on a previous item after the selection moves.
 */
export function isRegionControl(target: ElementLike | null): boolean {
  if (!target) return false;
  const control = target.closest(CONTROL_SELECTOR);
  return control !== null && control.closest(FOCUS_REGION_SELECTOR) !== null;
}
