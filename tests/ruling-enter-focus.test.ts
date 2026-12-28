import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { enterSavesTags, isRegionControl, type ElementLike } from "../src/ruling/enter-key";
import { hasSavedAnswer, isFirstSavedAnswerReport, restoredDrafts } from "../src/ruling/draft-state";
import { withoutIds } from "../src/ruling/queue-groups";
import { countToRule } from "../src/ruling/triage-filter";
import type { SavedAnswerEntry, TriageRulingItem } from "../src/ruling/types";

// A tiny element stand-in: enough tag, class and attribute selectors for the selectors these
// predicates use. Real DOM behaviour (Svelte's hashed class names, nesting) is checked in the
// browser; these tests pin the decision logic.
interface FakeEl extends ElementLike {
  tag: string;
  attrs: Record<string, string>;
  parent: FakeEl | null;
  closest(selector: string): FakeEl | null;
  getAttribute(name: string): string | null;
}

function matchesOne(node: FakeEl, sel: string): boolean {
  if (sel.startsWith(".")) {
    return (node.attrs.class ?? "").split(/\s+/).includes(sel.slice(1));
  }
  const attr = sel.match(/^\[([\w-]+)\]$/);
  if (attr) return attr[1]! in node.attrs;
  return node.tag === sel;
}

function el(tag: string, attrs: Record<string, string> = {}, parent: FakeEl | null = null): FakeEl {
  const node: FakeEl = {
    tag,
    attrs,
    parent,
    closest(selector: string): FakeEl | null {
      const parts = selector.split(",").map((p) => p.trim());
      for (let n: FakeEl | null = node; n; n = n.parent) {
        if (parts.some((p) => matchesOne(n, p))) return n;
      }
      return null;
    },
    getAttribute(name: string): string | null {
      return name in attrs ? attrs[name]! : null;
    },
  };
  return node;
}

const detailPane = el("section", { class: "wb-detail-pane" });
const queueGroups = el("div", { class: "wb-queue-groups" });
const outside = el("div", { class: "wb-split" });

// ---- I1a: plain Enter saves tags unless a control on screen uses Enter itself -----------

test("I1a: no target, or a target outside any button, summary or link, saves", () => {
  expect(enterSavesTags(null)).toBe(true);
  expect(enterSavesTags(el("body"))).toBe(true);
  expect(enterSavesTags(el("input", {}, detailPane))).toBe(true);
  expect(enterSavesTags(el("textarea", {}, detailPane))).toBe(true);
});

test("I1a: a span inside an ordinary button is judged by the button, so Enter does not save", () => {
  const button = el("button", { class: "wb-btn" }, detailPane);
  expect(enterSavesTags(el("span", {}, button))).toBe(false);
  expect(enterSavesTags(button)).toBe(false);
});

test("I1a: Decide later, Fine-less verdict buttons and the Details and filter summaries do not save", () => {
  expect(enterSavesTags(el("button", { class: "wb-btn" }, detailPane))).toBe(false);
  expect(enterSavesTags(el("summary", {}, detailPane))).toBe(false);
  expect(enterSavesTags(el("summary", { class: "wb-filters-summary" }, outside))).toBe(false);
  expect(enterSavesTags(el("a", { href: "#x" }, detailPane))).toBe(false);
});

test("I1a: a queue row with aria-current=\"false\" or no aria-current opens the item; it does not save", () => {
  const rowNoCurrent = el("button", { class: "wb-queue-item-btn" }, el("li", {}, queueGroups));
  const rowFalse = el(
    "button",
    { class: "wb-queue-item-btn", "aria-current": "false" },
    el("li", {}, queueGroups),
  );
  expect(enterSavesTags(rowNoCurrent)).toBe(false);
  expect(enterSavesTags(rowFalse)).toBe(false);
});

test("I1a: the queue row of the item on screen (aria-current=\"true\") still saves", () => {
  const row = el(
    "button",
    { class: "wb-queue-item-btn", "aria-current": "true" },
    el("li", {}, queueGroups),
  );
  expect(enterSavesTags(row)).toBe(true);
  expect(enterSavesTags(el("span", {}, row))).toBe(true);
});

test("I1a: a severity button saves, even when its class carries a Svelte scope hash", () => {
  const seg = el("button", { class: "wb-seg-btn svelte-x9k2" }, detailPane);
  expect(enterSavesTags(seg)).toBe(true);
  expect(enterSavesTags(el("span", {}, seg))).toBe(true);
});

test("I1a: the Fine button saves through its stable data-fine attribute", () => {
  expect(enterSavesTags(el("button", { "data-fine": "" }, detailPane))).toBe(true);
});

// ---- I1b: focus follows the selection only when a region control held it ---------------

test("I1b: a button, summary or link inside the queue or This item region counts", () => {
  expect(isRegionControl(el("button", {}, el("li", {}, queueGroups)))).toBe(true);
  expect(isRegionControl(el("button", { class: "wb-btn" }, detailPane))).toBe(true);
  expect(isRegionControl(el("summary", {}, detailPane))).toBe(true);
});

