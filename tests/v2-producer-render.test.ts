import { expect, test } from "bun:test";
import { plugin } from "bun";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { loadPacket } from "../src/ruling/v2/load";
import type { SavedAnswerEntry } from "../src/ruling/types";
import type { ItemV2, PacketV2 } from "../src/ruling/v2/types";
import {
  appearingInVisibleText,
  baselinePath,
  decodeHtmlEntities,
  missingFromVisibleText,
  readBaseline,
  visibleTextFromHtml,
} from "./helpers/v1-text-baseline";

plugin({
  name: "svelte-v2-producer-render",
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

const producersV2Dir = join(import.meta.dir, "../fixtures/ruling/producers-v2");

function producerFiles(): string[] {
  return readdirSync(producersV2Dir)
    .filter((name) => name.endsWith(".json") && !name.endsWith(".v1-text.json"))
    .filter((name) => existsSync(join(producersV2Dir, name.replace(/\.json$/, ".v1-text.json"))))
    .sort();
}

function readV2(name: string): PacketV2 {
  return JSON.parse(readFileSync(join(producersV2Dir, name), "utf8")) as PacketV2;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function collectStrings(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    if (value !== "") out.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, out);
    return;
  }
  if (isRecord(value)) {
    for (const nested of Object.values(value)) collectStrings(nested, out);
  }
}

const SHOW_CARD_IDS = new Set([
  "text",
  "context",
  "rule",
  "match",
  "field",
  "panel",
  "run-id",
  "output-path",
  "sha256",
]);

function itemDerivedStrings(item: ItemV2, shownSurfaces: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  if (isRecord(item.data.item)) {
    const shown = { ...item.data.item };
    delete shown.adapter;
    delete shown.title;
    delete shown.image_src;
    const surface = shown.surface;
    delete shown.surface;
    collectStrings(shown, out);
    // The translator copies facet surface onto the card even when v1 show omitted it.
    // The frozen baselines only list surface when it was a shown field.
    if (typeof surface === "string" && surface !== "" && shownSurfaces.has(surface)) {
      out.add(surface);
    }
  }
  for (const node of item.card) {
    if (!SHOW_CARD_IDS.has(node.id)) continue;
    const text = (node as { text?: unknown }).text;
    if (typeof text === "string" && text !== "") out.add(text);
  }
  const agent = isRecord(item.data.agent) ? item.data.agent : {};
  collectStrings(agent.triage_meta, out);
  if ("labels" in item.ruling) collectStrings(item.ruling.labels, out);
  return [...out];
}

function packetDerivedStrings(packet: PacketV2, shownSurfaces: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const item of packet.items) {
    for (const text of itemDerivedStrings(item, shownSurfaces)) out.add(text);
  }
  collectStrings((packet as PacketV2 & { waivers?: unknown }).waivers, out);
  return [...out];
}

function shownSurfacesOf(baseline: { unruled: string[]; ruled: string[] }): Set<string> {
  return new Set([...baseline.unruled, ...baseline.ruled]);
}

function appearing(strings: readonly string[], html: string): string[] {
  return appearingInVisibleText(strings, html);
}

function afterRulingStrings(packet: PacketV2): Set<string> {
  const hidden = new Set<string>();
  for (const item of packet.items) {
    const hides = item.card.some((node) => node.id === "suggestion-reveal" || node.component === "Reveal");
    if (!hides) continue;
    const agent = isRecord(item.data.agent) ? item.data.agent : {};
    collectStrings(agent.reason, hidden);
    const meta = isRecord(agent.triage_meta) ? agent.triage_meta : {};
    collectStrings(meta.suggestion, hidden);
  }
  return hidden;
}

function ruledAnswers(packet: PacketV2): {
  answers: Record<string, SavedAnswerEntry>;
  revs: Record<string, number>;
} {
  const answers: Record<string, SavedAnswerEntry> = {
    ...(((packet as PacketV2 & { answers?: Record<string, SavedAnswerEntry> }).answers ?? {}) as Record<
      string,
      SavedAnswerEntry
    >),
  };
  const revs: Record<string, number> = { ...(packet.revs ?? {}) };
  for (const item of packet.items) {
    const id = item.item_id;
    if (id === "" || answers[id]) continue;
    const ruling = item.ruling as ItemV2["ruling"] & {
      positive?: string;
      options?: string[];
      actions?: string[];
    };
    if (ruling.kind === "choice" && typeof ruling.positive === "string") {
      answers[id] = { answer: { value: ruling.positive }, rev: 1 };
    } else if (ruling.kind === "choice") {
      const option = ruling.options?.[0] ?? ruling.choices[0]?.value ?? "fixed";
      answers[id] = { answer: { classification: option }, rev: 1 };
    } else if (ruling.kind === "ack") {
      answers[id] = { answer: { action: ruling.actions?.[0] ?? "ack", note: "Noted." }, rev: 1 };
    } else if (ruling.kind === "approve") {
      answers[id] = { answer: { action: ruling.actions?.[0] ?? "approve" }, rev: 1 };
    } else if (ruling.kind === "preview") {
      continue;
    } else {
      answers[id] = { answer: { tags: {} }, rev: 1 };
    }
    revs[id] = 1;
  }
  return { answers, revs };
}

