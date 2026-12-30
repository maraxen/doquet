import { afterAll, expect, test } from "bun:test";
import { plugin } from "bun";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { groupQueue, TAB_ORDER } from "../src/ruling/queue-groups";
import { CATALOG_ID } from "../src/ruling/v2/catalog";
import { loadPacket } from "../src/ruling/v2/load";
import type { ItemV2, PacketV2, RulingState, ViewSpec } from "../src/ruling/v2/types";
import { installHappyDom } from "./helpers/happy-dom";
import { compileClientAnswers, compileClientCardTree } from "./helpers/svelte-client";

plugin({
  name: "svelte-v2-views",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const { js } = compile(source, { filename: path, generate: "server" });
      return { contents: js.code, loader: "js" };
    });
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

const clientOut = join(import.meta.dir, ".v2-views-client");

afterAll(() => {
  try {
    rmSync(clientOut, { recursive: true, force: true });
  } catch {
    // Client output is written only by the mount tests.
  }
});

function choiceItem(
  itemId: string,
  opts: {
    title?: string;
    facets?: ItemV2["facets"];
    choices?: Array<{ value: string; label: string; key?: string; swipe?: "left" | "right"; detail?: string }>;
    note?: "none" | "optional" | "required";
    answer?: boolean;
  } = {},
): ItemV2 {
  const title = opts.title ?? itemId;
  const withAnswer = opts.answer === true;
  return {
    item_id: itemId,
    inputs_sha256: "a".repeat(64),
    ...(opts.facets !== undefined ? { facets: opts.facets } : {}),
    ruling: {
      kind: "choice",
      choices: opts.choices ?? [
        { value: "promote_to_spec", label: "Write a spec", key: "y", swipe: "right" },
        { value: "defer", label: "Park it", key: "h" },
      ],
      ...(opts.note !== undefined ? { note: opts.note } : {}),
    },
    data: { item: { title, body: `${title} body` }, agent: {} },
    card: withAnswer
      ? [
          {
            id: "root",
            component: "Card",
            title: { "@path": "/item/title" },
            children: ["body", "answer"],
          },
          { id: "body", component: "Text", text: { "@path": "/item/body" } },
          { id: "answer", component: "Choices" },
        ]
      : [
          { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["body"] },
          { id: "body", component: "Text", text: { "@path": "/item/body" } },
        ],
  };
}

function packetOf(items: ItemV2[], extra: Partial<PacketV2> = {}): PacketV2 {
  return {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    packet_id: "pkt-v2-views",
    items,
    ...extra,
  };
}

function loadItems(packet: PacketV2): ItemV2[] {
  const result = loadPacket(packet);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("packet failed to load");
  return result.packet.items;
}

async function loadViewModel() {
  return import("../src/ruling/v2/views/view-model");
}

async function loadSurfaceApi() {
  return import("../src/ruling/v2/surface");
}

function surfacesFor(items: ItemV2[], createItemSurface: typeof import("../src/ruling/v2/surface").createItemSurface) {
  const surfaces = new Map();
  for (const item of items) {
    surfaces.set(item.item_id, createItemSurface(item, { mode: "triage", onAction: () => {} }));
  }
  return surfaces;
}

test("the default view does not depend on the tab placement, at 375, 599, 600, 1023 and 1024 px", async () => {
  const { resolveViews, initialViewId } = await loadViewModel();
  const { initialNarrow, NARROW_QUERY } = await import("../src/ui/layout");
  const packet = packetOf([choiceItem("a")]);
  const defaultAt = (width: number) => {
    const touch = initialNarrow((q) => ({ matches: q === NARROW_QUERY && width <= 1023 }));
    return initialViewId(packet, resolveViews(packet, { touch }));
  };
  expect([375, 599, 600, 1023].map(defaultAt)).toEqual(["stack", "stack", "stack", "stack"]);
  expect(defaultAt(1024)).toBe("list");
});

test("resolveViews defaults: touch stack then list, desktop list then stack", async () => {
  const { resolveViews } = await loadViewModel();
  const packet = packetOf([choiceItem("a")]);
  expect(resolveViews(packet, { touch: true }).map((view) => view.type)).toEqual(["stack", "list"]);
  expect(resolveViews(packet, { touch: false }).map((view) => view.type)).toEqual(["list", "stack"]);
  expect(resolveViews(packet, { touch: true })).toEqual([
    { id: "stack", type: "stack" },
    { id: "list", type: "list" },
  ]);
  expect(resolveViews(packet, { touch: false })).toEqual([
    { id: "list", type: "list" },
    { id: "stack", type: "stack" },
  ]);
});

test("resolveViews keeps explicit views in packet order", async () => {
  const { resolveViews } = await loadViewModel();
  const views: ViewSpec[] = [
    { id: "by-call", type: "board", group_by: "facet:suggested_action", label: "By agent call" },
    { id: "all", type: "list", sort_by: "facet:date" },
    { id: "stack", type: "stack" },
  ];
  const packet = packetOf([choiceItem("a")], { views, default_view: "all" });
  expect(resolveViews(packet, { touch: true })).toEqual(views);
  expect(resolveViews(packet, { touch: false })).toEqual(views);
});

test("resolveViews treats an empty views array as absent", async () => {
  const { resolveViews } = await loadViewModel();
  const packet = packetOf([choiceItem("a")], { views: [] });
  expect(resolveViews(packet, { touch: true }).map((view) => view.id)).toEqual(["stack", "list"]);
});

test("groupItems by facet:suggested_action follows first appearance and puts missing last", async () => {
  const { groupItems } = await loadViewModel();
  const items = loadItems(
    packetOf([
      choiceItem("idea-1", { facets: { suggested_action: "promote_to_spec" } }),
      choiceItem("idea-2", { facets: { suggested_action: "defer" } }),
      choiceItem("idea-3", { facets: { suggested_action: "promote_to_spec" } }),
      choiceItem("idea-4"),
    ]),
  );
  const groups = groupItems(items, new Map(), "facet:suggested_action");
  expect(groups.map((group) => group.key)).toEqual(["promote_to_spec", "defer", "No suggested_action"]);
  expect(groups.map((group) => group.label)).toEqual(["promote_to_spec", "defer", "No suggested_action"]);
  expect(groups[0]?.items.map((item) => item.item_id)).toEqual(["idea-1", "idea-3"]);
  expect(groups[1]?.items.map((item) => item.item_id)).toEqual(["idea-2"]);
  expect(groups[2]?.items.map((item) => item.item_id)).toEqual(["idea-4"]);
});

