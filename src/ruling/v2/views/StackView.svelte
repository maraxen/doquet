<script lang="ts">
  import { NOTE_REQUIRED_MESSAGE, noteBlocksDispatch } from "../answer";
  import A2uiCard from "../components/A2uiCard.svelte";
  import type { ItemSurface } from "../surface";
  import type { ItemV2, RulingState } from "../types";
  import {
    isSwipePointerType,
    keysBlockedByTarget,
    matchChoiceKey,
    keyMap,
    selectionAllowsSwipe,
    sortItems,
    swipeMap,
  } from "./view-model";

  interface Props {
    items: ItemV2[];
    surfaces: Map<string, ItemSurface>;
    states: Map<string, RulingState>;
    sortBy?: string;
    actionsLocked?: boolean;
    onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void;
    onSkip: (itemId: string) => void;
    onUndo: () => void;
    onOpenEditor?: (itemId: string) => void;
    showEditor?: boolean;
    onCurrentItem?: (item: ItemV2 | null) => void;
  }

  let { items, surfaces, states, sortBy, actionsLocked = false, onRule, onSkip, onUndo, onOpenEditor, showEditor = false, onCurrentItem }: Props = $props();

  const ordered = $derived(sortItems(items, sortBy));
  const unruledItems = $derived(
    ordered.filter((item) => (states.get(item.item_id)?.status ?? "unruled") === "unruled"),
  );
  const skippedItems = $derived(
    ordered.filter((item) => (states.get(item.item_id)?.status ?? "unruled") === "skipped"),
  );
  let reviewingLater = $state(false);
  let laterCursor = $state(0);
  const current = $derived.by(() => {
    if (unruledItems.length > 0) return unruledItems[0] ?? null;
    if (reviewingLater) return skippedItems[laterCursor] ?? null;
    return null;
  });
  const surface = $derived(current ? surfaces.get(current.item_id) : undefined);

  let pointerStartX = $state<number | null>(null);
  let swipePointerId: number | null = null;
  let swipeItemId: string | null = null;
  /** Touch and pen pointers still down: pointerId to pointerType. */
  const activePointers = new Map<number, string>();
  let pinchBlocked = false;
  let cardEl = $state<HTMLElement | null>(null);

  const SWIPE_PX = 48;

  function draftNote(): string | undefined {
    const trimmed = surface?.draft.note.trim() ?? "";
    return trimmed === "" ? undefined : trimmed;
  }

  function focusNoteField(): void {
    const focus = (): void => {
      const field = cardEl?.querySelector("textarea[data-note-field]");
      if (field instanceof HTMLTextAreaElement) field.focus();
    };
    focus();
    queueMicrotask(focus);
  }

  function ruleCurrent(value: unknown): void {
    if (actionsLocked) return;
    if (!current) return;
    const note = draftNote();
    if (noteBlocksDispatch(current.ruling, surface?.draft.note ?? "", value)) {
      if (surface) surface.draft.noteError = NOTE_REQUIRED_MESSAGE;
      focusNoteField();
      return;
    }
    if (surface) surface.draft.noteError = "";
    onRule(current.item_id, { value, note });
  }

  function skipCurrent(): void {
    if (actionsLocked) return;
    if (!current) return;
    onSkip(current.item_id);
    if (reviewingLater && unruledItems.length === 0) laterCursor += 1;
  }

  function startLaterReview(): void {
    reviewingLater = true;
    laterCursor = 0;
  }

  /** Apply a completed swipe. Left with no left choice skips (Decide later). */
  export function handleSwipe(direction: "left" | "right"): void {
    if (!current) return;
    const swipes = swipeMap(current);
    if (direction === "right") {
      if (swipes.right !== undefined) ruleCurrent(swipes.right);
      return;
    }
    if (swipes.left !== undefined) {
      ruleCurrent(swipes.left);
      return;
    }
    skipCurrent();
  }

  function isUndoChord(ev: KeyboardEvent): boolean {
    return (
      (ev.key === "z" || ev.key === "Z") &&
      (ev.ctrlKey || ev.metaKey) &&
      !ev.shiftKey &&
      !ev.altKey
    );
  }

  function onKeydown(ev: KeyboardEvent): void {
    if (actionsLocked) return;
    if (ev.isComposing || ev.key === "Process") return;
    const inField = keysBlockedByTarget(ev.target);
    if (isUndoChord(ev)) {
      if (inField) return;
      ev.preventDefault();
      onUndo();
      return;
    }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (inField) return;
    if (ev.key === "u" || ev.key === "z") {
      ev.preventDefault();
      onUndo();
      return;
    }
    if (!current) return;
    if (ev.key === "s") {
      ev.preventDefault();
      skipCurrent();
      return;
    }
    const value = matchChoiceKey(keyMap(current), ev.key);
    if (value === undefined) return;
    ev.preventDefault();
    ruleCurrent(value);
  }

  function dropSwipe(): void {
    pointerStartX = null;
    swipePointerId = null;
    swipeItemId = null;
  }

  function releasePointer(pointerId: number): void {
    activePointers.delete(pointerId);
    if (pinchBlocked && activePointers.size === 0) pinchBlocked = false;
  }

  function targetInsideCard(target: EventTarget | null): boolean {
    if (cardEl === null || target === null || typeof target !== "object") return false;
    const node = target as Node;
    return cardEl === node || cardEl.contains(node);
  }

  function onPointerDown(ev: PointerEvent): void {
    if (!isSwipePointerType(ev.pointerType)) return;
    if (ev.isPrimary) {
      // A new primary pointer clears only leftovers of its own type (an "up" never seen).
      // A pointer of the other type that is still down keeps the block in place.
      for (const [pointerId, pointerType] of activePointers) {
        if (pointerType === ev.pointerType) activePointers.delete(pointerId);
      }
      if (activePointers.size === 0) pinchBlocked = false;
    }
    activePointers.set(ev.pointerId, ev.pointerType);
    if (activePointers.size > 1) {
      dropSwipe();
      pinchBlocked = true;
      return;
    }
    if (!ev.isPrimary) {
      dropSwipe();
      return;
    }
    if (!targetInsideCard(ev.target)) {
      dropSwipe();
      return;
    }
    if (keysBlockedByTarget(ev.target)) {
      dropSwipe();
      return;
    }
    if (pinchBlocked) return;
    pointerStartX = ev.clientX;
    swipePointerId = ev.pointerId;
    swipeItemId = current?.item_id ?? null;
  }

  function onPointerCancel(ev: PointerEvent): void {
    if (!activePointers.has(ev.pointerId) && swipePointerId !== ev.pointerId) return;
    if (swipePointerId === ev.pointerId) dropSwipe();
    releasePointer(ev.pointerId);
  }

  function onPointerUp(ev: PointerEvent): void {
    const wasTracked = activePointers.has(ev.pointerId) || swipePointerId === ev.pointerId;
    releasePointer(ev.pointerId);
    if (pinchBlocked || !wasTracked) {
      if (swipePointerId === ev.pointerId) dropSwipe();
      return;
    }
    if (pointerStartX === null || swipePointerId === null) return;
    if (ev.pointerId !== swipePointerId) return;
    const startX = pointerStartX;
    const startItemId = swipeItemId;
    dropSwipe();
    if (!isSwipePointerType(ev.pointerType)) return;
    // The swipe belongs to the card it started on; a card change in between saves nothing.
    if (!current || current.item_id !== startItemId) return;
    if (keysBlockedByTarget(ev.target)) return;
    if (!selectionAllowsSwipe(window.getSelection())) return;
    const dx = ev.clientX - startX;
    if (dx >= SWIPE_PX) handleSwipe("right");
    else if (dx <= -SWIPE_PX) handleSwipe("left");
  }

  $effect(() => {
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  });

  $effect(() => {
    const opts: AddEventListenerOptions = { capture: true };
    window.addEventListener("pointerdown", onPointerDown, opts);
    window.addEventListener("pointerup", onPointerUp, opts);
    window.addEventListener("pointercancel", onPointerCancel, opts);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, opts);
      window.removeEventListener("pointerup", onPointerUp, opts);
      window.removeEventListener("pointercancel", onPointerCancel, opts);
    };
  });

  $effect(() => {
    onCurrentItem?.(current);
  });
</script>

<div class="v2-stack">
  <div class="v2-stack-toolbar">
    <button type="button" class="wb-btn" disabled={actionsLocked} onclick={() => onUndo()}>Undo</button>
    {#if showEditor && current}
      <button type="button" class="wb-btn" onclick={() => onOpenEditor?.(current.item_id)}>
        Open in Editor
      </button>
    {/if}
  </div>
  {#if current && surface}
    <div
      class="v2-stack-card"
      data-stack-card
      data-note-scope={surface.noteScope}
      bind:this={cardEl}
    >
      <A2uiCard {surface} {actionsLocked} />
    </div>
  {:else}
    <div class="rl-empty">
      <p>All ruled</p>
      {#if skippedItems.length > 0}
        <p>{skippedItems.length} to decide later</p>
        <button type="button" class="wb-btn" onclick={startLaterReview}>Review later items</button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .v2-stack {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
  }

  .v2-stack-toolbar {
    display: flex;
    justify-content: flex-end;
  }

  .v2-stack-card {
    background: var(--surface);
    border: 1px solid var(--rule);
    border-radius: var(--radius-l);
    padding: var(--space-5);
    box-shadow: var(--shadow-card);
    touch-action: pan-y;
  }
</style>
