import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plugin } from "bun";
import { compile } from "svelte/compiler";
import { createRawSnippet } from "svelte";
import { render } from "svelte/server";
import { SWIPE_PX, keysBlockedByTarget, swipeDirection } from "../src/ui/layout";

plugin({
  name: "svelte-server-compile",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const { js } = compile(source, { filename: path, generate: "server" });
      return { contents: js.code, loader: "js" };
    });
  },
});

const root = join(import.meta.dir, "..");
const snip = (text: string) => createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));

async function renderHost(props: Record<string, unknown>): Promise<string> {
  const { default: FeedHost } = await import("../src/ui/components/FeedHost.svelte");
  return render(FeedHost as never, {
    props: {
      tabs: [
        { key: "now", label: "Now" },
        { key: "done", label: "Done" },
      ],
      activeTab: "now",
      onTab: () => {},
      narrow: true,
      children: snip("CONTENT"),
      ...props,
    },
  }).body;
}

for (const narrow of [true, false]) {
  const name = narrow ? "narrow" : "wide";

  test(`${name}: tabs without counts show no count, and no tools means no search button`, async () => {
    const html = await renderHost({ narrow });
    expect(html).toContain("CONTENT");
    expect(html).toContain('<span class="rl-tab-label">Now</span>');
    expect(html).not.toContain("rl-tab-count");
    expect(html).not.toContain("rl-search-btn");
    expect(html).toContain('aria-label="Sections"');
    expect(html).toContain(narrow ? 'class="rl-toolbar"' : 'class="rl-host-tabs"');
  });

  test(`${name}: tools give a search button, and the tools stay out of the page until opened`, async () => {
    const closed = await renderHost({ narrow, tools: snip("TOOLS") });
    expect(closed).toContain('aria-label="Search and filters"');
    expect(closed).not.toContain("TOOLS");
    expect(closed).not.toContain('role="dialog"');
    const open = await renderHost({ narrow, tools: snip("TOOLS"), toolsOpen: true });
    expect(open).toContain("TOOLS");
    expect(open).toContain('role="dialog"');
    expect(open).toContain(narrow ? 'class="rl-sheet"' : 'class="rl-host-panel"');
  });
}

// The tab placement. Without `tabsAt` the frame is the old one, so `bottom` must render the same markup.
for (const narrow of [true, false]) {
  // The markup the frame rendered at d6637bb, before `tabsAt` existed (fixtures/feed-host, generated
  // from that commit with the same props). The new template adds `{#if}` blocks, so Svelte's block
  // markers and the whitespace between tags differ; elements, attributes and text must not.
  const normalize = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, "").replace(/>\s+</g, "><");
  test(`${narrow ? "narrow" : "wide"}: tabsAt bottom renders the frame as it was at d6637bb`, async () => {
    const stored = readFileSync(join(root, "fixtures/feed-host", `frame-${narrow ? "narrow" : "wide"}.html`), "utf8");
    const bottom = await renderHost({ narrow, tools: snip("TOOLS"), tabsAt: "bottom" });
    expect(normalize(bottom)).toBe(normalize(stored));
    expect(stored.indexOf("CONTENT")).toBeLessThan(stored.indexOf("rl-tabbar"));
  });
}

test("tabsAt top: a sticky bar before the content, search in the bar, the sheet when open", async () => {
  const closed = await renderHost({ narrow: true, tabsAt: "top", tools: snip("TOOLS") });
  expect(closed).toMatch(/class="rl-host rl-root rl-narrow rl-host-top"/);
  expect(closed).toContain('class="rl-host-bar"');
  expect(closed).toContain("rl-tabbar-bar");
  expect(closed.indexOf("rl-host-bar")).toBeLessThan(closed.indexOf("CONTENT"));
  expect(closed).toContain('aria-label="Search and filters"');
  expect(closed).not.toContain("TOOLS");
  const open = await renderHost({ narrow: true, tabsAt: "top", tools: snip("TOOLS"), toolsOpen: true });
  expect(open).toContain('class="rl-sheet"');
  expect(open).not.toContain("rl-host-panel");
});

test("tabsAt side: a column before the content, the search button under the tabs, the panel in the column", async () => {
  const closed = await renderHost({ narrow: false, tabsAt: "side", tools: snip("TOOLS") });
  expect(closed).toContain("rl-host-side");
  expect(closed).toContain('class="rl-host-tabs"');
  expect(closed.indexOf("rl-host-tabs")).toBeLessThan(closed.indexOf("CONTENT"));
  expect(closed.indexOf("rl-tabs")).toBeLessThan(closed.indexOf("rl-search-btn"));
  expect(closed).toContain("rl-search-btn-rail");
  expect(closed).not.toContain("TOOLS");
  const open = await renderHost({ narrow: false, tabsAt: "side", tools: snip("TOOLS"), toolsOpen: true });
  expect(open).toContain('class="rl-host-panel"');
  expect(open.indexOf("rl-host-panel")).toBeLessThan(open.indexOf("CONTENT"));
  expect(open).toContain("TOOLS");
});