test("groupItems by ruling uses queue-groups titles and treats missing state as unruled", async () => {
  const { groupItems } = await loadViewModel();
  const items = loadItems(
    packetOf([choiceItem("open-1"), choiceItem("later-1"), choiceItem("done-1"), choiceItem("open-2")]),
  );
  const states = new Map<string, RulingState>([
    ["later-1", { status: "skipped", value: null }],
    ["done-1", { status: "ruled", value: "promote_to_spec" }],
  ]);
  const groups = groupItems(items, states, "ruling");
  const expected = groupQueue(items, (item) => states.get(item.item_id)?.status ?? "unruled");
  expect(groups.map((group) => group.label)).toEqual(expected.map((group) => group.title));
  expect(groups.map((group) => group.label)).toEqual(["To rule", "Decide later", "Done"]);
  expect(TAB_ORDER.map((tab) => tab.tab)).toEqual(["To rule", "Later", "Done"]);
  expect(groups.map((group) => group.key)).toEqual(expected.map((group) => group.key));
  expect(groups[0]?.items.map((item) => item.item_id)).toEqual(["open-1", "open-2"]);
  expect(groups[1]?.items.map((item) => item.item_id)).toEqual(["later-1"]);
  expect(groups[2]?.items.map((item) => item.item_id)).toEqual(["done-1"]);
});

test("groupItems by choice uses the chosen label and parks the rest under Not ruled yet", async () => {
  const { groupItems } = await loadViewModel();
  const items = loadItems(
    packetOf([
      choiceItem("a"),
      choiceItem("b"),
      choiceItem("c"),
      choiceItem("d"),
      choiceItem("e"),
    ]),
  );
  const states = new Map<string, RulingState>([
    ["b", { status: "ruled", value: "defer" }],
    ["c", { status: "ruled", value: "promote_to_spec" }],
    ["d", { status: "skipped", value: null }],
    ["e", { status: "ruled", value: "unknown-choice" }],
  ]);
  const groups = groupItems(items, states, "choice");
  expect(groups.map((group) => group.label)).toEqual([
    "Park it",
    "Write a spec",
    "unknown-choice",
    "Not ruled yet",
  ]);
  expect(groups[0]?.items.map((item) => item.item_id)).toEqual(["b"]);
  expect(groups[1]?.items.map((item) => item.item_id)).toEqual(["c"]);
  expect(groups[2]?.items.map((item) => item.item_id)).toEqual(["e"]);
  expect(groups[3]?.items.map((item) => item.item_id)).toEqual(["a", "d"]);
});

test("sortItems by facet:date is ascending, stable, and missing last", async () => {
  const { sortItems } = await loadViewModel();
  const items = loadItems(
    packetOf([
      choiceItem("late", { facets: { date: "2026-06-20" } }),
      choiceItem("early-a", { facets: { date: "2026-06-14" } }),
      choiceItem("missing"),
      choiceItem("early-b", { facets: { date: "2026-06-14" } }),
      choiceItem("mid", { facets: { date: "2026-06-16" } }),
    ]),
  );
  expect(sortItems(items, "facet:date").map((item) => item.item_id)).toEqual([
    "early-a",
    "early-b",
    "mid",
    "late",
    "missing",
  ]);
  expect(sortItems(items).map((item) => item.item_id)).toEqual(items.map((item) => item.item_id));
});

test("sortItems by facet compares numbers numerically and booleans false before true", async () => {
  const { sortItems } = await loadViewModel();
  const numbered = loadItems(
    packetOf([
      choiceItem("ten", { facets: { rank: 10 } }),
      choiceItem("two", { facets: { rank: 2 } }),
      choiceItem("none"),
    ]),
  );
  expect(sortItems(numbered, "facet:rank").map((item) => item.item_id)).toEqual(["two", "ten", "none"]);

  const flagged = loadItems(
    packetOf([
      choiceItem("yes", { facets: { urgent: true } }),
      choiceItem("no", { facets: { urgent: false } }),
    ]),
  );
  expect(sortItems(flagged, "facet:urgent").map((item) => item.item_id)).toEqual(["no", "yes"]);
});

test("sortItems by item_id uses localeCompare", async () => {
  const { sortItems } = await loadViewModel();
  const items = loadItems(packetOf([choiceItem("b"), choiceItem("a"), choiceItem("c")]));
  const expected = [...items].sort((left, right) => left.item_id.localeCompare(right.item_id));
  expect(sortItems(items, "item_id").map((item) => item.item_id)).toEqual(
    expected.map((item) => item.item_id),
  );
});

test("keyMap and swipeMap come from choice key and swipe", async () => {
  const { keyMap, swipeMap } = await loadViewModel();
  const item = loadItems(
    packetOf([
      choiceItem("idea-1", {
        choices: [
          { value: "promote_to_spec", label: "Write a spec", key: "y", swipe: "right" },
          { value: "defer", label: "Park it", key: "h", swipe: "left" },
          { value: "dismiss", label: "Dismiss", key: "n" },
        ],
      }),
    ]),
  )[0]!;
  expect([...keyMap(item).entries()]).toEqual([
    ["y", "promote_to_spec"],
    ["h", "defer"],
    ["n", "dismiss"],
  ]);
  expect(swipeMap(item)).toEqual({ left: "defer", right: "promote_to_spec" });

  const noSwipe = loadItems(packetOf([choiceItem("idea-2")]))[0]!;
  expect(swipeMap(noSwipe)).toEqual({ right: "promote_to_spec" });
  expect(keyMap(noSwipe).get("y")).toBe("promote_to_spec");
});

test("keyMap and swipeMap are empty when the ruling is not a choice", async () => {
  const { keyMap, swipeMap } = await loadViewModel();
  const packet: PacketV2 = packetOf([
    {
      item_id: "tags-1",
      inputs_sha256: "a".repeat(64),
      ruling: { kind: "tags", tags: ["x"], severities: ["minor"] },
      data: { item: { title: "Tags" }, agent: {} },
      card: [{ id: "root", component: "Card", title: "Tags" }],
    },
  ]);
  const item = loadItems(packet)[0]!;
  expect(keyMap(item).size).toBe(0);
  expect(swipeMap(item)).toEqual({});
});

