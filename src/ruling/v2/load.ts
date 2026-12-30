import { isCall } from "./a2ui/resolve";
import { findBlindLeaks } from "./blind";
import { CATALOG_ID, rulingCatalog, validateProps } from "./catalog";
import type { A2uiComponent, LoadError, PacketV2 } from "./types";

export const OLD_PACKET_REFUSAL =
  "ruling.v1 packets are no longer supported; doquet 0.3.x is the last release that reads them. See https://github.com/maraxen/doquet#moving-from-rulingv1";

/** Old means schema_version == "ruling.v1", or no schema and an items list. */
export function isOldPacket(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  if (raw.schema_version === "ruling.v1") return true;
  if (!("schema" in raw) || raw.schema === undefined || raw.schema === "" || raw.schema === null) {
    return Array.isArray(raw.items);
  }
  return false;
}

/**
 * The internal packet `channelPacketFromV2` builds for the channels: no schema,
 * and every item is a preview stub with empty `show` and `client_id === item_id`.
 * Only the channel constructor's initial packet may use this shape.
 */
export function isChannelAdapterPacket(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  if ("schema" in raw && raw.schema !== undefined && raw.schema !== "") return false;
  if (typeof raw.schema_version === "string" && raw.schema_version !== "") return false;
  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    return Array.isArray(raw.items);
  }
  return raw.items.every((item) => {
    if (!isRecord(item)) return false;
    if (typeof item.item_id !== "string" || item.item_id === "") return false;
    if (item.client_id !== item.item_id) return false;
    if (!isRecord(item.answer) || item.answer.kind !== "preview") return false;
    if (!isRecord(item.show) || Object.keys(item.show).length !== 0) return false;
    return true;
  });
}

export { CATALOG_ID };

export const MAX_PACKET_ITEMS = 10_000;
export const MAX_CARD_NODES_PER_ITEM = 1_000;

const ALLOWED_ACTIONS = new Set(["rule", "open", "copy"]);
const RESERVED_NODE_PROPS = ["surface", "ancestors", "actionsLocked"] as const;
const RULING_KINDS = new Set(["choice", "tags", "conflict", "ack", "approve", "preview"]);
const NOTE_VALUES = new Set(["none", "optional", "required"]);
const VIEW_TYPES = new Set(["stack", "list", "board"]);
const EPISTEMIC_MODES = new Set(["blind", "triage"]);
const FEEDBACK_KINDS = new Set(["general", "algedonic"]);
const BATCH_KINDS = new Set(["promote_relayed", "ack", "classify"]);
const SAFE_URL_BASE = "https://doquet.invalid/";
const SAFE_URL_ORIGIN = "https://doquet.invalid";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function error(code: LoadError["code"], path: string, message: string): LoadError {
  return { code, path, message };
}

function schemaLabel(raw: unknown): string {
  if (!isRecord(raw)) return typeof raw;
  if (!("schema" in raw)) return "missing";
  return String(raw.schema);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isBindingOrCall(value: unknown): boolean {
  return isRecord(value) && ("@path" in value || "@call" in value);
}

function itemIdOf(item: Record<string, unknown>): string {
  return typeof item.item_id === "string" && item.item_id !== "" ? item.item_id : String(item.item_id);
}

function rulingError(path: string, itemId: string, field: string, detail: string): LoadError {
  return error("bad_ruling", path, `Item "${itemId}" ruling ${field} ${detail}`);
}

/**
 * Returns whether `url` is safe to open. Strips C0 controls and spaces from the
 * ends, removes tab/LF/CR anywhere, rejects protocol-relative and mixed-slash
 * prefixes, then accepts only http(s) URLs or same-origin relatives of the
 * dummy base `https://doquet.invalid/`.
 */
export function isSafeUrl(url: string): boolean {
  let start = 0;
  let end = url.length;
  while (start < end && url.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && url.charCodeAt(end - 1) <= 0x20) end -= 1;
  const cleaned = url.slice(start, end).replace(/[\t\n\r]/g, "");
  if (
    cleaned.startsWith("//") ||
    cleaned.startsWith("\\\\") ||
    cleaned.startsWith("/\\") ||
    cleaned.startsWith("\\/")
  ) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(cleaned, SAFE_URL_BASE);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  const hasScheme = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(cleaned);
  if (hasScheme) {
    return /^https?:\/\//i.test(cleaned);
  }
  return parsed.origin === SAFE_URL_ORIGIN;
}

function actionEventName(action: unknown): string | undefined {
  if (typeof action === "string") return action;
  if (!isRecord(action)) return undefined;
  if (isRecord(action.event) && typeof action.event.name === "string") {
    return action.event.name;
  }
  if (typeof action.name === "string") return action.name;
  return undefined;
}

function childIdsOf(component: Record<string, unknown>): Array<{ id: string; prop: string }> {
  const refs: Array<{ id: string; prop: string }> = [];
  if (typeof component.child === "string") {
    refs.push({ id: component.child, prop: "child" });
  }
  const children = component.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      if (typeof child === "string") refs.push({ id: child, prop: "children" });
    }
  } else if (isRecord(children) && typeof children.componentId === "string") {
    refs.push({ id: children.componentId, prop: "children" });
  }
  return refs;
}

