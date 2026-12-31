<script lang="ts">
  import FeedHost from "../../../ui/components/FeedHost.svelte";
  import type { TabsAt } from "../../../ui/layout";
  import { facetOptionsOf, filterPacketItems, type FilterQuery } from "../item-adapt";
  import type { ItemSurface } from "../surface";
  import type { ItemV2, PacketV2, RulingState } from "../types";
  import BoardView from "./BoardView.svelte";
  import FilterPanel from "./FilterPanel.svelte";
  import ListView from "./ListView.svelte";
  import StackView from "./StackView.svelte";
  import { initialViewId, resolveViews, viewLabel } from "./view-model";
  import { shortcutsDialogOpen } from "./view-keys";

  interface Props {
    packet: PacketV2;
    surfaces: Map<string, ItemSurface>;
    states: Map<string, RulingState>;
    touch: boolean;
    /** Where the tabs sit. Follows the width; "bottom" when the caller does not say. */
    tabsAt?: TabsAt;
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
    tabsAt = "bottom",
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
      key: view.id,
      label: viewLabel(view),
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
</script>

<FeedHost
  class="v2-host"
  {tabs}
  activeTab={activeId}
  onTab={(key) => (activeId = key)}
  narrow={touch}
  {tabsAt}
  tabsLabel="Ruling sections"
  bind:toolsOpen
  {activeFilterCount}
  keysPaused={shortcutsDialogOpen}
>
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
  {#snippet tools()}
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
  {/snippet}
</FeedHost>

