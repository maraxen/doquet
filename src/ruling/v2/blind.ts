import {
  BLIND_IDENTITY_NAMES,
  exactKeyObjects,
  FORBIDDEN_NAMES,
  foldBlindKey,
  nameHit,
  nameSet,
  prefilledAnswerKeys,
} from "../blind-filter";
import type { NameSet } from "../blind-filter";
import { isBinding, isCall } from "./a2ui/resolve";
import type { LoadError, PacketV2 } from "./types";

const BLIND_FACET_KEYS: ReadonlySet<string> = new Set(["deck", "surface", "adapter", "feature"]);
const BLIND_CALLS: ReadonlySet<string> = new Set(["agreesWithSuggestion", "isRuledAs"]);
const BLIND_DATA_ROOTS: ReadonlySet<string> = new Set(["item", "agent"]);
const BLIND_TOP_LEVEL_NAMES: NameSet = nameSet(["seed", "client_id_map", "packet_salt"]);
/** `waivers` follows the loose match: a near miss with content is refused too. */
const WAIVERS_NAME: NameSet = nameSet(["waivers"]);
const REVIEWER_ANSWER_KEYS: ReadonlySet<string> = new Set(["quote", "note"]);
const SHEET_ITEM_KEYS: ReadonlySet<string> = new Set(["item_id", "text"]);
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
const BLIND_SAVED_ANSWER_ENTRY_KEYS: ReadonlySet<string> = new Set([
  ...BLIND_ANSWER_ENTRY_KEYS,
  "item_id",
  "client_id",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function leak(path: string, message: string): LoadError {
  return { code: "blind_leak", path, message };
}

function nestingError(): LoadError {
  return { code: "nesting_too_deep", path: "$", message: "nesting too deep" };
}

/**
 * Every key of every object below `value` that names an entry of `names`. A key of a data object
 * (see exactKeyObjects) is compared exactly; any other key loosely. `data` comes from the packet.
 */
function scanKeys(
  value: unknown,
  path: string,
  names: NameSet,
  label: string,
  data: WeakSet<object>,
  errors: LoadError[],
): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanKeys(value[i], `${path}[${i}]`, names, label, data, errors);
    }
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, nested] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (nameHit(names, value, key, data)) {
      errors.push(leak(childPath, `Blind packet refuses ${label} key "${key}" at ${childPath}`));
    }
    scanKeys(nested, childPath, names, label, data, errors);
  }
}

function scanSavedAnswerForbidden(
  entry: unknown,
  path: string,
  data: WeakSet<object>,
  errors: LoadError[],
): void {
  if (!isRecord(entry)) {
    scanKeys(entry, path, FORBIDDEN_NAMES, "forbidden", data, errors);
    return;
  }
  for (const [key, nested] of Object.entries(entry)) {
    const childPath = `${path}.${key}`;
    if (key === "answer" && isRecord(nested)) {
      for (const [answerKey, answerVal] of Object.entries(nested)) {
        const answerPath = `${childPath}.${answerKey}`;
        // The exception keeps the exact fold: `quo-te` is not `quote` and gets no exception.
        if (REVIEWER_ANSWER_KEYS.has(foldBlindKey(answerKey))) {
          if (answerVal === null || typeof answerVal === "string") continue;
          errors.push(
            leak(answerPath, `Blind packet refuses non-text reviewer key "${answerKey}" at ${answerPath}`),
          );
          scanKeys(answerVal, answerPath, FORBIDDEN_NAMES, "forbidden", data, errors);
          continue;
        }
        if (nameHit(FORBIDDEN_NAMES, nested, answerKey, data)) {
          errors.push(leak(answerPath, `Blind packet refuses forbidden key "${answerKey}" at ${answerPath}`));
        }
        scanKeys(answerVal, answerPath, FORBIDDEN_NAMES, "forbidden", data, errors);
      }
      continue;
    }
    if (nameHit(FORBIDDEN_NAMES, entry, key, data)) {
      errors.push(leak(childPath, `Blind packet refuses forbidden key "${key}" at ${childPath}`));
    }
    scanKeys(nested, childPath, FORBIDDEN_NAMES, "forbidden", data, errors);
  }
}

