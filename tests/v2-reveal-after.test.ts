import { expect, test } from "bun:test";
import { plugin } from "bun";
import { readFileSync } from "node:fs";
import { compile, compileModule } from "svelte/compiler";
import { FORBIDDEN_SHOW_KEYS } from "../src/ruling/blind-filter";
import { findBlindLeaks } from "../src/ruling/v2/blind";
import { rulingCatalog } from "../src/ruling/v2/catalog";
import { loadPacket } from "../src/ruling/v2/load";
import { translateV1 } from "../src/ruling/v2/translate";
import type { RulingPacket } from "../src/ruling/types";
import type { ItemV2, PacketV2 } from "../src/ruling/v2/types";
import { CATALOG_ID } from "../src/ruling/v2/catalog";
import { loadOrThrow, renderV2Cards, renderV2List } from "./helpers/v2-ssr";

plugin({
  name: "svelte-v2-reveal-after",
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

const SUGGESTION = "Agent suggests Dismiss \u2014 done: the hook writes the log itself (hooks/a.sh:10).";
const MARKER = "the hook writes the log itself";

function v1Item(
  id: string,
  reveal?: "always" | "after_ruling",
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    client_id: id,
    item_id: `item|${id}`,
    feature: "idea.triage",
    adapter: "idea.triage",
    inputs_sha256: "5".repeat(64),
    answer: { kind: "ack", actions: ["keep", "dismiss"] },
    show: { text: `Idea text ${id}.` },
    triage_meta: {
      suggestion: SUGGESTION,
      suggested_value: "dismiss",
      ...(reveal ? { suggestion_reveal: reveal } : {}),
      ...extra,
    },
  };
}

function v1Packet(
  items: Record<string, unknown>[],
  answers: RulingPacket["answers"] = {},
): RulingPacket {
  return {
    schema_version: "ruling.v1",
    packet_v: 2,
    packet_id: "pkt-reveal",
    created_at: "2026-12-18T00:00:00Z",
    epistemic_mode: "triage",
    origin: { host: "local", store_kind: "x", store_path: "y", session_id: "s", task_id: "t" },
    items: items as RulingPacket["items"],
    answers,
    revs: Object.fromEntries(Object.keys(answers ?? {}).map((id) => [id, 1])),
  };
}

function nativeItem(
  id: string,
  opts: { revealAfter?: boolean; suggestion?: string; suggested?: string } = {},
): ItemV2 {
  const suggestion = opts.suggestion ?? SUGGESTION;
  const suggested = opts.suggested ?? "dismiss";
  const revealAfter = opts.revealAfter !== false;
  const children = revealAfter ? ["body", "choices", "suggestion-reveal"] : ["body", "choices", "suggestion"];
  return {
    item_id: id,
    inputs_sha256: "5".repeat(64),
    ruling: {
      kind: "ack",
      actions: ["keep", "dismiss"],
    },
    data: {
      item: { title: `Idea text ${id}.`, text: `Idea text ${id}.` },
      agent: { suggested, reason: suggestion },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children },
      { id: "body", component: "Text", text: { "@path": "/item/text" } },
      { id: "choices", component: "Choices" },
      {
        id: "suggestion",
        component: "Suggestion",
        value: { "@path": "/agent/suggested" },
        text: { "@path": "/agent/reason" },
      },
      ...(revealAfter
        ? [
            {
              id: "suggestion-reveal",
              component: "Reveal",
              when: { "@call": "isRuled", args: { ruling: { "@path": "/ruling" } } },
              child: "suggestion",
            },
          ]
        : []),
    ],
  };
}

function nativePacket(items: ItemV2[], answers: PacketV2["saved_answers"] = undefined): PacketV2 {
  return {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    packet_id: "pkt-reveal",
    items,
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
    ...(answers !== undefined ? { saved_answers: answers } : {}),
  };
}

async function htmlOf(raw: unknown, ruledCards = false): Promise<string> {
  const packet = loadOrThrow(raw);
  const shell = await renderV2List(packet);
  const cards = await renderV2Cards(packet, ruledCards);
  return `${shell}\n${cards}`;
}

function assertHeldBack(html: string): void {
  expect(html).not.toContain(MARKER);
  expect(html).not.toContain(SUGGESTION);
  expect(html).not.toContain("Just ruled");
}

function assertJustRuled(html: string, agreement: "agree" | "differ"): void {
  expect(html).toContain("Just ruled");
  expect(html).toContain(MARKER);
  expect(html).toContain(`data-suggestion-agreement="${agreement}"`);
  expect(html).toContain(agreement === "agree" ? "agreed" : "differed");
}

test("held back: an unruled after_ruling item has no suggestion anywhere in the DOM", async () => {
  assertHeldBack(await htmlOf(nativePacket([nativeItem("a"), nativeItem("b")])));
  assertHeldBack(await htmlOf(v1Packet([v1Item("a", "after_ruling"), v1Item("b", "after_ruling")])));
});

