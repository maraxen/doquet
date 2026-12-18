<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { createRulingChannelForRuntime } from "../channel-factory";
  import {
    hasSavedAnswer,
    isFirstSavedAnswerReport,
    packetPrefill,
    restoredDrafts,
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
    rangeIds,
    withoutIds,
    type QueueGroup,
    type QueueGroupKey,
  } from "../queue-groups";
  import { severityForKey } from "../severity-keys";
  import {
    collectTriageFacetOptions,
    countToRule,
    filterTriageItems,
    formatSeriesAssertionSummary,
    getFreshnessBadgeLabel,
    getTriageAnswerStatus,
    getTriageDeck,
    getTriageItemId,
    getTriageMeta,
    getTriageSurface,
    getTriageWorkflowStatus,
    isBatchEligible,
  } from "../triage-filter";
  import { choicesFor, chosenLabel, chosenValue, labelFor, type Choice } from "../choices";
  import { isRevealed, suggestionAgreement, suggestionLabel, visibleSuggestion } from "../reveal";
  import { primaryOf, ruleIfSelected, sourceLine } from "../verdicts";
  import { dialogClosesOn } from "../dialog-focus";
  import type {
    AnswerStatus,
    AnyRulingItem,
    ChannelStatus,
    RelayedCandidate,
    RulingChannel,
    RulingPacket,
    SavedAnswerEntry,
    TriageRulingItem,
    WaiverPreview,
    WorkbenchSnapshot,
  } from "../types";
  import ImageViewer from "./ImageViewer.svelte";
  import KeyboardLegend from "./KeyboardLegend.svelte";
  import ProseDiffEditor from "./ProseDiffEditor.svelte";
  import RulingLayout from "./RulingLayout.svelte";
  import SheetOnlyList from "./SheetOnlyList.svelte";
  import VerdictGroup from "./VerdictGroup.svelte";
  import WaiversPreview from "./WaiversPreview.svelte";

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

  function buildInitialSnap(): WorkbenchSnapshot | null {
    if (initialSnapshot) {
      if (initialSnapshot.epistemic_mode !== "triage") {
        throw new Error(
          `epistemic_mode_mismatch: TriageWorkbench cannot load ${initialSnapshot.epistemic_mode} snapshot`,
        );
      }
      return initialSnapshot;
    }
    if (initialPacket && initialPacket.shell_mode !== "runtime") {
      if (initialPacket.epistemic_mode !== "triage") {
        throw new Error(
          `epistemic_mode_mismatch: TriageWorkbench cannot load ${initialPacket.epistemic_mode} packet`,
        );
      }
      return {
        packet_v: initialPacket.packet_v ?? 2,
        packet_id: initialPacket.packet_id,
        epistemic_mode: "triage",
        read_only: Boolean(initialPacket.read_only),
        total_open_count: initialPacket.total_open_count ?? initialPacket.items.length,
        remaining_count: initialPacket.remaining_count ?? 0,
        items: initialPacket.items,
        revs: initialPacket.revs ?? {},
        answers: initialPacket.answers ?? {},
        packet: initialPacket,
        waivers: initialPacket.waivers,
      };
    }
    return null;
  }

  const initSnap = untrack(() => buildInitialSnap());

  let channel = $state<RulingChannel | null>(null);
  let snapshot = $state<WorkbenchSnapshot | null>(initSnap);
  let status = $state<ChannelStatus>("connecting");
  let canRule = $state(false);
  let accessNote = $state("");
  let lastError = $state<string | null>(null);
  let conflictCount = $state(0);
  let editorHint = $state<string | null>(null);

  let searchQuery = $state("");
  let deckFilter = $state("");
  let surfaceFilter = $state("");
  let adapterFilter = $state("");
  let statusFilter = $state<"" | AnswerStatus>("");
  let severityFilter = $state("");
  let tagFilter = $state("");
  let sourceFilter = $state("");
  let disagreementFilter = $state("");
  let clusterFilter = $state("");
  let probeFilter = $state<"" | "probe" | "finding">("");

  let selectedId = $state<string>(
    initSnap && initSnap.items.length > 0
      ? getTriageItemId(initSnap.items[0] as TriageRulingItem)
      : "",
  );
  let localSkipped = $state<Set<string>>(new Set());
  // The item ruled most recently. Its held-back suggestion is shown in a note, because the page
  // moves on to the next item right after a ruling.
  let lastRuledId = $state<string | null>(null);
  let batchSelected = $state<Set<string>>(new Set());
  let lastCheckedId = $state<string | null>(null);

  let fineDraft = $state(false);
  let tagDraft = $state<Record<string, string>>({});
  let rewriteDraft = $state("");
  let noteDraft = $state("");
  let quoteDraft = $state("");
  let reviewedDraft = $state("");
  let candidateDraft = $state("");
  let selectedFigureId = $state("");
  let unavailableFigureId = $state("");
  let batchClassification = $state("fixed");
  let focusedTagIndex = $state(0);
  let busy = $state(false);
  let showShortcuts = $state(false);
  let copiedCommand = $state(false);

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

  const items = $derived<TriageRulingItem[]>(
    snapshot ? (snapshot.items as TriageRulingItem[]) : [],
  );
  const answers = $derived<Record<string, SavedAnswerEntry>>(snapshot?.answers ?? {});
  const revs = $derived<Record<string, number>>(snapshot?.revs ?? {});
  const facetOpts = $derived(collectTriageFacetOptions(items));
  const sheetItems = $derived<AnyRulingItem[]>(snapshot?.packet?.sheet_items ?? []);
  const sheetOnlyCount = $derived(snapshot?.packet?.sheet_only?.length ?? 0);

  const packetTitle = $derived.by(() => {
    const t = snapshot?.packet?.title ?? initialPacket?.title;
    return typeof t === "string" && t.trim() !== "" ? t : null;
  });

  const activeFilterCount = $derived(
    [
      searchQuery.trim(),
      deckFilter,
      surfaceFilter,
      adapterFilter,
      statusFilter,
      severityFilter,
      tagFilter,
      sourceFilter,
      disagreementFilter,
      clusterFilter,
      probeFilter,
    ].filter(Boolean).length,
  );

  const openCount = $derived(countToRule(items, answers, localSkipped));

  const filteredItems = $derived(
    filterTriageItems(
      items,
      {
        deck: deckFilter,
        surface: surfaceFilter,
        adapter: adapterFilter,
        answer_status: statusFilter,
        severity: severityFilter,
        tag: tagFilter,
        source: sourceFilter,
        disagreement: disagreementFilter,
        pattern_cluster: clusterFilter,
        is_probe: probeFilter,
        search: searchQuery,
      },
      answers,
      localSkipped,
    ),
  );

  // The queue shown as groups, and the one list every index and neighbour is taken from.
  const queueGroups = $derived(
    groupQueue(filteredItems, (it) => getTriageAnswerStatus(it, answers, localSkipped)),
  );
  const displayOrder = $derived(queueGroups.flatMap((g) => g.items));
  const displayIndex = $derived(
    new Map(displayOrder.map((it, i) => [getTriageItemId(it), i] as const)),
  );
  // What the layout shows: the same groups, each item under its id.
  type Entry = { id: string; item: TriageRulingItem };
  const layoutGroups = $derived<QueueGroup<Entry>[]>(
    queueGroups.map((g) => ({
      ...g,
      items: g.items.map((item) => ({ id: getTriageItemId(item), item })),
    })),
  );
  // The items on the active tab, which j and k move through.
  const tabItems = $derived(queueGroups.find((g) => g.key === activeTab)?.items ?? []);
  const doneCount = $derived(
    items.filter((it) => getTriageAnswerStatus(it, answers, localSkipped) === "ruled").length,
  );

  const selectedIndex = $derived.by(() => {
    const idx = displayOrder.findIndex((it) => getTriageItemId(it) === selectedId);
    return idx >= 0 ? idx : displayOrder.length > 0 ? 0 : -1;
  });

  const selectedItem = $derived<TriageRulingItem | null>(
    selectedIndex >= 0 ? displayOrder[selectedIndex]! : null,
  );

  const selectedMeta = $derived(selectedItem ? getTriageMeta(selectedItem) : undefined);

  function statusOf(item: TriageRulingItem): AnswerStatus {
    return getTriageAnswerStatus(item, answers, localSkipped);
  }

  /** A suggestion that is on show for an item right now, and how it compares to the owner's choice. */
  function suggestionView(item: TriageRulingItem): {
    text: string;
    label: string | null;
    revealed: boolean;
    agreement: "agree" | "differ" | "unknown";
  } | null {
    const meta = getTriageMeta(item);
    const status = statusOf(item);
    const text = visibleSuggestion(meta, status);
    if (text === undefined) return null;
    const entry = answers[getTriageItemId(item)];
    return {
      text,
      label: meta?.suggested_value ? labelFor(item.answer, meta.suggested_value) : suggestionLabel(text),
      revealed: isRevealed(meta, status),
      agreement: suggestionAgreement(
        text,
        chosenValue(entry),
        chosenLabel(item.answer, entry),
        meta?.suggested_value,
      ),
    };
  }

  const justRuled = $derived.by(() => {
    if (lastRuledId === null) return null;
    const item = displayOrder.find((it) => getTriageItemId(it) === lastRuledId);
    if (!item) return null;
    const view = suggestionView(item);
    return view && view.revealed ? { item, view } : null;
  });

  const selectedSuggestion = $derived(selectedItem ? suggestionView(selectedItem) : null);
  // The Details drawer carries the suggestion only when it is not held back; a held-back one gets
  // its own note once the item is ruled.
  const drawerSuggestion = $derived(
    selectedSuggestion && !selectedSuggestion.revealed ? selectedSuggestion.text : undefined,
  );

  const allWaivers = $derived.by<WaiverPreview[]>(() => {
    const out: WaiverPreview[] = [];
    if (snapshot?.waivers) out.push(...snapshot.waivers);
    if (selectedMeta?.waivers) out.push(...selectedMeta.waivers);
    return out;
  });

  const batchItems = $derived(
    displayOrder.filter((it) => batchSelected.has(getTriageItemId(it))),
  );

  if (initSnap && initSnap.items.length > 0) {
    untrack(() => {
      syncDraftFromItem(initSnap.items[0] as TriageRulingItem, initSnap.answers);
    });
  }

  function syncDraftFromItem(
    item: TriageRulingItem | null,
    savedMap: Record<string, SavedAnswerEntry> = answers,
  ): void {
    editorHint = null;
    if (!item) {
      fineDraft = false;
      tagDraft = {};
      rewriteDraft = "";
      noteDraft = "";
      quoteDraft = "";
      reviewedDraft = "";
      candidateDraft = "";
      selectedFigureId = "";
      unavailableFigureId = "";
      focusedTagIndex = 0;
      return;
    }
    const id = getTriageItemId(item);
    const meta = getTriageMeta(item);
    const saved = savedMap[id];
    if (saved && saved.answer) {
      const savedTags =
        saved.answer.tags && typeof saved.answer.tags === "object"
          ? { ...(saved.answer.tags as Record<string, string>) }
          : {};
      tagDraft = savedTags;
      fineDraft = savedEntryIsFine(
        saved,
        item.answer.kind === "tags" || item.answer.kind === "conflict_choice",
      );
      rewriteDraft = saved.rewrite ?? "";
      noteDraft = typeof saved.answer.note === "string" ? saved.answer.note : "";
    } else if (
      (item.answer.kind === "tags" || item.answer.kind === "conflict_choice") &&
      item.answer.default_verdicts &&
      typeof item.answer.default_verdicts === "object"
    ) {
      const dv = item.answer.default_verdicts;
      tagDraft = { ...dv };
      fineDraft = Object.keys(dv).length === 0;
      rewriteDraft = typeof item.answer.default_rewrite === "string" ? item.answer.default_rewrite : "";
      noteDraft = "";
    } else {
      fineDraft = false;
      tagDraft = {};
      rewriteDraft =
        (item.answer.kind === "tags" || item.answer.kind === "conflict_choice") &&
        typeof item.answer.default_rewrite === "string"
          ? item.answer.default_rewrite
          : "";
      noteDraft = "";
    }
    // Defaults first, then whatever the saved answer holds overrides them, so a re-ruling keeps
    // the text and figure it was saved with.
    const restored = restoredDrafts(
      saved,
      "candidates" in item.answer ? item.answer.candidates : undefined,
    );
    // A saved, non-skipped answer keeps the fields it holds; a field it lacks stays empty rather
    // than taking the packet's text. Packet defaults apply only with no saved answer, or a skip.
    quoteDraft =
      restored.quote ?? packetPrefill(saved, String(item.show.quote ?? meta?.quote ?? ""));
    reviewedDraft =
      restored.reviewed ?? packetPrefill(saved, String(item.show.reviewed ?? meta?.reviewed ?? ""));
    candidateDraft =
      restored.candidate ?? packetPrefill(saved, String(item.show.candidate ?? meta?.candidate ?? ""));
    // A saved figure that is no longer a candidate is shown as unavailable and never replaced by
    // the first candidate, so a click cannot store a different figure.
    unavailableFigureId = restored.unavailableFigureId ?? "";
    if (restored.figureId !== undefined) {
      selectedFigureId = restored.figureId;
    } else if (
      restored.unavailableFigureId === undefined &&
      item.answer.kind === "approve" &&
      item.answer.candidates?.length
    ) {
      selectedFigureId = item.answer.candidates[0]!.figure_id;
    } else {
      selectedFigureId = "";
    }
    focusedTagIndex = 0;
  }

  function freshnessChipClass(state: string): string {
    if (state === "fresh") return "ok";
    if (state === "stale") return "warn";
    if (state === "error") return "bad";
    return "";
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
    const item = items.find((it) => getTriageItemId(it) === id) ?? null;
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
    const cur = tabItems.findIndex((it) => getTriageItemId(it) === selectedId);
    const nextIdx = cur < 0 ? 0 : Math.max(0, Math.min(tabItems.length - 1, cur + delta));
    selectItemById(getTriageItemId(tabItems[nextIdx]!));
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
    if (group && group.items.length > 0 && !group.items.some((it) => getTriageItemId(it) === selectedId)) {
      selectItemById(getTriageItemId(group.items[0]!));
    }
  }

  /** The displayed order with each item's status as it is now, read before a save changes it. */
  function snapshotOrder(): { id: string; status: AnswerStatus }[] {
    return displayOrder.map((it) => ({
      id: getTriageItemId(it),
      status: getTriageAnswerStatus(it, answers, localSkipped),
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

  function toggleBatchSelect(item: TriageRulingItem, shiftKey = false): void {
    if (!isBatchEligible(item, answers)) return;
    const next = new Set(batchSelected);
    const id = getTriageItemId(item);
    if (shiftKey && lastCheckedId !== null) {
      // The anchor is an id, resolved against the order as it is now.
      const orderIds = displayOrder.map((it) => getTriageItemId(it));
      for (const rid of rangeIds(orderIds, lastCheckedId, id)) {
        const row = displayOrder[displayIndex.get(rid) ?? -1];
        if (row && isBatchEligible(row, answers)) next.add(rid);
      }
    } else if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    lastCheckedId = id;
    batchSelected = next;
  }

  // The item on screen must be the selected item, so its drafts belong to it. selectedItem falls
  // back to row 0 when the selected id leaves the list; selecting it here syncs every draft from
  // that item. Once selectedId matches, the effect does nothing, so it cannot loop. An empty list
  // shows nothing and syncs nothing.
  $effect(() => {
    const shownId = selectedItem ? getTriageItemId(selectedItem) : null;
    if (needsSelectionSync(shownId, selectedId)) {
      untrack(() => selectItemById(shownId!));
    }
  });

  function toggleFine(): void {
    fineDraft = !fineDraft;
    if (fineDraft) tagDraft = {};
  }

  function setTagSeverity(tag: string, sev: string): void {
    fineDraft = false;
    if (tagDraft[tag] === sev) {
      const next = { ...tagDraft };
      delete next[tag];
      tagDraft = next;
    } else {
      tagDraft = { ...tagDraft, [tag]: sev };
    }
  }

  function cycleTag(idx: number): void {
    if (
      !selectedItem ||
      (selectedItem.answer.kind !== "tags" && selectedItem.answer.kind !== "conflict_choice")
    ) {
      return;
    }
    const tags = selectedItem.answer.tags ?? [];
    const tag = tags[idx];
    if (!tag) return;
    focusedTagIndex = idx;
    const sevs = selectedItem.answer.severities ?? ["clear", "mild"];
    const cur = tagDraft[tag];
    const nextIdx = cur ? sevs.indexOf(cur) + 1 : 0;
    if (nextIdx >= sevs.length) {
      const next = { ...tagDraft };
      delete next[tag];
      tagDraft = next;
    } else {
      fineDraft = false;
      tagDraft = { ...tagDraft, [tag]: sevs[nextIdx]! };
    }
  }

  async function submitAnswer(
    answerPayload: Record<string, unknown>,
    rewriteVal?: string | null,
  ): Promise<void> {
    if (!selectedItem || !channel || !canRule || busy || !snapshot) return;
    // Read before busy disables the control that holds focus.
    const heldFocus = isRegionControl(document.activeElement);
    busy = true;
    const cid = getTriageItemId(selectedItem);
    const order = snapshotOrder();
    const res = await channel.submitRule({
      client_id: cid,
      packet_id: snapshot.packet_id,
      inputs_sha256: selectedItem.inputs_sha256,
      expected_rev: revs[cid] ?? 0,
      answer: answerPayload,
      rewrite: rewriteVal ?? null,
    });
    busy = false;
    if (res.ok) {
      const nextSkipped = new Set(localSkipped);
      nextSkipped.delete(cid);
      localSkipped = nextSkipped;
      lastRuledId = cid;
      const nextBatch = new Set(batchSelected);
      nextBatch.delete(cid);
      batchSelected = nextBatch;
      advanceFrom(order, cid, heldFocus);
    }
  }

  async function saveCurrentTags(): Promise<void> {
    if (!selectedItem) return;
    if (selectedItem.answer.kind !== "tags" && selectedItem.answer.kind !== "conflict_choice") {
      return;
    }
    if (!fineDraft && Object.keys(tagDraft).length === 0) return;
    const payload = fineDraft ? { tags: {} } : { tags: { ...tagDraft } };
    await submitAnswer(payload, rewriteDraft.trim() || null);
  }

  async function acceptCandidate(cand: RelayedCandidate): Promise<void> {
    await submitAnswer(
      {
        tags: cand.verdicts ?? {},
        promoted_from_ruling_id: cand.ruling_id,
      },
      cand.rewrite ?? cand.owner_rewrite ?? null,
    );
  }

  async function runBatchAction(
    action: "promote_relayed" | "ack_feedback" | "classify_reader_text",
  ): Promise<void> {
    if (!channel?.submitBatch || !snapshot || !canRule || busy || batchItems.length === 0) {
      return;
    }
    busy = true;
    const ids = batchItems.map((it) => getTriageItemId(it));
    const res = await channel.submitBatch({
      action,
      client_ids: ids,
      packet_id: snapshot.packet_id,
      ...(action === "ack_feedback" ? { resolution_note: noteDraft.trim() || undefined } : {}),
      ...(action === "classify_reader_text" ? { classification: batchClassification } : {}),
    });
    busy = false;
    if (res.ok) {
      batchSelected = new Set();
      // Ruled items leave the Decide later set, if they were deferred before.
      localSkipped = withoutIds(localSkipped, ids);
    }
  }

  async function openInEditor(): Promise<void> {
    if (!selectedItem || !channel?.getEditorLink) return;
    const cid = getTriageItemId(selectedItem);
    const link = await channel.getEditorLink(cid);
    if (link.available && link.url) {
      editorHint = null;
      if (typeof window !== "undefined") {
        window.open(link.url, "_blank", "noopener,noreferrer");
      }
    } else {
      editorHint = link.hint ? `Editor not running — launch via: ! ${link.hint}` : "Editor unavailable";
    }
  }

  async function skipCurrent(): Promise<void> {
    if (!selectedItem || !canRule || busy) return;
    const heldFocus = isRegionControl(document.activeElement);
    const item = selectedItem;
    const cid = getTriageItemId(item);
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

  /** Whether a ruling is one tap on a verdict button: no quote, rewrite, figure or lock fields to fill first. */
  function isSingleTap(item: TriageRulingItem): boolean {
    const a = item.answer;
    if (choicesFor(a).length === 0) return false;
    if (a.kind === "ack") {
      const actions = a.actions ?? ["ack"];
      const needsQuote =
        getTriageMeta(item)?.needs_quote === true ||
        actions.includes("dismiss_feedback") ||
        actions.includes("resolve_feedback");
      return !needsQuote;
    }
    if (a.kind === "approve") {
      const actions = a.actions?.length ? a.actions : ["approve", "dismiss"];
      const isFlowLock =
        getTriageMeta(item)?.flow_lock === true || actions.some((x) => x.startsWith("lock_") || x === "reapprove");
      // A repin shows run, output, sha or freshness in the open item; it is not one tap.
      const meta = getTriageMeta(item);
      const hasRepinDetail =
        (item.show.run_id ?? meta?.run_id) ||
        (item.show.output_path ?? meta?.output_path) ||
        (item.show.sha256 ?? meta?.sha256) ||
        (item.show.fresh ?? meta?.fresh) !== undefined;
      return !isFlowLock && !a.candidates?.length && !actions.includes("graduate_to_figure") && !hasRepinDetail;
    }
    return true;
  }

  /** What a verdict submits for the current item: the choice payload plus the item's draft fields, as before. */
  function payloadFor(item: TriageRulingItem, choice: Choice): Record<string, unknown> {
    if (item.answer.kind === "ack") {
      return {
        ...choice.payload,
        note: noteDraft.trim() || null,
        ...(quoteDraft.trim() ? { quote: quoteDraft.trim() } : {}),
      };
    }
    if (item.answer.kind === "approve") {
      return {
        ...choice.payload,
        ...(selectedFigureId ? { figure_id: selectedFigureId } : {}),
        ...(quoteDraft.trim() ? { quote: quoteDraft.trim() } : {}),
        ...(reviewedDraft.trim() ? { reviewed: reviewedDraft.trim() } : {}),
        ...(candidateDraft.trim() ? { candidate: candidateDraft.trim() } : {}),
      };
    }
    return choice.payload;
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
    const tabIds = tabItems.map((it) => getTriageItemId(it));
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
      void saveCurrentTags();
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
      if (canRuleByKey(selectedId, tabItems.map((it) => getTriageItemId(it)))) void skipCurrent();
      return;
    }
    if (ev.key === "r") {
      ev.preventDefault();
      rewriteTextareaEl?.focus();
      return;
    }
    if (!selectedItem) return;
    if (ev.key === "x") {
      ev.preventDefault();
      if (selectedIndex >= 0) toggleBatchSelect(selectedItem, ev.shiftKey);
      return;
    }
    if (ev.key === "o") {
      ev.preventDefault();
      void openInEditor();
      return;
    }

    if (selectedItem.answer.kind === "tags" || selectedItem.answer.kind === "conflict_choice") {
      if (ev.key === "f") {
        ev.preventDefault();
        toggleFine();
        return;
      }
      if (/^[1-9]$/.test(ev.key)) {
        ev.preventDefault();
        cycleTag(Number(ev.key) - 1);
        return;
      }
      if (ev.key === "c" || ev.key === "m") {
        const tag = (selectedItem.answer.tags ?? [])[focusedTagIndex];
        const sev = severityForKey(ev.key, selectedItem.answer.severities);
        if (tag && sev) {
          ev.preventDefault();
          setTagSeverity(tag, sev);
        }
        return;
      }
      if (ev.key === "Enter") {
        // A focused button, summary or link keeps its own Enter behaviour.
        if (!enterSavesTags(target)) return;
        ev.preventDefault();
        void saveCurrentTags();
      }
    } else if (selectedItem.answer.kind === "binary") {
      if (!canRuleByKey(selectedId, tabItems.map((it) => getTriageItemId(it)))) return;
      if (ev.key === "y") {
        ev.preventDefault();
        void submitAnswer({ value: selectedItem.answer.positive });
      } else if (ev.key === "n") {
        ev.preventDefault();
        void submitAnswer({ value: selectedItem.answer.negative });
      }
    }
  }

  onMount(() => {
    const ch = channelFactory
      ? channelFactory()
      : createRulingChannelForRuntime({
          expectedMode: "triage",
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
        const curList = ch.snapshot.items as TriageRulingItem[];
        if (!selectedId && curList.length > 0) {
          selectItemById(getTriageItemId(curList[0]!));
        }
        // The first live or offline report can bring saved answers the embedded packet lacked.
        // Re-sync the shown draft from them once; never again, so typing is not overwritten.
        if (isFirstSavedAnswerReport(savedAnswersLoaded, ch.status, true)) {
          savedAnswersLoaded = true;
          const shown = curList.find((it) => getTriageItemId(it) === selectedId);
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

<div class="wb-root" data-epistemic-mode="triage" bind:this={rootEl}>
  <RulingLayout
    groups={layoutGroups}
    {activeTab}
    onTab={selectTab}
    selectedId={selectedItem ? getTriageItemId(selectedItem) : null}
    onSelect={selectFromFeed}
    {open}
    onBack={() => (open = false)}
    title={packetTitle ?? "Triage & Audit Workbench"}
    progress={{ done: doneCount, total: items.length }}
    narrow={narrow}
    sourceOf={(entry) => entry.item.adapter}
    toRuleCount={openCount}
    bind:toolsOpen={filtersOpen}
    {activeFilterCount}
  >
  {#snippet chrome()}
    <span class="wb-mode-badge triage">Triage Mode</span>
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
        <button type="button" class="wb-btn-sm" onclick={() => channel?.nextPage?.()}>
          Load next ({snapshot.remaining_count} remaining)
        </button>
      {/if}
      {#if canDownloadLabels(status, channel)}
        <button type="button" class="wb-btn-sm" onclick={() => channel?.downloadLabels?.()}>
          Download labels.json
        </button>
      {/if}
      <button type="button" class="wb-btn-sm" onclick={() => (showShortcuts = true)}>
        ? Shortcuts
      </button>
    </div>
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
      placeholder="Search text, quote, reason, or id (/)"
      aria-label="Search triage queue"
    />
    <select class="wb-select" bind:value={deckFilter} aria-label="Filter by deck">
      <option value="">All decks</option>
      {#each facetOpts.decks as d (d)}<option value={d}>{d}</option>{/each}
    </select>
    <select class="wb-select" bind:value={surfaceFilter} aria-label="Filter by surface">
      <option value="">All surfaces</option>
      {#each facetOpts.surfaces as s (s)}<option value={s}>{s}</option>{/each}
    </select>
    <select class="wb-select" bind:value={adapterFilter} aria-label="Filter by adapter">
      <option value="">All adapters</option>
      {#each facetOpts.adapters as a (a)}<option value={a}>{a}</option>{/each}
    </select>
    <select class="wb-select" bind:value={statusFilter} aria-label="Filter by answer status">
      <option value="">All statuses</option>
      <option value="unruled">unruled</option>
      <option value="ruled">ruled</option>
      <option value="skipped">skipped</option>
    </select>
    <select class="wb-select" bind:value={severityFilter} aria-label="Filter by severity">
      <option value="">All severities</option>
      {#each facetOpts.severities as sev (sev)}<option value={sev}>{sev}</option>{/each}
    </select>
    <select class="wb-select" bind:value={tagFilter} aria-label="Filter by tag">
      <option value="">All tags</option>
      {#each facetOpts.tags as t (t)}<option value={t}>{t}</option>{/each}
    </select>
    <select class="wb-select" bind:value={sourceFilter} aria-label="Filter by source">
      <option value="">All sources</option>
      {#each facetOpts.sources as src (src)}<option value={src}>{src}</option>{/each}
    </select>
    <select class="wb-select" bind:value={disagreementFilter} aria-label="Filter by disagreement">
      <option value="">All disagreements</option>
      {#each facetOpts.disagreements as dis (dis)}<option value={dis}>{dis}</option>{/each}
    </select>
    <select class="wb-select" bind:value={clusterFilter} aria-label="Filter by pattern cluster">
      <option value="">All clusters</option>
      {#each facetOpts.clusters as c (c)}<option value={c}>{c}</option>{/each}
    </select>
    <select class="wb-select" bind:value={probeFilter} aria-label="Filter by probe status">
      <option value="">All items (probe + finding)</option>
      <option value="probe">probe</option>
      <option value="finding">finding</option>
    </select>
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
  {#if editorHint}
    <div class="wb-banner" role="status">{editorHint}</div>
  {/if}
  {#if justRuled}
    {@const jtext = justRuled.item.show.text ?? ""}
    <div class="wb-banner wb-reveal" data-suggestion-agreement={justRuled.view.agreement} role="status">
      <div><strong>Just ruled:</strong> {jtext.slice(0, 90)}{jtext.length > 90 ? "…" : ""}</div>
      <div>
        <strong>Suggested:</strong> {justRuled.view.text}
        {#if justRuled.view.agreement !== "unknown"}
          <span class={`wb-chip ${justRuled.view.agreement === "agree" ? "ok" : "warn"}`}>
            {justRuled.view.agreement === "agree" ? "same as your ruling" : "differs from your ruling"}
          </span>
        {/if}
      </div>
      <button type="button" class="wb-btn-sm" onclick={() => (lastRuledId = null)}>Dismiss</button>
    </div>
  {/if}

  {#if batchSelected.size > 0}
    <section class="wb-batch-bar" aria-label="Safe batch actions">
      <strong>{batchSelected.size} selected</strong>
      {#if batchItems.every((it) => getTriageMeta(it)?.batch_kind === "promote_relayed" && getTriageWorkflowStatus(it, answers) === "relayed")}
        <button
          type="button"
          class="wb-btn-sm primary"
          disabled={!canRule || busy}
          onclick={() => void runBatchAction("promote_relayed")}
        >
          Promote unambiguous relayed ({batchSelected.size})
        </button>
      {/if}
      {#if batchItems.every((it) => it.answer.kind === "ack")}
        <button
          type="button"
          class="wb-btn-sm primary"
          disabled={!canRule || busy}
          onclick={() => void runBatchAction("ack_feedback")}
        >
          Acknowledge selected ({batchSelected.size})
        </button>
      {/if}
      {#if batchItems.every((it) => getTriageMeta(it)?.batch_kind === "classify")}
        <select class="wb-select" bind:value={batchClassification} aria-label="Batch classification">
          <option value="fixed">fixed</option>
          <option value="false_positive">false_positive</option>
          <option value="accepted">accepted</option>
        </select>
        <button
          type="button"
          class="wb-btn-sm primary"
          disabled={!canRule || busy}
          onclick={() => void runBatchAction("classify_reader_text")}
        >
          Classify selected ({batchSelected.size})
        </button>
      {/if}
      <button type="button" class="wb-btn-sm" onclick={() => (batchSelected = new Set())}>
        Clear selection
      </button>
    </section>
  {/if}
  {/snippet}

  {#snippet rowAction(entry)}
    {@const id = entry.id}
    {@const eligible = isBatchEligible(entry.item, answers)}
    <label class="wb-checkbox-cell">
      <input
        type="checkbox"
        checked={batchSelected.has(id)}
        disabled={!eligible}
        aria-label={`Select ${id} for batch action`}
        title={eligible ? "Select for batch action (x)" : "Batch disabled for conflicts or non-batchable items"}
        onclick={(e) => toggleBatchSelect(entry.item, (e as MouseEvent).shiftKey)}
      />
    </label>
  {/snippet}

  {#snippet row(entry, ctx)}
    {@const item = entry.item}
    {@const id = entry.id}
    {@const wfStatus = getTriageWorkflowStatus(item, answers)}
    {@const meta = getTriageMeta(item)}
    {@const deck = getTriageDeck(item)}
    {@const surface = getTriageSurface(item)}
    {@const chosenRaw = choicesFor(item.answer).length > 0 ? chosenValue(answers[id]) : null}
    {@const rowSuggestion = suggestionView(item)}
    {#if ctx.current}
      <div class="wb-queue-source">{sourceLine(item.adapter, id, meta?.source)}</div>
    {/if}
    <div class="wb-queue-row-meta">
      {#if wfStatus === "conflict" || wfStatus === "relayed"}
        <span class={`wb-chip ${wfStatus === "conflict" ? "bad" : "warn"}`}>
          {wfStatus}
        </span>
      {/if}
      {#if chosenRaw !== null}
        <span class="wb-chip ok" data-chosen={chosenRaw}>{chosenLabel(item.answer, answers[id])}</span>
      {/if}
      {#if rowSuggestion?.revealed}
        <span
          class={`wb-chip ${rowSuggestion.agreement === "agree" ? "ok" : rowSuggestion.agreement === "differ" ? "warn" : ""}`.trim()}
          data-suggestion-agreement={rowSuggestion.agreement}
        >
          Suggested: {rowSuggestion.label ?? "see note"}{rowSuggestion.agreement === "agree" ? " (same)" : rowSuggestion.agreement === "differ" ? " (differs)" : ""}
        </span>
      {/if}
      {#if meta?.tag}<span class="wb-chip accent">{meta.tag}</span>{/if}
      {#if meta?.severity}
        <span class={`wb-chip ${meta.severity === "clear" ? "bad" : "warn"}`}>
          {meta.severity}
        </span>
      {/if}
      {#if meta?.disagreement}<span class="wb-chip">{meta.disagreement}</span>{/if}
      {#if meta?.source_freshness && (meta.source_freshness.state === "stale" || meta.source_freshness.state === "error")}
        <span
          class={`wb-chip ${freshnessChipClass(meta.source_freshness.state)}`}
          data-freshness-state={meta.source_freshness.state}
        >
          {getFreshnessBadgeLabel(meta.source_freshness)}
        </span>
      {/if}
      {#if deck}<span>{deck}</span>{/if}
      {#if surface}<span>{surface}</span>{/if}
    </div>
    <div class={ctx.current ? "wb-queue-snippet wb-queue-snippet-full" : "wb-queue-snippet"}>
      {item.show.text ?? "(visual/triage item)"}
    </div>
  {/snippet}

  {#snippet verdicts(entry)}
    {@const item = entry.item}
    {#if isSingleTap(item)}
      <VerdictGroup
        choices={choicesFor(item.answer)}
        primary={primaryOf(item.answer)}
        chosen={chosenValue(answers[entry.id])}
        size="compact"
        disabled={!canRule || busy}
        irreversible={item.answer.kind === "preview" ? [] : (item.answer.irreversible ?? [])}
        onChoose={(choice) =>
          ruleIfSelected(
            entry.id,
            selectedItem ? getTriageItemId(selectedItem) : null,
            () => void submitAnswer(payloadFor(item, choice)),
            selectFromFeed,
          )}
      />
    {:else}
      <button type="button" class="wb-btn rl-open-btn" onclick={() => selectFromFeed(entry.id)}>Open</button>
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
        <p class="wb-muted">Select an item from the queue to triage.</p>
      {:else}
        {@const itemId = getTriageItemId(selectedItem)}
        {@const deck = getTriageDeck(selectedItem)}
        {@const surface = getTriageSurface(selectedItem)}
        {@const wfStatus = getTriageWorkflowStatus(selectedItem, answers)}
        <div class="wb-detail-header">
          <div class="wb-queue-row-meta">
            <span class="wb-chip">{selectedItem.adapter}</span>
            <span class="wb-chip warn">{wfStatus}</span>
            {#if deck}<span class="wb-chip accent">{deck}</span>{/if}
            {#if surface}<span class="wb-chip">{surface}</span>{/if}
            {#if selectedMeta?.tag}<span class="wb-chip accent">{selectedMeta.tag}</span>{/if}
            {#if selectedMeta?.severity}
              <span class={`wb-chip ${selectedMeta.severity === "clear" ? "bad" : "warn"}`}>
                {selectedMeta.severity}
              </span>
            {/if}
            {#if selectedMeta?.source}<span class="wb-chip">{selectedMeta.source}</span>{/if}
            {#if selectedMeta?.is_probe || selectedItem.is_probe}
              <span class="wb-chip">probe</span>
            {/if}
            {#if selectedMeta?.source_freshness}
              <span
                class={`wb-chip ${freshnessChipClass(selectedMeta.source_freshness.state)}`}
                data-freshness-state={selectedMeta.source_freshness.state}
              >
                source: {getFreshnessBadgeLabel(selectedMeta.source_freshness)}
              </span>
            {/if}
          </div>
          <div class="wb-action-row">
            {#if selectedMeta?.editor_ref || channel?.getEditorLink}
              <button
                type="button"
                class="wb-btn-sm"
                onclick={() => void openInEditor()}
              >
                Open in Editor [o]
              </button>
            {/if}
            <span class="wb-muted">Item {selectedIndex + 1} of {filteredItems.length}</span>
          </div>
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

        {#if selectedSuggestion?.revealed}
          <div class="wb-reveal" data-suggestion-agreement={selectedSuggestion.agreement} role="status">
            <strong>Suggested:</strong> {selectedSuggestion.text}
            {#if selectedSuggestion.agreement !== "unknown"}
              <span class={`wb-chip ${selectedSuggestion.agreement === "agree" ? "ok" : "warn"}`}>
                {selectedSuggestion.agreement === "agree" ? "same as your ruling" : "differs from your ruling"}
              </span>
            {/if}
          </div>
        {/if}
        {#if selectedMeta && (selectedMeta.quote || selectedMeta.reason || drawerSuggestion || selectedMeta.detector_rules?.length || selectedMeta.pattern_cluster)}
          <details class="wb-meta-details">
            <summary>Details</summary>
            <div class="wb-triage-drawer" aria-label="Diagnostic triage context">
            {#if selectedMeta.quote}
              <div><strong>Judge quote:</strong> <code>{selectedMeta.quote}</code></div>
            {/if}
            {#if selectedMeta.reason}
              <div><strong>Reason:</strong> {selectedMeta.reason}</div>
            {/if}
            {#if drawerSuggestion}
              <div><strong>Suggestion:</strong> {drawerSuggestion}</div>
            {/if}
            {#if selectedMeta.detector_rules?.length}
              <div><strong>Detector rules:</strong> <code>{selectedMeta.detector_rules.join(", ")}</code></div>
            {/if}
            {#if selectedMeta.pattern_cluster}
              {@const pc = selectedMeta.pattern_cluster}
              <div>
                <strong>Pattern cluster:</strong>
                {pc.label ?? pc.cluster_id ?? pc.tag}
                {#if pc.sentence_shape} · shape: <code>{pc.sentence_shape}</code>{/if}
                {#if typeof pc.n === "number"} · n={pc.n}{/if}
                {#if typeof pc.n_clear === "number"} (clear={pc.n_clear}, mild={pc.n_mild ?? 0}){/if}
                {#if typeof pc.cohort_share === "number"} · share={(pc.cohort_share * 100).toFixed(1)}%{/if}
              </div>
            {/if}
            </div>
          </details>
        {/if}
        {#if selectedMeta && (selectedMeta.source_freshness || selectedMeta.relayed_candidates?.length)}
          <div class="wb-triage-drawer wb-warnings">
            {#if selectedMeta.source_freshness}
              {@const sf = selectedMeta.source_freshness}
              <div class="wb-freshness-detail" data-freshness-state={sf.state}>
                <div>
                  <strong>Source freshness:</strong>
                  <span class={`wb-chip ${freshnessChipClass(sf.state)}`}>{getFreshnessBadgeLabel(sf)}</span>
                  <span> · figure <code>{sf.figure_id}</code></span>
                </div>
                {#if sf.source_path}
                  <div><strong>Source path:</strong> <code>{sf.source_path}</code></div>
                {/if}
                {#if sf.pinned_sha256 || sf.current_sha256}
                  <div>
                    <strong>Digest:</strong>
                    {#if sf.pinned_sha256}
                      pinned <code>{sf.pinned_sha256.slice(0, 12)}</code>
                    {/if}
                    {#if sf.current_sha256}
                      · current <code>{sf.current_sha256.slice(0, 12)}</code>
                    {/if}
                  </div>
                {/if}
                {#if sf.failed_assertions?.length}
                  <div>
                    <strong>Failed count assertions ({sf.failed_assertions.length}):</strong>
                    <ul>
                      {#each sf.failed_assertions as fa (fa.name)}
                        <li>
                          <code>{fa.name}</code>: expected {fa.op === "eq" ? "" : `${fa.op} `}{fa.expected}, actual {fa.actual}
                        </li>
                      {/each}
                    </ul>
                  </div>
                {/if}
                {#if sf.failed_series_assertions?.length}
                  <div>
                    <strong>Failed series assertions ({sf.failed_series_assertions.length}):</strong>
                    <ul>
                      {#each sf.failed_series_assertions as fa (fa.name)}
                        <li>
                          <code>{fa.name}</code>{formatSeriesAssertionSummary(fa)}
                        </li>
                      {/each}
                    </ul>
                  </div>
                {/if}
                {#if sf.errors?.length}
                  <div>
                    <strong>Source errors:</strong>
                    <ul>
                      {#each sf.errors as err, idx (idx)}
                        <li>{err}</li>
                      {/each}
                    </ul>
                  </div>
                {/if}
              </div>
            {/if}
            {#if selectedMeta.relayed_candidates?.length}
              <div>
                <strong>Relayed candidates ({selectedMeta.relayed_candidates.length}):</strong>
                <div style="display: flex; flex-direction: column; gap: 6px; margin-top: 6px;">
                  {#each selectedMeta.relayed_candidates as cand (cand.ruling_id)}
                    <div class="wb-waiver-row">
                      <div>
                        <code>{cand.ruling_id}</code>
                        {#if cand.verdicts}
                          <span> · verdicts: <code>{JSON.stringify(cand.verdicts)}</code></span>
                        {/if}
                        {#if cand.rewrite ?? cand.owner_rewrite}
                          <div class="wb-muted">Rewrite: {cand.rewrite ?? cand.owner_rewrite}</div>
                        {/if}
                      </div>
                      <button
                        type="button"
                        class="wb-btn-sm primary"
                        disabled={!canRule || busy}
                        onclick={() => void acceptCandidate(cand)}
                      >
                        Promote candidate
                      </button>
                    </div>
                  {/each}
                </div>
              </div>
            {/if}
          </div>
        {/if}

        <section class="wb-ruling" aria-label="Your ruling">
        <h2 class="wb-region-title">Your ruling</h2>
        {#if selectedItem.answer.kind === "tags" || selectedItem.answer.kind === "conflict_choice"}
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
              <button type="button" class="wb-btn" disabled={!canRule || busy} onclick={skipCurrent}>
                Decide later [s]
              </button>
            </div>
            <div class="wb-dim-list" role="group" aria-label="Rubric tags">
              {#each selectedItem.answer.tags ?? [] as t, idx (t)}
                {@const curVal = tagDraft[t]}
                <div class={`wb-dim-row ${focusedTagIndex === idx ? "focused" : ""}`.trim()}>
                  <span class="wb-dim-name">{idx + 1}. {t}</span>
                  <div class="wb-seg-group">
                    {#each selectedItem.answer.severities ?? ["clear", "mild"] as sev (sev)}
                      <button
                        type="button"
                        class="wb-seg-btn"
                        aria-pressed={curVal === sev}
                        disabled={!canRule || busy}
                        onclick={() => setTagSeverity(t, sev)}
                      >
                        {sev}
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
                disabled={!canRule || busy || (!fineDraft && Object.keys(tagDraft).length === 0)}
                onclick={() => void saveCurrentTags()}
              >
                {busy ? "Saving…" : "Save & Next [Enter]"}
              </button>
            </div>
          </div>
        {:else if selectedItem.answer.kind === "binary"}
          {@const savedVal = chosenValue(answers[itemId])}
          <div class="wb-controls">
            <VerdictGroup
              choices={choicesFor(selectedItem.answer)}
              primary={primaryOf(selectedItem.answer)}
              chosen={savedVal}
              size="large"
              hints={{ [selectedItem.answer.positive]: "y", [selectedItem.answer.negative]: "n" }}
              disabled={!canRule || busy}
              irreversible={selectedItem.answer.irreversible ?? []}
              onChoose={(choice) => void submitAnswer(choice.payload)}
            />
            <div class="rl-decide">
              <button type="button" class="wb-btn" disabled={!canRule || busy} onclick={skipCurrent}>
                Decide later [s]
              </button>
            </div>
          </div>
        {:else if selectedItem.answer.kind === "ack"}
          {@const ackActions = selectedItem.answer.actions ?? ["ack"]}
          {@const needsQuote = getTriageMeta(selectedItem)?.needs_quote === true || ackActions.includes("dismiss_feedback") || ackActions.includes("resolve_feedback")}
          <div class="wb-controls">
            {#if selectedItem.answer.feedback_kind === "algedonic"}
              <span class="wb-chip bad">Algedonic alarm (owner confirmation required)</span>
            {/if}
            {#if needsQuote}
              <label class="wb-pane-label" for="wb-flow-ack-quote">Verbatim quote</label>
              <input
                id="wb-flow-ack-quote"
                type="text"
                class="wb-input"
                bind:value={quoteDraft}
                placeholder="Verbatim quote from storyboard/slide…"
                disabled={!canRule || busy}
              />
            {/if}
            <textarea
              class="wb-textarea"
              rows="2"
              bind:value={noteDraft}
              placeholder="Optional resolution note…"
              disabled={!canRule || busy}
            ></textarea>
            <VerdictGroup
              choices={choicesFor(selectedItem.answer)}
              primary={primaryOf(selectedItem.answer)}
              chosen={chosenValue(answers[itemId])}
              size="large"
              disabled={!canRule || busy}
              irreversible={selectedItem.answer.irreversible ?? []}
              onChoose={(choice) => void submitAnswer(payloadFor(selectedItem!, choice))}
            />
            <div class="rl-decide">
              <button type="button" class="wb-btn" disabled={!canRule || busy} onclick={skipCurrent}>
                Decide later [s]
              </button>
            </div>
          </div>
        {:else if selectedItem.answer.kind === "approve"}
          {@const repinRunId = selectedItem.show.run_id ?? selectedMeta?.run_id}
          {@const repinOutput = selectedItem.show.output_path ?? selectedMeta?.output_path}
          {@const repinSha = selectedItem.show.sha256 ?? selectedMeta?.sha256}
          {@const repinFresh = selectedItem.show.fresh ?? selectedMeta?.fresh}
          {@const approveActions = selectedItem.answer.actions?.length ? selectedItem.answer.actions : ["approve", "dismiss"]}
          {@const isFlowLock = getTriageMeta(selectedItem)?.flow_lock === true || approveActions.some((a) => a.startsWith("lock_") || a === "reapprove")}
          <div class="wb-controls">
            {#if repinRunId || repinOutput || repinSha}
              <div class="wb-triage-drawer">
                {#if repinRunId}<div><strong>Run:</strong> <code>{repinRunId}</code></div>{/if}
                {#if repinOutput}<div><strong>Output:</strong> <code>{repinOutput}</code></div>{/if}
                {#if repinSha}<div><strong>SHA256:</strong> <code>{repinSha}</code></div>{/if}
                {#if repinFresh !== undefined}
                  <div><span class={`wb-chip ${repinFresh ? "ok" : "warn"}`}>{repinFresh ? "fresh" : "stale"}</span></div>
                {/if}
              </div>
            {/if}
            {#if selectedItem.answer.candidates?.length}
              <label class="wb-pane-label" for="wb-fig-picker">Target figure (.figure.toml)</label>
              <select id="wb-fig-picker" class="wb-select" bind:value={selectedFigureId}>
                {#if unavailableFigureId}
                  <option value="" disabled>{unavailableFigureId} (no longer available)</option>
                {/if}
                {#each selectedItem.answer.candidates as cand (cand.figure_id)}
                  <option value={cand.figure_id}>{cand.figure_id}{cand.title ? ` — ${cand.title}` : ""}</option>
                {/each}
              </select>
            {/if}
            {#if isFlowLock}
              <label class="wb-pane-label" for="wb-flow-lock-quote">Lock quote</label>
              <input
                id="wb-flow-lock-quote"
                type="text"
                class="wb-input"
                bind:value={quoteDraft}
                placeholder="Verbatim approval quote…"
                disabled={!canRule || busy}
              />
              <div class="wb-rewrite-grid">
                <div class="wb-rewrite-pane">
                  <label class="wb-pane-label" for="wb-flow-reviewed">Reviewed</label>
                  <input
                    id="wb-flow-reviewed"
                    type="text"
                    class="wb-input"
                    bind:value={reviewedDraft}
                    placeholder="Reviewed ref (outline/visuals)…"
                    disabled={!canRule || busy}
                  />
                </div>
                <div class="wb-rewrite-pane">
                  <label class="wb-pane-label" for="wb-flow-candidate">Candidate</label>
                  <input
                    id="wb-flow-candidate"
                    type="text"
                    class="wb-input"
                    bind:value={candidateDraft}
                    placeholder="Candidate ref (outline/visuals)…"
                    disabled={!canRule || busy}
                  />
                </div>
              </div>
            {/if}
            <VerdictGroup
              choices={choicesFor(selectedItem.answer)}
              primary={primaryOf(selectedItem.answer)}
              chosen={chosenValue(answers[itemId])}
              size="large"
              disabled={!canRule || busy}
              disabledValues={selectedFigureId ? [] : ["graduate_to_figure"]}
              irreversible={selectedItem.answer.irreversible ?? []}
              onChoose={(choice) => void submitAnswer(payloadFor(selectedItem!, choice))}
            />
            <div class="rl-decide">
              <button type="button" class="wb-btn" disabled={!canRule || busy} onclick={skipCurrent}>
                Decide later [s]
              </button>
            </div>
          </div>
        {:else if selectedItem.answer.kind === "classify"}
          {@const rtRule = selectedItem.show.rule ?? selectedMeta?.rule}
          {@const rtMatch = selectedItem.show.match ?? selectedMeta?.match}
          {@const rtField = selectedItem.show.field ?? selectedMeta?.field}
          {@const rtPanel = selectedItem.show.panel ?? selectedMeta?.panel}
          <div class="wb-controls">
            {#if rtRule || rtMatch || rtField || rtPanel}
              <div class="wb-triage-drawer">
                {#if rtRule}<div><strong>Rule:</strong> <code>{rtRule}</code></div>{/if}
                {#if rtMatch}<div><strong>Match:</strong> <code>{rtMatch}</code></div>{/if}
                {#if rtField}<div><strong>Field:</strong> <code>{rtField}</code></div>{/if}
                {#if rtPanel}<div><strong>Panel:</strong> <code>{rtPanel}</code></div>{/if}
              </div>
            {/if}
            <VerdictGroup
              choices={choicesFor(selectedItem.answer)}
              primary={primaryOf(selectedItem.answer)}
              chosen={chosenValue(answers[itemId])}
              size="large"
              disabled={!canRule || busy}
              irreversible={selectedItem.answer.irreversible ?? []}
              onChoose={(choice) => void submitAnswer(choice.payload)}
            />
            <div class="rl-decide">
              <button type="button" class="wb-btn" disabled={!canRule || busy} onclick={skipCurrent}>
                Decide later [s]
              </button>
            </div>
          </div>
        {:else if selectedItem.answer.kind === "preview"}
          {@const cliCmd = (selectedItem.answer.command ?? selectedMeta?.cli_command ?? "").trim()}
          {#if cliCmd}
            <div class="wb-waiver-row">
              <div>
                <div class="wb-muted">Read-only CLI command (run with <code>!</code> prefix in terminal):</div>
                <code class="wb-cmd-code">{cliCmd}</code>
              </div>
              <button
                type="button"
                class="wb-btn-sm"
                onclick={() => {
                  if (typeof navigator !== "undefined" && navigator.clipboard && cliCmd) {
                    void navigator.clipboard.writeText(cliCmd);
                    copiedCommand = true;
                    setTimeout(() => (copiedCommand = false), 2000);
                  }
                }}
              >
                {copiedCommand ? "Copied" : "Copy command"}
              </button>
            </div>
          {:else}
            <div class="wb-banner" role="status">
              Read-only audit item (already owner-confirmed).
            </div>
          {/if}
        {/if}
        </section>

        <WaiversPreview waivers={allWaivers} />
      {/if}
    </section>
  {/snippet}
  </RulingLayout>

  <KeyboardLegend open={showShortcuts} mode="triage" onClose={() => (showShortcuts = false)} />
</div>
