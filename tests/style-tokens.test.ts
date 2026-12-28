import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const stylesDir = join(root, "src", "styles");
const fontsDir = join(root, "public", "assets", "fonts");
// The ruling sheet and the shared layout sheet are held to the same rules.
const ruling = readFileSync(join(stylesDir, "ui.css"), "utf8") + readFileSync(join(stylesDir, "ruling.css"), "utf8");
const tokens = readFileSync(join(stylesDir, "tokens.css"), "utf8");
const fontFaces = readFileSync(join(stylesDir, "fonts.css"), "utf8");
const manifest = JSON.parse(readFileSync(join(fontsDir, "manifest.json"), "utf8"));

// Split tokens.css into its blocks: the bare :root block first, then each
// selector block that follows. Returns [selector, body] pairs.
function blocks(css: string): Array<[string, string]> {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Array<[string, string]> = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bare)) !== null) {
    out.push([m[1].trim(), m[2]]);
  }
  return out;
}

function tokenNames(body: string): string[] {
  return [...body.matchAll(/(--[\w-]+)\s*:/g)].map((x) => x[1]).sort();
}

// Custom-property name -> raw value for one block body.
function declarations(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim());
  return out;
}

const allBlocks = blocks(tokens);
const bareRoot = declarations(allBlocks.find(([sel]) => sel === ":root")![1]);
const darkMedia = declarations(allBlocks.find(([sel]) => sel.includes('not([data-theme="light"])'))![1]);
const darkAttr = declarations(allBlocks.find(([sel]) => sel === ':root[data-theme="dark"]')![1]);
// Light lives on bare :root; dark is bare :root overridden by the dark attribute block.
const themes: Record<string, Map<string, string>> = {
  light: bareRoot,
  dark: new Map([...bareRoot, ...darkAttr]),
};

// Colour tokens. Each row: name, light value, dark value ("same" rows repeat the light value).
const themed: Array<[string, string, string]> = [
  ["--bg", "#f4f2f8", "#12121e"],
  ["--bg-image", "none", "radial-gradient(120% 50% at 0% 0%, rgba(237,122,155,.13), transparent 60%), radial-gradient(120% 50% at 100% 0%, rgba(115,169,194,.13), transparent 60%), linear-gradient(135deg, #12121e 0%, #1a1a2e 50%, #0f0f1a 100%)"],
  ["--surface", "#ffffff", "#1e1e2d"],
  ["--surface-high", "#ebe8f2", "#2a2a3c"],
  ["--fg", "#1a1726", "#f2f2f5"],
  ["--muted", "#534e63", "#b3b3bd"],
  ["--rule", "#dcd8e6", "#2e2e40"],
  ["--rule-strong", "#b9b3c9", "#45455c"],
  ["--accent", "#2f6680", "#73a9c2"],
  ["--on-accent", "#ffffff", "#0f1a20"],
  ["--accent-human", "#b0325a", "#ed7a9b"],
  ["--on-accent-human", "#ffffff", "#2a0d18"],
  ["--ok", "#1b7047", "#4ade80"],
  ["--warn", "#7f4e00", "#facc15"],
  ["--bad", "#ae2418", "#f87171"],
  ["--tint-ok", "#dcefe4", "#1f3a2e"],
  ["--tint-bad", "#fde0e4", "#452436"],
  ["--gradient-primary", "linear-gradient(135deg, #ED7A9B 0%, #ff8fa8 48%, #73A9C2 100%)", "linear-gradient(135deg, #ED7A9B 0%, #ff8fa8 48%, #73A9C2 100%)"],
  ["--verdict-primary", "var(--gradient-primary)", "var(--gradient-primary)"],
  ["--on-verdict-primary", "#2a0d18", "#2a0d18"],
  ["--verdict-keep", "#d9ecf4", "#2f3a4b"],
  ["--on-verdict-keep", "#123848", "#cfe4ee"],
  ["--verdict-neutral", "#ebe8f2", "#3a3a50"],
  ["--on-verdict-neutral", "#1a1726", "#f2f2f5"],
  ["--verdict-drop", "#fde0e4", "#452436"],
  ["--on-verdict-drop", "#7a1426", "#ffc2cc"],
  ["--glass", "rgba(255,255,255,.78)", "rgba(28,28,42,.72)"],
  ["--glass-blur", "blur(20px)", "blur(20px)"],
  ["--shadow-card", "0 1px 3px rgba(26,23,38,.08)", "0 8px 32px rgba(0,0,0,.42)"],
  ["--shadow-float", "0 6px 24px rgba(26,23,38,.16)", "0 8px 32px rgba(0,0,0,.5)"],
  ["--glow-human", "0 4px 18px rgba(176,50,90,.14)", "0 0 28px rgba(237,122,155,.18)"],
  ["--backdrop", "rgba(26,23,38,.45)", "rgba(0,0,0,.6)"],
];

