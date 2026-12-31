import { isSavedSkip } from "./draft-state";
import type {
  AnswerStatus,
  BlindRulingItem,
  RulingPacket,
  SavedAnswerEntry,
} from "./types";

/** The one sentence a reviewer sees when a blind packet is refused. It names no key and no path. */
export const BLIND_REFUSAL_TEXT =
  "This page can't be shown because its data failed the calibration check.";

/**
 * Refusal reasons that can reveal judgement or identity: the banner shows BLIND_REFUSAL_TEXT for
 * these, and for any reason not listed in SHOWN_REFUSAL_REASONS.
 */
const SHOWN_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  "invalid_packet",
  "invalid_item",
  "epistemic_mode_mismatch",
]);

/**
 * The banner text for an error that reached the reviewer. Packet-shape and mode errors show their
 * own message, since the owner needs it to fix the packet. A key or leakage refusal, or an unknown
 * reason, shows BLIND_REFUSAL_TEXT. The reason and path stay on the error object. Other errors keep
 * their own text.
 */
export function refusalText(err: unknown): string {
  if (err instanceof BlindIsolationError) {
    return SHOWN_REFUSAL_REASONS.has(err.reason) ? err.message : BLIND_REFUSAL_TEXT;
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Extended FORBIDDEN_SHOW_KEYS matching spec §2.2.1.
 * Recursive check blocks any nested leakage of judge/probe/triage metadata in Blind mode.
 */
export const FORBIDDEN_SHOW_KEYS: ReadonlySet<string> = new Set([
  "verdict",
  "tag",
  "severity",
  "hint",
  "relayed",
  "prediction",
  "predicted",
  "predicted_value",
  "quote",
  "judge_quote",
  "reason",
  "suggestion",
  "suggested",
  "suggested_action",
  "suggested_label",
  "suggested_value",
  "suggestion_reveal",
  "agent_guess",
  "is_probe",
  "probe",
  "detector_rules",
  "source",
  "label_source",
  "disagreement",
  "pattern_cluster",
  "judge_verdict",
  "check_prediction",
  "finding_id",
  "triage_meta",
  "candidates",
  "relayed_candidates",
  "open_count",
  "source_freshness",
  "freshness_state",
  "predicted_label",
  "judge_reason",
  "model_verdict",
  "prior_verdict",
  "suggested_answer",
  "suggestion_text",
  "agent_suggestion",
]);

export const BLIND_ALLOWED_FILTER_KEYS: ReadonlySet<string> = new Set([
  "deck",
  "surface",
  "adapter",
  "answer_status",
  "search",
]);

export interface BlindFilterQuery {
  deck?: string;
  surface?: string;
  adapter?: string;
  answer_status?: "" | AnswerStatus;
  search?: string;
  // Explicitly refused if passed by untrusted caller:
  [extraKey: string]: unknown;
}

export class BlindIsolationError extends Error {
  readonly reason: string;
  /** JSON path of the offending key, when the refusal names one. */
  readonly path?: string;
  constructor(reason: string, message: string, path?: string) {
    super(message);
    this.name = "BlindIsolationError";
    this.reason = reason;
    if (path !== undefined) this.path = path;
  }
}

/**
 * Identity keys refused at any depth inside a blind item, sheet item or saved answer, in any casing
 * and with any value (null included). Kept apart from FORBIDDEN_SHOW_KEYS. `seed` is not here: it is
 * refused at the top level of a packet only. Mirrors python/doquet/shell.py.
 */
export const BLIND_IDENTITY_KEYS: ReadonlySet<string> = new Set([
  "subject_key",
  "client_id_map",
  "packet_salt",
]);

/**
 * One fold for every v1 and v2 blind key comparison: NFKC, strip characters
 * that show nothing, then lowercase. Those are `\p{Cf}` (zero-width and the
 * like), `\p{Default_Ignorable_Code_Point}`, `\p{Cc}` (controls: NUL, tab and
 * the rest), `\p{Z}` (separators: space, and the ideographic space after NFKC),
 * and U+2800 BRAILLE PATTERN BLANK, which shows as nothing.
 * The Python fold must strip the same code points: every code point is
 * checked against the shared list in fixtures/ruling/blind-fold-ranges.json.
 * Mirrors python/doquet/shell.py `fold_blind_key`.
 */
export function foldBlindKey(key: string): string {
  return key
    .normalize("NFKC")
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Z}\u2800]/gu, "")
    .toLowerCase();
}