test("a tab given a count shows it, and the frame takes extra classes", async () => {
  const html = await renderHost({ tabs: [{ key: "now", label: "Now", count: 3 }], class: "my-page" });
  expect(html).toMatch(/<span class="rl-tab-count">3<\/span>/);
  expect(html).toMatch(/class="my-page rl-host rl-root rl-narrow"/);
});

test("the stack card wraps its content and marks itself", async () => {
  const { default: StackCard } = await import("../src/ui/components/StackCard.svelte");
  const html = render(StackCard as never, { props: { class: "extra", children: snip("CARD") } }).body;
  expect(html).toContain('class="rl-stack-card extra"');
  expect(html).toContain("data-stack-card");
  expect(html).toContain("CARD");
});

test("a swipe needs SWIPE_PX of sideways travel", () => {
  expect(SWIPE_PX).toBe(48);
  expect(swipeDirection(48)).toBe("right");
  expect(swipeDirection(-48)).toBe("left");
  expect(swipeDirection(47)).toBeNull();
  expect(swipeDirection(-47)).toBeNull();
});

test("keys and swipes do nothing in a text field", () => {
  expect(keysBlockedByTarget(null)).toBe(false);
  expect(keysBlockedByTarget({ tagName: "TEXTAREA" } as unknown as EventTarget)).toBe(true);
  expect(keysBlockedByTarget({ tagName: "DIV", closest: () => null } as unknown as EventTarget)).toBe(false);
  expect(keysBlockedByTarget({ tagName: "SPAN", closest: () => ({}) } as unknown as EventTarget)).toBe(true);
});

test("the ui module imports nothing from ruling", () => {
  for (const f of [
    "index.ts",
    "layout.ts",
    "types.ts",
    "components/FeedHost.svelte",
    "components/FeedCard.svelte",
    "components/StackCard.svelte",
    "components/TabBar.svelte",
  ]) {
    const src = readFileSync(join(root, "src/ui", f), "utf8");
    expect(src).not.toMatch(/from\s+["'][^"']*ruling/);
  }
});

test("ui.css holds the frame, tabs, sheet and cards; ruling.css holds none of them", () => {
  const ui = readFileSync(join(root, "src/styles/ui.css"), "utf8");
  const ruling = readFileSync(join(root, "src/styles/ruling.css"), "utf8");
  for (const sel of [".rl-host", ".rl-host-main", ".rl-toolbar", ".rl-sheet", ".rl-card", ".rl-card-btn", ".rl-tab", ".rl-stack-card"]) {
    expect(ui).toContain(`\n${sel} {`);
    expect(ruling).not.toContain(`\n${sel} {`);
  }
  expect(ui).not.toContain("rl-choice");
  expect(ui).not.toContain("rl-progress");
  expect(ui).not.toContain(".rl-rail");
});

test("a tab with an href is a link, marked current with aria-current; a dot has no number", async () => {
  const html = await renderHost({
    tabs: [
      { key: "now", label: "Now", href: "#now" },
      { key: "inbox", label: "Inbox", href: "#inbox", dot: true, dotLabel: ", something is waiting" },
    ],
    activeTab: "now",
  });
  expect(html).toMatch(/<a class="rl-tab" href="#now" aria-current="page">/);
  expect(html).toMatch(/<a class="rl-tab" href="#inbox">/);
  expect(html).toContain('<span class="rl-tab-dot" aria-hidden="true"></span>');
  expect(html).toContain('<span class="rl-sr">, something is waiting</span>');
  expect(html).not.toContain("rl-tab-count");
  expect(html).not.toMatch(/<button[^>]*class="rl-tab"/);
});

test("ruling.css brings ui.css with it, so a page that imports only ruling.css keeps the card layout", () => {
  const ruling = readFileSync(join(root, "src/styles/ruling.css"), "utf8");
  // An @import after any other rule is ignored by browsers.
  expect(ruling.replace(/\/\*[\s\S]*?\*\//g, "").trimStart()).toMatch(/^@import "\.\/ui\.css";/);
});

test("the dot on the current tab uses the colour made for the filled tab", () => {
  const ui = readFileSync(join(root, "src/styles/ui.css"), "utf8");
  expect(ui).toMatch(
    /\.rl-tab\[aria-pressed="true"\] \.rl-tab-dot,\s*\.rl-tab\[aria-current="page"\] \.rl-tab-dot \{\s*background: var\(--on-accent\);/,
  );
});