// Tokens that are the same in both themes and live on bare :root only.
const shared: Array<[string, string]> = [
  ["--identity-1", "#a78bfa"], ["--identity-2", "#e879f9"], ["--identity-3", "#818cf8"], ["--identity-4", "#f472b6"],
  ["--identity-5", "#2dd4bf"], ["--identity-6", "#a3e635"], ["--identity-7", "#fb923c"], ["--identity-8", "#38bdf8"],
  ["--radius-xs", "6px"], ["--radius-s", "10px"], ["--radius-m", "14px"], ["--radius-l", "20px"],
  ["--radius-xl", "28px"], ["--radius-2xl", "36px"], ["--radius-pill", "999px"],
  ["--text-2xs", "0.78rem"], ["--text-xs", "0.84rem"], ["--text-s", "0.9rem"], ["--text-m", "0.96rem"],
  ["--text-l", "1.1rem"], ["--text-xl", "1.25rem"], ["--text-2xl", "1.6rem"], ["--text-display", "2.75rem"],
  ["--display-stretch", "120%"], ["--display-weight", "900"],
  ["--space-0", "3px"], ["--space-0-5", "4px"], ["--space-1", "6px"], ["--space-2", "8px"],
  ["--space-3", "10px"], ["--space-4", "12px"], ["--space-5", "16px"], ["--space-6", "20px"], ["--space-7", "24px"],
  ["--motion-fast", "120ms"], ["--motion-settle", "220ms"], ["--ease-settle", "cubic-bezier(0.2, 0.8, 0.2, 1)"],
  ["--body", '"Roboto Flex", system-ui, -apple-system, "Segoe UI", sans-serif'],
  ["--display", '"Roboto Flex", system-ui, sans-serif'],
  ["--mono", '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace'],
];

// --- contrast helpers -------------------------------------------------------

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

// Resolve var(--x) references to the raw value they name, within one theme.
function lookup(theme: Map<string, string>, name: string): string {
  const v = theme.get(name);
  if (v === undefined) throw new Error(`token ${name} is not defined`);
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  return ref ? lookup(theme, ref[1]) : v;
}

// Every colour literal in a value, in order: hex (3, 6 or 8 digits) or rgb()/rgba().
function colorsIn(value: string): RGBA[] {
  const out: RGBA[] = [];
  for (const m of value.matchAll(/#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b|rgba?\(([^)]*)\)/g)) {
    if (m[1]) {
      const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
      const alpha = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      out.push([parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), alpha]);
    } else {
      const p = m[2].split(",").map((s) => parseFloat(s));
      out.push([p[0], p[1], p[2], p.length > 3 ? p[3] : 1]);
    }
  }
  return out;
}

// Composite a colour over an opaque background.
function over(c: RGBA, under: RGB): RGB {
  return [0, 1, 2].map((i) => c[3] * c[i] + (1 - c[3]) * under[i]) as RGB;
}

function luminance(c: RGB): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Contrast of fg on bg in one theme. An rgba background is composited over the
// theme's surface; a gradient background is checked at each of its stops.
// Throws if the surface, the background or the foreground parses to zero colours,
// so a value the parser does not understand fails loudly instead of passing empty.
function pairRatios(theme: Map<string, string>, fgName: string, bgName: string): number[] {
  const label = `${fgName} on ${bgName}`;
  const surfaceColours = colorsIn(lookup(theme, "--surface"));
  if (surfaceColours.length === 0) throw new Error(`${label}: --surface parsed to zero colours`);
  const surfaceColour = surfaceColours[0];
  const surface: RGB = [surfaceColour[0], surfaceColour[1], surfaceColour[2]];
  const bgs = colorsIn(lookup(theme, bgName)).map((c) => over(c, surface));
  if (bgs.length === 0) throw new Error(`${label}: ${bgName} parsed to zero colours`);
  const fgs = colorsIn(lookup(theme, fgName));
  if (fgs.length === 0) throw new Error(`${label}: ${fgName} parsed to zero colours`);
  const ratios: number[] = [];
  for (const bg of bgs) {
    for (const fg of fgs) ratios.push(contrast(over(fg, bg), bg));
  }
  return ratios;
}

