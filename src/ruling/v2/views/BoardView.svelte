<script lang="ts">
  import type { ItemSurface } from "../surface";
  import type { ItemV2, RulingState } from "../types";
  import A2uiCard from "../components/A2uiCard.svelte";
  import { groupItems, sortItems } from "./view-model";

  interface Props {
    items: ItemV2[];
    surfaces: Map<string, ItemSurface>;
    states: Map<string, RulingState>;
    groupBy?: string;
    sortBy?: string;
    onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void;
    onSkip: (itemId: string) => void;
    onUndo: () => void;
    onOpenEditor?: (itemId: string) => void;
    showEditor?: boolean;
  }

  let { items, surfaces, states, groupBy, sortBy, onUndo, onOpenEditor, showEditor = false }: Props = $props();

  const grouped = $derived(groupItems(sortItems(items, sortBy), states, groupBy ?? "ruling"));
</script>

<div class="v2-board">
  <div class="v2-board-toolbar">
    <button type="button" class="wb-btn" onclick={() => onUndo()}>Undo</button>
  </div>
  <div class="v2-board-cols">
    {#each grouped as group (group.key)}
      <section class="v2-board-col" aria-label={group.label}>
        <h2 class="v2-board-col-title">{group.label}</h2>
        <div class="v2-board-col-cards">
          {#each group.items as item (item.item_id)}
            {@const surface = surfaces.get(item.item_id)}
            {#if surface}
              <div class="v2-board-card">
                <A2uiCard {surface} />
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
</style>
