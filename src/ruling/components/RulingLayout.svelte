<script lang="ts" generics="T extends { id: string }">
  // The ruling page's layout: the shared card and feed layout (../../ui) with the ruling tabs, their
  // counts, the "to rule" headline and the progress bar. It owns no ruling logic and imports nothing
  // from the triage or blind modules, so the blind page can use it without pulling triage code in.
  import type { Snippet } from "svelte";
  import FeedLayout from "../../ui/components/FeedLayout.svelte";
  import { TAB_ORDER, tabCounts, type QueueGroup, type QueueGroupKey } from "../queue-groups";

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
    narrow,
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

  const counts = $derived(tabCounts(groups));
  const tabs = $derived(TAB_ORDER.map((t) => ({ key: t.key, label: t.tab, count: counts[t.key] })));
  const activeItems = $derived(groups.find((g) => g.key === activeTab)?.items ?? []);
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

  // The shortcuts dialog sits above the sheet: while it is open, its keys are not the sheet's.
  const shortcutsOpen = (): boolean =>
    typeof document !== "undefined" && document.querySelector('[aria-labelledby="wb-shortcuts-title"]') !== null;
</script>

{#snippet head({ narrow: isNarrow }: { narrow: boolean })}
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

{#snippet choices(item: T)}
  {#if item.id === selectedId}
    {@render feedVerdicts?.(item)}
  {:else}
    <button type="button" class="wb-btn rl-open-btn" onclick={() => onSelect(item.id)}>Open</button>
  {/if}
{/snippet}

<FeedLayout
  items={activeItems}
  {tabs}
  {activeTab}
  onTab={(key) => onTab(key as QueueGroupKey)}
  {selectedId}
  {onSelect}
  {open}
  {onBack}
  {title}
  {narrow}
  identityOf={!blind && sourceOf ? (item: T) => sourceOf(item) ?? "" : undefined}
  tabsLabel="Ruling sections"
  feedLabel="Queue"
  {emptyLine}
  position
  bind:toolsOpen
  {activeFilterCount}
  keysPaused={shortcutsOpen}
  cardButtonClass="wb-queue-item-btn"
  listClass="wb-queue-groups"
  {row}
  {rowAction}
  choices={feedVerdicts ? choices : undefined}
  {detail}
  {head}
  {tools}
  {chrome}
  {banners}
  {footer}
/>
