import { afterAll, expect, test } from "bun:test";
import { plugin } from "bun";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { compileModule } from "svelte/compiler";
import { getPointer, setPointer } from "../src/ruling/v2/a2ui/pointer";
import {
  A2uiError,
  BASIC_FUNCTIONS,
  isBinding,
  isCall,
  resolveDynamic,
  type FunctionRegistry,
} from "../src/ruling/v2/a2ui/resolve";

plugin({
  name: "svelte-module-compile",
  setup(build) {
    build.onLoad({ filter: /\.svelte\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const transpiled = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
      const { js } = compileModule(transpiled, {
        filename: path.replace(/\.ts$/, ".js"),
        generate: "client",
      });
      return { contents: js.code, loader: "js" };
    });
  },
});

const derivedHelperPath = join(import.meta.dir, "_a2ui_derived_helper.mjs");

afterAll(() => {
  try {
    unlinkSync(derivedHelperPath);
  } catch {
    // Helper is written only by the data-model test.
  }
});

test("getPointer returns the whole document for the empty pointer", () => {
  const data = { a: 1 };
  expect(getPointer(data, "")).toBe(data);
});

test("getPointer reads /a/b", () => {
  expect(getPointer({ a: { b: "nested" } }, "/a/b")).toBe("nested");
});

test("getPointer reads array index /arr/1", () => {
  expect(getPointer({ arr: ["zero", "one", "two"] }, "/arr/1")).toBe("one");
});

test("getPointer unescapes ~0 and ~1", () => {
  const data = { "a/b": { "c~d": 7 } };
  expect(getPointer(data, "/a~1b/c~0d")).toBe(7);
});

test("getPointer returns undefined for a missing path and never throws", () => {
  expect(getPointer({ a: { b: 1 } }, "/a/missing")).toBeUndefined();
  expect(getPointer({ a: 1 }, "/a/b/c")).toBeUndefined();
  expect(getPointer(null, "/a")).toBeUndefined();
});

test("setPointer creates /ruling/status on {}", () => {
  const data: Record<string, unknown> = {};
  setPointer(data, "/ruling/status", "open");
  expect(data).toEqual({ ruling: { status: "open" } });
});

test("setPointer throws on a pointer into a non-object", () => {
  expect(() => setPointer({ a: 1 } as Record<string, unknown>, "/a/b", 2)).toThrow();
});

test("getPointer returns undefined for __proto__, constructor and prototype segments", () => {
  const data = {
    ok: 1,
    constructor: { x: 1 },
    prototype: { y: 2 },
  };
  expect(getPointer(data, "/__proto__")).toBeUndefined();
  expect(getPointer(data, "/__proto__/polluted")).toBeUndefined();
  expect(getPointer(data, "/constructor")).toBeUndefined();
  expect(getPointer(data, "/constructor/x")).toBeUndefined();
  expect(getPointer(data, "/prototype")).toBeUndefined();
  expect(getPointer(data, "/prototype/y")).toBeUndefined();
  expect(getPointer(data, "/ok")).toBe(1);
});

test("setPointer throws for __proto__, constructor and prototype segments", () => {
  try {
    expect(() => setPointer({}, "/__proto__/polluted", 1)).toThrow();
    expect(() => setPointer({}, "/constructor/polluted", 1)).toThrow();
    expect(() => setPointer({}, "/prototype/polluted", 1)).toThrow();
    expect(() => setPointer({ nested: {} }, "/nested/__proto__/polluted", 1)).toThrow();
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  } finally {
    delete (Object.prototype as { polluted?: unknown }).polluted;
  }
});

test("setPointer and getPointer walk intermediates only via own properties", () => {
  const proto = { inherited: { a: 1 } };
  const data = Object.create(proto) as Record<string, unknown>;
  data.own = { b: 2 };
  expect(getPointer(data, "/inherited/a")).toBeUndefined();
  expect(getPointer(data, "/own/b")).toBe(2);
  setPointer(data, "/inherited/c", 3);
  expect(Object.prototype.hasOwnProperty.call(data, "inherited")).toBe(true);
  expect(data.inherited).toEqual({ c: 3 });
  expect(proto.inherited).toEqual({ a: 1 });
});

