export type EpistemicMode = "blind" | "triage";

export type ChannelStatus = "live" | "connecting" | "unreachable" | "read-only" | "offline" | "error";

export type AnswerStatus = "unruled" | "ruled" | "skipped";

export type WorkflowStatus = "open" | "relayed" | "conflict" | "confirmed" | "acked" | "pending";

export interface PacketOrigin {
  host: string;
  store_kind: string;
  store_path: string;
  session_id: string;
  task_id: string;
}

export interface RulingShow {
  text?: string;
  context?: string | null;
  surface?: string | null;
  image_svg?: string | null;
  image_png?: string | null;
  target_width_px?: number | null;
  // Triage-specific preview fields (never present in Blind mode)
  run_id?: string;
  output_path?: string;
  sha256?: string;
  fresh?: boolean;
  rule?: string;
  match?: string;
  field?: string;
  panel?: string;
  idea_body?: string;
  [key: string]: unknown;
}

/** Display-only answer fields, shared by every answer spec except preview. Values are raw ids. */
export interface AnswerDisplay {
  labels?: Record<string, string>; // raw value -> button text
  swipe?: { left?: string; right?: string }; // raw values (used in slice C)
  irreversible?: string[]; // raw values (used in slice C)
}

export interface TagsAnswerSpec extends AnswerDisplay {
  kind: "tags";
  tags: string[];
  severities: string[];
  allow_rewrite?: boolean;
  default_verdicts?: Record<string, string>;
  default_rewrite?: string | null;
}

export interface BinaryAnswerSpec extends AnswerDisplay {
  kind: "binary";
  positive: string;
  negative: string;
}

export interface ConflictChoiceAnswerSpec extends AnswerDisplay {
  kind: "conflict_choice";
  tags?: string[];
  severities?: string[];
  allow_rewrite?: boolean;
  default_verdicts?: Record<string, string>;
  default_rewrite?: string | null;
}

export interface AckAnswerSpec extends AnswerDisplay {
  kind: "ack";
  actions?: string[];
  feedback_kind?: "general" | "algedonic";
  /** Batch-action eligibility rule; absent means the item is never batchable. */
  batch_kind?: "promote_relayed" | "ack" | "classify";
  /** Show the verbatim-quote control. */
  needs_quote?: boolean;
  /** Show the lock controls (quote, reviewed, candidate). */
  flow_lock?: boolean;
  require_note?: boolean;
}

export interface ApproveAnswerSpec extends AnswerDisplay {
  kind: "approve";
  actions?: string[];
  candidates?: Array<{ figure_id: string; path?: string; title?: string }>;
  allow_dismiss?: boolean;
}

export interface ClassifyAnswerSpec extends AnswerDisplay {
  kind: "classify";
  options?: string[];
}

export interface PreviewAnswerSpec {
  kind: "preview";
  command?: string;
}

export type RulingAnswerSpec =
  | TagsAnswerSpec
  | BinaryAnswerSpec
  | ConflictChoiceAnswerSpec
  | AckAnswerSpec
  | ApproveAnswerSpec
  | ClassifyAnswerSpec
  | PreviewAnswerSpec;

export interface BlindFacets {
  deck?: string;
  surface?: string;
  adapter?: string;
  feature?: string;
}

export interface BlindRulingItem {
  client_id: string;
  feature: string;
  adapter: string;
  inputs_sha256: string;
  answer: TagsAnswerSpec | BinaryAnswerSpec;
  show: {
    text?: string;
    context?: string | null;
    surface?: string | null;
    image_svg?: string | null;
    image_png?: string | null;
    target_width_px?: number | null;
  };
  facets?: BlindFacets;
  answer_status?: AnswerStatus;
  origin_label?: string | null;
}

export interface RelayedCandidate {
  ruling_id: string;
  verdicts?: Record<string, string>;
  rewrite?: string | null;
  owner_rewrite?: string | null;
  ruled_at?: string;
  idempotency_key?: string;
  source?: string;
}

export interface PatternClusterInfo {
  cluster_id?: string;
  label?: string;
  tag?: string;
  detector_rules?: string[];
  surface?: string;
  sentence_shape?: string;
  n?: number;
  n_clear?: number;
  n_mild?: number;
  cohort_share?: number;
  seeded_n?: number;
}

export interface EditorRef {
  deck_dir?: string;
  slide_id?: string;
  element_id?: string;
}

export type SourceFreshnessState = "fresh" | "stale" | "unpinned" | "error";

export interface CountAssertionFailure {
  name: string;
  expected: number;
  actual: number;
  op: "eq" | "gte" | "lte";
}

export interface SeriesAssertionFailure {
  name: string;
  caption_label?: string | null;
  op: string;
  scope: string;
  mode: "frames" | "envelope";
  threshold?: number | null;
  min_value?: number | null;
  max_value?: number | null;
  actual_value: number;
  offending_time?: number | null;
  baseline_value?: number | null;
  unit?: string | null;
  source_id?: string | null;
  source_path: string;
}

export interface SourceFreshnessInfo {
  state: SourceFreshnessState;
  figure_id: string;
  source_path?: string | null;
  pinned_sha256?: string | null;
  current_sha256?: string | null;
  failed_assertions?: CountAssertionFailure[];
  failed_series_assertions?: SeriesAssertionFailure[];
  errors?: string[];
}

