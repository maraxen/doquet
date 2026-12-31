import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plugin } from "bun";
import { compile } from "svelte/compiler";
import { installHappyDom } from "./helpers/happy-dom";

// Mounts FeedHost on the client, in memory, so that a change of `tabsAt` can be checked to keep the
// content element (and what was typed in it) instead of rebuilding it.
plugin({
  name: "svelte-client-in-memory",
  setup(build) {
    build.onResolve({ filter: /^svelte$/ }, () => ({
      path: join(import.meta.dir, "../node_modules/svelte/src/index-client.js"),
    }));
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const { js } = compile(readFileSync(path, "utf8"), { filename: path, generate: "client" });
      return { contents: js.code, loader: "js" };
    });
  },
});

installHappyDom();

type Harness = {
  tabsAt: "bottom" | "top" | "side";
  narrow: boolean;
  toolsOpen: boolean;
  query: string;
};

const { default: Harness } = (await import("./helpers/feed-host-harness.svelte")) as { default: unknown };
const svelte = (await import(join(import.meta.dir, "../node_modules/svelte/src/index-client.js"))) as {
  mount: (component: unknown, options: { target: Element }) => unknown;
  unmount: (instance: unknown) => void;
  flushSync: (fn?: () => void) => void;
};

const targets: HTMLElement[] = [];
afterAll(() => {
  for (const t of targets) t.remove();
});

function mountHarness(): { state: Harness; instance: unknown; flush: () => void } {
  const target = document.createElement("div");
  document.body.appendChild(target);
  targets.push(target);
  const instance = svelte.mount(Harness, { target });
  svelte.flushSync();
  const state = (globalThis as { __feedHost?: Harness }).__feedHost!;
  return { state, instance, flush: () => svelte.flushSync() };
}

function type(el: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new window.Event("input", { bubbles: true }));
}

test("changing tabsAt keeps the content element and the text typed in it", () => {
  const { state, instance, flush } = mountHarness();
  const content = document.getElementById("content")!;
  const note = document.getElementById("note") as HTMLTextAreaElement;
  note.focus();
  type(note, "a half-written note");
  for (const at of ["top", "side", "bottom", "side", "top"] as const) {
    state.tabsAt = at;
    flush();
    expect(document.getElementById("content")).toBe(content);
    expect(document.getElementById("note")).toBe(note);
    expect(note.value).toBe("a half-written note");
    expect(document.activeElement).toBe(note);
  }
  svelte.unmount(instance);
});

test("the placement moves the tab bar relative to the content, without moving the content", () => {
  const { state, instance, flush } = mountHarness();
  // Document order, from the element list (happy-dom does not implement compareDocumentPosition).
  const before = (a: string, b: string): boolean => {
    const all = [...document.querySelectorAll("*")];
    return all.indexOf(document.querySelector(a)!) < all.indexOf(document.querySelector(b)!);
  };
  state.tabsAt = "top";
  flush();
  expect(before(".rl-tabbar", ".rl-host-main")).toBe(true);
  state.tabsAt = "bottom";
  flush();
  expect(before(".rl-host-main", ".rl-tabbar")).toBe(true);
  svelte.unmount(instance);
});

test("search text survives a change of placement, and the open panel stays open", () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = false;
  state.tabsAt = "side";
  state.toolsOpen = true;
  flush();
  const filter = document.getElementById("filter") as HTMLInputElement;
  type(filter, "owner");
  state.tabsAt = "top";
  flush();
  expect(state.toolsOpen).toBe(true);
  expect(state.query).toBe("owner");
  expect((document.getElementById("filter") as HTMLInputElement).value).toBe("owner");
  svelte.unmount(instance);
});

test("focus stays in the search field when the placement changes, and the field keeps its text", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = false;
  state.tabsAt = "side";
  state.toolsOpen = true;
  flush();
  const filter = document.getElementById("filter") as HTMLInputElement;
  filter.focus();
  type(filter, "owner");
  // side -> top with a narrow screen: the panel becomes the sheet, a different branch of the template
  state.narrow = true;
  state.tabsAt = "top";
  flush();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  const now = document.getElementById("filter") as HTMLInputElement;
  expect(now.value).toBe("owner");
  const active = document.activeElement as HTMLElement | null;
  expect(active === now, `focus is on ${active?.tagName}#${active?.id}.${active?.className}`).toBe(true);
  svelte.unmount(instance);
});
