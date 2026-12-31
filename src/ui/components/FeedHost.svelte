<script lang="ts">
  // The page frame around a feed or a stack of cards: the content and the tabs. Without `tabsAt`
  // the tabs come after the content: on a phone they float at the bottom with a search button, and
  // wider they sit under the content. With `tabsAt` they can also come first: "top" is a sticky bar
  // above the content, "side" a sticky column on the left. Search opens as a bottom sheet when
  // `narrow` is set, and as a panel in the column (or under the content) when it is not. The content
  // is never rebuilt when `tabsAt` changes. It knows nothing about what the cards are. A tab shows a
  // count only when it is given one, and with no `tools` snippet there is no search button.
  import { tick, type Snippet } from "svelte";
  import type { FeedTab } from "../types";
  import { cycleIndex, type TabsAt } from "../layout";
  import TabBar from "./TabBar.svelte";

  interface Props {
    tabs: FeedTab[];
    activeTab: string;
    onTab: (key: string) => void;
    /** Phone layout: floating tabs and a bottom sheet. */
    narrow: boolean;
    /** Where the tabs sit: "bottom" (the default, after the content), a "top" bar or a "side" column. */
    tabsAt?: TabsAt;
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
    tabsAt = "bottom",
    tabsLabel = "Sections",
    toolsOpen = $bindable(false),
    activeFilterCount = 0,
    keysPaused,
    class: extra = "",
    children,
    tools,
  }: Props = $props();

  let sheetEl = $state<HTMLElement | null>(null);
  let hostEl = $state<HTMLElement | null>(null);
  const shown = $derived(toolsOpen && !!tools);
  // The side panel is not modal, but like the sheet it takes focus when it opens. Only the modal
  // sheet (narrow) takes focus when the placement changes under it.
  const focusOnOpen = $derived(narrow || tabsAt === "side");

  function toggleTools(): void {
    toolsOpen = !toolsOpen;
  }
  function closeTools(): void {
    toolsOpen = false;
  }

  const FOCUSABLE =
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])';

  // Where focus is, kept as plain state. A change of placement removes and rebuilds the panel and the
  // tab bar, which takes focus with them, and the DOM no longer says where it was. So:
  //  - `inPanel`: focus was last inside the panel; `panelField`: which field there (by tag and place).
  //  - `outside`: the last focused element outside the panel (the search button, a tab, a note).
  let inPanel = false;
  let panelField: { tag: string; index: number } | null = null;
  let outside: HTMLElement | null = null;
  let wasShown = false;

  function noteFocus(ev: FocusEvent): void {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (sheetEl && sheetEl.contains(target)) {
      inPanel = true;
      const same = [...sheetEl.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tagName === target.tagName);
      const index = same.indexOf(target);
      panelField = index >= 0 ? { tag: target.tagName, index } : null;
    } else {
      inPanel = false;
      outside = target;
    }
  }

  function lostFocus(): boolean {
    const now = document.activeElement;
    return !now || now === document.body || !now.isConnected;
  }

  // The panel's own field that had focus, else the panel itself.
  function takePanelFocus(el: HTMLElement): void {
    const kept = inPanel ? panelField : null;
    const same = kept ? [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.tagName === kept.tag) : [];
    (same[kept ? kept.index : -1] ?? el).focus();
  }

  // The control of the frame that a placement change rebuilt: by its aria-label when it has one (the
  // search button has the same label in the bar, where it shows text, and the toolbar, where it does
  // not), else by its text (a tab).
  function rebuiltControl(lost: HTMLElement): HTMLElement | null {
    const label = lost.getAttribute("aria-label");
    const text = lost.textContent?.trim() ?? "";
    const found = [...(hostEl?.querySelectorAll<HTMLElement>("button") ?? [])];
    return (
      found.find(
        (el) =>
          el.tagName === lost.tagName &&
          (label !== null
            ? el.getAttribute("aria-label") === label
            : el.getAttribute("aria-label") === null && (el.textContent?.trim() ?? "") === text),
      ) ?? null
    );
  }

  // The one effect that owns focus for the search panel:
  //  - it opens: the panel takes focus, unless something inside already has it;
  //  - the placement changes under an open panel: a modal sheet takes focus, and the side panel takes
  //    it back only if it had lost it (a field outside it keeps focus);
  //  - it closes: focus goes back to what had it, if the panel took it with it;
  //  - the placement changes with no panel open: a tab or the search button it rebuilt gets focus back.
  $effect(() => {
    void narrow;
    void tabsAt;
    const open = shown;
    const opened = open && !wasShown;
    const closed = !open && wasShown;
    wasShown = open;
    if (closed) {
      const returnTo = inPanel ? outside : null;
      inPanel = false;
      panelField = null;
      void tick().then(() => {
        if (returnTo?.isConnected && lostFocus()) returnTo.focus();
      });
      return;
    }
    void tick().then(() => {
      const el = sheetEl;
      if (open && el && focusOnOpen) {
        const now = document.activeElement;
        if (opened) {
          if (!el.contains(now)) takePanelFocus(el);
          return;
        }
        if (narrow ? !el.contains(now) : lostFocus() && inPanel) {
          takePanelFocus(el);
          return;
        }
      }
      if (outside && !outside.isConnected && lostFocus()) rebuiltControl(outside)?.focus();
    });
  });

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

  const placementClass = $derived(tabsAt === "top" ? " rl-host-top" : tabsAt === "side" ? " rl-host-side" : "");
  const barClass = $derived(
    tabsAt === "top" ? "rl-host-bar" : tabsAt === "side" || !narrow ? "rl-host-tabs" : "rl-toolbar",
  );
  const variant = $derived(tabsAt === "top" ? "bar" : tabsAt === "side" || !narrow ? "rail" : "toolbar");
</script>

<svelte:window onkeydown={onWindowKeydown} onfocusin={noteFocus} />

{#snippet tabsBlock()}
  <div class={barClass}>
    <TabBar
      {tabs}
      active={activeTab}
      {onTab}
      onSearch={tools ? toggleTools : undefined}
      {variant}
      label={tabsLabel}
      {activeFilterCount}
      {toolsOpen}
    />
    {#if shown && tabsAt === "side" && !narrow}
      <div class="rl-host-panel" role="dialog" aria-label="Search and filters" tabindex="-1" bind:this={sheetEl}>
        {@render tools?.()}
      </div>
    {/if}
  </div>
{/snippet}

<div
  class={`${extra} rl-host rl-root ${narrow ? "rl-narrow" : "rl-host-wide"}${placementClass}`.trim()}
  bind:this={hostEl}
>
  {#if tabsAt !== "bottom"}
    {@render tabsBlock()}
  {/if}
  <div class="rl-host-main">
    {@render children()}
  </div>
  {#if tabsAt === "bottom"}
    {@render tabsBlock()}
  {/if}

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
  {:else if shown && tabsAt !== "side"}
    <button type="button" class="rl-backdrop" aria-label="Close search and filters" tabindex="-1" onclick={closeTools}></button>
    <div class="rl-host-panel" role="dialog" aria-modal="true" aria-label="Search and filters">
      {@render tools?.()}
    </div>
  {/if}
</div>