/**
 * The separators the loose match drops: every ASCII character that is not a letter or digit, plus
 * U+2010 to U+2015 and U+2212. A fixed list, not a Unicode category, so that Python and the browser
 * cannot differ. Mirrors LOOSE_SEPARATORS in python/doquet/shell.py.
 */
const LOOSE_SEPARATORS = /[\x00-\x2f\x3a-\x40\x5b-\x60\x7b-\x7f\u2010-\u2015\u2212]/gu;

/**
 * The loose match key: foldBlindKey, then the separators dropped, so `suggestedLabel`,
 * `suggested-label` and `suggested label` all give `suggestedlabel`. Used for field names.
 * Mirrors loose_blind_key in python/doquet/shell.py.
 */
export function looseBlindKey(key: string): string {
  return foldBlindKey(key).replace(LOOSE_SEPARATORS, "");
}

/** Names prepared for looseBlindKey lookups: each name goes through the same fold as the keys. */
export function looseNameSet(names: Iterable<string>): ReadonlySet<string> {
  return new Set(Array.from(names, looseBlindKey));
}

/**
 * A set of names in two forms: `exact` is compared with foldBlindKey (for keys that are data) and
 * `loose` with looseBlindKey (for field names). Mirrors name_set in python/doquet/shell.py.
 */
export interface NameSet {
  readonly exact: ReadonlySet<string>;
  readonly loose: ReadonlySet<string>;
}

