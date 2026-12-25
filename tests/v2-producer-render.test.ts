import { expect, test } from "bun:test";
import { plugin } from "bun";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { loadPacket } from "../src/ruling/v2/load";
import type { RulingPacket, SavedAnswerEntry } from "../src/ruling/types";
import type { PacketV2 } from "../src/ruling/v2/types";
import {
  appearingInVisibleText,
  baselinePath,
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

const producersDir = join(import.meta.dir, "../fixtures/ruling/producers");
const producersV2Dir = join(import.meta.dir, "../fixtures/ruling/producers-v2");

function producerFiles(): string[] {
  return readdirSync(producersDir)
    .filter((name) => name.endsWith(".json") && !name.endsWith(".v1-text.json"))
    .sort();
}

function readProducer(name: string): RulingPacket {
  return JSON.parse(readFileSync(join(producersDir, name), "utf8")) as RulingPacket;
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

function packetDerivedStrings(packet: RulingPacket): string[] {
  const out = new Set<string>();
  for (const item of packet.items) {
    collectStrings(item.show, out);
    if ("triage_meta" in item) collectStrings(item.triage_meta, out);
    const labels = "labels" in item.answer ? item.answer.labels : undefined;
    collectStrings(labels, out);
  }
  collectStrings(packet.waivers, out);
  return [...out];
}

function appearing(strings: readonly string[], html: string): string[] {
  return appearingInVisibleText(strings, html);
}

function afterRulingStrings(packet: RulingPacket): Set<string> {
  const hidden = new Set<string>();
  for (const item of packet.items) {
    if (!("triage_meta" in item) || !isRecord(item.triage_meta)) continue;
    if (item.triage_meta.suggestion_reveal !== "after_ruling") continue;
    collectStrings(item.triage_meta.suggestion, hidden);
  }
  return hidden;
}

function ruledAnswers(packet: RulingPacket): {
  answers: Record<string, SavedAnswerEntry>;
  revs: Record<string, number>;
} {
  const answers: Record<string, SavedAnswerEntry> = { ...(packet.answers ?? {}) };
  const revs: Record<string, number> = { ...(packet.revs ?? {}) };
  for (const item of packet.items) {
    const id =
      ("client_id" in item && typeof item.client_id === "string" && item.client_id) ||
      ("item_id" in item && typeof item.item_id === "string" && item.item_id) ||
      "";
    if (id === "" || answers[id]) continue;
    if (item.answer.kind === "binary") {
      answers[id] = { answer: { value: item.answer.positive }, rev: 1 };
    } else if (item.answer.kind === "classify") {
      const option = item.answer.options?.[0] ?? "fixed";
      answers[id] = { answer: { classification: option }, rev: 1 };
    } else if (item.answer.kind === "ack") {
      answers[id] = { answer: { action: item.answer.actions?.[0] ?? "ack", note: "Noted." }, rev: 1 };
    } else if (item.answer.kind === "approve") {
      answers[id] = { answer: { action: item.answer.actions?.[0] ?? "approve" }, rev: 1 };
    } else if (item.answer.kind === "preview") {
      continue;
    } else {
      answers[id] = { answer: { tags: {} }, rev: 1 };
    }
    revs[id] = 1;
  }
  return { answers, revs };
}

function withRuledAnswers(packet: PacketV2, source: RulingPacket): PacketV2 {
  const { answers, revs } = ruledAnswers(source);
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
    const packet = readProducer(name);
    const derived = packetDerivedStrings(packet);
    const hidden = afterRulingStrings(packet);
    const baseline = readBaseline(baselinePath(join(producersV2Dir, name)));

    const loadedUnruled = loadPacket(readV2(name));
    expect(loadedUnruled.ok).toBe(true);
    if (!loadedUnruled.ok) continue;
    const unruledV2 = await renderV2(loadedUnruled.packet);
    const loadedRuled = loadPacket(withRuledAnswers(readV2(name), packet));
    expect(loadedRuled.ok).toBe(true);
    if (!loadedRuled.ok) continue;
    const ruledV2 = await renderV2(loadedRuled.packet);
    expect(appearing(derived.filter((text) => !hidden.has(text)), unruledV2)).toEqual(baseline.unruled);
    for (const text of baseline.ruled) {
      expect(missingFromVisibleText([text], unruledV2)).toEqual([text]);
      expect(appearing([text], ruledV2)).toEqual([text]);
    }
    expect(appearing([...hidden], ruledV2)).toEqual(baseline.ruled);
    if (name === "figure-review.json") {
      const visible = visibleTextFromHtml(unruledV2);
      expect(visible.split("Target 320px").length - 1).toBe(1);
    }
  }
});
