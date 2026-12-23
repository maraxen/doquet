import { expect, test } from "bun:test";
import { plugin } from "bun";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { answerValue } from "../src/ruling/v2/answer";
import { findBlindLeaks } from "../src/ruling/v2/blind";
import { loadPacket } from "../src/ruling/v2/load";
import { savedAnswerOf, savedAnswersOf } from "../src/ruling/v2/shell-save";
import { SHOWN_V1_FIELDS, translateV1 } from "../src/ruling/v2/translate";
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
  name: "svelte-v2-translate",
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
const mapPath = join(import.meta.dir, "../src/ruling/v2/TRANSLATOR_MAP.md");

const DECLARED_SHOW = [
  "show.text",
  "show.context",
  "show.surface",
  "show.image_svg",
  "show.image_png",
  "show.target_width_px",
  "show.run_id",
  "show.output_path",
  "show.sha256",
  "show.fresh",
  "show.rule",
  "show.match",
  "show.field",
  "show.panel",
  "show.idea_body",
] as const;

const DECLARED_TRIAGE_META = [
  "triage_meta.workflow_status",
  "triage_meta.source",
  "triage_meta.tag",
  "triage_meta.severity",
  "triage_meta.quote",
  "triage_meta.reason",
  "triage_meta.suggestion",
  "triage_meta.detector_rules",
  "triage_meta.prediction",
  "triage_meta.disagreement",
  "triage_meta.pattern_cluster",
  "triage_meta.is_probe",
  "triage_meta.relayed_candidates",
  "triage_meta.audit_trail",
  "triage_meta.editor_ref",
  "triage_meta.feedback_kind",
  "triage_meta.waivers",
  "triage_meta.batch_action",
  "triage_meta.cli_command",
  "triage_meta.run_id",
  "triage_meta.output_path",
  "triage_meta.sha256",
  "triage_meta.fresh",
  "triage_meta.rule",
  "triage_meta.match",
  "triage_meta.field",
  "triage_meta.panel",
  "triage_meta.source_freshness",
] as const;

const DECLARED_ANSWER = [
  "answer.kind",
  "answer.labels",
  "answer.swipe",
  "answer.irreversible",
  "answer.tags",
  "answer.severities",
  "answer.allow_rewrite",
  "answer.default_verdicts",
  "answer.default_rewrite",
  "answer.positive",
  "answer.negative",
  "answer.actions",
  "answer.feedback_kind",
  "answer.batch_kind",
  "answer.needs_quote",
  "answer.flow_lock",
  "answer.require_note",
  "answer.candidates",
  "answer.allow_dismiss",
  "answer.options",
  "answer.command",
  "answer.read_only",
] as const;

const DECLARED_ENVELOPE = [
  "schema_version",
  "shell_mode",
  "packet_v",
  "packet_id",
  "title",
  "created_at",
  "epistemic_mode",
  "read_only",
  "origin",
  "origins",
  "items",
  "sheet_only",
  "sheet_items",
  "total_open_count",
  "remaining_count",
  "answers",
  "revs",
  "waivers",
] as const;

function producerFiles(): string[] {
  return readdirSync(producersDir)
    .filter((name) => name.endsWith(".json") && !name.endsWith(".v1-text.json"))
    .sort();
}

