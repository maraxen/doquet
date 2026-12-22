import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compile, compileModule } from "svelte/compiler";
import { choicesFor } from "../src/ruling/choices";
import type {
  AckAnswerSpec,
  ApproveAnswerSpec,
  BinaryAnswerSpec,
  ClassifyAnswerSpec,
  RulingAnswerSpec,
  RulingPacket,
} from "../src/ruling/types";
import { answerValue, type AnswerInput } from "../src/ruling/v2/answer";
import { loadPacket } from "../src/ruling/v2/load";
import { savedAnswerOf } from "../src/ruling/v2/shell-save";
import { translateV1 } from "../src/ruling/v2/translate";
import type { PacketV2, RulingSpecV2 } from "../src/ruling/v2/types";
import { renderV2Cards } from "./helpers/v2-ssr";

type BunPluginBuild = {
  onLoad: (
    options: { filter: RegExp },
    callback: (args: { path: string }) => { contents: string; loader: string },
  ) => void;
};

type BunRuntime = {
  plugin: (options: { name: string; setup: (build: BunPluginBuild) => void }) => void;
  Transpiler: new (options: { loader: string }) => { transformSync: (source: string) => string };
};

const bunRuntime = (globalThis as unknown as { Bun: BunRuntime }).Bun;
bunRuntime.plugin({
  name: "svelte-v2-helpers",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const { js } = compile(source, { filename: path, generate: "server" });
      return { contents: js.code, loader: "js" };
    });
    build.onLoad({ filter: /\.svelte\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const transpiled = new bunRuntime.Transpiler({ loader: "ts" }).transformSync(source);
      const { js } = compileModule(transpiled, {
        filename: path.replace(/\.ts$/, ".js"),
        generate: "client",
      });
      return { contents: js.code, loader: "js" };
    });
  },
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_DIR = join(ROOT, "fixtures", "ruling", "v2-helpers");
const KINDS = ["ack", "approve", "binary", "choice", "classify", "conflict", "preview", "tags"] as const;

type HelperFixture = {
  kind: (typeof KINDS)[number];
  packet: PacketV2;
  v1_answer: RulingAnswerSpec | null;
  input: AnswerInput;
  note: string | null;
  expected_saved: Record<string, unknown>;
};

function readFixture(kind: string): HelperFixture {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, `${kind}.json`), "utf8")) as HelperFixture;
}

function v1PacketFor(fixture: HelperFixture): RulingPacket {
  if (fixture.v1_answer === null) {
    throw new Error(`${fixture.kind} has no v1 answer spec`);
  }
  const item = fixture.packet.items[0];
  if (item === undefined) throw new Error(`${fixture.kind} packet has no items`);
  return {
    packet_id: fixture.packet.packet_id,
    created_at: "2026-12-21T00:00:00Z",
    epistemic_mode: "triage",
    origin: {
      host: "test",
      store_kind: "memory",
      store_path: "helpers",
      session_id: "s",
      task_id: "t",
    },
    items: [
      {
        item_id: item.item_id,
        client_id: item.item_id,
        feature: "helper",
        adapter: "test",
        inputs_sha256: item.inputs_sha256,
        answer: fixture.v1_answer,
        show: { text: `${fixture.kind} helper` },
      },
    ],
  };
}

/** Remaining callable v1 payload producer for kinds that have buttons. */
function v1ChoicePayload(spec: RulingAnswerSpec, input: AnswerInput): Record<string, unknown> | null {
  if (spec.kind === "binary" && input.kind === "choice") {
    return choicesFor(spec as BinaryAnswerSpec).find((entry) => entry.value === input.value)?.payload ?? null;
  }
  if (spec.kind === "classify" && input.kind === "choice") {
    return choicesFor(spec as ClassifyAnswerSpec).find((entry) => entry.value === input.value)?.payload ?? null;
  }
  if (spec.kind === "ack" && input.kind === "ack") {
    const payload = choicesFor(spec as AckAnswerSpec).find((entry) => entry.value === input.action)?.payload;
    if (!payload) return null;
    return { ...payload, note: null };
  }
  if (spec.kind === "approve" && input.kind === "approve") {
    return choicesFor(spec as ApproveAnswerSpec).find((entry) => entry.value === input.action)?.payload ?? null;
  }
  return null;
}

function v1TagsPayload(input: AnswerInput): Record<string, unknown> | null {
  if (input.kind === "tags" || input.kind === "conflict") {
    return input.fine ? { tags: {} } : { tags: { ...input.tags } };
  }
  return null;
}

