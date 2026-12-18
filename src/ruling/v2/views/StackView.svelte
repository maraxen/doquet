<script lang="ts">
  import { noteRequirementOf } from "../answer";
  import A2uiCard from "../components/A2uiCard.svelte";
  import type { ItemSurface } from "../surface";
  import type { ItemV2, RulingState } from "../types";
  import { keyMap, keysBlockedByTarget, sortItems, swipeMap } from "./view-model";

  interface Props {
    items: ItemV2[];
    surfaces: Map<string, ItemSurface>;
    states: Map<string, RulingState>;
    sortBy?: string;
    onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void;
    onSkip: (itemId: string) => void;
    onUndo: () => void;
  }

  let { items, surfaces, states, sortBy, onRule, onSkip, onUndo }: Props = $props();

  const ordered = $derived(sortItems(items, sortBy));
  const current = $derived.by(() => {
    const open = ordered.find((item) => (states.get(item.item_id)?.status ?? "unruled") === "unruled");
    return open ?? ordered[0] ?? null;
  });
  const surface = $derived(current ? surfaces.get(current.item_id) : undefined);
  const noteReq = $derived(current ? noteRequirementOf(current.ruling) : "none");

  let noteDraft = $state("");
  let answerOpen = $state(false);
  let pointerStartX = $state<number | null>(null);
  let noteEl = $state<HTMLTextAreaElement | null>(null);

  const SWIPE_PX = 48;

  function openAnswerArea(): void {
    answerOpen = true;
    queueMicrotask(() => noteEl?.focus());
  }

  function ruleCurrent(value: unknown): void {
    if (!current) return;
    if (noteReq === "required") {
      openAnswerArea();
      return;
    }
    onRule(current.item_id, { value, note: undefined });
  }

  function skipCurrent(): void {
    if (!current) return;
    onSkip(current.item_id);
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

  function onKeydown(ev: KeyboardEvent): void {
    if (keysBlockedByTarget(ev.target)) return;
    if (!current) return;
    if (ev.key === "u" || ev.key === "z") {
      ev.preventDefault();
      onUndo();
      return;
    }
    const value = keyMap(current).get(ev.key);
    if (value === undefined) return;
    ev.preventDefault();
    ruleCurrent(value);
  }

  function onPointerDown(ev: PointerEvent): void {
    pointerStartX = ev.clientX;
  }

  function onPointerUp(ev: PointerEvent): void {
    if (pointerStartX === null) return;
    const dx = ev.clientX - pointerStartX;
    pointerStartX = null;
    if (dx >= SWIPE_PX) handleSwipe("right");
    else if (dx <= -SWIPE_PX) handleSwipe("left");
  }

  $effect(() => {
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  });

  $effect(() => {
    current?.item_id;
    noteDraft = "";
    answerOpen = noteReq !== "none";
  });
</script>

<div class="v2-stack">
  <div class="v2-stack-toolbar">
    <button type="button" class="wb-btn" onclick={() => onUndo()}>Undo</button>
  </div>
  {#if current && surface}
    <div
      class="v2-stack-card"
      data-stack-card
      onpointerdown={onPointerDown}
      onpointerup={onPointerUp}
    >
      <A2uiCard {surface} />
      {#if noteReq !== "none" || answerOpen}
        <label class="wb-pane-label" for="v2-stack-note">
          {noteReq === "required" ? "Note (required)" : "Note (optional)"}
        </label>
        <textarea
          id="v2-stack-note"
          class="wb-textarea"
          rows="2"
          bind:this={noteEl}
          bind:value={noteDraft}
          placeholder={noteReq === "required" ? "Note required…" : "Optional note…"}
        ></textarea>
      {/if}
    </div>
  {:else}
    <p class="rl-empty">Nothing to rule.</p>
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