test("I1b: filters, header, batch bar, text fields and nothing count as outside", () => {
  expect(isRegionControl(el("summary", { class: "wb-filters-summary" }, outside))).toBe(false);
  expect(isRegionControl(el("button", { class: "wb-btn-sm" }, outside))).toBe(false);
  expect(isRegionControl(el("input", { type: "checkbox" }, el("div", {}, queueGroups)))).toBe(false);
  expect(isRegionControl(el("textarea", {}, detailPane))).toBe(false);
  expect(isRegionControl(el("input", { type: "search" }, outside))).toBe(false);
  expect(isRegionControl(null)).toBe(false);
});

// ---- I2: a saved answer is loaded once, on the first live or offline snapshot ----------

test("I2: the first live or offline report with a snapshot is the one that may re-sync", () => {
  expect(isFirstSavedAnswerReport(false, "live", true)).toBe(true);
  expect(isFirstSavedAnswerReport(false, "offline", true)).toBe(true);
});

test("I2: connecting, unreachable, error, no snapshot, or a later report never re-sync", () => {
  expect(isFirstSavedAnswerReport(false, "connecting", true)).toBe(false);
  expect(isFirstSavedAnswerReport(false, "unreachable", true)).toBe(false);
  expect(isFirstSavedAnswerReport(false, "error", true)).toBe(false);
  expect(isFirstSavedAnswerReport(false, "live", false)).toBe(false);
  expect(isFirstSavedAnswerReport(true, "live", true)).toBe(false);
  expect(isFirstSavedAnswerReport(true, "offline", true)).toBe(false);
});

test("I2: hasSavedAnswer is true only for an entry that holds an answer", () => {
  const answers: Record<string, SavedAnswerEntry> = {
    a: { answer: { tags: { t1: "mild" } } } as SavedAnswerEntry,
    b: { skipped: true } as SavedAnswerEntry,
  };
  expect(hasSavedAnswer(answers, "a")).toBe(true);
  expect(hasSavedAnswer(answers, "b")).toBe(false);
  expect(hasSavedAnswer(answers, "missing")).toBe(false);
});

// ---- I2b: a saved answer's text and figure are restored, not replaced by defaults -----

test("I2b: quote, reviewed and candidate strings from the saved answer are restored", () => {
  const saved = {
    answer: { quote: "a quote", reviewed: "rev", candidate: "cand" },
  } as unknown as SavedAnswerEntry;
  expect(restoredDrafts(saved, [])).toEqual({
    quote: "a quote",
    reviewed: "rev",
    candidate: "cand",
  });
});

test("I2b: a saved figure_id is selected only when it is among the candidates", () => {
  const saved = { answer: { figure_id: "fig-2" } } as unknown as SavedAnswerEntry;
  const candidates = [{ figure_id: "fig-1" }, { figure_id: "fig-2" }];
  expect(restoredDrafts(saved, candidates).figureId).toBe("fig-2");
  expect(restoredDrafts(saved, [{ figure_id: "fig-1" }]).figureId).toBeUndefined();
  expect(restoredDrafts(saved, undefined).figureId).toBeUndefined();
});

test("I2b: non-string text and missing entries restore nothing", () => {
  const odd = {
    answer: { quote: 5, reviewed: null, candidate: ["x"] },
  } as unknown as SavedAnswerEntry;
  expect(restoredDrafts(odd, [])).toEqual({});
  expect(restoredDrafts(undefined, [])).toEqual({});
  expect(restoredDrafts({ skipped: true } as SavedAnswerEntry, [])).toEqual({});
});

// ---- Blind isolation: the key module imports types only -------------------------------

test("I1a: enter-key.ts and draft-state.ts import only types, so the blind page can use them", () => {
  for (const file of ["enter-key.ts", "draft-state.ts"]) {
    const src = readFileSync(join(import.meta.dir, "../src/ruling", file), "utf8");
    const imports = src.match(/^\s*import\b.*$/gm) ?? [];
    for (const line of imports) {
      expect(line).toMatch(/^\s*import type\b/);
    }
  }
});

// ---- M1: a batch save drops its ids from the Decide later set --------------------------

test("M1: withoutIds drops the given ids and leaves the input set alone", () => {
  const before = new Set(["a", "b", "c"]);
  const after = withoutIds(before, ["a", "c", "not-there"]);
  expect([...after]).toEqual(["b"]);
  expect([...before].sort()).toEqual(["a", "b", "c"]);
});

// ---- M2: preview items cannot be ruled, so they do not count in "N to rule" -----------

test("M2: countToRule leaves preview items out of the open count", () => {
  const raw = JSON.parse(
    readFileSync(join(import.meta.dir, "../fixtures/ruling/producers-v2/triage-mixed.json"), "utf8"),
  ) as { items: Array<TriageRulingItem & { ruling?: { kind?: string } }> };
  const base = raw.items[0]!;
  const preview = {
    ...base,
    client_id: "prev-1",
    item_id: "prev-1",
    answer: { kind: "preview" },
  } as unknown as TriageRulingItem;
  const plain = {
    ...base,
    client_id: "tags-1",
    item_id: "tags-1",
    answer: { kind: "tags", tags: ["t1"] },
  } as unknown as TriageRulingItem;
  expect(countToRule([preview, plain], {}, new Set())).toBe(1);
  expect(countToRule([preview], {}, new Set())).toBe(0);
});
