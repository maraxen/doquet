import { BLIND_IDENTITY_KEYS, FORBIDDEN_SHOW_KEYS } from "../blind-filter";
import { isBinding, isCall } from "./a2ui/resolve";
import type { LoadError, PacketV2 } from "./types";

const BLIND_FACET_KEYS: ReadonlySet<string> = new Set(["deck", "surface", "adapter", "feature"]);
const BLIND_CALLS: ReadonlySet<string> = new Set(["agreesWithSuggestion", "isRuledAs"]);
const BLIND_DATA_ROOTS: ReadonlySet<string> = new Set(["item", "agent"]);
const BLIND_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set(["seed", "client_id_map", "packet_salt"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function leak(path: string, message: string): LoadError {
  return { code: "blind_leak", path, message };
}

/** NFKC then lowercase, used for every v2 blind key comparison. */
function foldKey(key: string): string {
  return key.normalize("NFKC").toLowerCase();
}

function scanKeys(
  value: unknown,
  path: string,
  keys: ReadonlySet<string>,
  label: string,
  errors: LoadError[],
): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanKeys(value[i], `${path}[${i}]`, keys, label, errors);
    }
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, nested] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (keys.has(foldKey(key))) {
      errors.push(leak(childPath, `Blind packet refuses ${label} key "${key}" at ${childPath}`));
    }
    scanKeys(nested, childPath, keys, label, errors);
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

function checkFacets(facets: unknown, itemPath: string, errors: LoadError[]): void {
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
  scanKeys(facets, `${itemPath}.facets`, FORBIDDEN_SHOW_KEYS, "forbidden", errors);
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

function checkItem(item: unknown, index: number, errors: LoadError[]): void {
  if (!isRecord(item)) return;
  const itemPath = `$.items[${index}]`;
  checkDataRoots(item.data, itemPath, errors);
  checkAgent(item.data, itemPath, errors);
  if (isRecord(item.data)) {
    scanKeys(item.data.item, `${itemPath}.data.item`, FORBIDDEN_SHOW_KEYS, "forbidden", errors);
  }
  checkFacets(item.facets, itemPath, errors);
  scanKeys(item, itemPath, BLIND_IDENTITY_KEYS, "identity", errors);
  checkCard(item.card, itemPath, errors);
}

function checkTopLevel(packet: Record<string, unknown>, errors: LoadError[]): void {
  for (const key of Object.keys(packet)) {
    if (BLIND_TOP_LEVEL_KEYS.has(foldKey(key))) {
      errors.push(leak(`$.${key}`, `Blind packet refuses top-level key "${key}" at $.${key}`));
    }
  }
}

/**
 * Finds blind-isolation leaks in a v2 packet. Callers decide whether the
 * packet is in blind mode; this walk always reports what it finds.
 */
export function findBlindLeaks(packet: PacketV2): LoadError[] {
  const errors: LoadError[] = [];
  if (!isRecord(packet)) return errors;
  checkTopLevel(packet, errors);
  if (!Array.isArray(packet.items)) return errors;
  for (let i = 0; i < packet.items.length; i++) {
    checkItem(packet.items[i], i, errors);
  }
  return errors;
}
