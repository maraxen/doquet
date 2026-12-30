<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { refusalText } from "../blind-filter";
  import { createRulingChannelForRuntime } from "../channel-factory";
  import { isFirstSavedAnswerReport } from "../draft-state";
  import { restoreDraftFromSaved } from "./answer-draft.svelte";
  import { canDownloadLabels } from "../labels-download";
  import {
    browserMatchMedia,
    initialNarrow,
    initialTabsAt,
    watchNarrow,
    watchTabsAt,
    type TabsAt,
  } from "../layout";
  import type {
    BatchSubmission,
    RuleResult,
    RulingChannel,
    SavedAnswerEntry,
    WorkbenchSnapshot,
  } from "../types";
  import {
    NOTE_REQUIRED_MESSAGE,
    answerValue,
    asChoiceList,
    fieldsRequiredMessage,
    listsRequiredField,
    noteBlocksDispatch,
    shownRequiredFields,
  } from "./answer";
  import { registerAnswerSurfaces } from "./components/answers";
  import { sheetCountOf, sheetItemsOf } from "./item-adapt";
  import { isSafeUrl, loadReply } from "./load";
  import {
    channelPacketFromV2,
    drainQueue,
    itemById,
    rulingStateFromEntry,
    rulingValueOf,
    promotedFromAnswer,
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

  /** One answer to save, as a batch or promote sends it. */
  type SaveEntry = {
    itemId: string;
    answer: Record<string, unknown>;
    rewrite: string | null;
    note: string | undefined;
  };
  /** A save from the card itself, which also remembers the draft it was made from. */
  type SaveJob = SaveEntry & { draftFingerprint: string };

  type UndoEntry = {
    itemId: string;
    previous: RulingState;
    previousEntry: SavedAnswerEntry | undefined;
  };
  type QueueItem =
    | { kind: "save"; job: SaveJob }
    | { kind: "undo" }
    | { kind: "batch"; jobs: SaveEntry[]; batch?: BatchSubmission; resolve?: (ok: boolean | string[]) => void }
    | { kind: "promote"; itemIds: string[]; resolve?: (ok: boolean) => void };

  let { packet: packetProp, channelFactory, touch: touchProp }: Props = $props();

  let packet = $state.raw(JSON.parse(JSON.stringify(packetProp)) as PacketV2);

  registerAnswerSurfaces();

  let states = $state<Map<string, RulingState>>(new Map());
  const surfaces = new Map<string, ItemSurface>();
  let channel = $state.raw<RulingChannel | null>(null);
  let detectedTouch = $state(initialNarrow(browserMatchMedia()));
  const touch = $derived(touchProp ?? detectedTouch);
  // The tabs follow the width (bottom under 600 px, top bar to 1023, side column from 1024). A caller
  // that sets `touch` decides instead: true is the bottom bar, false the side column.
  let detectedTabsAt = $state<TabsAt>(initialTabsAt(browserMatchMedia()));
  const tabsAt = $derived<TabsAt>(touchProp === undefined ? detectedTabsAt : touchProp ? "bottom" : "side");
  let saveError = $state<string | null>(null);
  let missingBoxError: string | null = null;
  let undoNotice = $state<string | null>(null);
  let editorHint = $state<string | null>(null);
  let showShortcuts = $state(false);
  let shortcutsClose = $state<HTMLButtonElement | null>(null);
  let currentItem = $state<ItemV2 | null>(null);
  let channelStatus = $state<string>("");
  let accessNote = $state("");
  let remainingCount = $state(0);
  let totalOpenCount = $state(0);
  let stillOpenCount = $state<number | undefined>(undefined);
  let shownCount = $derived(packet.items.length);
  let lastError = $state<string | null>(null);
  let conflictCount = $state(0);
  let activeViewType = $state<"stack" | "list" | "board">("list");
  let busy = $state(false);
  let paging = $state(false);
  let pageEpoch = $state(0);
  let queueLen = $state(0);

  let savedAnswersLoaded = false;
  let lastAnswersKey = "";
  let lastAnswerEntries: Record<string, SavedAnswerEntry> = {};
  const dirtyDrafts = new Set<string>();
  const lastSyncedDraft = new Map<string, string>();
  let batchQueued = false;
  let promoteQueued = false;
  const undoStack: UndoEntry[][] = [];
  const queue: QueueItem[] = [];
  const sheetItems = $derived(sheetItemsOf(packet));
  const sheetCount = $derived(sheetCountOf(packet));
  const sheetHeading = $derived(
    `${sheetCount} ${sheetCount === 1 ? "item needs" : "items need"} the offline sheet`,
  );
  const packetTitle = $derived(
    typeof packet.title === "string" && packet.title.trim() !== ""
      ? packet.title
      : packet.epistemic_mode === "blind"
        ? "Calibration Workbench"
        : "Triage & Audit Workbench",
  );
  const showEditor = $derived(
    packet.epistemic_mode === "triage" &&
      (channel === null || typeof channel.getEditorLink === "function"),
  );
  const showDownload = $derived(canDownloadLabels(channelStatus as never, channel));
  const showPaging = $derived(remainingCount > 0);
  const canLoadNext = $derived(
    remainingCount > 0 && typeof channel?.nextPage === "function" && !busy && queueLen === 0,
  );

  function currentState(itemId: string): RulingState {
    return states.get(itemId) ?? { status: "unruled", value: null };
  }

  function applyState(itemId: string, state: RulingState): void {
    const next = new Map(states);
    next.set(itemId, state);
    states = next;
    surfaces.get(itemId)?.setRuling(state);
  }

  function draftFingerprint(itemId: string): string {
    const draft = surfaces.get(itemId)?.draft;
    if (!draft) return "";
    return JSON.stringify({
      note: draft.note,
      rewrite: draft.rewrite,
      tags: draft.tags,
      fine: draft.fine,
      quote: draft.quote,
      reviewed: draft.reviewed,
      candidate: draft.candidate,
      figureId: draft.figureId,
      unavailableFigureId: draft.unavailableFigureId,
    });
  }

  function markDraftSynced(itemId: string): void {
    lastSyncedDraft.set(itemId, draftFingerprint(itemId));
    dirtyDrafts.delete(itemId);
  }

  function restoreDraftIfUnchanged(
    itemId: string,
    submittedDraft: string,
    saved: SavedAnswerEntry | undefined,
  ): void {
    const current = draftFingerprint(itemId);
    const synced = lastSyncedDraft.get(itemId);
    if (current !== submittedDraft && current !== synced) {
      dirtyDrafts.add(itemId);
      return;
    }
    const item = itemById(packet, itemId);
    const surface = surfaces.get(itemId);
    if (item && surface) {
      restoreDraftFromSaved(surface.draft, item.ruling, saved, item.data.item, item.data.agent, packet.epistemic_mode);
    }
    markDraftSynced(itemId);
  }

  function rulingStateFromSave(job: SaveEntry, saved: SavedAnswerEntry | undefined): RulingState {
    if (saved?.answer) return rulingStateFromEntry(saved);
    const skipped = job.answer.skipped === true;
    const promoted = promotedFromAnswer(job.answer);
    return {
      status: skipped ? "skipped" : "ruled",
      value: skipped ? null : rulingValueOf(job.answer),
      ...(job.note !== undefined ? { note: job.note } : {}),
      ...(promoted !== undefined ? { promoted_from_ruling_id: promoted } : {}),
    };
  }

  function draftIsDirty(itemId: string): boolean {
    if (dirtyDrafts.has(itemId)) return true;
    const synced = lastSyncedDraft.get(itemId);
    if (synced === undefined) return false;
    if (draftFingerprint(itemId) !== synced) {
      dirtyDrafts.add(itemId);
      return true;
    }
    return false;
  }

  function seedFromAnswers(answers: Record<string, SavedAnswerEntry>): void {
    for (const item of packet.items) {
      const entry = answers[item.item_id];
      if (entry?.answer) applyState(item.item_id, rulingStateFromEntry(entry));
      const surface = surfaces.get(item.item_id);
      if (surface) {
        restoreDraftFromSaved(surface.draft, item.ruling, entry, item.data.item, item.data.agent, packet.epistemic_mode);
        markDraftSynced(item.item_id);
      }
    }
  }

  function applyChannelAnswers(answers: Record<string, SavedAnswerEntry>): void {
    const key = JSON.stringify(answers);
    if (key === lastAnswersKey) return;
    lastAnswersKey = key;
    for (const item of packet.items) {
      const entry = answers[item.item_id];
      const previous = lastAnswerEntries[item.item_id];
      if (entry?.answer) applyState(item.item_id, rulingStateFromEntry(entry));
      if (JSON.stringify(entry ?? null) === JSON.stringify(previous ?? null)) continue;
      const surface = surfaces.get(item.item_id);
      if (!surface) continue;
      if (draftIsDirty(item.item_id)) continue;
      restoreDraftFromSaved(surface.draft, item.ruling, entry, item.data.item, item.data.agent, packet.epistemic_mode);
      markDraftSynced(item.item_id);
    }
    lastAnswerEntries = { ...answers };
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
    queueLen = queue.length;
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

  function clearMissingBoxError(): void {
    if (missingBoxError !== null && saveError === missingBoxError) saveError = null;
    missingBoxError = null;
  }

  function mountItems(next: PacketV2): void {
    surfaces.clear();
    states = new Map();
    for (const item of next.items) {
      const surface = createItemSurface(item, {
        mode: next.epistemic_mode,
        onAction: (action) => onSurfaceAction(item.item_id, action),
      });
      surface.onFieldEdit = clearMissingBoxError;
      surfaces.set(item.item_id, surface);
      applyState(item.item_id, { status: "unruled", value: null });
    }
    lastAnswersKey = "";
    lastAnswerEntries = {};
    dirtyDrafts.clear();
    lastSyncedDraft.clear();
    seedFromAnswers(savedAnswersOf(next));
  }

  untrack(() => {
    mountItems(packet);
  });

  function rawFromSnapshot(snap: WorkbenchSnapshot): unknown {
    return snap;
  }

  function applySnapshotCounts(snap: WorkbenchSnapshot | null): void {
    remainingCount = snap?.remaining_count ?? 0;
    totalOpenCount = snap?.total_open_count ?? packet.items.length;
    stillOpenCount = snap?.still_open_count;
  }

  function abandonQueue(): void {
    drainQueue(queue);
    queueLen = 0;
    batchQueued = false;
    promoteQueued = false;
    pageEpoch += 1;
  }

  function reseedFromSnapshot(snap: WorkbenchSnapshot): void {
    const loaded = loadReply(rawFromSnapshot(snap));
    if (!loaded.ok) {
      saveError = loaded.errors[0]?.message ?? "Could not load the next page";
      return;
    }
    packet = loaded.packet;
    undoStack.length = 0;
    // A guard: the queue is empty when nextPage starts.
    abandonQueue();
    mountItems(packet);
    applySnapshotCounts(snap);
  }

  async function pump(): Promise<void> {
    if (busy) return;
    const next = queue.shift();
    queueLen = queue.length;
    if (!next) return;
    if (next.kind === "save") await executeSave(next.job);
    else if (next.kind === "batch") {
      const ok = await executeBatch(next.jobs, next.batch);
      batchQueued = queue.some((item) => item.kind === "batch");
      next.resolve?.(ok);
    } else if (next.kind === "promote") {
      const ok = await executePromoteRelayed(next.itemIds);
      promoteQueued = queue.some((item) => item.kind === "promote");
      next.resolve?.(ok);
    } else await executeUndo();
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
    const submittedDraft = job.draftFingerprint;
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
      applyState(job.itemId, rulingStateFromSave(job, saved));
      undoStack.push([{ itemId: job.itemId, previous, previousEntry }]);
      saveError = null;
      undoNotice = null;
      if (promotedFromAnswer(job.answer) !== undefined) {
        restoreDraftIfUnchanged(
          job.itemId,
          submittedDraft,
          saved?.answer ? saved : { answer: job.answer, rewrite: job.rewrite },
        );
      } else if (draftFingerprint(job.itemId) === submittedDraft) {
        dirtyDrafts.delete(job.itemId);
        markDraftSynced(job.itemId);
      } else {
        dirtyDrafts.add(job.itemId);
      }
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
    const job = { itemId, answer, rewrite, note, draftFingerprint: draftFingerprint(itemId) };
    if (paging) return;
    if (busy) {
      enqueueSave(job);
      return;
    }
    await executeSave(job);
  }

  function onRule(itemId: string, ruling: { value: unknown; note: string | undefined }): void {
    const item = itemById(packet, itemId);
    if (!item) return;
    const surface = surfaces.get(itemId);
    const noteText = ruling.note ?? surface?.draft.note ?? "";
    if (noteBlocksDispatch(item.ruling, noteText, ruling.value)) {
      if (surface) surface.draft.noteError = NOTE_REQUIRED_MESSAGE;
      return;
    }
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

  function jobForChoice(itemId: string, value: unknown, note = ""): SaveEntry | null {
    const item = itemById(packet, itemId);
    if (!item) return null;
    let payload: unknown = value;
    if (item.ruling.kind === "choice" && typeof value === "string") {
      payload = answerValue(item.ruling, { kind: "choice", value });
    } else if (item.ruling.kind === "ack" && typeof value === "string") {
      payload = answerValue(item.ruling, { kind: "ack", action: value });
    }
    const trimmed = note.trim();
    const answer = savedAnswerOf(item.ruling, payload, trimmed === "" ? null : trimmed);
    return {
      itemId,
      answer,
      rewrite: null,
      note: trimmed === "" ? undefined : trimmed,
    };
  }

  async function executeBatch(jobs: SaveEntry[], batch?: BatchSubmission): Promise<boolean | string[]> {
    const ch = channel;
    if (batch && ch && typeof ch.submitBatch === "function") {
      if (!ch.canRule || !ch.snapshot) {
        saveError = channelErrorText(ch);
        await pump();
        return false;
      }
      const frame: UndoEntry[] = [];
      for (const job of jobs) {
        frame.push({
          itemId: job.itemId,
          previous: currentState(job.itemId),
          previousEntry: ch.snapshot.answers[job.itemId],
        });
      }
      busy = true;
      try {
        const res = await ch.submitBatch(batch);
        if (!res.ok) {
          saveError = typeof res.error === "string" && res.error !== "" ? res.error : channelErrorText(ch);
          return false;
        }
        const appliedIds = Array.isArray(res.applied) ? new Set(res.applied) : null;
        if (appliedIds === null) {
          const anySaved = jobs.some((job) => ch.snapshot?.answers[job.itemId]?.answer !== undefined);
          if (!anySaved) {
            saveError = "The batch was sent; refresh to see what was saved.";
            return false;
          }
        }
        const appliedFrame: UndoEntry[] = [];
        for (const job of jobs) {
          const saved = ch.snapshot?.answers[job.itemId];
          const prior = frame.find((entry) => entry.itemId === job.itemId);
          // Without an `applied` list, only a changed answer counts as saved. Sending an item the
          // answer it already has is then counted as refused.
          const applied =
            appliedIds !== null
              ? appliedIds.has(job.itemId)
              : JSON.stringify(saved?.answer ?? null) !==
                JSON.stringify(prior?.previousEntry?.answer ?? null);
          if (!applied) continue;
          applyState(job.itemId, rulingStateFromSave(job, saved));
          if (prior) appliedFrame.push(prior);
        }
        if (appliedFrame.length > 0) undoStack.push(appliedFrame);
        const refusedCount = jobs.length - appliedFrame.length;
        if (refusedCount > 0) {
          saveError = `${refusedCount} refused`;
        } else {
          saveError = null;
        }
        undoNotice = null;
        return appliedFrame.map((entry) => entry.itemId);
      } catch (err) {
        saveError = channelErrorText(ch, undefined, err);
        return false;
      } finally {
        busy = false;
        await pump();
      }
    }
    const frame: UndoEntry[] = [];
    for (const job of jobs) {
      const item = itemById(packet, job.itemId);
      if (!item || !ch || !ch.canRule || !ch.snapshot) {
        saveError = ch ? channelErrorText(ch) : "Save failed";
        busy = false;
        if (frame.length > 0) undoStack.push(frame);
        await pump();
        return false;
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
          return false;
        }
        const saved = ch.snapshot?.answers[job.itemId];
        applyState(job.itemId, rulingStateFromSave(job, saved));
        frame.push({ itemId: job.itemId, previous, previousEntry });
        saveError = null;
        undoNotice = null;
      } catch (err) {
        saveError = channelErrorText(ch, undefined, err);
        busy = false;
        if (frame.length > 0) undoStack.push(frame);
        await pump();
        return false;
      }
      busy = false;
    }
    if (frame.length > 0) undoStack.push(frame);
    await pump();
    return frame.map((entry) => entry.itemId);
  }

  function batchSubmissionOf(itemIds: string[], value: unknown, note = ""): BatchSubmission | undefined {
    const ch = channel;
    if (!ch?.snapshot) return undefined;
    const items = itemIds.map((id) => itemById(packet, id)).filter((item): item is ItemV2 => item !== undefined);
    if (items.length === 0) return undefined;
    const allAck = items.every((item) => item.ruling.kind === "ack");
    const allClassify = items.every(
      (item) =>
        item.ruling.kind === "choice" && Array.isArray((item.ruling as { options?: string[] }).options),
    );
    if (allAck) {
      const submission: BatchSubmission = {
        action: "ack_feedback",
        client_ids: itemIds,
        packet_id: ch.snapshot.packet_id,
      };
      const resolution = note.trim() || undefined;
      if (resolution !== undefined) submission.resolution_note = resolution;
      return submission;
    }
    if (allClassify && typeof value === "string") {
      return {
        action: "classify_reader_text",
        client_ids: itemIds,
        packet_id: ch.snapshot.packet_id,
        classification: value,
      };
    }
    return undefined;
  }

  /** A batch save carries no box values, so any card that lists a box refuses it. */
  function refuseListedBoxes(itemIds: string[]): boolean {
    for (const itemId of itemIds) {
      const item = itemById(packet, itemId);
      if (!item || !listsRequiredField(item.ruling)) continue;
      const fields = shownRequiredFields(item.ruling);
      const message = fieldsRequiredMessage(fields);
      const surface = surfaces.get(itemId);
      if (surface) {
        surface.draft.missingFields = fields;
        surface.draft.noteError = message;
      }
      saveError = message;
      missingBoxError = message;
      return true;
    }
    return false;
  }

  async function onBatch(itemIds: string[], value: unknown, note = ""): Promise<boolean | string[]> {
    if (paging) return false;
    for (const itemId of itemIds) {
      const item = itemById(packet, itemId);
      if (!item) continue;
      if (noteBlocksDispatch(item.ruling, note, value)) {
        const surface = surfaces.get(itemId);
        if (surface) surface.draft.noteError = NOTE_REQUIRED_MESSAGE;
        saveError = NOTE_REQUIRED_MESSAGE;
        return false;
      }
    }
    if (refuseListedBoxes(itemIds)) return false;
    saveError = null;
    const jobs = itemIds
      .map((id) => jobForChoice(id, value, note))
      .filter((job): job is SaveEntry => job !== null);
    if (jobs.length === 0) return false;
    const batch = batchSubmissionOf(itemIds, value, note);
    if (busy) {
      if (batchQueued) return false;
      batchQueued = true;
      return await new Promise<boolean | string[]>((resolve) => {
        queue.push({ kind: "batch", jobs, batch, resolve });
        queueLen = queue.length;
      });
    }
    return executeBatch(jobs, batch);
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

  async function executePromoteRelayed(itemIds: string[]): Promise<boolean> {
    const ch = channel;
    if (!ch || !ch.canRule || !ch.snapshot) {
      saveError = ch ? channelErrorText(ch) : "Save failed";
      await pump();
      return false;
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
          return false;
        }
        for (const itemId of itemIds) {
          const saved = ch.snapshot?.answers[itemId];
          if (saved?.answer) applyState(itemId, rulingStateFromEntry(saved));
        }
        saveError = null;
        return true;
      } catch (err) {
        saveError = channelErrorText(ch, undefined, err);
        return false;
      } finally {
        busy = false;
        await pump();
      }
    }
    const jobs: SaveEntry[] = [];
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
    if (jobs.length === 0) return false;
    const result = await executeBatch(jobs);
    return Array.isArray(result) ? result.length === jobs.length : result;
  }

  async function onPromoteRelayed(itemIds: string[]): Promise<boolean> {
    if (paging) return false;
    if (itemIds.length === 0) return false;
    if (refuseListedBoxes(itemIds)) return false;
    if (busy) {
      if (promoteQueued) return false;
      promoteQueued = true;
      return await new Promise<boolean>((resolve) => {
        queue.push({ kind: "promote", itemIds, resolve });
        queueLen = queue.length;
      });
    }
    return executePromoteRelayed(itemIds);
  }

  async function onLoadNext(): Promise<void> {
    const ch = channel;
    if (!ch?.nextPage) return;
    if (busy || queue.length > 0) return;
    paging = true;
    busy = true;
    try {
      const ok = await ch.nextPage();
      if (!ok || !ch.snapshot) {
        saveError = channelErrorText(ch);
        return;
      }
      reseedFromSnapshot(ch.snapshot);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      saveError = `Could not load the next page: ${message}`;
    } finally {
      paging = false;
      busy = false;
      await pump();
    }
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
    if (paging) return;
    if (busy) {
      queue.push({ kind: "undo" });
      queueLen = queue.length;
      return;
    }
    await executeUndo();
  }

  onMount(() => {
    let ch: RulingChannel | null = null;
    let unsub = () => {};
    let stopWatching = () => {};
    let stopWatchingTabs = () => {};
    try {
      ch = channelFactory
        ? channelFactory()
        : createRulingChannelForRuntime({
            expectedMode: packet.epistemic_mode,
            initialPacket: channelPacketFromV2(packet),
          });
      channel = ch;
      channelStatus = ch.status;
      accessNote = ch.accessNote;
      lastError = ch.lastError;
      conflictCount = ch.conflicts?.size ?? 0;
      applySnapshotCounts(ch.snapshot);

      const syncFromChannel = () => {
        if (!ch) return;
        channelStatus = ch.status;
        accessNote = ch.accessNote;
        lastError = ch.lastError;
        conflictCount = ch.conflicts?.size ?? 0;
        applySnapshotCounts(ch.snapshot);
        if (!ch.snapshot) return;
        if (isFirstSavedAnswerReport(savedAnswersLoaded, ch.status, true)) {
          savedAnswersLoaded = true;
        }
        applyChannelAnswers(ch.snapshot.answers);
      };

      syncFromChannel();
      unsub = ch.subscribe(syncFromChannel);
      if (touchProp === undefined) {
        detectedTouch = initialNarrow(browserMatchMedia());
        detectedTabsAt = initialTabsAt(browserMatchMedia());
      }
      stopWatching = touchProp === undefined ? watchNarrow((v) => (detectedTouch = v)) : () => {};
      stopWatchingTabs = touchProp === undefined ? watchTabsAt((at) => (detectedTabsAt = at)) : () => {};
    } catch (err) {
      channel = null;
      channelStatus = "error";
      lastError = refusalText(err);
      accessNote = lastError;
    }
    return () => {
      stopWatching();
      stopWatchingTabs();
      unsub();
      ch?.destroy();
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
    } else if (showShortcuts && ev.key === "Tab") {
      // The close button is the only stop in the dialog.
      ev.preventDefault();
      shortcutsClose?.focus();
    }
  }

  // The dialog holds focus while it is open. Otherwise Enter or Space would press whichever card
  // button had focus before, behind the dialog. On close, focus goes back unless it has moved on.
  $effect(() => {
    if (!showShortcuts) return;
    const opener = document.activeElement as HTMLElement | null;
    void tick().then(() => shortcutsClose?.focus());
    return () => {
      void tick().then(() => {
        const now = document.activeElement;
        const lost = !now || now === document.body || !now.isConnected;
        if (lost && opener?.isConnected) opener.focus();
      });
    };
  });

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
    if (activeViewType === "list" || activeViewType === "board") {
      rows.push({ keys: "j / k", label: "Next / previous item" });
      rows.push({ keys: "Enter", label: "Open item" });
    }
    rows.push({ keys: "?", label: "Toggle this shortcuts dialog" });
    return rows;
  });