function isAllowedBlindPath(pointer: string): boolean {
  if (pointer === "/item" || pointer.startsWith("/item/")) return true;
  if (pointer === "/ruling" || pointer.startsWith("/ruling/")) return true;
  if (pointer === "/mode") return true;
  if (pointer === "/facets" || pointer.startsWith("/facets/")) return true;
  return false;
}

function walkCardValue(value: unknown, path: string, errors: LoadError[]): void {
  if (isBinding(value)) {
    const pointer = value["@path"];
    if (!isAllowedBlindPath(pointer)) {
      errors.push(leak(path, `Blind packet refuses binding "${pointer}" at ${path}`));
    }
  }
  if (isCall(value)) {
    const name = value["@call"];
    if (BLIND_CALLS.has(name)) {
      errors.push(leak(path, `Blind packet refuses @call "${name}" at ${path}`));
    }
    if (value.args !== undefined) {
      walkCardValue(value.args, `${path}.args`, errors);
    }
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      walkCardValue(value[i], `${path}[${i}]`, errors);
    }
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, nested] of Object.entries(value)) {
    if (isCall(value) && key === "args") continue;
    if (isBinding(value) && key === "@path") continue;
    walkCardValue(nested, `${path}.${key}`, errors);
  }
}

function checkDataRoots(data: unknown, itemPath: string, errors: LoadError[]): void {
  if (!isRecord(data)) return;
  for (const key of Object.keys(data)) {
    if (!BLIND_DATA_ROOTS.has(key)) {
      errors.push(
        leak(`${itemPath}.data.${key}`, `Blind packet refuses data key "${key}" at ${itemPath}.data.${key}`),
      );
    }
  }
}

function checkAgent(data: unknown, itemPath: string, errors: LoadError[]): void {
  if (!isRecord(data) || !Object.prototype.hasOwnProperty.call(data, "agent")) return;
  const agent = data.agent;
  if (agent === null) return;
  if (isRecord(agent) && Object.keys(agent).length === 0) return;
  errors.push(
    leak(`${itemPath}.data.agent`, `Blind packet refuses non-empty /agent at ${itemPath}.data.agent`),
  );
}

function checkFacets(facets: unknown, itemPath: string, data: WeakSet<object>, errors: LoadError[]): void {
  if (!isRecord(facets)) return;
  for (const key of Object.keys(facets)) {
    if (!BLIND_FACET_KEYS.has(key)) {
      errors.push(
        leak(
          `${itemPath}.facets.${key}`,
          `Blind packet refuses facet key "${key}" at ${itemPath}.facets.${key}`,
        ),
      );
    }
  }
  scanKeys(facets, `${itemPath}.facets`, FORBIDDEN_NAMES, "forbidden", data, errors);
}

function checkCard(card: unknown, itemPath: string, errors: LoadError[]): void {
  if (!Array.isArray(card)) return;
  for (let i = 0; i < card.length; i++) {
    const entry = card[i];
    if (!isRecord(entry)) continue;
    const path = `${itemPath}.card[${i}]`;
    if (entry.component === "Suggestion") {
      errors.push(leak(path, `Blind packet refuses Suggestion component at ${path}`));
    }
    for (const [key, value] of Object.entries(entry)) {
      if (key === "id" || key === "component") continue;
      walkCardValue(value, `${path}.${key}`, errors);
    }
  }
}

function checkItemForbiddenExceptCard(
  item: Record<string, unknown>,
  itemPath: string,
  data: WeakSet<object>,
  errors: LoadError[],
): void {
  for (const [key, nested] of Object.entries(item)) {
    if (key === "card") continue;
    const childPath = `${itemPath}.${key}`;
    if (nameHit(FORBIDDEN_NAMES, item, key, data)) {
      errors.push(leak(childPath, `Blind packet refuses forbidden key "${key}" at ${childPath}`));
    }
    scanKeys(nested, childPath, FORBIDDEN_NAMES, "forbidden", data, errors);
  }
}