function checkTree(card: unknown[], itemPath: string, errors: LoadError[]): void {
  const seen = new Map<string, number>();
  const nodes: Array<{ index: number; id: string; component: Record<string, unknown> }> = [];

  for (let i = 0; i < card.length; i++) {
    const entry = card[i];
    const path = `${itemPath}.card[${i}]`;
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.component !== "string") {
      errors.push(
        error("missing_root", path, `Card component at ${path} must have string id and component`),
      );
      continue;
    }
    const previous = seen.get(entry.id);
    if (previous !== undefined) {
      errors.push(
        error(
          "duplicate_id",
          path,
          `Duplicate component id "${entry.id}" at ${path} (also at ${itemPath}.card[${previous}])`,
        ),
      );
    } else {
      seen.set(entry.id, i);
    }
    nodes.push({ index: i, id: entry.id, component: entry });
  }

  if (!seen.has("root")) {
    errors.push(
      error("missing_root", `${itemPath}.card`, `Card tree is missing required root id "root"`),
    );
  }

  const ids = new Set(seen.keys());
  const adjacency = new Map<string, string[]>();
  const childRefs = new Map<string, number>();
  for (const node of nodes) {
    const refs = childIdsOf(node.component);
    const next: string[] = [];
    for (const ref of refs) {
      const count = (childRefs.get(ref.id) ?? 0) + 1;
      childRefs.set(ref.id, count);
      if (count > 1) {
        errors.push(
          error(
            "shared_child",
            `${itemPath}.card[${node.index}].${ref.prop}`,
            `Component id "${ref.id}" is referenced as a child more than once`,
          ),
        );
      }
      if (!ids.has(ref.id)) {
        errors.push(
          error(
            "dangling_child",
            `${itemPath}.card[${node.index}].${ref.prop}`,
            `Component "${node.id}" ${ref.prop} references missing id "${ref.id}"`,
          ),
        );
      } else {
        next.push(ref.id);
      }
    }
    const existing = adjacency.get(node.id) ?? [];
    adjacency.set(node.id, existing.concat(next));
  }

  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const id of ids) color.set(id, WHITE);

  const visit = (id: string): void => {
    color.set(id, GRAY);
    for (const child of adjacency.get(id) ?? []) {
      const state = color.get(child) ?? WHITE;
      if (state === GRAY) {
        errors.push(
          error(
            "cycle",
            `${itemPath}.card`,
            `Card tree has a cycle involving component id "${child}"`,
          ),
        );
        continue;
      }
      if (state === WHITE) visit(child);
    }
    color.set(id, BLACK);
  };

  if (ids.has("root")) visit("root");
  for (const id of ids) {
    if ((color.get(id) ?? WHITE) === WHITE) visit(id);
  }
}

function checkReservedProps(card: unknown[], itemPath: string, errors: LoadError[]): void {
  for (let i = 0; i < card.length; i++) {
    const entry = card[i];
    if (!isRecord(entry)) continue;
    for (const name of RESERVED_NODE_PROPS) {
      if (!Object.prototype.hasOwnProperty.call(entry, name)) continue;
      errors.push(
        error(
          "reserved_prop",
          `${itemPath}.card[${i}].${name}`,
          `Card node "${String(entry.id ?? i)}" carries reserved prop "${name}"`,
        ),
      );
    }
  }
}

function checkActionsAndUrls(
  card: unknown[],
  itemPath: string,
  errors: LoadError[],
): void {
  for (let i = 0; i < card.length; i++) {
    const entry = card[i];
    if (!isRecord(entry)) continue;
    const path = `${itemPath}.card[${i}]`;
    if ("action" in entry) {
      const name = actionEventName(entry.action);
      if (name === undefined || !ALLOWED_ACTIONS.has(name)) {
        const shown = name ?? String(entry.action);
        errors.push(
          error(
            "unknown_action",
            `${path}.action`,
            `Unknown action "${shown}" on component "${String(entry.id ?? i)}"`,
          ),
        );
      }
    }
    if (entry.component === "OpenLink") {
      const id = String(entry.id ?? i);
      if (!("url" in entry) || entry.url === undefined) {
        errors.push(error("bad_url", `${path}.url`, `OpenLink ${id} has no url`));
      } else if (typeof entry.url === "string") {
        if (!isSafeUrl(entry.url)) {
          errors.push(
            error(
              "bad_url",
              `${path}.url`,
              `OpenLink url "${entry.url}" is not a safe http(s) or relative URL`,
            ),
          );
        }
      } else if (!isBindingOrCall(entry.url)) {
        errors.push(
          error(
            "bad_url",
            `${path}.url`,
            `OpenLink ${id} url ${JSON.stringify(entry.url)} is not a string or a binding`,
          ),
        );
      }
    }
  }
}

