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
  TagsAnswerSpec,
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
const frozenSaves = JSON.parse(
  readFileSync(join(fixtures, "v1-oracle/v2-answers-save.json"), "utf8"),
) as Record<string, { answer: Record<string, unknown>; rewrite?: string | null }>;

afterAll(() => {
  try {
    rmSync(clientOut, { recursive: true, force: true });
  } catch {
    // Client output is written only by the mount tests.
  }
});

function readPacket(name: string): PacketV2 {
  return JSON.parse(readFileSync(join(fixtures, "producers-v2", name), "utf8")) as PacketV2;
}

function triageItems(): ItemV2[] {
  return readPacket("triage-mixed.json").items;
}

function binaryFixture(): BinaryAnswerSpec {
  const packet = readPacket("blind-prose.json");
  const item = packet.items.find((entry) => entry.ruling.kind === "choice");
  const ruling = item?.ruling as (ChoiceRulingSpec & { positive?: string; negative?: string }) | undefined;
  if (!item || ruling?.kind !== "choice" || typeof ruling.positive !== "string" || typeof ruling.negative !== "string") {
    throw new Error("blind-prose.json has no binary item");
  }
  return {
    kind: "binary",
    positive: ruling.positive,
    negative: ruling.negative,
    ...(ruling.labels ? { labels: ruling.labels } : {}),
  };
}

function tagsFixture(): TagsAnswerSpec {
  const packet = readPacket("blind-prose.json");
  const item = packet.items.find((entry) => entry.ruling.kind === "tags");
  if (!item || item.ruling.kind !== "tags") throw new Error("blind-prose.json has no tags item");
  const { kind: _kind, note: _note, ...rest } = item.ruling;
  return { kind: "tags", ...rest };
}

function conflictFixture(): ConflictChoiceAnswerSpec {
  const item = triageItems().find((entry) => entry.ruling.kind === "conflict");
  if (!item || item.ruling.kind !== "conflict") {
    throw new Error("triage-mixed.json has no conflict_choice item");
  }
  const { kind: _kind, note: _note, candidates: _candidates, ...rest } = item.ruling;
  return { kind: "conflict_choice", ...rest };
}

function tagsTriageFixture(): TagsAnswerSpec {
  const item = triageItems().find((entry) => entry.ruling.kind === "tags");
  if (!item || item.ruling.kind !== "tags") throw new Error("triage-mixed.json has no tags item");
  const { kind: _kind, note: _note, ...rest } = item.ruling;
  return { kind: "tags", ...rest };
}

/** v1 tags/conflict save: Fine is `{tags:{}}`, otherwise the severity map. Rewrite stays separate. */
function v1TagsAnswer(fine: boolean, tagDraft: Record<string, string>): Record<string, unknown> {
  return fine ? { tags: {} } : { tags: { ...tagDraft } };
}

function v1Rewrite(rewriteDraft: string): string | null {
  return rewriteDraft.trim() || null;
}