/** A ruling may not carry a verdict or rewrite the page would select when it opens. */
function checkPrefilledRuling(ruling: unknown, itemPath: string, errors: LoadError[]): void {
  if (!isRecord(ruling)) return;
  for (const key of prefilledAnswerKeys(ruling)) {
    const path = `${itemPath}.ruling.${key}`;
    errors.push(leak(path, `Blind packet refuses prefilled answer key "${key}" at ${path}`));
  }
}

function checkItem(item: unknown, index: number, data: WeakSet<object>, errors: LoadError[]): void {
  if (!isRecord(item)) return;
  const itemPath = `$.items[${index}]`;
  checkDataRoots(item.data, itemPath, errors);
  checkAgent(item.data, itemPath, errors);
  if (isRecord(item.data)) {
    scanKeys(item.data.item, `${itemPath}.data.item`, FORBIDDEN_NAMES, "forbidden", data, errors);
  }
  checkFacets(item.facets, itemPath, data, errors);
  checkItemForbiddenExceptCard(item, itemPath, data, errors);
  checkPrefilledRuling(item.ruling, itemPath, errors);
  scanKeys(item, itemPath, BLIND_IDENTITY_NAMES, "identity", data, errors);
  checkCard(item.card, itemPath, errors);
}

/**
 * A saved answer's epistemic_mode, when present and not null, must be exactly "blind". The page cannot
 * tell who wrote an entry from another mode, so a blind page refuses it.
 */
function checkEntryMode(entry: Record<string, unknown>, entryPath: string, errors: LoadError[]): void {
  const mode = entry.epistemic_mode;
  if (mode === undefined || mode === null || mode === "blind") return;
  const path = `${entryPath}.epistemic_mode`;
  errors.push(leak(path, `Blind packet refuses epistemic_mode "${String(mode)}" in a saved answer at ${path}`));
}

function checkAnswerEntries(
  answers: unknown,
  path: string,
  allowed: ReadonlySet<string>,
  data: WeakSet<object>,
  errors: LoadError[],
): void {
  if (answers === undefined || answers === null) return;
  scanKeys(answers, path, BLIND_IDENTITY_NAMES, "identity", data, errors);
  if (isRecord(answers)) {
    for (const [cid, entry] of Object.entries(answers)) {
      if (isRecord(entry)) {
        checkEntryMode(entry, `${path}.${cid}`, errors);
        for (const key of Object.keys(entry)) {
          if (!allowed.has(key)) {
            errors.push(
              leak(`${path}.${cid}.${key}`, `Blind packet refuses answer key "${key}" at ${path}.${cid}.${key}`),
            );
          }
        }
      }
      scanSavedAnswerForbidden(entry, `${path}.${cid}`, data, errors);
    }
    return;
  }
  if (Array.isArray(answers)) {
    for (let i = 0; i < answers.length; i++) {
      const entry = answers[i];
      const entryPath = `${path}[${i}]`;
      if (isRecord(entry)) {
        checkEntryMode(entry, entryPath, errors);
        for (const key of Object.keys(entry)) {
          if (!allowed.has(key)) {
            errors.push(
              leak(`${entryPath}.${key}`, `Blind packet refuses answer key "${key}" at ${entryPath}.${key}`),
            );
          }
        }
      }
      scanSavedAnswerForbidden(entry, entryPath, data, errors);
    }
  }
}

function checkWaivers(packet: Record<string, unknown>, data: WeakSet<object>, errors: LoadError[]): void {
  for (const [key, waivers] of Object.entries(packet)) {
    if (!nameHit(WAIVERS_NAME, packet, key, data)) continue;
    if (Array.isArray(waivers) ? waivers.length > 0 : waivers != null) {
      errors.push(leak(`$.${key}`, `Blind packet refuses non-empty waivers key "${key}" at $.${key}`));
    }
  }
}

