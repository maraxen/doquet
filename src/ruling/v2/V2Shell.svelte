<script lang="ts">
  import { untrack } from "svelte";
  import { createRulingChannelForRuntime } from "../channel-factory";
  import { isFirstSavedAnswerReport } from "../draft-state";
  import {
    browserMatchMedia,
    initialNarrow,
    watchNarrow,
  } from "../layout";
  import type { RulingChannel, SavedAnswerEntry } from "../types";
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

  let { packet: packetProp, channelFactory, touch: touchProp }: Props = $props();

  const packet = JSON.parse(JSON.stringify(packetProp)) as PacketV2;

  registerAnswerSurfaces();

  let states = $state<Map<string, RulingState>>(new Map());
  const surfaces = new Map<string, ItemSurface>();
  let channel = $state<RulingChannel | null>(null);
  let detectedTouch = $state(initialNarrow(browserMatchMedia()));
  const touch = $derived(touchProp ?? detectedTouch);

  let busy = false;
  let savedAnswersLoaded = false;
  const undoStack: Array<{
    itemId: string;
    previous: RulingState;
    previousEntry: SavedAnswerEntry | undefined;
  }> = [];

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

  async function saveAnswer(
    itemId: string,
    answer: Record<string, unknown>,
    rewrite: string | null,
    note: string | undefined,
  ): Promise<void> {
    const item = itemById(packet, itemId);
    const ch = channel;
    if (!item || !ch || !ch.canRule || busy || !ch.snapshot) return;
    const previous = currentState(itemId);
    const previousEntry = ch.snapshot.answers[itemId];
    busy = true;
    const res = await ch.submitRule({
      client_id: itemId,
      packet_id: ch.snapshot.packet_id,
      inputs_sha256: item.inputs_sha256,
      expected_rev: ch.snapshot.revs[itemId] ?? 0,
      answer,
      rewrite,
    });
    busy = false;
    if (!res.ok) return;
    const saved = ch.snapshot?.answers[itemId];
    const skipped = answer.skipped === true;
    applyState(itemId, {
      status: skipped ? "skipped" : "ruled",
      value: skipped ? null : rulingValueOf(answer),
      ...(note !== undefined ? { note } : {}),
      ...(typeof saved?.ruled_at === "string" ? { ruled_at: saved.ruled_at } : {}),
    });
    undoStack.push({ itemId, previous, previousEntry });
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

  async function onUndo(): Promise<void> {
    const frame = undoStack.pop();
    const ch = channel;
    if (!frame || !ch) return;
    applyState(frame.itemId, frame.previous);
    if (frame.previous.status === "unruled" || !frame.previousEntry?.answer) return;
    if (!ch.canRule || !ch.snapshot || busy) return;
    const item = itemById(packet, frame.itemId);
    if (!item) return;
    busy = true;
    await ch.submitRule({
      client_id: frame.itemId,
      packet_id: ch.snapshot.packet_id,
      inputs_sha256: item.inputs_sha256,
      expected_rev: ch.snapshot.revs[frame.itemId] ?? 0,
      answer: frame.previousEntry.answer,
      rewrite: frame.previousEntry.rewrite ?? null,
    });
    busy = false;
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

<ViewHost {packet} {surfaces} {states} {touch} {onRule} {onSkip} onUndo={() => void onUndo()} />
