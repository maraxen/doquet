import type { LoadError, PacketV2 } from "./types";

export const CATALOG_ID = "https://github.com/maraxen/doquet/catalogs/ruling/v1";

const ALLOWED_ACTIONS = new Set(["rule", "open", "copy"]);
const RULING_KINDS = new Set(["choice", "tags", "conflict", "ack", "approve", "preview"]);
const NOTE_VALUES = new Set(["none", "optional", "required"]);
const VIEW_TYPES = new Set(["stack", "list", "board"]);
const EPISTEMIC_MODES = new Set(["blind", "triage"]);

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

function isAllowedUrl(url: string): boolean {
  const trimmed = url.trim();
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (!schemeMatch) return true;
  const scheme = schemeMatch[1]!.toLowerCase();
  return scheme === "http" || scheme === "https";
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
  for (const node of nodes) {
    const refs = childIdsOf(node.component);
    const next: string[] = [];
    for (const ref of refs) {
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
    if (entry.component === "OpenLink" && typeof entry.url === "string" && !isAllowedUrl(entry.url)) {
      errors.push(
        error(
          "bad_url",
          `${path}.url`,
          `OpenLink url "${entry.url}" is not https:, http: or a relative URL`,
        ),
      );
    }
  }
}

function checkChoiceCollisions(ruling: unknown, itemPath: string, errors: LoadError[]): void {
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
            `Choice key "${choice.key}" is used more than once`,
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
            `Swipe direction "${choice.swipe}" is used more than once`,
          ),
        );
      } else {
        swipes.set(choice.swipe, i);
      }
    }
  }
}

function checkRulingShape(ruling: unknown, path: string, errors: LoadError[]): void {
  if (!isRecord(ruling) || typeof ruling.kind !== "string" || !RULING_KINDS.has(ruling.kind)) {
    const kind = isRecord(ruling) ? String(ruling.kind) : typeof ruling;
    errors.push(error("unsupported_schema", path, `Ruling kind "${kind}" is not a v2 ruling kind`));
    return;
  }
  if (ruling.note !== undefined && (typeof ruling.note !== "string" || !NOTE_VALUES.has(ruling.note))) {
    errors.push(
      error("unsupported_schema", `${path}.note`, `Ruling note "${String(ruling.note)}" is not none, optional or required`),
    );
  }
  if (ruling.kind === "choice") {
    if (!Array.isArray(ruling.choices)) {
      errors.push(error("unsupported_schema", `${path}.choices`, `Choice ruling is missing choices`));
      return;
    }
    for (let i = 0; i < ruling.choices.length; i++) {
      const choice = ruling.choices[i];
      if (!isRecord(choice) || typeof choice.value !== "string" || typeof choice.label !== "string") {
        errors.push(
          error(
            "unsupported_schema",
            `${path}.choices[${i}]`,
            `Choice at ${path}.choices[${i}] must have string value and label`,
          ),
        );
      }
    }
  }
}

function checkItem(item: unknown, index: number, errors: LoadError[]): void {
  const path = `$.items[${index}]`;
  if (!isRecord(item)) {
    errors.push(error("unsupported_schema", path, `Item at ${path} must be an object`));
    return;
  }
  if (typeof item.item_id !== "string" || item.item_id === "") {
    errors.push(error("unsupported_schema", `${path}.item_id`, `Item at ${path} is missing item_id`));
  }
  if (typeof item.inputs_sha256 !== "string") {
    errors.push(
      error("unsupported_schema", `${path}.inputs_sha256`, `Item "${String(item.item_id)}" is missing inputs_sha256`),
    );
  }
  if (item.facets !== undefined) {
    if (!isRecord(item.facets)) {
      errors.push(error("unsupported_schema", `${path}.facets`, `Item "${String(item.item_id)}" facets must be an object`));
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
  checkRulingShape(item.ruling, `${path}.ruling`, errors);
  checkChoiceCollisions(item.ruling, path, errors);

  if (!isRecord(item.data)) {
    errors.push(error("unsupported_schema", `${path}.data`, `Item "${String(item.item_id)}" data must be an object`));
  } else if (Object.prototype.hasOwnProperty.call(item.data, "ruling")) {
    errors.push(
      error(
        "ruling_in_data",
        `${path}.data.ruling`,
        `Item "${String(item.item_id)}" data sets reserved key "ruling"`,
      ),
    );
  }

  if (!Array.isArray(item.card)) {
    errors.push(
      error("missing_root", `${path}.card`, `Item "${String(item.item_id)}" card must be an array with root id "root"`),
    );
    return;
  }
  checkTree(item.card, path, errors);
  checkActionsAndUrls(item.card, path, errors);
}

function asPacketV2(raw: Record<string, unknown>): PacketV2 {
  return raw as unknown as PacketV2;
}

/**
 * Loads a ruling packet. v2 packets (`schema: "doquet/2"`) are validated in
 * place. Any other input is refused until the v1 translator lands.
 */
export function loadPacket(
  raw: unknown,
): { ok: true; packet: PacketV2; translated: boolean } | { ok: false; errors: LoadError[] } {
  // HOOK: translateV1 (Task 9) will be called here for input whose schema is not "doquet/2".
  // Until the translator lands, non-v2 packets are refused with unsupported_schema.
  if (!isRecord(raw) || raw.schema !== "doquet/2") {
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

  if (raw.views !== undefined) {
    if (!Array.isArray(raw.views)) {
      errors.push(error("unsupported_schema", "$.views", `views must be an array`));
    } else {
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
        }
      }
    }
  }

  if (!Array.isArray(raw.items)) {
    errors.push(error("unsupported_schema", "$.items", `Packet items must be an array`));
  } else {
    for (let i = 0; i < raw.items.length; i++) {
      checkItem(raw.items[i], i, errors);
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, packet: asPacketV2(raw), translated: false };
}
