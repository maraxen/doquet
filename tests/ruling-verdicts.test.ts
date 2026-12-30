import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { plugin } from "bun";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { FORBIDDEN_SHOW_KEYS } from "../src/ruling/blind-filter";
import { choicesFor, labelFor, type Choice } from "../src/ruling/choices";
import { canRuleByKey, keyAllowedWithoutItem, sheetBlocksKeys } from "../src/ruling/layout";
import { orderVerdicts, primaryOf, ruleIfSelected, sourceLine } from "../src/ruling/verdicts";
import type { RulingAnswerSpec } from "../src/ruling/types";
import type { PacketV2 } from "../src/ruling/v2/types";
import { loadOrThrow, renderPacketHtml, renderV2Cards, renderV2List, renderV2Shell, withStackView } from "./helpers/v2-ssr";

plugin({
  name: "svelte-server-compile",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const { js } = compile(source, { filename: path, generate: "server" });
      return { contents: js.code, loader: "js" };
    });
    build.onLoad({ filter: /\.svelte\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const transpiled = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
      const { js } = compileModule(transpiled, {
        filename: path.replace(/\.ts$/, ".js"),
        generate: "client",
      });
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

function loadVerdictsFixture(name: string): PacketV2 {
  return JSON.parse(readFileSync(root + "/fixtures/ruling/verdicts-v2/" + name, "utf8")) as PacketV2;
}

test("current v2 card shows the item text; other list rows stay collapsed; blind has no source line", async () => {
  const packet = loadVerdictsFixture("two-binary.json");
  const stack = await renderV2Shell(withStackView(loadOrThrow(packet)));
  expect(stack).toContain("Text of one.");
  expect(stack).not.toContain("Text of two.");
  expect(stack).not.toContain("wb-queue-source");
  const list = await renderV2List(loadOrThrow(packet));
  expect(list).toContain("Text of one.");
  expect(list).toContain("Text of two.");
  expect(list).toContain('role="group"');
  expect((list.match(/role="group"/g) ?? []).length).toBe(1);
  const blind = await renderV2Shell(withStackView(loadOrThrow(loadVerdictsFixture("blind.json"))));
  expect(blind).not.toContain("wb-queue-source");
  expect(blind).toContain("Blind text of o1.");
});

test("ineligible binary items have no batch checkbox on narrow or wide", async () => {
  const packet = loadOrThrow(loadVerdictsFixture("two-binary.json"));
  expect(await renderV2List(packet, true)).not.toContain("wb-checkbox-cell");
  expect(await renderV2List(packet, false)).not.toContain("wb-checkbox-cell");
});

test("batch-eligible ack items show a checkbox in the list view", async () => {
  const packet = loadOrThrow(loadVerdictsFixture("ack-batch.json"));
  const html = await renderV2List(packet);
  expect(html).toContain("wb-checkbox-cell");
  expect(html).toContain("Select ack_one for batch action");
});

test("a repin approve still shows its sha and the approve choices", async () => {
  const html = (await renderPacketHtml(loadVerdictsFixture("repin-approve.json"))).html;
  expect(html).toContain("ab".repeat(32));
  expect(html).toContain('role="group"');
  expect(html).toContain("Approve");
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

test("v2 stack key handler ignores keys while a text field is focused", () => {
  const src = readFileSync(root + "/src/ruling/v2/views/StackView.svelte", "utf8");
  expect(src).toContain("keysBlockedByTarget");
  expect(src).toContain("matchChoiceKey");
});

test("keyAllowedWithoutItem: navigation and UI keys only", () => {
  for (const k of ["j", "k", "ArrowDown", "ArrowUp", "/", "?", "Escape", "Tab"]) {
    expect(keyAllowedWithoutItem(k)).toBe(true);
  }
  for (const k of ["Enter", "f", "1", "9", "c", "m", "x", "y", "n", "s", "r", "o"]) {
    expect(keyAllowedWithoutItem(k)).toBe(false);
  }
});

test("v2 stack rules the current unruled item from a declared choice key", () => {
  const src = readFileSync(root + "/src/ruling/v2/views/StackView.svelte", "utf8");
  const handler = src.slice(src.indexOf("function onKeydown"), src.indexOf("$effect("));
  expect(handler).toContain("if (!current) return");
  expect(handler).toContain("matchChoiceKey(keyMap(current), ev.key)");
  expect(handler).toContain("ruleCurrent(value)");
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

test("feed: the current binary card has verdicts; collapsed list rows do not", async () => {
  const packet = loadOrThrow(loadVerdictsFixture("two-binary.json"));
  const stack = await renderV2Shell(withStackView(packet));
  expect(stack).toContain('role="group"');
  expect(stack).toContain("rl-choice");
  const list = await renderV2List(packet);
  expect(list).toContain('role="group"');
  expect((list.match(/role="group"/g) ?? []).length).toBe(1);
  const cards = await renderV2Cards(packet);
  expect(cards).toContain('role="group"');
});

test("feed: a tags item shows Fine and Save, not a choice group", async () => {
  const html = (
    await renderPacketHtml(
      loadVerdictsFixture("tags.json"),
    )
  ).html;
  expect(html).toContain("Fine (no defect)");
  expect(html).toContain("Save");
  expect(html).not.toContain('aria-label="Your ruling"');
});

test("blind: no forbidden word, no identity rail, verdicts rendered", async () => {
  for (const touch of [true, false]) {
    const packet = loadOrThrow(loadVerdictsFixture("blind.json"));
    const html = await renderV2Shell(withStackView(packet), touch);
    const cards = await renderV2Cards(packet);
    const combined = `${html}\n${cards}`;
    const lower = combined.toLowerCase();
    const forbidden = [...[...FORBIDDEN_SHOW_KEYS].filter((k) => k !== "tag"), "session_relayed", "open in editor", "data-tag"];
    for (const word of forbidden) expect(lower).not.toContain(word);
    expect(combined).not.toMatch(/\btag\b/i);
    expect(combined).not.toContain("rl-identity");
    for (const m of combined.matchAll(/class="([^"]*)"/g)) expect(m[1]).not.toContain("-tag-");
    expect(html).toContain("rl-choice");
  }
});

test("feed: list view keeps verdicts off the collapsed rows until a card is selected", async () => {
  const packet = loadOrThrow(loadVerdictsFixture("two-binary.json"));
  const list = await renderV2List(packet);
  expect(list).toContain("Text of one.");
  expect(list).toContain("Text of two.");
  expect(list).toContain('role="group"');
  expect((list.match(/role="group"/g) ?? []).length).toBe(1);
  const stack = await renderV2Shell(withStackView(packet));
  expect(stack).toContain("Text of one.");
  expect(stack).not.toContain("Text of two.");
  expect(stack).toContain('role="group"');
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

test("v2 choices dispatch the chosen value from the card", () => {
  const src = readFileSync(root + "/src/ruling/v2/components/Choices.svelte", "utf8");
  expect(src).toContain("onChoose={ruleChoice}");
  expect(src).toContain('name: "rule"');
});

// --- option details (D2) -----------------------------------------------------------------

function idOf(open: string, attr: "aria-describedby" | "aria-labelledby"): string | undefined {
  return new RegExp(`${attr}="([^"]+)"`).exec(open)?.[1];
}

test("VerdictGroup: a detail is a second line, the button is described by it, and its label stays the name", async () => {
  const html = await renderGroup({
    choices: [
      { value: "keep", label: "Keep", payload: {} },
      { value: "revise", label: "Revise", payload: {} },
    ],
    details: { keep: "Costs 2 hours" },
    detailScope: "scope-7-item-a",
  });
  const keep = buttons(html).find((b) => b.text.startsWith("Keep"))!;
  expect(keep.text).toContain("Costs 2 hours");
  const described = idOf(keep.open, "aria-describedby");
  expect(described).toBeDefined();
  expect(html).toMatch(new RegExp(`id="${described}"[^>]*>Costs 2 hours<`));
  const named = idOf(keep.open, "aria-labelledby");
  expect(named).toBeDefined();
  expect(html).toMatch(new RegExp(`id="${named}"[^>]*>Keep<`));
});

test("VerdictGroup: a button without a detail renders as before, with no description", async () => {
  const html = await renderGroup({
    choices: [
      { value: "keep", label: "Keep", payload: {} },
      { value: "revise", label: "Revise", payload: {} },
    ],
    details: { keep: "Costs 2 hours" },
    detailScope: "scope-7-item-a",
  });
  const revise = buttons(html).find((b) => b.text === "Revise")!;
  expect(revise).toBeDefined();
  expect(revise.open).not.toContain("aria-describedby");
  expect(revise.open).not.toContain("aria-labelledby");
  const plain = await renderGroup({
    choices: [{ value: "revise", label: "Revise", payload: {} }],
  });
  expect(plain).not.toContain("Costs 2 hours");
  expect(buttons(plain)[0]!.text).toBe("Revise");
});

test("VerdictGroup: detail ids differ between two scopes, so a board with many cards stays unique", async () => {
  const one = await renderGroup({
    choices: [{ value: "keep", label: "Keep", payload: {} }],
    details: { keep: "Costs 2 hours" },
    detailScope: "scope-1-item-a",
  });
  const two = await renderGroup({
    choices: [{ value: "keep", label: "Keep", payload: {} }],
    details: { keep: "Costs 2 hours" },
    detailScope: "scope-1-item-b",
  });
  const idOne = idOf(buttons(one)[0]!.open, "aria-describedby");
  const idTwo = idOf(buttons(two)[0]!.open, "aria-describedby");
  expect(idOne).toBeDefined();
  expect(idOne).not.toBe(idTwo);
});

test("VerdictGroup: a detail is rendered as text, never as markup", async () => {
  const html = await renderGroup({
    choices: [{ value: "keep", label: "Keep", payload: {} }],
    details: { keep: "<b>bold</b>" },
    detailScope: "scope-x",
  });
  expect(html).not.toContain("<b>bold");
  expect(html).toContain("&lt;b");
  expect(html).toContain("bold&lt;/b");
});

test("verdicts.ts imports only types and choices; the v2 shell stays free of triage workbench code", () => {
  const v = readFileSync(root + "/src/ruling/verdicts.ts", "utf8");
  const imports = [...v.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  expect(imports.every((p) => p === "./choices" || p === "./types")).toBe(true);
  const shell = readFileSync(root + "/src/ruling/v2/V2Shell.svelte", "utf8");
  for (const w of ["triage-filter", "WaiversPreview", "Open in Editor", "TriageWorkbench"]) {
    expect(shell).not.toContain(w);
  }
});

test("VerdictGroup: a scope with spaces still gives ids that aria references can name", async () => {
  const html = await renderGroup({
    choices: [{ value: "keep", label: "Keep", payload: {} }],
    details: { keep: "Costs 2 hours" },
    detailScope: "ns1-the choices",
  });
  const labelledBy = /aria-labelledby="([^"]*)"/.exec(html)![1]!;
  const describedBy = /aria-describedby="([^"]*)"/.exec(html)![1]!;
  for (const ref of [labelledBy, describedBy]) {
    expect(ref).not.toMatch(/\s/);
    expect(html).toContain(` id="${ref}"`);
  }
});
