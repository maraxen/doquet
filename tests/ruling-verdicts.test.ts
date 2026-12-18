import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { plugin } from "bun";
import { compile } from "svelte/compiler";
import { render } from "svelte/server";
import { FORBIDDEN_SHOW_KEYS } from "../src/ruling/blind-filter";
import { choicesFor, labelFor, type Choice } from "../src/ruling/choices";
import { canRuleByKey, keyAllowedWithoutItem, sheetBlocksKeys } from "../src/ruling/layout";
import { orderVerdicts, primaryOf, ruleIfSelected, sourceLine } from "../src/ruling/verdicts";
import type { BlindRulingItem, RulingAnswerSpec, TriageRulingItem, WorkbenchSnapshot } from "../src/ruling/types";

plugin({
  name: "svelte-server-compile",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const { js } = compile(source, { filename: path, generate: "server" });
      return { contents: js.code, loader: "js" };
    });
  },
});

const root = import.meta.dir + "/..";

const four: Choice[] = ["a", "b", "c", "d"].map((value) => ({ value, label: value.toUpperCase(), payload: { value } }));

// --- 1-2. ordering -----------------------------------------------------------------------

test("orderVerdicts compact: original order without a primary, primary first with one, all grid", () => {
  const plain = orderVerdicts(four, null, "compact");
  expect(plain.map((v) => v.value)).toEqual(["a", "b", "c", "d"]);
  expect(plain.every((v) => v.role === "grid")).toBe(true);
  const withPrimary = orderVerdicts(four, "c", "compact");
  expect(withPrimary.map((v) => v.value)).toEqual(["c", "a", "b", "d"]);
  expect(withPrimary.every((v) => v.role === "grid")).toBe(true);
  expect(withPrimary[0]).toEqual({ value: "c", label: "C", payload: { value: "c" }, role: "grid" });
});

test("orderVerdicts large: primary, pair, pair, quiet; without a primary pair, pair, quiet", () => {
  expect(orderVerdicts(four, "c", "large").map((v) => [v.value, v.role])).toEqual([
    ["c", "primary"],
    ["a", "pair"],
    ["b", "pair"],
    ["d", "quiet"],
  ]);
  expect(orderVerdicts(four, null, "large").map((v) => [v.value, v.role])).toEqual([
    ["a", "pair"],
    ["b", "pair"],
    ["c", "quiet"],
    ["d", "quiet"],
  ]);
});

// --- 3. primaryOf ------------------------------------------------------------------------

test("primaryOf: swipe.right when a valid, reversible choice; otherwise null", () => {
  const spec = { kind: "binary", positive: "present", negative: "absent", swipe: { right: "absent" } } as RulingAnswerSpec;
  expect(primaryOf(spec)).toBe("absent");
  expect(primaryOf({ kind: "binary", positive: "present", negative: "absent" } as RulingAnswerSpec)).toBeNull();
  expect(
    primaryOf({ kind: "binary", positive: "present", negative: "absent", swipe: { right: "zzz" } } as RulingAnswerSpec),
  ).toBeNull();
  const irreversible = {
    kind: "binary",
    positive: "present",
    negative: "absent",
    swipe: { right: "absent" },
    irreversible: ["absent"],
  } as RulingAnswerSpec;
  expect(primaryOf(irreversible)).toBeNull();
  const order = orderVerdicts(choicesFor(irreversible), primaryOf(irreversible), "compact");
  expect(order.map((v) => v.value)).toEqual(["present", "absent"]);
});

// --- render helpers ----------------------------------------------------------------------

async function renderGroup(props: Record<string, unknown>): Promise<string> {
  const { default: VerdictGroup } = await import("../src/ruling/components/VerdictGroup.svelte");
  return render(VerdictGroup as never, {
    props: { choices: four, primary: null, chosen: null, size: "compact", disabled: false, onChoose: () => {}, ...props },
  }).body;
}

