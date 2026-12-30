import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createOfflineSheetChannel } from "../src/ruling/ArtifactRulingChannel";
import { statusForRefusal } from "../src/ruling/LocalRulingChannel";
import { spawnSync } from "node:child_process";
import { plugin } from "bun";
import { compile, compileModule } from "svelte/compiler";
import { choicesFor } from "../src/ruling/choices";
import { isSavedSkip, packetPrefill, restoredDrafts } from "../src/ruling/draft-state";
import {
  BLIND_REFUSAL_TEXT,
  BlindIsolationError,
  assertBlindSafePacket,
  getBlindAnswerStatus,
  refusalText,
} from "../src/ruling/blind-filter";
import { getTriageAnswerStatus } from "../src/ruling/triage-filter";
import { dialogClosesOn, focusReturnTarget, nextTrapIndex } from "../src/ruling/dialog-focus";
import type {
  BlindRulingItem,
  RulingAnswerSpec,
  SavedAnswerEntry,
  TriageRulingItem,
} from "../src/ruling/types";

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

// --- R7: an empty actions or options list falls back to the defaults ----------------------

test("R7: empty actions or options use the same defaults as a missing list", () => {
  const ack = choicesFor({ kind: "ack", actions: [] } as unknown as RulingAnswerSpec);
  expect(ack.map((c) => c.value)).toEqual(["ack"]);
  const approve = choicesFor({ kind: "approve", actions: [] } as unknown as RulingAnswerSpec);
  expect(approve.map((c) => c.value)).toEqual(["approve", "dismiss"]);
  const classify = choicesFor({ kind: "classify", options: [] } as unknown as RulingAnswerSpec);
  expect(classify.map((c) => c.value)).toEqual(["fixed", "false_positive", "accepted"]);
});

// --- R5: a skip stored only inside answer is a skip --------------------------------------

test("R5: answer.skipped === true counts as skipped in both status helpers", () => {
  const saved: Record<string, SavedAnswerEntry> = {
    t1: { answer: { skipped: true } },
    b1: { answer: { skipped: true } },
  };
  const triageItem = {
    client_id: "t1",
    item_id: "t1",
    answer: { kind: "ack", actions: ["ack"] },
    show: {},
  } as unknown as TriageRulingItem;
  expect(getTriageAnswerStatus(triageItem, saved, new Set())).toBe("skipped");
  const blindItem = {
    client_id: "b1",
    feature: "f",
    adapter: "a",
    inputs_sha256: "h",
    answer: { kind: "binary", positive: "present", negative: "absent" },
    show: {},
    facets: {},
  } as unknown as BlindRulingItem;
  expect(getBlindAnswerStatus(blindItem, saved, new Set())).toBe("skipped");
});

test("R5: isSavedSkip reads either skip flag and nothing else", () => {
  expect(isSavedSkip({ answer: { skipped: true } })).toBe(true);
  expect(isSavedSkip({ answer: {}, skipped: true })).toBe(true);
  expect(isSavedSkip({ answer: { action: "ack" } })).toBe(false);
  expect(isSavedSkip({ answer: { skipped: false } })).toBe(false);
  expect(isSavedSkip(undefined)).toBe(false);
});

// --- R6: a saved non-skipped answer never takes a packet default -------------------------

test("R6: a saved ack without a quote stays empty instead of taking the packet quote", () => {
  const saved = { answer: { action: "ack", note: "ok" } } as SavedAnswerEntry;
  expect(packetPrefill(saved, "packet quote")).toBe("");
  expect(restoredDrafts(saved, undefined).quote).toBeUndefined();
});

test("R6: with no saved answer, or a skipped one, the packet default applies", () => {
  expect(packetPrefill(undefined, "packet quote")).toBe("packet quote");
  expect(packetPrefill({ answer: {}, skipped: true }, "packet quote")).toBe("packet quote");
  expect(packetPrefill({ answer: { skipped: true } }, "packet quote")).toBe("packet quote");
});

// --- R2: a saved figure that is no longer a candidate is not replaced ---------------------

test("R2: a saved figure_id missing from the candidates is kept as unavailable, not selected", () => {
  const saved = {
    answer: { action: "graduate_to_figure", figure_id: "fig-old" },
  } as SavedAnswerEntry;
  const restored = restoredDrafts(saved, [{ figure_id: "fig-new" }]);
  expect(restored.figureId).toBeUndefined();
  expect(restored.unavailableFigureId).toBe("fig-old");
});

test("R2: a saved figure_id that is still a candidate is selected", () => {
  const saved = {
    answer: { action: "graduate_to_figure", figure_id: "fig-new" },
  } as SavedAnswerEntry;
  const restored = restoredDrafts(saved, [{ figure_id: "fig-new" }]);
  expect(restored.figureId).toBe("fig-new");
  expect(restored.unavailableFigureId).toBeUndefined();
});

