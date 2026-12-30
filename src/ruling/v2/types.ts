import type {
  AckAnswerSpec,
  AnswerStatus,
  ApproveAnswerSpec,
  ConflictChoiceAnswerSpec,
  EpistemicMode,
  PacketOrigin,
  PreviewAnswerSpec,
  SavedAnswerEntry,
  TagsAnswerSpec,
} from "../types";

export type NoteRequirement = "none" | "optional" | "required";

export type ChoiceSpec = {
  value: string;
  label: string;
  key?: string;
  swipe?: "left" | "right";
  /** Display-only second line under the label, for example a cost. Never saved. */
  detail?: string;
};

export type ChoiceRulingSpec = {
  kind: "choice";
  choices: ChoiceSpec[];
  note?: NoteRequirement;
  note_required_for?: string[];
  swipe?: { left?: string; right?: string };
  irreversible?: string[];
};

export type ConflictCandidate = {
  ruling_id: string;
  verdicts: Record<string, string>;
  rewrite?: string | null;
  owner_rewrite?: string | null;
  made_at?: string;
};

export type TagsRulingSpec = Omit<TagsAnswerSpec, "kind"> & {
  kind: "tags";
  note?: NoteRequirement;
};

export type ConflictRulingSpec = Omit<ConflictChoiceAnswerSpec, "kind"> & {
  kind: "conflict";
  note?: NoteRequirement;
  candidates?: ConflictCandidate[];
};

export type RequiredField = "quote" | "reviewed" | "candidate";

export type AckRulingSpec = Omit<AckAnswerSpec, "kind"> & {
  kind: "ack";
  note?: NoteRequirement;
  note_required_for?: string[];
  fields_required_for?: Record<string, RequiredField[]>;
};

export type ApproveRulingSpec = Omit<ApproveAnswerSpec, "kind"> & {
  kind: "approve";
  note?: NoteRequirement;
  note_required_for?: string[];
  fields_required_for?: Record<string, RequiredField[]>;
};

export type PreviewRulingSpec = Omit<PreviewAnswerSpec, "kind"> & {
  kind: "preview";
  note?: NoteRequirement;
  read_only?: boolean;
};

export type RulingSpecV2 =
  | ChoiceRulingSpec
  | TagsRulingSpec
  | ConflictRulingSpec
  | AckRulingSpec
  | ApproveRulingSpec
  | PreviewRulingSpec;

export type ViewSpec = {
  id: string;
  type: "stack" | "list" | "board";
  group_by?: string;
  sort_by?: string;
  label?: string;
};

export type RulingState = {
  status: AnswerStatus;
  value: unknown;
  note?: string;
  ruled_at?: string;
  promoted_from_ruling_id?: string;
};

export type A2uiComponent = {
  id: string;
  component: string;
  [prop: string]: unknown;
};

export type FacetValue = string | number | boolean;

export type ItemV2 = {
  item_id: string;
  inputs_sha256: string;
  facets?: Record<string, FacetValue>;
  ruling: RulingSpecV2;
  data: { item?: unknown; agent?: unknown };
  card: A2uiComponent[];
};

export type SheetItemV2 = {
  item_id: string;
  text: string;
};

export type PacketV2 = {
  schema: "doquet/2";
  epistemic_mode: EpistemicMode;
  catalog: string;
  a2ui_version: "1.0";
  views?: ViewSpec[];
  default_view?: string;
  items: ItemV2[];
  origin?: PacketOrigin;
  seed?: unknown;
  saved_answers?: SavedAnswerEntry[];
  packet_id: string;
  created_at?: string;
  read_only?: boolean;
  title?: string;
  answers?: Record<string, SavedAnswerEntry>;
  revs?: Record<string, number>;
  sheet_items?: SheetItemV2[];
  sheet_only?: string[];
};

export type LoadErrorCode =
  | "unsupported_schema"
  | "unsupported_a2ui_version"
  | "unknown_catalog"
  | "ruling_in_data"
  | "duplicate_id"
  | "missing_root"
  | "dangling_child"
  | "cycle"
  | "shared_child"
  | "unknown_component"
  | "unknown_function"
  | "unknown_action"
  | "reserved_prop"
  | "bad_props"
  | "key_collision"
  | "swipe_collision"
  | "bad_url"
  | "bad_ruling"
  | "blind_leak"
  | "missing_packet_id"
  | "duplicate_item"
  | "duplicate_view"
  | "bad_default_view"
  | "nesting_too_deep"
  | "too_many_items"
  | "too_many_nodes"
  | "packet_too_large";

export type LoadError = {
  code: LoadErrorCode;
  path: string;
  message: string;
};
