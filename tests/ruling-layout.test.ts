import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { plugin } from "bun";
import { compile } from "svelte/compiler";
import { createRawSnippet } from "svelte";
import { render } from "svelte/server";
import { FORBIDDEN_SHOW_KEYS } from "../src/ruling/blind-filter";
import {
  currentItemId,
  cycleIndex,
  identityIndex,
  initialNarrow,
  NARROW_QUERY,
  nextInTab,
} from "../src/ruling/layout";
import { groupQueue, TAB_ORDER, tabCounts } from "../src/ruling/queue-groups";
import type { AnswerStatus, BlindRulingItem, TriageRulingItem, WorkbenchSnapshot } from "../src/ruling/types";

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

test("identityIndex is stable and within 1..8", () => {
  for (const label of ["prose.feedback", "prose.rubric", "", "x"]) {
    const n = identityIndex(label);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(8);
    expect(identityIndex(label)).toBe(n);
  }
});

// --- helpers for rendering --------------------------------------------------------------

const binary = { kind: "binary", positive: "present", negative: "absent" } as const;

function triageItem(id: string, adapter = "prose.feedback"): TriageRulingItem {
  return {
    client_id: id,
    item_id: `item|${id}`,
    feature: "prose.feedback",
    adapter,
    inputs_sha256: "5".repeat(64),
    answer: binary,
    show: { text: `Text of ${id}.` },
  } as unknown as TriageRulingItem;
}

function blindItem(id: string): BlindRulingItem {
  return {
    client_id: id,
    feature: "prose.rubric",
    adapter: "prose.text",
    inputs_sha256: "a".repeat(64),
    answer_status: "unruled",
    answer: binary,
    show: { text: `Blind text of ${id}.` },
    facets: { deck: "demo", surface: "slide_text", adapter: "prose.text" },
  } as unknown as BlindRulingItem;
}

function snapshot(
  mode: "triage" | "blind",
  items: unknown[],
  answers: WorkbenchSnapshot["answers"],
): WorkbenchSnapshot {
  return {
    packet_v: 2,
    packet_id: "pkt-layout",
    epistemic_mode: mode,
    read_only: false,
    total_open_count: items.length,
    remaining_count: 0,
    items,
    revs: {},
    answers,
  } as unknown as WorkbenchSnapshot;
}

const answers: WorkbenchSnapshot["answers"] = {
  done_1: { answer: { value: "present" }, rev: 1 },
  later_1: { answer: { skipped: true }, skipped: true, rev: 1 },
};
const triageItems = ["open_1", "open_2", "done_1", "later_1"].map((id) => triageItem(id));

async function renderTriage(props: Record<string, unknown>): Promise<string> {
  const { default: TriageWorkbench } = await import("../src/ruling/components/TriageWorkbench.svelte");
  return render(TriageWorkbench, {
    props: { initialSnapshot: snapshot("triage", triageItems, answers), ...props },
  }).body;
}

async function renderBlind(props: Record<string, unknown>): Promise<string> {
  const { default: BlindWorkbench } = await import("../src/ruling/components/BlindWorkbench.svelte");
  const items = ["open_1", "open_2", "done_1", "later_1"].map(blindItem);
  return render(BlindWorkbench, {
    props: { initialSnapshot: snapshot("blind", items, answers), ...props },
  }).body;
}

function tabButtons(html: string): { label: string; pressed: string }[] {
  const nav = html.match(/<nav[^>]*aria-label="Ruling sections"[^>]*>([\s\S]*?)<\/nav>/);
  expect(nav).not.toBeNull();
  return [...nav![1]!.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)].map(
    (m) => ({ pressed: m[1]!, label: m[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }),
  );
}

function cards(html: string): string[] {
  return [...html.matchAll(/<article[^>]*>[\s\S]*?<\/article>/g)].map((m) => m[0]);
}

// --- 2. narrow: toolbar tabs and the feed ------------------------------------------------

test("narrow: the toolbar has three tabs with the tabCounts, and the feed lists only the active tab", async () => {
  const html = await renderTriage({ narrow: true });
  const tabs = tabButtons(html);
  expect(tabs.map((t) => t.label)).toEqual(["To rule 2", "Later 1", "Done 1"]);
  expect(tabs.map((t) => t.pressed)).toEqual(["true", "false", "false"]);
  const feed = cards(html);
  expect(feed).toHaveLength(2);
  expect(feed.join("")).toContain("Text of open_1.");
  expect(feed.join("")).toContain("Text of open_2.");
  expect(feed.join("")).not.toContain("Text of later_1.");
  expect(feed.join("")).not.toContain("Text of done_1.");
  expect(html).toContain("2 to rule");
  expect(html).toContain("1 of 4 done");
  expect(html).toContain('aria-label="Search and filters"');
  expect(html).toContain("wb-queue-groups");
});

