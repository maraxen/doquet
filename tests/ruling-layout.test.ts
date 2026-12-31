import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { plugin } from "bun";
import { compile, compileModule } from "svelte/compiler";
import { FORBIDDEN_SHOW_KEYS } from "../src/ruling/blind-filter";
import {
  currentItemId,
  cycleIndex,
  identityIndex,
  initialNarrow,
  NARROW_QUERY,
  nextInTab,
} from "../src/ruling/layout";
import { initialTabsAt, PHONE_QUERY, tabsAtForWidth, watchTabsAt } from "../src/ui/layout";
import { groupQueue, TAB_ORDER, tabCounts } from "../src/ruling/queue-groups";
import type { AnswerStatus } from "../src/ruling/types";
import type { PacketV2 } from "../src/ruling/v2/types";
import { loadOrThrow, renderV2List, renderV2Shell } from "./helpers/v2-ssr";

plugin({
  name: "svelte-server-compile",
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

const root = import.meta.dir + "/..";

// --- 1. pure helpers --------------------------------------------------------------------

test("tabCounts returns all three keys, with 0 for a dropped group", () => {
  const groups = groupQueue(
    [
      { id: "a", s: "unruled" },
      { id: "b", s: "unruled" },
      { id: "c", s: "ruled" },
    ],
    (r) => r.s as AnswerStatus,
  );
  expect(groups.map((g) => g.key)).toEqual(["open", "done"]);
  expect(tabCounts(groups)).toEqual({ open: 2, later: 0, done: 1 });
  expect(tabCounts([])).toEqual({ open: 0, later: 0, done: 0 });
  expect(TAB_ORDER.map((t) => t.tab)).toEqual(["To rule", "Later", "Done"]);
  expect(groups.map((g) => g.tab)).toEqual(["To rule", "Done"]);
});

test("currentItemId: selected, else first, else null", () => {
  const items = [{ id: "a" }, { id: "b" }];
  expect(currentItemId(items, "b")).toBe("b");
  expect(currentItemId(items, "zzz")).toBe("a");
  expect(currentItemId(items, null)).toBe("a");
  expect(currentItemId([], "b")).toBeNull();
});

test("initialNarrow handles a missing and a throwing matchMedia", () => {
  expect(initialNarrow()).toBe(false);
  expect(
    initialNarrow(() => {
      throw new Error("no");
    }),
  ).toBe(false);
  expect(initialNarrow((q) => ({ matches: q === NARROW_QUERY }))).toBe(true);
  expect(initialNarrow(() => ({ matches: false }))).toBe(false);
});

test("tabsAtForWidth: bottom under 600 px, top bar to 1023, side column from 1024", () => {
  expect(tabsAtForWidth(320)).toBe("bottom");
  expect(tabsAtForWidth(599)).toBe("bottom");
  expect(tabsAtForWidth(600)).toBe("top");
  expect(tabsAtForWidth(820)).toBe("top");
  expect(tabsAtForWidth(1023)).toBe("top");
  expect(tabsAtForWidth(1024)).toBe("side");
  expect(tabsAtForWidth(1920)).toBe("side");
});

test("initialTabsAt reads the two queries, and starts side when matchMedia is missing or throws", () => {
  expect(initialTabsAt()).toBe("side");
  expect(
    initialTabsAt(() => {
      throw new Error("no");
    }),
  ).toBe("side");
  expect(initialTabsAt((q) => ({ matches: q === PHONE_QUERY }))).toBe("bottom");
  expect(initialTabsAt((q) => ({ matches: q === NARROW_QUERY }))).toBe("top");
  expect(initialTabsAt(() => ({ matches: false }))).toBe("side");
});

test("the phone query is 599 px and the narrow query is unchanged at 1023 px", () => {
  expect(PHONE_QUERY).toBe("(max-width: 599px)");
  expect(NARROW_QUERY).toBe("(max-width: 1023px)");
});

test("watchTabsAt is a no-op without a window", () => {
  let calls = 0;
  const stop = watchTabsAt(() => {
    calls += 1;
  });
  expect(typeof stop).toBe("function");
  stop();
  expect(calls).toBe(0);
});

test("identityIndex is stable and within 1..8", () => {
  for (const label of ["prose.feedback", "prose.rubric", "", "x"]) {
    const n = identityIndex(label);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(8);
    expect(identityIndex(label)).toBe(n);
  }
});

// --- helpers for rendering --------------------------------------------------------------

function loadLayoutFixture(name: string): PacketV2 {
  return JSON.parse(readFileSync(root + "/fixtures/ruling/layout-v2/" + name, "utf8")) as PacketV2;
}

function triagePacket() {
  return loadLayoutFixture("triage.json");
}

function blindPacket() {
  return loadLayoutFixture("blind.json");
}

function tabButtons(html: string): { label: string; pressed: string }[] {
  const nav = html.match(/<nav[^>]*aria-label="Ruling sections"[^>]*>([\s\S]*?)<\/nav>/);
  expect(nav).not.toBeNull();
  return [...nav![1]!.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)].map(
    (m) => ({ pressed: m[1]!, label: m[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }),
  );
}

function cardBodyText(html: string): string {
  return [...html.matchAll(/<p class="a2ui-text">([\s\S]*?)<\/p>/g)]
    .map((match) => (match[1] ?? "").replace(/\s+/g, " ").trim())
    .join(" ");
}

// --- 2. v2 list groups and view tabs -----------------------------------------------------

test("list view groups items under To rule, Decide later and Done", async () => {
  const html = await renderV2List(loadOrThrow(triagePacket()));
  expect(html).toContain("To rule");
  expect(html).toContain("Decide later");
  expect(html).toContain("Done");
  expect(html).toContain("Text of open_1.");
  expect(html).toContain("Text of open_2.");
  expect(html).toContain("Text of later_1.");
  expect(html).toContain("Text of done_1.");
  expect(cardBodyText(html)).toContain("Text of open_1.");
  expect(html).toContain('aria-label="Search and filters"');
  expect(html).toContain("wb-queue-groups");
  const tabs = tabButtons(html);
  expect(tabs.map((t) => t.label)).toEqual(["List 4"]);
  expect(tabs.map((t) => t.pressed)).toEqual(["true"]);
});

test("the touch prop picks the placement: true is the bottom bar, false the side column", async () => {
  const phone = await renderV2Shell(loadOrThrow(triagePacket()), true);
  expect(phone).toContain("rl-toolbar");
  expect(phone).not.toContain("rl-host-side");
  const wide = await renderV2Shell(loadOrThrow(triagePacket()), false);
  expect(wide).toContain("rl-host-side");
  expect(wide).not.toContain("rl-toolbar");
  expect(wide.indexOf('class="rl-host-tabs"')).toBeLessThan(wide.indexOf('class="rl-host-main"'));
});

// The answer buttons' size container: a stylesheet-text check, since the layout is not computed here.
test("the answer block is the size container, and phones (under 600 px) keep two answer columns", () => {
  const css = readFileSync(join(root, "src/styles/ruling.css"), "utf8");
  expect(css).toMatch(/\.a2ui-choices \{\s*container-type: inline-size;\s*\}/);
  expect(css).toMatch(
    /@media \(min-width: 600px\) \{\s*@container \(max-width: 480px\) \{\s*\.a2ui-choices \.rl-choices-large \{\s*grid-template-columns: minmax\(0, 1fr\);/,
  );
});

test("narrow v2 host uses the toolbar tabs", async () => {
  const html = await renderV2Shell(loadOrThrow(triagePacket()), true);
  expect(html).toContain("rl-narrow");
  expect(html).toContain("rl-tabbar-toolbar");
  expect(html).toContain('aria-label="Search and filters"');
});

test("an empty list shows no group headings", async () => {
  const html = await renderV2List(
    loadOrThrow(loadLayoutFixture("empty.json")),
  );
  expect(html).not.toContain("To rule");
  expect(html).not.toContain("Decide later");
});

// --- 3. stack view ----------------------------------------------------------------------

test("stack view shows the current unruled item and not a back button", async () => {
  const html = await renderV2Shell(
    {
      ...loadOrThrow(triagePacket()),
      views: [{ id: "stack", type: "stack" }],
      default_view: "stack",
    },
    true,
  );
  expect(html).toContain("Text of open_1.");
  expect(cardBodyText(html)).toContain("Text of open_1.");
  expect(html).not.toContain("Text of open_2.");
  expect(html).not.toContain('aria-label="Back to the feed"');
  expect(html).toContain('aria-label="Ruling sections"');
});

// --- 4. wide -----------------------------------------------------------------------------

test("wide: view tabs and the current card render together, and there is no back button", async () => {
  const html = await renderV2Shell(loadOrThrow(triagePacket()), false);
  expect(html).toContain('aria-label="Ruling sections"');
  expect(html).toContain("Text of open_1.");
  expect(cardBodyText(html)).toContain("Text of open_1.");
  expect(html).not.toContain('aria-label="Back to the feed"');
  expect(html).not.toContain('role="dialog"');
  expect(html).toContain('aria-label="Search and filters"');
});

// --- 5. the search sheet -----------------------------------------------------------------

test("the tools are not in the page until the search button opens them", async () => {
  const closed = await renderV2Shell(loadOrThrow(triagePacket()), true);
  expect(closed).not.toContain('aria-label="Filter by deck"');
  expect(closed).not.toContain('role="dialog"');
});

test("TabBar still exposes the search button; the v2 host leaves the sheet closed", () => {
  const src = readFileSync(root + "/src/ui/components/TabBar.svelte", "utf8");
  expect(src).toContain('aria-label={searchLabel}');
  expect(src).toContain("Search and filters");
  // The frame gives the tabs a search button only when the page passes its tools, and the v2 host does.
  const frame = readFileSync(root + "/src/ui/components/FeedHost.svelte", "utf8");
  expect(frame).not.toContain("onSearch={() => {}}");
  expect(frame).toMatch(/onSearch=\{tools \? toggleTools : undefined\}/);
  const host = readFileSync(root + "/src/ruling/v2/views/ViewHost.svelte", "utf8");
  expect(host).toMatch(/\{#snippet tools\(\)\}\s*<FilterPanel/);
});

test("the sheet is a labelled modal dialog with a close button, and it closes on Escape", () => {
  const src = readFileSync(root + "/src/ui/components/FeedHost.svelte", "utf8");
  expect(src).toContain('role="dialog"');
  expect(src).toContain('aria-modal="true"');
  expect(src).toContain('aria-label="Search and filters"');
  expect(src).toMatch(/Escape/);
  expect(src).toContain("rl-backdrop");
});

// --- 6. blind ----------------------------------------------------------------------------

const FORBIDDEN = [
  ...[...FORBIDDEN_SHOW_KEYS].filter((k) => k !== "tag"),
  "session_relayed",
  "open in editor",
  "data-tag",
];

for (const narrow of [true, false]) {
  test(`blind (${narrow ? "narrow" : "wide"}): no forbidden word, no identity rail, no -tag- class`, async () => {
    const html = await renderV2Shell(loadOrThrow(blindPacket()), narrow);
    const lower = html.toLowerCase();
    for (const word of FORBIDDEN) expect(lower).not.toContain(word);
    expect(html).not.toMatch(/\btag\b/i);
    expect(html).not.toContain("rl-identity");
    expect(html).not.toContain("--identity-");
    for (const m of html.matchAll(/class="([^"]*)"/g)) expect(m[1]).not.toContain("-tag-");
    expect(html).not.toContain("prose.text");
  });
}

test("v2 list cards do not carry an identity rail", async () => {
  const html = await renderV2List(loadOrThrow(triagePacket()));
  expect(html).not.toContain("rl-identity");
  expect(html).not.toContain("--identity-");
});

test("no .svelte file under src uses a class name containing -tag-", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".svelte")) files.push(p);
    }
  };
  walk(join(root, "src"));
  expect(files.length).toBeGreaterThan(5);
  const offenders: string[] = [];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(/class(?::[\w-]+)?\s*=\s*(?:"([^"]*)"|\{[^}]*\})/g)) {
      if (m[0].includes("-tag-")) offenders.push(`${f}: ${m[0]}`);
    }
    for (const m of text.matchAll(/class:([\w-]+)/g)) {
      if (m[1]!.includes("-tag-")) offenders.push(`${f}: ${m[0]}`);
    }
    if (/\.[\w-]*-tag-[\w-]*\s*[{,]/.test(text)) offenders.push(`${f}: selector`);
  }
  expect(offenders).toEqual([]);
});

// --- 7. current card ---------------------------------------------------------------------

test("stack view marks the current card; list selects the first row on first paint", async () => {
  const stack = await renderV2Shell({
    ...loadOrThrow(triagePacket()),
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
  });
  expect(stack).toContain("data-stack-card");
  const list = await renderV2List(loadOrThrow(triagePacket()));
  expect(list).toContain('aria-current="true"');
  expect((list.match(/aria-current="true"/g) ?? []).length).toBe(1);
});

// --- fix round 1 -------------------------------------------------------------------------

test("nextInTab: next id, else the one before, else null", () => {
  expect(nextInTab(["a", "b", "c"], "a")).toBe("b");
  expect(nextInTab(["a", "b", "c"], "b")).toBe("c");
  expect(nextInTab(["a", "b", "c"], "c")).toBe("b");
  expect(nextInTab(["a"], "a")).toBeNull();
  expect(nextInTab([], "a")).toBeNull();
  expect(nextInTab(["a", "b"], "zzz")).toBeNull();
});

test("cycleIndex wraps in both directions and enters from outside", () => {
  expect(cycleIndex(3, 0, false)).toBe(1);
  expect(cycleIndex(3, 2, false)).toBe(0);
  expect(cycleIndex(3, 0, true)).toBe(2);
  expect(cycleIndex(3, 1, true)).toBe(0);
  expect(cycleIndex(3, -1, false)).toBe(0);
  expect(cycleIndex(3, -1, true)).toBe(2);
  expect(cycleIndex(0, -1, false)).toBe(-1);
});

test("the search button is present while the tools are closed", async () => {
  const phone = await renderV2Shell(loadOrThrow(triagePacket()), true);
  expect(phone).toContain('aria-label="Search and filters"');
  expect(phone).toContain("<svg");
  const desktop = await renderV2Shell(loadOrThrow(triagePacket()), false);
  expect(desktop).toContain("Search and filters");
  expect(phone).not.toContain("rl-search-badge");
});

test("the active tab uses the accent, not the rose, and the search button the keep fill", () => {
  const css = (readFileSync(root + "/src/styles/ui.css", "utf8") + readFileSync(root + "/src/styles/ruling.css", "utf8"));
  expect(css).toMatch(/\.rl-tab\[aria-pressed="true"\]\s*\{\s*background:\s*var\(--accent\);\s*color:\s*var\(--on-accent\);/);
  expect(css).toMatch(/\.rl-search-btn\s*\{[^}]*background:\s*var\(--verdict-keep\);[^}]*color:\s*var\(--on-verdict-keep\)/);
  expect(css).toMatch(/\.rl-search-btn\s*\{[^}]*min-width:\s*48px;[^}]*min-height:\s*48px/);
  expect(css).not.toMatch(/\.wb-(topbar|open-count|filters(?!-body))/);
});

