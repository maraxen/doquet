import {
  BASIC_FUNCTIONS,
  type FunctionImpl,
  type FunctionRegistry,
} from "./a2ui/resolve";
import type { A2uiComponent, LoadError } from "./types";

export const CATALOG_ID = "https://github.com/maraxen/doquet/catalogs/ruling/v1";

export type PropKind =
  | "string"
  | "number"
  | "boolean"
  | "dynamicString"
  | "dynamicBoolean"
  | "dynamicValue"
  | "componentId"
  | "childList"
  | "action"
  | "stringList";

type PropSpec = { kind: PropKind; required?: boolean };

const RESERVED_KEYS = new Set(["id", "component", "action"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function ownGet<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function rulingOf(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  return value;
}

function isRuledImpl(args: Record<string, unknown>): boolean {
  return rulingOf(args.ruling)?.status === "ruled";
}

function isUnruledImpl(args: Record<string, unknown>): boolean {
  const ruling = rulingOf(args.ruling);
  if (ruling === undefined) return true;
  return ruling.status === "unruled";
}

function isSkippedImpl(args: Record<string, unknown>): boolean {
  return rulingOf(args.ruling)?.status === "skipped";
}

function isRuledAsImpl(args: Record<string, unknown>): boolean {
  if (args.value === undefined) return false;
  const ruling = rulingOf(args.ruling);
  return ruling?.status === "ruled" && ruling.value === args.value;
}

function agreesWithSuggestionImpl(args: Record<string, unknown>): boolean {
  const ruling = rulingOf(args.ruling);
  return (
    ruling?.status === "ruled" &&
    ruling.value !== undefined &&
    args.suggested !== undefined &&
    ruling.value === args.suggested
  );
}

function isBlindImpl(args: Record<string, unknown>): boolean {
  return args.mode === "blind";
}

function isTriageImpl(args: Record<string, unknown>): boolean {
  return args.mode === "triage";
}

function facetEqualsImpl(args: Record<string, unknown>): boolean {
  if (!isRecord(args.facets) || typeof args.key !== "string") return false;
  return args.facets[args.key] === args.value;
}

const CATALOG_FUNCTIONS: Array<[string, FunctionImpl]> = [
  ["isRuled", isRuledImpl],
  ["isUnruled", isUnruledImpl],
  ["isSkipped", isSkippedImpl],
  ["isRuledAs", isRuledAsImpl],
  ["agreesWithSuggestion", agreesWithSuggestionImpl],
  ["isBlind", isBlindImpl],
  ["isTriage", isTriageImpl],
  ["facetEquals", facetEqualsImpl],
];

const functions = new Map<string, FunctionImpl>(BASIC_FUNCTIONS);
for (const [name, impl] of CATALOG_FUNCTIONS) {
  functions.set(name, impl);
}

const components: Record<string, { props: Record<string, PropSpec> }> = {
  Card: {
    props: {
      title: { kind: "dynamicString" },
      children: { kind: "childList" },
    },
  },
  Column: {
    props: {
      children: { kind: "childList", required: true },
    },
  },
  Row: {
    props: {
      children: { kind: "childList", required: true },
    },
  },
  Section: {
    props: {
      title: { kind: "dynamicString", required: true },
      children: { kind: "childList" },
    },
  },
  Divider: { props: {} },
  Text: {
    props: {
      text: { kind: "dynamicString", required: true },
    },
  },
  Markdown: {
    props: {
      text: { kind: "dynamicString", required: true },
    },
  },
  Quote: {
    props: {
      text: { kind: "dynamicString", required: true },
      cite: { kind: "dynamicString" },
    },
  },
  Code: {
    props: {
      text: { kind: "dynamicString", required: true },
      language: { kind: "string" },
    },
  },
  Diff: {
    props: {
      before: { kind: "dynamicString", required: true },
      after: { kind: "dynamicString", required: true },
    },
  },
  Image: {
    props: {
      src: { kind: "dynamicString", required: true },
      alt: { kind: "dynamicString", required: true },
      targetWidthPx: { kind: "number" },
    },
  },
  Metric: {
    props: {
      label: { kind: "dynamicString", required: true },
      value: { kind: "dynamicValue", required: true },
      unit: { kind: "dynamicString" },
    },
  },
  Tags: {
    props: {
      values: { kind: "dynamicValue", required: true },
    },
  },
  Evidence: {
    props: {
      items: { kind: "dynamicValue", required: true },
    },
  },
  Suggestion: {
    props: {
      value: { kind: "dynamicString", required: true },
      text: { kind: "dynamicString" },
    },
  },
  Reveal: {
    props: {
      when: { kind: "dynamicBoolean", required: true },
      child: { kind: "componentId", required: true },
    },
  },
  Choices: { props: {} },
  OpenLink: {
    props: {
      url: { kind: "dynamicString", required: true },
      label: { kind: "dynamicString", required: true },
    },
  },
  Copy: {
    props: {
      text: { kind: "dynamicString", required: true },
      label: { kind: "dynamicString", required: true },
    },
  },
  TagVerdicts: { props: {} },
  ProseRewrite: { props: {} },
  ConflictSides: { props: {} },
  Candidates: { props: {} },
  CommandPreview: { props: {} },
  Waivers: {
    props: {
      items: { kind: "dynamicValue" },
    },
  },
};

export const rulingCatalog: {
  components: Record<string, { props: Record<string, { kind: PropKind; required?: boolean }> }>;
  functions: FunctionRegistry;
} = {
  components,
  functions,
};

export const COMPONENT_NAMES: readonly string[] = Object.keys(components);

export const FUNCTION_NAMES: readonly string[] = [...functions.keys()];

function badProps(path: string, message: string): LoadError {
  return { code: "bad_props", path, message };
}

function isWellFormedBinding(value: unknown): boolean {
  return isRecord(value) && typeof value["@path"] === "string";
}

function isWellFormedCall(value: unknown): boolean {
  if (!isRecord(value) || typeof value["@call"] !== "string") return false;
  if ("args" in value && value.args !== undefined && !isRecord(value.args)) return false;
  return true;
}

function isPathTrap(value: unknown): boolean {
  return isRecord(value) && "path" in value && !("@path" in value);
}

function isChildList(value: unknown): boolean {
  if (Array.isArray(value)) return value.every((entry) => typeof entry === "string");
  return isRecord(value) && typeof value.componentId === "string";
}

function isStringList(value: unknown): boolean {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isAction(value: unknown): boolean {
  if (typeof value === "string") return true;
  if (!isRecord(value)) return false;
  if (typeof value.name === "string") return true;
  return isRecord(value.event) && typeof value.event.name === "string";
}

function checkKind(
  componentId: string,
  prop: string,
  kind: PropKind,
  value: unknown,
): LoadError | undefined {
  if (kind === "dynamicString" || kind === "dynamicBoolean" || kind === "dynamicValue") {
    if (isPathTrap(value)) {
      return badProps(
        prop,
        `Component "${componentId}" prop "${prop}" uses {path} without @path; bind with {"@path": "..."}`,
      );
    }
  }

  if (kind === "dynamicValue") {
    if (isRecord(value) && ("@path" in value || "@call" in value)) {
      if (isWellFormedBinding(value) || isWellFormedCall(value)) return undefined;
      return badProps(
        prop,
        `Component "${componentId}" prop "${prop}" must be a well-formed binding or call`,
      );
    }
    return undefined;
  }

  if (kind === "dynamicString") {
    if (typeof value === "string" || isWellFormedBinding(value) || isWellFormedCall(value)) {
      return undefined;
    }
    return badProps(
      prop,
      `Component "${componentId}" prop "${prop}" must be a string, binding or call`,
    );
  }

  if (kind === "dynamicBoolean") {
    if (typeof value === "boolean" || isWellFormedBinding(value) || isWellFormedCall(value)) {
      return undefined;
    }
    return badProps(
      prop,
      `Component "${componentId}" prop "${prop}" must be a boolean, binding or call`,
    );
  }

  if (kind === "componentId") {
    if (typeof value === "string" && value !== "") return undefined;
    return badProps(
      prop,
      `Component "${componentId}" prop "${prop}" must be a non-empty string`,
    );
  }

  if (kind === "childList") {
    if (isChildList(value)) return undefined;
    return badProps(
      prop,
      `Component "${componentId}" prop "${prop}" must be a child list`,
    );
  }

  if (kind === "string") {
    if (typeof value === "string") return undefined;
    return badProps(prop, `Component "${componentId}" prop "${prop}" must be a string`);
  }

  if (kind === "number") {
    if (typeof value === "number") return undefined;
    return badProps(prop, `Component "${componentId}" prop "${prop}" must be a number`);
  }

  if (kind === "boolean") {
    if (typeof value === "boolean") return undefined;
    return badProps(prop, `Component "${componentId}" prop "${prop}" must be a boolean`);
  }

  if (kind === "stringList") {
    if (isStringList(value)) return undefined;
    return badProps(
      prop,
      `Component "${componentId}" prop "${prop}" must be a string array`,
    );
  }

  if (kind === "action") {
    if (isAction(value)) return undefined;
    return badProps(prop, `Component "${componentId}" prop "${prop}" must be an action`);
  }

  return badProps(prop, `Component "${componentId}" prop "${prop}" has an unknown kind`);
}

/**
 * Checks one card component against the ruling catalog.
 * `id`, `component` and `action` are not catalog props.
 */
export function validateProps(component: A2uiComponent): LoadError[] {
  const errors: LoadError[] = [];
  if (!isRecord(component)) {
    errors.push({
      code: "unknown_component",
      path: "component",
      message: `Unknown component "${String(component)}"`,
    });
    return errors;
  }

  const componentName =
    typeof component.component === "string" ? component.component : String(component.component);
  const spec = ownGet(rulingCatalog.components, componentName);
  if (spec === undefined) {
    errors.push({
      code: "unknown_component",
      path: "component",
      message: `Unknown component "${componentName}"`,
    });
    return errors;
  }

  const componentId = typeof component.id === "string" ? component.id : String(component.id ?? "");

  for (const key of Object.keys(component)) {
    if (RESERVED_KEYS.has(key)) continue;
    const propSpec = ownGet(spec.props, key);
    if (propSpec === undefined) {
      errors.push(badProps(key, `Component "${componentId}" has unknown prop "${key}"`));
      continue;
    }
    const kindError = checkKind(componentId, key, propSpec.kind, component[key]);
    if (kindError !== undefined) errors.push(kindError);
  }

  for (const [prop, propSpec] of Object.entries(spec.props)) {
    if (propSpec.required === true && !(prop in component)) {
      errors.push(
        badProps(prop, `Component "${componentId}" is missing required prop "${prop}"`),
      );
    }
  }

  return errors;
}
