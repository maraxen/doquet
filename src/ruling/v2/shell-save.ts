import { chosenValue } from "../choices";
import { isSavedSkip } from "../draft-state";
import type { RulingPacket, SavedAnswerEntry } from "../types";
import type { ItemV2, PacketV2, RulingSpecV2, RulingState } from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function packetRecord(packet: PacketV2): PacketV2 & Record<string, unknown> {
  return packet as PacketV2 & Record<string, unknown>;
}

/** Saved answers keyed by item id, from v1 `answers` or v2 `saved_answers`. */
export function savedAnswersOf(packet: PacketV2): Record<string, SavedAnswerEntry> {
  const rec = packetRecord(packet);
  if (isRecord(rec.answers)) {
    return rec.answers as Record<string, SavedAnswerEntry>;
  }
  const saved = packet.saved_answers;
  if (!Array.isArray(saved)) return {};
  const out: Record<string, SavedAnswerEntry> = {};
  saved.forEach((entry, index) => {
    const row = entry as SavedAnswerEntry & { item_id?: string; client_id?: string };
    const id = row.item_id ?? row.client_id ?? packet.items[index]?.item_id;
    if (typeof id === "string" && id !== "") {
      const { item_id: _itemId, client_id: _clientId, ...rest } = row;
      out[id] = rest;
    }
  });
  return out;
}

/**
 * Builds a v1-shaped packet the existing channels can snapshot and save against.
 * Item ids become `client_id`s; saved answers stay keyed the same way v1 stores them.
 */
export function channelPacketFromV2(packet: PacketV2): RulingPacket {
  const rec = packetRecord(packet);
  const origin = packet.origin ?? {
    host: "",
    store_kind: "",
    store_path: "",
    session_id: "",
    task_id: "",
  };
  return {
    packet_id: packet.packet_id,
    created_at: typeof rec.created_at === "string" ? rec.created_at : "",
    epistemic_mode: packet.epistemic_mode,
    origin,
    read_only: rec.read_only === true,
    items: packet.items.map((item) => ({
      item_id: item.item_id,
      client_id: item.item_id,
      feature: "",
      adapter: "",
      inputs_sha256: item.inputs_sha256,
      answer: { kind: "preview" as const },
      show: {},
    })),
    answers: savedAnswersOf(packet),
    ...(isRecord(rec.revs) ? { revs: rec.revs as Record<string, number> } : {}),
  };
}

/** The `/ruling.value` a saved answer or surface payload stands for. */
export function rulingValueOf(answer: unknown): unknown {
  if (!isRecord(answer)) return answer ?? null;
  if (answer.skipped === true) return null;
  for (const key of ["value", "classification", "action"]) {
    const candidate = answer[key];
    if (typeof candidate === "string" && candidate !== "") return candidate;
  }
  if ("tags" in answer) return answer.tags ?? {};
  return answer;
}

export function rulingStateFromEntry(entry: SavedAnswerEntry): RulingState {
  if (isSavedSkip(entry)) {
    return {
      status: "skipped",
      value: null,
      ...(typeof entry.ruled_at === "string" ? { ruled_at: entry.ruled_at } : {}),
    };
  }
  const note = typeof entry.answer?.note === "string" ? entry.answer.note : undefined;
  const promoted =
    typeof entry.answer?.promoted_from_ruling_id === "string" ? entry.answer.promoted_from_ruling_id : undefined;
  return {
    status: "ruled",
    value: chosenValue(entry) ?? rulingValueOf(entry.answer),
    ...(note !== undefined ? { note } : {}),
    ...(typeof entry.ruled_at === "string" ? { ruled_at: entry.ruled_at } : {}),
    ...(promoted !== undefined && promoted !== "" ? { promoted_from_ruling_id: promoted } : {}),
  };
}

export function promotedFromAnswer(answer: unknown): string | undefined {
  if (!isRecord(answer)) return undefined;
  return typeof answer.promoted_from_ruling_id === "string" && answer.promoted_from_ruling_id !== ""
    ? answer.promoted_from_ruling_id
    : undefined;
}

/**
 * The `answer` field v1 stores. Ack folds the context note back in v1 key order
 * `{action, note, quote}`; every other kind keeps `answerValue`'s payload.
 */
export function savedAnswerOf(
  spec: RulingSpecV2,
  value: unknown,
  note: unknown,
): Record<string, unknown> {
  if (spec.kind !== "ack") {
    const answer = isRecord(value) ? { ...value } : { value };
    if (typeof note === "string" && note !== "") answer.note = note;
    return answer;
  }
  const rec = isRecord(value) ? value : { action: value };
  const folded: Record<string, unknown> = {
    action: rec.action,
    note: typeof note === "string" ? note : note === undefined ? null : note,
  };
  if (typeof rec.quote === "string" && rec.quote !== "") folded.quote = rec.quote;
  return folded;
}

export function itemById(packet: PacketV2, itemId: string): ItemV2 | undefined {
  return packet.items.find((item) => item.item_id === itemId);
}

/**
 * Empties the save queue without running it. A queued batch or promote has a caller waiting for the
 * outcome, so it is told `false`; a queued save or undo has none.
 */
export function drainQueue(queue: { kind: string; resolve?: (ok: false) => void }[]): void {
  for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
    entry.resolve?.(false);
  }
}