export function nameSet(names: Iterable<string>): NameSet {
  const exact: ReadonlySet<string> = new Set(names);
  return { exact, loose: looseNameSet(exact) };
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The objects whose direct keys are data, not field names, found by their place in the packet:
 * item ids (the keys of `revs`, `answers` and `saved_answers`), tag names (the keys of a saved
 * answer's `answer.tags`), and option values (the keys of `ruling.labels` on an item). Arrays are
 * transparent. Mirrors exact_key_objects in python/doquet/shell.py.
 */
export function exactKeyObjects(packet: unknown): WeakSet<object> {
  const out = new WeakSet<object>();
  if (!isRecordValue(packet)) return out;
  const add = (value: unknown): void => {
    if (isRecordValue(value)) out.add(value);
  };
  add(packet.revs);
  add(packet.answers);
  add(packet.saved_answers);
  for (const container of [packet.answers, packet.saved_answers]) {
    const entries: unknown[] = Array.isArray(container)
      ? container
      : isRecordValue(container)
        ? Object.values(container)
        : [];
    for (const entry of entries) {
      if (isRecordValue(entry) && isRecordValue(entry.answer)) add(entry.answer.tags);
    }
  }
  if (Array.isArray(packet.items)) {
    for (const item of packet.items) {
      if (isRecordValue(item) && isRecordValue(item.ruling)) {
        add(item.ruling.labels);
      }
    }
  }
  return out;
}

/**
 * Whether `key`, a key of `parent`, names an entry of `names`. A key of a data object (see
 * exactKeyObjects) is compared exactly; any other key is compared loosely.
 */
export function nameHit(
  names: NameSet,
  parent: object,
  key: string,
  data: WeakSet<object>,
): boolean {
  return data.has(parent) ? names.exact.has(foldBlindKey(key)) : names.loose.has(looseBlindKey(key));
}

/**
 * The fields of a blind item's answer or ruling that would select a verdict or rewrite when the
 * page opens. `default_verdicts` is refused when present at all, an empty object included, because
 * the page reads an empty one as "fine". `default_rewrite` is refused only when it has text. Null
 * and absent are allowed. Mirrors prefilledAnswerKeys in python/doquet/packet_v2.py.
 */
export function prefilledAnswerKeys(answer: Record<string, unknown>): string[] {
  const keys: string[] = [];
  if (answer.default_verdicts !== undefined && answer.default_verdicts !== null) {
    keys.push("default_verdicts");
  }
  if (answer.default_rewrite !== undefined && answer.default_rewrite !== null && answer.default_rewrite !== "") {
    keys.push("default_rewrite");
  }
  return keys;
}

/** FORBIDDEN_SHOW_KEYS as a NameSet. */
export const FORBIDDEN_NAMES: NameSet = nameSet(FORBIDDEN_SHOW_KEYS);

/** BLIND_IDENTITY_KEYS as a NameSet. */
export const BLIND_IDENTITY_NAMES: NameSet = nameSet(BLIND_IDENTITY_KEYS);

/** Top-level names a blind packet must not carry with a value (null and undefined are allowed). */
const BLIND_TOP_LEVEL_NAMES: NameSet = nameSet(["client_id_map", "packet_salt", "seed"]);

/** `waivers` follows the loose match: a near miss with content is refused too. */
const WAIVERS_NAME: NameSet = nameSet(["waivers"]);

const BLIND_ITEM_KEYS_REFUSED: NameSet = nameSet(["is_probe", "subject_key"]);

/** Reviewer-owned keys allowed only inside a saved-answer `answer` object. */
const REVIEWER_ANSWER_KEYS: ReadonlySet<string> = new Set(["quote", "note"]);

/**
 * Finds the first key of any object below `value` that names an entry of `names`, checking
 * data objects exactly and every other object loosely (see nameHit).
 */
function findKeyRecursive(
  value: unknown,
  path: string,
  names: NameSet,
  data: WeakSet<object>,
): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findKeyRecursive(value[i], `${path}[${i}]`, names, data);
      if (hit) return hit;
    }
    return null;
  }
  if (isRecordValue(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (nameHit(names, value, k, data)) {
        return path ? `${path}.${k}` : k;
      }
      const nested = findKeyRecursive(v, path ? `${path}.${k}` : k, names, data);
      if (nested) return nested;
    }
  }
  return null;
}

function findForbiddenKeyInSavedAnswer(
  entry: unknown,
  path: string,
  data: WeakSet<object>,
): string | null {
  if (!isRecordValue(entry)) {
    return findForbiddenKeyRecursive(entry, path, data);
  }
  for (const [k, v] of Object.entries(entry)) {
    const childPath = path ? `${path}.${k}` : k;
    if (k === "answer" && isRecordValue(v)) {
      for (const [ak, av] of Object.entries(v)) {
        const answerPath = `${childPath}.${ak}`;
        // The exception keeps the exact fold: `quo-te` is not `quote` and gets no exception.
        if (REVIEWER_ANSWER_KEYS.has(foldBlindKey(ak))) {
          if (av === null || typeof av === "string") continue;
          const nested = findForbiddenKeyRecursive(av, answerPath, data);
          if (nested) return nested;
          return answerPath;
        }
        if (nameHit(FORBIDDEN_NAMES, v, ak, data)) return answerPath;
        const nested = findForbiddenKeyRecursive(av, answerPath, data);
        if (nested) return nested;
      }
      continue;
    }
    if (nameHit(FORBIDDEN_NAMES, entry, k, data)) return childPath;
    const nested = findForbiddenKeyRecursive(v, childPath, data);
    if (nested) return nested;
  }
  return null;
}

function findForbiddenKeyRecursive(
  value: unknown,
  path: string,
  data: WeakSet<object>,
): string | null {
  return findKeyRecursive(value, path, FORBIDDEN_NAMES, data);
}

