<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { createRulingChannelForRuntime } from "../channel-factory";
  import { isFirstSavedAnswerReport } from "../draft-state";
  import { canDownloadLabels } from "../labels-download";
  import {
    browserMatchMedia,
    initialNarrow,
    watchNarrow,
  } from "../layout";
  import type { RuleResult, RulingChannel, RulingPacket, SavedAnswerEntry, WorkbenchSnapshot } from "../types";
  import { answerValue, asChoiceList } from "./answer";
  import { registerAnswerSurfaces } from "./components/answers";
  import { sheetCountOf, sheetItemsOf } from "./item-adapt";
  import { isSafeUrl, loadPacket } from "./load";
  import {
    channelPacketFromV2,
    itemById,
    rulingStateFromEntry,
    rulingValueOf,
    savedAnswerOf,
    savedAnswersOf,
  } from "./shell-save";
  import { createItemSurface, type ItemSurface, type SurfaceAction } from "./surface";
  import type { ItemV2, PacketV2, RulingState } from "./types";
  import { keyMap } from "./views/view-model";
  import ViewHost from "./views/ViewHost.svelte";

  interface Props {
    packet: PacketV2;
    channelFactory?: () => RulingChannel;
    touch?: boolean;
  }

  type SaveJob = {
    itemId: string;
    answer: Record<string, unknown>;
    rewrite: string | null;
    note: string | undefined;
  };

  type UndoEntry = {
    itemId: string;
    previous: RulingState;
    previousEntry: SavedAnswerEntry | undefined;
  };
  type QueueItem = { kind: "save"; job: SaveJob } | { kind: "undo" } | { kind: "batch"; jobs: SaveJob[] };

  let { packet: packetProp, channelFactory, touch: touchProp }: Props = $props();

  let packet = $state.raw(JSON.parse(JSON.stringify(packetProp)) as PacketV2);

  registerAnswerSurfaces();

  let states = $state<Map<string, RulingState>>(new Map());
  const surfaces = new Map<string, ItemSurface>();
  let channel = $state.raw<RulingChannel | null>(null);
  let detectedTouch = $state(initialNarrow(browserMatchMedia()));
  const touch = $derived(touchProp ?? detectedTouch);
  let saveError = $state<string | null>(null);
  let undoNotice = $state<string | null>(null);
  let editorHint = $state<string | null>(null);
  let showShortcuts = $state(false);
  let currentItem = $state<ItemV2 | null>(null);
  let channelStatus = $state<string>("");
  let accessNote = $state("");
  let remainingCount = $state(0);
  let totalOpenCount = $state(0);
  let stillOpenCount = $state<number | undefined>(undefined);
  let shownCount = $derived(packet.items.length);

  let busy = false;
  let savedAnswersLoaded = false;
  const undoStack: UndoEntry[][] = [];
  const queue: QueueItem[] = [];
  const sheetItems = $derived(sheetItemsOf(packet));
  const sheetCount = $derived(sheetCountOf(packet));
  const sheetHeading = $derived(
    `${sheetCount} ${sheetCount === 1 ? "item needs" : "items need"} the offline sheet`,
  );
  const packetTitle = $derived(
    typeof packet.title === "string" && packet.title.trim() !== "" ? packet.title : null,
  );
  const showEditor = $derived(
    packet.epistemic_mode === "triage" &&
      (channel === null || typeof channel.getEditorLink === "function"),
  );
  const showDownload = $derived(canDownloadLabels(channelStatus as never, channel));
  const showPaging = $derived(remainingCount > 0);
  const canLoadNext = $derived(remainingCount > 0 && typeof channel?.nextPage === "function");

  function currentState(itemId: string): RulingState {
    return states.get(itemId) ?? { status: "unruled", value: null };
  }

  function applyState(itemId: string, state: RulingState): void {
    const next = new Map(states);
    next.set(itemId, state);
    states = next;
    surfaces.get(itemId)?.setRuling(state);
  }

  function seedFromAnswers(answers: Record<string, SavedAnswerEntry>): void {
    for (const [itemId, entry] of Object.entries(answers)) {
      if (!entry?.answer) continue;
      applyState(itemId, rulingStateFromEntry(entry));
    }
  }

  function channelErrorText(ch: RulingChannel, res?: RuleResult, thrown?: unknown): string {
    if (thrown !== undefined) {
      return thrown instanceof Error ? thrown.message : String(thrown);
    }
    if (typeof res?.error === "string" && res.error !== "") return res.error;
    if (typeof ch.lastError === "string" && ch.lastError !== "") return ch.lastError;
    if (typeof res?.reason === "string" && res.reason !== "") return res.reason;
    if (typeof ch.accessNote === "string" && ch.accessNote !== "") return ch.accessNote;
    return "Save failed";
  }

  function enqueueSave(job: SaveJob): void {
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const item = queue[i];
      if (item?.kind === "save" && item.job.itemId === job.itemId) queue.splice(i, 1);
    }
    queue.push({ kind: "save", job });
  }

  function onSurfaceAction(itemId: string, action: SurfaceAction): void {
    if (action.name !== "rule") return;
    const item = itemById(packet, itemId);
    if (!item) return;
    const note = action.context.note;
    const rewrite =
      action.context.rewrite === undefined ? null : (action.context.rewrite as string | null);
    const answer = savedAnswerOf(item.ruling, action.context.value, note ?? null);
    void saveAnswer(itemId, answer, rewrite, typeof note === "string" ? note : undefined);
  }

  function mountItems(next: PacketV2): void {
    surfaces.clear();
    states = new Map();
    for (const item of next.items) {
      surfaces.set(
        item.item_id,
        createItemSurface(item, {
          mode: next.epistemic_mode,
          onAction: (action) => onSurfaceAction(item.item_id, action),
        }),
      );
      applyState(item.item_id, { status: "unruled", value: null });
    }
    seedFromAnswers(savedAnswersOf(next));
  }

  untrack(() => {
    mountItems(packet);
  });

  function rawFromSnapshot(snap: WorkbenchSnapshot): unknown {
    const embedded = snap.packet as (RulingPacket & { schema?: string }) | undefined;
    if (embedded && embedded.schema === "doquet/2") {
      return {
        ...embedded,
        answers: snap.answers,
        revs: snap.revs,
        packet_id: snap.packet_id,
        epistemic_mode: snap.epistemic_mode,
      };
    }
    return {
      ...(embedded ?? {}),
      packet_id: snap.packet_id,
      created_at: embedded?.created_at ?? "",
      epistemic_mode: snap.epistemic_mode,
      origin: embedded?.origin ?? {
        host: "",
        store_kind: "",
        store_path: "",
        session_id: "",
        task_id: "",
      },
      items: snap.items,
      answers: snap.answers,
      revs: snap.revs,
    };
  }

  function applySnapshotCounts(snap: WorkbenchSnapshot | null): void {
    remainingCount = snap?.remaining_count ?? 0;
    totalOpenCount = snap?.total_open_count ?? packet.items.length;
    stillOpenCount = snap?.still_open_count;
  }

  function reseedFromSnapshot(snap: WorkbenchSnapshot): void {
    const loaded = loadPacket(rawFromSnapshot(snap));
    if (!loaded.ok) {
      saveError = loaded.errors[0]?.message ?? "Could not load the next page";
      return;
    }
    packet = loaded.packet;
    mountItems(packet);
    applySnapshotCounts(snap);
  }

  async function pump(): Promise<void> {
    if (busy) return;
    const next = queue.shift();
    if (!next) return;
    if (next.kind === "save") await executeSave(next.job);
    else if (next.kind === "batch") await executeBatch(next.jobs);
    else await executeUndo();
  }

  async function executeSave(job: SaveJob): Promise<void> {
    const item = itemById(packet, job.itemId);
    const ch = channel;
    if (!item || !ch || !ch.canRule || !ch.snapshot) {
      saveError = ch ? channelErrorText(ch) : "Save failed";
      await pump();
      return;
    }
    const previous = currentState(job.itemId);
    const previousEntry = ch.snapshot.answers[job.itemId];
    busy = true;
    try {
      const res = await ch.submitRule({
        client_id: job.itemId,
        packet_id: ch.snapshot.packet_id,
        inputs_sha256: item.inputs_sha256,
        expected_rev: ch.snapshot.revs[job.itemId] ?? 0,
        answer: job.answer,
        rewrite: job.rewrite,
      });
      if (!res.ok) {
        saveError = channelErrorText(ch, res);
        return;
      }
      const saved = ch.snapshot?.answers[job.itemId];
      const skipped = job.answer.skipped === true;
      applyState(job.itemId, saved?.answer
        ? rulingStateFromEntry(saved)
        : {
            status: skipped ? "skipped" : "ruled",
            value: skipped ? null : rulingValueOf(job.answer),
            ...(job.note !== undefined ? { note: job.note } : {}),
          });
      undoStack.push([{ itemId: job.itemId, previous, previousEntry }]);
      saveError = null;
      undoNotice = null;
    } catch (err) {
      saveError = channelErrorText(ch, undefined, err);
    } finally {
      busy = false;
      await pump();
    }
  }

  async function saveAnswer(
    itemId: string,
    answer: Record<string, unknown>,
    rewrite: string | null,
    note: string | undefined,
  ): Promise<void> {
    const job = { itemId, answer, rewrite, note };
    if (busy) {
      enqueueSave(job);
      return;
    }
    await executeSave(job);
  }

  function onRule(itemId: string, ruling: { value: unknown; note: string | undefined }): void {
    const item = itemById(packet, itemId);
    if (!item) return;
    let payload: unknown = ruling.value;
    if (item.ruling.kind === "choice" && typeof ruling.value === "string") {
      payload = answerValue(item.ruling, { kind: "choice", value: ruling.value });
    }
    const answer = savedAnswerOf(item.ruling, payload, ruling.note ?? null);
    void saveAnswer(itemId, answer, null, ruling.note);
  }

  function onSkip(itemId: string): void {
    void saveAnswer(itemId, { skipped: true }, null, undefined);
  }

  function jobForChoice(itemId: string, value: unknown): SaveJob | null {
    const item = itemById(packet, itemId);
    if (!item) return null;
    let payload: unknown = value;
    if (item.ruling.kind === "choice" && typeof value === "string") {
      payload = answerValue(item.ruling, { kind: "choice", value });
    } else if (item.ruling.kind === "ack" && typeof value === "string") {
      payload = answerValue(item.ruling, { kind: "ack", action: value });
    }
    const answer = savedAnswerOf(item.ruling, payload, null);
    return { itemId, answer, rewrite: null, note: undefined };
  }

  async function executeBatch(jobs: SaveJob[]): Promise<void> {
    const frame: UndoEntry[] = [];
    for (const job of jobs) {
      const item = itemById(packet, job.itemId);
      const ch = channel;
      if (!item || !ch || !ch.canRule || !ch.snapshot) {
        saveError = ch ? channelErrorText(ch) : "Save failed";
        busy = false;
        if (frame.length > 0) undoStack.push(frame);
        await pump();
        return;
      }
      const previous = currentState(job.itemId);
      const previousEntry = ch.snapshot.answers[job.itemId];
      busy = true;
      try {
        const res = await ch.submitRule({
          client_id: job.itemId,
          packet_id: ch.snapshot.packet_id,
          inputs_sha256: item.inputs_sha256,
          expected_rev: ch.snapshot.revs[job.itemId] ?? 0,
          answer: job.answer,
          rewrite: job.rewrite,
        });
        if (!res.ok) {
          saveError = channelErrorText(ch, res);
          busy = false;
          if (frame.length > 0) undoStack.push(frame);
          await pump();
          return;
        }
        const saved = ch.snapshot?.answers[job.itemId];
        applyState(job.itemId, saved?.answer
          ? rulingStateFromEntry(saved)
          : {
              status: "ruled",
              value: rulingValueOf(job.answer),
            });
        frame.push({ itemId: job.itemId, previous, previousEntry });
        saveError = null;
        undoNotice = null;
      } catch (err) {
        saveError = channelErrorText(ch, undefined, err);
        busy = false;
        if (frame.length > 0) undoStack.push(frame);
        await pump();
        return;
      }
      busy = false;
    }
    if (frame.length > 0) undoStack.push(frame);
    await pump();
  }

  function onBatch(itemIds: string[], value: unknown): void {
    const jobs = itemIds.map((id) => jobForChoice(id, value)).filter((job): job is SaveJob => job !== null);
    if (jobs.length === 0) return;
    if (busy) {
      queue.push({ kind: "batch", jobs });
      return;
    }
    void executeBatch(jobs);
  }

  function relayedCandidateOf(item: ItemV2): {
    ruling_id?: string;
    verdicts?: Record<string, string>;
    rewrite?: string | null;
    owner_rewrite?: string | null;
  } | null {
    const agent = item.data.agent;
    if (agent === null || typeof agent !== "object" || Array.isArray(agent)) return null;
    const meta = (agent as { triage_meta?: { relayed_candidates?: unknown } }).triage_meta;
    const candidates = meta?.relayed_candidates;
    if (!Array.isArray(candidates) || candidates.length !== 1) return null;
    const cand = candidates[0];
    if (cand === null || typeof cand !== "object" || Array.isArray(cand)) return null;
    return cand as {
      ruling_id?: string;
      verdicts?: Record<string, string>;
      rewrite?: string | null;
      owner_rewrite?: string | null;
    };
  }

  async function executePromoteRelayed(itemIds: string[]): Promise<void> {
    const ch = channel;
    if (!ch || !ch.canRule || !ch.snapshot) {
      saveError = ch ? channelErrorText(ch) : "Save failed";
      await pump();
      return;
    }
    if (typeof ch.submitBatch === "function") {
      busy = true;
      try {
        const res = await ch.submitBatch({
          action: "promote_relayed",
          client_ids: itemIds,
          packet_id: ch.snapshot.packet_id,
        });
        if (!res.ok) {
          saveError = typeof res.error === "string" && res.error !== "" ? res.error : channelErrorText(ch);
          return;
        }
        for (const itemId of itemIds) {
          const saved = ch.snapshot?.answers[itemId];
          if (saved?.answer) applyState(itemId, rulingStateFromEntry(saved));
        }
        saveError = null;
      } catch (err) {
        saveError = channelErrorText(ch, undefined, err);
      } finally {
        busy = false;
        await pump();
      }
      return;
    }
    const jobs: SaveJob[] = [];
    for (const itemId of itemIds) {
      const item = itemById(packet, itemId);
      if (!item) continue;
      const cand = relayedCandidateOf(item);
      if (!cand) continue;
      jobs.push({
        itemId,
        answer: {
          tags: cand.verdicts ?? {},
          promoted_from_ruling_id: cand.ruling_id,
        },
        rewrite: cand.rewrite ?? cand.owner_rewrite ?? null,
        note: undefined,
      });
    }
    if (jobs.length === 0) return;
    await executeBatch(jobs);
  }

  function onPromoteRelayed(itemIds: string[]): void {
    if (itemIds.length === 0) return;
    void executePromoteRelayed(itemIds);
  }

  async function onLoadNext(): Promise<void> {
    const ch = channel;
    if (!ch?.nextPage) return;
    const ok = await ch.nextPage();
    if (!ok || !ch.snapshot) {
      saveError = channelErrorText(ch);
      return;
    }
    reseedFromSnapshot(ch.snapshot);
  }

  function onDownloadLabels(): void {
    channel?.downloadLabels?.();
  }

  async function onOpenEditor(itemId: string): Promise<void> {
    const ch = channel;
    if (!ch?.getEditorLink) {
      editorHint = "Editor unavailable";
      return;
    }
    const link = await ch.getEditorLink(itemId);
    if (link.available && link.url && isSafeUrl(link.url)) {
      editorHint = null;
      if (typeof window !== "undefined") {
        window.open(link.url, "_blank", "noopener,noreferrer");
      }
    } else {
      editorHint = link.hint ? `Editor not running — launch via: ! ${link.hint}` : "Editor unavailable";
    }
  }

  async function executeUndo(): Promise<void> {
    const frame = undoStack[undoStack.length - 1];
    const ch = channel;
    if (!frame || frame.length === 0 || !ch) return;
    if (!ch.canRule) {
      saveError = channelErrorText(ch);
      await pump();
      return;
    }
    busy = true;
    let firstRulingAll = true;
    try {
      for (const entry of [...frame].reverse()) {
        const item = itemById(packet, entry.itemId);
        if (!item || !ch.snapshot) {
          saveError = channelErrorText(ch);
          return;
        }
        const firstRuling = entry.previous.status === "unruled" || !entry.previousEntry?.answer;
        if (!firstRuling) firstRulingAll = false;
        const res = await ch.submitRule({
          client_id: entry.itemId,
          packet_id: ch.snapshot.packet_id,
          inputs_sha256: item.inputs_sha256,
          expected_rev: ch.snapshot.revs[entry.itemId] ?? 0,
          answer: firstRuling ? { skipped: true } : entry.previousEntry!.answer,
          rewrite: firstRuling ? null : (entry.previousEntry!.rewrite ?? null),
        });
        if (!res.ok) {
          saveError = channelErrorText(ch, res);
          return;
        }
        const saved = ch.snapshot?.answers[entry.itemId];
        if (saved?.answer) {
          applyState(entry.itemId, rulingStateFromEntry(saved));
        } else if (firstRuling) {
          applyState(entry.itemId, { status: "skipped", value: null });
        } else {
          applyState(entry.itemId, entry.previous);
        }
      }
      undoStack.pop();
      saveError = null;
      undoNotice = firstRulingAll ? "Moved to Decide later" : null;
    } catch (err) {
      saveError = channelErrorText(ch, undefined, err);
    } finally {
      busy = false;
      await pump();
    }
  }

  async function onUndo(): Promise<void> {
    if (busy) {
      queue.push({ kind: "undo" });
      return;
    }
    await executeUndo();
  }

  onMount(() => {
    const ch = channelFactory
      ? channelFactory()
      : createRulingChannelForRuntime({
          expectedMode: packet.epistemic_mode,
          initialPacket: channelPacketFromV2(packet),
        });
    channel = ch;
    channelStatus = ch.status;
    accessNote = ch.accessNote;
    applySnapshotCounts(ch.snapshot);

    const syncFromChannel = () => {
      channelStatus = ch.status;
      accessNote = ch.accessNote;
      applySnapshotCounts(ch.snapshot);
      if (!ch.snapshot) return;
      if (isFirstSavedAnswerReport(savedAnswersLoaded, ch.status, true)) {
        savedAnswersLoaded = true;
        seedFromAnswers(ch.snapshot.answers);
      }
    };

    syncFromChannel();
    const unsub = ch.subscribe(syncFromChannel);
    if (touchProp === undefined) detectedTouch = initialNarrow(browserMatchMedia());
    const stopWatching = touchProp === undefined ? watchNarrow((v) => (detectedTouch = v)) : () => {};
    return () => {
      stopWatching();
      unsub();
      ch.destroy();
      channel = null;
    };
  });

  function onShellKeydown(ev: KeyboardEvent): void {
    if (ev.key === "?" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      const target = ev.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      ev.preventDefault();
      showShortcuts = !showShortcuts;
    } else if (showShortcuts && (ev.key === "Escape" || ev.key === "?")) {
      ev.preventDefault();
      showShortcuts = false;
    }
  }

  const legendItem = $derived(currentItem ?? packet.items[0] ?? null);
  const legendKeys = $derived.by(() => {
    const rows: Array<{ keys: string; label: string }> = [];
    if (legendItem) {
      for (const [key, value] of keyMap(legendItem)) {
        const choice = legendItem.ruling.kind === "choice"
          ? legendItem.ruling.choices.find((entry) => entry.value === value)
          : undefined;
        rows.push({ keys: key, label: choice?.label ?? value });
      }
      if (legendItem.ruling.kind !== "choice") {
        for (const choice of asChoiceList(legendItem.ruling)) {
          if (choice.key) rows.push({ keys: choice.key, label: choice.label });
        }
      }
    }
    rows.push({ keys: "s", label: "Decide later" });
    rows.push({ keys: "u / z", label: "Undo" });
    rows.push({ keys: "j / k", label: "Next / previous item" });
    rows.push({ keys: "?", label: "Toggle this shortcuts dialog" });
    return rows;
  });