test("narrow: the Later tab shows only the later items", async () => {
  const html = await renderTriage({ narrow: true, initialTab: "later" });
  expect(tabButtons(html).map((t) => t.pressed)).toEqual(["false", "true", "false"]);
  const feed = cards(html).join("");
  expect(feed).toContain("Text of later_1.");
  expect(feed).not.toContain("Text of open_1.");
  expect(html).toContain("1 for later");
});

test("an empty tab shows its short line", async () => {
  const html = await renderTriage({ narrow: true, initialTab: "done" });
  expect(html).toContain("1 done");
  const { default: RulingLayout } = await import("../src/ruling/components/RulingLayout.svelte");
  const snip = (text: string) =>
    createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));
  const empty = (activeTab: "open" | "later" | "done") =>
    render(RulingLayout as never, {
      props: {
        groups: [],
        activeTab,
        onTab: () => {},
        selectedId: null,
        onSelect: () => {},
        open: false,
        onBack: () => {},
        title: "T",
        progress: { done: 0, total: 0 },
        narrow: true,
        row: createRawSnippet(() => ({ render: () => "<span>row</span>" })),
        detail: snip("detail"),
        tools: snip("tools"),
        chrome: snip("chrome"),
      },
    }).body;
  expect(empty("open")).toContain("Nothing to rule.");
  expect(empty("later")).toContain("Nothing set aside.");
  expect(empty("done")).toContain("Nothing ruled yet.");
});

// --- 3. narrow: the open item view -------------------------------------------------------

test("narrow open item: back button, 'n of N' inside the tab, the detail, and the toolbar stays", async () => {
  const { default: RulingLayout } = await import("../src/ruling/components/RulingLayout.svelte");
  type Row = { id: string };
  const rows: Row[] = [{ id: "r1" }, { id: "r2" }, { id: "r3" }];
  const html = render(RulingLayout as never, {
    props: {
      groups: [{ key: "open", title: "To rule", tab: "To rule", items: rows }],
      activeTab: "open",
      onTab: () => {},
      selectedId: "r2",
      onSelect: () => {},
      open: true,
      onBack: () => {},
      title: "Packet",
      progress: { done: 0, total: 3 },
      narrow: true,
      row: createRawSnippet((item: () => Row) => ({ render: () => `<span>row ${item().id}</span>` })),
      detail: createRawSnippet(() => ({ render: () => '<div id="the-detail">DETAIL</div>' })),
      tools: createRawSnippet(() => ({ render: () => "<span>tools</span>" })),
      chrome: createRawSnippet(() => ({ render: () => "<span>chrome</span>" })),
    },
  }).body;
  expect(html).toContain('aria-label="Back to the feed"');
  expect(html).toContain("2 of 3");
  expect(html).toContain("DETAIL");
  expect(html).not.toContain("row r1");
  expect(html).toContain('aria-label="Ruling sections"');
});

test("narrow feed (not open) keeps the selected item current", async () => {
  const html = await renderTriage({ narrow: true });
  expect(html).not.toContain('aria-label="Back to the feed"');
  expect(html).not.toContain("DETAIL");
});

// --- 4. wide -----------------------------------------------------------------------------

test("wide: rail, feed and detail render together, and there is no back button", async () => {
  const html = await renderTriage({ narrow: false });
  expect(html).toContain('aria-label="Ruling sections"');
  expect(html).toContain('aria-label="Queue"');
  expect(html).toContain('aria-label="This item"');
  expect(html).toContain("Text of open_1.");
  expect(html).not.toContain('aria-label="Back to the feed"');
  expect(html).not.toContain('role="dialog"');
  expect(html).toContain('aria-label="Search and filters"');
  const rail = html.indexOf('aria-label="Ruling sections"');
  const feed = html.indexOf('aria-label="Queue"');
  const detail = html.indexOf('aria-label="This item"');
  expect(rail).toBeLessThan(feed);
  expect(feed).toBeLessThan(detail);
});

// --- 5. the search sheet -----------------------------------------------------------------