function checkChoiceCollisions(
  ruling: unknown,
  itemPath: string,
  itemId: string,
  errors: LoadError[],
): void {
  if (!isRecord(ruling) || ruling.kind !== "choice" || !Array.isArray(ruling.choices)) return;
  const keys = new Map<string, number>();
  const swipes = new Map<string, number>();
  for (let i = 0; i < ruling.choices.length; i++) {
    const choice = ruling.choices[i];
    if (!isRecord(choice)) continue;
    if (typeof choice.key === "string" && choice.key !== "") {
      const previous = keys.get(choice.key);
      if (previous !== undefined) {
        errors.push(
          error(
            "key_collision",
            `${itemPath}.ruling.choices[${i}].key`,
            `Item "${itemId}" choice key "${choice.key}" is used more than once`,
          ),
        );
      } else {
        keys.set(choice.key, i);
      }
    }
    if (choice.swipe === "left" || choice.swipe === "right") {
      const previous = swipes.get(choice.swipe);
      if (previous !== undefined) {
        errors.push(
          error(
            "swipe_collision",
            `${itemPath}.ruling.choices[${i}].swipe`,
            `Item "${itemId}" swipe direction "${choice.swipe}" is used more than once`,
          ),
        );
      } else {
        swipes.set(choice.swipe, i);
      }
    }
  }
}

function checkOptionalStringArray(
  ruling: Record<string, unknown>,
  field: string,
  path: string,
  itemId: string,
  errors: LoadError[],
): void {
  if (ruling[field] === undefined) return;
  if (!isStringArray(ruling[field])) {
    errors.push(rulingError(`${path}.${field}`, itemId, field, "must be a string array"));
  }
}

function checkOptionalBoolean(
  ruling: Record<string, unknown>,
  field: string,
  path: string,
  itemId: string,
  errors: LoadError[],
): void {
  if (ruling[field] === undefined) return;
  if (typeof ruling[field] !== "boolean") {
    errors.push(rulingError(`${path}.${field}`, itemId, field, "must be a boolean"));
  }
}

function ownActionValues(ruling: Record<string, unknown>): string[] {
  if (ruling.kind === "choice" && Array.isArray(ruling.choices)) {
    const values: string[] = [];
    for (const choice of ruling.choices) {
      if (isRecord(choice) && typeof choice.value === "string") values.push(choice.value);
    }
    return values;
  }
  if (ruling.kind === "ack") {
    return isStringArray(ruling.actions) && ruling.actions.length > 0 ? ruling.actions : ["ack"];
  }
  if (ruling.kind === "approve") {
    return isStringArray(ruling.actions) && ruling.actions.length > 0
      ? ruling.actions
      : ["approve", "dismiss"];
  }
  return [];
}

function checkNoteRequiredFor(
  ruling: Record<string, unknown>,
  path: string,
  itemId: string,
  errors: LoadError[],
): void {
  if (ruling.note_required_for === undefined) return;
  if (ruling.kind === "tags" || ruling.kind === "conflict" || ruling.kind === "preview") {
    errors.push(
      rulingError(
        `${path}.note_required_for`,
        itemId,
        "note_required_for",
        "note_required_for is only allowed on ack, approve and choice",
      ),
    );
    return;
  }
  if (!Array.isArray(ruling.note_required_for) || !ruling.note_required_for.every((entry) => typeof entry === "string")) {
    errors.push(
      rulingError(
        `${path}.note_required_for`,
        itemId,
        "note_required_for",
        "must be an array of strings",
      ),
    );
    return;
  }
  if (ruling.note === "none" && ruling.note_required_for.length > 0) {
    errors.push(
      rulingError(
        `${path}.note_required_for`,
        itemId,
        "note_required_for",
        'note "none" cannot be combined with a non-empty note_required_for',
      ),
    );
  }
  const allowed = new Set(ownActionValues(ruling));
  for (const value of ruling.note_required_for) {
    if (!allowed.has(value)) {
      errors.push(
        rulingError(
          `${path}.note_required_for`,
          itemId,
          "note_required_for",
          `"${value}" is not one of this ruling's actions`,
        ),
      );
    }
  }
}

const REQUIRED_FIELDS = new Set(["quote", "reviewed", "candidate"]);

/** Orders strings by code point, as Python's sorted() does. */
function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left, (char) => char.codePointAt(0)!);
  const b = Array.from(right, (char) => char.codePointAt(0)!);
  const shared = Math.min(a.length, b.length);
  for (let index = 0; index < shared; index += 1) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return a.length - b.length;
}

