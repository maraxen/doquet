<script lang="ts" generics="T extends { id: string }">
  // The one layout both workbenches share: on a phone, a feed under floating bottom tabs; on a
  // desktop, a rail, a feed and the open item. It owns no ruling logic and imports nothing from the
  // triage or blind modules, so the blind page can use it without pulling triage code in.
  import { onMount, tick, type Snippet } from "svelte";
  import {
    browserMatchMedia,
    currentItemId,
    cycleIndex,
    identityIndex,
    initialNarrow,
    watchNarrow,
  } from "../layout";
  import { TAB_ORDER, tabCounts, type QueueGroup, type QueueGroupKey } from "../queue-groups";
  import FeedCard from "./FeedCard.svelte";
  import TabBar from "./TabBar.svelte";

  interface Props {
    groups: QueueGroup<T>[];
    activeTab: QueueGroupKey;
    onTab: (key: QueueGroupKey) => void;
    selectedId: string | null;
    onSelect: (id: string) => void;
    /** Narrow only: show the full-screen open item instead of the feed. Wide always shows the detail. */
    open: boolean;
    onBack: () => void;
    title: string;
    progress: { done: number; total: number };
    /** Overrides the media-query detection; tests pass it. */
    narrow?: boolean;
    /** Blind pages: no identity rail and no source line. */
    blind?: boolean;
    /** The label an item's identity colour is taken from. Ignored when `blind`. */
    sourceOf?: (item: T) => string | null;
    /** The number in the "to rule" headline, when it differs from the tab's item count (previews cannot be ruled). */
    toRuleCount?: number;
    /** Whether the search and filters panel (wide) or sheet (narrow) is open. */
    toolsOpen?: boolean;
    /** How many filters are set, shown on the search button while the tools are closed. */
    activeFilterCount?: number;
    row: Snippet<[T, { current: boolean }]>;
    /** A control that sits beside a card's select button, never inside it (a checkbox, say). */
    rowAction?: Snippet<[T]>;
    /** The verdict controls on the current feed card; they render after the card's select button. */
    verdicts?: Snippet<[T]>;
    detail: Snippet;
    tools: Snippet;
    chrome: Snippet;
    banners?: Snippet;
    /** Content under the active tab's cards, inside the feed. */
    footer?: Snippet;
  }

  let {
    groups,
    activeTab,
    onTab,
    selectedId,
    onSelect,
    open,
    onBack,
    title,
    progress,
    narrow: narrowProp,
    blind = false,
    sourceOf,
    toRuleCount,
    toolsOpen = $bindable(false),
    activeFilterCount = 0,
    row,
    rowAction,
    verdicts: feedVerdicts,
    detail,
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

  const counts = $derived(tabCounts(groups));
  const tabs = $derived(TAB_ORDER.map((t) => ({ key: t.key, tab: t.tab, count: counts[t.key] })));
  const activeItems = $derived(groups.find((g) => g.key === activeTab)?.items ?? []);
  const curId = $derived(currentItemId(activeItems, selectedId));
  const curIndex = $derived(activeItems.findIndex((it) => it.id === curId));
  const activeCount = $derived(counts[activeTab]);

  const headline = $derived(
    activeTab === "open"
      ? `${toRuleCount ?? activeCount} to rule`
      : activeTab === "later"
        ? `${activeCount} for later`
        : `${activeCount} done`,
  );
  const emptyLine = $derived(
    activeTab === "open" ? "Nothing to rule." : activeTab === "later" ? "Nothing set aside." : "Nothing ruled yet.",
  );
  const percent = $derived(
    progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0,
  );

  function toggleTools(): void {
    toolsOpen = !toolsOpen;
  }
  function closeTools(): void {
    toolsOpen = false;
  }

  let sheetEl = $state<HTMLElement | null>(null);
  const sheetShown = $derived(isNarrow && toolsOpen);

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
    // The shortcuts dialog sits above the sheet: while it is open, its keys are not the sheet's.
    if (document.querySelector('[aria-labelledby="wb-shortcuts-title"]')) return;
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

{#snippet head()}
  <header class="rl-head">
    {#if isNarrow}
      <p class="rl-title-line">{title}</p>
    {/if}
    <h1 class="rl-headline">{headline}</h1>
    <div
      class="rl-progress"
      role="progressbar"
      aria-label="Progress"
      aria-valuemin="0"
      aria-valuemax={progress.total}
      aria-valuenow={progress.done}
    >
      <span class="rl-progress-fill" style:width={`${percent}%`}></span>
    </div>
    <p class="rl-progress-text">{progress.done} of {progress.total} done</p>
  </header>
{/snippet}

{#snippet feedList()}
  {#if activeItems.length === 0}
    <p class="rl-empty">{emptyLine}</p>
  {:else}
    <div class="rl-list wb-queue-groups">
      {#each activeItems as item, i (item.id)}
        {@const isCurrent = item.id === curId}
        {#snippet cardBody()}{@render row(item, { current: isCurrent })}{/snippet}
        {#snippet cardAction()}{@render rowAction?.(item)}{/snippet}
        {#snippet cardVerdicts()}{@render feedVerdicts?.(item)}{/snippet}
        {#snippet cardOpen()}
          <button type="button" class="wb-btn rl-open-btn" onclick={() => onSelect(item.id)}>Open</button>
        {/snippet}
        <FeedCard
          {item}
          current={isCurrent}
          {blind}
          identity={!blind && sourceOf ? `var(--identity-${identityIndex(sourceOf(item) ?? "")})` : null}
          index={i}
          onSelect={() => onSelect(item.id)}
          body={cardBody}
          action={rowAction && !isNarrow ? cardAction : undefined}
          verdicts={feedVerdicts && item.id === selectedId ? cardVerdicts : isCurrent && feedVerdicts ? cardOpen : undefined}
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
          <span class="rl-open-pos">{curIndex >= 0 ? curIndex + 1 : 0} of {activeCount}</span>
        </div>
        <div class="rl-detail">{@render detail()}</div>
      </div>
    {:else}
      {@render head()}
      {@render banners?.()}
      <section class="rl-feed" aria-label="Queue">
        {@render feedList()}
      </section>
    {/if}

    <div class="rl-toolbar">
      <TabBar {tabs} active={activeTab} {onTab} onSearch={toggleTools} variant="toolbar" {activeFilterCount} {toolsOpen} />
    </div>

    {#if toolsOpen}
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
          {@render tools()}
          <div class="rl-sheet-chrome">{@render chrome()}</div>
        </div>
      </div>
    {/if}
  </div>
{:else}
  <div class="rl-root rl-wide">
    <aside class="rl-rail">
      <p class="rl-rail-title">{title}</p>
      <TabBar {tabs} active={activeTab} {onTab} onSearch={toggleTools} variant="rail" {activeFilterCount} {toolsOpen} />
      {#if toolsOpen}
        <div class="rl-rail-tools">{@render tools()}</div>
      {/if}
      <div class="rl-rail-chrome">{@render chrome()}</div>
    </aside>
    <section class="rl-feed" aria-label="Queue">
      {@render head()}
      {@render banners?.()}
      {@render feedList()}
    </section>
    <div class="rl-detail">{@render detail()}</div>
  </div>
{/if}
