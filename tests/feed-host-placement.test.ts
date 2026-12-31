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
  tabsAt: "bottom" | "top" | "side" | undefined;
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
  // A test that failed before it unmounted must not leave its DOM for the queries of the next one.
  for (const old of targets.splice(0)) old.remove();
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

// Let the microtasks that the effect schedules (tick().then) run before checking focus.
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}
const inside = (selector: string): boolean => {
  const active = document.activeElement;
  return !!active && !!document.querySelector(selector)?.contains(active);
};

test("opening the side panel moves focus into it, and closing gives focus back to the note", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = false;
  state.tabsAt = "side";
  flush();
  const note = document.getElementById("note") as HTMLTextAreaElement;
  note.focus();
  type(note, "a note");
  state.toolsOpen = true;
  flush();
  await settle();
  expect(inside(".rl-host-panel")).toBe(true);
  state.toolsOpen = false;
  flush();
  await settle();
  expect(document.activeElement).toBe(note);
  expect(note.value).toBe("a note");
  svelte.unmount(instance);
});

test("a side panel does not take focus from a field outside it when the placement changes", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = false;
  state.tabsAt = "side";
  state.toolsOpen = true;
  flush();
  await settle();
  const note = document.getElementById("note") as HTMLTextAreaElement;
  note.focus();
  // Still wide: the panel is not modal, so the note keeps focus while the placement changes.
  state.tabsAt = "bottom";
  flush();
  await settle();
  expect(document.activeElement).toBe(note);
  svelte.unmount(instance);
});

test("when the open panel becomes a modal sheet, focus moves into it, and back to the note on close", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = false;
  state.tabsAt = "side";
  state.toolsOpen = true;
  flush();
  await settle();
  const note = document.getElementById("note") as HTMLTextAreaElement;
  note.focus();
  type(note, "a half-written note");
  // 1440 -> 820 with the note focused behind the panel
  state.narrow = true;
  state.tabsAt = "top";
  flush();
  await settle();
  expect(inside(".rl-sheet")).toBe(true);
  expect(document.activeElement).not.toBe(note);
  state.toolsOpen = false;
  flush();
  await settle();
  expect(document.activeElement).toBe(note);
  expect(note.value).toBe("a half-written note");
  svelte.unmount(instance);
});

test("with no field focused, the panel keeps focus through 1440 -> 820 -> 1440 -> 820, in one step or two", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = false;
  state.tabsAt = "side";
  state.toolsOpen = true;
  flush();
  await settle();
  expect(inside(".rl-host-panel")).toBe(true);
  // one step: narrow and tabsAt together
  state.narrow = true;
  state.tabsAt = "top";
  flush();
  await settle();
  expect(inside(".rl-sheet")).toBe(true);
  state.narrow = false;
  state.tabsAt = "side";
  flush();
  await settle();
  expect(inside(".rl-host-panel")).toBe(true);
  // two steps: narrow first, then the placement
  state.narrow = true;
  flush();
  await settle();
  state.tabsAt = "top";
  flush();
  await settle();
  expect(inside(".rl-sheet")).toBe(true);
  svelte.unmount(instance);
});

test("crossing a width breakpoint rebuilds the tab bar, and focus goes to the same tab", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = true;
  state.tabsAt = "bottom";
  flush();
  const tab = document.querySelector(".rl-tab") as HTMLElement;
  tab.focus();
  expect(document.activeElement).toBe(tab);
  state.tabsAt = "top";
  flush();
  await settle();
  const now = document.activeElement as HTMLElement | null;
  expect(now?.tagName).toBe("BUTTON");
  expect(now?.textContent?.trim()).toBe("A");
  expect(now?.isConnected).toBe(true);
  expect(now === tab).toBe(false);
  svelte.unmount(instance);
});

