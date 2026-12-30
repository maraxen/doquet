import { choicesFor } from "../choices";
import type {
  AckAnswerSpec,
  ApproveAnswerSpec,
  BinaryAnswerSpec,
  ClassifyAnswerSpec,
} from "../types";
import type {
  AckRulingSpec,
  ApproveRulingSpec,
  ChoiceRulingSpec,
  NoteRequirement,
  RequiredField,
  RulingSpecV2,
} from "./types";

export type AnswerInput =
  | { kind: "choice"; value: string }
  | { kind: "tags"; tags: Record<string, string>; fine?: boolean; rewrite?: string | null }
  | {
      kind: "conflict";
      tags: Record<string, string>;
      fine?: boolean;
      rewrite?: string | null;
      promoted_from_ruling_id?: string;
    }
  | {
      kind: "ack";
      action: string;
      note?: string | null;
      quote?: string | null;
    }
  | {
      kind: "approve";
      action: string;
      figure_id?: string;
      quote?: string | null;
      reviewed?: string | null;
      candidate?: string | null;
    }
  | { kind: "preview" };

export const NOTE_REQUIRED_MESSAGE = "A note is required.";

type ChoiceOrigin = ChoiceRulingSpec & {
  positive?: string;
  negative?: string;
  options?: string[];
  labels?: Record<string, string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function trimText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function tagsAnswer(fine: boolean | undefined, tags: Record<string, string>): { tags: Record<string, string> } {
  return fine ? { tags: {} } : { tags: { ...tags } };
}

function asBinary(spec: ChoiceOrigin): BinaryAnswerSpec | null {
  if (typeof spec.positive !== "string" || typeof spec.negative !== "string") return null;
  return {
    kind: "binary",
    positive: spec.positive,
    negative: spec.negative,
    ...(spec.labels ? { labels: spec.labels } : {}),
  };
}

function asClassify(spec: ChoiceOrigin): ClassifyAnswerSpec | null {
  if (!Array.isArray(spec.options)) return null;
  return {
    kind: "classify",
    options: spec.options,
    ...(spec.labels ? { labels: spec.labels } : {}),
  };
}

function asAck(spec: AckRulingSpec): AckAnswerSpec {
  const { kind: _kind, note: _note, ...rest } = spec;
  return { kind: "ack", ...rest };
}

function asApprove(spec: ApproveRulingSpec): ApproveAnswerSpec {
  const { kind: _kind, note: _note, ...rest } = spec;
  return { kind: "approve", ...rest };
}

function choicePayload(spec: ChoiceRulingSpec, value: string): Record<string, unknown> {
  const origin = spec as ChoiceOrigin;
  const classify = asClassify(origin);
  if (classify) {
    const choice = choicesFor(classify).find((entry) => entry.value === value);
    return choice ? { ...choice.payload } : { classification: value };
  }
  const binary = asBinary(origin);
  if (binary) {
    const choice = choicesFor(binary).find((entry) => entry.value === value);
    return choice ? { ...choice.payload } : { value };
  }
  return { value };
}

/**
 * Turns a surface's input into the saved answer value.
 * The note is never folded into this value; rewrite stays a separate field.
 */
export function answerValue(spec: RulingSpecV2, input: AnswerInput): unknown {
  switch (spec.kind) {
    case "choice":
      return input.kind === "choice" ? choicePayload(spec, input.value) : null;
    case "tags":
      return input.kind === "tags" ? tagsAnswer(input.fine, input.tags) : null;
    case "conflict": {
      if (input.kind !== "conflict") return null;
      const answer: Record<string, unknown> = tagsAnswer(input.fine, input.tags);
      if (typeof input.promoted_from_ruling_id === "string" && input.promoted_from_ruling_id !== "") {
        answer.promoted_from_ruling_id = input.promoted_from_ruling_id;
      }
      return answer;
    }
    case "ack": {
      if (input.kind !== "ack") return null;
      const choice = choicesFor(asAck(spec)).find((entry) => entry.value === input.action);
      const payload = choice ? { ...choice.payload } : { action: input.action };
      const quote = savesField(spec, "quote") ? trimText(input.quote) : "";
      return quote ? { ...payload, quote } : payload;
    }
    case "approve": {
      if (input.kind !== "approve") return null;
      const choice = choicesFor(asApprove(spec)).find((entry) => entry.value === input.action);
      const payload: Record<string, unknown> = choice ? { ...choice.payload } : { action: input.action };
      if (typeof input.figure_id === "string" && input.figure_id !== "") {
        payload.figure_id = input.figure_id;
      }
      const quote = savesField(spec, "quote") ? trimText(input.quote) : "";
      const reviewed = savesField(spec, "reviewed") ? trimText(input.reviewed) : "";
      const candidate = savesField(spec, "candidate") ? trimText(input.candidate) : "";
      if (quote) payload.quote = quote;
      if (reviewed) payload.reviewed = reviewed;
      if (candidate) payload.candidate = candidate;
      return payload;
    }
    case "preview":
      return null;
  }
}

/** The rewrite v1 stores beside the answer, or null when the path saves none. */
export function answerRewrite(spec: RulingSpecV2, input: AnswerInput): string | null {
  if (spec.kind !== "tags" && spec.kind !== "conflict") return null;
  if (input.kind !== spec.kind) return null;
  const rewrite = "rewrite" in input ? input.rewrite : null;
  if (typeof rewrite !== "string") return null;
  return rewrite.trim() || null;
}

/** Note field visibility and requiredness for a ruling spec. */
export function noteRequirementOf(spec: RulingSpecV2): NoteRequirement {
  if (spec.note === "none" || spec.note === "optional" || spec.note === "required") {
    return spec.note;
  }
  if (spec.kind === "ack" && spec.require_note === true) return "required";
  if (spec.kind === "ack") return "optional";
  return "none";
}

export function noteRequiredForOf(spec: RulingSpecV2): string[] {
  if (spec.kind !== "ack" && spec.kind !== "approve" && spec.kind !== "choice") return [];
  return Array.isArray(spec.note_required_for) ? spec.note_required_for : [];
}

export function noteFieldVisible(spec: RulingSpecV2): boolean {
  return noteRequirementOf(spec) !== "none" || noteRequiredForOf(spec).length > 0;
}

export function noteFieldLabel(spec: RulingSpecV2): string {
  const requirement = noteRequirementOf(spec);
  if (requirement === "required") return "Note (required)";
  const listed = noteRequiredForOf(spec);
  if (listed.length > 0) {
    const labels = asChoiceList(spec)
      .filter((choice) => listed.includes(choice.value))
      .map((choice) => choice.label);
    return `Note (required for ${labels.join(", ")})`;
  }
  return "Note (optional)";
}

export function noteFieldPlaceholder(spec: RulingSpecV2): string {
  return noteFieldLabel(spec) === "Note (optional)" ? "Optional note…" : "Note required…";
}

export function noteBlocksDispatch(spec: RulingSpecV2, note: string, chosen?: unknown): boolean {
  if (note.trim() !== "") return false;
  if (noteRequirementOf(spec) === "required") return true;
  if (typeof chosen !== "string" || chosen === "") return false;
  return noteRequiredForOf(spec).includes(chosen);
}

const REQUIRED_FIELDS: readonly RequiredField[] = ["quote", "reviewed", "candidate"];

const REQUIRED_FIELD_NAMES: Record<RequiredField, string> = {
  quote: "Quote",
  reviewed: "Version reviewed",
  candidate: "Option chosen",
};

export type FieldDraft = Partial<Record<RequiredField, string | null>>;

function fieldsRequiredForOf(spec: RulingSpecV2): Record<string, RequiredField[]> | null {
  if (spec.kind !== "ack" && spec.kind !== "approve") return null;
  return isRecord(spec.fields_required_for) ? spec.fields_required_for : null;
}

export function hasFieldsRequiredFor(spec: RulingSpecV2): boolean {
  return fieldsRequiredForOf(spec) !== null;
}

function fieldsForAction(listed: Record<string, RequiredField[]>, action: string): RequiredField[] {
  if (!Object.prototype.hasOwnProperty.call(listed, action)) return [];
  const fields = listed[action];
  return Array.isArray(fields) ? fields : [];
}

/** The boxes shown when fields_required_for is present: every box some action lists. */
export function shownRequiredFields(spec: RulingSpecV2): RequiredField[] {
  const listed = fieldsRequiredForOf(spec);
  if (listed === null) return [];
  return REQUIRED_FIELDS.filter((field) =>
    Object.keys(listed).some((action) => fieldsForAction(listed, action).includes(field)),
  );
}

/** Whether any action in fields_required_for lists a box. */
export function listsRequiredField(spec: RulingSpecV2): boolean {
  const listed = fieldsRequiredForOf(spec);
  if (listed === null) return false;
  return Object.keys(listed).some((action) => fieldsForAction(listed, action).length > 0);
}

function savesField(spec: RulingSpecV2, field: RequiredField): boolean {
  return !hasFieldsRequiredFor(spec) || shownRequiredFields(spec).includes(field);
}

function choicesNeeding(spec: RulingSpecV2, field: RequiredField) {
  const listed = fieldsRequiredForOf(spec) ?? {};
  const choices = asChoiceList(spec);
  const needing = choices.filter((choice) => fieldsForAction(listed, choice.value).includes(field));
  return { choices, needing };
}

/** Whether every action of the ruling needs this box. */
export function fieldAlwaysRequired(spec: RulingSpecV2, field: RequiredField): boolean {
  const { choices, needing } = choicesNeeding(spec, field);
  return choices.length > 0 && needing.length === choices.length;
}

export function requiredFieldLabel(spec: RulingSpecV2, field: RequiredField): string {
  const name = REQUIRED_FIELD_NAMES[field];
  const { choices, needing } = choicesNeeding(spec, field);
  if (needing.length === choices.length) return `${name} (required)`;
  return `${name} (required for ${needing.map((choice) => choice.label).join(", ")})`;
}

/** The boxes this action needs that are blank in the draft, in display order. */
export function missingRequiredFields(spec: RulingSpecV2, draft: FieldDraft, chosen: unknown): RequiredField[] {
  const listed = fieldsRequiredForOf(spec);
  if (listed === null || typeof chosen !== "string") return [];
  const fields = fieldsForAction(listed, chosen);
  return REQUIRED_FIELDS.filter((field) => fields.includes(field) && trimText(draft[field]) === "");
}

export function fieldsRequiredMessage(fields: readonly RequiredField[]): string {
  const names = fields.map((field) => REQUIRED_FIELD_NAMES[field]);
  if (names.length === 1) return `${names[0]} is required.`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are required.`;
}

export function dispatchNote(note: string): string | null {
  const trimmed = note.trim();
  return trimmed === "" ? null : trimmed;
}

export function asChoiceList(spec: RulingSpecV2): Array<{
  value: string;
  label: string;
  payload: Record<string, unknown>;
  key?: string;
  swipe?: "left" | "right";
  detail?: string;
}> {
  if (spec.kind === "choice") {
    return spec.choices.map((choice) => ({
      value: choice.value,
      label: choice.label,
      payload: choicePayload(spec, choice.value),
      ...(choice.key !== undefined ? { key: choice.key } : {}),
      ...(choice.swipe !== undefined ? { swipe: choice.swipe } : {}),
      ...(choice.detail !== undefined ? { detail: choice.detail } : {}),
    }));
  }
  if (spec.kind === "ack") {
    return choicesFor(asAck(spec)).map((choice) => ({
      value: choice.value,
      label: choice.label,
      payload: { ...choice.payload },
    }));
  }
  if (spec.kind === "approve") {
    return choicesFor(asApprove(spec)).map((choice) => ({
      value: choice.value,
      label: choice.label,
      payload: { ...choice.payload },
    }));
  }
  return [];
}

export function primaryChoice(spec: RulingSpecV2): string | null {
  if (spec.kind === "choice") {
    const right =
      spec.swipe?.right ?? spec.choices.find((choice) => choice.swipe === "right")?.value;
    if (typeof right !== "string") return null;
    if (!spec.choices.some((choice) => choice.value === right)) return null;
    if (spec.irreversible?.includes(right)) return null;
    return right;
  }
  if (spec.kind === "ack" || spec.kind === "approve") {
    const swipe = spec.swipe?.right;
    if (typeof swipe !== "string") return null;
    if (!asChoiceList(spec).some((choice) => choice.value === swipe)) return null;
    if (spec.irreversible?.includes(swipe)) return null;
    return swipe;
  }
  return null;
}

export function isRecordValue(value: unknown): value is Record<string, unknown> {
  return isRecord(value);
}