function checkFieldsRequiredFor(
  ruling: Record<string, unknown>,
  path: string,
  itemId: string,
  errors: LoadError[],
): void {
  if (ruling.fields_required_for === undefined) return;
  const refuse = (detail: string): void => {
    errors.push(rulingError(`${path}.fields_required_for`, itemId, "fields_required_for", detail));
  };
  if (ruling.kind !== "ack" && ruling.kind !== "approve") {
    refuse("fields_required_for is only allowed on ack and approve");
    return;
  }
  const listed = ruling.fields_required_for;
  if (!isRecord(listed) || !Object.values(listed).every(isStringArray)) {
    refuse("must be an object of string arrays");
    return;
  }
  const allowed = new Set(ownActionValues(ruling));
  const entries = Object.entries(listed).sort(([left], [right]) => compareCodePoints(left, right));
  for (const [action, fields] of entries) {
    if (!allowed.has(action)) refuse(`"${action}" is not one of this ruling's actions`);
    for (const field of fields as string[]) {
      if (!REQUIRED_FIELDS.has(field)) {
        refuse(`"${field}" is not quote, reviewed or candidate`);
      } else if (ruling.kind === "ack" && field !== "quote") {
        refuse(`"${field}" is not allowed on ack, which may list only quote`);
      }
    }
  }
}

function checkConflictCandidates(
  ruling: Record<string, unknown>,
  path: string,
  itemId: string,
  errors: LoadError[],
): void {
  if (ruling.candidates === undefined) return;
  if (!Array.isArray(ruling.candidates)) {
    errors.push(
      rulingError(`${path}.candidates`, itemId, "candidates", "must be an array of candidate objects"),
    );
    return;
  }
  const seenIds = new Set<string>();
  for (let i = 0; i < ruling.candidates.length; i++) {
    const candidate = ruling.candidates[i];
    const candidatePath = `${path}.candidates[${i}]`;
    if (!isRecord(candidate) || typeof candidate.ruling_id !== "string" || candidate.ruling_id === "") {
      errors.push(
        rulingError(candidatePath, itemId, "ruling_id", `candidate at ${candidatePath} must have a non-empty string ruling_id`),
      );
    } else if (seenIds.has(candidate.ruling_id)) {
      errors.push(
        rulingError(
          candidatePath,
          itemId,
          "ruling_id",
          `candidate at ${candidatePath} repeats ruling_id "${candidate.ruling_id}"`,
        ),
      );
    } else {
      seenIds.add(candidate.ruling_id);
    }
    if (!isRecord(candidate) || !isRecord(candidate.verdicts)) {
      errors.push(
        rulingError(candidatePath, itemId, "verdicts", `candidate at ${candidatePath} must have object verdicts`),
      );
      continue;
    }
    if (Object.values(candidate.verdicts).some((severity) => typeof severity !== "string")) {
      errors.push(
        rulingError(
          `${candidatePath}.verdicts`,
          itemId,
          "verdicts",
          `candidate verdicts at ${candidatePath} must map strings to strings`,
        ),
      );
    }
    if (
      isRecord(candidate) &&
      candidate.rewrite !== undefined &&
      candidate.rewrite !== null &&
      typeof candidate.rewrite !== "string"
    ) {
      errors.push(
        rulingError(
          `${candidatePath}.rewrite`,
          itemId,
          "rewrite",
          `candidate rewrite at ${candidatePath} must be a string or null`,
        ),
      );
    }
    if (
      isRecord(candidate) &&
      candidate.owner_rewrite !== undefined &&
      candidate.owner_rewrite !== null &&
      typeof candidate.owner_rewrite !== "string"
    ) {
      errors.push(
        rulingError(
          `${candidatePath}.owner_rewrite`,
          itemId,
          "owner_rewrite",
          `candidate owner_rewrite at ${candidatePath} must be a string or null`,
        ),
      );
    }
    if (isRecord(candidate) && candidate.made_at !== undefined && typeof candidate.made_at !== "string") {
      errors.push(
        rulingError(
          `${candidatePath}.made_at`,
          itemId,
          "made_at",
          `candidate made_at at ${candidatePath} must be a string`,
        ),
      );
    }
  }
}