</script>

<svelte:window onkeydown={onShellKeydown} />

<header class="v2-shell-head">
  <h1 class="rl-headline">{packetTitle}</h1>
</header>
{#if accessNote}
  <div class={`wb-banner ${channelStatus === "error" ? "bad" : ""}`.trim()} role="status">
    {accessNote}
  </div>
{/if}
{#if conflictCount > 0 && lastError?.startsWith("Another tab")}
  <div class="wb-banner" role="status">{lastError}</div>
{:else if lastError && lastError !== accessNote}
  <div class="wb-banner bad" role="alert">{lastError}</div>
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
  {#if remainingCount > 0 && typeof channel?.nextPage === "function"}
    <button type="button" class="wb-btn-sm" disabled={!canLoadNext} onclick={() => void onLoadNext()}>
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
  {tabsAt}
  {pageEpoch}
  actionsLocked={paging}
  {onRule}
  {onSkip}
  onUndo={() => void onUndo()}
  onBatch={(ids, value, note) => onBatch(ids, value, note)}
  onPromoteRelayed={(ids) => onPromoteRelayed(ids)}
  onBatchNoteEdit={() => (saveError = null)}
  onOpenEditor={(itemId) => void onOpenEditor(itemId)}
  {showEditor}
  onCurrentItem={(item) => (currentItem = item)}
  onViewType={(type) => (activeViewType = type)}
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
        <button
          type="button"
          class="wb-btn-sm"
          bind:this={shortcutsClose}
          onclick={() => (showShortcuts = false)}
          aria-label="Close shortcuts"
        >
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
