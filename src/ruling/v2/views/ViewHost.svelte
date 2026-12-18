<script lang="ts">
  import TabBar from "../../components/TabBar.svelte";
  import type { QueueGroupKey } from "../../queue-groups";
  import type { ItemSurface } from "../surface";
  import type { PacketV2, RulingState } from "../types";
  import BoardView from "./BoardView.svelte";
  import ListView from "./ListView.svelte";
  import StackView from "./StackView.svelte";
  import { initialViewId, resolveViews, viewLabel } from "./view-model";

  interface Props {
    packet: PacketV2;
    surfaces: Map<string, ItemSurface>;
    states: Map<string, RulingState>;
    touch: boolean;
    onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void;
    onSkip: (itemId: string) => void;
    onUndo: () => void;
  }

  let { packet, surfaces, states, touch, onRule, onSkip, onUndo }: Props = $props();

  const views = $derived(resolveViews(packet, { touch }));
  let activeId = $state(initialViewId(packet, resolveViews(packet, { touch })));
  const active = $derived(views.find((view) => view.id === activeId) ?? views[0]);
  const tabs = $derived(
    views.map((view) => ({
      key: view.id as QueueGroupKey,
      tab: viewLabel(view),
      count: packet.items.length,
    })),
  );
  const blind = $derived(packet.epistemic_mode === "blind");

  $effect(() => {
    if (!views.some((view) => view.id === activeId)) {
      activeId = initialViewId(packet, views);
    }
  });
</script>

<div class={`v2-host rl-root ${touch ? "rl-narrow" : "v2-host-wide"}`}>
  <div class="v2-host-main">
    {#if active?.type === "stack"}
      <StackView
        items={packet.items}
        {surfaces}
        {states}
        sortBy={active.sort_by}
        {onRule}
        {onSkip}
        {onUndo}
      />
    {:else if active?.type === "board"}
      <BoardView
        items={packet.items}
        {surfaces}
        {states}
        groupBy={active.group_by}
        sortBy={active.sort_by}
        {onRule}
        {onSkip}
        {onUndo}
      />
    {:else if active}
      <ListView
        items={packet.items}
        {surfaces}
        {states}
        groupBy={active.group_by}
        sortBy={active.sort_by}
        {blind}
        {onRule}
        {onSkip}
        {onUndo}
      />
    {/if}
  </div>
  <div class={touch ? "rl-toolbar" : "v2-host-tabs"}>
    <TabBar
      {tabs}
      active={activeId as QueueGroupKey}
      onTab={(key) => (activeId = key)}
      onSearch={() => {}}
      variant={touch ? "toolbar" : "rail"}
    />
  </div>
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
</style>