test("isBinding and isCall recognise v1.0 @path and @call objects", () => {
  expect(isBinding({ "@path": "/x" })).toBe(true);
  expect(isBinding({ path: "/x" })).toBe(false);
  expect(isCall({ "@call": "not", args: { value: true } })).toBe(true);
  expect(isCall({ call: "not" })).toBe(false);
});

test("resolveDynamic returns a literal unchanged", () => {
  expect(resolveDynamic("hello", { x: 1 }, BASIC_FUNCTIONS)).toBe("hello");
  expect(resolveDynamic(3, {}, BASIC_FUNCTIONS)).toBe(3);
  expect(resolveDynamic(false, {}, BASIC_FUNCTIONS)).toBe(false);
});

test("resolveDynamic resolves a binding with getPointer", () => {
  expect(resolveDynamic({ "@path": "/user/name" }, { user: { name: "Ada" } }, BASIC_FUNCTIONS)).toBe(
    "Ada",
  );
});

test("resolveDynamic evaluates a nested call: not around a test function whose arg is a binding", () => {
  const fns: FunctionRegistry = new Map([
    ...BASIC_FUNCTIONS,
    ["echo", (args) => args.value],
  ]);
  const value = {
    "@call": "not",
    args: { value: { "@call": "echo", args: { value: { "@path": "/flag" } } } },
  };
  expect(resolveDynamic(value, { flag: true }, fns)).toBe(false);
  expect(resolveDynamic(value, { flag: false }, fns)).toBe(true);
});

test("and/or/not coerce DynamicBoolean values the way web_core does", () => {
  const and = BASIC_FUNCTIONS.get("and")!;
  const or = BASIC_FUNCTIONS.get("or")!;
  const not = BASIC_FUNCTIONS.get("not")!;

  expect(and({ values: ["false", true] })).toBe(false);
  expect(and({ values: ["true", true] })).toBe(true);
  expect(and({ values: ["TRUE", true] })).toBe(true);
  expect(and({ values: [0, true] })).toBe(false);
  expect(and({ values: [2, true] })).toBe(true);
  expect(and({ values: [NaN, true] })).toBe(false);
  expect(and({ values: [[], true] })).toBe(false);
  expect(and({ values: [{}, true] })).toBe(false);
  expect(and({ values: [undefined, true] })).toBe(false);
  expect(and({ values: [null, true] })).toBe(false);
  expect(and({ values: [{ valid: true }, true] })).toBe(true);
  expect(and({ values: [{ valid: false }, true] })).toBe(false);

  expect(or({ values: ["false", false] })).toBe(false);
  expect(or({ values: ["TRUE", false] })).toBe(true);
  expect(or({ values: [0, 2] })).toBe(true);

  expect(not({ value: "false" })).toBe(true);
  expect(not({ value: "true" })).toBe(false);
  expect(not({ value: "TRUE" })).toBe(false);
  expect(not({ value: 0 })).toBe(true);
  expect(not({ value: 2 })).toBe(false);
  expect(not({ value: NaN })).toBe(true);
  expect(not({ value: [] })).toBe(true);
  expect(not({ value: {} })).toBe(true);
  expect(not({ value: undefined })).toBe(true);
});

test("and/or throw bad_args when values is not an array or has fewer than 2 items", () => {
  for (const name of ["and", "or"] as const) {
    const impl = BASIC_FUNCTIONS.get(name)!;
    for (const args of [{}, { values: true }, { values: [true] }, { values: [] }]) {
      try {
        impl(args);
        throw new Error(`expected bad_args for ${name}`);
      } catch (err) {
        expect(err).toBeInstanceOf(A2uiError);
        expect((err as A2uiError).code).toBe("bad_args");
        expect((err as A2uiError).message).toContain(name);
      }
    }
  }
});