function checkRulingShape(ruling: unknown, path: string, itemId: string, errors: LoadError[]): void {
  if (!isRecord(ruling) || typeof ruling.kind !== "string" || !RULING_KINDS.has(ruling.kind)) {
    const kind = isRecord(ruling) ? String(ruling.kind) : typeof ruling;
    errors.push(rulingError(path, itemId, "kind", `"${kind}" is not a v2 ruling kind`));
    return;
  }
  if (ruling.note !== undefined && (typeof ruling.note !== "string" || !NOTE_VALUES.has(ruling.note))) {
    errors.push(
      rulingError(`${path}.note`, itemId, "note", `"${String(ruling.note)}" is not none, optional or required`),
    );
  }
  checkNoteRequiredFor(ruling, path, itemId, errors);
  checkFieldsRequiredFor(ruling, path, itemId, errors);
  if (ruling.kind === "choice") {
    if (!Array.isArray(ruling.choices) || ruling.choices.length === 0) {
      errors.push(rulingError(`${path}.choices`, itemId, "choices", "must be a non-empty array"));
      return;
    }
    const values = new Map<string, number>();
    for (let i = 0; i < ruling.choices.length; i++) {
      const choice = ruling.choices[i];
      const choicePath = `${path}.choices[${i}]`;
      if (!isRecord(choice) || typeof choice.value !== "string" || typeof choice.label !== "string") {
        errors.push(
          rulingError(choicePath, itemId, "choices", `choice at ${choicePath} must have string value and label`),
        );
        continue;
      }
      if ("key" in choice && choice.key !== undefined) {
        if (typeof choice.key !== "string" || choice.key === "") {
          errors.push(
            rulingError(`${choicePath}.key`, itemId, "key", "must be a non-empty string"),
          );
        }
      }
      if ("swipe" in choice && choice.swipe !== undefined) {
        if (choice.swipe !== "left" && choice.swipe !== "right") {
          errors.push(
            rulingError(`${choicePath}.swipe`, itemId, "swipe", `must be "left" or "right"`),
          );
        }
      }
      if ("detail" in choice && choice.detail !== undefined) {
        if (typeof choice.detail !== "string" || choice.detail.trim() === "") {
          errors.push(rulingError(`${choicePath}.detail`, itemId, "detail", "must be a non-blank string"));
        }
      }
      const previous = values.get(choice.value);
      if (previous !== undefined) {
        errors.push(
          rulingError(
            `${choicePath}.value`,
            itemId,
            "value",
            `"${choice.value}" is used more than once`,
          ),
        );
      } else {
        values.set(choice.value, i);
      }
    }
    return;
  }
  if (ruling.kind === "tags") {
    if (!isStringArray(ruling.tags) || ruling.tags.length === 0) {
      errors.push(rulingError(`${path}.tags`, itemId, "tags", "must be a non-empty string array"));
    }
    if (!isStringArray(ruling.severities) || ruling.severities.length === 0) {
      errors.push(
        rulingError(`${path}.severities`, itemId, "severities", "must be a non-empty string array"),
      );
    }
    return;
  }
  if (ruling.kind === "conflict") {
    checkOptionalStringArray(ruling, "tags", path, itemId, errors);
    checkOptionalStringArray(ruling, "severities", path, itemId, errors);
    checkConflictCandidates(ruling, path, itemId, errors);
    return;
  }
  if (ruling.kind === "ack") {
    checkOptionalStringArray(ruling, "actions", path, itemId, errors);
    if (ruling.feedback_kind !== undefined) {
      if (typeof ruling.feedback_kind !== "string" || !FEEDBACK_KINDS.has(ruling.feedback_kind)) {
        errors.push(
          rulingError(
            `${path}.feedback_kind`,
            itemId,
            "feedback_kind",
            `"${String(ruling.feedback_kind)}" is not general or algedonic`,
          ),
        );
      }
    }
    if (ruling.batch_kind !== undefined) {
      if (typeof ruling.batch_kind !== "string" || !BATCH_KINDS.has(ruling.batch_kind)) {
        errors.push(
          rulingError(
            `${path}.batch_kind`,
            itemId,
            "batch_kind",
            `"${String(ruling.batch_kind)}" is not promote_relayed, ack or classify`,
          ),
        );
      }
    }
    checkOptionalBoolean(ruling, "needs_quote", path, itemId, errors);
    checkOptionalBoolean(ruling, "flow_lock", path, itemId, errors);
    checkOptionalBoolean(ruling, "require_note", path, itemId, errors);
    return;
  }
  if (ruling.kind === "approve") {
    checkOptionalStringArray(ruling, "actions", path, itemId, errors);
    if (ruling.candidates !== undefined) {
      if (!Array.isArray(ruling.candidates)) {
        errors.push(
          rulingError(`${path}.candidates`, itemId, "candidates", "must be an array of objects with string figure_id"),
        );
      } else {
        for (let i = 0; i < ruling.candidates.length; i++) {
          const candidate = ruling.candidates[i];
          if (!isRecord(candidate) || typeof candidate.figure_id !== "string") {
            errors.push(
              rulingError(
                `${path}.candidates[${i}]`,
                itemId,
                "figure_id",
                `candidate at ${path}.candidates[${i}] must have string figure_id`,
              ),
            );
          }
        }
      }
    }
    checkOptionalBoolean(ruling, "allow_dismiss", path, itemId, errors);
    return;
  }
  if (ruling.kind === "preview") {
    if (ruling.command !== undefined && typeof ruling.command !== "string") {
      errors.push(rulingError(`${path}.command`, itemId, "command", "must be a string"));
    }
    checkOptionalBoolean(ruling, "read_only", path, itemId, errors);
  }
}