test("revealed: once ruled, the suggestion shows with the chosen answer", async () => {
  const native = nativePacket([nativeItem("a")], [
    { item_id: "a", answer: { action: "dismiss" }, rev: 1 },
  ] as PacketV2["saved_answers"]);
  const translated = v1Packet([v1Item("a", "after_ruling")], {
    a: { answer: { action: "dismiss" }, rev: 1 },
  });
  assertJustRuled(await htmlOf(native, true), "agree");
  assertJustRuled(await htmlOf(translated, true), "agree");
});

test("agree and differ are marked differently", async () => {
  const nativeSame = nativePacket([nativeItem("a")], [
    { item_id: "a", answer: { action: "dismiss" }, rev: 1 },
  ] as PacketV2["saved_answers"]);
  const nativeOther = nativePacket([nativeItem("a")], [
    { item_id: "a", answer: { action: "keep" }, rev: 1 },
  ] as PacketV2["saved_answers"]);
  const v1Same = v1Packet([v1Item("a", "after_ruling")], { a: { answer: { action: "dismiss" }, rev: 1 } });
  const v1Other = v1Packet([v1Item("a", "after_ruling")], { a: { answer: { action: "keep" }, rev: 1 } });
  const sameNative = await htmlOf(nativeSame, true);
  const otherNative = await htmlOf(nativeOther, true);
  expect(sameNative).toContain('data-suggestion-agreement="agree"');
  expect(sameNative).not.toContain('data-suggestion-agreement="differ"');
  expect(otherNative).toContain('data-suggestion-agreement="differ"');
  expect(otherNative).not.toContain('data-suggestion-agreement="agree"');
  const sameV1 = await htmlOf(v1Same, true);
  const otherV1 = await htmlOf(v1Other, true);
  expect(sameV1).toContain('data-suggestion-agreement="agree"');
  expect(otherV1).toContain('data-suggestion-agreement="differ"');
});

test("a skipped item is not ruled, so the suggestion stays held back", async () => {
  const native = nativePacket([nativeItem("a")], [
    { item_id: "a", answer: { skipped: true }, skipped: true, rev: 1 },
  ] as PacketV2["saved_answers"]);
  const translated = v1Packet([v1Item("a", "after_ruling")], {
    a: { answer: { skipped: true }, skipped: true, rev: 1 },
  });
  assertHeldBack(await htmlOf(native, true));
  assertHeldBack(await htmlOf(translated, true));
});

test("absent or always: shown before ruling, as before", async () => {
  for (const reveal of [undefined, "always"] as const) {
    const native = nativePacket([nativeItem("a", { revealAfter: false })]);
    const translated = v1Packet([v1Item("a", reveal)]);
    const nativeHtml = await htmlOf(native);
    const v1Html = await htmlOf(translated);
    expect(nativeHtml).toContain(MARKER);
    expect(v1Html).toContain(MARKER);
    expect(nativeHtml).not.toContain("Just ruled");
    expect(v1Html).not.toContain("Just ruled");
    expect(nativeHtml).not.toContain("data-suggestion-agreement");
    expect(v1Html).not.toContain("data-suggestion-agreement");
  }
});

test("reveal helpers", () => {
  const isRuled = rulingCatalog.functions.get("isRuled");
  const isSkipped = rulingCatalog.functions.get("isSkipped");
  const agrees = rulingCatalog.functions.get("agreesWithSuggestion");
  expect(isRuled).toBeDefined();
  expect(isSkipped).toBeDefined();
  expect(agrees).toBeDefined();
  expect(isRuled!({ ruling: { status: "ruled", value: "dismiss" } })).toBe(true);
  expect(isRuled!({ ruling: { status: "unruled", value: null } })).toBe(false);
  expect(isRuled!({ ruling: { status: "skipped", value: null } })).toBe(false);
  expect(isSkipped!({ ruling: { status: "skipped", value: null } })).toBe(true);
  expect(
    agrees!({ ruling: { status: "ruled", value: "dismiss" }, suggested: "dismiss" }),
  ).toBe(true);
  expect(agrees!({ ruling: { status: "ruled", value: "keep" }, suggested: "dismiss" })).toBe(false);
  expect(agrees!({ ruling: { status: "ruled", value: "dismiss" }, suggested: SUGGESTION })).toBe(false);
  expect(agrees!({ ruling: { status: "unruled", value: null }, suggested: "dismiss" })).toBe(false);
});