// --- A1: nested identity keys are refused in blind packets, in every position -------------

function blindPacketWith(
  itemOver: Record<string, unknown> = {},
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    packet_id: "p",
    epistemic_mode: "blind",
    read_only: false,
    created_at: "",
    items: [
      {
        client_id: "c1",
        feature: "f",
        adapter: "a",
        inputs_sha256: "h",
        answer: { kind: "binary", positive: "present", negative: "absent" },
        show: { text: "t" },
        facets: { deck: "d" },
        ...itemOver,
      },
    ],
    sheet_items: [],
    answers: {},
    ...over,
  };
}

const IDENTITY_KEYS = ["subject_key", "client_id_map", "packet_salt"];

test("A1: identity keys are refused at any depth of an item, in any casing", () => {
  for (const key of IDENTITY_KEYS) {
    for (const cased of [key, key.toUpperCase(), key.replace(/_(\w)/, (_m, c: string) => `_${c.toUpperCase()}`)]) {
      const placements: Record<string, unknown>[] = [
        { show: { text: "t", [cased]: "x" } },
        { facets: { deck: "d", [cased]: "x" } },
        { answer: { kind: "binary", positive: "present", negative: "absent", [cased]: "x" } },
        { extra: { deeper: [{ [cased]: "x" }] } },
        { show: { text: "t", [cased]: null } },
        { [cased]: "x" },
      ];
      for (const placed of placements) {
        expect(() => assertBlindSafePacket(blindPacketWith(placed))).toThrow(BlindIsolationError);
      }
    }
  }
});

test("A1: identity keys are refused inside sheet_items and answers", () => {
  for (const key of IDENTITY_KEYS) {
    const sheetItem = {
      client_id: "s1",
      feature: "f",
      adapter: "a",
      inputs_sha256: "h",
      answer: { kind: "binary", positive: "present", negative: "absent" },
      show: { text: "t", [key]: "x" },
      facets: {},
    };
    expect(() => assertBlindSafePacket(blindPacketWith({}, { sheet_items: [sheetItem] }))).toThrow(
      BlindIsolationError,
    );
    const answers = { c1: { answer: { action: "ack", [key]: "x" } } };
    expect(() => assertBlindSafePacket(blindPacketWith({}, { answers }))).toThrow(BlindIsolationError);
  }
});

test("A1: a clean blind packet still passes", () => {
  expect(() => assertBlindSafePacket(blindPacketWith())).not.toThrow();
});

// --- A3: the banner never names the key or the path --------------------------------------