const CALL_DEFAULTS: Record<string, Record<string, { "@path": string }>> = {
  isRuled: { ruling: { "@path": "/ruling" } },
  isUnruled: { ruling: { "@path": "/ruling" } },
  isSkipped: { ruling: { "@path": "/ruling" } },
  isRuledAs: { ruling: { "@path": "/ruling" } },
  agreesWithSuggestion: {
    ruling: { "@path": "/ruling" },
    suggested: { "@path": "/agent/suggested" },
  },
  isBlind: { mode: { "@path": "/mode" } },
  isTriage: { mode: { "@path": "/mode" } },
  facetEquals: { facets: { "@path": "/facets" } },
};

export const FUNCTION_REQUIRED_ARGS: Record<string, readonly string[]> = {
  and: ["values"],
  or: ["values"],
  not: ["value"],
  isRuledAs: ["value"],
  facetEquals: ["key", "value"],
};

function isBindingOrCallValue(value: unknown): boolean {
  return isRecord(value) && ("@path" in value || "@call" in value);
}

function checkCallShape(name: string, args: Record<string, unknown> | undefined, path: string, errors: LoadError[]): void {
  const rawArgs = args ?? {};
  if (name === "and" || name === "or") {
    const values = rawArgs.values;
    if (!isBindingOrCallValue(values) && (!Array.isArray(values) || values.length < 2)) {
      errors.push(error("bad_props", path, `${name} requires values: array of at least 2`));
    }
    return;
  }
  if (name === "not") {
    if (!Object.prototype.hasOwnProperty.call(rawArgs, "value")) {
      errors.push(error("bad_props", path, `not requires value`));
    }
    return;
  }
  const required = FUNCTION_REQUIRED_ARGS[name];
  if (required === undefined) return;
  const defaults = Object.hasOwn(CALL_DEFAULTS, name) ? CALL_DEFAULTS[name] : undefined;
  for (const arg of required) {
    if (!(arg in rawArgs) && !(defaults !== undefined && arg in defaults)) {
      errors.push(error("bad_props", path, `${name} requires arg "${arg}"`));
    }
  }
}

function walkUnknownFunctions(value: unknown, path: string, errors: LoadError[]): void {
  if (isCall(value)) {
    const name = value["@call"];
    if (!rulingCatalog.functions.has(name)) {
      errors.push(error("unknown_function", path, `Unknown function "${name}"`));
    } else {
      checkCallShape(name, value.args, path, errors);
    }
    if (value.args !== undefined) {
      walkUnknownFunctions(value.args, `${path}.args`, errors);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      walkUnknownFunctions(value[i], `${path}[${i}]`, errors);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [key, nested] of Object.entries(value)) {
      walkUnknownFunctions(nested, `${path}.${key}`, errors);
    }
  }
}

function checkCatalog(card: unknown[], itemPath: string, errors: LoadError[]): void {
  for (let i = 0; i < card.length; i++) {
    const entry = card[i];
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.component !== "string") {
      continue;
    }
    const path = `${itemPath}.card[${i}]`;
    if (!Object.hasOwn(rulingCatalog.components, entry.component)) {
      errors.push(
        error(
          "unknown_component",
          `${path}.component`,
          `Unknown component "${entry.component}"`,
        ),
      );
    } else {
      for (const propError of validateProps(entry as A2uiComponent)) {
        errors.push({
          ...propError,
          path: propError.path === "" ? path : `${path}.${propError.path}`,
        });
      }
    }
    for (const [key, value] of Object.entries(entry)) {
      if (key === "id" || key === "component") continue;
      walkUnknownFunctions(value, `${path}.${key}`, errors);
    }
  }
}

function cloneJson<T>(value: T): T {
  return structuredClone(value);
}

function normalizeValue(value: unknown): unknown {
  if (isCall(value)) {
    const args: Record<string, unknown> = { ...(value.args ?? {}) };
    const defaults = Object.hasOwn(CALL_DEFAULTS, value["@call"])
      ? CALL_DEFAULTS[value["@call"]]
      : undefined;
    if (defaults !== undefined) {
      for (const [key, fallback] of Object.entries(defaults)) {
        if (!(key in args)) args[key] = cloneJson(fallback);
      }
    }
    const normalizedArgs: Record<string, unknown> = {};
    for (const [key, arg] of Object.entries(args)) {
      normalizedArgs[key] = normalizeValue(arg);
    }
    return { "@call": value["@call"], args: normalizedArgs };
  }
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeValue(entry));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      out[key] = normalizeValue(nested);
    }
    return out;
  }
  return value;
}

function normalizePacket(raw: Record<string, unknown>): PacketV2 {
  const packet = cloneJson(raw) as unknown as PacketV2;
  for (const item of packet.items) {
    item.card = item.card.map((component) => {
      const next: A2uiComponent = { id: component.id, component: component.component };
      for (const [key, value] of Object.entries(component)) {
        if (key === "id" || key === "component") continue;
        next[key] = normalizeValue(value);
      }
      if (component.component === "Suggestion" && !("value" in next)) {
        next.value = { "@path": "/agent/suggested" };
      }
      return next;
    });
  }
  return packet;
}