test("BoardView SSR has one column per group and no drag handles", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const BoardView = (await import("../src/ruling/v2/views/BoardView.svelte")).default;
  const items = loadItems(
    packetOf([
      choiceItem("open-1"),
      choiceItem("later-1"),
      choiceItem("done-1"),
    ]),
  );
  const states = new Map<string, RulingState>([
    ["later-1", { status: "skipped", value: null }],
    ["done-1", { status: "ruled", value: "promote_to_spec" }],
  ]);
  const html = render(BoardView, {
    props: {
      items,
      surfaces: surfacesFor(items, createItemSurface),
      states,
      onRule: () => {},
      onSkip: () => {},
      onUndo: () => {},
    },
  }).body;
  expect(html).toContain("To rule");
  expect(html).toContain("Decide later");
  expect(html).toContain("Done");
  expect(html).toContain("open-1 body");
  expect(html).toContain("later-1 body");
  expect(html).toContain("done-1 body");
  const columns = html.match(/<section[^>]*class="v2-board-col[\s"]/g) ?? [];
  expect(columns.length).toBe(3);
  expect(html).not.toMatch(/draggable\s*=\s*["']?true/i);
  expect(html).not.toMatch(/drag-handle/i);
  expect(html).not.toMatch(/ondrag/i);
});

test("ViewHost SSR lists resolved views on the tab bar and honours default_view", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const ViewHost = (await import("../src/ruling/v2/views/ViewHost.svelte")).default;
  const items = loadItems(packetOf([choiceItem("idea-1")]));
  const packet = packetOf(items);
  const html = render(ViewHost, {
    props: {
      packet,
      surfaces: surfacesFor(items, createItemSurface),
      states: new Map(),
      touch: false,
      onRule: () => {},
      onSkip: () => {},
      onUndo: () => {},
    },
  }).body;
  expect(html).toContain("List");
  expect(html).toContain("Stack");
  expect(html.indexOf("List")).toBeLessThan(html.indexOf("Stack"));

  const explicit = packetOf(items, {
    views: [
      { id: "by-call", type: "board", group_by: "facet:suggested_action", label: "By agent call" },
      { id: "stack", type: "stack" },
    ],
    default_view: "stack",
  });
  const explicitHtml = render(ViewHost, {
    props: {
      packet: explicit,
      surfaces: surfacesFor(items, createItemSurface),
      states: new Map(),
      touch: true,
      onRule: () => {},
      onSkip: () => {},
      onUndo: () => {},
    },
  }).body;
  expect(explicitHtml).toContain("By agent call");
  expect(explicitHtml).toContain("Stack");
  expect(explicitHtml).toContain("idea-1 body");
});

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

async function mountStack(opts: {
  item?: ItemV2;
  items?: ItemV2[];
  states?: Map<string, RulingState>;
  onRule: (itemId: string, ruling: { value: unknown; note: string | undefined }) => void;
  onSkip: (itemId: string) => void;
  onUndo?: () => void;
}): Promise<{
  target: HTMLElement;
  instance: unknown;
  surfaces: Map<string, import("../src/ruling/v2/surface").ItemSurface>;
  unmount: (instance: unknown) => void;
  flushSync: (fn?: () => void) => void;
}> {
  installHappyDom();
  mkdirSync(clientOut, { recursive: true });
  compileClientCardTree(clientOut);
  const answersUrl = compileClientAnswers(clientOut);
  const { registerAnswerSurfaces } = (await import(answersUrl + "?t=" + Date.now())) as {
    registerAnswerSurfaces: () => void;
  };
  registerAnswerSurfaces();
  const stackUrl = pathToFileURL(join(clientOut, "src/ruling/v2/views/StackView.svelte.js")).href;
  const { createItemSurface } = await loadSurfaceApi();
  const { default: StackView } = (await import(stackUrl + "?t=" + Date.now())) as { default: unknown };
  const { mount, unmount, flushSync } = (await import(
    pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/index-client.js")).href
  )) as {
    mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown;
    unmount: (instance: unknown) => void;
    flushSync: (fn?: () => void) => void;
  };
  const items = opts.items ?? (opts.item ? [opts.item] : []);
  const surfaces = surfacesFor(items, createItemSurface);
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(StackView, {
    target,
    props: {
      items,
      surfaces,
      states: opts.states ?? new Map(),
      onRule: opts.onRule,
      onSkip: opts.onSkip,
      onUndo: opts.onUndo ?? (() => {}),
    },
  });
  flushSync();
  return { target, instance, surfaces, unmount, flushSync };
}

function typeNote(textarea: HTMLTextAreaElement, value: string, flushSync: (fn?: () => void) => void): void {
  textarea.value = value;
  textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
  flushSync();
}

test("StackView mapped key calls onRule with that choice value", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: Array<{ itemId: string; value: unknown; note: string | undefined }> = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (itemId, ruling) => {
      rules.push({ itemId, value: ruling.value, note: ruling.note });
    },
    onSkip: () => {},
  });
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec", note: undefined }]);
  unmount(instance);
  target.remove();
});

test("StackView left swipe with no left choice calls onSkip", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  expect(item.ruling.kind).toBe("choice");
  if (item.ruling.kind === "choice") {
    expect(item.ruling.choices.some((choice) => choice.swipe === "left")).toBe(false);
  }
  const skips: string[] = [];
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  card?.dispatchEvent(
    new window.PointerEvent("pointerdown", { clientX: 180, clientY: 40, bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true }),
  );
  card?.dispatchEvent(
    new window.PointerEvent("pointerup", { clientX: 40, clientY: 42, bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true }),
  );
  expect(skips).toEqual(["idea-1"]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("StackView ignores a mapped key while focus is in a textarea", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1", { note: "optional", answer: true })]))[0]!;
  const rules: unknown[] = [];
  const { target, instance, unmount, flushSync } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: () => {},
  });
  const textarea = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(textarea).not.toBeNull();
  textarea?.focus();
  flushSync();
  textarea?.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("StackView required note opens the answer area and does not rule", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1", { note: "required", answer: true })]))[0]!;
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: () => {},
  });
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  await settle();
  expect(rules).toEqual([]);
  expect(target.querySelector("textarea")).not.toBeNull();
  unmount(instance);
  target.remove();
});