/** Keys a saved-answer entry may hold in Blind Mode (mirrors python/doquet/shell.py). */
const BLIND_ANSWER_ENTRY_KEYS: ReadonlySet<string> = new Set([
  "answer",
  "rewrite",
  "ruled_at",
  "rev",
  "epistemic_mode",
  "skipped",
  "ruling_id",
]);

/**
 * A saved answer's epistemic_mode, when present and not null, must be exactly "blind". The page cannot
 * tell who wrote an entry from another mode, so a blind page refuses it rather than show it.
 */
function checkSavedEntryMode(entry: unknown, path: string): void {
  if (!isRecordValue(entry)) return;
  const mode = entry.epistemic_mode;
  if (mode === undefined || mode === null || mode === "blind") return;
  throw forbiddenKey(`${path}.epistemic_mode`);
}

function forbiddenKey(path: string): BlindIsolationError {
  return new BlindIsolationError(
    "forbidden_key",
    `forbidden_key: Blind Mode refuses judge field at ${path}`,
    path,
  );
}

/**
 * Validate and project a single item into strict Blind Mode shape.
 * Throws BlindIsolationError if any triage_meta or forbidden key is present.
 * `data` is the packet's exactKeyObjects; without it, the item's own data positions are used.
 */
export function projectBlindItem(
  raw: Record<string, unknown>,
  label = "item",
  data: WeakSet<object> = exactKeyObjects({ items: [raw] }),
): BlindRulingItem {
  if (raw.triage_meta !== undefined && raw.triage_meta !== null) {
    throw new BlindIsolationError(
      "blind_mode_leakage",
      "Blind Mode refuses item carrying triage_meta",
    );
  }
  const show = raw.show;
  if (show !== null && typeof show === "object") {
    const leaked = findForbiddenKeyRecursive(show, "show", data);
    if (leaked) {
      throw new BlindIsolationError(
        "blind_mode_leakage",
        `Blind Mode refuses forbidden show key: ${leaked}`,
      );
    }
  }
  const facets = raw.facets;
  if (facets !== null && typeof facets === "object") {
    const leaked = findForbiddenKeyRecursive(facets, "facets", data);
    if (leaked) {
      throw new BlindIsolationError(
        "blind_mode_leakage",
        `Blind Mode refuses forbidden facet key: ${leaked}`,
      );
    }
  }

  // A verdict or rewrite already on the item's answer would be selected when the page opens.
  if (isRecordValue(raw.answer)) {
    const [prefilled] = prefilledAnswerKeys(raw.answer);
    if (prefilled !== undefined) throw forbiddenKey(`answer.${prefilled}`);
  }

  // Whole-item gate: any other place a judge key could ride (item.answer, extra fields).
  // `inputs_sha256` holds a hash value; this scan is over keys, so it is unaffected.
  // `triage_meta: null` is the prior contract and stays allowed; non-null is refused.
  const scanned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (nameHit(BLIND_ITEM_KEYS_REFUSED, raw, k, data)) throw forbiddenKey(k);
    // The triage_meta null allowance keeps the exact fold: `triage-meta: null` gets no allowance.
    if (foldBlindKey(k) === "triage_meta") {
      if (v !== null && v !== undefined) throw forbiddenKey(k);
      continue;
    }
    scanned[k] = v;
  }
  const leakedAnywhere = findForbiddenKeyRecursive(scanned, "", data);
  if (leakedAnywhere) throw forbiddenKey(leakedAnywhere);
  const identityAnywhere = findKeyRecursive(scanned, "", BLIND_IDENTITY_NAMES, data);
  if (identityAnywhere) throw forbiddenKey(identityAnywhere);

  const clientId =
    typeof raw.client_id === "string" && raw.client_id
      ? raw.client_id
      : typeof raw.item_id === "string"
        ? raw.item_id
        : "";
  if (!clientId) {
    throw new BlindIsolationError(
      "invalid_item",
      `invalid_item: ${label} needs a client_id or item_id`,
    );
  }

  const showObj = (show && typeof show === "object" ? show : {}) as Record<string, unknown>;
  const facetsObj = (facets && typeof facets === "object" ? facets : {}) as Record<string, unknown>;

  const rawStatus = raw.answer_status;
  const answerStatus: AnswerStatus | undefined =
    rawStatus === "unruled" || rawStatus === "ruled" || rawStatus === "skipped"
      ? rawStatus
      : undefined;

  return {
    client_id: clientId,
    feature: String(raw.feature ?? ""),
    adapter: String(raw.adapter ?? ""),
    inputs_sha256: String(raw.inputs_sha256 ?? ""),
    answer: raw.answer as BlindRulingItem["answer"],
    show: {
      text: typeof showObj.text === "string" ? showObj.text : undefined,
      context: typeof showObj.context === "string" ? showObj.context : null,
      surface: typeof showObj.surface === "string" ? showObj.surface : null,
      image_svg: typeof showObj.image_svg === "string" ? showObj.image_svg : null,
      image_png: typeof showObj.image_png === "string" ? showObj.image_png : null,
      target_width_px:
        typeof showObj.target_width_px === "number" ? showObj.target_width_px : null,
    },
    facets: {
      deck: typeof facetsObj.deck === "string" ? facetsObj.deck : undefined,
      surface: typeof facetsObj.surface === "string" ? facetsObj.surface : undefined,
      adapter: typeof facetsObj.adapter === "string" ? facetsObj.adapter : undefined,
      feature: typeof facetsObj.feature === "string" ? facetsObj.feature : undefined,
    },
    ...(answerStatus ? { answer_status: answerStatus } : {}),
    ...(typeof raw.origin_label === "string" ? { origin_label: raw.origin_label } : {}),
  };
}

