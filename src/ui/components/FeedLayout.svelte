<script lang="ts" generics="T extends { id: string }">
  // The card and feed layout: on a phone, a feed under floating bottom tabs; on a desktop, a rail,
  // a feed and the open item. It knows nothing about what the items are. Counts, headlines and
  // progress are up to the page: tabs show a count only when given one, and the head is a snippet.
  import { onMount, tick, type Snippet } from "svelte";
  import type { FeedTab } from "../types";
  import {
    browserMatchMedia,
    currentItemId,
    cycleIndex,
    identityIndex,
    initialNarrow,
    watchNarrow,
  } from "../layout";
  import FeedCard from "./FeedCard.svelte";
  import TabBar from "./TabBar.svelte";

  interface Props {
    /** The active tab's items, in display order. */
    items: T[];
    tabs: FeedTab[];
    activeTab: string;
    onTab: (key: string) => void;
    selectedId: string | null;
    onSelect: (id: string) => void;
    /** Narrow only: show the full-screen open item instead of the feed. Wide always shows the detail. */
    open: boolean;
    onBack: () => void;
    title: string;
    /** Overrides the media-query detection; tests pass it. */
    narrow?: boolean;
    /** The label an item's identity colour is taken from; null or absent for no colour rail. */
    identityOf?: (item: T) => string | null;
    /** The accessible name of the tab list. */
    tabsLabel?: string;
    /** The accessible name of the feed. */
    feedLabel?: string;
    /** The line shown when the active tab has no items. */
    emptyLine?: string;
    /** Narrow open item: show "n of N" beside the back button. */
    position?: boolean;
    /** Whether the search and filters panel (wide) or sheet (narrow) is open. */
    toolsOpen?: boolean;
    /** How many filters are set, shown on the search button while the tools are closed. */
    activeFilterCount?: number;
    /** While true, the open sheet leaves the keyboard alone (another dialog sits above it). */
    keysPaused?: () => boolean;
    /** Extra classes for each card's select button. */
    cardButtonClass?: string;
    /** Extra classes for the list of cards. */
    listClass?: string;
    row: Snippet<[T, { current: boolean }]>;
    /** A control that sits beside a card's select button, never inside it (a checkbox, say). Wide only. */
    rowAction?: Snippet<[T]>;
    /** Shown under the current card's select button. */
    choices?: Snippet<[T]>;
    detail: Snippet;
    /** The head of the feed. Without it, the title is the heading. */
    head?: Snippet<[{ narrow: boolean }]>;
    /** Search and filters. Without it there is no search button. */
    tools?: Snippet;
    /** Page controls under the tabs (rail) or in the sheet (phone). */
    chrome?: Snippet;
    banners?: Snippet;
    /** Content under the active tab's cards, inside the feed. */
    footer?: Snippet;
  }

  let {
    items,
    tabs,
    activeTab,
    onTab,
    selectedId,
    onSelect,
    open,
    onBack,
    title,
    narrow: narrowProp,
    identityOf,
    tabsLabel = "Sections",
    feedLabel = "Feed",
    emptyLine = "Nothing here.",
    position = false,
    toolsOpen = $bindable(false),
    activeFilterCount = 0,
    keysPaused,
    cardButtonClass = "",
    listClass = "",
    row,
    rowAction,
    choices,
    detail,
    head,
    tools,
    chrome,
    banners,
    footer,
  }: Props = $props();

  let detected = $state(initialNarrow(browserMatchMedia()));
  const isNarrow = $derived(narrowProp ?? detected);

  onMount(() => {
    if (narrowProp !== undefined) return;
    detected = initialNarrow(browserMatchMedia());
    return watchNarrow((v) => (detected = v));
  });

  const curId = $derived(currentItemId(items, selectedId));
  const curIndex = $derived(items.findIndex((it) => it.id === curId));

  function toggleTools(): void {
    toolsOpen = !toolsOpen;
  }
  function closeTools(): void {
    toolsOpen = false;
  }
  const onSearch = $derived(tools ? toggleTools : undefined);

  let sheetEl = $state<HTMLElement | null>(null);
  const sheetShown = $derived(isNarrow && toolsOpen && !!tools);

  // Focus the sheet when it opens (unless something inside already took focus) and give focus back
  // to the control that opened it when it closes.
  $effect(() => {
    if (!sheetShown) return;
    void tick().then(() => {
      if (sheetEl && !sheetEl.contains(document.activeElement)) sheetEl.focus();
    });
    // The search button is the control that opened the sheet (some browsers do not focus a
    // button on click, so it is looked up rather than remembered).
    return () => document.querySelector<HTMLElement>(".rl-toolbar .rl-search-btn")?.focus();
  });

  const FOCUSABLE =
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])';

  function onWindowKeydown(ev: KeyboardEvent): void {
    if (!sheetShown) return;
    if (keysPaused?.()) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      closeTools();
    } else if (ev.key === "Tab" && sheetEl) {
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

{#snippet headArea()}
  {#if head}
    {@render head({ narrow: isNarrow })}
  {:else}
    <header class="rl-head">
      <h1 class="rl-headline">{title}</h1>
    </header>
  {/if}
{/snippet}

{#snippet feedList()}
  {#if items.length === 0}
    <p class="rl-empty">{emptyLine}</p>
  {:else}
    <div class={`rl-list ${listClass}`.trim()}>
      {#each items as item, i (item.id)}
        {@const isCurrent = item.id === curId}
        {@const source = identityOf?.(item) ?? null}
        {#snippet cardBody()}{@render row(item, { current: isCurrent })}{/snippet}
        {#snippet cardAction()}{@render rowAction?.(item)}{/snippet}
        {#snippet cardChoices()}{@render choices?.(item)}{/snippet}
        <FeedCard
          current={isCurrent}
          identity={source !== null ? `var(--identity-${identityIndex(source)})` : null}
          index={i}
          onSelect={() => onSelect(item.id)}
          body={cardBody}
          action={rowAction && !isNarrow ? cardAction : undefined}
          choices={choices ? cardChoices : undefined}
          buttonClass={cardButtonClass}
        />
      {/each}
    </div>
  {/if}
  {@render footer?.()}
{/snippet}

{#if isNarrow}
  <div class="rl-root rl-narrow">
    {#if open}
      <div class="rl-open">
        <div class="rl-open-top">
          <button type="button" class="rl-back" aria-label="Back to the feed" onclick={onBack}>
            <span aria-hidden="true">&larr;</span>
          </button>
          {#if position}
            <span class="rl-open-pos">{curIndex >= 0 ? curIndex + 1 : 0} of {items.length}</span>
          {/if}
        </div>
        <div class="rl-detail">{@render detail()}</div>
      </div>
    {:else}
      {@render headArea()}
      {@render banners?.()}
      <section class="rl-feed" aria-label={feedLabel}>
        {@render feedList()}
      </section>
    {/if}

    <div class="rl-toolbar">
      <TabBar {tabs} active={activeTab} {onTab} {onSearch} variant="toolbar" label={tabsLabel} {activeFilterCount} {toolsOpen} />
    </div>

    {#if sheetShown}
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
          {#if chrome}
            <div class="rl-sheet-chrome">{@render chrome()}</div>
          {/if}
        </div>
      </div>
    {/if}
  </div>
{:else}
  <div class="rl-root rl-wide">
    <aside class="rl-rail">
      <p class="rl-rail-title">{title}</p>
      <TabBar {tabs} active={activeTab} {onTab} {onSearch} variant="rail" label={tabsLabel} {activeFilterCount} {toolsOpen} />
      {#if toolsOpen && tools}
        <div class="rl-rail-tools">{@render tools()}</div>
      {/if}
      {#if chrome}
        <div class="rl-rail-chrome">{@render chrome()}</div>
      {/if}
    </aside>
    <section class="rl-feed" aria-label={feedLabel}>
      {@render headArea()}
      {@render banners?.()}
      {@render feedList()}
    </section>
    <div class="rl-detail">{@render detail()}</div>
  </div>
{/if}