function buttons(html: string): { open: string; text: string }[] {
  return [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({
    open: m[1]!,
    text: m[2]!.replace(/<[^>]+>/g, "").trim(),
  }));
}

// --- 4-5. VerdictGroup -------------------------------------------------------------------

test("VerdictGroup: only the chosen button is pressed, and it carries the pill class", async () => {
  for (const size of ["compact", "large"]) {
    const html = await renderGroup({ chosen: "b", size });
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Your ruling"');
    const all = buttons(html);
    expect(all).toHaveLength(4);
    const pressed = all.filter((b) => b.open.includes('aria-pressed="true"'));
    expect(pressed).toHaveLength(1);
    expect(pressed[0]!.text).toBe("B");
    expect(pressed[0]!.open).toContain("rl-choice-pill");
    expect(all.filter((b) => b.open.includes("rl-choice-pill"))).toHaveLength(1);
  }
});

test("VerdictGroup labels match labelFor, so blank labels fall back to the humanised value", async () => {
  const spec = { kind: "ack", actions: ["ack", "needs_work"], labels: { ack: "   ", needs_work: "" } } as RulingAnswerSpec;
  const choices = choicesFor(spec);
  const html = await renderGroup({ choices, size: "large" });
  expect(buttons(html).map((b) => b.text)).toEqual([labelFor(spec, "ack"), labelFor(spec, "needs_work")]);
  expect(buttons(html).map((b) => b.text)).toEqual(["Ack", "Needs work"]);
});

test("VerdictGroup: the primary is first and gradient-toned; a drop value is drop-toned", async () => {
  const choices = choicesFor({ kind: "approve", actions: ["approve", "dismiss"] } as RulingAnswerSpec);
  const html = await renderGroup({ choices, primary: "approve", size: "large" });
  const [first, second] = buttons(html);
  expect(first!.text).toBe("Approve");
  expect(first!.open).toContain("rl-choice-primary");
  expect(second!.open).toContain("rl-choice-drop");
});

test("VerdictGroup compact: primary gets the primary tone; drop is drop; first other is keep, the rest neutral", async () => {
  const choices = ["promote_to_spec", "dismiss", "later", "other"].map((value) => ({
    value,
    label: value,
    payload: { action: value },
  }));
  const html = await renderGroup({ choices, primary: "promote_to_spec", size: "compact" });
  const tones = buttons(html).map((b) => b.open.match(/rl-choice-(primary|drop|keep|neutral)/)![1]);
  expect(tones).toEqual(["primary", "drop", "keep", "neutral"]);
  expect(buttons(html).map((b) => b.text)[0]).toBe("promote_to_spec");
  // Without a primary the first non-drop button is keep.
  const plain = await renderGroup({ choices, primary: null, size: "compact" });
  expect(buttons(plain).map((b) => b.open.match(/rl-choice-(primary|drop|keep|neutral)/)![1])).toEqual([
    "keep",
    "drop",
    "neutral",
    "neutral",
  ]);
});

test("current card shows a source line and full text; others do not; blind has no source line", async () => {
  const html = await renderTriage([triageItem("one"), triageItem("two")]);
  const [current, other] = articles(html);
  expect(current).toContain("wb-queue-source");
  expect(current).toContain("wb-queue-snippet-full");
  expect(other).not.toContain("wb-queue-source");
  expect(other).not.toContain("wb-queue-snippet-full");
  const { default: BlindWorkbench } = await import("../src/ruling/components/BlindWorkbench.svelte");
  const blind = render(BlindWorkbench, {
    props: { initialSnapshot: snapshot("blind", ["o1", "o2"].map(blindItem)), narrow: true },
  }).body;
  expect(blind).not.toContain("wb-queue-source");
  expect(blind).toContain("wb-queue-snippet-full");
});

test("narrow hides the batch checkbox column; wide keeps it", async () => {
  const items = [triageItem("one"), triageItem("two")];
  expect(await renderTriage(items, true)).not.toContain("wb-checkbox-cell");
  expect(await renderTriage(items, false)).toContain("wb-checkbox-cell");
});