</script>

<svelte:window onkeydown={onShellKeydown} />

{#if packetTitle}
  <header class="v2-shell-head">
    <h1 class="rl-headline">{packetTitle}</h1>
  </header>
{/if}
{#if accessNote}
  <div class={`wb-banner ${channelStatus === "error" ? "bad" : ""}`.trim()} role="status">
    {accessNote}
  </div>
{/if}
{#if saveError}
  <div class="wb-banner bad" role="alert">{saveError}</div>
{/if}
{#if undoNotice}
  <div class="wb-banner" role="status">{undoNotice}</div>
{/if}
{#if editorHint}
  <div class="wb-banner" role="status">{editorHint}</div>
{/if}
<div class="v2-shell-chrome">
  {#if showPaging}
    <span class="wb-muted">
      Showing {shownCount} of {totalOpenCount} items{typeof stillOpenCount === "number" ? ` · ${stillOpenCount} open` : ""}
    </span>
  {/if}
  {#if canLoadNext}
    <button type="button" class="wb-btn-sm" onclick={() => void onLoadNext()}>
      Load next ({remainingCount} remaining)
    </button>
  {/if}
  {#if showDownload}
    <button type="button" class="wb-btn-sm" onclick={() => onDownloadLabels()}>
      Download labels.json
    </button>
  {/if}
  <button type="button" class="wb-btn-sm" onclick={() => (showShortcuts = true)}>
    ? Shortcuts
  </button>
</div>
<ViewHost
  {packet}
  {surfaces}
  {states}
  {touch}
  {onRule}
  {onSkip}
  onUndo={() => void onUndo()}
  {onBatch}
  {onPromoteRelayed}
  onOpenEditor={(itemId) => void onOpenEditor(itemId)}
  {showEditor}
  onCurrentItem={(item) => (currentItem = item)}
/>
{#if sheetCount > 0}
  <section class="wb-sheet-only" aria-label="Items on the offline sheet">
    <h2 class="wb-sheet-heading">{sheetHeading}</h2>
    {#if sheetItems.length > 0}
      <ul class="wb-sheet-list">
        {#each sheetItems as item, i (i)}
          <li class="wb-sheet-row">
            <div class="wb-queue-snippet">{item.text}</div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}
{#if showShortcuts}
  <div
    class="wb-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-labelledby="wb-shortcuts-title"
    tabindex="-1"
  >
    <div class="wb-modal">
      <div class="wb-modal-head">
        <h2 id="wb-shortcuts-title">Keyboard shortcuts</h2>
        <button type="button" class="wb-btn-sm" onclick={() => (showShortcuts = false)} aria-label="Close shortcuts">
          Close (Esc)
        </button>
      </div>
      <table class="wb-shortcuts-table">
        <tbody>
          {#each legendKeys as row (row.keys + row.label)}
            <tr><td><kbd>{row.keys}</kbd></td><td>{row.label}</td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}
