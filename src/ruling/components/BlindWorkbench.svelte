<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import {
    collectBlindFacetOptions,
    filterBlindItems,
    getBlindAnswerStatus,
    getBlindDeck,
    getBlindSurface,
  } from "../blind-filter";
  import { choicesFor, chosenLabel, chosenValue } from "../choices";
  import { primaryOf, ruleIfSelected } from "../verdicts";
  import { createRulingChannelForRuntime } from "../channel-factory";
  import { dialogClosesOn } from "../dialog-focus";
  import {
    hasSavedAnswer,
    isFirstSavedAnswerReport,
    savedEntryIsFine,
  } from "../draft-state";
  import { enterSavesTags, isRegionControl } from "../enter-key";
  import { canDownloadLabels } from "../labels-download";
  import {
    browserMatchMedia,
    canRuleByKey,
    initialNarrow,
    keyAllowedWithoutItem,
    nextInTab,
    sheetBlocksKeys,
    watchNarrow,
  } from "../layout";
  import {
    groupQueue,
    needsSelectionSync,
    nextOpenId,
    type QueueGroup,
    type QueueGroupKey,
  } from "../queue-groups";
  import { severityForKey } from "../severity-keys";
  import type {
    AnswerStatus,
    AnyRulingItem,
    BlindRulingItem,
    ChannelStatus,
    RulingChannel,
    RulingPacket,
    SavedAnswerEntry,
    WorkbenchSnapshot,
  } from "../types";
  import ImageViewer from "./ImageViewer.svelte";
  import KeyboardLegend from "./KeyboardLegend.svelte";
  import ProseDiffEditor from "./ProseDiffEditor.svelte";
  import RulingLayout from "./RulingLayout.svelte";
  import SheetOnlyList from "./SheetOnlyList.svelte";
  import VerdictGroup from "./VerdictGroup.svelte";

  interface Props {
    initialPacket?: RulingPacket | null;
    initialSnapshot?: WorkbenchSnapshot | null;
    channelFactory?: () => RulingChannel;
    /** Overrides the screen-width detection of the phone layout. */
    narrow?: boolean;
    /** The tab shown first. */
    initialTab?: QueueGroupKey;
  }

  let {
    initialPacket = null,
    initialSnapshot = null,
    channelFactory,
    narrow: narrowProp,
    initialTab = "open",
  }: Props = $props();

  /**
   * The packet arrives already projected through `assertBlindSafePacket` (RulingShell, or the
   * channel's own sanitising step); the workbench no longer runs the gate while initialising.
   */
  function buildInitialSnap(): WorkbenchSnapshot | null {
    if (initialSnapshot) {
      return initialSnapshot;
    }
    if (initialPacket && initialPacket.shell_mode !== "runtime") {
      return {
        packet_v: initialPacket.packet_v ?? 2,
        packet_id: initialPacket.packet_id,
        epistemic_mode: "blind",
        read_only: Boolean(initialPacket.read_only),
        total_open_count: initialPacket.total_open_count ?? initialPacket.items.length,
        remaining_count: initialPacket.remaining_count ?? 0,
        items: initialPacket.items,
        revs: initialPacket.revs ?? {},
        answers: initialPacket.answers ?? {},
        packet: initialPacket,
      };
    }
    return null;
  }

  const initSnap = untrack(() => buildInitialSnap());

  let channel = $state<RulingChannel | null>(null);
  let snapshot = $state<WorkbenchSnapshot | null>(initSnap);
  let status = $state<ChannelStatus>(initSnap ? "connecting" : "connecting");
  let canRule = $state(false);
  let accessNote = $state("");
  let lastError = $state<string | null>(null);
  let conflictCount = $state(0);

  let searchQuery = $state("");
  let deckFilter = $state("");
  let surfaceFilter = $state("");
  let adapterFilter = $state("");
  let statusFilter = $state<"" | AnswerStatus>("");

  let selectedId = $state<string>(
    initSnap && initSnap.items.length > 0 ? (initSnap.items[0] as BlindRulingItem).client_id : "",
  );
  let localSkipped = $state<Set<string>>(new Set());
  let fineDraft = $state(false);
  let dimDraft = $state<Record<string, string>>({});
  let rewriteDraft = $state("");
  let focusedDimIndex = $state(0);
  let busy = $state(false);
  let showShortcuts = $state(false);

  let searchInputEl = $state<HTMLInputElement | null>(null);
  let rewriteTextareaEl = $state<HTMLTextAreaElement | null>(null);
  let rootEl = $state<HTMLElement | null>(null);
  let filtersOpen = $state(false);
  let activeTab = $state<QueueGroupKey>(untrack(() => initialTab));
  // Narrow only: whether the full-screen open item replaces the feed.
  let open = $state(false);
  let detectedNarrow = $state(initialNarrow(browserMatchMedia()));
  const narrow = $derived(narrowProp ?? detectedNarrow);
  // Whether the saved answers have been loaded into the form; set once, by the first live or
  // offline snapshot, so later snapshots never overwrite what is being typed.
  let savedAnswersLoaded = false;

  const items = $derived<BlindRulingItem[]>(
    snapshot ? (snapshot.items as BlindRulingItem[]) : [],
  );
  const answers = $derived<Record<string, SavedAnswerEntry>>(snapshot?.answers ?? {});
  const revs = $derived<Record<string, number>>(snapshot?.revs ?? {});
  const facetOpts = $derived(collectBlindFacetOptions(items));
  const sheetItems = $derived<AnyRulingItem[]>(snapshot?.packet?.sheet_items ?? []);
  const sheetOnlyCount = $derived(snapshot?.packet?.sheet_only?.length ?? 0);

  const packetTitle = $derived.by(() => {
    const t = snapshot?.packet?.title ?? initialPacket?.title;
    return typeof t === "string" && t.trim() !== "" ? t : null;
  });

  const activeFilterCount = $derived(
    [searchQuery.trim(), deckFilter, surfaceFilter, adapterFilter, statusFilter].filter(Boolean)
      .length,
  );

  const openCount = $derived(
    items.filter((it) => getBlindAnswerStatus(it, answers, localSkipped) === "unruled").length,
  );

  const filteredItems = $derived(
    filterBlindItems(
      items,
      {
        deck: deckFilter,
        surface: surfaceFilter,
        adapter: adapterFilter,
        answer_status: statusFilter,
        search: searchQuery,
      },
      answers,
      localSkipped,
    ),
  );

  // The queue shown as groups, and the one list every index and neighbour is taken from.
  const queueGroups = $derived(
    groupQueue(filteredItems, (it) => getBlindAnswerStatus(it, answers, localSkipped)),
  );
  const displayOrder = $derived(queueGroups.flatMap((g) => g.items));
  const displayIndex = $derived(
    new Map(displayOrder.map((it, i) => [it.client_id, i] as const)),
  );
  // What the layout shows: the same groups, each item under its id.
  type Entry = { id: string; item: BlindRulingItem };
  const layoutGroups = $derived<QueueGroup<Entry>[]>(
    queueGroups.map((g) => ({
      ...g,
      items: g.items.map((item) => ({ id: item.client_id, item })),
    })),
  );
  // The items on the active tab, which j and k move through.
  const tabItems = $derived(queueGroups.find((g) => g.key === activeTab)?.items ?? []);
  const doneCount = $derived(
    items.filter((it) => getBlindAnswerStatus(it, answers, localSkipped) === "ruled").length,
  );

  const selectedIndex = $derived.by(() => {
    const idx = displayOrder.findIndex((it) => it.client_id === selectedId);
    return idx >= 0 ? idx : displayOrder.length > 0 ? 0 : -1;
  });

  const selectedItem = $derived<BlindRulingItem | null>(
    selectedIndex >= 0 ? displayOrder[selectedIndex]! : null,
  );

  function syncDraftFromItem(
    item: BlindRulingItem | null,
    savedMap: Record<string, SavedAnswerEntry> = answers,
  ): void {
    if (!item) {
      fineDraft = false;
      dimDraft = {};
      rewriteDraft = "";
      focusedDimIndex = 0;
      return;
    }
    const saved = savedMap[item.client_id];
    if (saved && saved.answer) {
      const savedDims =
        saved.answer.tags && typeof saved.answer.tags === "object"
          ? { ...(saved.answer.tags as Record<string, string>) }
          : {};
      dimDraft = savedDims;
      fineDraft = savedEntryIsFine(saved, item.answer.kind === "tags");
      rewriteDraft = saved.rewrite ?? "";
    } else {
      fineDraft = false;
      dimDraft = {};
      rewriteDraft = "";
    }
    focusedDimIndex = 0;
  }

  /**
   * Select an item and sync its drafts. When the selection moves while a button, summary or link
   * in the queue or This item had focus, focus follows to the queue row of the new item, so Enter
   * does not act on the previous item's control. `heldFocus` carries that state from before a save
   * that disabled the control. Focus in a text field or a filter is never moved.
   */
  function selectItemById(id: string, heldFocus = false): void {
    const moved = id !== selectedId;
    const active = document.activeElement;
    const onNothing = active === null || active === document.body;
    const refocus = moved && (isRegionControl(active) || (heldFocus && onNothing));
    selectedId = id;
    const item = items.find((it) => it.client_id === id) ?? null;
    syncDraftFromItem(item);
    if (refocus) void focusSelectedRow();
  }

  async function focusSelectedRow(): Promise<void> {
    await tick();
    rootEl
      ?.querySelector<HTMLElement>(".wb-queue-item-btn[aria-current='true']")
      ?.focus({ preventScroll: true });
  }

  function moveSelection(delta: number): void {
    if (tabItems.length === 0) return;
    const cur = tabItems.findIndex((it) => it.client_id === selectedId);
    const nextIdx = cur < 0 ? 0 : Math.max(0, Math.min(tabItems.length - 1, cur + delta));
    selectItemById(tabItems[nextIdx]!.client_id);
  }

  /** A tap on a feed card: select it, and on a phone open it full-screen. */
  function selectFromFeed(id: string): void {
    selectItemById(id);
    if (narrow) open = true;
  }

  /** A tab press: show that tab, close the open item, and select its first item if the selection is elsewhere. */
  function selectTab(key: QueueGroupKey): void {
    activeTab = key;
    open = false;
    const group = queueGroups.find((g) => g.key === key);
    if (group && group.items.length > 0 && !group.items.some((it) => it.client_id === selectedId)) {
      selectItemById(group.items[0]!.client_id);
    }
  }

  /** The displayed order with each item's status as it is now, read before a save changes it. */
  function snapshotOrder(): { id: string; status: AnswerStatus }[] {
    return displayOrder.map((it) => ({
      id: it.client_id,
      status: getBlindAnswerStatus(it, answers, localSkipped),
    }));
  }

  function advanceFrom(
    order: { id: string; status: AnswerStatus }[],
    fromId: string,
    heldFocus = false,
  ): void {
    // On To rule, move to the next open item. On Later or Done, stay in that tab's list.
    const nextId =
      activeTab === "open"
        ? nextOpenId(order, fromId)
        : nextInTab(
            order.filter((o) => o.status === (activeTab === "later" ? "skipped" : "ruled")).map((o) => o.id),
            fromId,
          );
    if (nextId !== null) selectItemById(nextId, heldFocus);
  }

  async function focusSearch(): Promise<void> {
    filtersOpen = true;
    await tick();
    searchInputEl?.focus();
  }

  // The item on screen must be the selected item, so its drafts belong to it. selectedItem falls
  // back to row 0 when the selected id leaves the list; selecting it here syncs the drafts from
  // that item. Once selectedId matches, the effect does nothing, so it cannot loop. An empty list
  // shows nothing and syncs nothing.
  $effect(() => {
    const shownId = selectedItem ? selectedItem.client_id : null;
    if (needsSelectionSync(shownId, selectedId)) {
      untrack(() => selectItemById(shownId!));
    }
  });

  function toggleFine(): void {
    fineDraft = !fineDraft;
    if (fineDraft) {
      dimDraft = {};
    }
  }

  function setDimLevel(dim: string, level: string): void {
    fineDraft = false;
    if (dimDraft[dim] === level) {
      const next = { ...dimDraft };
      delete next[dim];
      dimDraft = next;
    } else {
      dimDraft = { ...dimDraft, [dim]: level };
    }
  }

  function cycleDim(idx: number): void {
    if (!selectedItem || selectedItem.answer.kind !== "tags") return;
    const dims = selectedItem.answer.tags;
    const dim = dims[idx];
    if (!dim) return;
    focusedDimIndex = idx;
    const levels = selectedItem.answer.severities ?? ["clear", "mild"];
    const cur = dimDraft[dim];
    const nextIdx = cur ? levels.indexOf(cur) + 1 : 0;
    if (nextIdx >= levels.length) {
      const next = { ...dimDraft };
      delete next[dim];
      dimDraft = next;
    } else {
      fineDraft = false;
      dimDraft = { ...dimDraft, [dim]: levels[nextIdx]! };
    }
  }

  async function saveCurrentProse(): Promise<void> {
    if (!selectedItem || !channel || !canRule || busy || !snapshot) return;
    if (selectedItem.answer.kind !== "tags") return;
    if (!fineDraft && Object.keys(dimDraft).length === 0) return;

    const heldFocus = isRegionControl(document.activeElement);
    busy = true;
    const cid = selectedItem.client_id;
    const order = snapshotOrder();
    const payloadAnswer = fineDraft ? { tags: {} } : { tags: { ...dimDraft } };
    const res = await channel.submitRule({
      client_id: cid,
      packet_id: snapshot.packet_id,
      inputs_sha256: selectedItem.inputs_sha256,
      expected_rev: revs[cid] ?? 0,
      answer: payloadAnswer,
      rewrite: rewriteDraft.trim() || null,
    });
    busy = false;
    if (res.ok) {
      const nextSkipped = new Set(localSkipped);
      nextSkipped.delete(cid);
      localSkipped = nextSkipped;
      advanceFrom(order, cid, heldFocus);
    }
  }

  async function submitBinary(val: string): Promise<void> {
    if (!selectedItem || !channel || !canRule || busy || !snapshot) return;
    if (selectedItem.answer.kind !== "binary") return;
    const heldFocus = isRegionControl(document.activeElement);
    busy = true;
    const cid = selectedItem.client_id;
    const order = snapshotOrder();
    const res = await channel.submitRule({
      client_id: cid,
      packet_id: snapshot.packet_id,
      inputs_sha256: selectedItem.inputs_sha256,
      expected_rev: revs[cid] ?? 0,
      answer: { value: val },
    });
    busy = false;
    if (res.ok) {
      const nextSkipped = new Set(localSkipped);
      nextSkipped.delete(cid);
      localSkipped = nextSkipped;
      advanceFrom(order, cid, heldFocus);
    }
  }

  async function skipCurrent(): Promise<void> {
    if (!selectedItem || !canRule || busy) return;
    const heldFocus = isRegionControl(document.activeElement);
    const item = selectedItem;
    const cid = item.client_id;
    const order = snapshotOrder();
    const nextSkipped = new Set(localSkipped);
    nextSkipped.add(cid);
    localSkipped = nextSkipped;
    advanceFrom(order, cid, heldFocus);

    if (channel && canRule && snapshot && !busy) {
      busy = true;
      const res = await channel.submitRule({
        client_id: cid,
        packet_id: snapshot.packet_id,
        inputs_sha256: item.inputs_sha256,
        expected_rev: revs[cid] ?? 0,
        answer: { skipped: true },
      });
      busy = false;
      if (!res.ok) {
        const reverted = new Set(localSkipped);
        reverted.delete(cid);
        localSkipped = reverted;
      }
    }
  }

  function handleKeydown(ev: KeyboardEvent): void {
    const target = ev.target as HTMLElement | null;
    const inInput =
      target !== null &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    // While the shortcuts dialog is open, only Escape and ? act (they close it); every other
    // shortcut does nothing. Tab stays inside the dialog (KeyboardLegend traps it).
    if (showShortcuts) {
      if (dialogClosesOn(ev.key)) {
        ev.preventDefault();
        showShortcuts = false;
      }
      return;
    }

    // The narrow search sheet owns the keyboard while it is open (it handles Escape and Tab itself).
    if (sheetBlocksKeys(narrow, filtersOpen)) return;

    // The selection may be outside the active tab (an empty Later or Done tab, or a filter): then
    // only navigation and UI keys work, and nothing edits, saves or rules the hidden item.
    const tabIds = tabItems.map((it) => it.client_id);
    if (!canRuleByKey(selectedId, tabIds) && !keyAllowedWithoutItem(ev.key)) return;

    if (ev.key === "Escape") {
      if (inInput) {
        target.blur();
        ev.preventDefault();
      }
      return;
    }

    if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
      ev.preventDefault();
      void saveCurrentProse();
      return;
    }

    if (inInput) return;

    if (ev.key === "?") {
      ev.preventDefault();
      showShortcuts = !showShortcuts;
      return;
    }
    if (ev.key === "/") {
      ev.preventDefault();
      void focusSearch();
      return;
    }
    if (ev.key === "j" || ev.key === "ArrowDown") {
      ev.preventDefault();
      moveSelection(1);
      return;
    }
    if (ev.key === "k" || ev.key === "ArrowUp") {
      ev.preventDefault();
      moveSelection(-1);
      return;
    }
    if (ev.key === "s") {
      ev.preventDefault();
      // Only an item in the active tab can be deferred by key (a filter may have hidden the selection).
      if (canRuleByKey(selectedId, tabItems.map((it) => it.client_id))) void skipCurrent();
      return;
    }
    if (ev.key === "r") {
      ev.preventDefault();
      rewriteTextareaEl?.focus();
      return;
    }

    if (!selectedItem) return;
    if (selectedItem.answer.kind === "tags") {
      if (ev.key === "f") {
        ev.preventDefault();
        toggleFine();
        return;
      }
      if (/^[1-9]$/.test(ev.key)) {
        ev.preventDefault();
        cycleDim(Number(ev.key) - 1);
        return;
      }
      if (ev.key === "c" || ev.key === "m") {
        const dims = selectedItem.answer.tags;
        const dim = dims[focusedDimIndex];
        const level = severityForKey(ev.key, selectedItem.answer.severities);
        if (dim && level) {
          ev.preventDefault();
          setDimLevel(dim, level);
        }
        return;
      }
      if (ev.key === "Enter") {
        // A focused button, summary or link keeps its own Enter behaviour.
        if (!enterSavesTags(target)) return;
        ev.preventDefault();
        void saveCurrentProse();
      }
    } else if (selectedItem.answer.kind === "binary") {
      if (!canRuleByKey(selectedId, tabItems.map((it) => it.client_id))) return;
      if (ev.key === "y") {
        ev.preventDefault();
        void submitBinary(selectedItem.answer.positive);
      } else if (ev.key === "n") {
        ev.preventDefault();
        void submitBinary(selectedItem.answer.negative);
      }
    }
  }

  onMount(() => {
    const ch = channelFactory
      ? channelFactory()
      : createRulingChannelForRuntime({
          expectedMode: "blind",
          initialPacket: initialPacket ?? undefined,
        });
    channel = ch;

    const syncFromChannel = () => {
      status = ch.status;
      canRule = ch.canRule;
      accessNote = ch.accessNote;
      lastError = ch.lastError;
      conflictCount = ch.conflicts?.size ?? 0;
      if (ch.snapshot) {
        const saved = ch.snapshot.answers;
        snapshot = ch.snapshot;
        const curList = ch.snapshot.items as BlindRulingItem[];
        if (!selectedId && curList.length > 0) {
          selectItemById(curList[0]!.client_id);
        }
        // The first live or offline report can bring saved answers the embedded packet lacked.
        // Re-sync the shown draft from them once; never again, so typing is not overwritten.
        if (isFirstSavedAnswerReport(savedAnswersLoaded, ch.status, true)) {
          savedAnswersLoaded = true;
          const shown = curList.find((it) => it.client_id === selectedId);
          if (shown && hasSavedAnswer(saved, selectedId)) syncDraftFromItem(shown, saved);
        }
      }
    };

    syncFromChannel();
    const unsub = ch.subscribe(syncFromChannel);
    window.addEventListener("keydown", handleKeydown);
    if (narrowProp === undefined) detectedNarrow = initialNarrow(browserMatchMedia());
    const stopWatching = narrowProp === undefined ? watchNarrow((v) => (detectedNarrow = v)) : () => {};
    return () => {
      stopWatching();
      unsub();
      window.removeEventListener("keydown", handleKeydown);
      ch.destroy();
      channel = null;
    };
  });
