import { getPointer, setPointer } from "./pointer";

export type DataModel = {
  readonly data: Record<string, unknown>;
  get(pointer: string): unknown;
  set(pointer: string, value: unknown): void;
};

/**
 * Creates a reactive A2UI data model backed by Svelte 5 `$state` (deep).
 * Any `$derived` or template reading `data` re-runs after `set`.
 */
export function createDataModel(initial: Record<string, unknown>): DataModel {
  const data = $state(structuredClone(initial)) as Record<string, unknown>;
  return {
    get data() {
      return data;
    },
    get(pointer: string): unknown {
      return getPointer(data, pointer);
    },
    set(pointer: string, value: unknown): void {
      setPointer(data, pointer, value);
    },
  };
}
