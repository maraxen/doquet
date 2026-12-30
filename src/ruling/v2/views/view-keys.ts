import { NOTE_REQUIRED_MESSAGE, noteBlocksDispatch } from "../answer";
import type { ItemSurface } from "../surface";
import type { ItemV2 } from "../types";
import { keyMap, keysBlockedByTarget, matchChoiceKey } from "./view-model";

export function isUndoChord(ev: KeyboardEvent): boolean {
  return (
    (ev.key === "z" || ev.key === "Z") &&
    (ev.ctrlKey || ev.metaKey) &&
    !ev.shiftKey &&
    !ev.altKey
  );
}

export function draftNoteOf(surface: ItemSurface | undefined): string | undefined {
  const trimmed = surface?.draft.note.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
}

function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function focusNoteField(root: HTMLElement | null, noteScope?: string): void {
  const focus = (): void => {
    const scope =
      noteScope !== undefined && noteScope !== ""
        ? (root?.querySelector(`[data-note-scope="${cssEscape(noteScope)}"]`) ?? null)
        : root;
    const field = scope?.querySelector("textarea[data-note-field]");
    if (field instanceof HTMLTextAreaElement) field.focus();
  };
  focus();
  queueMicrotask(focus);
}

export function ruleItem(
  item: ItemV2,
  surface: ItemSurface | undefined,
  root: HTMLElement | null,
  value: unknown,
  onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void,
): void {
  const note = draftNoteOf(surface);
  if (noteBlocksDispatch(item.ruling, surface?.draft.note ?? "", value)) {
    if (surface) surface.draft.noteError = NOTE_REQUIRED_MESSAGE;
    focusNoteField(root, surface?.noteScope);
    return;
  }
  if (surface) surface.draft.noteError = "";
  onRule(item.item_id, { value, note });
}

const LIST_BOARD_FIELD_SELECTOR = "input, textarea, select, [contenteditable]";
const LIST_BOARD_CONTROL_SELECTOR = "button, a[href], summary, [role=button]";

function targetClosest(target: EventTarget | null, selector: string): boolean {
  if (target === null || typeof target !== "object") return false;
  const node = target as {
    closest?: (selector: string) => unknown;
    tagName?: string;
    getAttribute?: (name: string) => string | null;
    isContentEditable?: boolean;
  };
  if (typeof node.closest === "function") {
    return node.closest(selector) !== null;
  }
  const tag = node.tagName;
  if (selector === LIST_BOARD_FIELD_SELECTOR) {
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (node.isContentEditable === true) return true;
    return false;
  }
  if (tag === "BUTTON" || tag === "SUMMARY") return true;
  if (tag === "A") {
    return typeof node.getAttribute === "function" && node.getAttribute("href") !== null;
  }
  if (typeof node.getAttribute === "function" && node.getAttribute("role") === "button") return true;
  return false;
}

/** Focus in a text field blocks every list/board key. */
export function listBoardKeysBlockedByTarget(target: EventTarget | null): boolean {
  if (keysBlockedByTarget(target)) return true;
  return targetClosest(target, LIST_BOARD_FIELD_SELECTOR);
}

/** Focus on a button, link, summary or role=button leaves Enter and Space to that control. */
export function listBoardControlKeepsEnterSpace(target: EventTarget | null): boolean {
  return targetClosest(target, LIST_BOARD_CONTROL_SELECTOR);
}

function isEnterOrSpace(key: string): boolean {
  return key === "Enter" || key === " " || key === "Spacebar";
}

/** While the shortcuts dialog is open the cards are behind it, so ruling keys must do nothing. */
export function shortcutsDialogOpen(): boolean {
  return (
    typeof document !== "undefined" &&
    document.querySelector('[aria-labelledby="wb-shortcuts-title"]') !== null
  );
}

/** Shared list/board keys: choice keys, s, u/z, j/k, Enter. */
export function handleListBoardKey(
  ev: KeyboardEvent,
  opts: {
    current: ItemV2 | null;
    surface: ItemSurface | undefined;
    root: HTMLElement | null;
    onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void;
    onSkip: (itemId: string) => void;
    onUndo: () => void;
    onMove: (delta: number) => void;
    onOpen: () => void;
  },
): void {
  if (shortcutsDialogOpen()) return;
  if (ev.isComposing || ev.key === "Process") return;
  const inField = listBoardKeysBlockedByTarget(ev.target);
  if (isUndoChord(ev)) {
    if (inField) return;
    ev.preventDefault();
    opts.onUndo();
    return;
  }
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (inField) return;
  if (listBoardControlKeepsEnterSpace(ev.target) && isEnterOrSpace(ev.key)) return;
  if (ev.key === "u" || ev.key === "z") {
    ev.preventDefault();
    opts.onUndo();
    return;
  }
  if (ev.key === "j" || ev.key === "ArrowDown") {
    ev.preventDefault();
    opts.onMove(1);
    return;
  }
  if (ev.key === "k" || ev.key === "ArrowUp") {
    ev.preventDefault();
    opts.onMove(-1);
    return;
  }
  if (ev.key === "Enter") {
    ev.preventDefault();
    opts.onOpen();
    return;
  }
  if (!opts.current) return;
  if (ev.key === "s") {
    ev.preventDefault();
    opts.onSkip(opts.current.item_id);
    return;
  }
  const value = matchChoiceKey(keyMap(opts.current), ev.key);
  if (value === undefined) return;
  ev.preventDefault();
  ruleItem(opts.current, opts.surface, opts.root, value, opts.onRule);
}