function readProducer(name: string): RulingPacket {
  return JSON.parse(readFileSync(join(producersDir, name), "utf8")) as RulingPacket;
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

function mapCoversKey(
  rows: Array<{ path: string }>,
  scope: "packet" | "item" | "show" | "triage_meta" | "answer",
  key: string,
): boolean {
  const paths = new Set(rows.map((row) => row.path));
  if (scope === "packet") return paths.has(key);
  if (scope === "show") return paths.has(`show.${key}`);
  if (scope === "triage_meta") return paths.has(`triage_meta.${key}`);
  if (scope === "answer") return paths.has(`answer.${key}`);
  if (paths.has(`item.${key}`) || paths.has(key)) return true;
  if (key === "show") return [...paths].some((path) => path.startsWith("show."));
  if (key === "answer") return [...paths].some((path) => path.startsWith("answer."));
  if (key === "triage_meta") return [...paths].some((path) => path.startsWith("triage_meta."));
  return false;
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

function ruledPacket(packet: RulingPacket): RulingPacket {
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
  return { ...packet, answers, revs };
}

async function renderV2(packet: PacketV2, _ruled: boolean): Promise<string> {
  const { registerAnswerSurfaces } = await import("../src/ruling/v2/components/answers");
  const { default: V2Shell } = await import("../src/ruling/v2/V2Shell.svelte");
  registerAnswerSurfaces();
  return render(V2Shell, {
    props: { packet: { ...packet, default_view: "list", views: [{ id: "list", type: "list" }] }, touch: false },
  }).body;
}

function parseMapRows(markdown: string): Array<{ path: string; target: string; note: string }> {
  const rows: Array<{ path: string; target: string; note: string }> = [];
  for (const line of markdown.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length < 3) continue;
    if (cells[0] === "v1 path" || /^-+$/.test(cells[0] ?? "")) continue;
    rows.push({ path: cells[0] ?? "", target: cells[1] ?? "", note: cells[2] ?? "" });
  }
  return rows;
}

function fieldPresent(packet: RulingPacket, path: string): boolean {
  if (!path.includes(".")) {
    return Object.prototype.hasOwnProperty.call(packet, path);
  }
  const [head, ...rest] = path.split(".");
  if (head === "show" || head === "triage_meta" || head === "answer") {
    return packet.items.some((item) => {
      const root =
        head === "show"
          ? item.show
          : head === "answer"
            ? item.answer
            : "triage_meta" in item
              ? item.triage_meta
              : undefined;
      let cursor: unknown = root;
      for (const key of rest) {
        if (!isRecord(cursor) || !(key in cursor)) return false;
        cursor = cursor[key];
      }
      return true;
    });
  }
  return false;
}

test("(a) TRANSLATOR_MAP.md has a non-dropped row for every SHOWN_V1_FIELDS path", () => {
  const markdown = readFileSync(mapPath, "utf8");
  const rows = parseMapRows(markdown);
  expect(rows.length).toBeGreaterThan(0);
  const byPath = new Map(rows.map((row) => [row.path, row]));
  for (const path of [
    ...DECLARED_SHOW,
    ...DECLARED_TRIAGE_META,
    ...DECLARED_ANSWER,
    ...DECLARED_ENVELOPE,
  ]) {
    expect(byPath.has(path)).toBe(true);
  }
  for (const path of SHOWN_V1_FIELDS) {
    const row = byPath.get(path);
    expect(row).toBeDefined();
    expect(row?.target.toLowerCase().startsWith("dropped")).toBe(false);
  }
});

test("every producer fixture key has a TRANSLATOR_MAP.md row", () => {
  const markdown = readFileSync(mapPath, "utf8");
  const rows = parseMapRows(markdown);
  expect(rows.length).toBeGreaterThan(0);
  const missing: string[] = [];
  for (const name of producerFiles()) {
    const packet = readProducer(name);
    for (const key of Object.keys(packet)) {
      if (!mapCoversKey(rows, "packet", key)) missing.push(`${name} packet.${key}`);
    }
    for (const [index, item] of packet.items.entries()) {
      if (!isRecord(item)) continue;
      for (const key of Object.keys(item)) {
        if (!mapCoversKey(rows, "item", key)) missing.push(`${name} items[${index}].${key}`);
      }
      if (isRecord(item.show)) {
        for (const key of Object.keys(item.show)) {
          if (!mapCoversKey(rows, "show", key)) missing.push(`${name} items[${index}].show.${key}`);
        }
      }
      if (isRecord(item.answer)) {
        for (const key of Object.keys(item.answer)) {
          if (!mapCoversKey(rows, "answer", key)) missing.push(`${name} items[${index}].answer.${key}`);
        }
      }
      if ("triage_meta" in item && isRecord(item.triage_meta)) {
        for (const key of Object.keys(item.triage_meta)) {
          if (!mapCoversKey(rows, "triage_meta", key)) {
            missing.push(`${name} items[${index}].triage_meta.${key}`);
          }
        }
      }
    }
  }
  expect(missing).toEqual([]);
  const byPath = new Map(rows.map((row) => [row.path, row]));
  for (const path of [
    "item.adapter",
    "item.feature",
    "item.answer_status",
    "item.origin_label",
    "item.origin",
    "item.is_probe",
    "waivers[].content_hash",
  ]) {
    expect(byPath.has(path)).toBe(true);
  }
});

test("producer fixtures together cover every declared show and triage_meta field", () => {
  const packets = producerFiles().map(readProducer);
  for (const path of [...DECLARED_SHOW, ...DECLARED_TRIAGE_META]) {
    expect(packets.some((packet) => fieldPresent(packet, path))).toBe(true);
  }
});

test("(b) packet-derived visible text matches frozen v1 baselines in unruled and ruled states", async () => {
  for (const name of producerFiles()) {
    const packet = readProducer(name);
    const derived = packetDerivedStrings(packet);
    const hidden = afterRulingStrings(packet);
    const baseline = readBaseline(baselinePath(join(producersDir, name)));

    const loadedUnruled = loadPacket(translateV1(packet));
    expect(loadedUnruled.ok).toBe(true);
    if (!loadedUnruled.ok) continue;
    const unruledV2 = await renderV2(loadedUnruled.packet, false);
    const loadedRuled = loadPacket(translateV1(ruledPacket(packet)));
    expect(loadedRuled.ok).toBe(true);
    if (!loadedRuled.ok) continue;
    const ruledV2 = await renderV2(loadedRuled.packet, true);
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

test("(b) negative: removing a shown field from the translated card reports it missing", async () => {
  const packet = readProducer("prose-tags.json");
  const unique = "Deck: prose-demo. Surface: slide_text.";
  const translated = translateV1(packet);
  const item = translated.items[0]!;
  item.card = item.card.filter((node) => node.id !== "context");
  const root = item.card.find((node) => node.id === "root");
  if (root && Array.isArray(root.children)) {
    root.children = root.children.filter((id) => id !== "context");
  }
  const loaded = loadPacket(translated);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const html = await renderV2(loaded.packet, false);
  expect(missingFromVisibleText([unique], html)).toEqual([unique]);
});

test("(c) every translated fixture loads with translated === true", () => {
  for (const name of producerFiles()) {
    const loaded = loadPacket(readProducer(name));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) continue;
    expect(loaded.translated).toBe(true);
    expect(loaded.packet.schema).toBe("doquet/2");
  }
});

test("(d) each blind fixture translates to a packet findBlindLeaks accepts", () => {
  for (const name of producerFiles()) {
    const packet = readProducer(name);
    if (packet.epistemic_mode !== "blind") continue;
    const translated = translateV1(packet);
    expect(findBlindLeaks(translated)).toEqual([]);
    const loaded = loadPacket(packet);
    expect(loaded.ok).toBe(true);
  }
  const existing = JSON.parse(
    readFileSync(join(import.meta.dir, "../fixtures/ruling/blind-prose.json"), "utf8"),
  ) as RulingPacket;
  expect(findBlindLeaks(translateV1(existing))).toEqual([]);
});

test("B2-10: Target Npx is omitted as a text line when the Image toolbar shows it", async () => {
  const withImage = translateV1(readProducer("figure-review.json"));
  expect(withImage.items[0]?.card.some((node) => node.id === "target-width")).toBe(false);
  expect(withImage.items[0]?.card.some((node) => node.component === "Image")).toBe(true);
  const loaded = loadPacket(withImage);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const html = await renderV2(loaded.packet, false);
  expect(html).toContain("Target 320px");
  expect(visibleTextFromHtml(html).split("Target 320px").length - 1).toBe(1);

  const noImagePacket = readProducer("figure-review.json");
  const item = noImagePacket.items[0]!;
  delete (item.show as { image_svg?: string }).image_svg;
  delete (item.show as { image_png?: string }).image_png;
  const noImage = translateV1(noImagePacket);
  const textNode = noImage.items[0]?.card.find((node) => node.id === "target-width");
  expect(textNode?.component).toBe("Text");
  expect(textNode?.text).toBe("Target 320px");
});

test("translateV1 always sets packet_id from the v1 packet", () => {
  const packet = readProducer("ideas-triage.json");
  const translated = translateV1(packet);
  expect(translated.packet_id).toBe(packet.packet_id);
  expect(typeof translated.packet_id).toBe("string");
  expect(translated.packet_id).not.toBe("");
});

test("saved answers and revs on a v1 packet seed the translated packet", () => {
  const packet = readProducer("ideas-triage.json");
  const translated = translateV1(packet);
  const answers = savedAnswersOf(translated);
  expect(answers.idea_item_001?.answer).toEqual({ value: "defer" });
  expect((translated as PacketV2 & { revs?: Record<string, number> }).revs?.idea_item_001).toBe(2);
});

test("translated binary and classify choices keep v1 saved values", () => {
  const binary = translateV1(readProducer("ideas-triage.json")).items[0]!;
  expect(binary.ruling.kind).toBe("choice");
  if (binary.ruling.kind !== "choice") return;
  expect(answerValue(binary.ruling, { kind: "choice", value: "promote_to_spec" })).toEqual({
    value: "promote_to_spec",
  });
  const classify = translateV1(readProducer("reader-classify.json")).items[0]!;
  expect(classify.ruling.kind).toBe("choice");
  if (classify.ruling.kind !== "choice") return;
  expect(answerValue(classify.ruling, { kind: "choice", value: "false_positive" })).toEqual({
    classification: "false_positive",
  });
});

function classifyPacket(answer: { kind: "classify"; options?: string[] }): RulingPacket {
  return {
    packet_id: "pkt-classify-options",
    created_at: "2026-12-21T00:00:00Z",
    epistemic_mode: "triage",
    origin: {
      host: "local",
      store_kind: "x",
      store_path: "y",
      session_id: "s",
      task_id: "t",
    },
    items: [
      {
        item_id: "classify-1",
        client_id: "classify-1",
        feature: "reader.text",
        adapter: "reader.text",
        inputs_sha256: "8".repeat(64),
        answer,
        show: { text: "Classify this finding." },
      },
    ],
  };
}

test("v1 classify with no options writes the default options and saves {classification}", () => {
  const translated = translateV1(classifyPacket({ kind: "classify" }));
  const ruling = translated.items[0]!.ruling;
  expect(ruling.kind).toBe("choice");
  if (ruling.kind !== "choice") return;
  const options = (ruling as typeof ruling & { options?: string[] }).options;
  expect(options).toEqual(["fixed", "false_positive", "accepted"]);
  expect(savedAnswerOf(ruling, answerValue(ruling, { kind: "choice", value: "fixed" }), null)).toEqual({
    classification: "fixed",
  });
});

test("v1 classify with options keeps those options and saves {classification}", () => {
  const translated = translateV1(classifyPacket({ kind: "classify", options: ["x", "y"] }));
  const ruling = translated.items[0]!.ruling;
  expect(ruling.kind).toBe("choice");
  if (ruling.kind !== "choice") return;
  const options = (ruling as typeof ruling & { options?: string[] }).options;
  expect(options).toEqual(["x", "y"]);
  expect(savedAnswerOf(ruling, answerValue(ruling, { kind: "choice", value: "x" }), null)).toEqual({
    classification: "x",
  });
});

test("binary choices carry v1 y/n keys; classify choices leave key unset", () => {
  const binary = translateV1(readProducer("shadow-binary.json")).items[0]!;
  expect(binary.ruling.kind).toBe("choice");
  if (binary.ruling.kind !== "choice") return;
  const byValue = Object.fromEntries(binary.ruling.choices.map((choice) => [choice.value, choice]));
  expect(byValue.keep?.key).toBe("y");
  expect(byValue.drop?.key).toBe("n");
  expect(byValue.keep?.swipe).toBe("right");
  expect(byValue.drop?.swipe).toBe("left");
  const classify = translateV1(readProducer("reader-classify.json")).items[0]!;
  expect(classify.ruling.kind).toBe("choice");
  if (classify.ruling.kind !== "choice") return;
  for (const choice of classify.ruling.choices) {
    expect(choice.key).toBeUndefined();
  }
});

test("ack require_note becomes note required", () => {
  const item = translateV1(readProducer("waivers-ack.json")).items[0]!;
  expect(item.ruling.kind).toBe("ack");
  if (item.ruling.kind !== "ack") return;
  expect(item.ruling.note).toBe("required");
  expect(item.ruling.require_note).toBe(true);
});

test("translator carries sheet_only and sheet_items as envelope sheet_items", () => {
  const packet: RulingPacket = {
    packet_id: "pkt-sheet",
    created_at: "2026-12-18T00:00:00Z",
    epistemic_mode: "triage",
    origin: {
      host: "local",
      store_kind: "x",
      store_path: "y",
      session_id: "s",
      task_id: "t",
    },
    items: [],
    sheet_only: ["sheet_id_one", "sheet_id_two"],
    sheet_items: [
      {
        item_id: "sheet_id_one",
        client_id: "sheet_id_one",
        feature: "prose.flow",
        adapter: "prose.flow",
        inputs_sha256: "8".repeat(64),
        answer: { kind: "approve", actions: ["graduate_to_figure"] },
        show: { text: "First sheet figure" },
      },
      {
        item_id: "sheet_id_two",
        client_id: "sheet_id_two",
        feature: "prose.flow",
        adapter: "prose.flow",
        inputs_sha256: "9".repeat(64),
        answer: { kind: "approve", actions: ["graduate_to_figure"] },
        show: {},
      },
    ],
  };
  const translated = translateV1(packet) as PacketV2 & {
    sheet_items?: Array<{ item_id: string; text: string }>;
    sheet_only?: string[];
  };
  expect(translated.sheet_items).toEqual([
    { item_id: "sheet_id_one", text: "First sheet figure" },
    { item_id: "sheet_id_two", text: "(figure)" },
  ]);
  expect(translated.sheet_only).toEqual(["sheet_id_one", "sheet_id_two"]);
  const loaded = loadPacket(translated);
  expect(loaded.ok).toBe(true);
});

test("conflict_choice takes candidates from answer.candidates, else relayed_candidates", () => {
  const packet = readProducer("conflict-prose.json");
  const item = packet.items[0] as RulingPacket["items"][number] & {
    answer: Record<string, unknown>;
    triage_meta?: Record<string, unknown>;
  };
  item.answer = {
    ...item.answer,
    candidates: [
      { ruling_id: "r-answer", verdicts: { claim_scope: "mild" }, rewrite: "From answer." },
      { ruling_id: 3, verdicts: { claim_scope: "mild" } },
      { ruling_id: "r-bad", verdicts: "nope" },
    ],
  };
  item.triage_meta = {
    ...(item.triage_meta ?? {}),
    relayed_candidates: [{ ruling_id: "r-meta", verdicts: { claim_scope: "clear" } }],
  };
  const translated = translateV1(packet);
  expect(translated.items[0]?.ruling.kind).toBe("conflict");
  if (translated.items[0]?.ruling.kind !== "conflict") return;
  expect(translated.items[0].ruling.candidates).toEqual([
    { ruling_id: "r-answer", verdicts: { claim_scope: "mild" }, rewrite: "From answer." },
  ]);

  const fallback = readProducer("conflict-prose.json");
  const fallbackItem = fallback.items[0] as typeof item;
  fallbackItem.triage_meta = {
    ...(fallbackItem.triage_meta ?? {}),
    relayed_candidates: [
      { ruling_id: "r-meta", verdicts: { claim_scope: "clear" }, owner_rewrite: "Owner." },
      { verdicts: { claim_scope: "mild" } },
    ],
  };
  const translatedFallback = translateV1(fallback);
  expect(translatedFallback.items[0]?.ruling.kind).toBe("conflict");
  if (translatedFallback.items[0]?.ruling.kind !== "conflict") return;
  expect(translatedFallback.items[0].ruling.candidates).toEqual([
    { ruling_id: "r-meta", verdicts: { claim_scope: "clear" }, owner_rewrite: "Owner." },
  ]);
  const loaded = loadPacket(translatedFallback);
  expect(loaded.ok).toBe(true);
});

test("conflict_choice keeps the first candidate for a repeated ruling_id", () => {
  const packet = readProducer("conflict-prose.json");
  const item = packet.items[0] as RulingPacket["items"][number] & {
    answer: Record<string, unknown>;
    triage_meta?: Record<string, unknown>;
  };
  item.answer = {
    ...item.answer,
    candidates: [
      { ruling_id: "r-dup", verdicts: { claim_scope: "mild" }, rewrite: "First rewrite." },
      { ruling_id: "r-dup", verdicts: { claim_scope: "clear" }, rewrite: "Second rewrite." },
      { ruling_id: "r-other", verdicts: { claim_scope: "clear" } },
    ],
  };
  item.triage_meta = {
    ...(item.triage_meta ?? {}),
    relayed_candidates: [
      { ruling_id: "r-dup", verdicts: { claim_scope: "mild" }, rewrite: "First rewrite." },
      { ruling_id: "r-dup", verdicts: { claim_scope: "clear" }, rewrite: "Second rewrite." },
    ],
  };
  const translated = translateV1(packet);
  expect(translated.items[0]?.ruling.kind).toBe("conflict");
  if (translated.items[0]?.ruling.kind !== "conflict") return;
  expect(translated.items[0].ruling.candidates).toEqual([
    { ruling_id: "r-dup", verdicts: { claim_scope: "mild" }, rewrite: "First rewrite." },
    { ruling_id: "r-other", verdicts: { claim_scope: "clear" } },
  ]);
  const loaded = loadPacket(packet);
  expect(loaded.ok).toBe(true);
});
