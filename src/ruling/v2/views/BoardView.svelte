<script lang="ts">
  import type { ItemSurface } from "../surface";
  import type { ItemV2, RulingState } from "../types";
  import A2uiCard from "../components/A2uiCard.svelte";
  import { groupItems, nextUnruledAfter, sortItems } from "./view-model";
  import { handleListBoardKey } from "./view-keys";

  interface Props {
    items: ItemV2[];
    surfaces: Map<string, ItemSurface>;
    states: Map<string, RulingState>;
    groupBy?: string;
    sortBy?: string;
    actionsLocked?: boolean;
    onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void;
    onSkip: (itemId: string) => void;
    onUndo: () => void;
    onOpenEditor?: (itemId: string) => void;
    showEditor?: boolean;
    onCurrentItem?: (item: ItemV2 | null) => void;
  }

  let {
    items,
    surfaces,
    states,
    groupBy,
    sortBy,
    actionsLocked = false,
    onRule,
    onSkip,
    onUndo,
    onOpenEditor,
    showEditor = false,
    onCurrentItem,
  }: Props = $props();

  const grouped = $derived(groupItems(sortItems(items, sortBy), states, groupBy ?? "ruling"));
  const displayOrder = $derived(grouped.flatMap((group) => group.items));
  let selectedId = $state<string | null>(null);
  let boardEl = $state<HTMLElement | null>(null);
  let lastCurrentId: string | null = null;
  let lastCurrentStatus: string | null = null;
  let orderBeforeRule: ItemV2[] = [];

  const currentId = $derived(
    selectedId !== null && displayOrder.some((item) => item.item_id === selectedId)
      ? selectedId
      : (displayOrder[0]?.item_id ?? null),
  );
  const current = $derived(displayOrder.find((item) => item.item_id === currentId) ?? null);

  function moveSelection(delta: number): void {
    if (displayOrder.length === 0) return;
    const cur = displayOrder.findIndex((item) => item.item_id === currentId);
    const nextIdx = cur < 0 ? 0 : Math.max(0, Math.min(displayOrder.length - 1, cur + delta));
    selectedId = displayOrder[nextIdx]!.item_id;
  }

  function onKeydown(ev: KeyboardEvent): void {
    if (actionsLocked) return;
    handleListBoardKey(ev, {
      current,
      surface: current ? surfaces.get(current.item_id) : undefined,
      root: boardEl,
      onRule,
      onSkip,
      onUndo,
      onMove: moveSelection,
      onOpen: () => {
        if (currentId) selectedId = currentId;
      },
    });
  }

  $effect(() => {
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  });

  $effect(() => {
    onCurrentItem?.(current);
  });

  $effect(() => {
    const id = currentId;
    const status = id ? (states.get(id)?.status ?? "unruled") : "unruled";
    if (status === "unruled" && id) orderBeforeRule = displayOrder;
    if (
      id &&
      lastCurrentId === id &&
      lastCurrentStatus === "unruled" &&
      (status === "ruled" || status === "skipped")
    ) {
      const next = nextUnruledAfter(orderBeforeRule.length > 0 ? orderBeforeRule : displayOrder, states, id);
      if (next) selectedId = next;
    }
    lastCurrentId = id;
    lastCurrentStatus = status;
  });
</script>

<div class="v2-board" bind:this={boardEl}>
  <div class="v2-board-toolbar">
    <button type="button" class="wb-btn" disabled={actionsLocked} onclick={() => onUndo()}>Undo</button>
    {#if current}
      <button type="button" class="wb-btn" disabled={actionsLocked} onclick={() => onSkip(current.item_id)}>
        Decide later
      </button>
    {/if}
  </div>
  <div class="v2-board-cols">
    {#each grouped as group (group.key)}
      <section class="v2-board-col" aria-label={group.label}>
        <h2 class="v2-board-col-title">{group.label}</h2>
        <div class="v2-board-col-cards">
          {#each group.items as item (item.item_id)}
            {@const surface = surfaces.get(item.item_id)}
            {#if surface}
              <div
                class="v2-board-card"
                class:v2-board-card-current={currentId === item.item_id}
                data-note-scope={surface.noteScope}
                onclick={() => (selectedId = item.item_id)}
              >
                <A2uiCard {surface} {actionsLocked} />
                {#if showEditor}
                  <button type="button" class="wb-btn-sm" onclick={() => onOpenEditor?.(item.item_id)}>
                    Open in Editor
                  </button>
                {/if}
              </div>
            {/if}
          {/each}
        </div>
      </section>
    {/each}
  </div>
</div>

<style>
  .v2-board {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    min-width: 0;
  }

  .v2-board-toolbar {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-3);
  }

  .v2-board-cols {
    display: flex;
    gap: var(--space-4);
    align-items: flex-start;
    overflow-x: auto;
    padding-bottom: var(--space-4);
  }

  .v2-board-col {
    flex: 1 1 16rem;
    min-width: 14rem;
    background: var(--surface);
    border: 1px solid var(--rule);
    border-radius: var(--radius-m);
    padding: var(--space-4);
    box-shadow: var(--shadow-card);
  }

  .v2-board-col-title {
    margin: 0 0 var(--space-3);
    font-family: var(--display);
    font-size: var(--text-l);
    font-weight: var(--display-weight);
    color: var(--fg);
  }

  .v2-board-col-cards {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .v2-board-card {
    background: var(--surface-high);
    border-radius: var(--radius-s);
    padding: var(--space-3);
  }

  .v2-board-card-current {
    outline: 2px solid var(--rule);
  }
</style>
