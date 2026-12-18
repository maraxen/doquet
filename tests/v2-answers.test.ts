import { afterAll, expect, test } from "bun:test";
import { plugin } from "bun";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { choicesFor, labelFor } from "../src/ruling/choices";
import { severityForKey } from "../src/ruling/severity-keys";
import type {
  AckAnswerSpec,
  ApproveAnswerSpec,
  BinaryAnswerSpec,
  ClassifyAnswerSpec,
  ConflictChoiceAnswerSpec,
  PreviewAnswerSpec,
  RulingPacket,
  TagsAnswerSpec,
  TriageRulingItem,
} from "../src/ruling/types";
import { CATALOG_ID } from "../src/ruling/v2/catalog";
import { loadPacket } from "../src/ruling/v2/load";
import type {
  AckRulingSpec,
  ApproveRulingSpec,
  ChoiceRulingSpec,
  ConflictRulingSpec,
  ItemV2,
  PacketV2,
  PreviewRulingSpec,
  TagsRulingSpec,
} from "../src/ruling/v2/types";
import { installHappyDom } from "./helpers/happy-dom";
import { compileClientAnswers, compileClientCardTree } from "./helpers/svelte-client";

plugin({
  name: "svelte-v2-answers",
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

const clientOut = join(import.meta.dir, ".v2-answers-client");
const fixtures = join(import.meta.dir, "../fixtures/ruling");

afterAll(() => {
  try {
    rmSync(clientOut, { recursive: true, force: true });
  } catch {
    // Client output is written only by the mount tests.
  }
});

function readPacket(name: string): RulingPacket {
  return JSON.parse(readFileSync(join(fixtures, name), "utf8")) as RulingPacket;
}

function triageItems(): TriageRulingItem[] {
  return readPacket("triage-mixed.json").items as TriageRulingItem[];
}

function binaryFixture(): BinaryAnswerSpec {
  const packet = readPacket("blind-prose.json");
  const item = packet.items.find((entry) => entry.answer.kind === "binary");
  if (!item || item.answer.kind !== "binary") throw new Error("blind-prose.json has no binary item");
  return item.answer;
}

function tagsFixture(): TagsAnswerSpec {
  const packet = readPacket("blind-prose.json");
  const item = packet.items.find((entry) => entry.answer.kind === "tags");
  if (!item || item.answer.kind !== "tags") throw new Error("blind-prose.json has no tags item");
  return item.answer;
}

function conflictFixture(): ConflictChoiceAnswerSpec {
  const item = triageItems().find((entry) => entry.answer.kind === "conflict_choice");
  if (!item || item.answer.kind !== "conflict_choice") {
    throw new Error("triage-mixed.json has no conflict_choice item");
  }
  return item.answer;
}

function tagsTriageFixture(): TagsAnswerSpec {
  const item = triageItems().find((entry) => entry.answer.kind === "tags");
  if (!item || item.answer.kind !== "tags") throw new Error("triage-mixed.json has no tags item");
  return item.answer;
}

/** v1 tags/conflict save: Fine is `{tags:{}}`, otherwise the severity map. Rewrite stays separate. */
function v1TagsAnswer(fine: boolean, tagDraft: Record<string, string>): Record<string, unknown> {
  return fine ? { tags: {} } : { tags: { ...tagDraft } };
}

function v1Rewrite(rewriteDraft: string): string | null {
  return rewriteDraft.trim() || null;
}

/** v1 ack payloadFor: choice payload, trimmed note or null, optional quote. */
function v1AckAnswer(
  spec: AckAnswerSpec,
  action: string,
  noteDraft: string,
  quoteDraft: string,
): Record<string, unknown> {
  const choice = choicesFor(spec).find((entry) => entry.value === action);
  if (!choice) throw new Error(`ack has no action ${action}`);
  return {
    ...choice.payload,
    note: noteDraft.trim() || null,
    ...(quoteDraft.trim() ? { quote: quoteDraft.trim() } : {}),
  };
}

/** v1 approve payloadFor: choice payload plus figure and lock fields when present. */
function v1ApproveAnswer(
  spec: ApproveAnswerSpec,
  action: string,
  selectedFigureId: string,
  quoteDraft: string,
  reviewedDraft: string,
  candidateDraft: string,
): Record<string, unknown> {
  const choice = choicesFor(spec).find((entry) => entry.value === action);
  if (!choice) throw new Error(`approve has no action ${action}`);
  return {
    ...choice.payload,
    ...(selectedFigureId ? { figure_id: selectedFigureId } : {}),
    ...(quoteDraft.trim() ? { quote: quoteDraft.trim() } : {}),
    ...(reviewedDraft.trim() ? { reviewed: reviewedDraft.trim() } : {}),
    ...(candidateDraft.trim() ? { candidate: candidateDraft.trim() } : {}),
  };
}

function choiceFromBinary(spec: BinaryAnswerSpec): ChoiceRulingSpec {
  return {
    kind: "choice",
    choices: choicesFor(spec).map((choice) => ({
      value: choice.value,
      label: choice.label,
    })),
    // v1 binary fields stay on the spec so answerValue can call choicesFor.
    ...({ positive: spec.positive, negative: spec.negative, labels: spec.labels } as object),
  } as ChoiceRulingSpec;
}

function choiceFromClassify(spec: ClassifyAnswerSpec): ChoiceRulingSpec {
  return {
    kind: "choice",
    choices: choicesFor(spec).map((choice) => ({
      value: choice.value,
      label: choice.label,
    })),
    ...({ options: spec.options, labels: spec.labels } as object),
  } as ChoiceRulingSpec;
}

function tagsSpecFromV1(spec: TagsAnswerSpec): TagsRulingSpec {
  return { ...spec, kind: "tags" };
}

function conflictSpecFromV1(spec: ConflictChoiceAnswerSpec): ConflictRulingSpec {
  const { kind: _kind, ...rest } = spec;
  return { ...rest, kind: "conflict" };
}

function ackSpecFromV1(spec: AckAnswerSpec, note?: AckRulingSpec["note"]): AckRulingSpec {
  return { ...spec, kind: "ack", ...(note !== undefined ? { note } : {}) };
}

function approveSpecFromV1(spec: ApproveAnswerSpec): ApproveRulingSpec {
  return { ...spec, kind: "approve" };
}

function previewSpecFromV1(spec: PreviewAnswerSpec): PreviewRulingSpec {
  return { ...spec, kind: "preview" };
}

function v2Item(ruling: ItemV2["ruling"], card: ItemV2["card"], data: ItemV2["data"] = { item: {}, agent: {} }): ItemV2 {
  const packet: PacketV2 = {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    items: [
      {
        item_id: "answer-1",
        inputs_sha256: "a".repeat(64),
        ruling,
        data,
        card,
      },
    ],
  };
  const result = loadPacket(packet);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("packet failed to load");
  const item = result.packet.items[0];
  if (item === undefined) throw new Error("packet has no items");
  return item;
}

async function loadAnswerApi() {
  return import("../src/ruling/v2/answer");
}

async function loadSurfaceApi() {
  return import("../src/ruling/v2/surface");
}

async function loadAnswersModule() {
  return import("../src/ruling/v2/components/answers");
}

async function loadA2uiCard() {
  const { registerAnswerSurfaces } = await loadAnswersModule();
  registerAnswerSurfaces();
  const mod = await import("../src/ruling/v2/components/A2uiCard.svelte");
  return mod.default;
}

async function mountCard(surface: unknown): Promise<{
  target: HTMLElement;
  instance: unknown;
  unmount: (instance: unknown) => void;
  flushSync: (fn?: () => void) => void;
}> {
  installHappyDom();
  mkdirSync(clientOut, { recursive: true });
  const cardUrl = compileClientCardTree(clientOut);
  const answersUrl = compileClientAnswers(clientOut);
  const { registerAnswerSurfaces } = (await import(answersUrl + "?t=" + Date.now())) as {
    registerAnswerSurfaces: () => void;
  };
  registerAnswerSurfaces();
  const { default: A2uiCard } = (await import(cardUrl + "?answers=" + Date.now())) as { default: unknown };
  const { mount, unmount, flushSync } = (await import(
    pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/index-client.js")).href
  )) as {
    mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown;
    unmount: (instance: unknown) => void;
    flushSync: (fn?: () => void) => void;
  };
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(A2uiCard, { target, props: { surface } });
  flushSync();
  return { target, instance, unmount, flushSync };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

test("answerValue for a choice spec built from v1 binary equals the v1 binary payload", async () => {
  const { answerValue } = await loadAnswerApi();
  const v1 = binaryFixture();
  const spec = choiceFromBinary(v1);
  for (const choice of choicesFor(v1)) {
    expect(answerValue(spec, { kind: "choice", value: choice.value })).toEqual(choice.payload);
  }
  expect(labelFor(v1, v1.positive)).toBe(spec.choices[0]?.label);
});

test("answerValue for a choice spec built from v1 classify equals the v1 classify payload", async () => {
  const { answerValue } = await loadAnswerApi();
  const v1: ClassifyAnswerSpec = {
    kind: "classify",
    options: ["fixed", "false_positive", "accepted"],
  };
  const spec = choiceFromClassify(v1);
  for (const choice of choicesFor(v1)) {
    expect(answerValue(spec, { kind: "choice", value: choice.value })).toEqual(choice.payload);
  }
});

test("answerValue for tags with severity equals the v1 tags answer; rewrite stays separate", async () => {
  const { answerValue, answerRewrite } = await loadAnswerApi();
  const v1 = tagsFixture();
  const spec = tagsSpecFromV1(v1);
  const tag = v1.tags[0]!;
  const severity = severityForKey("c", v1.severities);
  expect(severity).not.toBeNull();
  const tagDraft = { [tag]: severity! };
  const rewriteDraft = "  Scoped rewrite of the claim.  ";
  const input = { kind: "tags" as const, tags: tagDraft, rewrite: rewriteDraft };
  expect(answerValue(spec, input)).toEqual(v1TagsAnswer(false, tagDraft));
  expect(answerRewrite(spec, input)).toBe(v1Rewrite(rewriteDraft));
  expect(answerValue(spec, { kind: "tags", tags: {}, fine: true, rewrite: "   " })).toEqual(
    v1TagsAnswer(true, {}),
  );
  expect(answerRewrite(spec, { kind: "tags", tags: {}, fine: true, rewrite: "   " })).toBe(
    v1Rewrite("   "),
  );
});

test("answerValue for triage tags fixture matches v1 saveCurrentTags", async () => {
  const { answerValue, answerRewrite } = await loadAnswerApi();
  const v1 = tagsTriageFixture();
  const spec = tagsSpecFromV1(v1);
  const tag = v1.tags[0]!;
  const severity = severityForKey("m", v1.severities);
  expect(severity).not.toBeNull();
  const tagDraft = { [tag]: severity! };
  const rewriteDraft = "Latency drops by 34% after INT8 quantization.";
  expect(answerValue(spec, { kind: "tags", tags: tagDraft, rewrite: rewriteDraft })).toEqual(
    v1TagsAnswer(false, tagDraft),
  );
  expect(answerRewrite(spec, { kind: "tags", tags: tagDraft, rewrite: rewriteDraft })).toBe(
    v1Rewrite(rewriteDraft),
  );
});

test("answerValue for conflict equals the v1 conflict_choice tags answer", async () => {
  const { answerValue, answerRewrite } = await loadAnswerApi();
  const v1 = conflictFixture();
  const spec = conflictSpecFromV1(v1);
  const tag = (v1.tags ?? [])[0]!;
  const severity = severityForKey("c", v1.severities);
  expect(severity).not.toBeNull();
  const tagDraft = { [tag]: severity! };
  const rewriteDraft = "The benchmark achieves 10x speedup on A100 GPUs.";
  const input = { kind: "conflict" as const, tags: tagDraft, rewrite: rewriteDraft };
  expect(answerValue(spec, input)).toEqual(v1TagsAnswer(false, tagDraft));
  expect(answerRewrite(spec, input)).toBe(v1Rewrite(rewriteDraft));
});

test("answerValue for ack equals the v1 ack payload from choicesFor", async () => {
  const { answerValue } = await loadAnswerApi();
  const v1: AckAnswerSpec = {
    kind: "ack",
    actions: ["ack", "dismiss"],
    needs_quote: true,
    require_note: true,
  };
  const spec = ackSpecFromV1(v1, "required");
  const noteDraft = "Seen in review";
  const quoteDraft = "verbatim quote";
  const expected = v1AckAnswer(v1, "ack", noteDraft, quoteDraft);
  const value = answerValue(spec, {
    kind: "ack",
    action: "ack",
    note: noteDraft,
    quote: quoteDraft,
  });
  const { note: _note, ...withoutNote } = expected;
  expect(value).toEqual(withoutNote);
  expect(value).not.toHaveProperty("note");
});

test("answerValue for approve equals the v1 approve payload from choicesFor", async () => {
  const { answerValue } = await loadAnswerApi();
  const v1: ApproveAnswerSpec = {
    kind: "approve",
    actions: ["approve", "dismiss"],
    candidates: [{ figure_id: "fig_a", title: "Strip" }],
  };
  const spec = approveSpecFromV1(v1);
  const expected = v1ApproveAnswer(v1, "approve", "fig_a", "lock quote", "reviewed-v1", "cand-1");
  expect(
    answerValue(spec, {
      kind: "approve",
      action: "approve",
      figure_id: "fig_a",
      quote: "lock quote",
      reviewed: "reviewed-v1",
      candidate: "cand-1",
    }),
  ).toEqual(expected);
});

test("preview records nothing", async () => {
  const { answerValue, answerRewrite } = await loadAnswerApi();
  const spec = previewSpecFromV1({ kind: "preview", command: "mrx flow figure update s8 --file s8.svg" });
  expect(answerValue(spec, { kind: "preview" })).toBeNull();
  expect(answerRewrite(spec, { kind: "preview" })).toBeNull();
});

test("createItemSurface exposes the envelope ruling spec", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec = choiceFromBinary(binaryFixture());
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["choices"] },
    { id: "choices", component: "Choices" },
  ]);
  const surface = createItemSurface(item, { mode: "blind", onAction: () => {} });
  expect(surface.ruling).toEqual(item.ruling);
  expect(surface.ruling.kind).toBe("choice");
});

