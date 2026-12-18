import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plugin } from "bun";
import { compile } from "svelte/compiler";
import { createRawSnippet } from "svelte";
import { render } from "svelte/server";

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
type Row = { id: string; text: string };
const rows: Row[] = [
  { id: "a", text: "Put up the shelf" },
  { id: "b", text: "Send the figure" },
];
const snip = (text: string) => createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));

async function renderFeed(props: Record<string, unknown>): Promise<string> {
  const { default: FeedLayout } = await import("../src/ui/components/FeedLayout.svelte");
  return render(FeedLayout as never, {
    props: {
      items: rows,
      tabs: [
        { key: "now", label: "Now" },
        { key: "done", label: "Done" },
      ],
      activeTab: "now",
      onTab: () => {},
      selectedId: null,
      onSelect: () => {},
      open: false,
      onBack: () => {},
      title: "Today",
      row: createRawSnippet((item: () => Row) => ({ render: () => `<span>${item().text}</span>` })),
      detail: snip("DETAIL"),
      ...props,
    },
  }).body;
}

for (const narrow of [true, false]) {
  test(`${narrow ? "narrow" : "wide"}: tabs without counts show no count, and no tools means no search button`, async () => {
    const html = await renderFeed({ narrow });
    expect(html).toContain('<span class="rl-tab-label">Now</span>');
    expect(html).not.toContain("rl-tab-count");
    expect(html).not.toContain("rl-search-btn");
    expect(html).not.toContain("rl-progress");
    expect(html).toContain('aria-label="Sections"');
    expect(html).toContain('aria-label="Feed"');
    expect(html).toContain("Put up the shelf");
    expect(html).toContain("Send the figure");
  });

  test(`${narrow ? "narrow" : "wide"}: without a head snippet the title is the heading`, async () => {
    const html = await renderFeed({ narrow });
    expect(html).toMatch(/<h1 class="rl-headline">Today<\/h1>/);
  });
}

test("a tab given a count shows it", async () => {
  const html = await renderFeed({
    narrow: false,
    tabs: [{ key: "now", label: "Now", count: 3 }],
  });
  expect(html).toMatch(/<span class="rl-tab-count">3<\/span>/);
});

test("the narrow open item has a back button and no position unless asked for", async () => {
  const plain = await renderFeed({ narrow: true, open: true, selectedId: "b" });
  expect(plain).toContain('aria-label="Back to the feed"');
  expect(plain).toContain("DETAIL");
  expect(plain).not.toContain("2 of 2");
  const withPos = await renderFeed({ narrow: true, open: true, selectedId: "b", position: true });
  expect(withPos).toContain("2 of 2");
});

test("tools give a search button; choices show on the current card only", async () => {
  const html = await renderFeed({
    narrow: false,
    selectedId: "b",
    tools: snip("TOOLS"),
    choices: createRawSnippet((item: () => Row) => ({ render: () => `<span>choose ${item().id}</span>` })),
  });
  expect(html).toContain('aria-label="Search and filters"');
  expect(html).toContain("choose b");
  expect(html).not.toContain("choose a");
});

test("an identity label gives the card a colour rail", async () => {
  const html = await renderFeed({ narrow: false, identityOf: (r: Row) => r.id });
  expect(html).toContain('class="rl-identity"');
  const none = await renderFeed({ narrow: false });
  expect(none).not.toContain('class="rl-identity"');
});

test("the ui module imports nothing from ruling", () => {
  for (const f of ["index.ts", "layout.ts", "types.ts", "components/FeedLayout.svelte", "components/FeedCard.svelte", "components/TabBar.svelte"]) {
    const src = readFileSync(join(root, "src/ui", f), "utf8");
    expect(src).not.toMatch(/from\s+["'][^"']*ruling/);
  }
});

test("ui.css holds the layout; ruling.css holds only the ruling additions", () => {
  const ui = readFileSync(join(root, "src/styles/ui.css"), "utf8");
  const ruling = readFileSync(join(root, "src/styles/ruling.css"), "utf8");
  for (const sel of [".rl-wide", ".rl-toolbar", ".rl-sheet", ".rl-card", ".rl-card-btn", ".rl-tab"]) {
    expect(ui).toContain(`${sel} {`);
    expect(ruling).not.toContain(`\n${sel} {`);
  }
  expect(ui).not.toContain("rl-choice");
  expect(ui).not.toContain("rl-progress");
});