test("A3: a refused blind packet shows the fixed sentence; the key and path stay on the error", () => {
  expect(BLIND_REFUSAL_TEXT).toBe(
    "This page can't be shown because its data failed the calibration check.",
  );
  let caught: unknown;
  try {
    assertBlindSafePacket(blindPacketWith({ is_probe: true }));
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(BlindIsolationError);
  const err = caught as BlindIsolationError;
  expect(err.path).toBe("items[0].is_probe");
  expect(refusalText(err)).toBe(BLIND_REFUSAL_TEXT);
  expect(refusalText(err)).not.toContain("is_probe");
  expect(refusalText(err)).not.toContain("items[0]");
  expect(refusalText(new Error("Other failure"))).toBe("Other failure");
});

// --- A5 and R4: v2 stack keys replace the shortcut legend --------------------------------

test("A5: v2 stack maps declared choice keys and swipe-left skip", () => {
  const src = readFileSync(join(root, "src/ruling/v2/views/StackView.svelte"), "utf8");
  expect(src).toContain("matchChoiceKey(keyMap(current), ev.key)");
  expect(src).toContain("skipCurrent()");
});

test("R4: v2 tag save is a Save button", () => {
  const tags = readFileSync(join(root, "src/ruling/v2/components/TagVerdicts.svelte"), "utf8");
  expect(tags).toContain("Save");
  expect(tags).toContain("Fine (no defect)");
});

// --- A4: pure focus decisions for the shortcuts dialog -----------------------------------

test("A4: Tab and Shift+Tab stay inside the dialog's focusable list", () => {
  expect(nextTrapIndex(0, 3, true)).toBe(2);
  expect(nextTrapIndex(2, 3, false)).toBe(0);
  expect(nextTrapIndex(1, 3, false)).toBe(2);
  expect(nextTrapIndex(-1, 3, false)).toBe(0);
  expect(nextTrapIndex(-1, 3, true)).toBe(2);
  expect(nextTrapIndex(0, 0, false)).toBe(-1);
});

test("A4: focus returns only to an element still in the document", () => {
  const opener = { isConnected: true };
  expect(focusReturnTarget(opener)).toBe(opener);
  expect(focusReturnTarget({ isConnected: false })).toBeNull();
  expect(focusReturnTarget(null)).toBeNull();
});

test("A4: only Escape and ? close the shortcuts dialog", () => {
  expect(dialogClosesOn("Escape")).toBe(true);
  expect(dialogClosesOn("?")).toBe(true);
  expect(dialogClosesOn("j")).toBe(false);
  expect(dialogClosesOn("Enter")).toBe(false);
});

// --- A7: zoom buttons are at least 44px wide ---------------------------------------------

test("A7: zoom buttons get a 44px minimum width", () => {
  const css = (readFileSync(join(root, "src/styles/ui.css"), "utf8") + readFileSync(join(root, "src/styles/ruling.css"), "utf8"));
  expect(css).toMatch(/\.wb-zoom-btns\s+\.wb-btn-sm\s*\{[^}]*min-width:\s*44px/);
});

// --- A8: the publish workflow compares every version with pyproject.toml -----------------

test("A8: the version check fails when package.json or uv.lock drifts from pyproject.toml", () => {
  const script = join(root, "scripts/check-release-versions.py");
  const run = (pyproject: string, pkg: string, lock: string) => {
    const dir = mkdtempSync(join(tmpdir(), "doquet-versions-"));
    try {
      mkdirSync(join(dir, "python"));
      writeFileSync(join(dir, "python", "pyproject.toml"), pyproject);
      writeFileSync(join(dir, "package.json"), pkg);
      writeFileSync(join(dir, "python", "uv.lock"), lock);
      const res = spawnSync("python3", [script], { cwd: dir, encoding: "utf8" });
      return res;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const pyproject = '[project]\nname = "doquet"\nversion = "9.9.9"\n';
  const lockOk = '[[package]]\nname = "doquet"\nversion = "9.9.9"\nsource = { editable = "." }\n';
  const lockBad = '[[package]]\nname = "doquet"\nversion = "9.9.8"\nsource = { editable = "." }\n';
  expect(run(pyproject, '{"version": "9.9.9"}', lockOk).status).toBe(0);
  expect(run(pyproject, '{"version": "9.9.8"}', lockOk).status).not.toBe(0);
  expect(run(pyproject, '{"version": "9.9.9"}', lockBad).status).not.toBe(0);
  expect(existsSync(script)).toBe(true);
  // The workflow runs the check.
  const yml = readFileSync(join(root, ".github/workflows/publish.yml"), "utf8");
  expect(yml).toContain("scripts/check-release-versions.py");
});

// --- A6: the blind page's import graph and the labels.json key set -----------------------

function relativeSpecifiers(file: string): string[] {
  const src = readFileSync(file, "utf8");
  const specs: string[] = [];
  const re =
    /\bfrom\s+["'](\.{1,2}\/[^"']+)["']|\bimport\s+["'](\.{1,2}\/[^"']+)["']|\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
  for (const m of src.matchAll(re)) specs.push((m[1] ?? m[2] ?? m[3])!);
  return specs;
}

function resolveModule(from: string, spec: string): string {
  const base = join(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.svelte`, `${base}.ts`, `${base}.svelte.ts`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`unresolved import ${spec} from ${from}`);
}

test("A6: every module RulingShell reaches through relative imports is free of the retired workbenches", () => {
  const start = join(root, "src/ruling/components/RulingShell.svelte");
  const seen = new Set<string>();
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of relativeSpecifiers(file)) queue.push(resolveModule(file, spec));
  }
  expect(seen.size).toBeGreaterThan(5);
  const reached = [...seen].map((f) => basename(f));
  expect(reached.filter((b) => /TriageWorkbench|BlindWorkbench|RulingLayout|KeyboardLegend|SheetOnlyList|ImageViewer/.test(b))).toEqual([]);
  for (const f of seen) {
    expect(readFileSync(f, "utf8")).not.toMatch(
      /from\s+["'][^"']*(TriageWorkbench|BlindWorkbench)/,
    );
  }
});

test("A6: each ruling in the offline labels.json has exactly the keys the download writes", async () => {
  const captured: Blob[] = [];
  const g = globalThis as Record<string, unknown>;
  const prevDocument = g.document;
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  g.document = {
    createElement: () => ({ click() {}, remove() {}, href: "", download: "" }),
    body: { append() {} },
  };
  URL.createObjectURL = (blob: Blob | MediaSource) => {
    captured.push(blob as Blob);
    return "blob:labels";
  };
  URL.revokeObjectURL = () => {};
  try {
    const packet = {
      schema: "doquet/2",
      epistemic_mode: "blind",
      catalog: "https://github.com/maraxen/doquet/catalogs/ruling/v1",
      a2ui_version: "1.0",
      packet_id: "pkt-labels",
      created_at: "2026-12-03T00:00:00Z",
      origin: { host: "local", store_kind: "rubric_store", store_path: "/tmp/s", session_id: "s", task_id: "t" },
      items: [
        {
          item_id: "blind_1111222233334444",
          client_id: "blind_1111222233334444",
          inputs_sha256: "a".repeat(64),
          ruling: { kind: "tags", tags: ["claim_scope"], severities: ["clear", "mild"] },
          data: { item: { title: "Sample sentence.", text: "Sample sentence." } },
          card: [
            { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["text", "tags"] },
            { id: "text", component: "Text", text: { "@path": "/item/text" } },
            { id: "tags", component: "TagVerdicts" },
          ],
        },
      ],
    } as unknown as Parameters<typeof createOfflineSheetChannel>[0];
    const ch = createOfflineSheetChannel(packet, "blind");
    const res = await ch.submitRule({
      client_id: "blind_1111222233334444",
      packet_id: "pkt-labels",
      inputs_sha256: "a".repeat(64),
      expected_rev: 0,
      answer: { tags: { claim_scope: "clear" } },
      rewrite: null,
    });
    expect(res.ok).toBe(true);
    ch.downloadLabels?.();
    expect(captured.length).toBe(1);
    const body = JSON.parse(await captured[0]!.text()) as {
      packet_id: string;
      rulings: Record<string, unknown>[];
    };
    expect(Object.keys(body).sort()).toEqual(["packet_id", "rulings"]);
    expect(body.rulings.length).toBe(1);
    for (const ruling of body.rulings) {
      expect(Object.keys(ruling).sort()).toEqual([
        "answer",
        "client_id",
        "doc_version",
        "item_id",
        "rewrite",
        "ruled_at",
        "source_path",
        "viewer_id",
      ]);
    }
    ch.destroy();
  } finally {
    g.document = prevDocument;
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
  }
});

// --- Round 2: every answers shape is scanned; the neutral sentence is narrowed -----------

const ANSWER_SHAPES: unknown[] = [
  { c1: [{ packet_salt: "s" }] },
  [{ packet_salt: "s" }],
  { packet_salt: "s" },
  { Subject_Key: null },
];

test("R2-1: identity keys are refused in every shape of answers", () => {
  for (const answers of ANSWER_SHAPES) {
    expect(() => assertBlindSafePacket(blindPacketWith({}, { answers }))).toThrow(BlindIsolationError);
  }
});

test("R2-1: a normal saved answer is still accepted", () => {
  const answers = {
    c1: { answer: { action: "ack", note: "ok" }, rewrite: null, ruled_at: "2026-12-03T00:00:00Z", rev: 1 },
  };
  expect(() => assertBlindSafePacket(blindPacketWith({}, { answers }))).not.toThrow();
});

test("R2-2: only the three blind-gate reasons show the neutral sentence", () => {
  for (const reason of ["forbidden_key", "blind_mode_leakage", "forbidden_blind_filter"]) {
    expect(refusalText(new BlindIsolationError(reason, `${reason}: detail`, "items[0].x"))).toBe(
      BLIND_REFUSAL_TEXT,
    );
  }
  for (const reason of ["invalid_packet", "invalid_item", "epistemic_mode_mismatch"]) {
    expect(refusalText(new BlindIsolationError(reason, `${reason}: own text`))).toBe(`${reason}: own text`);
  }
  expect(refusalText(new BlindIsolationError("something_new", "unexpected text"))).toBe(BLIND_REFUSAL_TEXT);
});

test("R2-2: a missing id names the item by list and index", () => {
  let caught: unknown;
  try {
    assertBlindSafePacket(blindPacketWith({ client_id: "", item_id: "" }));
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(BlindIsolationError);
  expect((caught as Error).message).toBe("invalid_item: items[0] needs a client_id or item_id");
  expect(refusalText(caught)).toBe("invalid_item: items[0] needs a client_id or item_id");
});

test("R2-2: a mode mismatch from the gate keeps its text and maps to channel status error", () => {
  let caught: unknown;
  try {
    assertBlindSafePacket({ epistemic_mode: "triage", items: [] });
  } catch (err) {
    caught = err;
  }
  const text = refusalText(caught);
  expect(text).toContain("epistemic_mode_mismatch");
  expect(statusForRefusal(text)).toBe("error");
  expect(statusForRefusal("Connection refused")).toBe("unreachable");
});
