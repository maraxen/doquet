import { expect, test } from "bun:test";
import type { ItemV2, RulingSpecV2 } from "../src/ruling/v2/types";
import type { SavedAnswerEntry } from "../src/ruling/types";
import type { AnswerDraft } from "../src/ruling/v2/answer-draft.svelte";

async function loadDraft() {
  return import("../src/ruling/v2/answer-draft.svelte");
}

async function loadAnswer() {
  return import("../src/ruling/v2/answer");
}

// The packet carries a figure and a version on the item, the way a producer might send them.
const PACKET_DATA = { item: { candidate: "option-B", reviewed: "outline-v3" }, agent: {} };

function approveSpec(flowLock: boolean): RulingSpecV2 {
  return {
    kind: "approve",
    actions: ["approve", "dismiss"],
    candidates: [],
    flow_lock: flowLock,
  } as unknown as RulingSpecV2;
}

// A plain draft in the shape createAnswerDraft builds; $state needs the Svelte compiler, which
// these tests do not load, and restoreDraftFromSaved only reads and writes plain fields.
function plainDraft(): AnswerDraft {
  return {
    note: "",
    rewrite: "",
    tags: {},
    fine: false,
    quote: "",
    reviewed: "",
    candidate: "",
    figureId: "",
    unavailableFigureId: "",
    noteError: "",
    missingFields: [],
  };
}

async function draftFor(
  spec: RulingSpecV2,
  mode: "blind" | "triage",
  saved?: SavedAnswerEntry,
): Promise<AnswerDraft> {
  const { restoreDraftFromSaved } = await loadDraft();
  const draft = plainDraft();
  restoreDraftFromSaved(draft, spec, saved, PACKET_DATA.item, PACKET_DATA.agent, mode);
  return draft;
}

for (const flowLock of [false, true]) {
  const label = flowLock ? "with flow_lock" : "without flow_lock";

  test(`blind approve ${label} opens with empty reviewed and candidate drafts`, async () => {
    const draft = await draftFor(approveSpec(flowLock), "blind");
    expect(draft.reviewed).toBe("");
    expect(draft.candidate).toBe("");
    expect(draft.quote).toBe("");
  });

  test(`blind approve ${label} submits neither packet value`, async () => {
    const spec = approveSpec(flowLock);
    const draft = await draftFor(spec, "blind");
    const { answerValue } = await loadAnswer();
    const value = answerValue(spec, {
      kind: "approve",
      action: "approve",
      figure_id: "",
      quote: draft.quote,
      reviewed: draft.reviewed,
      candidate: draft.candidate,
    }) as Record<string, unknown>;
    expect(value).not.toHaveProperty("reviewed");
    expect(value).not.toHaveProperty("candidate");
  });
}

test("blind approve with flow_lock submits what the reviewer types", async () => {
  const spec = approveSpec(true);
  const draft = await draftFor(spec, "blind");
  draft.reviewed = "my own review";
  draft.candidate = "option-A";
  const { answerValue } = await loadAnswer();
  const value = answerValue(spec, {
    kind: "approve",
    action: "approve",
    figure_id: "",
    quote: draft.quote,
    reviewed: draft.reviewed,
    candidate: draft.candidate,
  }) as Record<string, unknown>;
  expect(value.reviewed).toBe("my own review");
  expect(value.candidate).toBe("option-A");
});

test("blind approve restores the reviewer's own saved answer", async () => {
  const saved = {
    answer: { action: "approve", reviewed: "outline-v2", candidate: "option-A" },
    rewrite: null,
    rev: 1,
  } as unknown as SavedAnswerEntry;
  const draft = await draftFor(approveSpec(true), "blind", saved);
  expect(draft.reviewed).toBe("outline-v2");
  expect(draft.candidate).toBe("option-A");
});

test("triage approve still starts from the packet values", async () => {
  const draft = await draftFor(approveSpec(false), "triage");
  expect(draft.reviewed).toBe("outline-v3");
  expect(draft.candidate).toBe("option-B");
});