function checkItem(item: unknown, index: number, errors: LoadError[]): void {
  const path = `$.items[${index}]`;
  if (!isRecord(item)) {
    errors.push(error("unsupported_schema", path, `Item at ${path} must be an object`));
    return;
  }
  const itemId = itemIdOf(item);
  if (typeof item.item_id !== "string" || item.item_id === "") {
    errors.push(error("unsupported_schema", `${path}.item_id`, `Item at ${path} is missing item_id`));
  }
  if (typeof item.inputs_sha256 !== "string") {
    errors.push(
      error("unsupported_schema", `${path}.inputs_sha256`, `Item "${itemId}" is missing inputs_sha256`),
    );
  }
  if (item.facets !== undefined) {
    if (!isRecord(item.facets)) {
      errors.push(error("unsupported_schema", `${path}.facets`, `Item "${itemId}" facets must be an object`));
    } else {
      for (const [key, value] of Object.entries(item.facets)) {
        const kind = typeof value;
        if (kind !== "string" && kind !== "number" && kind !== "boolean") {
          errors.push(
            error(
              "unsupported_schema",
              `${path}.facets.${key}`,
              `Facet "${key}" value must be string, number or boolean`,
            ),
          );
        }
      }
    }
  }
  checkRulingShape(item.ruling, `${path}.ruling`, itemId, errors);
  checkChoiceCollisions(item.ruling, path, itemId, errors);

  if (!isRecord(item.data)) {
    errors.push(error("unsupported_schema", `${path}.data`, `Item "${itemId}" data must be an object`));
  } else if (Object.prototype.hasOwnProperty.call(item.data, "ruling")) {
    errors.push(
      error(
        "ruling_in_data",
        `${path}.data.ruling`,
        `Item "${itemId}" data sets reserved key "ruling"`,
      ),
    );
  }

  if (!Array.isArray(item.card)) {
    errors.push(
      error("missing_root", `${path}.card`, `Item "${itemId}" card must be an array with root id "root"`),
    );
    return;
  }
  if (item.card.length > MAX_CARD_NODES_PER_ITEM) {
    errors.push(
      error(
        "too_many_nodes",
        `${path}.card`,
        `Card has ${item.card.length} nodes; at most ${MAX_CARD_NODES_PER_ITEM} are allowed`,
      ),
    );
    return;
  }
  checkTree(item.card, path, errors);
  checkReservedProps(item.card, path, errors);
  checkActionsAndUrls(item.card, path, errors);
  checkCatalog(item.card, path, errors);
}

function validateV2(
  raw: Record<string, unknown>,
): { ok: true; packet: PacketV2 } | { ok: false; errors: LoadError[] } {
  const errors: LoadError[] = [];

  if (typeof raw.a2ui_version !== "string" || raw.a2ui_version !== "1.0") {
    errors.push(
      error(
        "unsupported_a2ui_version",
        "$.a2ui_version",
        `Unsupported a2ui_version "${String(raw.a2ui_version)}"; expected "1.0"`,
      ),
    );
  }

  if (typeof raw.catalog !== "string" || raw.catalog !== CATALOG_ID) {
    errors.push(
      error(
        "unknown_catalog",
        "$.catalog",
        `Unknown catalog "${String(raw.catalog)}"; expected "${CATALOG_ID}"`,
      ),
    );
  }

  if (typeof raw.epistemic_mode !== "string" || !EPISTEMIC_MODES.has(raw.epistemic_mode)) {
    errors.push(
      error(
        "unsupported_schema",
        "$.epistemic_mode",
        `epistemic_mode "${String(raw.epistemic_mode)}" must be "blind" or "triage"`,
      ),
    );
  }

  if (typeof raw.packet_id !== "string" || raw.packet_id === "") {
    errors.push(
      error("missing_packet_id", "$.packet_id", `Packet is missing packet_id`),
    );
  }

  if (raw.views !== undefined) {
    if (!Array.isArray(raw.views)) {
      errors.push(error("unsupported_schema", "$.views", `views must be an array`));
    } else {
      const seenViews = new Map<string, number>();
      for (let i = 0; i < raw.views.length; i++) {
        const view = raw.views[i];
        if (!isRecord(view) || typeof view.id !== "string" || typeof view.type !== "string" || !VIEW_TYPES.has(view.type)) {
          errors.push(
            error(
              "unsupported_schema",
              `$.views[${i}]`,
              `View at $.views[${i}] must have id and type stack, list or board`,
            ),
          );
          continue;
        }
        const previous = seenViews.get(view.id);
        if (previous !== undefined) {
          errors.push(
            error(
              "duplicate_view",
              `$.views[${i}].id`,
              `Duplicate view id "${view.id}" at $.views[${i}] (also at $.views[${previous}])`,
            ),
          );
        } else {
          seenViews.set(view.id, i);
        }
      }
      if (typeof raw.default_view === "string" && raw.default_view !== "") {
        const declared = raw.views.filter((view) => isRecord(view) && typeof view.id === "string");
        const pool =
          declared.length > 0
            ? declared.map((view) => (view as { id: string }).id)
            : ["stack", "list", "board"];
        if (!pool.includes(raw.default_view)) {
          errors.push(
            error(
              "bad_default_view",
              "$.default_view",
              `default_view "${raw.default_view}" names no view`,
            ),
          );
        }
      }
    }
  } else if (typeof raw.default_view === "string" && raw.default_view !== "") {
    if (raw.default_view !== "stack" && raw.default_view !== "list" && raw.default_view !== "board") {
      errors.push(
        error(
          "bad_default_view",
          "$.default_view",
          `default_view "${raw.default_view}" names no view`,
        ),
      );
    }
  }

  if (!Array.isArray(raw.items)) {
    errors.push(error("unsupported_schema", "$.items", `Packet items must be an array`));
  } else {
    if (raw.items.length > MAX_PACKET_ITEMS) {
      errors.push(
        error(
          "too_many_items",
          "$.items",
          `Packet has ${raw.items.length} items; at most ${MAX_PACKET_ITEMS} are allowed`,
        ),
      );
      // Already refused; do not walk the items.
      return { ok: false, errors };
    }
    const seenItems = new Map<string, number>();
    for (let i = 0; i < raw.items.length; i++) {
      checkItem(raw.items[i], i, errors);
      const item = raw.items[i];
      if (!isRecord(item) || typeof item.item_id !== "string" || item.item_id === "") continue;
      const previous = seenItems.get(item.item_id);
      if (previous !== undefined) {
        errors.push(
          error(
            "duplicate_item",
            `$.items[${i}].item_id`,
            `Duplicate item_id "${item.item_id}" at items[${i}] (also at items[${previous}])`,
          ),
        );
      } else {
        seenItems.set(item.item_id, i);
      }
    }
  }

  if (raw.epistemic_mode === "blind") {
    errors.push(...findBlindLeaks(raw as unknown as PacketV2));
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, packet: normalizePacket(raw) };
}