test("StackView ignores Ctrl+Y, Meta+Y, Alt+Y, composing, and Process", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: () => {},
  });
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true }));
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", metaKey: true, bubbles: true }));
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", altKey: true, bubbles: true }));
  window.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "y", isComposing: true, bubbles: true }),
  );
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Process", bubbles: true }));
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("StackView Ctrl+Z undoes outside a text field and not inside a textarea", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1", { note: "optional", answer: true })]))[0]!;
  const undos: number[] = [];
  const { target, instance, unmount, flushSync } = await mountStack({
    item,
    onRule: () => {},
    onSkip: () => {},
    onUndo: () => {
      undos.push(1);
    },
  });
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
  expect(undos).toEqual([1]);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
  expect(undos).toEqual([1, 1]);
  const textarea = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(textarea).not.toBeNull();
  textarea?.focus();
  flushSync();
  textarea?.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }),
  );
  expect(undos).toEqual([1, 1]);
  unmount(instance);
  target.remove();
});

test("StackView key ruling carries the optional note typed in the answer area", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1", { note: "optional", answer: true })]))[0]!;
  const rules: Array<{ itemId: string; value: unknown; note: string | undefined }> = [];
  const { target, instance, unmount, flushSync, surfaces } = await mountStack({
    item,
    onRule: (itemId, ruling) => {
      rules.push({ itemId, value: ruling.value, note: ruling.note });
    },
    onSkip: () => {},
  });
  expect(target.querySelector("#v2-stack-note") === null).toBe(true);
  const textarea = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(textarea).not.toBeNull();
  typeNote(textarea!, "  ship it  ", flushSync);
  expect(surfaces.get("idea-1")?.draft.note).toBe("  ship it  ");
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec", note: "ship it" }]);
  unmount(instance);
  target.remove();
});

test("StackView required note with an empty draft does not rule and focuses the note field", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1", { note: "required", answer: true })]))[0]!;
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: () => {},
  });
  expect(target.querySelector("#v2-stack-note") === null).toBe(true);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  await settle();
  const textarea = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(rules).toEqual([]);
  expect(textarea).not.toBeNull();
  expect(document.activeElement === textarea).toBe(true);
  unmount(instance);
  target.remove();
});

test("StackView required note with a filled draft rules with that note", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1", { note: "required", answer: true })]))[0]!;
  const rules: Array<{ itemId: string; value: unknown; note: string | undefined }> = [];
  const { target, instance, unmount, flushSync } = await mountStack({
    item,
    onRule: (itemId, ruling) => {
      rules.push({ itemId, value: ruling.value, note: ruling.note });
    },
    onSkip: () => {},
  });
  const textarea = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(textarea).not.toBeNull();
  typeNote(textarea!, "needed context", flushSync);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec", note: "needed context" }]);
  unmount(instance);
  target.remove();
});

test("StackView shows All ruled after the last item is ruled and ignores keys there", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const states = new Map<string, RulingState>([
    ["idea-1", { status: "ruled", value: "promote_to_spec" }],
  ]);
  const { target, instance, unmount } = await mountStack({
    item,
    states,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: () => {},
  });
  expect(target.textContent).toContain("All ruled");
  expect(target.querySelector("[data-stack-card]") === null).toBe(true);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("StackView Review later items walks a skipped item and a key rules it", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: Array<{ itemId: string; value: unknown }> = [];
  const states = new Map<string, RulingState>([["idea-1", { status: "skipped", value: null }]]);
  const { target, instance, unmount, flushSync } = await mountStack({
    item,
    states,
    onRule: (itemId, ruling) => {
      rules.push({ itemId, value: ruling.value });
    },
    onSkip: () => {},
  });
  expect(target.textContent).toContain("All ruled");
  expect(target.textContent).toContain("1 to decide later");
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  expect(rules).toEqual([]);
  const button = [...target.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === "Review later items",
  );
  expect(button).toBeDefined();
  button?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  flushSync();
  expect(target.querySelector("[data-stack-card]")).not.toBeNull();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec" }]);
  unmount(instance);
  target.remove();
});

test("StackView Shift+Y rules a choice whose key is y", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: Array<{ itemId: string; value: unknown; note: string | undefined }> = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (itemId, ruling) => {
      rules.push({ itemId, value: ruling.value, note: ruling.note });
    },
    onSkip: () => {},
  });
  window.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Y", shiftKey: true, bubbles: true }),
  );
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec", note: undefined }]);
  unmount(instance);
  target.remove();
});