test("resolveDynamic evaluates and/or over a list containing bindings", () => {
  const data = { a: true, b: false, c: true };
  expect(
    resolveDynamic(
      { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/c" }] } },
      data,
      BASIC_FUNCTIONS,
    ),
  ).toBe(true);
  expect(
    resolveDynamic(
      { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
      data,
      BASIC_FUNCTIONS,
    ),
  ).toBe(false);
  expect(
    resolveDynamic(
      { "@call": "or", args: { values: [{ "@path": "/b" }, { "@path": "/c" }] } },
      data,
      BASIC_FUNCTIONS,
    ),
  ).toBe(true);
  expect(
    resolveDynamic(
      { "@call": "or", args: { values: [{ "@path": "/b" }, false] } },
      data,
      BASIC_FUNCTIONS,
    ),
  ).toBe(false);
});

test("resolveDynamic throws unknown_function for an unknown function name", () => {
  try {
    resolveDynamic({ "@call": "missingFn", args: {} }, {}, BASIC_FUNCTIONS);
    throw new Error("expected unknown_function");
  } catch (err) {
    expect(err).toBeInstanceOf(A2uiError);
    expect((err as A2uiError).code).toBe("unknown_function");
    expect((err as A2uiError).message).toContain("missingFn");
  }
});

test("resolveDynamic throws unsupported_system_function for other @ names", () => {
  try {
    resolveDynamic({ "@foo": 1 }, {}, BASIC_FUNCTIONS);
    throw new Error("expected unsupported_system_function");
  } catch (err) {
    expect(err).toBeInstanceOf(A2uiError);
    expect((err as A2uiError).code).toBe("unsupported_system_function");
  }
});

test('resolveDynamic leaves {"path": "/x"} (no @) unchanged as a plain object', () => {
  const value = { path: "/x" };
  expect(resolveDynamic(value, { x: 1 }, BASIC_FUNCTIONS)).toBe(value);
});

test("resolveDynamic does not walk arrays or plain objects", () => {
  const arr = [{ "@path": "/x" }];
  const obj = { nested: { "@path": "/x" } };
  expect(resolveDynamic(arr, { x: 1 }, BASIC_FUNCTIONS)).toBe(arr);
  expect(resolveDynamic(obj, { x: 1 }, BASIC_FUNCTIONS)).toBe(obj);
});

test("a $derived over resolveDynamic changes after data-model set", async () => {
  const modelUrl = pathToFileURL(
    join(import.meta.dir, "../src/ruling/v2/a2ui/data-model.svelte.ts"),
  ).href;
  const resolveUrl = pathToFileURL(join(import.meta.dir, "../src/ruling/v2/a2ui/resolve.ts")).href;
  const helperSource = `
    import { createDataModel } from ${JSON.stringify(modelUrl)};
    import { BASIC_FUNCTIONS, resolveDynamic } from ${JSON.stringify(resolveUrl)};

    export async function derivedAfterSet() {
      const model = createDataModel({ ruling: { status: "open" } });
      let current;
      const stop = $effect.root(() => {
        const value = $derived(
          resolveDynamic({ "@path": "/ruling/status" }, model.data, BASIC_FUNCTIONS),
        );
        $effect(() => {
          current = value;
        });
      });
      await Promise.resolve();
      const before = current;
      model.set("/ruling/status", "ruled");
      await Promise.resolve();
      const after = current;
      const snapshot = model.get("/ruling/status");
      stop();
      return { before, after, snapshot, data: model.data };
    }
  `;
  const { js } = compileModule(helperSource, {
    filename: "a2ui-derived-helper.svelte.js",
    generate: "client",
  });
  mkdirSync(dirname(derivedHelperPath), { recursive: true });
  writeFileSync(derivedHelperPath, js.code);
  const { derivedAfterSet } = (await import(pathToFileURL(derivedHelperPath).href)) as {
    derivedAfterSet: () => Promise<{
      before: unknown;
      after: unknown;
      snapshot: unknown;
      data: Record<string, unknown>;
    }>;
  };
  const result = await derivedAfterSet();
  expect(result.before).toBe("open");
  expect(result.after).toBe("ruled");
  expect(result.snapshot).toBe("ruled");
  expect(result.data).toEqual({ ruling: { status: "ruled" } });
});