/** v1 TriageWorkbench.syncDraftFromItem seed for an unsaved tags/conflict item. */
function v1SeededDraft(spec: {
  default_verdicts?: Record<string, string>;
  default_rewrite?: string | null;
}): { tags: Record<string, string>; fine: boolean; rewrite: string } {
  if (spec.default_verdicts && typeof spec.default_verdicts === "object") {
    const dv = spec.default_verdicts;
    return {
      tags: { ...dv },
      fine: Object.keys(dv).length === 0,
      rewrite: typeof spec.default_rewrite === "string" ? spec.default_rewrite : "",
    };
  }
  return {
    tags: {},
    fine: false,
    rewrite: typeof spec.default_rewrite === "string" ? spec.default_rewrite : "",
  };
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

function v2Item(
  ruling: ItemV2["ruling"],
  card: ItemV2["card"],
  data: ItemV2["data"] = { item: {}, agent: {} },
  itemId = "answer-1",
): ItemV2 {
  const packet: PacketV2 = {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    packet_id: "pkt-v2-answers",
    items: [
      {
        item_id: itemId,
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

test("frozen v1 save oracle matches the hand-copied v1 answer helpers", () => {
  expect(frozenSaves.tagsSeverity?.answer).toEqual(v1TagsAnswer(false, { claim_scope: "clear" }));
  expect(frozenSaves.tagsSeverity?.rewrite).toBe(v1Rewrite("  Scoped rewrite of the claim.  "));
  expect(frozenSaves.tagsFineDefault?.answer).toEqual(v1TagsAnswer(true, {}));
  const seeded = v1SeededDraft({ default_verdicts: { x: "minor" }, default_rewrite: "abc" });
  expect(frozenSaves.tagsSeeded?.answer).toEqual(v1TagsAnswer(seeded.fine, seeded.tags));
  expect(frozenSaves.tagsSeeded?.rewrite).toBe(v1Rewrite(seeded.rewrite));
  expect(frozenSaves.ack?.answer).toEqual(
    v1AckAnswer(
      { kind: "ack", actions: ["ack", "dismiss"], needs_quote: true, require_note: true },
      "ack",
      "Seen in review",
      "verbatim quote",
    ),
  );
  expect(frozenSaves.approve?.answer).toEqual(
    v1ApproveAnswer(
      { kind: "approve", actions: ["approve", "dismiss"], candidates: [{ figure_id: "fig_a", title: "Strip" }] },
      "approve",
      "fig_a",
      "lock quote",
      "reviewed-v1",
      "cand-1",
    ),
  );
  expect(frozenSaves.binary?.answer).toEqual({ value: "present" });
});

test("answerValue for a choice spec built from v1 binary equals the v1 binary payload", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const { answerValue } = await loadAnswerApi();
  const v1 = binaryFixture();
  const spec = choiceFromBinary(v1);
  createItemSurface(
    v2Item(spec, [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ]),
    { mode: "blind", onAction: () => {} },
  );
  for (const choice of choicesFor(v1)) {
    expect(answerValue(spec, { kind: "choice", value: choice.value })).toEqual(choice.payload);
  }
  expect(labelFor(v1, v1.positive)).toBe(spec.choices[0]?.label);
});

test("answerValue for a choice spec built from v1 classify equals the v1 classify payload", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const { answerValue } = await loadAnswerApi();
  const v1: ClassifyAnswerSpec = {
    kind: "classify",
    options: ["fixed", "false_positive", "accepted"],
  };
  const spec = choiceFromClassify(v1);
  createItemSurface(
    v2Item(spec, [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ]),
    { mode: "blind", onAction: () => {} },
  );
  for (const choice of choicesFor(v1)) {
    expect(answerValue(spec, { kind: "choice", value: choice.value })).toEqual(choice.payload);
  }
});

test("answerValue for tags with severity equals the v1 tags answer; rewrite stays separate", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const { answerValue, answerRewrite } = await loadAnswerApi();
  const v1 = tagsFixture();
  const spec = tagsSpecFromV1(v1);
  createItemSurface(
    v2Item(spec, [
      { id: "root", component: "Card", children: ["tags"] },
      { id: "tags", component: "TagVerdicts" },
    ]),
    { mode: "blind", onAction: () => {} },
  );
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
  const { createItemSurface } = await loadSurfaceApi();
  const { answerValue, answerRewrite } = await loadAnswerApi();
  const v1 = tagsTriageFixture();
  const spec = tagsSpecFromV1(v1);
  createItemSurface(
    v2Item(spec, [
      { id: "root", component: "Card", children: ["tags"] },
      { id: "tags", component: "TagVerdicts" },
    ]),
    { mode: "triage", onAction: () => {} },
  );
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
  const { createItemSurface } = await loadSurfaceApi();
  const { answerValue, answerRewrite } = await loadAnswerApi();
  const v1 = conflictFixture();
  const spec = conflictSpecFromV1(v1);
  createItemSurface(
    v2Item(spec, [
      { id: "root", component: "Card", children: ["conflict"] },
      { id: "conflict", component: "ConflictSides" },
    ]),
    { mode: "triage", onAction: () => {} },
  );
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
  const { createItemSurface } = await loadSurfaceApi();
  const { answerValue } = await loadAnswerApi();
  const v1: AckAnswerSpec = {
    kind: "ack",
    actions: ["ack", "dismiss"],
    needs_quote: true,
    require_note: true,
  };
  const spec = ackSpecFromV1(v1, "required");
  createItemSurface(
    v2Item(spec, [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ]),
    { mode: "triage", onAction: () => {} },
  );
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
  const { createItemSurface } = await loadSurfaceApi();
  const { answerValue } = await loadAnswerApi();
  const v1: ApproveAnswerSpec = {
    kind: "approve",
    actions: ["approve", "dismiss"],
    candidates: [{ figure_id: "fig_a", title: "Strip" }],
  };
  const spec = approveSpecFromV1(v1);
  createItemSurface(
    v2Item(spec, [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ]),
    { mode: "triage", onAction: () => {} },
  );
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
  const { createItemSurface } = await loadSurfaceApi();
  const { answerValue, answerRewrite } = await loadAnswerApi();
  const spec = previewSpecFromV1({ kind: "preview", command: "mrx flow figure update s8 --file s8.svg" });
  createItemSurface(
    v2Item(spec, [
      { id: "root", component: "Card", children: ["cmd"] },
      { id: "cmd", component: "CommandPreview" },
    ]),
    { mode: "triage", onAction: () => {} },
  );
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
  const { createItemSurface } = await loadSurfaceApi();
  createItemSurface(
    v2Item(choiceFromBinary(binaryFixture()), [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ]),
    { mode: "blind", onAction: () => {} },
  );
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

function legacyFieldRulings(): Record<string, ItemV2["ruling"]> {
  return {
    ack: { kind: "ack", actions: ["ack", "dismiss"] },
    ackQuote: { kind: "ack", actions: ["ack", "dismiss"], needs_quote: true },
    approve: { kind: "approve", actions: ["graduate_to_figure", "dismiss"] },
    approveLock: { kind: "approve", flow_lock: true } as ItemV2["ruling"],
    approveCandidates: {
      kind: "approve",
      actions: ["graduate_to_figure", "dismiss"],
      candidates: [{ figure_id: "fig-a" }],
    },
  };
}

async function legacyFieldHtml(): Promise<Record<string, string>> {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const out: Record<string, string> = {};
  for (const [name, ruling] of Object.entries(legacyFieldRulings())) {
    const item = v2Item(ruling, [
      { id: "root", component: "Card", children: ["candidates", "choices"] },
      { id: "candidates", component: "Candidates" },
      { id: "choices", component: "Choices" },
    ]);
    const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
    out[name] = render(A2uiCard, { props: { surface } }).body.replaceAll(`${surface.noteScope}-`, "scope-");
  }
  return out;
}

test("a ruling without fields_required_for renders the same HTML as before", async () => {
  const expected = JSON.parse(
    readFileSync(join(fixtures, "fields-required-for/legacy-html.json"), "utf8"),
  ) as Record<string, string>;
  const withoutComments = (html: Record<string, string>) =>
    Object.fromEntries(Object.entries(html).map(([name, body]) => [name, body.replace(/<!--[\s\S]*?-->/g, "")]));
  expect(withoutComments(await legacyFieldHtml())).toEqual(withoutComments(expected));
});

test("Choices keeps the flow_lock fields inline and one separate no-figure line", () => {
  const source = readFileSync(join(import.meta.dir, "../src/ruling/v2/components/Choices.svelte"), "utf8");
  expect(source).not.toContain("lockFields");
  expect(source).not.toContain("{#snippet");
  expect(source).not.toContain("{@render");
  expect(source).toContain('{#if showLock}\n      <div class="a2ui-field">\n        <label class="wb-pane-label" for={`${surface.noteScope}-${id}-lock-quote`}>Lock quote</label>');
  const lines = source.split("\n").filter((line) => line.includes("No figure to choose from."));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/\{#if noCandidates\}<p class="wb-pane-label">No figure to choose from\.<\/p>\{\/if\}/);
});

test("registerAnswerSurfaces registers all seven answer names", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  createItemSurface(
    v2Item(choiceFromBinary(binaryFixture()), [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ]),
    { mode: "blind", onAction: () => {} },
  );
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

test("TagVerdicts and ProseRewrite wrap the existing editors", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  createItemSurface(
    v2Item(tagsSpecFromV1(tagsFixture()), [
      { id: "root", component: "Card", children: ["tags"] },
      { id: "tags", component: "TagVerdicts" },
    ]),
    { mode: "blind", onAction: () => {} },
  );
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
  const note = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  if (note) {
    note.value = "";
    note.dispatchEvent(new window.Event("input", { bubbles: true }));
    flushSync();
  }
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

test("tags default_verdicts {x:minor} saves without edits and deep-equals v1", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec: TagsRulingSpec = {
    kind: "tags",
    tags: ["x"],
    severities: ["minor", "major"],
    default_verdicts: { x: "minor" },
  };
  const seeded = v1SeededDraft(spec);
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["tags"] },
    { id: "tags", component: "TagVerdicts" },
  ]);
  const actions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  const save = [...target.querySelectorAll("button")].find((entry) =>
    /^Save$/.test((entry.textContent ?? "").trim()),
  );
  expect(save).toBeDefined();
  expect(save?.disabled).toBe(false);
  save?.click();
  await settle();
  flushSync();
  const rules = actions.filter((action) => action.name === "rule");
  expect(rules).toHaveLength(1);
  expect(rules[0]?.context.value).toEqual(v1TagsAnswer(seeded.fine, seeded.tags));
  unmount(instance);
  target.remove();
});

test("tags default_verdicts {} starts as fine and saves {tags:{}}", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec: TagsRulingSpec = {
    kind: "tags",
    tags: ["x"],
    severities: ["minor", "major"],
    default_verdicts: {},
  };
  const seeded = v1SeededDraft(spec);
  expect(seeded.fine).toBe(true);
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["tags"] },
    { id: "tags", component: "TagVerdicts" },
  ]);
  const actions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  const fine = target.querySelector("[data-fine]") as HTMLButtonElement | null;
  expect(fine).not.toBeNull();
  expect(fine?.getAttribute("aria-pressed")).toBe("true");
  const save = [...target.querySelectorAll("button")].find((entry) =>
    /^Save$/.test((entry.textContent ?? "").trim()),
  );
  expect(save).toBeDefined();
  expect(save?.disabled).toBe(false);
  save?.click();
  await settle();
  flushSync();
  const rules = actions.filter((action) => action.name === "rule");
  expect(rules).toHaveLength(1);
  expect(rules[0]?.context.value).toEqual(v1TagsAnswer(seeded.fine, seeded.tags));
  expect(rules[0]?.context.value).toEqual({ tags: {} });
  unmount(instance);
  target.remove();
});

