// Grouping and ordering for the ruling queue. Pure: imports types only, so the blind page can use it
// without pulling in the triage modules.
import type { AnswerStatus } from "./types";

export type QueueGroupKey = "open" | "later" | "done";

export interface QueueGroup<T> {
  key: QueueGroupKey;
  title: string;
  items: T[];
}

const GROUP_ORDER: readonly { key: QueueGroupKey; title: string; status: AnswerStatus }[] = [
  { key: "open", title: "To rule", status: "unruled" },
  { key: "later", title: "Decide later", status: "skipped" },
  { key: "done", title: "Done", status: "ruled" },
];

/** Split items into To rule / Decide later / Done. Empty groups are dropped; item order is kept. */
export function groupQueue<T>(
  items: readonly T[],
  statusOf: (item: T) => AnswerStatus,
): QueueGroup<T>[] {
  const buckets = new Map<AnswerStatus, T[]>();
  for (const item of items) {
    const status = statusOf(item);
    const bucket = buckets.get(status);
    if (bucket) bucket.push(item);
    else buckets.set(status, [item]);
  }
  const groups: QueueGroup<T>[] = [];
  for (const g of GROUP_ORDER) {
    const members = buckets.get(g.status);
    if (members && members.length > 0) {
      groups.push({ key: g.key, title: g.title, items: members });
    }
  }
  return groups;
}

/**
 * The item to move to after ruling or deferring `currentId`, read from the displayed order as it
 * was before the save: the next open (unruled) item after the current one, wrapping to the first.
 * Returns null when no other item is open; the caller then stays on the current item.
 */
export function nextOpenId(
  order: readonly { id: string; status: AnswerStatus }[],
  currentId: string,
): string | null {
  const n = order.length;
  if (n === 0) return null;
  const startIdx = order.findIndex((it) => it.id === currentId);
  // Walk every other position once, in order, starting after the current one. When the current
  // id is not in the order, every position is a candidate, from the front.
  const steps = startIdx < 0 ? n : n - 1;
  for (let step = 1; step <= steps; step++) {
    const idx = (((startIdx + step) % n) + n) % n;
    const cand = order[idx]!;
    if (cand.status === "unruled") return cand.id;
  }
  return null;
}