test("a repin approve (sha or freshness detail) shows Open, not single-tap verdicts", async () => {
  const repin = triageItem("rp", { kind: "approve", actions: ["approve", "dismiss"] });
  (repin as unknown as { show: Record<string, unknown> }).show.sha256 = "ab".repeat(32);
  const html = await renderTriage([repin]);
  const [card] = articles(html);
  expect(card).not.toContain('role="group"');
  expect(card).toMatch(/<button[^>]*>\s*Open\s*<\/button>/);
});

test("the fallback current card (selection not in the tab) shows Open and no verdict group", async () => {
  const { default: RulingLayout } = await import("../src/ruling/components/RulingLayout.svelte");
  const { createRawSnippet } = await import("svelte");
  const snip = (html: string) => createRawSnippet(() => ({ render: () => html }));
  const html = render(RulingLayout as never, {
    props: {
      groups: [{ key: "open", title: "To rule", tab: "To rule", items: [{ id: "r1" }, { id: "r2" }] }],
      activeTab: "open",
      onTab: () => {},
      selectedId: "elsewhere",
      onSelect: () => {},
      open: false,
      onBack: () => {},
      title: "T",
      progress: { done: 0, total: 2 },
      narrow: true,
      row: snip("<span>row</span>"),
      verdicts: snip('<div role="group">v</div>'),
      detail: snip("<span>d</span>"),
      tools: snip("<span>t</span>"),
      chrome: snip("<span>c</span>"),
    },
  }).body;
  expect(html).not.toContain('role="group"');
  expect(html).toMatch(/<button[^>]*>\s*Open\s*<\/button>/);
});

test("sourceLine: file and local id from the last segment; never repeats the adapter", () => {
  expect(sourceLine("demo.ideas", "demo.ideas|ideas.jsonl:idea-003", null)).toBe("ideas.jsonl, idea-003");
  expect(sourceLine("demo.ideas", "ideas.jsonl:idea-003", "ignored")).toBe("ideas.jsonl, idea-003");
  expect(sourceLine("prose.feedback", "item_7", null)).toBe("prose.feedback, item_7");
  expect(sourceLine("prose.feedback", "a|b|item_7", "meta.src")).toBe("meta.src, item_7");
  expect(sourceLine("demo.ideas", "demo.ideas|plain", undefined)).toBe("demo.ideas, plain");
});