function projectNamed(
  list: string,
  idx: number,
  it: unknown,
  data: WeakSet<object>,
): BlindRulingItem {
  if (it === null || typeof it !== "object" || Array.isArray(it)) {
    throw new BlindIsolationError(
      "invalid_packet",
      `invalid_packet: ${list}[${idx}] must be an object in blind mode`,
    );
  }
  try {
    return projectBlindItem(it as Record<string, unknown>, `${list}[${idx}]`, data);
  } catch (err) {
    if (err instanceof BlindIsolationError && err.reason === "forbidden_key" && err.path) {
      throw forbiddenKey(`${list}[${idx}].${err.path}`);
    }
    throw err;
  }
}

/**
 * Validate and strip a packet for Blind Calibration Mode.
 * Enforces non-escalation: refuses epistemic_mode === "triage" and refuses any forbidden key.
 */
export function assertBlindSafePacket(packet: unknown): RulingPacket {
  if (!packet || typeof packet !== "object") {
    throw new BlindIsolationError("invalid_packet", "Packet must be an object");
  }
  const rec = packet as Record<string, unknown>;
  if (rec.epistemic_mode === "triage") {
    throw new BlindIsolationError(
      "epistemic_mode_mismatch",
      "epistemic_mode_mismatch: refusing to load a triage packet into Blind Calibration Mode",
    );
  }
  if (rec.epistemic_mode !== "blind") {
    throw new BlindIsolationError(
      "epistemic_mode_mismatch",
      `epistemic_mode_mismatch: Blind Mode needs epistemic_mode "blind" set explicitly (got ${String(rec.epistemic_mode)})`,
    );
  }
  const data = exactKeyObjects(rec);
  for (const [k, v] of Object.entries(rec)) {
    if (nameHit(BLIND_TOP_LEVEL_NAMES, rec, k, data) && v !== null && v !== undefined) {
      throw forbiddenKey(k);
    }
  }
  for (const [k, v] of Object.entries(rec)) {
    if (nameHit(WAIVERS_NAME, rec, k, data) && (Array.isArray(v) ? v.length > 0 : v != null)) {
      throw forbiddenKey(k);
    }
  }
  const rawItems = Array.isArray(rec.items) ? rec.items : [];
  const rawSheetItems = Array.isArray(rec.sheet_items) ? rec.sheet_items : [];
  const projectedItems = rawItems.map((it, i) => projectNamed("items", i, it, data));
  const projectedSheetItems = rawSheetItems.map((it, i) =>
    projectNamed("sheet_items", i, it, data),
  );

  // Whole value, whatever its type: property names, lists and non-object entries included.
  if (rec.answers !== undefined && rec.answers !== null) {
    const identity = findKeyRecursive(rec.answers, "answers", BLIND_IDENTITY_NAMES, data);
    if (identity) throw forbiddenKey(identity);
  }
  if (rec.answers && typeof rec.answers === "object") {
    const answers = rec.answers as Record<string, unknown>;
    for (const [cid, entry] of Object.entries(answers)) {
      checkSavedEntryMode(entry, `answers.${cid}`);
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        for (const k of Object.keys(entry)) {
          if (!BLIND_ANSWER_ENTRY_KEYS.has(k)) throw forbiddenKey(`answers.${cid}.${k}`);
        }
      }
      const hit = findForbiddenKeyInSavedAnswer(entry, `answers.${cid}`, data);
      if (hit) throw forbiddenKey(hit);
    }
  }
  if (rec.saved_answers !== undefined && rec.saved_answers !== null) {
    if (Array.isArray(rec.saved_answers)) {
      for (let i = 0; i < rec.saved_answers.length; i++) {
        checkSavedEntryMode(rec.saved_answers[i], `saved_answers[${i}]`);
        const hit = findForbiddenKeyInSavedAnswer(rec.saved_answers[i], `saved_answers[${i}]`, data);
        if (hit) throw forbiddenKey(hit);
      }
    } else {
      if (isRecordValue(rec.saved_answers)) {
        for (const [k, entry] of Object.entries(rec.saved_answers)) {
          checkSavedEntryMode(entry, `saved_answers.${k}`);
        }
      }
      const hit = findForbiddenKeyRecursive(rec.saved_answers, "saved_answers", data);
      if (hit) throw forbiddenKey(hit);
    }
  }
  for (const [k, v] of Object.entries(rec)) {
    if (k === "items") continue;
    if (nameHit(BLIND_IDENTITY_NAMES, rec, k, data)) throw forbiddenKey(k);
    const identity = findKeyRecursive(v, k, BLIND_IDENTITY_NAMES, data);
    if (identity) throw forbiddenKey(identity);
  }
  for (const [k, v] of Object.entries(rec)) {
    if (k === "items" || k === "sheet_items" || k === "answers" || k === "saved_answers") continue;
    if (nameHit(FORBIDDEN_NAMES, rec, k, data)) throw forbiddenKey(k);
    const hit = findForbiddenKeyRecursive(v, k, data);
    if (hit) throw forbiddenKey(hit);
  }

  return {
    ...(typeof rec.schema_version === "string" ? { schema_version: rec.schema_version } : {}),
    ...(typeof rec.packet_v === "number" ? { packet_v: rec.packet_v as 1 | 2 } : {}),
    packet_id: String(rec.packet_id ?? ""),
    ...(typeof rec.title === "string" ? { title: rec.title } : {}),
    created_at: String(rec.created_at ?? ""),
    epistemic_mode: "blind",
    read_only: Boolean(rec.read_only),
    origin: rec.origin as RulingPacket["origin"],
    items: projectedItems,
    sheet_only: Array.isArray(rec.sheet_only) ? (rec.sheet_only as string[]) : [],
    sheet_items: projectedSheetItems,
    ...(typeof rec.total_open_count === "number"
      ? { total_open_count: rec.total_open_count }
      : {}),
    ...(typeof rec.remaining_count === "number" ? { remaining_count: rec.remaining_count } : {}),
    ...(rec.answers && typeof rec.answers === "object"
      ? { answers: rec.answers as Record<string, SavedAnswerEntry> }
      : {}),
    ...(rec.revs && typeof rec.revs === "object"
      ? { revs: rec.revs as Record<string, number> }
      : {}),
  };
}

