<script lang="ts">
  import type { FeedTab } from "../types";

  interface Props {
    tabs: FeedTab[];
    active: string;
    onTab: (key: string) => void;
    /** Opens the search and filters. Without it there is no search button. */
    onSearch?: () => void;
    /** "toolbar" floats at the bottom of a phone; "rail" is stacked in the desktop rail. */
    variant: "toolbar" | "rail";
    /** The accessible name of the tab list. */
    label?: string;
    /** How many filters are set; shown on the search button so a shortened feed is explained. */
    activeFilterCount?: number;
    /** Whether the search and filters panel is open. */
    toolsOpen?: boolean;
  }

  let {
    tabs,
    active,
    onTab,
    onSearch,
    variant,
    label = "Sections",
    activeFilterCount = 0,
    toolsOpen = false,
  }: Props = $props();

  const searchLabel = $derived(
    activeFilterCount > 0 ? `Search and filters (${activeFilterCount} active)` : "Search and filters",
  );
</script>

<div class={`rl-tabbar rl-tabbar-${variant}`}>
  <nav class="rl-tabs" aria-label={label}>
    {#each tabs as t (t.key)}
      <button
        type="button"
        class="rl-tab"
        aria-pressed={active === t.key}
        onclick={() => onTab(t.key)}
      >
        <span class="rl-tab-label">{t.label}</span>
        {#if t.count != null}
          <span class="rl-tab-count">{t.count}</span>
        {/if}
      </button>
    {/each}
  </nav>
  {#if onSearch}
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
  {/if}
</div>