test("neutral choices on the current card sit on the surface", () => {
  const css = (readFileSync(root + "/src/styles/ui.css", "utf8") + readFileSync(root + "/src/styles/ruling.css", "utf8"));
  expect(css).toMatch(/\.rl-card-current \.rl-choice-neutral\s*\{\s*background:\s*var\(--surface\);\s*color:\s*var\(--on-verdict-neutral\);/);
});

test("sheetBlocksKeys: the ruling keys are inert only while the narrow sheet is open", () => {
  expect(sheetBlocksKeys(true, true)).toBe(true);
  expect(sheetBlocksKeys(true, false)).toBe(false);
  expect(sheetBlocksKeys(false, true)).toBe(false);
});

test("canRuleByKey: only a selection inside the active tab can be ruled by key", () => {
  expect(canRuleByKey("a", ["a", "b"])).toBe(true);
  expect(canRuleByKey("z", ["a", "b"])).toBe(false);
  expect(canRuleByKey(null, ["a"])).toBe(false);
  expect(canRuleByKey("a", [])).toBe(false);
});

test("both workbenches' key handlers use the sheet and tab guards, and y/n/s are behind canRuleByKey", () => {
  for (const f of ["TriageWorkbench.svelte", "BlindWorkbench.svelte"]) {
    const src = readFileSync(root + "/src/ruling/components/" + f, "utf8");
    const handler = src.slice(src.indexOf("function handleKeydown"), src.indexOf("onMount("));
    expect(handler).toContain("sheetBlocksKeys(narrow, filtersOpen)");
    // The sheet guard comes before any rule or move key.
    expect(handler.indexOf("sheetBlocksKeys")).toBeLessThan(handler.indexOf('ev.key === "j"'));
    expect(handler.indexOf("sheetBlocksKeys")).toBeLessThan(handler.indexOf("saveCurrent"));
    const s = handler.slice(handler.indexOf('ev.key === "s"'), handler.indexOf('ev.key === "r"'));
    expect(s).toContain("canRuleByKey(");
    const yn = handler.slice(handler.indexOf('ev.key === "y"') - 200, handler.indexOf('ev.key === "y"'));
    expect(yn).toContain("canRuleByKey(");
  }
});

test("keyAllowedWithoutItem: navigation and UI keys only", () => {
  for (const k of ["j", "k", "ArrowDown", "ArrowUp", "/", "?", "Escape", "Tab"]) {
    expect(keyAllowedWithoutItem(k)).toBe(true);
  }
  for (const k of ["Enter", "f", "1", "9", "c", "m", "x", "y", "n", "s", "r", "o"]) {
    expect(keyAllowedWithoutItem(k)).toBe(false);
  }
});

test("both key handlers gate on the active-tab selection after the sheet guard and before any edit, save or rule key", () => {
  for (const f of ["TriageWorkbench.svelte", "BlindWorkbench.svelte"]) {
    const src = readFileSync(root + "/src/ruling/components/" + f, "utf8");
    const h = src.slice(src.indexOf("function handleKeydown"), src.indexOf("onMount("));
    const at = (needle: string) => {
      const i = h.indexOf(needle);
      expect(i).toBeGreaterThan(-1);
      return i;
    };
    const gate = at("!keyAllowedWithoutItem(ev.key)");
    expect(at("showShortcuts")).toBeLessThan(at("sheetBlocksKeys"));
    expect(at("sheetBlocksKeys")).toBeLessThan(gate);
    expect(h.slice(gate - 120, gate)).toContain("canRuleByKey(selectedId, tabIds)");
    for (const needle of ['(ev.metaKey || ev.ctrlKey) && ev.key === "Enter"', 'ev.key === "f"', "/^[1-9]$/", 'ev.key === "c"', 'ev.key === "x"', 'ev.key === "Enter"', 'ev.key === "y"']) {
      if (h.includes(needle)) expect(gate).toBeLessThan(h.indexOf(needle));
    }
  }
});

test("large binary verdicts show [y] and [n] by value; compact and non-binary do not", async () => {
  const choices = choicesFor(binary);
  const large = await renderGroup({ choices, size: "large", hints: { present: "y", absent: "n" } });
  expect(buttons(large).map((b) => b.text)).toEqual(["Yes, defect present [y]", "No, absent [n]"]);
  // The hints follow the value, not the position: a primary that moves absent first keeps [n].
  const moved = await renderGroup({ choices, size: "large", primary: "absent", hints: { present: "y", absent: "n" } });
  expect(buttons(moved).map((b) => b.text)).toEqual(["No, absent [n]", "Yes, defect present [y]"]);
  const compact = await renderGroup({ choices, size: "compact" });
  expect(buttons(compact).map((b) => b.text)).toEqual(["Yes, defect present", "No, absent"]);
});

test("disabled opacity is a token", () => {
  const css = (readFileSync(root + "/src/styles/ui.css", "utf8") + readFileSync(root + "/src/styles/ruling.css", "utf8"));
  expect(css).not.toMatch(/opacity:\s*0\.\d/);
  expect(readFileSync(root + "/src/styles/tokens.css", "utf8")).toContain("--opacity-disabled: 0.45;");
});

test("verdict styles use tokens only and keep a 44px minimum", () => {
  const css = (readFileSync(root + "/src/styles/ui.css", "utf8") + readFileSync(root + "/src/styles/ruling.css", "utf8"));
  const rule = (sel: string) => {
    const m = css.match(new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
    expect(m).not.toBeNull();
    return m![1]!;
  };
  expect(rule(".rl-choice")).toMatch(/min-height:\s*44px/);
  expect(rule(".rl-choice-primary")).toMatch(/background:\s*var\(--verdict-primary\);\s*color:\s*var\(--on-verdict-primary\)/);
  expect(rule(".rl-choice-keep")).toMatch(/background:\s*var\(--verdict-keep\);\s*color:\s*var\(--on-verdict-keep\)/);
  expect(rule(".rl-choice-neutral")).toMatch(/background:\s*var\(--verdict-neutral\);\s*color:\s*var\(--on-verdict-neutral\)/);
  expect(rule(".rl-choice-drop")).toMatch(/background:\s*var\(--verdict-drop\);\s*color:\s*var\(--on-verdict-drop\)/);
  expect(rule(".rl-choice-pill")).toMatch(/border-radius:\s*var\(--radius-pill\)/);
  expect(rule(".rl-choices-compact")).toMatch(/gap:\s*var\(--space-0-5\)/);
});

// --- 6-7. feed and blind -----------------------------------------------------------------

const binary = { kind: "binary", positive: "present", negative: "absent" } as const;

function triageItem(id: string, answer: unknown = binary): TriageRulingItem {
  return {
    client_id: id,
    item_id: `item|${id}`,
    feature: "prose.feedback",
    adapter: "prose.feedback",
    inputs_sha256: "5".repeat(64),
    answer,
    show: { text: `Text of ${id}.` },
  } as unknown as TriageRulingItem;
}

function blindItem(id: string): BlindRulingItem {
  return {
    client_id: id,
    feature: "prose.rubric",
    adapter: "prose.text",
    inputs_sha256: "a".repeat(64),
    answer_status: "unruled",
    answer: binary,
    show: { text: `Blind text of ${id}.` },
    facets: { deck: "demo", surface: "slide_text", adapter: "prose.text" },
  } as unknown as BlindRulingItem;
}

function snapshot(mode: "triage" | "blind", items: unknown[]): WorkbenchSnapshot {
  return {
    packet_v: 2,
    packet_id: "pkt-verdicts",
    epistemic_mode: mode,
    read_only: false,
    total_open_count: items.length,
    remaining_count: 0,
    items,
    revs: {},
    answers: {},
  } as unknown as WorkbenchSnapshot;
}

async function renderTriage(items: TriageRulingItem[], narrow = true): Promise<string> {
  const { default: TriageWorkbench } = await import("../src/ruling/components/TriageWorkbench.svelte");
  return render(TriageWorkbench, { props: { initialSnapshot: snapshot("triage", items), narrow } }).body;
}

function articles(html: string): string[] {
  return [...html.matchAll(/<article[^>]*>[\s\S]*?<\/article>/g)].map((m) => m[0]);
}

test("feed: the current binary card has verdicts inside the article but outside the select button", async () => {
  const html = await renderTriage([triageItem("one"), triageItem("two")]);
  const [current, other] = articles(html);
  expect(current).toContain('role="group"');
  expect(other).not.toContain('role="group"');
  const select = current!.match(/<button[^>]*class="[^"]*rl-card-btn[^"]*"[\s\S]*?<\/button>/);
  expect(select).not.toBeNull();
  expect(select![0]).not.toContain('role="group"');
  expect(select![0]).not.toContain("rl-choice");
  const after = current!.slice(current!.indexOf(select![0]) + select![0].length);
  expect(after).toContain('role="group"');
});

test("feed: a tags item shows Open and no verdict group", async () => {
  const tags = triageItem("tg", { kind: "tags", tags: ["x", "y"] });
  const html = await renderTriage([tags]);
  const [card] = articles(html);
  expect(card).not.toContain('role="group"');
  expect(card).toMatch(/<button[^>]*>\s*Open\s*<\/button>/);
});

test("blind: no forbidden word, no identity rail, verdicts rendered", async () => {
  const { default: BlindWorkbench } = await import("../src/ruling/components/BlindWorkbench.svelte");
  for (const narrow of [true, false]) {
    const html = render(BlindWorkbench, {
      props: { initialSnapshot: snapshot("blind", ["o1", "o2"].map(blindItem)), narrow },
    }).body;
    const lower = html.toLowerCase();
    const forbidden = [...[...FORBIDDEN_SHOW_KEYS].filter((k) => k !== "tag"), "session_relayed", "open in editor", "data-tag"];
    for (const word of forbidden) expect(lower).not.toContain(word);
    expect(html).not.toMatch(/\btag\b/i);
    expect(html).not.toContain("rl-identity");
    for (const m of html.matchAll(/class="([^"]*)"/g)) expect(m[1]).not.toContain("-tag-");
    expect(html).toContain("rl-choice");
  }
});

async function renderLayout(selectedId: string | null): Promise<string> {
  const { default: RulingLayout } = await import("../src/ruling/components/RulingLayout.svelte");
  const { createRawSnippet } = await import("svelte");
  const snip = (html: string) => createRawSnippet(() => ({ render: () => html }));
  return render(RulingLayout as never, {
    props: {
      groups: [{ key: "open", title: "To rule", tab: "To rule", items: [{ id: "r1" }, { id: "r2" }] }],
      activeTab: "open",
      onTab: () => {},
      selectedId,
      onSelect: () => {},
      open: false,
      onBack: () => {},
      title: "T",
      progress: { done: 0, total: 2 },
      narrow: true,
      row: createRawSnippet((item: () => { id: string }) => ({ render: () => `<span>row ${item().id}</span>` })),
      verdicts: createRawSnippet((item: () => { id: string }) => ({
        render: () => `<div role="group">verdicts ${item().id}</div>`,
      })),
      detail: snip("<span>d</span>"),
      tools: snip("<span>t</span>"),
      chrome: snip("<span>c</span>"),
    },
  }).body;
}

test("feed: verdicts show only on the card whose id is the selected id", async () => {
  const selected = await renderLayout("r2");
  expect(selected).toContain("verdicts r2");
  expect(selected).not.toContain("verdicts r1");
  // The selection is not in the active tab: the first card is current, but carries no verdicts.
  const stray = await renderLayout("not-in-this-tab");
  expect(stray).toContain("rl-card-current");
  expect(stray).not.toContain('role="group"');
  const none = await renderLayout(null);
  expect(none).not.toContain('role="group"');
});

test("ruleIfSelected rules only the selected item, otherwise selects it", () => {
  const calls: string[] = [];
  const rule = () => calls.push("rule");
  const select = (id: string) => calls.push(`select ${id}`);
  expect(ruleIfSelected("a", "a", rule, select)).toBe(true);
  expect(ruleIfSelected("a", "b", rule, select)).toBe(false);
  expect(ruleIfSelected("a", null, rule, select)).toBe(false);
  expect(calls).toEqual(["rule", "select a", "select a"]);
});

test("both workbenches' feed verdicts go through ruleIfSelected", () => {
  for (const f of ["TriageWorkbench.svelte", "BlindWorkbench.svelte"]) {
    const src = readFileSync(root + "/src/ruling/components/" + f, "utf8");
    const snippet = src.slice(src.indexOf("{#snippet verdicts("), src.indexOf("{#snippet footer()"));
    expect(snippet).toContain("ruleIfSelected(");
    expect(snippet).not.toMatch(/onChoose=\{\(choice\) => void submit/);
  }
});

test("verdicts.ts imports only types and choices; BlindWorkbench stays free of triage code", () => {
  const v = readFileSync(root + "/src/ruling/verdicts.ts", "utf8");
  const imports = [...v.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  expect(imports.every((p) => p === "./choices" || p === "./types")).toBe(true);
  const blind = readFileSync(root + "/src/ruling/components/BlindWorkbench.svelte", "utf8");
  for (const w of ["triage-filter", "WaiversPreview", "Open in Editor"]) expect(blind).not.toContain(w);
});