export function getBlindItemId(item: BlindRulingItem): string {
  return item.client_id;
}

export function getBlindAnswerStatus(
  item: BlindRulingItem,
  answers: Record<string, SavedAnswerEntry>,
  localSkipped: ReadonlySet<string>,
): AnswerStatus {
  const id = item.client_id;
  if (localSkipped.has(id)) return "skipped";
  const saved = answers[id];
  if (saved) {
    return isSavedSkip(saved) || saved.ruling_id?.startsWith("skip_") ? "skipped" : "ruled";
  }
  return item.answer_status ?? "unruled";
}

export function getBlindDeck(item: BlindRulingItem): string {
  if (item.facets?.deck) return item.facets.deck;
  const ctx = item.show.context ?? "";
  const m = ctx.match(/Deck:\s*([^.\n]+)/i);
  return m ? m[1]!.trim() : "";
}

export function getBlindSurface(item: BlindRulingItem): string {
  if (item.facets?.surface) return item.facets.surface;
  if (item.show.surface) return item.show.surface;
  const ctx = item.show.context ?? "";
  const m = ctx.match(/Surface:\s*([^.\n]+)/i);
  return m ? m[1]!.trim() : "";
}

/**
 * Filter Blind items strictly by neutral facets (`deck`, `surface`, `adapter`, `answer_status`)
 * and keyword search over `show.text` and `show.context` ONLY.
 * Refuses any non-blind filter key (Negative Control #1).
 */