test("crossing 600 px rebuilds the search button (text in the bar, icon only in the toolbar): focus stays on it", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = true;
  state.tabsAt = "top";
  state.toolsOpen = false;
  flush();
  const search = document.querySelector(".rl-search-btn") as HTMLElement;
  expect(search).not.toBeNull();
  search.focus();
  state.tabsAt = "bottom";
  flush();
  await settle();
  const now = document.activeElement as HTMLElement | null;
  expect(now?.className ?? "").toContain("rl-search-btn");
  expect(now === search).toBe(false);
  expect(now?.isConnected).toBe(true);
  svelte.unmount(instance);
});

// --- closing returns focus (each of these fails at d6e8ae9) -------------------------------------

test("closing the sheet by its backdrop returns focus to the search button, typed or not, at either placement", async () => {
  for (const tabsAt of ["bottom", "top"] as const) {
    for (const typed of [false, true]) {
      const { state, instance, flush } = mountHarness();
      state.narrow = true;
      state.tabsAt = tabsAt;
      flush();
      const search = document.querySelector(".rl-search-btn") as HTMLElement;
      search.focus();
      state.toolsOpen = true;
      flush();
      await settle();
      if (typed) type(document.getElementById("filter") as HTMLInputElement, "owner");
      // a pointer press focuses the backdrop before its click closes the sheet
      const backdrop = document.querySelector(".rl-backdrop") as HTMLElement;
      backdrop.focus();
      backdrop.click();
      flush();
      await settle();
      expect(state.toolsOpen, `${tabsAt} typed=${typed}`).toBe(false);
      expect(document.activeElement, `${tabsAt} typed=${typed}`).toBe(search);
      svelte.unmount(instance);
    }
  }
});

test("opened, then resized across 600 px, Escape returns focus to the search button that is there now", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = true;
  state.tabsAt = "bottom";
  flush();
  const search = document.querySelector(".rl-search-btn") as HTMLElement;
  search.focus();
  state.toolsOpen = true;
  flush();
  await settle();
  state.tabsAt = "top"; // 600 px: the tab bar, and its search button, are rebuilt
  flush();
  await settle();
  expect(inside(".rl-sheet")).toBe(true);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
  flush();
  await settle();
  const now = document.querySelector(".rl-search-btn");
  expect(now).not.toBe(search);
  expect(document.activeElement).toBe(now);
  svelte.unmount(instance);
});

test("opened, then resized across 1024 px into the side column, Escape returns focus to the rebuilt search button", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = true;
  state.tabsAt = "top";
  flush();
  const search = document.querySelector(".rl-search-btn") as HTMLElement;
  search.focus();
  state.toolsOpen = true;
  flush();
  await settle();
  state.narrow = false;
  state.tabsAt = "side";
  flush();
  await settle();
  expect(inside(".rl-host-panel")).toBe(true);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
  flush();
  await settle();
  // top and side render the bar in the same place, so this button may be the same element
  expect(document.activeElement).toBe(document.querySelector(".rl-search-btn"));
  expect(search.isConnected).toBe(true);
  svelte.unmount(instance);
});

test("a tab left without focus is not restored to a same-text button on another card after a resize", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = true;
  state.tabsAt = "top";
  flush();
  const tab = document.querySelector(".rl-tab") as HTMLElement; // "A"
  tab.focus();
  // focus leaves to nothing (a click on empty space)
  (document.activeElement as HTMLElement).blur();
  flush();
  // to the bottom: the content, with its "A" card button, now comes before the tab bar
  state.tabsAt = "bottom";
  flush();
  await settle();
  const now = document.activeElement as HTMLElement | null;
  expect(now?.id).not.toBe("card-a");
  expect(now && document.getElementById("content")?.contains(now)).toBeFalsy();
  svelte.unmount(instance);
});