test("importing answers.ts does not register components", async () => {
  const registry = await import("../src/ruling/v2/components/registry");
  await loadAnswersModule();
  expect(registry.getComponent("Choices")).toBeUndefined();
  expect(registry.getComponent("TagVerdicts")).toBeUndefined();
  expect(registry.getComponent("ProseRewrite")).toBeUndefined();
  expect(registry.getComponent("ConflictSides")).toBeUndefined();
  expect(registry.getComponent("Candidates")).toBeUndefined();
  expect(registry.getComponent("CommandPreview")).toBeUndefined();
  expect(registry.getComponent("Waivers")).toBeUndefined();
});

test("registerAnswerSurfaces registers all seven answer names", async () => {
  const { registerAnswerSurfaces } = await loadAnswersModule();
  const registry = await import("../src/ruling/v2/components/registry");
  registerAnswerSurfaces();
  for (const name of [
    "Choices",
    "TagVerdicts",
    "ProseRewrite",
    "ConflictSides",
    "Candidates",
    "CommandPreview",
    "Waivers",
  ]) {
    expect(registry.getComponent(name)).toBeDefined();
  }
});

test("Choices reads the envelope spec and SSR shows v1 binary labels", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const v1 = binaryFixture();
  const spec = choiceFromBinary(v1);
  const item = v2Item(
    spec,
    [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ],
    { item: { title: "Legend clip" }, agent: {} },
  );
  const html = render(A2uiCard, {
    props: { surface: createItemSurface(item, { mode: "blind", onAction: () => {} }) },
  }).body;
  for (const choice of choicesFor(v1)) {
    expect(html).toContain(choice.label);
  }
});