/**
 * v1 packets today load through translateV1 and save through savedAnswerOf.
 * The original BlindWorkbench/TriageWorkbench payloadFor methods are gone;
 * this is the live v1 save path.
 */
function v1SavedAnswer(fixture: HelperFixture): Record<string, unknown> {
  if (fixture.v1_answer === null) {
    const item = fixture.packet.items[0];
    if (item === undefined) throw new Error(`${fixture.kind} packet has no items`);
    const ruling = item.ruling;
    return savedAnswerOf(ruling, answerValue(ruling, fixture.input), fixture.note);
  }
  const translated = translateV1(v1PacketFor(fixture));
  const item = translated.items[0];
  if (item === undefined) throw new Error(`${fixture.kind} translated packet has no items`);
  const ruling = item.ruling;
  return savedAnswerOf(ruling, answerValue(ruling, fixture.input), fixture.note);
}

test("helper fixtures cover all eight kinds", () => {
  const kinds = KINDS.map((kind) => readFixture(kind).kind).sort();
  assert.deepEqual(kinds, [...KINDS].sort());
});

for (const kind of KINDS) {
  test(`${kind} helper packet loads and saves the v1 payload`, () => {
    const fixture = readFixture(kind);
    const loaded = loadPacket(fixture.packet);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    const item = loaded.packet.items[0];
    if (item === undefined) throw new Error(`${kind} loaded packet has no items`);
    const ruling = item.ruling as RulingSpecV2;
    const saved = savedAnswerOf(ruling, answerValue(ruling, fixture.input), fixture.note);
    assert.deepEqual(saved, fixture.expected_saved);
    assert.deepEqual(v1SavedAnswer(fixture), fixture.expected_saved);
    if (fixture.v1_answer !== null) {
      const fromChoices = v1ChoicePayload(fixture.v1_answer, fixture.input);
      if (fromChoices !== null) assert.deepEqual(fromChoices, fixture.expected_saved);
      const fromTags = v1TagsPayload(fixture.input);
      if (fromTags !== null && (fixture.kind === "tags" || fixture.kind === "conflict")) {
        assert.deepEqual(fromTags, fixture.expected_saved);
      }
    }
  });
}

test("classify without options: translateV1 and helper fixture save the same payload", () => {
  const fixture = JSON.parse(
    readFileSync(join(FIXTURE_DIR, "classify-default.json"), "utf8"),
  ) as HelperFixture;
  const loaded = loadPacket(fixture.packet);
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;
  const helperItem = loaded.packet.items[0];
  if (helperItem === undefined) throw new Error("classify-default packet has no items");
  const helperRuling = helperItem.ruling as RulingSpecV2;
  const helperSaved = savedAnswerOf(
    helperRuling,
    answerValue(helperRuling, fixture.input),
    fixture.note,
  );
  const translatedSaved = v1SavedAnswer(fixture);
  assert.deepEqual(helperSaved, fixture.expected_saved);
  assert.deepEqual(translatedSaved, helperSaved);
  assert.deepEqual(translatedSaved, { classification: "fixed" });
});

test("extra helper fixtures load and save the documented payloads", () => {
  for (const name of [
    "conflict-candidates",
    "ack-note-required-for",
    "approve-note-required-for",
    "choice-note-required-for",
  ]) {
    const fixture = JSON.parse(readFileSync(join(FIXTURE_DIR, `${name}.json`), "utf8")) as HelperFixture;
    const loaded = loadPacket(fixture.packet);
    assert.equal(loaded.ok, true, name);
    if (!loaded.ok) continue;
    const item = loaded.packet.items[0];
    if (item === undefined) throw new Error(`${name} loaded packet has no items`);
    const ruling = item.ruling as RulingSpecV2;
    const saved = savedAnswerOf(ruling, answerValue(ruling, fixture.input), fixture.note);
    assert.deepEqual(saved, fixture.expected_saved);
  }
});

test("read-only preview renders its action disabled", async () => {
  const fixture = readFixture("preview");
  const loaded = loadPacket(fixture.packet);
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;
  const item = loaded.packet.items[0];
  if (item === undefined) throw new Error("preview packet has no items");
  assert.equal(item.ruling.kind, "preview");
  if (item.ruling.kind === "preview") assert.equal(item.ruling.read_only, true);

  const html = await renderV2Cards(loaded.packet);
  assert.match(html, /echo synthetic/);
  assert.match(html, /<button[^>]*\bdisabled\b/);
});
