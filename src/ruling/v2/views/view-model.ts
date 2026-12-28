import { groupQueue, nextOpenId } from "../../queue-groups";
import type { AnswerStatus } from "../../types";
import type { FacetValue, ItemV2, PacketV2, RulingState, ViewSpec } from "../types";

export type ItemGroup = { key: string; label: string; items: ItemV2[] };

const NOT_RULED_YET = "Not ruled yet";

function statusOf(item: ItemV2, states: Map<string, RulingState>): AnswerStatus {
  return states.get(item.item_id)?.status ?? "unruled";
}

function facetKeyOf(groupBy: string): string | null {
  return groupBy.startsWith("facet:") ? groupBy.slice("facet:".length) : null;
}

function pushGroup(
  order: string[],
  buckets: Map<string, ItemV2[]>,
  labels: Map<string, string>,
  key: string,
  label: string,
  item: ItemV2,
): void {
  const bucket = buckets.get(key);
  if (bucket) {
    bucket.push(item);
    return;
  }
  buckets.set(key, [item]);
  labels.set(key, label);
  order.push(key);
}

function groupsFrom(
  order: string[],
  buckets: Map<string, ItemV2[]>,
  labels: Map<string, string>,
): ItemGroup[] {
  return order.map((key) => ({
    key,
    label: labels.get(key) ?? key,
    items: buckets.get(key) ?? [],
  }));
}

/** Views named by the packet, or the touch/desktop default pair. */
export function resolveViews(packet: PacketV2, env: { touch: boolean }): ViewSpec[] {
  if (packet.views !== undefined && packet.views.length > 0) {
    return packet.views;
  }
  const defaults: ViewSpec[] = env.touch
    ? [
        { id: "stack", type: "stack" },
        { id: "list", type: "list" },
      ]
    : [
        { id: "list", type: "list" },
        { id: "stack", type: "stack" },
      ];
  if (packet.default_view === "board") {
    return [{ id: "board", type: "board" }, ...defaults];
  }
  return defaults;
}

/** The view `default_view` names, or the first resolved view. */
export function initialViewId(packet: PacketV2, views: ViewSpec[]): string {
  if (packet.default_view !== undefined && views.some((view) => view.id === packet.default_view)) {
    return packet.default_view;
  }
  return views[0]?.id ?? "";
}

export function viewLabel(view: ViewSpec): string {
  if (view.label !== undefined && view.label !== "") return view.label;
  return view.type.charAt(0).toUpperCase() + view.type.slice(1);
}

/**
 * Split items into labelled groups. `ruling` reuses queue-groups titles;
 * `choice` and `facet:<key>` follow first appearance, with the catch-all last.
 */
export function groupItems(
  items: ItemV2[],
  states: Map<string, RulingState>,
  groupBy?: string,
): ItemGroup[] {
  if (groupBy === undefined || groupBy === "") {
    return [{ key: "all", label: "", items: [...items] }];
  }

  if (groupBy === "ruling") {
    return groupQueue(items, (item) => statusOf(item, states)).map((group) => ({
      key: group.key,
      label: group.title,
      items: group.items,
    }));
  }

  if (groupBy === "choice") {
    const order: string[] = [];
    const buckets = new Map<string, ItemV2[]>();
    const labels = new Map<string, string>();
    const pending: ItemV2[] = [];
    for (const item of items) {
      const state = states.get(item.item_id);
      if (state?.status !== "ruled") {
        pending.push(item);
        continue;
      }
      const match =
        item.ruling.kind === "choice"
          ? item.ruling.choices.find((choice) => choice.value === state.value)
          : undefined;
      const label = match?.label ?? String(state.value);
      pushGroup(order, buckets, labels, label, label, item);
    }
    const groups = groupsFrom(order, buckets, labels);
    if (pending.length > 0) {
      groups.push({ key: NOT_RULED_YET, label: NOT_RULED_YET, items: pending });
    }
    return groups;
  }

  const facetKey = facetKeyOf(groupBy);
  if (facetKey !== null) {
    const order: string[] = [];
    const buckets = new Map<string, ItemV2[]>();
    const labels = new Map<string, string>();
    const missing: ItemV2[] = [];
    const missingKey = `No ${facetKey}`;
    for (const item of items) {
      const value =
        item.facets !== undefined && Object.hasOwn(item.facets, facetKey)
          ? item.facets[facetKey]
          : undefined;
      if (value === undefined) {
        missing.push(item);
        continue;
      }
      const key = String(value);
      pushGroup(order, buckets, labels, key, key, item);
    }
    const groups = groupsFrom(order, buckets, labels);
    if (missing.length > 0) {
      groups.push({ key: missingKey, label: missingKey, items: missing });
    }
    return groups;
  }

  return [{ key: "all", label: "", items: [...items] }];
}