test("tags default_rewrite abc saved untouched gives rewrite abc", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec: TagsRulingSpec = {
    kind: "tags",
    tags: ["x"],
    severities: ["minor", "major"],
    default_verdicts: { x: "minor" },
    default_rewrite: "abc",
  };
  const seeded = v1SeededDraft(spec);
  const item = v2Item(
    spec,
    [
      { id: "root", component: "Card", children: ["tags", "rewrite"] },
      { id: "tags", component: "TagVerdicts" },
      { id: "rewrite", component: "ProseRewrite" },
    ],
    { item: { text: "original" }, agent: {} },
  );
  const actions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  const save = [...target.querySelectorAll("button")].find((entry) =>
    /^Save$/.test((entry.textContent ?? "").trim()),
  );
  expect(save).toBeDefined();
  save?.click();
  await settle();
  flushSync();
  const rules = actions.filter((action) => action.name === "rule");
  expect(rules).toHaveLength(1);
  expect(rules[0]?.context.value).toEqual(v1TagsAnswer(seeded.fine, seeded.tags));
  expect(rules[0]?.context.rewrite).toBe(v1Rewrite(seeded.rewrite));
  expect(rules[0]?.context.rewrite).toBe("abc");
  unmount(instance);
  target.remove();
});

test("two surfaces with the same item_id do not share a note", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec = { ...choiceFromBinary(binaryFixture()), note: "optional" as const };
  const item = v2Item(
    spec,
    [
      { id: "root", component: "Card", children: ["choices"] },
      { id: "choices", component: "Choices" },
    ],
    { item: {}, agent: {} },
    "shared-item",
  );
  const firstActions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const secondActions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const first = createItemSurface(item, {
    mode: "blind",
    onAction: (action) => {
      firstActions.push(action);
    },
  });
  const second = createItemSurface(item, {
    mode: "blind",
    onAction: (action) => {
      secondActions.push(action);
    },
  });
  expect(first.surfaceId).toBe(second.surfaceId);
  const mountedFirst = await mountCard(first);
  const firstNote = mountedFirst.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(firstNote).not.toBeNull();
  if (firstNote) {
    firstNote.value = "only on the first surface";
    firstNote.dispatchEvent(new window.Event("input", { bubbles: true }));
    mountedFirst.flushSync();
  }
  mountedFirst.unmount(mountedFirst.instance);
  mountedFirst.target.remove();

  const mountedSecond = await mountCard(second);
  const secondNote = mountedSecond.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(secondNote).not.toBeNull();
  expect(secondNote?.value ?? "").toBe("");
  const button = [...mountedSecond.target.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes(choicesFor(binaryFixture())[0]!.label),
  );
  expect(button).toBeDefined();
  button?.click();
  await settle();
  mountedSecond.flushSync();
  const rules = secondActions.filter((action) => action.name === "rule");
  expect(rules).toHaveLength(1);
  expect(rules[0]?.context.note).toBeNull();
  expect(firstActions.filter((action) => action.name === "rule")).toHaveLength(0);
  mountedSecond.unmount(mountedSecond.instance);
  mountedSecond.target.remove();
});

