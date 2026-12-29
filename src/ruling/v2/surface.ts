import type { EpistemicMode } from "../types";
import { createDataModel, type DataModel } from "./a2ui/data-model.svelte";
import { resolveDynamic } from "./a2ui/resolve";
import { createAnswerDraft, type AnswerDraft } from "./answer-draft.svelte";
import { rulingCatalog } from "./catalog";
import type { A2uiComponent, ItemV2, RulingSpecV2, RulingState } from "./types";

export type SurfaceAction = {
  name: string;
  sourceComponentId: string;
  context: Record<string, unknown>;
};

export type ItemSurface = {
  surfaceId: string;
  /** Unique DOM token that is not the item id, so blind pages can keep ids out of attributes. */
  noteScope: string;
  model: DataModel;
  components: ReadonlyMap<string, A2uiComponent>;
  readonly ruling: RulingSpecV2;
  draft: AnswerDraft;
  /** Called when a required box is edited. */
  onFieldEdit?: () => void;
  setRuling(state: RulingState): void;
  dispatch(componentId: string, action: unknown): void;
};

let nextNoteScope = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function actionName(action: unknown): string | undefined {
  if (typeof action === "string") return action;
  if (!isRecord(action)) return undefined;
  if (isRecord(action.event) && typeof action.event.name === "string") {
    return action.event.name;
  }
  if (typeof action.name === "string") return action.name;
  return undefined;
}

function actionContext(
  action: unknown,
  data: unknown,
): Record<string, unknown> {
  if (!isRecord(action)) return {};
  const raw = isRecord(action.event) ? action.event.context : action.context;
  if (!isRecord(raw)) return {};
  const context: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    context[key] = resolveDynamic(value, data, rulingCatalog.functions);
  }
  return context;
}

/**
 * Builds a reactive card surface for one v2 item.
 * The model starts unruled; `setRuling` writes `/ruling`.
 */
export function createItemSurface(
  item: ItemV2,
  opts: {
    mode: EpistemicMode;
    onAction: (a: SurfaceAction) => void;
  },
): ItemSurface {
  const model = createDataModel({
    item: item.data.item ?? {},
    agent: item.data.agent ?? {},
    facets: item.facets ?? {},
    mode: opts.mode,
    ruling: { status: "unruled", value: null },
  });
  const components = new Map<string, A2uiComponent>();
  for (const component of item.card) {
    components.set(component.id, component);
  }
  nextNoteScope += 1;
  return {
    surfaceId: item.item_id,
    noteScope: `ns${nextNoteScope}`,
    model,
    components,
    ruling: item.ruling,
    draft: createAnswerDraft(item.ruling),
    setRuling(state: RulingState): void {
      model.set("/ruling", state);
    },
    dispatch(componentId: string, action: unknown): void {
      const name = actionName(action);
      if (name === undefined) return;
      opts.onAction({
        name,
        sourceComponentId: componentId,
        context: actionContext(action, model.data),
      });
    },
  };
}
