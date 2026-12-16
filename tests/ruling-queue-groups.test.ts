import { expect, test } from "bun:test";
import {
  groupQueue,
  needsSelectionSync,
  nextOpenId,
  rangeIds,
} from "../src/ruling/queue-groups";
import type { AnswerStatus } from "../src/ruling/types";

type Row = { id: string; status: AnswerStatus };

const statusOf = (r: Row): AnswerStatus => r.status;

test("groupQueue orders To rule, Decide later, Done and maps unruled, skipped, ruled", () => {
  const rows: Row[] = [
    { id: "r1", status: "ruled" },
    { id: "s1", status: "skipped" },
    { id: "u1", status: "unruled" },
  ];
  const groups = groupQueue(rows, statusOf);
  expect(groups.map((g) => g.key)).toEqual(["open", "later", "done"]);
  expect(groups.map((g) => g.title)).toEqual(["To rule", "Decide later", "Done"]);
  expect(groups.map((g) => g.items.map((r) => r.id))).toEqual([["u1"], ["s1"], ["r1"]]);
});

test("groupQueue omits empty groups", () => {
  const rows: Row[] = [
    { id: "u1", status: "unruled" },
    { id: "u2", status: "unruled" },
  ];
  const groups = groupQueue(rows, statusOf);
  expect(groups.map((g) => g.key)).toEqual(["open"]);
  expect(groups[0]!.items).toHaveLength(2);
});

test("groupQueue returns no groups for an empty list", () => {
  expect(groupQueue([] as Row[], statusOf)).toEqual([]);
});

test("groupQueue keeps the item order inside each group", () => {
  const rows: Row[] = [
    { id: "a", status: "unruled" },
    { id: "b", status: "ruled" },
    { id: "c", status: "unruled" },
    { id: "d", status: "unruled" },
  ];
  const open = groupQueue(rows, statusOf).find((g) => g.key === "open");
  expect(open?.items.map((r) => r.id)).toEqual(["a", "c", "d"]);
});

test("groupQueue does not mutate its input", () => {
  const rows: Row[] = [
    { id: "r1", status: "ruled" },
    { id: "u1", status: "unruled" },
  ];
  const before = rows.slice();
  groupQueue(rows, statusOf);
  expect(rows).toEqual(before);
});

const order = (...pairs: [string, AnswerStatus][]) =>
  pairs.map(([id, status]) => ({ id, status }));

test("nextOpenId picks the next open item after the current one", () => {
  const o = order(["a", "unruled"], ["b", "unruled"], ["c", "skipped"], ["d", "unruled"]);
  expect(nextOpenId(o, "a")).toBe("b");
  expect(nextOpenId(o, "b")).toBe("d");
});

test("nextOpenId wraps to the first open item when the current one is last", () => {
  const o = order(["a", "unruled"], ["b", "ruled"], ["c", "unruled"]);
  expect(nextOpenId(o, "c")).toBe("a");
});

test("nextOpenId returns null when no other item is open", () => {
  const o = order(["a", "unruled"], ["b", "ruled"], ["c", "skipped"]);
  expect(nextOpenId(o, "a")).toBeNull();
  expect(nextOpenId([], "a")).toBeNull();
});

test("nextOpenId starts from the front when the current id is not in the order", () => {
  const o = order(["a", "ruled"], ["b", "unruled"]);
  expect(nextOpenId(o, "zz")).toBe("b");
});

test("rangeIds: forward range from the anchor to the target, inclusive", () => {
  expect(rangeIds(["a", "b", "c", "d"], "b", "d")).toEqual(["b", "c", "d"]);
});

test("rangeIds: backward range from the anchor to the target, inclusive", () => {
  expect(rangeIds(["a", "b", "c", "d"], "d", "b")).toEqual(["b", "c", "d"]);
});

test("rangeIds: a null anchor returns only the target", () => {
  expect(rangeIds(["a", "b", "c"], null, "b")).toEqual(["b"]);
});

test("rangeIds: an anchor that is no longer displayed returns only the target", () => {
  expect(rangeIds(["a", "b", "c"], "zz", "b")).toEqual(["b"]);
});

test("rangeIds: uses the order as it is now, not the order when the anchor was set", () => {
  // Anchor "a" was set when the order was a,b,c,d; ruling and regrouping moved c to the front.
  expect(rangeIds(["c", "a", "b", "d"], "a", "d")).toEqual(["a", "b", "d"]);
});

test("needsSelectionSync: only when the shown item is not the selected id", () => {
  expect(needsSelectionSync("a", "b")).toBe(true);
  expect(needsSelectionSync("a", "a")).toBe(false);
  expect(needsSelectionSync(null, "b")).toBe(false);
});
