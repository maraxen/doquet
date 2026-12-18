import { afterAll, expect, test } from "bun:test";
import { plugin } from "bun";
import { readFileSync } from "node:fs";
import {
  AndImplementation,
  Catalog,
  DynamicValueSchema,
  getValue,
  MessageProcessor,
  NodeResolver,
  NotImplementation,
  OrImplementation,
  peekValue,
  ResolvedBinding,
} from "@a2ui/web_core/v1_0";
import { z } from "zod";
import { compileModule } from "svelte/compiler";
import { A2uiError, BASIC_FUNCTIONS, resolveDynamic } from "../src/ruling/v2/a2ui/resolve";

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

const ProbeApi = {
  name: "Probe",
  schema: z.object({ value: DynamicValueSchema.optional() }),
};

const catalog = new Catalog("doquet-probe", "1.0", [ProbeApi], [
  AndImplementation,
  OrImplementation,
  NotImplementation,
]);

type ProbeCase = {
  name: string;
  data: Record<string, unknown>;
  value: unknown;
  update?: { path: string; value: unknown };
};

const cases: ProbeCase[] = [
  { name: "literal", data: { unused: true }, value: "hello" },
  { name: "top-level binding", data: { title: "Card" }, value: { "@path": "/title" } },
  {
    name: "nested binding",
    data: { user: { name: "Ada" } },
    value: { "@path": "/user/name" },
  },
  { name: "array index", data: { arr: ["zero", "one", "two"] }, value: { "@path": "/arr/1" } },
  {
    name: "and",
    data: { a: true, b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: "or",
    data: { a: false, b: true },
    value: { "@call": "or", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: "not",
    data: { flag: false },
    value: { "@call": "not", args: { value: { "@path": "/flag" } } },
  },
  {
    name: "nested call",
    data: { flag: true },
    value: {
      "@call": "not",
      args: { value: { "@call": "not", args: { value: { "@path": "/flag" } } } },
    },
  },
  {
    name: "and over mixed literals and bindings",
    data: { ready: true },
    value: { "@call": "and", args: { values: [true, { "@path": "/ready" }] } },
  },
  {
    name: "data-model update",
    data: { status: "open" },
    value: { "@path": "/status" },
    update: { path: "/status", value: "ruled" },
  },
  {
    name: 'and over "false"',
    data: { a: "false", b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: 'and over "true"',
    data: { a: "true", b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: 'and over "TRUE"',
    data: { a: "TRUE", b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: "and over 0",
    data: { a: 0, b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: "and over 2",
    data: { a: 2, b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: "and over NaN",
    data: { a: NaN, b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: "and over []",
    data: { a: [], b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: "and over {}",
    data: { a: {}, b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
  {
    name: "and over a missing binding",
    data: { b: true },
    value: { "@call": "and", args: { values: [{ "@path": "/missing" }, { "@path": "/b" }] } },
  },
  {
    name: 'not over "false"',
    data: { a: "false" },
    value: { "@call": "not", args: { value: { "@path": "/a" } } },
  },
  {
    name: 'or over "TRUE"',
    data: { a: "TRUE", b: false },
    value: { "@call": "or", args: { values: [{ "@path": "/a" }, { "@path": "/b" }] } },
  },
];

function probeValue(surfaceId: string, data: Record<string, unknown>, value: unknown) {
  const processor = new MessageProcessor([catalog]);
  processor.processMessages([
    {
      version: "1.0",
      createSurface: { surfaceId, catalogId: catalog.id, dataModel: data },
    },
    {
      version: "1.0",
      updateComponents: {
        surfaceId,
        components: [{ id: "root", component: "Probe", value }],
      },
    },
  ]);
  const surface = processor.getSurface(surfaceId);
  if (!surface) throw new Error(`missing surface ${surfaceId}`);
  const resolver = new NodeResolver(surface, catalog);
  return { processor, surface, resolver };
}

function readProbe(resolver: InstanceType<typeof NodeResolver>): unknown {
  const root = getValue(resolver.rootNode);
  if (!root) throw new Error("missing root node");
  const props = peekValue(root.props) as { value?: unknown };
  const bound = props.value;
  if (bound instanceof ResolvedBinding) return bound.value;
  return bound;
}

const cleanups: Array<() => void> = [];

afterAll(() => {
  for (const cleanup of cleanups) cleanup();
});

for (const probe of cases) {
  test(`web_core conformance: ${probe.name}`, async () => {
    const surfaceId = `surf-${probe.name.replace(/\s+/g, "-")}`;
    const { processor, resolver } = probeValue(surfaceId, probe.data, probe.value);
    cleanups.push(() => resolver.dispose());

    const { createDataModel } = await import("../src/ruling/v2/a2ui/data-model.svelte.ts");
    const model = createDataModel(structuredClone(probe.data));

    expect(resolveDynamic(probe.value, model.data, BASIC_FUNCTIONS)).toEqual(readProbe(resolver));

    if (probe.update) {
      processor.processMessages({
        version: "1.0",
        updateDataModel: {
          surfaceId,
          path: probe.update.path,
          value: probe.update.value,
        },
      });
      model.set(probe.update.path, probe.update.value);
      expect(resolveDynamic(probe.value, model.data, BASIC_FUNCTIONS)).toEqual(readProbe(resolver));
      expect(resolveDynamic(probe.value, model.data, BASIC_FUNCTIONS)).toBe("ruled");
    }
  });
}

test("web_core conformance: single-value and errors", async () => {
  const value = { "@call": "and", args: { values: [true] } };
  try {
    resolveDynamic(value, {}, BASIC_FUNCTIONS);
    throw new Error("expected bad_args");
  } catch (err) {
    expect(err).toBeInstanceOf(A2uiError);
    expect((err as A2uiError).code).toBe("bad_args");
    expect((err as A2uiError).message).toContain("and");
  }

  let webCoreErrored = false;
  try {
    const { resolver } = probeValue("surf-single-value-and", {}, value);
    cleanups.push(() => resolver.dispose());
    readProbe(resolver);
  } catch {
    webCoreErrored = true;
  }
  expect(webCoreErrored).toBe(true);
});