</script>

<div class="wb-root" data-epistemic-mode="blind" bind:this={rootEl}>
  <RulingLayout
    groups={layoutGroups}
    {activeTab}
    onTab={selectTab}
    selectedId={selectedItem ? selectedItem.client_id : null}
    onSelect={selectFromFeed}
    {open}
    onBack={() => (open = false)}
    title={packetTitle ?? "Calibration Workbench"}
    progress={{ done: doneCount, total: items.length }}
    narrow={narrow}
    blind
    bind:toolsOpen={filtersOpen}
    {activeFilterCount}
  >
  {#snippet chrome()}
    <span class="wb-mode-badge">Blind Calibration</span>
    {#if snapshot && snapshot.remaining_count > 0}
      <span class="wb-muted">
        Showing {items.length} of {snapshot.total_open_count} items{typeof snapshot.still_open_count === "number" ? ` · ${snapshot.still_open_count} open` : ""}
      </span>
    {/if}
    <div class="wb-status-group">
      <span class="wb-status-pill" data-status={status}>
        <span class="wb-dot" aria-hidden="true"></span>
        <span>{status}</span>
      </span>
      {#if snapshot && snapshot.remaining_count > 0 && channel?.nextPage}
        <button
          type="button"
          class="wb-btn-sm"
          onclick={() => channel?.nextPage?.()}
        >
          Load next ({snapshot.remaining_count} remaining)
        </button>
      {/if}
      {#if canDownloadLabels(status, channel)}
        <button
          type="button"
          class="wb-btn-sm"
          onclick={() => channel?.downloadLabels?.()}
        >
          Download labels.json
        </button>
      {/if}
      <button type="button" class="wb-btn-sm" onclick={() => (showShortcuts = true)}>
        ? Shortcuts
      </button>
    </div>
  {/snippet}

  {#snippet banners()}
  {#if accessNote}
    <div class={`wb-banner ${status === "error" ? "bad" : ""}`.trim()} role="status">
      {accessNote}
    </div>
  {/if}
  {#if conflictCount > 0 && lastError?.startsWith("Another tab")}
    <div class="wb-banner" role="status">{lastError}</div>
  {:else if lastError && lastError !== accessNote}
    <div class="wb-banner bad" role="alert">{lastError}</div>
  {/if}
  {/snippet}

  {#snippet tools()}
    {#if activeFilterCount > 0}
      <p class="wb-muted">{activeFilterCount} filter{activeFilterCount === 1 ? "" : "s"} active</p>
    {/if}
    <div class="wb-filters-body">
    <input
      bind:this={searchInputEl}
      type="search"
      class="wb-input search"
      bind:value={searchQuery}
      placeholder="Search unit text or context (/)"
      aria-label="Search unit text or context"
    />
    <select class="wb-select" bind:value={deckFilter} aria-label="Filter by deck">
      <option value="">All decks</option>
      {#each facetOpts.decks as d (d)}
        <option value={d}>{d}</option>
      {/each}
    </select>
    <select class="wb-select" bind:value={surfaceFilter} aria-label="Filter by surface">
      <option value="">All surfaces</option>
      {#each facetOpts.surfaces as s (s)}
        <option value={s}>{s}</option>
      {/each}
    </select>
    <select class="wb-select" bind:value={adapterFilter} aria-label="Filter by adapter">
      <option value="">All adapters</option>
      {#each facetOpts.adapters as a (a)}
        <option value={a}>{a}</option>
      {/each}
    </select>
    <select class="wb-select" bind:value={statusFilter} aria-label="Filter by answer status">
      <option value="">All statuses</option>
      <option value="unruled">unruled</option>
      <option value="ruled">ruled</option>
      <option value="skipped">skipped</option>
    </select>
    </div>
  {/snippet}

  {#snippet row(entry, ctx)}
    {@const item = entry.item}
    {@const deck = getBlindDeck(item)}
    {@const surface = getBlindSurface(item)}
    {@const chosenRaw = choicesFor(item.answer).length > 0 ? chosenValue(answers[item.client_id]) : null}
    <div class="wb-queue-row-meta">
      {#if chosenRaw !== null}
        <span class="wb-chip ok" data-chosen={chosenRaw}>{chosenLabel(item.answer, answers[item.client_id])}</span>
      {/if}
      {#if deck}
        <span>{deck}</span>
      {/if}
      {#if surface}
        <span>{surface}</span>
      {/if}
    </div>
    <div class={ctx.current ? "wb-queue-snippet wb-queue-snippet-full" : "wb-queue-snippet"}>
      {item.show.text ?? "(visual item)"}
    </div>
  {/snippet}

  {#snippet verdicts(entry)}
    {@const item = entry.item}
    {#if choicesFor(item.answer).length > 0}
      <VerdictGroup
        choices={choicesFor(item.answer)}
        primary={primaryOf(item.answer)}
        chosen={chosenValue(answers[item.client_id])}
        size="compact"
        disabled={!canRule || busy}
        irreversible={item.answer.kind === "preview" ? [] : (item.answer.irreversible ?? [])}
        onChoose={(choice) =>
          ruleIfSelected(
            item.client_id,
            selectedItem ? selectedItem.client_id : null,
            () => void submitBinary(choice.value),
            selectFromFeed,
          )}
      />
    {:else}
      <button type="button" class="wb-btn rl-open-btn" onclick={() => selectFromFeed(item.client_id)}>Open</button>
    {/if}
  {/snippet}

  {#snippet footer()}
    {#if filteredItems.length === 0}
      <p class="wb-muted">No items match the current filters.</p>
    {/if}
    <SheetOnlyList items={sheetItems} {sheetOnlyCount} />
  {/snippet}

  {#snippet detail()}
    <section class="wb-detail-pane" aria-label="This item">
      {#if !selectedItem}
        <p class="wb-muted">Select an item from the queue to review.</p>
      {:else}
        {@const itemDeck = getBlindDeck(selectedItem)}
        {@const itemSurface = getBlindSurface(selectedItem)}
        {@const itemStatus = getBlindAnswerStatus(selectedItem, answers, localSkipped)}
        <div class="wb-detail-header">
          <div class="wb-queue-row-meta">
            {#if itemDeck}<span class="wb-chip accent">{itemDeck}</span>{/if}
            {#if itemSurface}<span class="wb-chip">{itemSurface}</span>{/if}
            <span class="wb-chip">{itemStatus}</span>
          </div>
          <span class="wb-muted">
            Item {selectedIndex + 1} of {filteredItems.length}
          </span>
        </div>

        {#if selectedItem.show.text}
          <p class="wb-subject-text">{selectedItem.show.text}</p>
        {/if}
        {#if selectedItem.show.context}
          <p class="wb-context-line">{selectedItem.show.context}</p>
        {/if}

        <ImageViewer
          imageSvg={selectedItem.show.image_svg}
          imagePng={selectedItem.show.image_png}
          targetWidthPx={selectedItem.show.target_width_px}
        />

        <section class="wb-ruling" aria-label="Your ruling">
        <h2 class="wb-region-title">Your ruling</h2>
        {#if selectedItem.answer.kind === "tags"}
          <div class="wb-controls">
            <div class="wb-action-row">
              <button
                type="button"
                class="wb-btn"
                aria-pressed={fineDraft}
                data-fine=""
                disabled={!canRule || busy}
                onclick={toggleFine}
              >
                Fine (no defect) [f]
              </button>
              <button
                type="button"
                class="wb-btn"
                disabled={!canRule || busy}
                onclick={skipCurrent}
              >
                Decide later [s]
              </button>
            </div>

            <div class="wb-dim-list" role="group" aria-label="Rubric dimensions">
              {#each selectedItem.answer.tags as dim, idx (dim)}
                {@const curVal = dimDraft[dim]}
                <div
                  class={`wb-dim-row ${focusedDimIndex === idx ? "focused" : ""}`.trim()}
                  data-dim={dim}
                >
                  <span class="wb-dim-name">{idx + 1}. {dim}</span>
                  <div class="wb-seg-group">
                    {#each selectedItem.answer.severities ?? ["clear", "mild"] as lvl (lvl)}
                      <button
                        type="button"
                        class="wb-seg-btn"
                        data-level={lvl}
                        aria-pressed={curVal === lvl}
                        disabled={!canRule || busy}
                        onclick={() => setDimLevel(dim, lvl)}
                      >
                        {lvl}
                      </button>
                    {/each}
                  </div>
                </div>
              {/each}
            </div>

            {#if selectedItem.answer.allow_rewrite !== false}
              <ProseDiffEditor
                original={selectedItem.show.text ?? ""}
                rewrite={rewriteDraft}
                disabled={!canRule || busy}
                onChange={(v) => (rewriteDraft = v)}
                bind:textareaEl={rewriteTextareaEl}
              />
            {/if}

            <div class="wb-action-row">
              <button
                type="button"
                class="wb-btn primary"
                disabled={!canRule || busy || (!fineDraft && Object.keys(dimDraft).length === 0)}
                onclick={() => void saveCurrentProse()}
              >
                {busy ? "Saving…" : "Save & Next [Enter]"}
              </button>
            </div>
          </div>
        {:else if selectedItem.answer.kind === "binary"}
          {@const savedVal = chosenValue(answers[selectedItem.client_id])}
          <div class="wb-controls">
            <VerdictGroup
              choices={choicesFor(selectedItem.answer)}
              primary={primaryOf(selectedItem.answer)}
              chosen={savedVal}
              size="large"
              hints={{ [selectedItem.answer.positive]: "y", [selectedItem.answer.negative]: "n" }}
              disabled={!canRule || busy}
              irreversible={selectedItem.answer.irreversible ?? []}
              onChoose={(choice) => void submitBinary(choice.value)}
            />
            <div class="rl-decide">
              <button
                type="button"
                class="wb-btn"
                disabled={!canRule || busy}
                onclick={skipCurrent}
              >
                Decide later [s]
              </button>
            </div>
          </div>
        {/if}
        </section>
      {/if}
    </section>
  {/snippet}
  </RulingLayout>

  <KeyboardLegend open={showShortcuts} mode="blind" onClose={() => (showShortcuts = false)} />
</div>
