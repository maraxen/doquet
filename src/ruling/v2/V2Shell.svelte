<script lang="ts">
  import { untrack } from "svelte";
  import { createRulingChannelForRuntime } from "../channel-factory";
  import { isFirstSavedAnswerReport } from "../draft-state";
  import {
    browserMatchMedia,
    initialNarrow,
    watchNarrow,
  } from "../layout";
  import type { RuleResult, RulingChannel, SavedAnswerEntry } from "../types";
  import { answerValue } from "./answer";
  import { registerAnswerSurfaces } from "./components/answers";
  import {
    channelPacketFromV2,
    itemById,
    rulingStateFromEntry,
    rulingValueOf,
    savedAnswerOf,
    savedAnswersOf,
  } from "./shell-save";
  import { createItemSurface, type ItemSurface, type SurfaceAction } from "./surface";
  import type { PacketV2, RulingState } from "./types";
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

  type QueueItem = { kind: "save"; job: SaveJob } | { kind: "undo" };

  let { packet: packetProp, channelFactory, touch: touchProp }: Props = $props();

  const packet = JSON.parse(JSON.stringify(packetProp)) as PacketV2;

  registerAnswerSurfaces();

  let states = $state<Map<string, RulingState>>(new Map());
  const surfaces = new Map<string, ItemSurface>();
  let channel = $state<RulingChannel | null>(null);
  let detectedTouch = $state(initialNarrow(browserMatchMedia()));
  const touch = $derived(touchProp ?? detectedTouch);
  let saveError = $state<string | null>(null);
  let undoNotice = $state<string | null>(null);

  let busy = false;
  let savedAnswersLoaded = false;
  const undoStack: Array<{
    itemId: string;
    previous: RulingState;
    previousEntry: SavedAnswerEntry | undefined;
  }> = [];
  const queue: QueueItem[] = [];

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

  untrack(() => {
    for (const item of packet.items) {
      surfaces.set(
        item.item_id,
        createItemSurface(item, {
          mode: packet.epistemic_mode,
          onAction: (action) => onSurfaceAction(item.item_id, action),
        }),
      );
      applyState(item.item_id, { status: "unruled", value: null });
    }
    seedFromAnswers(savedAnswersOf(packet));
  });

  async function pump(): Promise<void> {
    if (busy) return;
    const next = queue.shift();
    if (!next) return;
    if (next.kind === "save") await executeSave(next.job);
    else await executeUndo();
  }

  async function executeSave(job: SaveJob): Promise<void> {
    const item = itemById(packet, job.itemId);
    const ch = channel;
    if (!item || !ch || !ch.canRule || !ch.snapshot) return;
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
      undoStack.push({ itemId: job.itemId, previous, previousEntry });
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

  async function executeUndo(): Promise<void> {
    const frame = undoStack[undoStack.length - 1];
    const ch = channel;
    if (!frame || !ch) return;
    const item = itemById(packet, frame.itemId);
    if (!item || !ch.snapshot) return;
    if (!ch.canRule) {
      saveError = channelErrorText(ch);
      return;
    }
    const firstRuling = frame.previous.status === "unruled" || !frame.previousEntry?.answer;
    busy = true;
    try {
      const res = await ch.submitRule({
        client_id: frame.itemId,
        packet_id: ch.snapshot.packet_id,
        inputs_sha256: item.inputs_sha256,
        expected_rev: ch.snapshot.revs[frame.itemId] ?? 0,
        answer: firstRuling ? { skipped: true } : frame.previousEntry!.answer,
        rewrite: firstRuling ? null : (frame.previousEntry!.rewrite ?? null),
      });
      if (!res.ok) {
        saveError = channelErrorText(ch, res);
        return;
      }
      undoStack.pop();
      const saved = ch.snapshot?.answers[frame.itemId];
      if (saved?.answer) {
        applyState(frame.itemId, rulingStateFromEntry(saved));
      } else if (firstRuling) {
        applyState(frame.itemId, { status: "skipped", value: null });
      } else {
        applyState(frame.itemId, frame.previous);
      }
      saveError = null;
      undoNotice = firstRuling ? "Moved to Decide later" : null;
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

  let channelStarted = false;
  $effect(() => {
    if (channelStarted) return;
    channelStarted = true;
    const ch = channelFactory
      ? channelFactory()
      : createRulingChannelForRuntime({
          expectedMode: packet.epistemic_mode,
          initialPacket: channelPacketFromV2(packet),
        });
    channel = ch;

    const syncFromChannel = () => {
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
</script>

{#if saveError}
  <div class="wb-banner bad" role="alert">{saveError}</div>
{/if}
{#if undoNotice}
  <div class="wb-banner" role="status">{undoNotice}</div>
{/if}
<ViewHost {packet} {surfaces} {states} {touch} {onRule} {onSkip} onUndo={() => void onUndo()} />
