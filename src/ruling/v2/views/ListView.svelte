<script lang="ts">
  import FeedCard from "../../../ui/components/FeedCard.svelte";
  import { rangeIds } from "../../queue-groups";
  import { batchEligible, promoteRelayedEligible } from "../item-adapt";
  import type { ItemSurface } from "../surface";
  import type { ItemV2, RulingState } from "../types";
  import A2uiCard from "../components/A2uiCard.svelte";
  import { asChoiceList, noteBlocksDispatch, noteFieldLabel } from "../answer";
  import { groupItems, itemTitle, nextUnruledAfter, sortItems } from "./view-model";
  import { handleListBoardKey } from "./view-keys";

  interface Props {
    items: ItemV2[];
    surfaces: Map<string, ItemSurface>;
    states: Map<string, RulingState>;
    groupBy?: string;
    sortBy?: string;
    blind?: boolean;
    translated?: boolean;
    pageEpoch?: number;
    actionsLocked?: boolean;
    onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void;
    onSkip: (itemId: string) => void;
    onUndo: () => void;
    onBatch?: (
      itemIds: string[],
      value: unknown,
      note?: string,
    ) => void | boolean | string[] | Promise<boolean | string[] | void>;
    onPromoteRelayed?: (itemIds: string[]) => void | boolean | Promise<boolean | void>;
    onBatchNoteEdit?: () => void;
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
    blind = false,
    translated = false,
    pageEpoch = 0,
    actionsLocked = false,
    onRule,
    onSkip,
    onUndo,
    onBatch,
    onPromoteRelayed,
    onBatchNoteEdit,
    onOpenEditor,
    showEditor = false,
    onCurrentItem,
  }: Props = $props();

  const grouped = $derived(groupItems(sortItems(items, sortBy), states, groupBy ?? "ruling"));
  const displayOrder = $derived(grouped.flatMap((group) => group.items));
  let selectedId = $state<string | null>(null);
  let batchSelected = $state<Set<string>>(new Set());
  let lastCheckedId = $state<string | null>(null);
  let listEl = $state<HTMLElement | null>(null);
  let batchNote = $state("");
  let batchPending = $state(false);
  let lastCurrentId: string | null = null;
  let lastCurrentStatus: string | null = null;
  let orderBeforeRule: ItemV2[] = [];

  const currentId = $derived(
    selectedId !== null && displayOrder.some((item) => item.item_id === selectedId)
      ? selectedId
      : (displayOrder[0]?.item_id ?? null),
  );
  const current = $derived(displayOrder.find((item) => item.item_id === currentId) ?? null);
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
    selectedItems.length > 0 && selectedItems.every((item) => promoteRelayedEligible(item, translated)),
  );
  const batchNoteLabel = $derived.by(() => {
    if (!allAck) return "Resolution note (optional)";
    const needing = selectedItems.find((item) => noteBlocksDispatch(item.ruling, "", "ack"));
    return needing ? noteFieldLabel(needing.ruling) : "Resolution note (optional)";
  });

  function toggleBatchSelect(item: ItemV2, shiftKey = false): void {
    if (!batchEligible(item, states, translated)) return;
    const next = new Set(batchSelected);
    const id = item.item_id;
    if (shiftKey && lastCheckedId !== null) {
      const orderIds = displayOrder.map((row) => row.item_id);
      for (const rid of rangeIds(orderIds, lastCheckedId, id)) {
        const row = displayOrder.find((entry) => entry.item_id === rid);
        if (row && batchEligible(row, states, translated)) next.add(rid);
      }
    } else if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    lastCheckedId = id;
    batchSelected = next;
  }

  async function applyBatch(value: unknown): Promise<void> {
    const ids = selectedItems.map((item) => item.item_id);
    if (ids.length === 0 || batchPending || actionsLocked) return;
    batchPending = true;
    try {
      const ok = await onBatch?.(ids, value, allAck ? batchNote : "");
      if (Array.isArray(ok)) {
        const next = new Set(batchSelected);
        for (const id of ok) next.delete(id);
        batchSelected = next;
        if (next.size === 0) batchNote = "";
      } else if (ok !== false) {
        batchSelected = new Set();
        batchNote = "";
      }
    } finally {
      batchPending = false;
    }
  }

  async function applyPromoteRelayed(): Promise<void> {
    const ids = selectedItems.map((item) => item.item_id);
    if (ids.length === 0 || batchPending || actionsLocked) return;
    batchPending = true;
    try {
      const ok = await onPromoteRelayed?.(ids);
      if (ok !== false) batchSelected = new Set();
    } finally {
      batchPending = false;
    }
  }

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
      root: listEl,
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
    void pageEpoch;
    batchPending = false;
  });

  $effect(() => {
    if (!allAck) batchNote = "";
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

<div class="v2-list" bind:this={listEl}>
  <div class="v2-list-toolbar">
    <button type="button" class="wb-btn" disabled={actionsLocked} onclick={() => onUndo()}>Undo</button>
    {#if current}
      <button type="button" class="wb-btn" disabled={actionsLocked} onclick={() => onSkip(current.item_id)}>
        Decide later
      </button>
    {/if}
  </div>
  {#if batchSelected.size > 0}
    <section class="wb-batch-bar" aria-label="Safe batch actions">
      <strong>{batchSelected.size} selected</strong>
      {#if allPromoteRelayed}
        <button
          type="button"
          class="wb-btn-sm primary"
          disabled={actionsLocked}
          onclick={() => void applyPromoteRelayed()}
        >
          Promote relayed ({batchSelected.size})
        </button>
      {/if}
      {#if allAck}
        <label class="wb-pane-label" for="v2-batch-note">{batchNoteLabel}</label>
        <textarea
          id="v2-batch-note"
          class="wb-textarea"
          rows="2"
          bind:value={batchNote}
          placeholder={batchNoteLabel === "Resolution note (optional)"
            ? "Optional resolution note…"
            : "Note required…"}
          oninput={() => {
            for (const item of selectedItems) {
              const surface = surfaces.get(item.item_id);
              if (surface) surface.draft.noteError = "";
            }
            onBatchNoteEdit?.();
          }}
        ></textarea>
        <button
          type="button"
          class="wb-btn-sm primary"
          disabled={actionsLocked}
          onclick={() => void applyBatch("ack")}
        >
          Acknowledge selected ({batchSelected.size})
        </button>
      {:else if allClassify}
        {#each sharedChoices as choice (choice.value)}
          <button
            type="button"
            class="wb-btn-sm primary"
            disabled={actionsLocked}
            onclick={() => void applyBatch(choice.value)}
          >
            Classify selected ({choice.label})
          </button>
        {/each}
      {:else}
        {#each sharedChoices as choice (choice.value)}
          <button
            type="button"
            class="wb-btn-sm primary"
            disabled={actionsLocked}
            onclick={() => void applyBatch(choice.value)}
          >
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
          {@const currentRow = currentId === item.item_id}
          {@const eligible = !blind && batchEligible(item, states, translated)}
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
              <A2uiCard {surface} {actionsLocked} />
            {/if}
          {/snippet}
          <div data-note-scope={surface?.noteScope ?? ""}>
            <FeedCard
              current={currentRow}
              identity={null}
              index={i}
              onSelect={() => (selectedId = item.item_id)}
              {body}
              action={eligible || showEditor ? action : undefined}
              choices={verdicts}
              buttonClass="wb-queue-item-btn"
            />
          </div>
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
    gap: var(--space-3);
  }

  .v2-list-group-title {
    margin: 0 0 var(--space-3);
    font-family: var(--display);
    font-size: var(--text-l);
    font-weight: var(--display-weight);
    color: var(--fg);
  }
</style>
