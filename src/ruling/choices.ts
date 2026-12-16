import { isSavedSkip } from "./draft-state";
import type { AnswerDisplay, RulingAnswerSpec, SavedAnswerEntry } from "./types";

/**
 * One button in an answer. `value` is the raw wire id; `label` is display text only.
 * `payload` is what gets submitted; it always carries the raw id, never the label.
 */
export interface Choice {
  value: string;
  label: string;
  payload: Record<string, unknown>;
}

const DEFAULT_ACK_ACTIONS = ["ack"];
const DEFAULT_APPROVE_ACTIONS = ["approve", "dismiss"];
const DEFAULT_CLASSIFY_OPTIONS = ["fixed", "false_positive", "accepted"];

/** A missing or empty list falls back to the defaults, so an item always has a button to rule with. */
function orDefault(list: readonly string[] | undefined, fallback: readonly string[]): readonly string[] {
  return list && list.length > 0 ? list : fallback;
}

/** Raw id to display text: underscores become spaces, first letter capitalised. */
function humanise(value: string): string {
  const text = value.replace(/_/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function displayOf(spec: RulingAnswerSpec): AnswerDisplay {
  return spec.kind === "preview" ? {} : spec;
}

/** Button text for a raw value. Blank or non-string labels fall back to the humanised value. */
export function labelFor(spec: RulingAnswerSpec, value: string): string {
  const explicit = displayOf(spec).labels?.[value];
  if (typeof explicit === "string" && explicit.trim() !== "") return explicit.trim();
  if (spec.kind === "binary" && spec.positive === "present" && spec.negative === "absent") {
    if (value === "present") return "Yes, defect present";
    if (value === "absent") return "No, absent";
  }
  return humanise(value);
}

function choice(spec: RulingAnswerSpec, value: string, payload: Record<string, unknown>): Choice {
  return { value, label: labelFor(spec, value), payload };
}

/** Buttons for an answer spec. Empty for tags, conflict_choice and preview. */
export function choicesFor(spec: RulingAnswerSpec): Choice[] {
  switch (spec.kind) {
    case "binary":
      return [
        choice(spec, spec.positive, { value: spec.positive }),
        choice(spec, spec.negative, { value: spec.negative }),
      ];
    case "ack":
      return orDefault(spec.actions, DEFAULT_ACK_ACTIONS).map((action) =>
        choice(spec, action, { action }),
      );
    case "approve":
      return orDefault(spec.actions, DEFAULT_APPROVE_ACTIONS).map((action) =>
        choice(spec, action, { action }),
      );
    case "classify":
      return orDefault(spec.options, DEFAULT_CLASSIFY_OPTIONS).map((classification) =>
        choice(spec, classification, { classification }),
      );
    default:
      return [];
  }
}

/** The raw value a saved entry chose (binary value, ack/approve action, or classification). */
export function chosenValue(entry: SavedAnswerEntry | undefined): string | null {
  if (!entry || isSavedSkip(entry)) return null;
  for (const key of ["value", "action", "classification"]) {
    const candidate = entry.answer?.[key];
    if (typeof candidate === "string" && candidate !== "") return candidate;
  }
  return null;
}

/** Display text of a saved entry's choice, or null when there is no chosen value. */
export function chosenLabel(spec: RulingAnswerSpec, entry: SavedAnswerEntry | undefined): string | null {
  const value = chosenValue(entry);
  return value === null ? null : labelFor(spec, value);
}