export interface TriageMeta {
  workflow_status?: WorkflowStatus;
  source?: string;
  tag?: string;
  severity?: string;
  quote?: string;
  reason?: string;
  suggestion?: string;
  /** The suggested answer value, in the same space as the item's answer choices. Preferred over parsing `suggestion`. */
  suggested_value?: string;
  /** "after_ruling" keeps the suggestion out of the page until the item has an answer. Absent means "always". This is anti-anchoring, not secrecy: the value is still in the page's packet data. */
  suggestion_reveal?: "always" | "after_ruling";
  detector_rules?: string[];
  prediction?: Record<string, unknown>;
  disagreement?: string;
  pattern_cluster?: PatternClusterInfo;
  is_probe?: boolean;
  relayed_candidates?: RelayedCandidate[];
  audit_trail?: Array<Record<string, unknown>>;
  editor_ref?: EditorRef;
  feedback_kind?: "general" | "algedonic";
  waivers?: WaiverPreview[];
  batch_action?: string;
  cli_command?: string;
  run_id?: string;
  output_path?: string;
  sha256?: string;
  fresh?: boolean;
  rule?: string;
  match?: string;
  field?: string;
  panel?: string;
  source_freshness?: SourceFreshnessInfo;
  [key: string]: unknown;
}

export interface TriageFacets extends BlindFacets {
  severity?: string;
  tag?: string;
  source?: string;
  disagreement?: string;
  pattern_cluster?: string;
  is_probe?: string;
  workflow_status?: WorkflowStatus;
}

export interface TriageRulingItem {
  client_id?: string;
  item_id: string;
  feature: string;
  subject_key?: string;
  adapter: string;
  inputs_sha256: string;
  is_probe?: boolean;
  answer: RulingAnswerSpec;
  show: RulingShow;
  facets?: TriageFacets;
  answer_status?: AnswerStatus;
  origin?: PacketOrigin | null;
  origin_label?: string | null;
  triage_meta?: TriageMeta | null;
}

export type AnyRulingItem = BlindRulingItem | TriageRulingItem;

export interface WaiverPreview {
  code: string;
  target: string;
  content_hash: string;
  command: string;
  reason?: string | null;
}

export interface SavedAnswerEntry {
  answer: Record<string, unknown>;
  rewrite?: string | null;
  ruled_at?: string;
  ruling_id?: string;
  rev?: number;
  skipped?: boolean;
  epistemic_mode?: EpistemicMode | "promoted_relayed";
}

export interface RulingPacket {
  schema_version?: string;
  shell_mode?: "runtime" | "static";
  packet_v?: 1 | 2;
  packet_id: string;
  title?: string;
  created_at: string;
  epistemic_mode: EpistemicMode;
  read_only?: boolean;
  origin: PacketOrigin;
  origins?: PacketOrigin[];
  items: AnyRulingItem[];
  sheet_only?: string[];
  sheet_items?: AnyRulingItem[];
  total_open_count?: number;
  remaining_count?: number;
  answers?: Record<string, SavedAnswerEntry>;
  revs?: Record<string, number>;
  waivers?: WaiverPreview[];
}

export interface WorkbenchSnapshot {
  packet_v: number;
  packet_id: string;
  epistemic_mode: EpistemicMode;
  read_only: boolean;
  total_open_count: number;
  still_open_count?: number;
  remaining_count: number;
  items: AnyRulingItem[];
  revs: Record<string, number>;
  answers: Record<string, SavedAnswerEntry>;
  packet?: RulingPacket;
  waivers?: WaiverPreview[];
}

export interface RuleSubmission {
  client_id: string;
  packet_id: string;
  inputs_sha256: string;
  expected_rev: number;
  answer: Record<string, unknown>;
  rewrite?: string | null;
}

export interface RuleResult {
  ok: boolean;
  ruling_id?: string;
  new_rev?: number;
  still_open_count?: number;
  reason?: string;
  error?: string;
  current?: Record<string, unknown>;
}

export interface BatchSubmission {
  action: "promote_relayed" | "ack_feedback" | "classify_reader_text";
  client_ids: string[];
  packet_id: string;
  resolution_note?: string;
  classification?: string;
}

export interface BatchResult {
  ok: boolean;
  applied?: string[];
  skipped?: string[];
  refused?: Record<string, string>;
  still_open_count?: number;
  reason?: string;
  error?: string;
}

export interface EditorLinkResult {
  available: boolean;
  url?: string;
  hint?: string;
  reason?: string;
}

export interface RulingChannel {
  readonly status: ChannelStatus;
  readonly epistemicMode: EpistemicMode;
  readonly readOnly: boolean;
  readonly canRule: boolean;
  readonly accessNote: string;
  readonly lastError: string | null;
  /** client_ids whose server entry replaced this tab's last write (another tab won). */
  readonly conflicts?: ReadonlySet<string>;
  readonly snapshot: WorkbenchSnapshot | null;
  submitRule(submission: RuleSubmission): Promise<RuleResult>;
  submitBatch?(submission: BatchSubmission): Promise<BatchResult>;
  nextPage?(): Promise<boolean>;
  getEditorLink?(clientId: string): Promise<EditorLinkResult>;
  downloadLabels?(): void;
  subscribe(listener: () => void): () => void;
  destroy(): void;
}