test("M-1: an irreversible right swipe is not the primary choice", async () => {
  const { primaryChoice } = await loadAnswerApi();
  expect(
    primaryChoice({
      kind: "choice",
      choices: [
        { value: "keep", label: "Keep", swipe: "right" },
        { value: "drop", label: "Drop", swipe: "left" },
      ],
      irreversible: ["keep"],
    }),
  ).toBeNull();
  expect(
    primaryChoice({
      kind: "choice",
      choices: [
        { value: "keep", label: "Keep", swipe: "right" },
        { value: "drop", label: "Drop", swipe: "left" },
      ],
    }),
  ).toBe("keep");
});

test("answerRewrite matches v1 when allow_rewrite is false with a default_rewrite", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const { answerRewrite } = await loadAnswerApi();
  const spec: TagsRulingSpec = {
    kind: "tags",
    tags: ["x"],
    severities: ["minor", "major"],
    allow_rewrite: false,
    default_verdicts: { x: "minor" },
    default_rewrite: "abc",
  };
  const seeded = v1SeededDraft(spec);
  createItemSurface(
    v2Item(spec, [
      { id: "root", component: "Card", children: ["tags"] },
      { id: "tags", component: "TagVerdicts" },
    ]),
    { mode: "triage", onAction: () => {} },
  );
  expect(
    answerRewrite(spec, { kind: "tags", tags: seeded.tags, fine: seeded.fine, rewrite: seeded.rewrite }),
  ).toBe(v1Rewrite(seeded.rewrite));
  expect(
    answerRewrite(spec, { kind: "tags", tags: seeded.tags, fine: seeded.fine, rewrite: seeded.rewrite }),
  ).toBe("abc");
});