test("a focused tab or search button keeps focus through a chain of resizes, also when a step rebuilds nothing", async () => {
  type Step = { narrow: boolean; tabsAt: "bottom" | "top" | "side" };
  const phone: Step = { narrow: true, tabsAt: "bottom" };
  const tablet: Step = { narrow: true, tabsAt: "top" };
  const wide: Step = { narrow: false, tabsAt: "side" };
  for (const selector of [".rl-tab", ".rl-search-btn"]) {
    for (const chain of [[phone, wide], [wide, phone, wide], [tablet, wide, phone]]) {
      const { state, instance, flush } = mountHarness();
      Object.assign(state, chain[0]);
      flush();
      await settle();
      document.querySelector<HTMLElement>(selector)!.focus();
      for (const step of chain.slice(1)) {
        // The two width queries report one after the other.
        state.narrow = step.narrow;
        flush();
        await settle();
        state.tabsAt = step.tabsAt;
        flush();
        await settle();
        expect(document.activeElement === document.querySelector(selector), `${selector} at ${step.tabsAt}`).toBe(true);
      }
      svelte.unmount(instance);
    }
  }
});

test("a note left by a click on empty space is not where closing the side panel goes", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = false;
  state.tabsAt = "side";
  flush();
  document.querySelector<HTMLElement>(".rl-search-btn")!.focus();
  state.toolsOpen = true;
  flush();
  await settle();
  const note = document.getElementById("note")!;
  note.focus();
  note.blur();
  await settle();
  state.toolsOpen = false;
  flush();
  await settle();
  expect(document.activeElement === document.querySelector(".rl-search-btn")).toBe(true);
  svelte.unmount(instance);
});

test("closing search gives focus back without scrolling the page", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = true;
  state.tabsAt = "top";
  flush();
  const search = document.querySelector<HTMLElement>(".rl-search-btn")!;
  search.focus();
  state.toolsOpen = true;
  flush();
  await settle();
  const calls: (FocusOptions | undefined)[] = [];
  const focus = search.focus.bind(search);
  search.focus = (options?: FocusOptions) => {
    calls.push(options);
    focus(options);
  };
  state.toolsOpen = false;
  flush();
  await settle();
  expect(calls).toEqual([{ preventScroll: true }]);
  svelte.unmount(instance);
});

test("without a placement, a sheet that becomes the wide panel gives focus back to the search button", async () => {
  const { state, instance, flush } = mountHarness();
  state.narrow = true;
  state.tabsAt = undefined;
  flush();
  document.querySelector<HTMLElement>(".rl-search-btn")!.focus();
  state.toolsOpen = true;
  flush();
  await settle();
  state.narrow = false;
  flush();
  await settle();
  expect(document.activeElement === document.querySelector(".rl-search-btn")).toBe(true);
  svelte.unmount(instance);
});

test("closing search does not give focus to a button that was scrolled out of view", async () => {
  for (const [top, target] of [[-2000, ".rl-search-btn"], [5000, ".rl-search-btn"], [100, "#card-a"]] as const) {
    const { state, instance, flush } = mountHarness();
    state.narrow = false;
    state.tabsAt = "side";
    state.toolsOpen = true;
    flush();
    await settle();
    const answer = document.getElementById("card-a")!;
    answer.focus();
    document.getElementById("filter")!.focus();
    answer.getBoundingClientRect = () => ({ top, bottom: top + 44, left: 0, right: 100 }) as DOMRect;
    state.toolsOpen = false;
    flush();
    await settle();
    expect(document.activeElement === document.querySelector(target), `button at ${top}`).toBe(true);
    svelte.unmount(instance);
  }
});

test("widening in two steps, narrow first, keeps focus in the search field or the panel", async () => {
  for (const field of [true, false]) {
    const { state, instance, flush } = mountHarness();
    state.narrow = true;
    state.tabsAt = "top";
    state.toolsOpen = true;
    flush();
    await settle();
    if (field) document.getElementById("filter")!.focus();
    state.narrow = false;
    flush();
    await settle();
    state.tabsAt = "side";
    flush();
    await settle();
    expect(inside(".rl-host-panel"), `field=${field}`).toBe(true);
    if (field) expect(document.activeElement === document.getElementById("filter")).toBe(true);
    svelte.unmount(instance);
  }
});