function withRuledAnswers(packet: PacketV2): PacketV2 {
  const { answers, revs } = ruledAnswers(packet);
  const saved_answers = Object.entries(answers).map(([id, entry]) => ({
    ...entry,
    item_id: id,
  }));
  return { ...packet, answers, revs, saved_answers } as PacketV2;
}

async function renderV2(packet: PacketV2): Promise<string> {
  const { registerAnswerSurfaces } = await import("../src/ruling/v2/components/answers");
  const { default: V2Shell } = await import("../src/ruling/v2/V2Shell.svelte");
  registerAnswerSurfaces();
  return render(V2Shell, {
    props: { packet: { ...packet, default_view: "list", views: [{ id: "list", type: "list" }] }, touch: false },
  }).body;
}

async function renderCards(packet: PacketV2): Promise<string[]> {
  const { registerAnswerSurfaces } = await import("../src/ruling/v2/components/answers");
  const { createItemSurface } = await import("../src/ruling/v2/surface");
  const { default: A2uiCard } = await import("../src/ruling/v2/components/A2uiCard.svelte");
  registerAnswerSurfaces();
  return packet.items.map((item) => {
    const surface = createItemSurface(item, { mode: packet.epistemic_mode, onAction: () => {} });
    return render(A2uiCard, { props: { surface } }).body;
  });
}

function cardBodyText(html: string): string {
  return [...html.matchAll(/<p class="a2ui-text">([\s\S]*?)<\/p>/g)]
    .map((match) => decodeHtmlEntities(match[1] ?? "").replace(/\s+/g, " ").trim())
    .join(" ");
}

function itemBodyText(item: ItemV2): string | undefined {
  const data = isRecord(item.data.item) ? item.data.item : {};
  return typeof data.text === "string" && data.text !== "" ? data.text : undefined;
}

function withoutCardBody(packet: PacketV2, index: number): PacketV2 {
  const next = structuredClone(packet);
  const item = next.items[index]!;
  item.card = item.card.filter((node) => node.id !== "text");
  const root = item.card.find((node) => node.id === "root");
  if (root && Array.isArray(root.children)) {
    root.children = root.children.filter((id) => id !== "text");
  }
  if (isRecord(item.data.item)) delete item.data.item.text;
  return next;
}

test("each saved v2 producer fixture loads as doquet/2 without translation", () => {
  const names = producerFiles();
  expect(names.length).toBe(11);
  for (const name of names) {
    const loaded = loadPacket(readV2(name));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) continue;
    expect(loaded.translated).toBe(false);
    expect(loaded.packet.schema).toBe("doquet/2");
  }
});

test("packet-derived visible text matches frozen v1 baselines in unruled and ruled states", async () => {
  for (const name of producerFiles()) {
    const packet = readV2(name);
    const baseline = readBaseline(baselinePath(join(producersV2Dir, name)));
    const derived = packetDerivedStrings(packet, shownSurfacesOf(baseline));
    const hidden = afterRulingStrings(packet);

    const loadedUnruled = loadPacket(packet);
    expect(loadedUnruled.ok).toBe(true);
    if (!loadedUnruled.ok) continue;
    const unruledV2 = await renderV2(loadedUnruled.packet);
    const loadedRuled = loadPacket(withRuledAnswers(packet));
    expect(loadedRuled.ok).toBe(true);
    if (!loadedRuled.ok) continue;
    const ruledV2 = await renderV2(loadedRuled.packet);
    expect(appearing(derived.filter((text) => !hidden.has(text)), unruledV2)).toEqual(baseline.unruled);
    for (const text of baseline.ruled) {
      expect(missingFromVisibleText([text], unruledV2)).toEqual([text]);
      expect(appearing([text], ruledV2)).toEqual([text]);
    }
    expect(appearing([...hidden], ruledV2)).toEqual(baseline.ruled);

    const unruledCards = await renderCards(loadedUnruled.packet);
    expect(unruledCards.length).toBe(loadedUnruled.packet.items.length);
    for (const [index, item] of loadedUnruled.packet.items.entries()) {
      const body = itemBodyText(item);
      if (body === undefined || hidden.has(body)) continue;
      expect(cardBodyText(unruledCards[index] ?? "")).toContain(body);
    }

    if (name === "figure-review.json") {
      const visible = visibleTextFromHtml(unruledV2);
      expect(visible.split("Target 320px").length - 1).toBe(1);
    }
  }
}, 30_000);

test("negative control: removing one card body text reports a difference", async () => {
  const name = "relayed-approve.json";
  const loaded = loadPacket(readV2(name));
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const body = itemBodyText(loaded.packet.items[0]!);
  expect(body).toBe("Repin the overview figure after the source refresh.");
  const intactCards = await renderCards(loaded.packet);
  expect(cardBodyText(intactCards[0] ?? "")).toContain(body!);

  const stripped = withoutCardBody(loaded.packet, 0);
  const strippedLoaded = loadPacket(stripped);
  expect(strippedLoaded.ok).toBe(true);
  if (!strippedLoaded.ok) return;
  const strippedCards = await renderCards(strippedLoaded.packet);
  expect(cardBodyText(strippedCards[0] ?? "")).not.toContain(body!);
  expect(cardBodyText(strippedCards[0] ?? "")).not.toEqual(cardBodyText(intactCards[0] ?? ""));
});