test("noteBlocksDispatch takes the chosen value and blocks only listed actions", async () => {
  const { noteBlocksDispatch } = await loadAnswerApi();
  const spec = {
    kind: "choice" as const,
    choices: [
      { value: "keep", label: "Keep" },
      { value: "revise", label: "Revise" },
    ],
    note_required_for: ["revise"],
  };
  expect(noteBlocksDispatch(spec, "", "revise")).toBe(true);
  expect(noteBlocksDispatch(spec, "because", "revise")).toBe(false);
  expect(noteBlocksDispatch(spec, "", "keep")).toBe(false);
});

test("conflict card lists candidates and Promote candidate saves tags plus promoted_from_ruling_id", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec: ConflictRulingSpec = {
    kind: "conflict",
    tags: ["hype", "jargon"],
    severities: ["clear", "mild"],
    candidates: [
      {
        ruling_id: "r-prior",
        verdicts: { hype: "mild", jargon: "clear" },
        rewrite: "Candidate rewrite.",
        owner_rewrite: "Owner rewrite.",
      },
      {
        ruling_id: "r-empty",
        verdicts: {},
      },
    ],
  };
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["conflict", "rewrite"] },
    { id: "conflict", component: "ConflictSides" },
    { id: "rewrite", component: "ProseRewrite" },
  ]);
  const actions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  surface.draft.tags = { hype: "clear" };
  surface.draft.rewrite = "Unsaved draft rewrite";
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  expect(target.textContent).toContain("r-prior");
  expect(target.textContent).toMatch(/hype:\s*mild/);
  expect(target.textContent).toMatch(/jargon:\s*clear/);
  expect(target.textContent).toContain("Candidate rewrite.");
  expect(target.textContent).toMatch(/no defects/i);
  const promote = [...target.querySelectorAll("button")].find((entry) =>
    (entry.getAttribute("aria-label") ?? entry.textContent ?? "").includes("r-prior"),
  );
  expect(promote).toBeDefined();
  expect((promote?.getAttribute("aria-label") ?? promote?.textContent ?? "")).toMatch(/Promote candidate/i);
  promote?.click();
  await settle();
  flushSync();
  const rules = actions.filter((action) => action.name === "rule");
  expect(rules).toHaveLength(1);
  expect(rules[0]?.context.value).toEqual({
    tags: { hype: "mild", jargon: "clear" },
    promoted_from_ruling_id: "r-prior",
  });
  expect(rules[0]?.context.rewrite).toBe("Candidate rewrite.");
  unmount(instance);
  target.remove();
});

