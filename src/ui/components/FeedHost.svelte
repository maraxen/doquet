<script lang="ts">
  // The page frame around a feed or a stack of cards: the content, then the tabs. On a phone the
  // tabs float at the bottom with a search button, and search opens as a bottom sheet; on a wider
  // screen the tabs sit under the content and search opens as a panel. It knows nothing about what
  // the cards are. A tab shows a count only when it is given one, and with no `tools` snippet
  // there is no search button.
  import { tick, type Snippet } from "svelte";
  import type { FeedTab } from "../types";
  import { cycleIndex } from "../layout";
  import TabBar from "./TabBar.svelte";

  interface Props {
    tabs: FeedTab[];
    activeTab: string;
    onTab: (key: string) => void;
    /** Phone layout: floating tabs and a bottom sheet. */
    narrow: boolean;
    /** The accessible name of the tab list. */
    tabsLabel?: string;
    /** Whether the search and filters are open. */
    toolsOpen?: boolean;
    /** How many filters are set, shown on the search button. */
    activeFilterCount?: number;
    /** While true, the open sheet leaves the keyboard alone (another dialog sits above it). */
    keysPaused?: () => boolean;
    /** Extra classes for the frame. */
    class?: string;
    children: Snippet;
    /** Search and filters. Without it there is no search button. */
    tools?: Snippet;
  }

  let {
    tabs,
    activeTab,
    onTab,
    narrow,
    tabsLabel = "Sections",
    toolsOpen = $bindable(false),
    activeFilterCount = 0,
    keysPaused,
    class: extra = "",
    children,
    tools,
  }: Props = $props();

  let sheetEl = $state<HTMLElement | null>(null);
  const shown = $derived(toolsOpen && !!tools);

  function toggleTools(): void {
    toolsOpen = !toolsOpen;
  }
  function closeTools(): void {
    toolsOpen = false;
  }

  // Focus the sheet when it opens, unless something inside already took focus. When it closes, give
  // focus back to what had it before, unless something else has taken it since.
  $effect(() => {
    if (!(shown && narrow)) return;
    const opener = document.activeElement as HTMLElement | null;
    void tick().then(() => {
      if (sheetEl && !sheetEl.contains(document.activeElement)) sheetEl.focus();
    });
    return () => {
      void tick().then(() => {
        const now = document.activeElement;
        const lost = !now || now === document.body || !now.isConnected;
        if (lost && opener?.isConnected) opener.focus();
      });
    };
  });

  const FOCUSABLE =
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])';

  function onWindowKeydown(ev: KeyboardEvent): void {
    if (!shown) return;
    if (keysPaused?.()) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      closeTools();
    } else if (narrow && ev.key === "Tab" && sheetEl) {
      // The sheet is modal: Tab and Shift+Tab cycle inside it.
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

<div class={`${extra} rl-host rl-root ${narrow ? "rl-narrow" : "rl-host-wide"}`.trim()}>
  <div class="rl-host-main">
    {@render children()}
  </div>
  <div class={narrow ? "rl-toolbar" : "rl-host-tabs"}>
    <TabBar
      {tabs}
      active={activeTab}
      {onTab}
      onSearch={tools ? toggleTools : undefined}
      variant={narrow ? "toolbar" : "rail"}
      label={tabsLabel}
      {activeFilterCount}
      {toolsOpen}
    />
  </div>

  {#if shown && narrow}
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
        {@render tools?.()}
      </div>
    </div>
  {:else if shown}
    <button type="button" class="rl-backdrop" aria-label="Close search and filters" tabindex="-1" onclick={closeTools}></button>
    <div class="rl-host-panel" role="dialog" aria-modal="true" aria-label="Search and filters">
      {@render tools?.()}
    </div>
  {/if}
</div>
