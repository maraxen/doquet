import { noteRequirementOf } from "../answer";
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

export function focusNoteField(root: HTMLElement | null): void {
  const focus = (): void => {
    const field = root?.querySelector("textarea");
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
  if (noteRequirementOf(item.ruling) === "required" && note === undefined) {
    focusNoteField(root);
    return;
  }
  onRule(item.item_id, { value, note });
}

const LIST_BOARD_CONTROL_SELECTOR =
  "button, a[href], summary, [role=button], input, textarea, select, [contenteditable]";

/** A focused control keeps its own keys, including Enter and Space. */
export function listBoardKeysBlockedByTarget(target: EventTarget | null): boolean {
  if (keysBlockedByTarget(target)) return true;
  if (target === null || typeof target !== "object") return false;
  const node = target as {
    closest?: (selector: string) => unknown;
    tagName?: string;
    getAttribute?: (name: string) => string | null;
  };
  if (typeof node.closest === "function") {
    return node.closest(LIST_BOARD_CONTROL_SELECTOR) !== null;
  }
  const tag = node.tagName;
  if (tag === "BUTTON" || tag === "SUMMARY" || tag === "A") return true;
  if (typeof node.getAttribute === "function" && node.getAttribute("role") === "button") return true;
  return false;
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
