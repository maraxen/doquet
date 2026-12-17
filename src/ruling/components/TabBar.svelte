<script lang="ts">
  import type { QueueGroupKey } from "../queue-groups";

  interface Props {
    tabs: { key: QueueGroupKey; tab: string; count: number }[];
    active: QueueGroupKey;
    onTab: (key: QueueGroupKey) => void;
    onSearch: () => void;
    /** "toolbar" floats at the bottom of a phone; "rail" is stacked in the desktop rail. */
    variant: "toolbar" | "rail";
  }

  let { tabs, active, onTab, onSearch, variant }: Props = $props();
</script>

<div class={`rl-tabbar rl-tabbar-${variant}`}>
  <nav class="rl-tabs" aria-label="Ruling sections">
    {#each tabs as t (t.key)}
      <button
        type="button"
        class="rl-tab"
        aria-pressed={active === t.key}
        onclick={() => onTab(t.key)}
      >
        <span class="rl-tab-label">{t.tab}</span>
        <span class="rl-tab-count">{t.count}</span>
      </button>
    {/each}
  </nav>
  <button type="button" class="rl-tab rl-search-btn" aria-label="Search and filters" onclick={onSearch}>
    {#if variant === "toolbar"}
      <span aria-hidden="true">&#9906;</span>
    {:else}
      <span aria-hidden="true">Search and filters</span>
    {/if}
  </button>
</div>