test("the tools are not in the page until the search button opens them", async () => {
  const closed = await renderTriage({ narrow: true });
  expect(closed).not.toContain('aria-label="Filter by deck"');
  expect(closed).not.toContain('role="dialog"');
});

test("the sheet is a labelled modal dialog with a close button, and it closes on Escape", () => {
  const src = readFileSync(root + "/src/ui/components/FeedLayout.svelte", "utf8");
  expect(src).toContain('role="dialog"');
  expect(src).toContain('aria-modal="true"');
  expect(src).toContain('aria-label="Search and filters"');
  expect(src).toMatch(/Escape/);
  expect(src).toContain("rl-backdrop");
});

// --- 6. blind ----------------------------------------------------------------------------

// The forbidden keys come from the blind filter itself, so the list cannot drift. "tag" is a common
// word and is checked as a whole word below.
const FORBIDDEN = [
  ...[...FORBIDDEN_SHOW_KEYS].filter((k) => k !== "tag"),
  "session_relayed",
  "open in editor",
  "data-tag",
];

for (const narrow of [true, false]) {
  test(`blind (${narrow ? "narrow" : "wide"}): no forbidden word, no identity rail, no -tag- class`, async () => {
    const html = await renderBlind({ narrow });
    const lower = html.toLowerCase();
    for (const word of FORBIDDEN) expect(lower).not.toContain(word);
    expect(html).not.toMatch(/\btag\b/i);
    expect(html).not.toContain("rl-identity");
    expect(html).not.toContain("--identity-");
    for (const m of html.matchAll(/class="([^"]*)"/g)) expect(m[1]).not.toContain("-tag-");
    expect(html).not.toContain("prose.text");
  });
}

test("triage cards carry an identity rail from the source label", async () => {
  const html = await renderTriage({ narrow: true });
  const n = identityIndex("prose.feedback");
  expect(html).toContain(`--identity-${n}`);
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

test("exactly the current card carries aria-current", async () => {
  const html = await renderTriage({ narrow: true });
  const feed = cards(html);
  expect(feed).toHaveLength(2);
  expect(feed[0]).toContain('aria-current="true"');
  expect(feed[1]).not.toContain("aria-current");
  expect((html.match(/aria-current="true"/g) ?? []).length).toBe(1);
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

async function renderLayoutWithFilters(narrow: boolean, activeFilterCount: number): Promise<string> {
  const { default: RulingLayout } = await import("../src/ruling/components/RulingLayout.svelte");
  const snip = (text: string) => createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));
  return render(RulingLayout as never, {
    props: {
      groups: [],
      activeTab: "open",
      onTab: () => {},
      selectedId: null,
      onSelect: () => {},
      open: false,
      onBack: () => {},
      title: "T",
      progress: { done: 0, total: 0 },
      narrow,
      activeFilterCount,
      row: snip("row"),
      detail: snip("detail"),
      tools: snip("tools"),
      chrome: snip("chrome"),
    },
  }).body;
}

test("active filters show on the search button while the tools are closed", async () => {
  const phone = await renderLayoutWithFilters(true, 2);
  expect(phone).toContain('aria-label="Search and filters (2 active)"');
  expect(phone).toMatch(/<span class="rl-search-badge">2<\/span>/);
  expect(phone).toContain("<svg");
  const desktop = await renderLayoutWithFilters(false, 3);
  expect(desktop).toContain("Search and filters (3 active)");
  const none = await renderLayoutWithFilters(true, 0);
  expect(none).not.toContain("rl-search-badge");
  expect(none).toContain('aria-label="Search and filters"');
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
  const src = readFileSync(root + "/src/ruling/components/TriageWorkbench.svelte", "utf8");
  expect(src).toContain('<label class="wb-checkbox-cell">');
});

test("RulingLayout and the shared layout import nothing from triage, blind or the editor link", () => {
  for (const f of [
    "src/ruling/components/RulingLayout.svelte",
    "src/ui/components/FeedLayout.svelte",
    "src/ui/components/FeedCard.svelte",
    "src/ui/components/TabBar.svelte",
  ]) {
    const src = readFileSync(join(root, f), "utf8");
    expect(src).not.toContain("triage-filter");
    expect(src).not.toContain("blind-filter");
    expect(src).not.toContain("WaiversPreview");
    expect(src).not.toContain("Open in Editor");
    expect(src).not.toContain("TriageWorkbench");
  }
});