export function filterBlindItems(
  items: readonly BlindRulingItem[],
  query: BlindFilterQuery,
  answers: Record<string, SavedAnswerEntry> = {},
  localSkipped: ReadonlySet<string> = new Set(),
): BlindRulingItem[] {
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== "" && !BLIND_ALLOWED_FILTER_KEYS.has(k)) {
      throw new BlindIsolationError(
        "forbidden_blind_filter",
        `Blind Mode refuses non-neutral filter facet: ${k}`,
      );
    }
  }

  const deckFilter = (query.deck ?? "").trim();
  const surfaceFilter = (query.surface ?? "").trim();
  const adapterFilter = (query.adapter ?? "").trim();
  const statusFilter = query.answer_status ?? "";
  const needle = (query.search ?? "").trim().toLowerCase();

  return items.filter((item) => {
    if (deckFilter && getBlindDeck(item) !== deckFilter) return false;
    if (surfaceFilter && getBlindSurface(item) !== surfaceFilter) return false;
    if (adapterFilter && item.adapter !== adapterFilter) return false;
    if (statusFilter && getBlindAnswerStatus(item, answers, localSkipped) !== statusFilter) {
      return false;
    }
    if (needle) {
      const text = (item.show.text ?? "").toLowerCase();
      const context = (item.show.context ?? "").toLowerCase();
      if (!text.includes(needle) && !context.includes(needle)) return false;
    }
    return true;
  });
}

export function collectBlindFacetOptions(items: readonly BlindRulingItem[]): {
  decks: string[];
  surfaces: string[];
  adapters: string[];
} {
  const decks = new Set<string>();
  const surfaces = new Set<string>();
  const adapters = new Set<string>();
  for (const item of items) {
    const d = getBlindDeck(item);
    if (d) decks.add(d);
    const s = getBlindSurface(item);
    if (s) surfaces.add(s);
    if (item.adapter) adapters.add(item.adapter);
  }
  return {
    decks: [...decks].sort(),
    surfaces: [...surfaces].sort(),
    adapters: [...adapters].sort(),
  };
}