test("the toolbar tabs fit a narrow screen: nowrap, tight padding, count as a corner badge", () => {
  const css = (readFileSync(root + "/src/styles/ui.css", "utf8") + readFileSync(root + "/src/styles/ruling.css", "utf8"));
  const rule = (sel: string) => {
    const m = css.match(new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
    expect(m).not.toBeNull();
    return m![1]!;
  };
  expect(rule(".rl-tab")).toMatch(/white-space:\s*nowrap/);
  expect(rule(".rl-tab")).toMatch(/min-height:\s*44px/);
  const tab = rule(".rl-tabbar-toolbar .rl-tabs .rl-tab");
  expect(tab).toMatch(/padding:\s*var\(--space-2\);/);
  expect(tab).toMatch(/flex:\s*1 1 0/);
  expect(tab).toMatch(/min-width:\s*0/);
  const count = rule(".rl-tabbar-toolbar .rl-tab-count");
  expect(count).toMatch(/position:\s*absolute/);
  expect(count).toMatch(/top:\s*calc\(var\(--space-0-5\) \* -1\)/);
  expect(count).toMatch(/background:\s*var\(--surface-high\);\s*color:\s*var\(--fg\);\s*border:\s*1px solid var\(--surface\)/);
  expect(rule('.rl-tabbar-toolbar .rl-tab[aria-pressed="true"] .rl-tab-count')).toMatch(
    /background:\s*var\(--accent-human\);\s*color:\s*var\(--on-accent-human\)/,
  );
  expect(rule(".rl-search-btn")).toMatch(/min-width:\s*48px/);
  expect(rule(".rl-toolbar")).toMatch(/left:\s*var\(--space-4\);[^}]*right:\s*var\(--space-4\)/);
});

test("the batch checkbox sits in a 44px label", () => {
  const css = (readFileSync(root + "/src/styles/ui.css", "utf8") + readFileSync(root + "/src/styles/ruling.css", "utf8"));
  expect(css).toMatch(/\.wb-checkbox-cell\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px/);
});

test("TabBar imports nothing from triage, blind or the editor link", () => {
  const src = readFileSync(join(root, "src/ui/components/TabBar.svelte"), "utf8");
  expect(src).not.toContain("triage-filter");
  expect(src).not.toContain("blind-filter");
  expect(src).not.toContain("WaiversPreview");
  expect(src).not.toContain("Open in Editor");
  expect(src).not.toContain("TriageWorkbench");
});
