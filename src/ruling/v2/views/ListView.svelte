<script lang="ts">
  import FeedCard from "../../components/FeedCard.svelte";
  import { rangeIds } from "../../queue-groups";
  import { batchEligible } from "../item-adapt";
  import type { ItemSurface } from "../surface";
  import type { ItemV2, RulingState } from "../types";
  import A2uiCard from "../components/A2uiCard.svelte";
  import { asChoiceList } from "../answer";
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
    onBatch?: (itemIds: string[], value: unknown) => void;
    onPromoteRelayed?: (itemIds: string[]) => void;
    onOpenEditor?: (itemId: string) => void;
    showEditor?: boolean;
  }

  let {
    items,
    surfaces,
    states,
    groupBy,
    sortBy,
    blind = false,
    onUndo,
    onBatch,
    onPromoteRelayed,
    onOpenEditor,
    showEditor = false,
  }: Props = $props();

  const grouped = $derived(groupItems(sortItems(items, sortBy), states, groupBy ?? "ruling"));
  const displayOrder = $derived(grouped.flatMap((group) => group.items));
  let selectedId = $state<string | null>(null);
  let batchSelected = $state<Set<string>>(new Set());
  let lastCheckedId = $state<string | null>(null);

  const selectedItems = $derived(displayOrder.filter((item) => batchSelected.has(item.item_id)));
  const sharedChoices = $derived.by(() => {
    if (selectedItems.length === 0) return [];
    const lists = selectedItems.map((item) => asChoiceList(item.ruling));
    const first = lists[0] ?? [];
    return first.filter((choice) => lists.every((list) => list.some((entry) => entry.value === choice.value)));
  });
  const allAck = $derived(selectedItems.length > 0 && selectedItems.every((item) => item.ruling.kind === "ack"));
  const allClassify = $derived(
    selectedItems.length > 0 &&
      selectedItems.every((item) => item.ruling.kind === "choice" && Array.isArray((item.ruling as { options?: string[] }).options)),
  );
  const allPromoteRelayed = $derived(
    selectedItems.length > 0 &&
      selectedItems.every((item) => {
        const agent = item.data.agent;
        const meta =
          agent !== null && typeof agent === "object" && !Array.isArray(agent)
            ? (agent as { triage_meta?: { batch_kind?: string; workflow_status?: string } }).triage_meta
            : undefined;
        return meta?.batch_kind === "promote_relayed" && meta?.workflow_status === "relayed";
      }),
  );

  function toggleBatchSelect(item: ItemV2, shiftKey = false): void {
    if (!batchEligible(item, states)) return;
    const next = new Set(batchSelected);
    const id = item.item_id;
    if (shiftKey && lastCheckedId !== null) {
      const orderIds = displayOrder.map((row) => row.item_id);
      for (const rid of rangeIds(orderIds, lastCheckedId, id)) {
        const row = displayOrder.find((entry) => entry.item_id === rid);
        if (row && batchEligible(row, states)) next.add(rid);
      }
    } else if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    lastCheckedId = id;
    batchSelected = next;
  }

  function applyBatch(value: unknown): void {
    const ids = selectedItems.map((item) => item.item_id);
    if (ids.length === 0) return;
    onBatch?.(ids, value);
    batchSelected = new Set();
  }

  function applyPromoteRelayed(): void {
    const ids = selectedItems.map((item) => item.item_id);
    if (ids.length === 0) return;
    onPromoteRelayed?.(ids);
    batchSelected = new Set();
  }
</script>

<div class="v2-list">
  <div class="v2-list-toolbar">
    <button type="button" class="wb-btn" onclick={() => onUndo()}>Undo</button>
  </div>
  {#if batchSelected.size > 0}
    <section class="wb-batch-bar" aria-label="Safe batch actions">
      <strong>{batchSelected.size} selected</strong>
      {#if allPromoteRelayed}
        <button type="button" class="wb-btn-sm primary" onclick={() => applyPromoteRelayed()}>
          Promote relayed ({batchSelected.size})
        </button>
      {/if}
      {#if allAck}
        <button type="button" class="wb-btn-sm primary" onclick={() => applyBatch("ack")}>
          Acknowledge selected ({batchSelected.size})
        </button>
      {:else if allClassify}
        {#each sharedChoices as choice (choice.value)}
          <button type="button" class="wb-btn-sm primary" onclick={() => applyBatch(choice.value)}>
            Classify selected ({choice.label})
          </button>
        {/each}
      {:else}
        {#each sharedChoices as choice (choice.value)}
          <button type="button" class="wb-btn-sm primary" onclick={() => applyBatch(choice.value)}>
            Apply {choice.label} ({batchSelected.size})
          </button>
        {/each}
      {/if}
      <button type="button" class="wb-btn-sm" onclick={() => (batchSelected = new Set())}>
        Clear selection
      </button>
    </section>
  {/if}
  {#each grouped as group (group.key)}
    <section class="v2-list-group" aria-label={group.label || "Items"}>
      {#if group.label}
        <h2 class="v2-list-group-title">{group.label}</h2>
      {/if}
      <div class="rl-list wb-queue-groups">
        {#each group.items as item, i (item.item_id)}
          {@const surface = surfaces.get(item.item_id)}
          {@const current = selectedId === item.item_id}
          {@const eligible = !blind && batchEligible(item, states)}
          {#snippet body()}
            <div class="wb-queue-snippet">{itemTitle(item)}</div>
          {/snippet}
          {#snippet action()}
            {#if eligible}
              <label class="wb-checkbox-cell">
                <input
                  type="checkbox"
                  checked={batchSelected.has(item.item_id)}
                  aria-label={`Select ${item.item_id} for batch action`}
                  title="Select for batch action (x)"
                  onclick={(e) => toggleBatchSelect(item, (e as MouseEvent).shiftKey)}
                />
              </label>
            {/if}
            {#if showEditor}
              <button type="button" class="wb-btn-sm" onclick={() => onOpenEditor?.(item.item_id)}>
                Open in Editor
              </button>
            {/if}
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
            action={eligible || showEditor ? action : undefined}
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