test("StackView pointercancel cancels a swipe without ruling or skipping", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const skips: string[] = [];
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  card?.dispatchEvent(
    new window.PointerEvent("pointerdown", { clientX: 180, clientY: 40, bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true }),
  );
  card?.dispatchEvent(
    new window.PointerEvent("pointercancel", { clientX: 40, clientY: 42, bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true }),
  );
  card?.dispatchEvent(
    new window.PointerEvent("pointerup", { clientX: 40, clientY: 42, bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true }),
  );
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("StackView does not start a swipe from a textarea", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1", { note: "optional", answer: true })]))[0]!;
  const skips: string[] = [];
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  const textarea = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(card).not.toBeNull();
  expect(textarea).not.toBeNull();
  textarea?.dispatchEvent(
    new window.PointerEvent("pointerdown", { clientX: 180, clientY: 40, bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true }),
  );
  card?.dispatchEvent(
    new window.PointerEvent("pointerup", { clientX: 40, clientY: 42, bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true }),
  );
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("StackView source keeps no noteDraft of its own", async () => {
  const source = readFileSync(join(import.meta.dir, "../src/ruling/v2/views/StackView.svelte"), "utf8");
  expect(source).not.toContain("noteDraft");
  expect(source).not.toContain("v2-stack-note");
});

async function mountHost(packet: PacketV2, touch = false): Promise<{
  target: HTMLElement;
  instance: unknown;
  unmount: (instance: unknown) => void;
  flushSync: (fn?: () => void) => void;
}> {
  installHappyDom();
  mkdirSync(clientOut, { recursive: true });
  compileClientCardTree(clientOut);
  const answersUrl = compileClientAnswers(clientOut);
  const { registerAnswerSurfaces } = (await import(answersUrl + "?t=" + Date.now())) as {
    registerAnswerSurfaces: () => void;
  };
  registerAnswerSurfaces();
  const { createItemSurface } = await loadSurfaceApi();
  const hostUrl = pathToFileURL(join(clientOut, "src/ruling/v2/views/ViewHost.svelte.js")).href;
  const { default: ViewHost } = (await import(hostUrl + "?t=" + Date.now())) as { default: unknown };
  const { mount, unmount, flushSync } = (await import(
    pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/index-client.js")).href
  )) as {
    mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown;
    unmount: (instance: unknown) => void;
    flushSync: (fn?: () => void) => void;
  };
  const items = loadItems(packet);
  const surfaces = surfacesFor(items, createItemSurface);
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(ViewHost, {
    target,
    props: {
      packet: { ...packet, items },
      surfaces,
      states: new Map(),
      touch,
      onRule: () => {},
      onSkip: () => {},
      onUndo: () => {},
    },
  });
  flushSync();
  return { target, instance, unmount, flushSync };
}

test("search narrows the list", async () => {
  const packet = packetOf(
    [
      choiceItem("keep-me", { title: "Alpha unique keep" }),
      choiceItem("drop-me", { title: "Beta other item" }),
    ],
    { views: [{ id: "list", type: "list" }], default_view: "list" },
  );
  const { target, instance, unmount, flushSync } = await mountHost(packet);
  const searchBtn = [...target.querySelectorAll("button")].find((btn) =>
    (btn.getAttribute("aria-label") ?? btn.textContent ?? "").includes("Search and filters"),
  );
  expect(searchBtn).toBeDefined();
  searchBtn?.click();
  flushSync();
  const input = target.querySelector('input[type="search"]') as HTMLInputElement | null;
  expect(input).not.toBeNull();
  if (input) {
    input.value = "Alpha unique";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    flushSync();
  }
  expect(target.textContent).toContain("Alpha unique keep");
  expect(target.textContent).not.toContain("Beta other item");
  unmount(instance);
  target.remove();
});

test("a facet filter narrows list, stack and board", async () => {
  const items = [
    choiceItem("deck-a", { title: "On deck A", facets: { deck: "alpha", severity: "clear" } }),
    choiceItem("deck-b", { title: "On deck B", facets: { deck: "beta", severity: "mild" } }),
  ];
  for (const type of ["list", "stack", "board"] as const) {
    const packet = packetOf(items, {
      views: [{ id: type, type }],
      default_view: type,
    });
    const { target, instance, unmount, flushSync } = await mountHost(packet);
    const searchBtn = [...target.querySelectorAll("button")].find((btn) =>
      (btn.getAttribute("aria-label") ?? btn.textContent ?? "").includes("Search and filters"),
    );
    searchBtn?.click();
    flushSync();
    const select = target.querySelector('select[aria-label="Filter by deck"]') as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    if (select) {
      select.value = "alpha";
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
      flushSync();
    }
    expect(target.textContent).toContain("On deck A");
    expect(target.textContent).not.toContain("On deck B");
    unmount(instance);
    target.remove();
  }
});

test("Escape and the backdrop close the search panel", async () => {
  const packet = packetOf([choiceItem("idea-1", { facets: { deck: "demo" } })], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const { target, instance, unmount, flushSync } = await mountHost(packet, true);
  const searchBtn = [...target.querySelectorAll("button")].find((btn) =>
    (btn.getAttribute("aria-label") ?? btn.textContent ?? "").includes("Search and filters"),
  );
  searchBtn?.click();
  flushSync();
  expect(target.querySelector('[role="dialog"]')).not.toBeNull();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flushSync();
  expect(target.querySelector('[aria-label="Search and filters"][role="dialog"]')).toBeNull();

  searchBtn?.click();
  flushSync();
  const backdrop = target.querySelector(".rl-backdrop") as HTMLElement | null;
  expect(backdrop).not.toBeNull();
  backdrop?.click();
  flushSync();
  expect(target.querySelector('[aria-label="Search and filters"][role="dialog"]')).toBeNull();
  unmount(instance);
  target.remove();
});

test("the phone search sheet takes focus when it opens and gives it back when it closes", async () => {
  const packet = packetOf([choiceItem("idea-1", { facets: { deck: "demo" } })], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const { target, instance, unmount, flushSync } = await mountHost(packet, true);
  const settle = async () => {
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const searchBtn = target.querySelector(".rl-search-btn") as HTMLElement;
  const close = {
    escape: () => window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    backdrop: () => (target.querySelector(".rl-backdrop") as HTMLElement).click(),
    button: () => (target.querySelector(".rl-sheet-close") as HTMLElement).click(),
  };
  for (const how of ["escape", "backdrop", "button"] as const) {
    searchBtn.focus();
    searchBtn.click();
    await settle();
    expect(document.activeElement).toBe(target.querySelector(".rl-sheet"));
    (target.querySelector('input[type="search"]') as HTMLElement).focus();
    close[how]();
    await settle();
    expect(target.querySelector(".rl-sheet")).toBeNull();
    expect(document.activeElement).toBe(searchBtn);
  }
  unmount(instance);
  target.remove();
});

test("StackView plain u undoes on the All ruled end state", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const undos: number[] = [];
  const states = new Map<string, RulingState>([
    ["idea-1", { status: "ruled", value: "promote_to_spec" }],
  ]);
  const { target, instance, unmount } = await mountStack({
    item,
    states,
    onRule: () => {},
    onSkip: () => {},
    onUndo: () => {
      undos.push(1);
    },
  });
  expect(target.textContent).toContain("All ruled");
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "u", bubbles: true }));
  expect(undos).toEqual([1]);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", bubbles: true }));
  expect(undos).toEqual([1, 1]);
  unmount(instance);
  target.remove();
});

test("StackView note_required_for blocks a listed key and swipe without ruling", async () => {
  const item = loadItems(
    packetOf([
      choiceItem("idea-1", {
        answer: true,
        choices: [
          { value: "keep", label: "Keep", key: "y", swipe: "right" },
          { value: "revise", label: "Revise", key: "n", swipe: "left" },
        ],
      }),
    ]),
  )[0]!;
  item.ruling = {
    ...item.ruling,
    kind: "choice",
    choices: [
      { value: "keep", label: "Keep", key: "y", swipe: "right" },
      { value: "revise", label: "Revise", key: "n", swipe: "left" },
    ],
    note_required_for: ["revise"],
  } as ItemV2["ruling"];
  const loaded = loadItems(packetOf([item]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount, surfaces } = await mountStack({
    item: loaded,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "n", bubbles: true }));
  await settle();
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  expect(target.textContent).toContain("A note is required.");
  const textarea = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(textarea).not.toBeNull();
  expect(document.activeElement === textarea).toBe(true);
  const card = target.querySelector("[data-stack-card]");
  card?.dispatchEvent(
    new window.PointerEvent("pointerdown", { clientX: 40, clientY: 40, bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true }),
  );
  card?.dispatchEvent(
    new window.PointerEvent("pointerup", { clientX: -40, clientY: 42, bubbles: true, pointerId: 1, pointerType: "touch", isPrimary: true }),
  );
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  expect(surfaces.get("idea-1")?.draft.noteError).toBe("A note is required.");
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  expect(rules).toEqual([{ value: "keep", note: undefined }]);
  unmount(instance);
  target.remove();
});

test("list and board keys obey note_required_for", async () => {
  const item = choiceItem("idea-1", {
    answer: true,
    choices: [
      { value: "keep", label: "Keep", key: "y", swipe: "right" },
      { value: "revise", label: "Revise", key: "n", swipe: "left" },
    ],
  });
  (item.ruling as { note_required_for?: string[] }).note_required_for = ["revise"];
  const packet = packetOf([item], {
    views: [
      { id: "list", type: "list" },
      { id: "board", type: "board" },
    ],
    default_view: "list",
  });
  const loaded = loadPacket(packet);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const { handleListBoardKey } = await import("../src/ruling/v2/views/view-keys");
  const { createItemSurface } = await loadSurfaceApi();
  installHappyDom();
  const surface = createItemSurface(loaded.packet.items[0]!, { mode: "triage", onAction: () => {} });
  const rules: unknown[] = [];
  const root = document.createElement("div");
  const field = document.createElement("textarea");
  root.appendChild(field);
  document.body.appendChild(root);
  handleListBoardKey(
    new window.KeyboardEvent("keydown", { key: "n", bubbles: true }),
    {
      current: loaded.packet.items[0]!,
      surface,
      root,
      onRule: (_id, ruling) => {
        rules.push(ruling);
      },
      onSkip: () => {},
      onUndo: () => {},
      onMove: () => {},
      onOpen: () => {},
    },
  );
  expect(rules).toEqual([]);
  expect(surface.draft.noteError).toBe("A note is required.");
  handleListBoardKey(
    new window.KeyboardEvent("keydown", { key: "y", bubbles: true }),
    {
      current: loaded.packet.items[0]!,
      surface,
      root,
      onRule: (_id, ruling) => {
        rules.push(ruling);
      },
      onSkip: () => {},
      onUndo: () => {},
      onMove: () => {},
      onOpen: () => {},
    },
  );
  expect(rules).toEqual([{ value: "keep", note: undefined }]);
  root.remove();
});

test("groupItems and sortItems ignore inherited facet:__proto__ and facet:constructor", async () => {
  const { groupItems, sortItems } = await loadViewModel();
  const items = loadItems(
    packetOf([
      choiceItem("idea-1", { facets: { deck: "alpha" } }),
      choiceItem("idea-2", { facets: { deck: "beta" } }),
    ]),
  );
  const groups = groupItems(items, new Map(), "facet:__proto__");
  expect(groups).toHaveLength(1);
  expect(groups[0]?.key).toBe("No __proto__");
  expect(groups[0]?.items.map((item) => item.item_id)).toEqual(["idea-1", "idea-2"]);
  const ctorGroups = groupItems(items, new Map(), "facet:constructor");
  expect(ctorGroups[0]?.key).toBe("No constructor");
  expect(sortItems(items, "facet:__proto__").map((item) => item.item_id)).toEqual(["idea-1", "idea-2"]);
});

function firePointer(
  target: EventTarget,
  type: string,
  init: {
    clientX: number;
    pointerId: number;
    pointerType: string;
    isPrimary: boolean;
    clientY?: number;
  },
): void {
  target.dispatchEvent(
    new window.PointerEvent(type, {
      bubbles: true,
      clientY: 40,
      ...init,
    }),
  );
}

function clearSelection(): void {
  window.getSelection()?.removeAllRanges();
}

function selectCardText(card: HTMLElement): void {
  const selection = window.getSelection();
  expect(selection).not.toBeNull();
  const range = document.createRange();
  range.selectNodeContents(card);
  selection!.removeAllRanges();
  selection!.addRange(range);
  expect(selection!.isCollapsed).toBe(false);
}

test("mouse drag right saves nothing", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", {
    clientX: 40,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  });
  firePointer(card!, "pointerup", {
    clientX: 180,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  unmount(instance);
  target.remove();
});