/**
 * When a server reply carries a doquet/2 packet, return that packet with the
 * reply's answers, revs, packet_id and epistemic_mode when those fields are
 * present. Otherwise return `raw`.
 */
export function packetFromReply(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const packet = raw.packet;
  if (!isRecord(packet) || packet.schema !== "doquet/2") return raw;
  const out: Record<string, unknown> = { ...packet };
  if (raw.answers !== undefined) out.answers = raw.answers;
  if (raw.revs !== undefined) out.revs = raw.revs;
  if (raw.packet_id !== undefined) out.packet_id = raw.packet_id;
  if (raw.epistemic_mode !== undefined) out.epistemic_mode = raw.epistemic_mode;
  return out;
}

/**
 * Load a server reply. A reply whose epistemic_mode differs from the embedded
 * doquet/2 packet is refused; otherwise this is loadPacket(packetFromReply(raw)).
 */
export function loadReply(
  raw: unknown,
): { ok: true; packet: PacketV2 } | { ok: false; errors: LoadError[] } {
  if (isRecord(raw) && isRecord(raw.packet) && raw.packet.schema === "doquet/2") {
    const replyMode = raw.epistemic_mode;
    const packetMode = raw.packet.epistemic_mode;
    if (replyMode !== undefined && packetMode !== undefined && replyMode !== packetMode) {
      return {
        ok: false,
        errors: [
          error(
            "unsupported_schema",
            "$.epistemic_mode",
            `epistemic_mode mismatch: reply is "${String(replyMode)}", packet is "${String(packetMode)}"`,
          ),
        ],
      };
    }
  }
  return loadPacket(packetFromReply(raw));
}

/**
 * Loads a ruling packet. Only `schema: "doquet/2"` is accepted.
 */
export function loadPacket(
  raw: unknown,
): { ok: true; packet: PacketV2 } | { ok: false; errors: LoadError[] } {
  if (!isRecord(raw) || raw.schema !== "doquet/2") {
    if (isOldPacket(raw)) {
      return {
        ok: false,
        errors: [error("unsupported_schema", "$.schema", OLD_PACKET_REFUSAL)],
      };
    }
    return {
      ok: false,
      errors: [
        error(
          "unsupported_schema",
          "$.schema",
          `Unsupported schema "${schemaLabel(raw)}"; expected "doquet/2"`,
        ),
      ],
    };
  }

  try {
    const loaded = validateV2(raw);
    if (!loaded.ok) return loaded;
    return { ok: true, packet: loaded.packet };
  } catch (err) {
    if (err instanceof RangeError) {
      return {
        ok: false,
        errors: [error("nesting_too_deep", "$", "nesting too deep")],
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errors: [error("unsupported_schema", "$", `could not load v2 packet: ${msg}`)],
    };
  }
}
