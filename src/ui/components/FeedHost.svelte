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
    tabsAt: placement,
    tabsLabel = "Sections",
    toolsOpen = $bindable(false),
    activeFilterCount = 0,
    keysPaused,
    class: extra = "",
    children,
    tools,
  }: Props = $props();

  const tabsAt = $derived<TabsAt>(placement ?? "bottom");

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

  // Focus across an open, a close and a change of layout. A placement change removes and rebuilds the
  // panel and the tab bar, which takes focus with them, and the DOM no longer says where it was. So:
  //  - `inPanel`: focus was last inside the panel; `panelField`: which field there (by tag and place).
  //  - `returnTo`: where focus goes back when the panel closes. Set when the panel opens, to what had
  //    focus then. While the panel is open and not modal, a field outside it that takes focus replaces
  //    it. While modal, nothing outside the sheet is a place to return to, so it is not updated. A side
  //    panel that becomes a modal sheet keeps the field that had focus outside it at that moment.
  //  - `lastOutside`: the last element outside the panel that had focus, only so that a tab or the search
  //    button a placement change rebuilt can be found again. Cleared when focus leaves to nothing.
  // A remembered element keeps its place in the tab bar (a tab by index, the search button), because a
  // tab carries no key in the DOM. The backdrop and anything inside another dialog are never remembered.
  type Anchor = { kind: "tab" | "search"; index: number };
  type Remembered = { el: HTMLElement; anchor: Anchor | null };
  let inPanel = false;
  let panelField: { tag: string; index: number } | null = null;
  let returnTo: Remembered | null = null;
  let lastOutside: Remembered | null = null;
  let wasShown = false;

  function isCandidate(el: HTMLElement): boolean {
    return !el.closest(".rl-backdrop") && !el.closest('[role="dialog"]');
  }

  function anchorOf(el: HTMLElement): Anchor | null {
    const bar = el.closest(".rl-tabbar");
    if (!bar) return null;
    if (el.classList.contains("rl-search-btn")) return { kind: "search", index: 0 };
    if (el.classList.contains("rl-tab")) return { kind: "tab", index: [...bar.querySelectorAll(".rl-tab")].indexOf(el) };
    return null;
  }

  function remember(el: HTMLElement): Remembered {
    return { el, anchor: anchorOf(el) };
  }

  // The tab or search button in the tab bar now, at the place the remembered one had.
  function twinOf(anchor: Anchor): HTMLElement | null {
    const bar = hostEl?.querySelector(".rl-tabbar");
    if (!bar) return null;
    if (anchor.kind === "search") return bar.querySelector<HTMLElement>(".rl-search-btn");
    return bar.querySelectorAll<HTMLElement>(".rl-tab")[anchor.index] ?? null;
  }

  // In the document, not hidden and not inside an inert or hidden ancestor: a place focus can go to.
  function usable(el: HTMLElement | null): el is HTMLElement {
    if (!el || !el.isConnected || el.closest("[hidden], [inert]")) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  }

  function noteFocus(ev: FocusEvent): void {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (sheetEl && sheetEl.contains(target)) {
      inPanel = true;
      const same = [...sheetEl.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tagName === target.tagName);
      const index = same.indexOf(target);
      panelField = index >= 0 ? { tag: target.tagName, index } : null;
      return;
    }
    inPanel = false;
    if (!isCandidate(target)) return;
    const here = remember(target);
    lastOutside = here;
    if (shown && !narrow) returnTo = here;
  }

  // Focus left for nothing (a click on empty space): nothing remembered is a place to come back to. A
  // browser can also report that a focused element is leaving because it was removed, so only clear it
  // when the element is still in the document, and focus is still lost, a tick later.
  function noteBlur(ev: FocusEvent): void {
    const el = ev.target as HTMLElement | null;
    if (ev.relatedTarget !== null || !el) return;
    void tick().then(() => {
      if (!el.isConnected || !lostFocus()) return;
      if (lastOutside?.el === el) lastOutside = null;
      if (returnTo?.el === el) returnTo = null;
    });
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

  // A dialog that closes with the panel gives focus back in its own effect, a tick after its close.
  // Three ticks let that, and anything else queued by the close, finish before focus is checked.
  async function settled(): Promise<void> {
    await tick();
    await tick();
    await tick();
  }

  // Give focus back without scrolling: the reviewer may have scrolled on since, and a sticky bar is in
  // view anyway.
  function giveBack(candidates: (HTMLElement | null)[]): void {
    candidates.find(usable)?.focus({ preventScroll: true });
  }

  function inView(el: HTMLElement): boolean {
    const box = el.getBoundingClientRect();
    return box.bottom >= 0 && box.top <= window.innerHeight;
  }

  function searchButton(): HTMLElement | null {
    return hostEl?.querySelector<HTMLElement>(".rl-search-btn") ?? null;
  }

  // The one effect that owns focus for the search panel:
  //  - it opens: the panel takes focus, unless something inside already has it;
  //  - the placement changes under an open panel: a modal sheet takes focus, and the side panel takes
  //    it back only if it had lost it (a field outside it keeps focus);
  //  - it closes: if focus is lost, it goes to `returnTo`, else its rebuilt twin, else the search button;
  //  - the placement changes with no panel open: a tab or the search button it rebuilt gets focus back.
  $effect(() => {
    void narrow;
    void tabsAt;
    const open = shown;
    const opened = open && !wasShown;
    const closed = !open && wasShown;
    wasShown = open;
    if (opened) {
      const had = document.activeElement as HTMLElement | null;
      returnTo = had && had !== document.body && isCandidate(had) ? remember(had) : null;
    }
    if (closed) {
      const rt = returnTo;
      returnTo = null;
      lastOutside = null;
      void settled().then(() => {
        if (!lostFocus()) return;
        // Not to something scrolled out of view: Enter on an answer button there would save an answer
        // that nobody sees.
        giveBack([rt && inView(rt.el) ? rt.el : null, rt?.anchor ? twinOf(rt.anchor) : null, searchButton()]);
      });
      return;
    }
    void tick().then(() => {
      const el = sheetEl;
      if (open && el && focusOnOpen) {
        const now = document.activeElement as HTMLElement | null;
        if (opened) {
          if (!el.contains(now)) takePanelFocus(el);
          return;
        }
        if (narrow ? !el.contains(now) : lostFocus() && inPanel) {
          // Side to modal: the field that had focus outside the panel is the place to return to.
          if (narrow && now && now !== document.body && !lostFocus() && isCandidate(now) && !el.contains(now)) {
            returnTo = remember(now);
          }
          takePanelFocus(el);
          return;
        }
      }
      if (!lostFocus()) return;
      // The wide panel under the content takes no focus itself, so a sheet that turns into it leaves
      // focus at the search button. Only without a placement: a page that sets one changes it right
      // after `narrow`, and the panel in the side column then takes focus back.
      if (open && !narrow && inPanel && placement === undefined) {
        giveBack([searchButton()]);
        return;
      }
      // Keep `lastOutside` when this step rebuilt nothing: the next step of the same resize may.
      const last = lastOutside;
      if (last && !last.el.isConnected && last.anchor) giveBack([twinOf(last.anchor)]);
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

<svelte:window onkeydown={onWindowKeydown} onfocusin={noteFocus} onfocusout={noteBlur} />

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
