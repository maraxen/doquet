// Grouping and ordering for the ruling queue. Pure: imports types only, so the blind page can use it
// without pulling in the triage modules.
import type { AnswerStatus } from "./types";

export type QueueGroupKey = "open" | "later" | "done";

export interface QueueGroup<T> {
  key: QueueGroupKey;
  title: string;
  /** The short label on the tab that shows this group. */
  tab: string;
  items: T[];
}

const GROUP_ORDER: readonly {
  key: QueueGroupKey;
  title: string;
  tab: string;
  status: AnswerStatus;
}[] = [
  { key: "open", title: "To rule", tab: "To rule", status: "unruled" },
  { key: "later", title: "Decide later", tab: "Later", status: "skipped" },
  { key: "done", title: "Done", tab: "Done", status: "ruled" },
];

/** The tabs, in display order. Every key is always present, even when its group is empty. */
export const TAB_ORDER: readonly { key: QueueGroupKey; tab: string }[] = GROUP_ORDER.map(
  ({ key, tab }) => ({ key, tab }),
);

/** How many items each tab holds. All three keys are returned; a dropped group counts 0. */
export function tabCounts<T>(groups: QueueGroup<T>[]): Record<QueueGroupKey, number> {
  const counts: Record<QueueGroupKey, number> = { open: 0, later: 0, done: 0 };
  for (const g of groups) counts[g.key] = g.items.length;
  return counts;
}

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
      groups.push({ key: g.key, title: g.title, tab: g.tab, items: members });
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

/**
 * Ids for a shift-click range, read from the order as it is now. The anchor is an item id, not a
 * position, so ruling or regrouping cannot move it onto a different row. Returns only the target
 * when there is no anchor or the anchor is no longer displayed.
 */
export function rangeIds(
  orderIds: readonly string[],
  anchorId: string | null,
  targetId: string,
): string[] {
  if (anchorId === null) return [targetId];
  const a = orderIds.indexOf(anchorId);
  const t = orderIds.indexOf(targetId);
  if (a < 0 || t < 0) return [targetId];
  const lo = Math.min(a, t);
  const hi = Math.max(a, t);
  return orderIds.slice(lo, hi + 1);
}

/**
 * Whether the item being shown is not the selected item, so the page must select it (which syncs
 * its drafts). Shown is null when the list is empty: nothing to sync.
 */
export function needsSelectionSync(shownId: string | null, selectedId: string): boolean {
  return shownId !== null && shownId !== selectedId;
}

/** A copy of `ids` without the given ids. A batch save ruled them, so they leave the deferred set. */
export function withoutIds(ids: ReadonlySet<string>, drop: readonly string[]): Set<string> {
  const dropped = new Set(drop);
  const out = new Set<string>();
  for (const id of ids) {
    if (!dropped.has(id)) out.add(id);
  }
  return out;
}
