import { getPointer } from "./pointer";

export type Binding = { "@path": string };
export type Call = { "@call": string; args?: Record<string, unknown> };
export type FunctionImpl = (args: Record<string, unknown>) => unknown;
export type FunctionRegistry = ReadonlyMap<string, FunctionImpl>;

export class A2uiError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "A2uiError";
    this.code = code;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isBinding(v: unknown): v is Binding {
  return isPlainObject(v) && typeof v["@path"] === "string";
}

export function isCall(v: unknown): v is Call {
  return isPlainObject(v) && typeof v["@call"] === "string";
}

/**
 * Coerces a resolved DynamicBoolean the way web_core's coerceDynamicBoolean does.
 *
 * Booleans pass through. A ValidationResult object coerces to its `valid`
 * boolean. Strings are true only for "true" (case-insensitive). Numbers are
 * true when `!== 0` and not NaN. null, undefined, other objects and arrays
 * are false.
 */
function validityOf(value: unknown): boolean | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const valid = (value as { valid?: unknown }).valid;
  return typeof valid === "boolean" ? valid : undefined;
}

function coerceDynamicBoolean(value: unknown): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  const valid = validityOf(value);
  if (valid !== undefined) {
    return valid;
  }
  if (typeof value === "string") {
    return value.toLowerCase() === "true";
  }
  if (typeof value === "number") {
    return value !== 0 && !Number.isNaN(value);
  }
  return false;
}

function requireValues(name: string, values: unknown): unknown[] {
  if (!Array.isArray(values) || values.length < 2) {
    throw new A2uiError("bad_args", `${name} requires at least 2 values`);
  }
  return values;
}

export const BASIC_FUNCTIONS: FunctionRegistry = new Map<string, FunctionImpl>([
  [
    "and",
    (args) => requireValues("and", args.values).every(coerceDynamicBoolean),
  ],
  [
    "or",
    (args) => requireValues("or", args.values).some(coerceDynamicBoolean),
  ],
  ["not", (args) => !coerceDynamicBoolean(args.value)],
]);

function unsupportedAtKey(value: Record<string, unknown>): string | undefined {
  for (const key of Object.keys(value)) {
    if (key.startsWith("@") && key !== "@path" && key !== "@call") return key;
  }
  return undefined;
}

/**
 * Resolves a dynamic value against `data`.
 *
 * A binding reads `getPointer(data, path)`. A call resolves each arg
 * recursively, then invokes the function. Any other value is returned
 * unchanged: literals, arrays and plain objects are not walked.
 */
export function resolveDynamic(value: unknown, data: unknown, fns: FunctionRegistry): unknown {
  if (isBinding(value)) {
    return getPointer(data, value["@path"]);
  }
  if (isCall(value)) {
    const name = value["@call"];
    if (name.startsWith("@")) {
      throw new A2uiError(
        "unsupported_system_function",
        `Unsupported system function: ${name}`,
      );
    }
    const impl = fns.get(name);
    if (!impl) {
      throw new A2uiError("unknown_function", `Unknown function: ${name}`);
    }
    const resolvedArgs: Record<string, unknown> = {};
    const rawArgs = value.args ?? {};
    for (const [key, arg] of Object.entries(rawArgs)) {
      resolvedArgs[key] = resolveArg(arg, data, fns);
    }
    return impl(resolvedArgs);
  }
  if (isPlainObject(value)) {
    const bad = unsupportedAtKey(value);
    if (bad !== undefined) {
      throw new A2uiError(
        "unsupported_system_function",
        `Unsupported system function: ${bad}`,
      );
    }
  }
  return value;
}

/** Walks arrays and objects inside a function argument so nested bindings resolve. */
function resolveArg(value: unknown, data: unknown, fns: FunctionRegistry): unknown {
  if (isBinding(value) || isCall(value)) {
    return resolveDynamic(value, data, fns);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveArg(item, data, fns));
  }
  if (isPlainObject(value)) {
    const bad = unsupportedAtKey(value);
    if (bad !== undefined) {
      throw new A2uiError(
        "unsupported_system_function",
        `Unsupported system function: ${bad}`,
      );
    }
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      out[key] = resolveArg(nested, data, fns);
    }
    return out;
  }
  return value;
}