test("Promote candidate saves the candidate rewrite unchanged", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec: ConflictRulingSpec = {
    kind: "conflict",
    tags: ["hype"],
    severities: ["clear", "mild"],
    candidates: [
      {
        ruling_id: "r-prior",
        verdicts: { hype: "mild" },
        rewrite: "  keep spaces  ",
      },
    ],
  };
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["conflict"] },
    { id: "conflict", component: "ConflictSides" },
  ]);
  const actions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  const promote = [...target.querySelectorAll("button")].find((entry) =>
    (entry.getAttribute("aria-label") ?? "").includes("r-prior"),
  );
  promote?.click();
  await settle();
  flushSync();
  const rules = actions.filter((action) => action.name === "rule");
  expect(rules).toHaveLength(1);
  expect(rules[0]?.context.rewrite).toBe("  keep spaces  ");
  unmount(instance);
  target.remove();
});

test("note placeholder does not say Optional when some actions need a note", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec = {
    kind: "choice" as const,
    choices: [
      { value: "accept", label: "Accept" },
      { value: "reject", label: "Reject" },
    ],
    note_required_for: ["reject"],
  };
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["choices"] },
    { id: "choices", component: "Choices" },
  ]);
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const { target, instance, unmount } = await mountCard(surface);
  expect(target.textContent).toContain("Note (required for Reject)");
  const note = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  expect(note?.placeholder ?? "").not.toMatch(/optional/i);
  unmount(instance);
  target.remove();
});

test("conflict card with no candidates is unchanged", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec: ConflictRulingSpec = {
    kind: "conflict",
    tags: ["tone"],
    severities: ["clear", "mild"],
  };
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["conflict"] },
    { id: "conflict", component: "ConflictSides" },
  ]);
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const { target, instance, unmount } = await mountCard(surface);
  expect(target.textContent).not.toMatch(/Promote candidate/i);
  unmount(instance);
  target.remove();
});