test("note none hides the note field; optional shows it", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const noneItem = v2Item(
    { ...choiceFromBinary(binaryFixture()), note: "none" },
    [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ],
  );
  const noneHtml = render(A2uiCard, {
    props: { surface: createItemSurface(noneItem, { mode: "triage", onAction: () => {} }) },
  }).body;
  expect(noneHtml).not.toMatch(/note/i);

  const optionalItem = v2Item(
    { ...choiceFromBinary(binaryFixture()), note: "optional" },
    [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ],
  );
  const optionalHtml = render(A2uiCard, {
    props: { surface: createItemSurface(optionalItem, { mode: "triage", onAction: () => {} }) },
  }).body;
  expect(optionalHtml).toMatch(/note/i);
});

test("CommandPreview shows the command and preview dispatches nothing", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const spec = previewSpecFromV1({
    kind: "preview",
    command: "mrx flow figure update s8_strip --file s8.svg",
  });
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["cmd"] },
    { id: "cmd", component: "CommandPreview" },
  ]);
  const actions: Array<{ name: string }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const html = render(A2uiCard, { props: { surface } }).body;
  expect(html).toContain("mrx flow figure update s8_strip --file s8.svg");
  expect(actions.filter((action) => action.name === "rule")).toHaveLength(0);
});

test("TagVerdicts and ProseRewrite wrap the existing editors", () => {
  const tagSrc = readFileSync(
    join(import.meta.dir, "../src/ruling/v2/components/TagVerdicts.svelte"),
    "utf8",
  );
  const rewriteSrc = readFileSync(
    join(import.meta.dir, "../src/ruling/v2/components/ProseRewrite.svelte"),
    "utf8",
  );
  const choicesSrc = readFileSync(
    join(import.meta.dir, "../src/ruling/v2/components/Choices.svelte"),
    "utf8",
  );
  const waiversSrc = readFileSync(
    join(import.meta.dir, "../src/ruling/v2/components/Waivers.svelte"),
    "utf8",
  );
  expect(choicesSrc).toContain("VerdictGroup.svelte");
  expect(rewriteSrc).toContain("ProseDiffEditor.svelte");
  expect(waiversSrc).toContain("WaiversPreview.svelte");
  expect(tagSrc).toContain("surface.ruling");
});

