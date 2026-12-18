import type { RulingSpecV2 } from "./types";

export type AnswerDraft = {
  note: string;
  rewrite: string;
  tags: Record<string, string>;
  fine: boolean;
  quote: string;
  reviewed: string;
  candidate: string;
  figureId: string;
  noteError: string;
};

function emptyDraft(): AnswerDraft {
  return {
    note: "",
    rewrite: "",
    tags: {},
    fine: false,
    quote: "",
    reviewed: "",
    candidate: "",
    figureId: "",
    noteError: "",
  };
}

/** Seed tags/conflict drafts the same way v1 TriageWorkbench.syncDraftFromItem does. */
function seedFromRuling(draft: AnswerDraft, spec: RulingSpecV2): void {
  if (spec.kind !== "tags" && spec.kind !== "conflict") return;
  if (spec.default_verdicts && typeof spec.default_verdicts === "object") {
    const dv = spec.default_verdicts;
    draft.tags = { ...dv };
    draft.fine = Object.keys(dv).length === 0;
    draft.rewrite = typeof spec.default_rewrite === "string" ? spec.default_rewrite : "";
    return;
  }
  draft.fine = false;
  draft.tags = {};
  draft.rewrite = typeof spec.default_rewrite === "string" ? spec.default_rewrite : "";
}

/** Reactive draft owned by one ItemSurface; a new surface always starts from the spec defaults. */
export function createAnswerDraft(spec: RulingSpecV2): AnswerDraft {
  const draft = $state(emptyDraft());
  seedFromRuling(draft, spec);
  return draft;
}