// --- tests ------------------------------------------------------------------

describe("ui.css and ruling.css carry no raw visual values", () => {
  test("no hex colour or rgba()", () => {
    const hex = ruling.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(hex).toEqual([]);
    expect(ruling.includes("rgba(")).toBe(false);
  });

  test("no numeric border-radius", () => {
    const radii = [...ruling.matchAll(/border-radius\s*:\s*([^;]+);/g)].map((x) => x[1].trim());
    const numeric = radii.filter((v) => /\d/.test(v) && !/var\(/.test(v));
    expect(numeric).toEqual([]);
  });

  test("no numeric font-size", () => {
    const sizes = [...ruling.matchAll(/font-size\s*:\s*([^;]+);/g)].map((x) => x[1].trim());
    const numeric = sizes.filter((v) => /\d/.test(v) && !/var\(/.test(v));
    expect(numeric).toEqual([]);
  });

  test("no color-mix() (tints come from --tint-ok and --tint-bad)", () => {
    expect(ruling.includes("color-mix(")).toBe(false);
  });
});

describe("tokens.css", () => {
  test("the two dark blocks define the same token set", () => {
    const dark = blocks(tokens).filter(([sel]) => /data-theme/.test(sel));
    expect(dark.length).toBe(2);
    const [a, b] = dark.map(([, body]) => tokenNames(body));
    expect(a).toEqual(b);
  });

  test("the bare :root defines every required non-colour token", () => {
    const bare = blocks(tokens).find(([sel]) => sel === ":root");
    expect(bare).toBeDefined();
    const names = new Set(tokenNames(bare![1]));
    const required = [
      "--radius-xs", "--radius-s", "--radius-m", "--radius-l", "--radius-pill",
      "--text-2xs", "--text-xs", "--text-s", "--text-m", "--text-l", "--text-xl", "--text-2xl",
      "--space-1", "--space-2", "--space-3", "--space-4", "--space-5",
      "--backdrop", "--shadow-card", "--motion-fast", "--motion-settle",
    ];
    const missing = required.filter((r) => !names.has(r));
    expect(missing).toEqual([]);
  });

  test("both dark blocks define the same values, not just the same names", () => {
    expect([...darkMedia.entries()].sort()).toEqual([...darkAttr.entries()].sort());
  });

  test("every themed token has its light value on bare :root and its dark value in both dark blocks", () => {
    const problems: string[] = [];
    for (const [name, light, dark] of themed) {
      if (bareRoot.get(name) !== light) problems.push(`${name}: light on :root is ${bareRoot.get(name)}`);
      if (light === dark) {
        for (const [label, m] of [["media", darkMedia], ["attr", darkAttr]] as const) {
          if (m.has(name)) problems.push(`${name}: same in both themes but ${label} dark block redefines it`);
        }
      } else {
        for (const [label, m] of [["media", darkMedia], ["attr", darkAttr]] as const) {
          if (m.get(name) !== dark) problems.push(`${name}: dark (${label}) is ${m.get(name)}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  test("shared tokens (shape, type, space, motion, identity) have their exact value on bare :root only", () => {
    const problems: string[] = [];
    for (const [name, value] of shared) {
      if (bareRoot.get(name) !== value) problems.push(`${name}: :root is ${bareRoot.get(name)}`);
      for (const [label, m] of [["media", darkMedia], ["attr", darkAttr]] as const) {
        if (m.has(name)) problems.push(`${name}: ${label} dark block redefines a shared token`);
      }
    }
    expect(problems).toEqual([]);
  });

  test("the reduced-motion block zeroes both motion durations", () => {
    const roots = allBlocks.filter(([sel]) => sel === ":root");
    expect(roots.length).toBe(2);
    const reduced = declarations(roots[1][1]);
    expect(reduced.get("--motion-fast")).toBe("0ms");
    expect(reduced.get("--motion-settle")).toBe("0ms");
    // The flattened blocks() view drops the @media wrapper, so check the source itself:
    // the 0ms values must sit inside the prefers-reduced-motion media query.
    expect(tokens).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{[^}]*--motion-fast:\s*0ms[^}]*--motion-settle:\s*0ms/,
    );
  });
});

describe("text contrast, each theme, at least 4.5:1", () => {
  const pairs: Array<[string, string]> = [];
  for (const fg of ["--fg", "--muted"]) {
    for (const bg of ["--bg", "--surface", "--surface-high"]) pairs.push([fg, bg]);
  }
  for (const fg of ["--accent", "--accent-human", "--ok", "--warn", "--bad"]) {
    for (const bg of ["--bg", "--surface"]) pairs.push([fg, bg]);
  }
  pairs.push(["--on-accent", "--accent"], ["--on-accent-human", "--accent-human"]);
  for (const k of ["keep", "neutral", "drop"]) pairs.push([`--on-verdict-${k}`, `--verdict-${k}`]);
  pairs.push(["--on-verdict-primary", "--gradient-primary"]);
  // The rail's pressed-tab count: --accent text on a --surface badge.
  pairs.push(["--accent", "--surface"]);
  test("the rail's pressed tab count uses exactly that pair", () => {
    const m = ruling.match(/^\.rl-tab\[aria-pressed="true"\] \.rl-tab-count\s*\{([^}]*)\}/m);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/background:\s*var\(--surface\);/);
    expect(m![1]).toMatch(/color:\s*var\(--accent\);/);
  });
  // Neutral choices on the current card sit on --surface (the card itself is --surface-high).
  pairs.push(["--on-verdict-neutral", "--surface"]);

  test("the helpers do what they claim (white on black, half-white over black)", () => {
    expect(contrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5);
    expect(over([255, 255, 255, 0.5], [0, 0, 0])).toEqual([127.5, 127.5, 127.5]);
    expect(colorsIn("#ffffffff")[0][3]).toBeCloseTo(1, 5);
    expect(colorsIn("#00000080")[0][3]).toBeCloseTo(128 / 255, 5);
  });

  for (const [label, theme] of Object.entries(themes)) {
    test(`${label}: every pair yields at least one ratio, and the gradient yields three stops`, () => {
      const empty = pairs
        .filter(([fg, bg]) => pairRatios(theme, fg, bg).length === 0)
        .map(([fg, bg]) => `${fg} on ${bg}`);
      expect(empty).toEqual([]);
      expect(pairRatios(theme, "--on-verdict-primary", "--gradient-primary").length).toBe(3);
    });

    test(`${label}: every pair reaches 4.5:1`, () => {
      const failing: string[] = [];
      for (const [fg, bg] of pairs) {
        for (const r of pairRatios(theme, fg, bg)) {
          if (r < 4.5) failing.push(`${fg} on ${bg}: ${r.toFixed(2)}`);
        }
      }
      expect(failing).toEqual([]);
    });
  }
});

describe("fonts", () => {
  const family = "@fontsource-variable/roboto-flex";
  const file = "roboto-flex-latin-standard-normal.woff2";

  test("the manifest lists the Roboto Flex package and file, and sha256 matches the file on disk", () => {
    expect(manifest.packages[family]).toEqual({
      version: "5.3.2",
      license: "OFL-1.1",
      tarball: "https://registry.npmjs.org/@fontsource-variable/roboto-flex/-/roboto-flex-5.3.2.tgz",
    });
    const entry = manifest.files[file];
    expect(entry).toBeDefined();
    expect(entry.package).toBe(family);
    expect(entry.version).toBe("5.3.2");
    const bytes = readFileSync(join(fontsDir, file));
    expect(bytes.length).toBe(entry.bytes);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
  });

  test("the Roboto Flex @font-face declares the variable axes and the new file", () => {
    const face = fontFaces.match(/@font-face\s*\{[^}]*font-family:\s*"Roboto Flex"[^}]*\}/);
    expect(face).not.toBeNull();
    const block = face![0];
    expect(block).toContain("font-weight: 100 1000;");
    expect(block).toContain("font-stretch: 25% 151%;");
    expect(block).toContain("font-style: normal;");
    expect(block).toContain("font-display: swap;");
    expect(block).toContain(`url("/assets/fonts/${file}") format("woff2")`);
  });

  test("no manifest entry or @font-face points at a missing file, and no woff2 on disk is unlisted", () => {
    const missing: string[] = [];
    for (const name of Object.keys(manifest.files)) {
      if (!existsSync(join(fontsDir, name))) missing.push(`manifest: ${name}`);
    }
    for (const m of fontFaces.matchAll(/url\("\/assets\/fonts\/([^"]+)"\)/g)) {
      if (!existsSync(join(fontsDir, m[1]))) missing.push(`@font-face: ${m[1]}`);
    }
    const unlisted = readdirSync(fontsDir)
      .filter((f) => f.endsWith(".woff2"))
      .filter((f) => !(f in manifest.files))
      .map((f) => `unlisted on disk: ${f}`);
    expect([...missing, ...unlisted]).toEqual([]);
  });
});

const TEXT_SIZE_ORDER = [
  "--text-2xs",
  "--text-xs",
  "--text-s",
  "--text-m",
  "--text-l",
  "--text-xl",
  "--text-2xl",
  "--text-display",
];

function cssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  expect(match).not.toBeNull();
  return match![1]!;
}

function textToken(rule: string): string {
  const match = rule.match(/font-size\s*:\s*var\((--text-[\w-]+)\)/);
  expect(match).not.toBeNull();
  return match![1]!;
}

function fontWeight(rule: string): number {
  const match = rule.match(/font-weight\s*:\s*(\d+)/);
  expect(match).not.toBeNull();
  return Number(match![1]);
}

describe("card title and stacked fields", () => {
  test("h2.a2ui-card-title is larger and heavier than .a2ui-text, using existing text tokens", () => {
    const title = cssRule(ruling, "h2.a2ui-card-title");
    const body = cssRule(ruling, ".a2ui-text");
    const titleToken = textToken(title);
    const bodyToken = textToken(body);
    expect(TEXT_SIZE_ORDER).toContain(titleToken);
    expect(TEXT_SIZE_ORDER).toContain(bodyToken);
    expect(TEXT_SIZE_ORDER.indexOf(titleToken)).toBeGreaterThan(TEXT_SIZE_ORDER.indexOf(bodyToken));
    expect(fontWeight(title)).toBeGreaterThan(fontWeight(body));
    expect(title).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  test(".a2ui-field is a full-width column on phone and desktop", () => {
    const field = cssRule(ruling, ".a2ui-field");
    expect(field).toMatch(/display\s*:\s*flex/);
    expect(field).toMatch(/flex-direction\s*:\s*column/);
    expect(field).toMatch(/width\s*:\s*100%/);
    expect(ruling).not.toMatch(/@media[^{]*\{[^}]*\.a2ui-field/);
    expect(ruling).not.toMatch(/\.a2ui-field[^{]*\{[^}]*flex-direction\s*:\s*row/);
  });

  test("card, column, choices, row and section space adjacent children with an existing space token after the text rules", () => {
    const selector = ".a2ui-card > * + *, .a2ui-column > * + *, .a2ui-choices > * + *, .a2ui-row > * + *, .a2ui-section > * + *";
    const rule = cssRule(ruling, selector);
    const token = rule.match(/margin-top\s*:\s*var\((--space-[\w-]+)\)/);
    expect(token).not.toBeNull();
    expect(bareRoot.has(token![1]!)).toBe(true);
    const textAt = ruling.search(/(?:^|\n)\.a2ui-text\s*\{/);
    const titleAt = ruling.search(/(?:^|\n)h2\.a2ui-card-title\s*\{/);
    const gapAt = ruling.indexOf(selector);
    expect(textAt).toBeGreaterThan(-1);
    expect(titleAt).toBeGreaterThan(-1);
    expect(gapAt).toBeGreaterThan(textAt);
    expect(gapAt).toBeGreaterThan(titleAt);
  });
});

describe("class names", () => {
  test("no CSS class contains -tag-", () => {
    const srcFiles = readdirSync(join(root, "src"), { recursive: true }) as string[];
    const cssFiles = srcFiles.filter((f) => f.endsWith(".css")).map((f) => join(root, "src", f));
    const offenders: string[] = [];
    for (const file of cssFiles) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/\.([A-Za-z_][\w-]*)/g)) {
        if (m[1].includes("-tag-")) offenders.push(`${file}: .${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