test("choosing a binary choice dispatches rule with v1 value and note", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const { answerValue } = await loadAnswerApi();
  const v1 = binaryFixture();
  const spec = { ...choiceFromBinary(v1), note: "optional" as const };
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["choices"] },
    { id: "choices", component: "Choices" },
  ]);
  const actions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const surface = createItemSurface(item, {
    mode: "blind",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  const note = target.querySelector("textarea, input[type='text']") as HTMLTextAreaElement | null;
  if (note) {
    note.value = "looks clipped";
    note.dispatchEvent(new window.Event("input", { bubbles: true }));
    flushSync();
  }
  const button = [...target.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes(choicesFor(v1)[0]!.label),
  );
  expect(button).toBeDefined();
  button?.click();
  await settle();
  flushSync();
  const rules = actions.filter((action) => action.name === "rule");
  expect(rules).toHaveLength(1);
  expect(rules[0]?.context.value).toEqual(
    answerValue(spec, { kind: "choice", value: choicesFor(v1)[0]!.value }),
  );
  expect(rules[0]?.context).toHaveProperty("note");
  expect(rules[0]?.context.value).not.toHaveProperty("note");
  unmount(instance);
  target.remove();
});

test("note required refuses an empty or whitespace note with an inline message and no dispatch", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec = { ...choiceFromBinary(binaryFixture()), note: "required" as const };
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["choices"] },
    { id: "choices", component: "Choices" },
  ]);
  const actions: Array<{ name: string }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  const note = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  if (note) {
    note.value = "   ";
    note.dispatchEvent(new window.Event("input", { bubbles: true }));
    flushSync();
  }
  const button = [...target.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes(choicesFor(binaryFixture())[0]!.label),
  );
  button?.click();
  await settle();
  flushSync();
  expect(actions.filter((action) => action.name === "rule")).toHaveLength(0);
  expect(target.textContent).toMatch(/note/i);
  unmount(instance);
  target.remove();
});

test("ack require_note refuses an empty note with an inline message and no dispatch", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec = ackSpecFromV1({ kind: "ack", actions: ["ack"], require_note: true });
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["choices"] },
    { id: "choices", component: "Choices" },
  ]);
  const actions: Array<{ name: string }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  const button = [...target.querySelectorAll("button")].find((entry) =>
    /ack/i.test(entry.textContent ?? ""),
  );
  expect(button).toBeDefined();
  button?.click();
  await settle();
  flushSync();
  expect(actions.filter((action) => action.name === "rule")).toHaveLength(0);
  expect(target.textContent).toMatch(/note/i);
  unmount(instance);
  target.remove();
});

test("preview click records nothing", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec = previewSpecFromV1({ kind: "preview", command: "mrx waive W-01" });
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["cmd"] },
    { id: "cmd", component: "CommandPreview" },
  ]);
  const actions: Array<{ name: string }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount } = await mountCard(surface);
  for (const button of target.querySelectorAll("button")) {
    button.click();
  }
  await settle();
  expect(actions.filter((action) => action.name === "rule")).toHaveLength(0);
  unmount(instance);
  target.remove();
});
