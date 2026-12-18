// Reveal-after-ruling for a triage item's suggested ruling. An item opts in with
// `triage_meta.suggestion_reveal: "after_ruling"`; until it has an answer, the suggestion is kept
// out of the page so it cannot anchor the owner's judgement. Absent or "always" shows it as before.
import type { AnswerStatus, TriageMeta } from "./types";

export type SuggestionAgreement = "agree" | "differ" | "unknown";

/** The suggestion text to render now, or undefined when there is none or it is still held back. */
export function visibleSuggestion(meta: TriageMeta | undefined, status: AnswerStatus): string | undefined {
  const text = meta?.suggestion;
  if (typeof text !== "string" || text.trim() === "") return undefined;
  if (meta?.suggestion_reveal === "after_ruling" && status !== "ruled") return undefined;
  return text;
}

/** True when the suggestion is held back until the item is ruled and is now on show. */
export function isRevealed(meta: TriageMeta | undefined, status: AnswerStatus): boolean {
  return meta?.suggestion_reveal === "after_ruling" && visibleSuggestion(meta, status) !== undefined;
}

// Fallback for packets without `suggested_value`. Commas inside a label are kept; the label ends at
// an em or en dash, " -- ", " - ", "(" or the end of the text.
const LABEL_RE = /suggests\s+(.+?)(?=\s*(?:\u2014|\u2013|\s--\s|\s-\s|\(|$))/i;

/** The short ruling name in "Agent suggests Dismiss — reason", or null when the text has none. */
export function suggestionLabel(text: string): string | null {
  const m = LABEL_RE.exec(text.trim());
  const label = m?.[1]?.replace(/[\s.;:,]+$/, "").trim();
  return label ? label : null;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Whether the suggested ruling names the same choice the owner made. */
export function suggestionAgreement(
  text: string,
  chosenRaw: string | null,
  chosenLabelText: string | null,
  suggestedValue?: string,
): SuggestionAgreement {
  if (typeof suggestedValue === "string" && suggestedValue !== "") {
    if (chosenRaw === null) return "unknown";
    return norm(suggestedValue) === norm(chosenRaw) ? "agree" : "differ";
  }
  const label = suggestionLabel(text);
  if (label === null || chosenRaw === null) return "unknown";
  const want = norm(label);
  if (want === "") return "unknown";
  const have = [chosenRaw, chosenLabelText ?? ""].map(norm).filter((s) => s !== "");
  return have.includes(want) ? "agree" : "differ";
}
