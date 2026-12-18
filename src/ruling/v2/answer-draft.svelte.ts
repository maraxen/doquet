import { untrack } from "svelte";
import type { ItemSurface } from "./surface";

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

const drafts = new Map<string, AnswerDraft>();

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

/** Shared draft for the answer surfaces of one item. */
export function draftOf(surface: ItemSurface): AnswerDraft {
  const key = surface.surfaceId;
  const existing = drafts.get(key);
  if (existing !== undefined) return existing;
  return untrack(() => {
    const created = $state(emptyDraft());
    drafts.set(key, created);
    return created;
  });
}