test("suggested_value drives agreement and the chip label, not the text", async () => {
  const text = "Agent suggests something else entirely \u2014 reason.";
  const nativeAgree = nativePacket(
    [nativeItem("v", { suggestion: text, suggested: "seen" })],
    [{ item_id: "v", answer: { action: "seen" }, rev: 1 }] as PacketV2["saved_answers"],
  );
  nativeAgree.items[0]!.ruling = { kind: "ack", actions: ["seen", "dismiss"], labels: { seen: "Seen, no action" } };
  const nativeDiffer = nativePacket(
    [nativeItem("v", { suggestion: text, suggested: "dismiss" })],
    [{ item_id: "v", answer: { action: "seen" }, rev: 1 }] as PacketV2["saved_answers"],
  );
  nativeDiffer.items[0]!.ruling = { kind: "ack", actions: ["seen", "dismiss"], labels: { seen: "Seen, no action" } };

  const v1Agree = v1Packet(
    [
      {
        ...v1Item("v", "after_ruling"),
        answer: { kind: "ack", actions: ["seen", "dismiss"], labels: { seen: "Seen, no action" } },
        triage_meta: { suggestion: text, suggestion_reveal: "after_ruling", suggested_value: "seen" },
      },
    ],
    { v: { answer: { action: "seen" }, rev: 1 } },
  );
  const v1Differ = v1Packet(
    [
      {
        ...v1Item("v", "after_ruling"),
        answer: { kind: "ack", actions: ["seen", "dismiss"], labels: { seen: "Seen, no action" } },
        triage_meta: { suggestion: text, suggestion_reveal: "after_ruling", suggested_value: "dismiss" },
      },
    ],
    { v: { answer: { action: "seen" }, rev: 1 } },
  );

  expect(await htmlOf(nativeAgree, true)).toContain('data-suggestion-agreement="agree"');
  expect(await htmlOf(nativeDiffer, true)).toContain('data-suggestion-agreement="differ"');
  expect(await htmlOf(v1Agree, true)).toContain('data-suggestion-agreement="agree"');
  expect(await htmlOf(v1Differ, true)).toContain('data-suggestion-agreement="differ"');
  const translated = translateV1(v1Agree);
  expect(translated.items[0]?.data.agent?.suggested).toBe("seen");
});

test("text fallback keeps commas inside a label", () => {
  const translated = translateV1(
    v1Packet([
      {
        ...v1Item("v", "after_ruling"),
        answer: {
          kind: "ack",
          actions: ["seen", "dismiss"],
          labels: { seen: "Seen, no action" },
        },
        triage_meta: {
          suggestion: "Agent suggests Seen, no action \u2014 x",
          suggestion_reveal: "after_ruling",
        },
      },
    ]),
  );
  expect(translated.items[0]?.data.agent?.suggested).toBe("Agent suggests Seen, no action \u2014 x");
  expect(translated.items[0]?.data.agent?.reason).toBe("Agent suggests Seen, no action \u2014 x");
  const loaded = loadPacket(translated);
  expect(loaded.ok).toBe(true);
});

test("blind mode: the filter blocks suggestion and suggestion_reveal", () => {
  expect(FORBIDDEN_SHOW_KEYS.has("suggestion")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("suggested_value")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("suggestion_reveal")).toBe(true);
  const leaky: PacketV2 = {
    schema: "doquet/2",
    epistemic_mode: "blind",
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    items: [
      {
        item_id: "blind-1",
        inputs_sha256: "a".repeat(64),
        ruling: { kind: "choice", choices: [{ value: "keep", label: "Keep" }] },
        data: { item: { title: "Blind card" }, agent: { suggested: "keep", reason: SUGGESTION } },
        card: [
          { id: "root", component: "Card", children: ["suggestion-reveal"] },
          {
            id: "suggestion",
            component: "Suggestion",
            value: { "@path": "/agent/suggested" },
            text: { "@path": "/agent/reason" },
          },
          {
            id: "suggestion-reveal",
            component: "Reveal",
            when: { "@call": "isRuled" },
            child: "suggestion",
          },
        ],
      },
    ],
  };
  const leaks = findBlindLeaks(leaky);
  expect(leaks.length).toBeGreaterThan(0);
  const loaded = loadPacket(leaky);
  expect(loaded.ok).toBe(false);

  const v1Blind: RulingPacket = {
    schema_version: "ruling.v1",
    packet_v: 2,
    packet_id: "pkt-blind-reveal",
    created_at: "2026-12-18T00:00:00Z",
    epistemic_mode: "blind",
    origin: { host: "local", store_kind: "x", store_path: "y", session_id: "s", task_id: "t" },
    items: [
      {
        client_id: "blind_0123456789abcdef",
        feature: "prose.rubric",
        adapter: "prose.text",
        inputs_sha256: "a".repeat(64),
        answer: { kind: "binary", positive: "present", negative: "absent" },
        show: { text: "Blind sentence." },
        facets: { deck: "demo", surface: "slide_text", adapter: "prose.text" },
      },
    ],
  };
  const translated = translateV1(v1Blind);
  expect(translated.items[0]?.data.agent ?? {}).toEqual({});
  expect(findBlindLeaks(translated)).toEqual([]);
});