function compareFacet(left: FacetValue, right: FacetValue): number {
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (typeof left === "boolean" && typeof right === "boolean") {
    return Number(left) - Number(right);
  }
  return String(left).localeCompare(String(right));
}

/** Stable sort. Missing facet values stay last; undefined `sortBy` keeps packet order. */
export function sortItems(items: ItemV2[], sortBy?: string): ItemV2[] {
  if (sortBy === undefined || sortBy === "") return [...items];
  const indexed = items.map((item, index) => ({ item, index }));
  if (sortBy === "item_id") {
    indexed.sort((left, right) => {
      const cmp = left.item.item_id.localeCompare(right.item.item_id);
      return cmp !== 0 ? cmp : left.index - right.index;
    });
    return indexed.map((entry) => entry.item);
  }
  const facetKey = facetKeyOf(sortBy);
  if (facetKey === null) return [...items];
  indexed.sort((left, right) => {
    const a =
      left.item.facets !== undefined && Object.hasOwn(left.item.facets, facetKey)
        ? left.item.facets[facetKey]
        : undefined;
    const b =
      right.item.facets !== undefined && Object.hasOwn(right.item.facets, facetKey)
        ? right.item.facets[facetKey]
        : undefined;
    if (a === undefined && b === undefined) return left.index - right.index;
    if (a === undefined) return 1;
    if (b === undefined) return -1;
    const cmp = compareFacet(a, b);
    return cmp !== 0 ? cmp : left.index - right.index;
  });
  return indexed.map((entry) => entry.item);
}

/** Key → choice value, for choices that declare a key. Empty unless the ruling is a choice. */
export function keyMap(item: ItemV2): Map<string, string> {
  const map = new Map<string, string>();
  if (item.ruling.kind !== "choice") return map;
  for (const choice of item.ruling.choices) {
    if (choice.key !== undefined && choice.key !== "") {
      map.set(choice.key, choice.value);
    }
  }
  return map;
}

/**
 * Exact key match first. If none, a unique case-insensitive match among choice keys.
 */
export function matchChoiceKey(map: Map<string, string>, key: string): string | undefined {
  const exact = map.get(key);
  if (exact !== undefined) return exact;
  const folded = key.toLowerCase();
  const matches: string[] = [];
  for (const [choiceKey, value] of map) {
    if (choiceKey.toLowerCase() === folded) matches.push(value);
  }
  return matches.length === 1 ? matches[0] : undefined;
}

/** A swipe starts only from a finger or a pen. Empty or unknown types do not count. */
export function isSwipePointerType(pointerType: string): boolean {
  return pointerType === "touch" || pointerType === "pen";
}

/** Selecting text at pointer up means the drag was a selection, not a swipe. */
export function selectionAllowsSwipe(selection: Selection | null): boolean {
  if (selection === null) return true;
  if (selection.rangeCount === 0) return true;
  return selection.isCollapsed;
}

/** Swipe directions claimed by choices. Empty unless the ruling is a choice. */
export function swipeMap(item: ItemV2): { left?: string; right?: string } {
  const map: { left?: string; right?: string } = {};
  if (item.ruling.kind !== "choice") return map;
  for (const choice of item.ruling.choices) {
    if (choice.swipe === "left") map.left = choice.value;
    if (choice.swipe === "right") map.right = choice.value;
  }
  return map;
}

/** Whether a key event should be ignored because focus is in a text field. */
export function keysBlockedByTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const node = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = node.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (node.isContentEditable === true) return true;
  if (typeof node.closest === "function") {
    return node.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']") !== null;
  }
  return false;
}

/** After ruling or skipping `fromId`, the next unruled item; null keeps the current item. */
export function nextUnruledAfter(
  items: ItemV2[],
  states: Map<string, RulingState>,
  fromId: string,
): string | null {
  return nextOpenId(
    items.map((item) => ({
      id: item.item_id,
      status: states.get(item.item_id)?.status ?? "unruled",
    })),
    fromId,
  );
}

export function itemTitle(item: ItemV2): string {
  const data = item.data.item;
  if (data !== null && typeof data === "object" && "title" in data) {
    const title = (data as { title: unknown }).title;
    if (typeof title === "string" && title !== "") return title;
  }
  return item.item_id;
}
