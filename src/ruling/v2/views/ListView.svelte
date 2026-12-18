<script lang="ts">
  import FeedCard from "../../components/FeedCard.svelte";
  import type { ItemSurface } from "../surface";
  import type { ItemV2, RulingState } from "../types";
  import A2uiCard from "../components/A2uiCard.svelte";
  import { groupItems, itemTitle, sortItems } from "./view-model";

  interface Props {
    items: ItemV2[];
    surfaces: Map<string, ItemSurface>;
    states: Map<string, RulingState>;
    groupBy?: string;
    sortBy?: string;
    blind?: boolean;
    onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void;
    onSkip: (itemId: string) => void;
    onUndo: () => void;
  }

  let { items, surfaces, states, groupBy, sortBy, blind = false, onUndo }: Props = $props();

  const grouped = $derived(groupItems(sortItems(items, sortBy), states, groupBy ?? "ruling"));
  let selectedId = $state<string | null>(null);
</script>

<div class="v2-list">
  <div class="v2-list-toolbar">
    <button type="button" class="wb-btn" onclick={() => onUndo()}>Undo</button>
  </div>
  {#each grouped as group (group.key)}
    <section class="v2-list-group" aria-label={group.label || "Items"}>
      {#if group.label}
        <h2 class="v2-list-group-title">{group.label}</h2>
      {/if}
      <div class="rl-list wb-queue-groups">
        {#each group.items as item, i (item.item_id)}
          {@const surface = surfaces.get(item.item_id)}
          {@const current = selectedId === item.item_id}
          {#snippet body()}
            <div class="wb-queue-snippet">{itemTitle(item)}</div>
          {/snippet}
          {#snippet verdicts()}
            {#if surface}
              <A2uiCard {surface} />
            {/if}
          {/snippet}
          <FeedCard
            {item}
            {current}
            {blind}
            identity={null}
            index={i}
            onSelect={() => (selectedId = item.item_id)}
            {body}
            {verdicts}
          />
        {/each}
      </div>
    </section>
  {/each}
</div>

<style>
  .v2-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
    min-width: 0;
  }

  .v2-list-toolbar {
    display: flex;
    justify-content: flex-end;
  }

  .v2-list-group-title {
    margin: 0 0 var(--space-3);
    font-family: var(--display);
    font-size: var(--text-l);
    font-weight: var(--display-weight);
    color: var(--fg);
  }
</style>