test("note_required_for shows the note field and blocks a listed action with a blank note", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec = {
    kind: "choice" as const,
    choices: [
      { value: "accept", label: "Accept" },
      { value: "reject", label: "Reject" },
      { value: "revise", label: "Revise" },
    ],
    note_required_for: ["reject", "revise"],
  };
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["choices"] },
    { id: "choices", component: "Choices" },
  ]);
  const actions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  const note = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  expect(target.textContent).toContain("Note (required for Reject, Revise)");
  const reject = [...target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Reject"),
  );
  reject?.click();
  await settle();
  flushSync();
  expect(actions.filter((action) => action.name === "rule")).toHaveLength(0);
  expect(target.textContent).toContain("A note is required.");
  expect(document.activeElement === note).toBe(true);
  const accept = [...target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Accept"),
  );
  accept?.click();
  await settle();
  flushSync();
  expect(actions.filter((action) => action.name === "rule")).toHaveLength(1);
  unmount(instance);
  target.remove();
});

test("editing the note or choosing another action clears the note-required message", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const spec = {
    kind: "ack" as const,
    actions: ["ack", "reject"],
    labels: { ack: "Accept", reject: "Reject" },
    note_required_for: ["reject"],
  };
  const item = v2Item(spec, [
    { id: "root", component: "Card", children: ["choices"] },
    { id: "choices", component: "Choices" },
  ]);
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  const reject = [...target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Reject"),
  );
  reject?.click();
  await settle();
  flushSync();
  expect(target.textContent).toContain("A note is required.");
  const note = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  if (note) {
    note.value = "because";
    note.dispatchEvent(new window.Event("input", { bubbles: true }));
    flushSync();
  }
  expect(target.textContent).not.toContain("A note is required.");
  unmount(instance);
  target.remove();
});


test("missingRequiredFields lists the blank boxes an action needs", async () => {
  const { missingRequiredFields } = await loadAnswerApi();
  const spec: ApproveRulingSpec = {
    kind: "approve",
    actions: ["approve", "revise", "dismiss"],
    fields_required_for: { approve: ["reviewed", "quote"], revise: [] },
  };
  expect(missingRequiredFields(spec, {}, "approve")).toEqual(["quote", "reviewed"]);
  expect(missingRequiredFields(spec, { quote: "   ", reviewed: "v2" }, "approve")).toEqual(["quote"]);
  expect(missingRequiredFields(spec, { quote: "q", reviewed: "v2" }, "approve")).toEqual([]);
  expect(missingRequiredFields(spec, {}, "dismiss")).toEqual([]);
  expect(missingRequiredFields(spec, {}, "revise")).toEqual([]);
  expect(missingRequiredFields(spec, {}, "toString")).toEqual([]);
  expect(missingRequiredFields({ kind: "approve" }, {}, "approve")).toEqual([]);
  expect(missingRequiredFields({ kind: "ack", needs_quote: true }, {}, "ack")).toEqual([]);
  expect(
    missingRequiredFields({ kind: "ack", fields_required_for: { ack: ["quote"] } }, { quote: " " }, "ack"),
  ).toEqual(["quote"]);
  expect(
    missingRequiredFields({ kind: "choice", choices: [{ value: "keep", label: "Keep" }] }, {}, "keep"),
  ).toEqual([]);
});

test("fieldsRequiredMessage names one, two or three boxes", async () => {
  const { fieldsRequiredMessage } = await loadAnswerApi();
  expect(fieldsRequiredMessage(["quote"])).toBe("Quote is required.");
  expect(fieldsRequiredMessage(["quote", "reviewed"])).toBe("Quote and Version reviewed are required.");
  expect(fieldsRequiredMessage(["quote", "reviewed", "candidate"])).toBe(
    "Quote, Version reviewed and Option chosen are required.",
  );
});

test("answerValue drops hidden boxes only when fields_required_for is present", async () => {
  const { answerValue } = await loadAnswerApi();
  const input = {
    kind: "approve" as const,
    action: "dismiss",
    quote: "q",
    reviewed: "r",
    candidate: "c",
  };
  expect(answerValue({ kind: "approve" }, input)).toEqual({
    action: "dismiss",
    quote: "q",
    reviewed: "r",
    candidate: "c",
  });
  expect(
    answerValue({ kind: "approve", fields_required_for: { approve: ["reviewed"] } }, input),
  ).toEqual({ action: "dismiss", reviewed: "r" });
  expect(
    answerValue({ kind: "ack", fields_required_for: {} }, { kind: "ack", action: "ack", quote: "q" }),
  ).toEqual({ action: "ack" });
});
