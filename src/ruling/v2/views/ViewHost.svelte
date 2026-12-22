<script lang="ts">
  import TabBar from "../../components/TabBar.svelte";
  import type { QueueGroupKey } from "../../queue-groups";
  import { cycleIndex } from "../../layout";
  import { facetOptionsOf, filterPacketItems, type FilterQuery } from "../item-adapt";
  import type { ItemSurface } from "../surface";
  import type { ItemV2, PacketV2, RulingState } from "../types";
  import BoardView from "./BoardView.svelte";
  import FilterPanel from "./FilterPanel.svelte";
  import ListView from "./ListView.svelte";
  import StackView from "./StackView.svelte";
  import { initialViewId, resolveViews, viewLabel } from "./view-model";

  interface Props {
    packet: PacketV2;
    surfaces: Map<string, ItemSurface>;
    states: Map<string, RulingState>;
    touch: boolean;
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
    onViewType?: (type: "stack" | "list" | "board") => void;
  }

  let {
    packet,
    surfaces,
    states,
    touch,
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
    onViewType,
  }: Props = $props();

  const views = $derived(resolveViews(packet, { touch }));
  let activeId = $state(initialViewId(packet, resolveViews(packet, { touch })));
  const active = $derived(views.find((view) => view.id === activeId) ?? views[0]);
  const blind = $derived(packet.epistemic_mode === "blind");

  let toolsOpen = $state(false);
  let searchQuery = $state("");
  let deckFilter = $state("");
  let surfaceFilter = $state("");
  let adapterFilter = $state("");
  let statusFilter = $state<"" | "unruled" | "ruled" | "skipped">("");
  let severityFilter = $state("");
  let sourceFilter = $state("");
  let clusterFilter = $state("");
  let probeFilter = $state<"" | "probe" | "finding">("");
  let sheetEl = $state<HTMLElement | null>(null);

  const query = $derived<FilterQuery>({
    search: searchQuery,
    deck: deckFilter,
    surface: surfaceFilter,
    adapter: adapterFilter,
    answer_status: statusFilter,
    severity: severityFilter,
    source: sourceFilter,
    pattern_cluster: clusterFilter,
    is_probe: probeFilter,
  });
  const filteredItems = $derived(filterPacketItems(packet, query, states));
  const facetOpts = $derived(facetOptionsOf(packet));
  const activeFilterCount = $derived(
    [
      searchQuery.trim(),
      deckFilter,
      surfaceFilter,
      adapterFilter,
      statusFilter,
      severityFilter,
      sourceFilter,
      clusterFilter,
      probeFilter,
    ].filter(Boolean).length,
  );
  const tabs = $derived(
    views.map((view) => ({
      key: view.id as QueueGroupKey,
      tab: viewLabel(view),
      count: filteredItems.length,
    })),
  );

  $effect(() => {
    if (!views.some((view) => view.id === activeId)) {
      activeId = initialViewId(packet, views);
    }
  });

  $effect(() => {
    if (active?.type) onViewType?.(active.type);
  });

  function toggleTools(): void {
    toolsOpen = !toolsOpen;
  }
  function closeTools(): void {
    toolsOpen = false;
  }

  const FOCUSABLE =
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])';

  function onWindowKeydown(ev: KeyboardEvent): void {
    if (!toolsOpen) return;
    if (document.querySelector('[aria-labelledby="wb-shortcuts-title"]')) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      closeTools();
    } else if (touch && ev.key === "Tab" && sheetEl) {
      const stops = [...sheetEl.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (stops.length === 0) {
        ev.preventDefault();
        sheetEl.focus();
        return;
      }
      const at = stops.indexOf(document.activeElement as HTMLElement);
      ev.preventDefault();
      stops[cycleIndex(stops.length, at, ev.shiftKey)]!.focus();
    }
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class={`v2-host rl-root ${touch ? "rl-narrow" : "v2-host-wide"}`}>
  <div class="v2-host-main">
    {#if filteredItems.length === 0 && packet.items.length > 0}
      <p class="wb-muted">No items match the current filters.</p>
    {/if}
    {#if active?.type === "stack"}
      <StackView
        items={filteredItems}
        {surfaces}
        {states}
        sortBy={active.sort_by}
        {actionsLocked}
        {onRule}
        {onSkip}
        {onUndo}
        {onOpenEditor}
        {showEditor}
        {onCurrentItem}
      />
    {:else if active?.type === "board"}
      <BoardView
        items={filteredItems}
        {surfaces}
        {states}
        groupBy={active.group_by}
        sortBy={active.sort_by}
        {actionsLocked}
        {onRule}
        {onSkip}
        {onUndo}
        {onOpenEditor}
        {showEditor}
        {onCurrentItem}
      />
    {:else if active}
      <ListView
        items={filteredItems}
        {surfaces}
        {states}
        groupBy={active.group_by}
        sortBy={active.sort_by}
        {blind}
        {translated}
        {pageEpoch}
        {actionsLocked}
        {onRule}
        {onSkip}
        {onUndo}
        onBatch={(ids, value, note) => onBatch?.(ids, value, note)}
        onPromoteRelayed={(ids) => onPromoteRelayed?.(ids)}
        {onBatchNoteEdit}
        {onOpenEditor}
        {showEditor}
        {onCurrentItem}
      />
    {/if}
  </div>
  <div class={touch ? "rl-toolbar" : "v2-host-tabs"}>
    <TabBar
      {tabs}
      active={activeId as QueueGroupKey}
      onTab={(key) => (activeId = key)}
      onSearch={toggleTools}
      variant={touch ? "toolbar" : "rail"}
      {activeFilterCount}
      {toolsOpen}
    />
  </div>

  {#if toolsOpen && touch}
    <button type="button" class="rl-backdrop" aria-label="Close search and filters" tabindex="-1" onclick={closeTools}></button>
    <div
      class="rl-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Search and filters"
      tabindex="-1"
      bind:this={sheetEl}
    >
      <div class="rl-sheet-top">
        <h2 class="rl-sheet-title">Search and filters</h2>
        <button type="button" class="rl-sheet-close" aria-label="Close" onclick={closeTools}>
          <span aria-hidden="true">&times;</span>
        </button>
      </div>
      <div class="rl-sheet-body">
        <FilterPanel
          {blind}
          {facetOpts}
          {activeFilterCount}
          bind:searchQuery
          bind:deckFilter
          bind:surfaceFilter
          bind:adapterFilter
          bind:statusFilter
          bind:severityFilter
          bind:sourceFilter
          bind:clusterFilter
          bind:probeFilter
        />
      </div>
    </div>
  {:else if toolsOpen}
    <button type="button" class="rl-backdrop" aria-label="Close search and filters" tabindex="-1" onclick={closeTools}></button>
    <div
      class="v2-filter-panel"
      role="dialog"
      aria-modal="true"
      aria-label="Search and filters"
    >
      <FilterPanel
        {blind}
        {facetOpts}
        {activeFilterCount}
        bind:searchQuery
        bind:deckFilter
        bind:surfaceFilter
        bind:adapterFilter
        bind:statusFilter
        bind:severityFilter
        bind:sourceFilter
        bind:clusterFilter
        bind:probeFilter
      />
    </div>
  {/if}
</div>

<style>
  .v2-host {
    min-height: 100%;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--body);
  }

  .v2-host-wide {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }

  .v2-host-main {
    min-width: 0;
    padding: var(--space-5);
    padding-bottom: calc(var(--space-7) + 56px);
  }

  .v2-host-tabs {
    padding: var(--space-4) var(--space-5);
  }

  .v2-filter-panel {
    margin: 0 var(--space-5) var(--space-5);
    padding: var(--space-4);
    background: var(--surface);
    border: 1px solid var(--rule);
    border-radius: var(--radius-m);
  }
</style>
