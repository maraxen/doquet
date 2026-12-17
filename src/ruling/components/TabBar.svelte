<script lang="ts">
  import type { QueueGroupKey } from "../queue-groups";

  interface Props {
    tabs: { key: QueueGroupKey; tab: string; count: number }[];
    active: QueueGroupKey;
    onTab: (key: QueueGroupKey) => void;
    onSearch: () => void;
    /** "toolbar" floats at the bottom of a phone; "rail" is stacked in the desktop rail. */
    variant: "toolbar" | "rail";
    /** How many filters are set; shown on the search button so a shortened queue is explained. */
    activeFilterCount?: number;
    /** Whether the search and filters panel is open. */
    toolsOpen?: boolean;
  }

  let { tabs, active, onTab, onSearch, variant, activeFilterCount = 0, toolsOpen = false }: Props =
    $props();

  const searchLabel = $derived(
    activeFilterCount > 0 ? `Search and filters (${activeFilterCount} active)` : "Search and filters",
  );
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
  <button
    type="button"
    class={`rl-search-btn rl-search-btn-${variant}`}
    aria-label={searchLabel}
    aria-expanded={toolsOpen}
    onclick={onSearch}
  >
    {#if variant === "toolbar"}
      <svg class="rl-search-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="6.5"></circle>
        <path d="M15.5 15.5L21 21"></path>
      </svg>
      {#if activeFilterCount > 0}
        <span class="rl-search-badge">{activeFilterCount}</span>
      {/if}
    {:else}
      <span>{searchLabel}</span>
    {/if}
  </button>
</div>