function checkSheetItems(sheetItems: unknown, data: WeakSet<object>, errors: LoadError[]): void {
  if (sheetItems === undefined || sheetItems === null) return;
  scanKeys(sheetItems, "$.sheet_items", BLIND_IDENTITY_NAMES, "identity", data, errors);
  scanKeys(sheetItems, "$.sheet_items", FORBIDDEN_NAMES, "forbidden", data, errors);
  if (!Array.isArray(sheetItems)) {
    errors.push(leak("$.sheet_items", `Blind packet refuses a non-array sheet_items value at $.sheet_items`));
    return;
  }
  for (let i = 0; i < sheetItems.length; i++) {
    const entry = sheetItems[i];
    const path = `$.sheet_items[${i}]`;
    if (!isRecord(entry)) {
      errors.push(leak(path, `Blind packet refuses a sheet item that is not an object at ${path}`));
      continue;
    }
    if (typeof entry.item_id !== "string" || typeof entry.text !== "string") {
      errors.push(leak(path, `Blind packet refuses a sheet item without string item_id and text at ${path}`));
    }
    for (const key of Object.keys(entry)) {
      if (!SHEET_ITEM_KEYS.has(key)) {
        errors.push(leak(`${path}.${key}`, `Blind packet refuses sheet item key "${key}" at ${path}.${key}`));
      }
    }
  }
}

function checkTopLevel(packet: Record<string, unknown>, data: WeakSet<object>, errors: LoadError[]): void {
  for (const key of Object.keys(packet)) {
    if (nameHit(BLIND_TOP_LEVEL_NAMES, packet, key, data)) {
      errors.push(leak(`$.${key}`, `Blind packet refuses top-level key "${key}" at $.${key}`));
    }
  }
  checkWaivers(packet, data, errors);
  checkAnswerEntries(packet.answers, "answers", BLIND_ANSWER_ENTRY_KEYS, data, errors);
  checkAnswerEntries(packet.saved_answers, "saved_answers", BLIND_SAVED_ANSWER_ENTRY_KEYS, data, errors);
  checkSheetItems(packet.sheet_items, data, errors);
  for (const [key, value] of Object.entries(packet)) {
    if (key === "items") continue;
    if (nameHit(BLIND_IDENTITY_NAMES, packet, key, data)) {
      errors.push(leak(`$.${key}`, `Blind packet refuses identity key "${key}" at $.${key}`));
    }
    scanKeys(value, `$.${key}`, BLIND_IDENTITY_NAMES, "identity", data, errors);
  }
  for (const [key, value] of Object.entries(packet)) {
    if (key === "items" || key === "answers" || key === "saved_answers" || key === "sheet_items") continue;
    if (nameHit(FORBIDDEN_NAMES, packet, key, data)) {
      errors.push(leak(`$.${key}`, `Blind packet refuses forbidden key "${key}" at $.${key}`));
    }
    scanKeys(value, `$.${key}`, FORBIDDEN_NAMES, "forbidden", data, errors);
  }
}

/**
 * Finds blind-isolation leaks in a v2 packet. Callers decide whether the
 * packet is in blind mode; this walk always reports what it finds.
 * The whole packet is scanned: every item key except `card`, every top-level
 * key except `items`, waivers, answers and saved_answers.
 */
export function findBlindLeaks(packet: PacketV2): LoadError[] {
  try {
    const errors: LoadError[] = [];
    if (!isRecord(packet)) return errors;
    const data = exactKeyObjects(packet);
    checkTopLevel(packet, data, errors);
    if (!Array.isArray(packet.items)) return errors;
    for (let i = 0; i < packet.items.length; i++) {
      checkItem(packet.items[i], i, data, errors);
    }
    return errors;
  } catch (err) {
    if (err instanceof RangeError) return [nestingError()];
    throw err;
  }
}