test("mouse drag left does not postpone", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", {
    clientX: 180,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  });
  firePointer(card!, "pointerup", {
    clientX: 40,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  });
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("touch drag right saves the right swipe", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: Array<{ itemId: string; value: unknown }> = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (itemId, ruling) => {
      rules.push({ itemId, value: ruling.value });
    },
    onSkip: () => {},
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", {
    clientX: 40,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  firePointer(card!, "pointerup", {
    clientX: 180,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec" }]);
  unmount(instance);
  target.remove();
});

test("pen drag left postpones", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const skips: string[] = [];
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", {
    clientX: 180,
    pointerId: 1,
    pointerType: "pen",
    isPrimary: true,
  });
  firePointer(card!, "pointerup", {
    clientX: 40,
    pointerId: 1,
    pointerType: "pen",
    isPrimary: true,
  });
  expect(skips).toEqual(["idea-1"]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("touch drag with selected text saves nothing", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  selectCardText(card!);
  firePointer(card!, "pointerdown", {
    clientX: 40,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  firePointer(card!, "pointerup", {
    clientX: 180,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  clearSelection();
  unmount(instance);
  target.remove();
});

test("a second finger lifting does not finish the first finger's swipe", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", {
    clientX: 180,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  firePointer(card!, "pointerdown", {
    clientX: 180,
    pointerId: 2,
    pointerType: "touch",
    isPrimary: false,
  });
  firePointer(card!, "pointerup", {
    clientX: 40,
    pointerId: 2,
    pointerType: "touch",
    isPrimary: false,
  });
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  firePointer(card!, "pointerup", {
    clientX: 40,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("unknown or empty pointerType saves nothing", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  for (const pointerType of ["", "unknown"]) {
    firePointer(card!, "pointerdown", {
      clientX: 180,
      pointerId: 1,
      pointerType,
      isPrimary: true,
    });
    firePointer(card!, "pointerup", {
      clientX: 40,
      pointerId: 1,
      pointerType,
      isPrimary: true,
    });
  }
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("pointercancel from the pointer that went down drops the swipe", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const skips: string[] = [];
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", {
    clientX: 180,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  firePointer(card!, "pointercancel", {
    clientX: 40,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  firePointer(card!, "pointerup", {
    clientX: 40,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("after a second finger's up is lost, the next single-finger swipe still works", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const skips: string[] = [];
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", {
    clientX: 180,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  firePointer(card!, "pointerdown", {
    clientX: 200,
    pointerId: 2,
    pointerType: "touch",
    isPrimary: false,
  });
  firePointer(card!, "pointerup", {
    clientX: 40,
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
  });
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  firePointer(card!, "pointerdown", {
    clientX: 180,
    pointerId: 3,
    pointerType: "touch",
    isPrimary: true,
  });
  firePointer(card!, "pointerup", {
    clientX: 40,
    pointerId: 3,
    pointerType: "touch",
    isPrimary: true,
  });
  expect(skips).toEqual(["idea-1"]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("finger down then pen drag saves nothing", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 2, pointerType: "pen", isPrimary: true });
  firePointer(card!, "pointerup", { clientX: 180, pointerId: 2, pointerType: "pen", isPrimary: true });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  firePointer(card!, "pointerup", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 3, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerup", { clientX: 180, pointerId: 3, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([{ value: "promote_to_spec", note: undefined }]);
  unmount(instance);
  target.remove();
});

test("pen down then finger drag saves nothing", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 1, pointerType: "pen", isPrimary: true });
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 2, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerup", { clientX: 180, pointerId: 2, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  firePointer(card!, "pointerup", { clientX: 40, pointerId: 1, pointerType: "pen", isPrimary: true });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  firePointer(card!, "pointerdown", { clientX: 180, pointerId: 3, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerup", { clientX: 40, pointerId: 3, pointerType: "touch", isPrimary: true });
  expect(skips).toEqual(["idea-1"]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("a second finger landing in the note field drops the swipe", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1", { note: "optional", answer: true })]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  const textarea = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(card).not.toBeNull();
  expect(textarea).not.toBeNull();
  firePointer(card!, "pointerdown", { clientX: 180, pointerId: 1, pointerType: "touch", isPrimary: true });
  firePointer(textarea!, "pointerdown", { clientX: 180, pointerId: 2, pointerType: "touch", isPrimary: false });
  firePointer(card!, "pointerup", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  firePointer(textarea!, "pointerup", { clientX: 40, pointerId: 2, pointerType: "touch", isPrimary: false });
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 3, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerup", { clientX: 180, pointerId: 3, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([{ value: "promote_to_spec", note: undefined }]);
  unmount(instance);
  target.remove();
});

test("a single pointer starting in the note field does not block the next swipe", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1", { note: "optional", answer: true })]))[0]!;
  const rules: unknown[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: () => {},
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  const textarea = target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(card).not.toBeNull();
  expect(textarea).not.toBeNull();
  firePointer(textarea!, "pointerdown", { clientX: 180, pointerId: 1, pointerType: "touch", isPrimary: true });
  firePointer(textarea!, "pointerup", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([]);
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 2, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerup", { clientX: 180, pointerId: 2, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([{ value: "promote_to_spec", note: undefined }]);
  unmount(instance);
  target.remove();
});

test("a swipe that began on the previous card does not apply to the next one", async () => {
  const items = loadItems(packetOf([choiceItem("idea-1"), choiceItem("idea-2")]));
  const { SvelteMap } = (await import(
    pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/reactivity/index-client.js")).href
  )) as {
    SvelteMap: new <K, V>() => Map<K, V>;
  };
  type States = NonNullable<Parameters<typeof mountStack>[0]["states"]>;
  const states = new SvelteMap<string, { status: string }>() as unknown as States;
  const rules: Array<{ itemId: string; value: unknown }> = [];
  const { target, instance, unmount, flushSync } = await mountStack({
    items,
    states,
    onRule: (itemId, ruling) => {
      rules.push({ itemId, value: ruling.value });
      (states as unknown as Map<string, { status: string }>).set(itemId, { status: "ruled" });
    },
    onSkip: () => {},
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  flushSync();
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec" }]);
  expect(target.textContent).toContain("idea-2 body");
  expect(target.querySelector("[data-stack-card]")).toBe(card);
  firePointer(card!, "pointerup", { clientX: 180, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec" }]);
  unmount(instance);
  target.remove();
});

test("pointercancel from another pointer does not finish or restart a swipe", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", { clientX: 180, pointerId: 1, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerdown", { clientX: 180, pointerId: 2, pointerType: "touch", isPrimary: false });
  firePointer(card!, "pointercancel", { clientX: 40, pointerId: 2, pointerType: "touch", isPrimary: false });
  firePointer(card!, "pointerup", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(skips).toEqual([]);
  expect(rules).toEqual([]);
  firePointer(card!, "pointerdown", { clientX: 180, pointerId: 3, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerup", { clientX: 40, pointerId: 3, pointerType: "touch", isPrimary: true });
  expect(skips).toEqual(["idea-1"]);
  expect(rules).toEqual([]);
  unmount(instance);
  target.remove();
});

test("a second finger on the card after a first finger outside saves nothing", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(document.body, "pointerdown", { clientX: 10, pointerId: 1, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 2, pointerType: "touch", isPrimary: false });
  firePointer(card!, "pointerup", { clientX: 180, pointerId: 2, pointerType: "touch", isPrimary: false });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  firePointer(document.body, "pointerup", { clientX: 10, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  unmount(instance);
  target.remove();
});

test("a second finger outside the card drops a swipe that started on the card", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  firePointer(document.body, "pointerdown", { clientX: 10, pointerId: 2, pointerType: "touch", isPrimary: false });
  firePointer(card!, "pointerup", { clientX: 180, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  firePointer(document.body, "pointerup", { clientX: 10, pointerId: 2, pointerType: "touch", isPrimary: false });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  unmount(instance);
  target.remove();
});

test("a one-finger swipe on the card still saves", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: Array<{ itemId: string; value: unknown }> = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (itemId, ruling) => {
      rules.push({ itemId, value: ruling.value });
    },
    onSkip: () => {},
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  firePointer(card!, "pointerup", { clientX: 180, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec" }]);
  unmount(instance);
  target.remove();
});

test("a one-finger drag that starts outside the card saves nothing", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  firePointer(document.body, "pointerdown", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  firePointer(document.body, "pointerup", { clientX: 180, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  unmount(instance);
  target.remove();
});

test("a swipe that starts on the card and ends off it still uses the horizontal distance", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: Array<{ itemId: string; value: unknown }> = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (itemId, ruling) => {
      rules.push({ itemId, value: ruling.value });
    },
    onSkip: () => {},
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
  firePointer(document.body, "pointerup", { clientX: 180, pointerId: 1, pointerType: "touch", isPrimary: true });
  expect(rules).toEqual([{ itemId: "idea-1", value: "promote_to_spec" }]);
  unmount(instance);
  target.remove();
});

test("window pointer listeners are gone after StackView is removed", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const added: Array<{ type: string; capture: boolean }> = [];
  const removed: Array<{ type: string; capture: boolean }> = [];
  const origAdd = window.addEventListener.bind(window);
  const origRemove = window.removeEventListener.bind(window);
  const captureOf = (opts?: boolean | AddEventListenerOptions): boolean =>
    opts === true || (typeof opts === "object" && opts !== null && opts.capture === true);
  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | AddEventListenerOptions,
  ) => {
    if (type === "pointerdown" || type === "pointerup" || type === "pointercancel") {
      added.push({ type, capture: captureOf(opts) });
    }
    return origAdd(type, listener, opts);
  }) as typeof window.addEventListener;
  window.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | EventListenerOptions,
  ) => {
    if (type === "pointerdown" || type === "pointerup" || type === "pointercancel") {
      removed.push({ type, capture: captureOf(opts) });
    }
    return origRemove(type, listener, opts);
  }) as typeof window.removeEventListener;
  try {
    const { target, instance, unmount } = await mountStack({
      item,
      onRule: (_itemId, ruling) => {
        rules.push(ruling);
      },
      onSkip: () => {},
    });
    expect(added.map((entry) => entry.type).sort()).toEqual(["pointercancel", "pointerdown", "pointerup"]);
    expect(added.every((entry) => entry.capture)).toBe(true);
    unmount(instance);
    target.remove();
    expect(removed.map((entry) => entry.type).sort()).toEqual(["pointercancel", "pointerdown", "pointerup"]);
    expect(removed.every((entry) => entry.capture)).toBe(true);
    const leftover = document.createElement("div");
    leftover.setAttribute("data-stack-card", "");
    document.body.appendChild(leftover);
    firePointer(leftover, "pointerdown", { clientX: 40, pointerId: 1, pointerType: "touch", isPrimary: true });
    firePointer(leftover, "pointerup", { clientX: 180, pointerId: 1, pointerType: "touch", isPrimary: true });
    expect(rules).toEqual([]);
    leftover.remove();
  } finally {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
  }
});

test("an option detail shows under its label in the stack, list and board views", async () => {
  const choices = [
    { value: "keep", label: "Keep", key: "y", detail: "Costs 2 hours" },
    { value: "revise", label: "Revise", key: "n" },
  ];
  const views: Array<{ id: string; type: "stack" | "list" | "board"; group_by?: string }> = [
    { id: "stack", type: "stack" },
    { id: "list", type: "list" },
    { id: "board", type: "board", group_by: "ruling" },
  ];
  for (const view of views) {
    const items = loadItems(
      packetOf([choiceItem("cost-a", { answer: true, choices }), choiceItem("cost-b", { answer: true, choices })], {
        views: [view],
        default_view: view.id,
      }),
    );
    const { target, instance, unmount } = await mountHost(
      packetOf(items, { views: [view], default_view: view.id }),
      view.type === "stack",
    );
    await settle();
    const html = target.innerHTML;
    const shown = html.match(/Costs 2 hours/g) ?? [];
    expect(shown.length).toBeGreaterThan(0);
    const describedBy = [...html.matchAll(/<button[^>]*aria-describedby="([^"]+)"[^>]*>/g)].map((m) => m[1]!);
    expect(describedBy.length).toBe(shown.length);
    expect(new Set(describedBy).size).toBe(describedBy.length);
    for (const id of describedBy) {
      const described = [...target.querySelectorAll("*")].find((node) => node.id === id);
      expect(described?.textContent).toBe("Costs 2 hours");
    }
    expect(html).not.toMatch(/<button[^>]*aria-describedby="[^"]*"[^>]*>Revise</);
    unmount(instance);
    target.remove();
  }
});

test("pen down with no up, then pen down outside the card, then pen up: a stale swipe saves nothing", async () => {
  const item = loadItems(packetOf([choiceItem("idea-1")]))[0]!;
  const rules: unknown[] = [];
  const skips: string[] = [];
  const { target, instance, unmount } = await mountStack({
    item,
    onRule: (_itemId, ruling) => {
      rules.push(ruling);
    },
    onSkip: (itemId) => {
      skips.push(itemId);
    },
  });
  const card = target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  firePointer(card!, "pointerdown", {
    clientX: 40,
    pointerId: 7,
    pointerType: "pen",
    isPrimary: true,
  });
  firePointer(document.body, "pointerdown", {
    clientX: 40,
    pointerId: 7,
    pointerType: "pen",
    isPrimary: true,
  });
  firePointer(card!, "pointerup", {
    clientX: 180,
    pointerId: 7,
    pointerType: "pen",
    isPrimary: true,
  });
  expect(rules).toEqual([]);
  expect(skips).toEqual([]);
  unmount(instance);
  target.remove();
});
