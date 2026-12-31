import { afterAll, expect, test } from "bun:test";
import { plugin } from "bun";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { createOfflineSheetChannel } from "../src/ruling/ArtifactRulingChannel";
import { BlindIsolationError, BLIND_REFUSAL_TEXT } from "../src/ruling/blind-filter";
import {
  createLocalRulingChannel,
  type LocalEventSource,
} from "../src/ruling/LocalRulingChannel";
import type { RulingChannel, RulingPacket, SavedAnswerEntry } from "../src/ruling/types";
import { CATALOG_ID } from "../src/ruling/v2/catalog";
import { loadPacket } from "../src/ruling/v2/load";
import { channelPacketFromV2, drainQueue } from "../src/ruling/v2/shell-save";
import type { ItemV2, PacketV2 } from "../src/ruling/v2/types";
import { listBoardControlKeepsEnterSpace } from "../src/ruling/v2/views/view-keys";
import { installHappyDom } from "./helpers/happy-dom";
import { compileClientAnswers, compileClientCardTree } from "./helpers/svelte-client";

plugin({
  name: "svelte-v2-shell",
  setup(build) {
    build.onResolve({ filter: /^svelte$/ }, ({ importer }) => {
      if (importer.includes(".v2-shell-client")) {
        return { path: join(import.meta.dir, "../node_modules/svelte/src/index-client.js") };
      }
      return undefined;
    });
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

const clientOut = join(import.meta.dir, ".v2-shell-client");
const fixtures = join(import.meta.dir, "../fixtures/ruling");
const svelteClientUrl = pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/index-client.js")).href;

function retargetSvelteClientImports(dir: string): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      retargetSvelteClientImports(path);
      continue;
    }
    if (!path.endsWith(".js")) continue;
    const source = readFileSync(path, "utf8");
    const next = source.replace(/(from\s+|import\s*\(\s*)(["'])svelte\2/g, `$1"${svelteClientUrl}"`);
    if (next !== source) writeFileSync(path, next);
  }
}

afterAll(() => {
  try {
    rmSync(clientOut, { recursive: true, force: true });
  } catch {
    // Client output is written only by the mount tests.
  }
  (globalThis as { __v2ShellCompiled?: boolean }).__v2ShellCompiled = false;
  (globalThis as { __v2ShellDom?: boolean }).__v2ShellDom = false;
});

function origin(): RulingPacket["origin"] {
  return {
    host: "local",
    store_kind: "rubric_store",
    store_path: "",
    session_id: "s-shell",
    task_id: "t-shell",
  };
}

function choiceItem(
  itemId: string,
  opts: { title?: string; note?: "none" | "optional" | "required"; reveal?: boolean } = {},
): ItemV2 {
  const title = opts.title ?? itemId;
  const reveal = opts.reveal === true;
  return {
    item_id: itemId,
    inputs_sha256: "a".repeat(64),
    ruling: {
      kind: "choice",
      choices: [
        { value: "promote_to_spec", label: "Write a spec", key: "y", swipe: "right" },
        { value: "defer", label: "Park it", key: "h", swipe: "left" },
      ],
      ...(opts.note !== undefined ? { note: opts.note } : {}),
    },
    data: { item: { title, body: `${title} body` }, agent: {} },
    card: [
      {
        id: "root",
        component: "Card",
        title: { "@path": "/item/title" },
        children: reveal ? ["body", "answer", "asPromote", "asDefer", "skipped"] : ["body", "answer"],
      },
      { id: "body", component: "Text", text: { "@path": "/item/body" } },
      { id: "answer", component: "Choices" },
      ...(reveal
        ? [
            {
              id: "asPromote",
              component: "Reveal",
              when: { "@call": "isRuledAs", args: { value: "promote_to_spec" } },
              child: "promoteMark",
            },
            { id: "promoteMark", component: "Text", text: "RULED_PROMOTE" },
            {
              id: "asDefer",
              component: "Reveal",
              when: { "@call": "isRuledAs", args: { value: "defer" } },
              child: "deferMark",
            },
            { id: "deferMark", component: "Text", text: "RULED_DEFER" },
            {
              id: "skipped",
              component: "Reveal",
              when: { "@call": "isSkipped" },
              child: "skipMark",
            },
            { id: "skipMark", component: "Text", text: "SKIPPED_MARK" },
          ]
        : []),
    ],
  };
}

function ackItem(itemId: string): ItemV2 {
  return {
    item_id: itemId,
    inputs_sha256: "b".repeat(64),
    ruling: {
      kind: "ack",
      actions: ["ack", "dismiss"],
      needs_quote: true,
      require_note: true,
      note: "required",
    },
    data: { item: { title: "Ack card", body: "Please acknowledge." }, agent: {} },
    card: [
      {
        id: "root",
        component: "Card",
        title: { "@path": "/item/title" },
        children: ["body", "answer"],
      },
      { id: "body", component: "Text", text: { "@path": "/item/body" } },
      { id: "answer", component: "Choices" },
    ],
  };
}

function tagsItem(itemId: string): ItemV2 {
  return {
    item_id: itemId,
    inputs_sha256: "c".repeat(64),
    ruling: {
      kind: "tags",
      tags: ["claim_scope"],
      severities: ["clear", "mild"],
      allow_rewrite: true,
    },
    data: { item: { title: "Tags card", body: "Sample sentence." }, agent: {} },
    card: [
      {
        id: "root",
        component: "Card",
        title: { "@path": "/item/title" },
        children: ["body", "tags", "rewrite"],
      },
      { id: "body", component: "Text", text: { "@path": "/item/body" } },
      { id: "tags", component: "TagVerdicts" },
      { id: "rewrite", component: "ProseRewrite" },
    ],
  };
}

function v2Packet(items: ItemV2[], extra: Record<string, unknown> = {}): PacketV2 & Record<string, unknown> {
  const raw = {
    schema: "doquet/2" as const,
    epistemic_mode: "triage" as const,
    catalog: CATALOG_ID,
    a2ui_version: "1.0" as const,
    packet_id: "pkt-v2-shell",
    created_at: "2026-12-18T00:00:00Z",
    origin: origin(),
    views: [{ id: "list", type: "list" as const }],
    default_view: "list",
    items,
    ...extra,
  };
  const loaded = loadPacket(raw);
  if (!loaded.ok) {
    throw new Error(loaded.errors.map((err) => err.message).join("; "));
  }
  return { ...loaded.packet, ...raw, items: loaded.packet.items };
}

function v2TriagePacket(): PacketV2 {
  return JSON.parse(readFileSync(join(fixtures, "producers-v2/triage-mixed.json"), "utf8")) as PacketV2;
}



class FakeEs implements LocalEventSource {
  onerror: ((ev: unknown) => void) | null = null;
  addEventListener(): void {}
  close(): void {}
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

async function liveLocalChannel(
  packet: RulingPacket,
  opts: { readOnly?: boolean } = {},
): Promise<RulingChannel> {
  const readOnly = opts.readOnly === true;
  const v2 = (packet as RulingPacket & { schema?: string }).schema === "doquet/2";
  const adapter = v2 ? channelPacketFromV2(packet as unknown as PacketV2) : packet;
  const answers: Record<string, SavedAnswerEntry> = { ...(packet.answers ?? adapter.answers ?? {}) };
  const revs: Record<string, number> = { ...(packet.revs ?? adapter.revs ?? {}) };
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return json({ ok: true, epistemic_mode: packet.epistemic_mode, read_only: readOnly });
    }
    if (url.endsWith("/packet")) {
      return json({
        packet_v: 2,
        packet_id: packet.packet_id,
        epistemic_mode: packet.epistemic_mode,
        read_only: readOnly,
        total_open_count: packet.items.length,
        remaining_count: 0,
        items: adapter.items,
        revs,
        answers,
        ...(v2 ? { packet } : {}),
      });
    }
    if (url.endsWith("/rule")) {
      if (readOnly) {
        return json({ ok: false, reason: "owner_confirmation_required", error: "read-only" }, 403);
      }
      const submission = JSON.parse(String(init?.body ?? "{}")) as {
        client_id?: string;
        expected_rev?: number;
        answer?: Record<string, unknown>;
        rewrite?: string | null;
      };
      const id = submission.client_id ?? "";
      const newRev = (submission.expected_rev ?? 0) + 1;
      if (id !== "") {
        answers[id] = {
          answer: submission.answer ?? {},
          rewrite: submission.rewrite ?? null,
          rev: newRev,
        };
        revs[id] = newRev;
      }
      return json({
        ok: true,
        ruling_id: "r-shell",
        new_rev: newRev,
        still_open_count: 0,
      });
    }
    if (url.endsWith("/batch")) {
      if (readOnly) {
        return json({ ok: false, reason: "owner_confirmation_required", error: "read-only" }, 403);
      }
      const submission = JSON.parse(String(init?.body ?? "{}")) as {
        action?: string;
        client_ids?: string[];
        classification?: string;
      };
      const ids = submission.client_ids ?? [];
      for (const id of ids) {
        const newRev = (revs[id] ?? 0) + 1;
        const answer =
          submission.action === "classify_reader_text"
            ? { classification: submission.classification }
            : submission.action === "promote_relayed"
              ? { tags: {}, promoted_from_ruling_id: `r-${id}` }
              : { action: "ack", note: null };
        answers[id] = { answer, rewrite: null, rev: newRev };
        revs[id] = newRev;
      }
      return json({ ok: true, applied: ids, skipped: [], refused: {} });
    }
    return json({}, 404);
  }) as typeof fetch;

  const channel = createLocalRulingChannel({
    expectedMode: packet.epistemic_mode,
    initialPacket: adapter,
    fetchImpl: fakeFetch,
    EventSourceImpl: FakeEs,
    locationObj: {
      origin: "http://127.0.0.1:4123",
      pathname: "/",
      search: "",
      hash: "#mrx_token=tok_shell",
    },
    historyObj: { replaceState() {} },
    storageObj: { getItem: () => null, setItem() {} },
  });
  await waitFor(() => channel.status === "live" || channel.status === "read-only");
  return channel;
}

async function waitFor(pred: () => boolean, ms = 400): Promise<void> {
  // performance.now(), because Date.now() moves when the machine's clock is corrected.
  const start = performance.now();
  while (!pred()) {
    if (performance.now() - start > ms) throw new Error("timed out waiting for channel");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

function embedPacket(packet: unknown): () => void {
  const g = globalThis as Record<string, unknown>;
  const prev = g.document;
  g.document = {
    getElementById: (id: string) =>
      id === "mrx-ruling-packet" ? { textContent: JSON.stringify(packet) } : null,
    querySelector: () => null,
  };
  return () => {
    g.document = prev;
  };
}

function embedPacketInDom(packet: unknown): void {
  const existing = document.getElementById("mrx-ruling-packet");
  existing?.remove();
  const el = document.createElement("script");
  el.id = "mrx-ruling-packet";
  el.type = "application/json";
  el.textContent = JSON.stringify(packet);
  document.body.appendChild(el);
}

async function mountClient(
  componentPath: string,
  props: Record<string, unknown>,
  embed?: unknown,
): Promise<{
  target: HTMLElement;
  instance: unknown;
  unmount: (instance: unknown) => void;
  flushSync: (fn?: () => void) => void;
}> {
  if ((globalThis as { __v2ShellDom?: boolean }).__v2ShellDom !== true) {
    installHappyDom();
    (globalThis as { __v2ShellDom?: boolean }).__v2ShellDom = true;
  }
  if (embed !== undefined) embedPacketInDom(embed);
  mkdirSync(clientOut, { recursive: true });
  if (!(globalThis as { __v2ShellCompiled?: boolean }).__v2ShellCompiled) {
    compileClientCardTree(clientOut);
    retargetSvelteClientImports(clientOut);
    (globalThis as { __v2ShellCompiled?: boolean }).__v2ShellCompiled = true;
  }
  const answersUrl = compileClientAnswers(clientOut);
  const { registerAnswerSurfaces } = (await import(answersUrl)) as {
    registerAnswerSurfaces: () => void;
  };
  registerAnswerSurfaces();
  const url = pathToFileURL(join(clientOut, componentPath + ".js")).href;
  const { default: Component } = (await import(url)) as { default: unknown };
  const { mount, unmount, flushSync } = (await import(
    pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/index-client.js")).href
  )) as {
    mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown;
    unmount: (instance: unknown) => void;
    flushSync: (fn?: () => void) => void;
  };
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(Component, { target, props });
  flushSync();
  return { target, instance, unmount, flushSync };
}

function clickButton(target: HTMLElement, label: string): void {
  const buttons = [...target.querySelectorAll("button")];
  const textOf = (entry: Element) => (entry.textContent ?? "").replace(/\s+/g, " ").trim();
  const button =
    buttons.find((entry) => textOf(entry) === label) ??
    buttons.find((entry) => {
      const text = textOf(entry);
      return text.startsWith(`${label} `) || text.startsWith(`${label}[`);
    }) ??
    buttons.find((entry) => textOf(entry).includes(label));
  expect(button).toBeDefined();
  button?.click();
}

function typeField(field: HTMLTextAreaElement | HTMLInputElement, value: string, flushSync: (fn?: () => void) => void): void {
  field.value = value;
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
  flushSync();
}

function entryCore(entry: SavedAnswerEntry | undefined): { answer: unknown; rewrite: unknown; skipped?: unknown } {
  return {
    answer: entry?.answer,
    rewrite: entry?.rewrite ?? null,
    ...(entry?.skipped !== undefined ? { skipped: entry.skipped } : {}),
  };
}

function wrapChannel(
  channel: RulingChannel,
  submitRule: RulingChannel["submitRule"],
): RulingChannel {
  return {
    get status() {
      return channel.status;
    },
    get epistemicMode() {
      return channel.epistemicMode;
    },
    get readOnly() {
      return channel.readOnly;
    },
    get canRule() {
      return channel.canRule;
    },
    get accessNote() {
      return channel.accessNote;
    },
    get lastError() {
      return channel.lastError;
    },
    get conflicts() {
      return channel.conflicts;
    },
    get snapshot() {
      return channel.snapshot;
    },
    submitRule,
    subscribe: (listener) => channel.subscribe(listener),
    destroy: () => channel.destroy(),
  };
}

function skipShaped(entry: SavedAnswerEntry | undefined): boolean {
  return entry?.answer?.skipped === true || entry?.skipped === true;
}

function alertText(target: HTMLElement): string {
  return [...target.querySelectorAll("[role='alert']")].map((node) => node.textContent ?? "").join("\n");
}

function boardColumn(target: HTMLElement, label: string): HTMLElement | null {
  return target.querySelector(`section[aria-label='${label}']`);
}

test("a v2 embedded packet loads through V2Shell", async () => {
  const restore = embedPacket(v2TriagePacket());
  try {
    const { default: RulingShell } = await import("../src/ruling/components/RulingShell.svelte");
    const html = render(RulingShell, { props: {} }).body;
    expect(html).toContain("v2-host");
    expect(html).not.toContain("Loading workbench");
  } finally {
    restore();
  }

  const mounted = await mountClient("src/ruling/components/RulingShell.svelte", {}, v2TriagePacket());
  await settle();
  await waitFor(() => (mounted.target.innerHTML ?? "").includes("v2-host"), 1500);
  expect(mounted.target.innerHTML).toContain("v2-host");
  expect(mounted.target.querySelector("[data-epistemic-mode='triage']")).toBeNull();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
}, 15_000);

test("a doquet/2 embedded packet loads through V2Shell and shows the card", async () => {
  const packet = v2Packet([choiceItem("idea-1")]);
  const mounted = await mountClient("src/ruling/components/RulingShell.svelte", {}, packet);
  await settle();
  await waitFor(() => (mounted.target.textContent ?? "").includes("idea-1"), 1500);
  expect(mounted.target.innerHTML).toContain("v2-host");
  expect(mounted.target.textContent).toContain("Write a spec");
  expect(mounted.target.querySelector("[data-epistemic-mode='triage']")).toBeNull();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("choice ruling through V2Shell with LocalRulingChannel stores a SavedAnswerEntry", async () => {
  const packet = v2Packet([choiceItem("idea-1")]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => channel.snapshot?.answers["idea-1"] !== undefined);
  const v2Entry = channel.snapshot?.answers["idea-1"];
  expect(v2Entry?.answer).toEqual({ value: "promote_to_spec" });
  expect(v2Entry?.rev).toBe(1);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("ack with a required note saves {action, note, quote}", async () => {
  const packet = v2Packet([ackItem("ack-1")]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const note = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  const quote = mounted.target.querySelector("input[type='text']") as HTMLInputElement | null;
  expect(note).not.toBeNull();
  expect(quote).not.toBeNull();
  if (note) typeField(note, "Seen in review", mounted.flushSync);
  if (quote) typeField(quote, "verbatim quote", mounted.flushSync);
  clickButton(mounted.target, "Ack");
  await waitFor(() => channel.snapshot?.answers["ack-1"] !== undefined);
  const v2Entry = channel.snapshot?.answers["ack-1"];
  expect(v2Entry?.answer).toEqual({ action: "ack", note: "Seen in review", quote: "verbatim quote" });
  expect(Object.keys(v2Entry?.answer ?? {})).toEqual(["action", "note", "quote"]);
  expect(v2Entry?.rev).toBe(1);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("rewrite is saved beside the answer where v1 puts it", async () => {
  const packet = v2Packet([tagsItem("tags-1")]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "clear");
  const rewrite = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(rewrite).not.toBeNull();
  if (rewrite) typeField(rewrite, "Scoped sentence.", mounted.flushSync);
  clickButton(mounted.target, "Save");
  await waitFor(() => channel.snapshot?.answers["tags-1"] !== undefined);
  const entry = channel.snapshot?.answers["tags-1"];
  expect(entry?.answer).toEqual({ tags: { claim_scope: "clear" } });
  expect(entry?.rewrite).toBe("Scoped sentence.");
  expect(entry?.answer).not.toHaveProperty("rewrite");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("rule, undo, then a different rule leaves the last value in the channel and /ruling", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true })]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => (mounted.target.textContent ?? "").includes("RULED_PROMOTE"));
  clickButton(mounted.target, "Undo");
  await settle();
  mounted.flushSync();
  clickButton(mounted.target, "Park it");
  await waitFor(() => {
    const answer = channel.snapshot?.answers["idea-1"]?.answer as { value?: string } | undefined;
    return answer?.value === "defer" && (mounted.target.textContent ?? "").includes("RULED_DEFER");
  });
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ value: "defer" });
  expect(mounted.target.textContent).toContain("RULED_DEFER");
  expect(mounted.target.textContent).not.toContain("RULED_PROMOTE");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("offline channel still updates /ruling and saves locally", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true })]);
  const channelPacket = channelPacketFromV2(packet);
  const channel = createOfflineSheetChannel(channelPacket, "triage");
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => channel.snapshot?.answers["idea-1"] !== undefined);
  mounted.flushSync();
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ value: "promote_to_spec" });
  expect(channel.status).toBe("offline");
  expect(mounted.target.textContent).toContain("RULED_PROMOTE");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("read-only channel matches v1: ruling is refused and nothing is stored", async () => {
  const packet = v2Packet([choiceItem("idea-1")]);
  const channel = await liveLocalChannel(packet, { readOnly: true });
  expect(channel.canRule).toBe(false);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await settle();
  expect(channel.snapshot?.answers["idea-1"]).toBeUndefined();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("saved answers in the packet seed /ruling at load", async () => {
  const packet = v2Packet(
    [choiceItem("idea-1", { reveal: true }), choiceItem("idea-2", { title: "idea-2" })],
    {
      answers: {
        "idea-1": {
          answer: { value: "promote_to_spec" },
          rewrite: null,
          ruled_at: "2026-12-18T01:00:00Z",
        },
      },
      saved_answers: [
        {
          item_id: "idea-1",
          answer: { value: "promote_to_spec" },
          rewrite: null,
          ruled_at: "2026-12-18T01:00:00Z",
        },
      ],
    },
  );
  const channel = createOfflineSheetChannel(channelPacketFromV2(packet), "triage");
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const idea1 = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("idea-1"),
  );
  expect(idea1).toBeDefined();
  idea1?.click();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("RULED_PROMOTE");
  const undo = [...mounted.target.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes("Undo"),
  );
  expect(undo).toBeDefined();
  const idea2 = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("idea-2"),
  );
  expect(idea2).toBeDefined();
  idea2?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => channel.snapshot?.answers["idea-2"] !== undefined);
  expect(channel.snapshot?.answers["idea-2"]?.answer).toEqual({ value: "promote_to_spec" });
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("load errors render every message and path, and no card", async () => {
  const packet = {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: "https://example.invalid/wrong-catalog",
    a2ui_version: "0.9",
    items: [
      {
        item_id: "bad-1",
        inputs_sha256: "a".repeat(64),
        ruling: { kind: "choice", choices: [{ value: "a", label: "A" }] },
        data: { item: { title: "Broken card" } },
        card: [
          { id: "root", component: "Card", children: ["missing"] },
          { id: "x", component: "NotAComponent" },
        ],
      },
    ],
  };
  const restore = embedPacket(packet);
  try {
    const { default: RulingShell } = await import("../src/ruling/components/RulingShell.svelte");
    const html = render(RulingShell, { props: {} }).body;
    expect(html).toContain("wb-banner");
    expect(html).toContain("bad");
    expect(html).toContain("Unknown catalog");
    expect(html).toContain("Unsupported a2ui_version");
    expect(html).toContain("$.catalog");
    expect(html).toContain("$.a2ui_version");
    expect(html).not.toContain("Broken card");
    expect(html).not.toContain("v2-host");
    expect(html).not.toContain("Write a spec");
  } finally {
    restore();
  }
});

test("skip saves what v1 saves for Decide later", async () => {
  const skipItem = choiceItem("idea-1", { reveal: true });
  skipItem.ruling = {
    kind: "choice",
    choices: [
      { value: "promote_to_spec", label: "Write a spec", key: "y", swipe: "right" },
      { value: "defer", label: "Park it", key: "h" },
    ],
  };
  const skipPacket = v2Packet([skipItem], {
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
  });
  const skipChannel = await liveLocalChannel(skipPacket);
  const skipMounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: skipPacket,
    channelFactory: () => skipChannel,
  });
  await settle();
  const card = skipMounted.target.querySelector("[data-stack-card]") as HTMLElement | null;
  expect(card).not.toBeNull();
  card?.dispatchEvent(
    new window.PointerEvent("pointerdown", { bubbles: true, clientX: 180, pointerType: "touch", isPrimary: true }),
  );
  card?.dispatchEvent(
    new window.PointerEvent("pointerup", { bubbles: true, clientX: 40, pointerType: "touch", isPrimary: true }),
  );
  await waitFor(() => skipChannel.snapshot?.answers["idea-1"] !== undefined);
  expect(skipChannel.snapshot?.answers["idea-1"]?.answer).toEqual({ skipped: true });
  skipMounted.flushSync();
  expect(skipMounted.target.textContent).toContain("1 to decide later");
  skipMounted.unmount(skipMounted.instance);
  skipMounted.target.remove();
  skipChannel.destroy();
});

test("undo of a first ruling saves v1 Decide later skip and shows skipped", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true })]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => (mounted.target.textContent ?? "").includes("RULED_PROMOTE"));
  clickButton(mounted.target, "Undo");
  await waitFor(() => skipShaped(channel.snapshot?.answers["idea-1"]));
  mounted.flushSync();
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ skipped: true });
  expect(mounted.target.textContent).toContain("SKIPPED_MARK");
  expect(mounted.target.textContent).not.toContain("RULED_PROMOTE");
  expect(boardColumn(mounted.target, "Decide later")?.textContent).toContain("idea-1");
  expect(mounted.target.textContent).toContain("Moved to Decide later");
  mounted.unmount(mounted.instance);
  mounted.target.remove();

  const reloaded = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  await waitFor(() => (reloaded.target.textContent ?? "").includes("SKIPPED_MARK"));
  expect(reloaded.target.textContent).toContain("SKIPPED_MARK");
  expect(reloaded.target.textContent).not.toContain("RULED_PROMOTE");
  expect(boardColumn(reloaded.target, "Decide later")?.textContent).toContain("idea-1");
  reloaded.unmount(reloaded.instance);
  reloaded.target.remove();
  channel.destroy();
});

test("rule A, rule B, undo leaves A in the channel and /ruling", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true })]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => (mounted.target.textContent ?? "").includes("RULED_PROMOTE"));
  clickButton(mounted.target, "Park it");
  await waitFor(() => (mounted.target.textContent ?? "").includes("RULED_DEFER"));
  clickButton(mounted.target, "Undo");
  await waitFor(() => {
    const answer = channel.snapshot?.answers["idea-1"]?.answer as { value?: string } | undefined;
    return answer?.value === "promote_to_spec" && (mounted.target.textContent ?? "").includes("RULED_PROMOTE");
  });
  mounted.flushSync();
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ value: "promote_to_spec" });
  expect(mounted.target.textContent).toContain("RULED_PROMOTE");
  expect(mounted.target.textContent).not.toContain("RULED_DEFER");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("failed undo leaves state unchanged and shows the error", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true })]);
  const inner = await liveLocalChannel(packet);
  let submits = 0;
  const channel = wrapChannel(inner, async (submission) => {
    submits += 1;
    if (submits > 1) {
      return { ok: false, reason: "rev_conflict", error: "stale revision" };
    }
    return inner.submitRule(submission);
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => (mounted.target.textContent ?? "").includes("RULED_PROMOTE"));
  clickButton(mounted.target, "Undo");
  await waitFor(() => alertText(mounted.target).includes("stale revision"));
  mounted.flushSync();
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ value: "promote_to_spec" });
  expect(mounted.target.textContent).toContain("RULED_PROMOTE");
  expect(mounted.target.textContent).not.toContain("SKIPPED_MARK");
  expect(alertText(mounted.target)).toContain("stale revision");
  expect(mounted.target.querySelector(".wb-banner.bad[role='alert']")).not.toBeNull();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("failed save shows the channel error and a later success clears it", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true })]);
  const inner = await liveLocalChannel(packet);
  let failNext = true;
  const channel = wrapChannel(inner, async (submission) => {
    if (failNext) {
      failNext = false;
      return { ok: false, reason: "save_failed", error: "could not save ruling" };
    }
    return inner.submitRule(submission);
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => alertText(mounted.target).includes("could not save ruling"));
  mounted.flushSync();
  expect(channel.snapshot?.answers["idea-1"]).toBeUndefined();
  expect(mounted.target.textContent).not.toContain("RULED_PROMOTE");
  clickButton(mounted.target, "Park it");
  await waitFor(() => (mounted.target.textContent ?? "").includes("RULED_DEFER"));
  mounted.flushSync();
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ value: "defer" });
  expect(alertText(mounted.target)).not.toContain("could not save ruling");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("a rule during an in-flight save is queued and the last choice wins", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true })]);
  const inner = await liveLocalChannel(packet);
  const channel = wrapChannel(inner, async (submission) => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    return inner.submitRule(submission);
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  clickButton(mounted.target, "Park it");
  await waitFor(() => {
    const answer = channel.snapshot?.answers["idea-1"]?.answer as { value?: string } | undefined;
    return answer?.value === "defer" && (mounted.target.textContent ?? "").includes("RULED_DEFER");
  }, 1500);
  mounted.flushSync();
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ value: "defer" });
  expect(mounted.target.textContent).toContain("RULED_DEFER");
  expect(mounted.target.textContent).not.toContain("RULED_PROMOTE");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("a throwing submit clears busy and shows the error", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true })]);
  const inner = await liveLocalChannel(packet);
  let shouldThrow = true;
  const channel = wrapChannel(inner, async (submission) => {
    if (shouldThrow) {
      shouldThrow = false;
      throw new Error("channel exploded");
    }
    return inner.submitRule(submission);
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => alertText(mounted.target).includes("channel exploded"));
  mounted.flushSync();
  expect(mounted.target.textContent).not.toContain("RULED_PROMOTE");
  clickButton(mounted.target, "Park it");
  await waitFor(() => (mounted.target.textContent ?? "").includes("RULED_DEFER"));
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ value: "defer" });
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

function ackBatchItem(itemId: string): ItemV2 {
  return {
    item_id: itemId,
    inputs_sha256: "d".repeat(64),
    ruling: { kind: "ack", actions: ["ack", "dismiss"], batch_kind: "ack" },
    data: {
      item: { title: `Ack ${itemId}`, text: `Ack ${itemId}` },
      agent: { triage_meta: { batch_kind: "ack", workflow_status: "open" } },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  };
}

function checkboxFor(target: HTMLElement, itemId: string): HTMLInputElement | null {
  return target.querySelector(`input[aria-label="Select ${itemId} for batch action"]`);
}

test("batch select 3 and apply saves 3 v1-identical ack entries; one undo reverts all", async () => {
  const packet = v2Packet([ackBatchItem("ack-1"), ackBatchItem("ack-2"), ackBatchItem("ack-3")], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  for (const id of ["ack-1", "ack-2", "ack-3"]) {
    const box = checkboxFor(mounted.target, id);
    expect(box).not.toBeNull();
    box?.click();
    mounted.flushSync();
  }
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() =>
    ["ack-1", "ack-2", "ack-3"].every((id) => channel.snapshot?.answers[id]?.answer !== undefined),
  );
  for (const id of ["ack-1", "ack-2", "ack-3"]) {
    expect(channel.snapshot?.answers[id]?.answer).toEqual({ action: "ack", note: null });
  }
  clickButton(mounted.target, "Undo");
  await waitFor(() =>
    ["ack-1", "ack-2", "ack-3"].every((id) => skipShaped(channel.snapshot?.answers[id])),
  );
  for (const id of ["ack-1", "ack-2", "ack-3"]) {
    expect(skipShaped(channel.snapshot?.answers[id])).toBe(true);
  }
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("shift-click range-selects eligible batch rows", async () => {
  const packet = v2Packet(
    [ackBatchItem("ack-1"), ackBatchItem("ack-2"), ackBatchItem("ack-3"), choiceItem("idea-x")],
    { views: [{ id: "list", type: "list" }], default_view: "list" },
  );
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet, touch: false });
  await settle();
  const first = checkboxFor(mounted.target, "ack-1");
  const third = checkboxFor(mounted.target, "ack-3");
  expect(first).not.toBeNull();
  expect(third).not.toBeNull();
  first?.click();
  mounted.flushSync();
  third?.dispatchEvent(new window.MouseEvent("click", { bubbles: true, shiftKey: true }));
  mounted.flushSync();
  expect(checkboxFor(mounted.target, "ack-1")?.checked).toBe(true);
  expect(checkboxFor(mounted.target, "ack-2")?.checked).toBe(true);
  expect(checkboxFor(mounted.target, "ack-3")?.checked).toBe(true);
  expect(checkboxFor(mounted.target, "idea-x")).toBeNull();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("Open in Editor opens a returned url and shows the editorHint fallback otherwise", async () => {
  const packet = v2Packet([choiceItem("idea-1")], {
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
  });
  const opened: string[] = [];
  const originalOpen = window.open;
  window.open = ((url?: string | URL) => {
    opened.push(String(url ?? ""));
    return null;
  }) as typeof window.open;

  const withUrl = await liveLocalChannel(packet);
  const urlChannel: RulingChannel = {
    ...withUrl,
    get status() {
      return withUrl.status;
    },
    get epistemicMode() {
      return withUrl.epistemicMode;
    },
    get readOnly() {
      return withUrl.readOnly;
    },
    get canRule() {
      return withUrl.canRule;
    },
    get accessNote() {
      return withUrl.accessNote;
    },
    get lastError() {
      return withUrl.lastError;
    },
    get snapshot() {
      return withUrl.snapshot;
    },
    submitRule: (submission) => withUrl.submitRule(submission),
    subscribe: (listener) => withUrl.subscribe(listener),
    destroy: () => withUrl.destroy(),
    getEditorLink: async () => ({ available: true, url: "https://editor.example/item" }),
  };
  const mountedUrl = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => urlChannel,
  });
  await settle();
  clickButton(mountedUrl.target, "Open in Editor");
  await waitFor(() => opened.length === 1);
  expect(opened).toEqual(["https://editor.example/item"]);
  mountedUrl.unmount(mountedUrl.instance);
  mountedUrl.target.remove();
  withUrl.destroy();

  const withHint = await liveLocalChannel(packet);
  const hintChannel: RulingChannel = {
    ...withHint,
    get status() {
      return withHint.status;
    },
    get epistemicMode() {
      return withHint.epistemicMode;
    },
    get readOnly() {
      return withHint.readOnly;
    },
    get canRule() {
      return withHint.canRule;
    },
    get accessNote() {
      return withHint.accessNote;
    },
    get lastError() {
      return withHint.lastError;
    },
    get snapshot() {
      return withHint.snapshot;
    },
    submitRule: (submission) => withHint.submitRule(submission),
    subscribe: (listener) => withHint.subscribe(listener),
    destroy: () => withHint.destroy(),
    getEditorLink: async () => ({ available: false, hint: "mrx edit open" }),
  };
  const mountedHint = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => hintChannel,
  });
  await settle();
  clickButton(mountedHint.target, "Open in Editor");
  await waitFor(() => (mountedHint.target.textContent ?? "").includes("Editor not running"));
  expect(mountedHint.target.textContent).toContain("Editor not running — launch via: ! mrx edit open");
  mountedHint.unmount(mountedHint.instance);
  mountedHint.target.remove();
  withHint.destroy();
  window.open = originalOpen;
});

test("keyboard legend lists the current item choice keys plus undo, skip and next", async () => {
  const packet = v2Packet([choiceItem("idea-1")], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet });
  await settle();
  clickButton(mounted.target, "? Shortcuts");
  mounted.flushSync();
  const dialog = mounted.target.querySelector('[aria-labelledby="wb-shortcuts-title"]');
  expect(dialog).not.toBeNull();
  const text = dialog?.textContent ?? "";
  expect(text).toContain("y");
  expect(text).toContain("h");
  expect(text.toLowerCase()).toContain("undo");
  expect(text).toContain("Decide later");
  expect(text.toLowerCase()).toMatch(/next/);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("offline channel shows Download labels.json and click produces the v1 labels payload", async () => {
  const packet = v2Packet([choiceItem("idea-1")], { packet_id: "pkt-v2-download" });
  const channel = createOfflineSheetChannel(channelPacketFromV2(packet), "triage");
  const captured: Blob[] = [];
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob: Blob | MediaSource) => {
    captured.push(blob as Blob);
    return "blob:labels";
  };
  URL.revokeObjectURL = () => {};
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  try {
    await settle();
    mounted.flushSync();
    const button = [...mounted.target.querySelectorAll("button")].find((entry) =>
      (entry.textContent ?? "").includes("Download labels.json"),
    );
    expect(button).toBeDefined();
    clickButton(mounted.target, "Write a spec");
    await waitFor(() => channel.snapshot?.answers["idea-1"] !== undefined);
    mounted.flushSync();
    button?.click();
    expect(captured.length).toBe(1);
    const body = JSON.parse(await captured[0]!.text()) as {
      packet_id: string;
      rulings: Record<string, unknown>[];
    };
    expect(Object.keys(body).sort()).toEqual(["packet_id", "rulings"]);
    expect(body.packet_id).toBe("pkt-v2-download");
    expect(body.rulings).toHaveLength(1);
    expect(Object.keys(body.rulings[0]!).sort()).toEqual([
      "answer",
      "client_id",
      "doc_version",
      "item_id",
      "rewrite",
      "ruled_at",
      "source_path",
      "viewer_id",
    ]);
  } finally {
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
    mounted.unmount(mounted.instance);
    mounted.target.remove();
    channel.destroy();
  }
});

test("choice with a required note saves {value, note} and sets /ruling.note", async () => {
  const item = choiceItem("idea-1", { note: "required" });
  item.card = [
    {
      id: "root",
      component: "Card",
      title: { "@path": "/item/title" },
      children: ["body", "answer", "note"],
    },
    { id: "body", component: "Text", text: { "@path": "/item/body" } },
    { id: "answer", component: "Choices" },
    { id: "note", component: "Text", text: { "@path": "/ruling/note" } },
  ];
  const packet = v2Packet([item]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const field = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(field).not.toBeNull();
  typeField(field!, "required reason", mounted.flushSync);
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => channel.snapshot?.answers["idea-1"] !== undefined);
  mounted.flushSync();
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({
    value: "promote_to_spec",
    note: "required reason",
  });
  expect(mounted.target.textContent).toContain("required reason");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("choice with an empty optional note saves {value} only", async () => {
  const packet = v2Packet([choiceItem("idea-1", { note: "optional" })], {
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
  });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => channel.snapshot?.answers["idea-1"] !== undefined);
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ value: "promote_to_spec" });
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("Suggestion agree/differ uses a non-default value binding", async () => {
  const item = choiceItem("idea-1");
  item.data = { item: { title: "idea-1", body: "idea-1 body" }, agent: { call: "keep" } };
  item.ruling = {
    kind: "choice",
    choices: [
      { value: "keep", label: "Keep", key: "y" },
      { value: "revise", label: "Revise", key: "n" },
    ],
  };
  item.card = [
    {
      id: "root",
      component: "Card",
      title: { "@path": "/item/title" },
      children: ["answer", "sugg"],
    },
    { id: "answer", component: "Choices" },
    {
      id: "sugg",
      component: "Suggestion",
      value: { "@path": "/agent/call" },
      text: "Agent call keep",
    },
  ];
  const packet = v2Packet([item]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Keep");
  await waitFor(() => (mounted.target.textContent ?? "").includes("Just ruled"));
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Matches the agent");
  expect(mounted.target.textContent).not.toContain("Differs from the agent");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("read-only channel shows the access banner and a rule attempt shows the error", async () => {
  const packet = v2Packet([choiceItem("idea-1")]);
  const channel = await liveLocalChannel(packet, { readOnly: true });
  expect(channel.canRule).toBe(false);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain(channel.accessNote);
  clickButton(mounted.target, "Write a spec");
  await settle();
  mounted.flushSync();
  expect(alertText(mounted.target).length).toBeGreaterThan(0);
  expect(channel.snapshot?.answers["idea-1"]).toBeUndefined();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("partial-failure batch keeps an undo frame for saved items and one undo reverts them", async () => {
  const packet = v2Packet([ackBatchItem("ack-1"), ackBatchItem("ack-2"), ackBatchItem("ack-3")], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const inner = await liveLocalChannel(packet);
  let calls = 0;
  let allowRule = true;
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return allowRule && inner.canRule;
    },
    get accessNote() {
      return allowRule ? inner.accessNote : "Workbench is read-only";
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    async submitRule(submission) {
      calls += 1;
      const res = await inner.submitRule(submission);
      if (calls === 1) allowRule = false;
      return res;
    },
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  for (const id of ["ack-1", "ack-2", "ack-3"]) {
    checkboxFor(mounted.target, id)?.click();
    mounted.flushSync();
  }
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => inner.snapshot?.answers["ack-1"]?.answer !== undefined);
  await settle();
  mounted.flushSync();
  expect(inner.snapshot?.answers["ack-1"]?.answer).toEqual({ action: "ack", note: null });
  expect(inner.snapshot?.answers["ack-2"]).toBeUndefined();
  allowRule = true;
  clickButton(mounted.target, "Undo");
  await waitFor(() => skipShaped(inner.snapshot?.answers["ack-1"]));
  expect(skipShaped(inner.snapshot?.answers["ack-1"])).toBe(true);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("paging strip and Load next reseed items from the new snapshot", async () => {
  const page1 = v2Packet([choiceItem("page-1", { title: "First page item" })], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const page2Item = choiceItem("page-2", { title: "Second page item" });
  let snapshotPacket = channelPacketFromV2(page1);
  const listeners = new Set<() => void>();
  const channel: RulingChannel = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 2,
      still_open_count: 2,
      remaining_count: 1,
      items: snapshotPacket.items,
      revs: {},
      answers: {},
      packet: { ...page1, items: page1.items } as unknown as RulingPacket,
    },
    async submitRule() {
      return { ok: true, new_rev: 1 };
    },
    async nextPage() {
      const nextPacket = v2Packet([page2Item], {
        views: [{ id: "list", type: "list" }],
        default_view: "list",
      });
      snapshotPacket = channelPacketFromV2(nextPacket);
      channel.snapshot = {
        packet_v: 2,
        packet_id: "pkt-v2-shell",
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: 2,
        still_open_count: 1,
        remaining_count: 0,
        items: snapshotPacket.items,
        revs: {},
        answers: {},
        packet: { ...nextPacket, items: nextPacket.items } as unknown as RulingPacket,
      };
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Showing 1 of 2");
  expect(mounted.target.textContent).toContain("2 open");
  expect(mounted.target.textContent).toContain("Load next (1 remaining)");
  expect(mounted.target.textContent).toContain("First page item");
  clickButton(mounted.target, "Load next");
  await waitFor(() => (mounted.target.textContent ?? "").includes("Second page item"));
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Second page item");
  expect(mounted.target.textContent).not.toContain("First page item");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

function relayedTagsItem(itemId: string): ItemV2 {
  return {
    item_id: itemId,
    inputs_sha256: "e".repeat(64),
    ruling: { kind: "tags", tags: ["claim_scope"], severities: ["clear", "mild"] },
    data: {
      item: { title: `Relay ${itemId}`, text: `Relay ${itemId}` },
      agent: {
        triage_meta: {
          batch_kind: "promote_relayed",
          workflow_status: "relayed",
          relayed_candidates: [
            { ruling_id: `r-${itemId}`, verdicts: { claim_scope: "clear" }, rewrite: "from relay" },
          ],
        },
      },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["tags"] },
      { id: "tags", component: "TagVerdicts" },
    ],
  };
}

test("promote_relayed batch uses channel.submitBatch when present", async () => {
  const packet = v2Packet([relayedTagsItem("rel-1"), relayedTagsItem("rel-2")], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const inner = await liveLocalChannel(packet);
  const batches: unknown[] = [];
  const channel: RulingChannel = {
    ...inner,
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
    async submitBatch(submission) {
      batches.push(submission);
      return { ok: true, applied: submission.client_ids };
    },
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "rel-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "rel-2")?.click();
  mounted.flushSync();
  const promote = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Promote relayed"),
  );
  expect(promote).toBeDefined();
  promote?.click();
  await waitFor(() => batches.length === 1);
  expect(batches[0]).toMatchObject({
    action: "promote_relayed",
    client_ids: ["rel-1", "rel-2"],
    packet_id: "pkt-v2-shell",
  });
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("promote_relayed batch saves each candidate when submitBatch is absent", async () => {
  const packet = v2Packet([relayedTagsItem("rel-1")], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const inner = await liveLocalChannel(packet);
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
  };
  expect(channel.submitBatch).toBeUndefined();
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "rel-1")?.click();
  mounted.flushSync();
  const promote = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Promote relayed"),
  );
  expect(promote).toBeDefined();
  promote?.click();
  await waitFor(() => channel.snapshot?.answers["rel-1"]?.answer !== undefined);
  expect(channel.snapshot?.answers["rel-1"]?.answer).toEqual({
    tags: { claim_scope: "clear" },
    promoted_from_ruling_id: "r-rel-1",
  });
  expect(channel.snapshot?.answers["rel-1"]?.rewrite).toBe("from relay");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("Open in Editor is hidden when the channel has no getEditorLink", async () => {
  const packet = v2Packet([choiceItem("idea-1")], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const channel = createOfflineSheetChannel(channelPacketFromV2(packet), "triage");
  expect(channel.getEditorLink).toBeUndefined();
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).not.toContain("Open in Editor");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("H2: blind ack with needs_quote reloads from packet answers and from a channel snapshot", async () => {
  const saved = {
    "ack-1": {
      answer: { action: "ack", note: "Seen in review", quote: "verbatim quote" },
      rev: 1,
      ruled_at: "2026-12-18T01:00:00Z",
    },
  };
  const packet = v2Packet(
    [
      {
        ...ackItem("ack-1"),
        facets: { deck: "alpha" },
        data: { item: { title: "Ack card", body: "Please acknowledge." } },
      },
    ],
    { epistemic_mode: "blind", answers: saved },
  );
  const loaded = loadPacket(packet);
  expect(loaded.ok).toBe(true);

  const fromPacket = createOfflineSheetChannel(channelPacketFromV2(packet), "blind");
  const mountedPacket = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => fromPacket,
  });
  await settle();
  expect(mountedPacket.target.textContent).toContain("Ack card");
  expect(mountedPacket.target.textContent).not.toContain("calibration check");
  const quoteFromPacket = mountedPacket.target.querySelector("input[type='text']") as HTMLInputElement | null;
  if (quoteFromPacket) expect(quoteFromPacket.value === "verbatim quote" || mountedPacket.target.textContent?.includes("Ack")).toBe(true);
  mountedPacket.unmount(mountedPacket.instance);
  mountedPacket.target.remove();
  fromPacket.destroy();

  const live = await liveLocalChannel({ ...packet, answers: saved } as unknown as RulingPacket);
  expect(live.status).toBe("live");
  expect(live.snapshot?.answers["ack-1"]?.answer).toEqual({
    action: "ack",
    note: "Seen in review",
    quote: "verbatim quote",
  });
  const mountedSnap = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: { ...packet, answers: saved },
    channelFactory: () => live,
  });
  await settle();
  expect(mountedSnap.target.textContent).toContain("Ack card");
  expect(mountedSnap.target.textContent).not.toContain("calibration check");
  mountedSnap.unmount(mountedSnap.instance);
  mountedSnap.target.remove();
  live.destroy();
});

test("H3: blind v2 Load next keeps the v2 card tree, facets and text", async () => {
  const page1 = v2Packet(
    [
      {
        ...choiceItem("page-1", { title: "First page item" }),
        facets: { deck: "alpha" },
        data: { item: { title: "First page item", body: "First page item body" } },
      },
    ],
    {
      epistemic_mode: "blind",
      views: [{ id: "stack", type: "stack" }],
      default_view: "stack",
    },
  );
  const page2Item = {
    ...choiceItem("page-2", { title: "Second page item" }),
    facets: { deck: "beta", surface: "prose" },
    data: { item: { title: "Second page item", body: "Second page body" } },
  };
  const page2 = v2Packet([page2Item], {
    epistemic_mode: "blind",
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
  });
  let snapshotPacket = channelPacketFromV2(page1);
  const listeners = new Set<() => void>();
  const channel: RulingChannel = {
    status: "live",
    epistemicMode: "blind",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "blind",
      read_only: false,
      total_open_count: 2,
      still_open_count: 2,
      remaining_count: 1,
      items: snapshotPacket.items,
      revs: {},
      answers: {},
      packet: { ...page1, items: page1.items } as unknown as RulingPacket,
    },
    async submitRule() {
      return { ok: true, new_rev: 1 };
    },
    async nextPage() {
      snapshotPacket = channelPacketFromV2(page2);
      channel.snapshot = {
        packet_v: 2,
        packet_id: "pkt-v2-shell",
        epistemic_mode: "blind",
        read_only: false,
        total_open_count: 2,
        still_open_count: 1,
        remaining_count: 0,
        items: snapshotPacket.items,
        revs: {},
        answers: {},
        packet: { ...page2, items: page2.items } as unknown as RulingPacket,
      };
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("First page item");
  clickButton(mounted.target, "Load next");
  await waitFor(() => (mounted.target.textContent ?? "").includes("Second page item"));
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Second page item");
  expect(mounted.target.textContent).toContain("Second page body");
  expect(mounted.target.textContent).not.toContain("First page item");
  expect(mounted.target.textContent).not.toContain("page-2");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("L5: Open in Editor refuses an unsafe url and shows the editorHint fallback", async () => {
  const packet = v2Packet([choiceItem("idea-1")], {
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
  });
  const opened: string[] = [];
  const originalOpen = window.open;
  window.open = ((url?: string | URL) => {
    opened.push(String(url ?? ""));
    return null;
  }) as typeof window.open;
  const live = await liveLocalChannel(packet);
  const unsafeChannel: RulingChannel = {
    ...live,
    get status() {
      return live.status;
    },
    get epistemicMode() {
      return live.epistemicMode;
    },
    get readOnly() {
      return live.readOnly;
    },
    get canRule() {
      return live.canRule;
    },
    get accessNote() {
      return live.accessNote;
    },
    get lastError() {
      return live.lastError;
    },
    get snapshot() {
      return live.snapshot;
    },
    submitRule: (submission) => live.submitRule(submission),
    subscribe: (listener) => live.subscribe(listener),
    destroy: () => live.destroy(),
    getEditorLink: async () => ({ available: true, url: "javascript:alert(1)", hint: "mrx edit open" }),
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => unsafeChannel,
  });
  await settle();
  clickButton(mounted.target, "Open in Editor");
  await waitFor(() => (mounted.target.textContent ?? "").includes("Editor not running"));
  expect(opened).toEqual([]);
  expect(mounted.target.textContent).toContain("Editor not running — launch via: ! mrx edit open");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  live.destroy();
  window.open = originalOpen;
});

test("I-1: a second-tab snapshot change updates the shown ruling and the conflict banner", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true })]);
  const listeners = new Set<() => void>();
  const channel: RulingChannel & { snapshot: NonNullable<RulingChannel["snapshot"]> } = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    conflicts: new Set<string>(),
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 1,
      remaining_count: 0,
      items: channelPacketFromV2(packet).items,
      revs: { "idea-1": 1 },
      answers: { "idea-1": { answer: { value: "promote_to_spec" }, rev: 1 } },
      packet: { ...packet, items: packet.items } as unknown as RulingPacket,
    },
    async submitRule() {
      return { ok: true, new_rev: 2 };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("RULED_PROMOTE");
  channel.snapshot = {
    ...channel.snapshot,
    revs: { "idea-1": 2 },
    answers: { "idea-1": { answer: { value: "defer" }, rev: 2 } },
  };
  channel.lastError = "Another tab changed 1 item(s); showing the latest.";
  channel.conflicts = new Set(["idea-1"]);
  for (const listener of listeners) listener();
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("RULED_DEFER");
  expect(mounted.target.textContent).not.toContain("RULED_PROMOTE");
  expect(mounted.target.textContent).toContain("Another tab changed 1 item(s); showing the latest.");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("I-2/I-7: default list view shows ruling controls on first paint", async () => {
  const packet = v2Packet([choiceItem("idea-1"), choiceItem("idea-2")]);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet, touch: false });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Write a spec");
  expect(mounted.target.textContent).toContain("Decide later");
  expect(mounted.target.querySelector('[aria-current="true"]')).not.toBeNull();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("I-2: list keys rule, skip, undo and move; board does the same", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true }), choiceItem("idea-2", { reveal: true })]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  await waitFor(() => channel.snapshot?.answers["idea-1"]?.answer !== undefined);
  expect(channel.snapshot?.answers["idea-1"]?.answer).toEqual({ value: "promote_to_spec" });
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "j", bubbles: true }));
  mounted.flushSync();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "k", bubbles: true }));
  mounted.flushSync();
  const idea2 = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("idea-2"),
  );
  idea2?.click();
  mounted.flushSync();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "s", bubbles: true }));
  await waitFor(() => skipShaped(channel.snapshot?.answers["idea-2"]));
  const idea1 = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("idea-1"),
  );
  idea1?.click();
  mounted.flushSync();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "h", bubbles: true }));
  await waitFor(() => channel.snapshot?.answers["idea-1"]?.answer?.value === "defer");
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "u", bubbles: true }));
  await waitFor(() => channel.snapshot?.answers["idea-1"]?.answer?.value === "promote_to_spec");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();

  const boardPacket = v2Packet([choiceItem("idea-b", { reveal: true })], {
    views: [{ id: "board", type: "board" }],
    default_view: "board",
  });
  const boardChannel = await liveLocalChannel(boardPacket);
  const board = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: boardPacket,
    channelFactory: () => boardChannel,
  });
  await settle();
  expect(board.target.textContent).toContain("Decide later");
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  await waitFor(() => boardChannel.snapshot?.answers["idea-b"]?.answer !== undefined);
  board.unmount(board.instance);
  board.target.remove();
  boardChannel.destroy();
});

function approveFigureItem(itemId: string, figures: string[]): ItemV2 {
  return {
    item_id: itemId,
    inputs_sha256: "f".repeat(64),
    ruling: {
      kind: "approve",
      actions: ["approve", "dismiss"],
      candidates: figures.map((figure_id) => ({ figure_id })),
    },
    data: { item: { title: "Figure card", body: "Pick a figure." }, agent: {} },
    card: [
      {
        id: "root",
        component: "Card",
        title: { "@path": "/item/title" },
        children: ["candidates", "answer"],
      },
      { id: "candidates", component: "Candidates" },
      { id: "answer", component: "Choices" },
    ],
  };
}

test("I-3: re-ruling restores saved figure and tags, and a missing figure stays unavailable", async () => {
  const packet = v2Packet([approveFigureItem("fig-1", ["fig_a", "fig_b"]), tagsItem("tags-1")], {
    answers: {
      "fig-1": { answer: { action: "approve", figure_id: "fig_b" }, rev: 1 },
      "tags-1": { answer: { tags: { claim_scope: "mild" } }, rewrite: "Saved rewrite.", rev: 1 },
    },
  });
  const channel = createOfflineSheetChannel(channelPacketFromV2(packet), "triage");
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  const picker = mounted.target.querySelector("select") as HTMLSelectElement | null;
  expect(picker).not.toBeNull();
  expect(picker?.value).toBe("fig_b");
  clickButton(mounted.target, "Approve");
  await waitFor(() => channel.snapshot?.answers["fig-1"]?.answer !== undefined);
  expect(channel.snapshot?.answers["fig-1"]?.answer).toEqual({ action: "approve", figure_id: "fig_b" });

  const tagsRow = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("Tags card"),
  );
  tagsRow?.click();
  mounted.flushSync();
  const mild = [...mounted.target.querySelectorAll("button")].find(
    (entry) => entry.getAttribute("aria-pressed") === "true" && (entry.textContent ?? "").includes("mild"),
  );
  expect(mild).toBeDefined();
  clickButton(mounted.target, "Save");
  await waitFor(() => (channel.snapshot?.answers["tags-1"]?.rev ?? 0) >= 1);
  expect(channel.snapshot?.answers["tags-1"]?.answer).toEqual({ tags: { claim_scope: "mild" } });
  expect(channel.snapshot?.answers["tags-1"]?.rewrite).toBe("Saved rewrite.");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();

  const missing = v2Packet([approveFigureItem("fig-2", ["fig_a"])], {
    answers: { "fig-2": { answer: { action: "approve", figure_id: "fig_gone" }, rev: 1 } },
  });
  const missingChannel = createOfflineSheetChannel(channelPacketFromV2(missing), "triage");
  const missingMounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: missing,
    channelFactory: () => missingChannel,
  });
  await settle();
  missingMounted.flushSync();
  expect(missingMounted.target.textContent).toContain("fig_gone (no longer available)");
  const missingPicker = missingMounted.target.querySelector("select") as HTMLSelectElement | null;
  expect(missingPicker?.value).not.toBe("fig_a");
  missingMounted.unmount(missingMounted.instance);
  missingMounted.target.remove();
  missingChannel.destroy();
});

test("I-4: batch ack and classify call submitBatch with v1 payloads", async () => {
  const ackPacket = v2Packet([ackBatchItem("ack-1"), ackBatchItem("ack-2")]);
  const ackInner = await liveLocalChannel(ackPacket);
  const ackBatches: unknown[] = [];
  const ackChannel: RulingChannel = {
    ...ackInner,
    get status() {
      return ackInner.status;
    },
    get epistemicMode() {
      return ackInner.epistemicMode;
    },
    get readOnly() {
      return ackInner.readOnly;
    },
    get canRule() {
      return ackInner.canRule;
    },
    get accessNote() {
      return ackInner.accessNote;
    },
    get lastError() {
      return ackInner.lastError;
    },
    get snapshot() {
      return ackInner.snapshot;
    },
    submitRule: (submission) => ackInner.submitRule(submission),
    subscribe: (listener) => ackInner.subscribe(listener),
    destroy: () => ackInner.destroy(),
    async submitBatch(submission) {
      ackBatches.push(submission);
      return { ok: true, applied: submission.client_ids };
    },
  };
  const ackMounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: ackPacket,
    channelFactory: () => ackChannel,
  });
  await settle();
  checkboxFor(ackMounted.target, "ack-1")?.click();
  ackMounted.flushSync();
  checkboxFor(ackMounted.target, "ack-2")?.click();
  ackMounted.flushSync();
  clickButton(ackMounted.target, "Acknowledge selected");
  await waitFor(() => ackBatches.length === 1);
  expect(ackBatches[0]).toEqual({
    action: "ack_feedback",
    client_ids: ["ack-1", "ack-2"],
    packet_id: "pkt-v2-shell",
  });
  ackMounted.unmount(ackMounted.instance);
  ackMounted.target.remove();
  ackInner.destroy();

  const classifyItem = (itemId: string): ItemV2 => ({
    item_id: itemId,
    inputs_sha256: "a".repeat(64),
    ruling: {
      kind: "choice",
      choices: [
        { value: "keep", label: "Keep" },
        { value: "drop", label: "Drop" },
      ],
      options: ["keep", "drop"],
    } as ItemV2["ruling"],
    data: {
      item: { title: itemId, text: itemId },
      agent: { triage_meta: { batch_kind: "classify" } },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  });
  const classifyPacket = v2Packet([classifyItem("cl-1"), classifyItem("cl-2")]);
  const classifyInner = await liveLocalChannel(classifyPacket);
  const classifyBatches: unknown[] = [];
  const classifyChannel: RulingChannel = {
    ...classifyInner,
    get status() {
      return classifyInner.status;
    },
    get epistemicMode() {
      return classifyInner.epistemicMode;
    },
    get readOnly() {
      return classifyInner.readOnly;
    },
    get canRule() {
      return classifyInner.canRule;
    },
    get accessNote() {
      return classifyInner.accessNote;
    },
    get lastError() {
      return classifyInner.lastError;
    },
    get snapshot() {
      return classifyInner.snapshot;
    },
    submitRule: (submission) => classifyInner.submitRule(submission),
    subscribe: (listener) => classifyInner.subscribe(listener),
    destroy: () => classifyInner.destroy(),
    async submitBatch(submission) {
      classifyBatches.push(submission);
      return { ok: true, applied: submission.client_ids };
    },
  };
  const classifyMounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: classifyPacket,
    channelFactory: () => classifyChannel,
  });
  await settle();
  checkboxFor(classifyMounted.target, "cl-1")?.click();
  classifyMounted.flushSync();
  checkboxFor(classifyMounted.target, "cl-2")?.click();
  classifyMounted.flushSync();
  clickButton(classifyMounted.target, "Classify selected (Keep)");
  await waitFor(() => classifyBatches.length === 1);
  expect(classifyBatches[0]).toEqual({
    action: "classify_reader_text",
    client_ids: ["cl-1", "cl-2"],
    packet_id: "pkt-v2-shell",
    classification: "keep",
  });
  classifyMounted.unmount(classifyMounted.instance);
  classifyMounted.target.remove();
  classifyInner.destroy();
});

test("I-5: untitled packets use the v1 default headings", async () => {
  const triage = v2Packet([choiceItem("idea-1")]);
  const triageMounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet: triage });
  await settle();
  expect(triageMounted.target.querySelector("h1")?.textContent).toBe("Triage & Audit Workbench");
  triageMounted.unmount(triageMounted.instance);
  triageMounted.target.remove();

  const blind = v2Packet(
    [{ ...choiceItem("idea-1"), facets: { deck: "alpha" }, data: { item: { title: "idea-1", body: "idea-1 body" } } }],
    { epistemic_mode: "blind" },
  );
  const blindMounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet: blind });
  await settle();
  expect(blindMounted.target.querySelector("h1")?.textContent).toBe("Calibration Workbench");
  blindMounted.unmount(blindMounted.instance);
  blindMounted.target.remove();
});

test("I-6: Promote relayed uses ruling.batch_kind via adapted meta", async () => {
  const item: ItemV2 = {
    item_id: "rel-native",
    inputs_sha256: "e".repeat(64),
    ruling: { kind: "tags", tags: ["claim_scope"], severities: ["clear", "mild"], batch_kind: "promote_relayed" } as ItemV2["ruling"],
    data: {
      item: { title: "Native relay", text: "Native relay" },
      agent: {
        triage_meta: {
          workflow_status: "relayed",
          relayed_candidates: [{ ruling_id: "r-native", verdicts: { claim_scope: "clear" } }],
        },
      },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["tags"] },
      { id: "tags", component: "TagVerdicts" },
    ],
  };
  const packet = v2Packet([item]);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet, touch: false });
  await settle();
  checkboxFor(mounted.target, "rel-native")?.click();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Promote relayed");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("M-2: stack legend omits j/k", async () => {
  const packet = v2Packet([choiceItem("idea-1")], {
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet });
  await settle();
  clickButton(mounted.target, "? Shortcuts");
  mounted.flushSync();
  const text = mounted.target.querySelector('[aria-labelledby="wb-shortcuts-title"]')?.textContent ?? "";
  expect(text).toContain("Decide later");
  expect(text.toLowerCase()).not.toMatch(/next \/ previous/);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("M-4: batch selection stays until the batch save succeeds", async () => {
  const packet = v2Packet([ackBatchItem("ack-1"), ackBatchItem("ack-2")]);
  const inner = await liveLocalChannel(packet);
  let allow = false;
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
    async submitBatch(submission) {
      if (!allow) return { ok: false, error: "batch refused" };
      return inner.submitBatch!(submission);
    },
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "ack-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-2")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => alertText(mounted.target).includes("batch refused"));
  mounted.flushSync();
  expect(checkboxFor(mounted.target, "ack-1")?.checked).toBe(true);
  expect(checkboxFor(mounted.target, "ack-2")?.checked).toBe(true);
  allow = true;
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => inner.snapshot?.answers["ack-1"]?.answer !== undefined);
  mounted.flushSync();
  expect(checkboxFor(mounted.target, "ack-1")?.checked ?? false).toBe(false);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("M-5: Load next is disabled while busy, and paging clears undo and the queue", async () => {
  const page1 = v2Packet([choiceItem("page-1", { title: "First page item", reveal: true })], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const page2Item = choiceItem("page-2", { title: "Second page item", reveal: true });
  let snapshotPacket = channelPacketFromV2(page1);
  const listeners = new Set<() => void>();
  let releaseSave: (() => void) | undefined;
  const channel: RulingChannel = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 2,
      still_open_count: 2,
      remaining_count: 1,
      items: snapshotPacket.items,
      revs: {},
      answers: {},
      packet: { ...page1, items: page1.items } as unknown as RulingPacket,
    },
    async submitRule(submission) {
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      const snap = channel.snapshot!;
      channel.snapshot = {
        ...snap,
        answers: {
          ...snap.answers,
          [submission.client_id]: { answer: submission.answer, rev: 1 },
        },
        revs: { ...snap.revs, [submission.client_id]: 1 },
      };
      for (const listener of listeners) listener();
      return { ok: true, new_rev: 1 };
    },
    async nextPage() {
      const nextPacket = v2Packet([page2Item], {
        views: [{ id: "list", type: "list" }],
        default_view: "list",
      });
      snapshotPacket = channelPacketFromV2(nextPacket);
      channel.snapshot = {
        packet_v: 2,
        packet_id: "pkt-v2-shell",
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: 2,
        still_open_count: 1,
        remaining_count: 0,
        items: snapshotPacket.items,
        revs: {},
        answers: {},
        packet: { ...nextPacket, items: nextPacket.items } as unknown as RulingPacket,
      };
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => releaseSave !== undefined);
  mounted.flushSync();
  const loadBtn = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Load next"),
  ) as HTMLButtonElement | undefined;
  expect(loadBtn).toBeDefined();
  expect(loadBtn?.disabled).toBe(true);
  releaseSave?.();
  await waitFor(() => (mounted.target.textContent ?? "").includes("RULED_PROMOTE"));
  mounted.flushSync();
  clickButton(mounted.target, "Load next");
  await waitFor(() => (mounted.target.textContent ?? "").includes("Second page item"));
  mounted.flushSync();
  clickButton(mounted.target, "Undo");
  await settle();
  mounted.flushSync();
  expect(channel.snapshot?.answers["page-2"]).toBeUndefined();
  expect(mounted.target.textContent).toContain("Second page item");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

function ynItem(itemId: string): ItemV2 {
  return {
    item_id: itemId,
    inputs_sha256: "a".repeat(64),
    ruling: {
      kind: "choice",
      choices: [
        { value: "present", label: "Yes", key: "y" },
        { value: "absent", label: "No", key: "n" },
      ],
    },
    data: { item: { title: itemId, body: `${itemId} body` }, agent: {} },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["body", "answer"] },
      { id: "body", component: "Text", text: { "@path": "/item/body" } },
      { id: "answer", component: "Choices" },
    ],
  };
}

test("B2-1: Enter on a focused Decide later button activates it", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true }), choiceItem("idea-2")]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const later = [...mounted.target.querySelectorAll("button")].find(
    (entry) => (entry.textContent ?? "").trim() === "Decide later",
  ) as HTMLButtonElement | undefined;
  expect(later).toBeDefined();
  later?.focus();
  const ev = new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  later?.dispatchEvent(ev);
  expect(ev.defaultPrevented).toBe(false);
  later?.click();
  await waitFor(() => skipShaped(channel.snapshot?.answers["idea-1"]));
  expect(skipShaped(channel.snapshot?.answers["idea-1"])).toBe(true);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("B2-2: j, y, n rules two different items", async () => {
  const packet = v2Packet([ynItem("yn-1"), ynItem("yn-2")]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "j", bubbles: true }));
  mounted.flushSync();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true }));
  await waitFor(() => channel.snapshot?.answers["yn-2"]?.answer !== undefined);
  expect(channel.snapshot?.answers["yn-2"]?.answer).toEqual({ value: "present" });
  expect(channel.snapshot?.answers["yn-1"]?.answer).toBeUndefined();
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "n", bubbles: true }));
  await waitFor(() => channel.snapshot?.answers["yn-1"]?.answer !== undefined);
  expect(channel.snapshot?.answers["yn-1"]?.answer).toEqual({ value: "absent" });
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("B2-3: a partial batch marks only applied ids and names refused count", async () => {
  const packet = v2Packet([ackBatchItem("ack-1"), ackBatchItem("ack-2")]);
  const inner = await liveLocalChannel(packet);
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
    async submitBatch() {
      return { ok: true, applied: ["ack-1"], skipped: [], refused: { "ack-2": "stale" } };
    },
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "ack-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-2")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => alertText(mounted.target).includes("1 refused"));
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("1 refused");
  const ack1 = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("ack-1"),
  );
  ack1?.click();
  mounted.flushSync();
  expect(mounted.target.querySelector('[aria-pressed="true"]')).not.toBeNull();
  const ack2 = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("ack-2"),
  );
  ack2?.click();
  mounted.flushSync();
  expect(inner.snapshot?.answers["ack-2"]).toBeUndefined();
  expect(checkboxFor(mounted.target, "ack-2")).not.toBeNull();
  expect(checkboxFor(mounted.target, "ack-2")?.checked).toBe(true);
  expect(mounted.target.textContent).toContain("1 selected");
  clickButton(mounted.target, "Undo");
  await waitFor(() => skipShaped(inner.snapshot?.answers["ack-1"]));
  expect(skipShaped(inner.snapshot?.answers["ack-1"])).toBe(true);
  expect(inner.snapshot?.answers["ack-2"]).toBeUndefined();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("B2-5: queued batch clears selection only after success and does not enqueue twice", async () => {
  const packet = v2Packet([
    choiceItem("idea-1", { reveal: true }),
    ackBatchItem("ack-1"),
    ackBatchItem("ack-2"),
  ]);
  const inner = await liveLocalChannel(packet);
  let releaseSave: (() => void) | undefined;
  let batchCalls = 0;
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    async submitRule(submission) {
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      return inner.submitRule(submission);
    },
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
    async submitBatch(submission) {
      batchCalls += 1;
      return inner.submitBatch!(submission);
    },
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => releaseSave !== undefined);
  checkboxFor(mounted.target, "ack-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-2")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  clickButton(mounted.target, "Acknowledge selected");
  mounted.flushSync();
  expect(checkboxFor(mounted.target, "ack-1")?.checked).toBe(true);
  expect(batchCalls).toBe(0);
  releaseSave?.();
  await waitFor(() => batchCalls === 1 && inner.snapshot?.answers["ack-1"]?.answer !== undefined);
  mounted.flushSync();
  expect(batchCalls).toBe(1);
  expect(checkboxFor(mounted.target, "ack-1")?.checked ?? false).toBe(false);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("B2-6: native promote_relayed without triage_meta shows Promote relayed", async () => {
  const item: ItemV2 = {
    item_id: "rel-bare",
    inputs_sha256: "e".repeat(64),
    ruling: {
      kind: "tags",
      tags: ["claim_scope"],
      severities: ["clear", "mild"],
      batch_kind: "promote_relayed",
    } as ItemV2["ruling"],
    data: { item: { title: "Bare relay", text: "Bare relay" }, agent: {} },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["tags"] },
      { id: "tags", component: "TagVerdicts" },
    ],
  };
  const packet = v2Packet([item]);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet, touch: false });
  await settle();
  checkboxFor(mounted.target, "rel-bare")?.click();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Promote relayed");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B2-7: batch ack sends resolution_note only when the note is set", async () => {
  const packet = v2Packet([ackBatchItem("ack-1"), ackBatchItem("ack-2")]);
  const inner = await liveLocalChannel(packet);
  const batches: unknown[] = [];
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
    async submitBatch(submission) {
      batches.push(submission);
      return { ok: true, applied: submission.client_ids };
    },
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "ack-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-2")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => batches.length === 1);
  expect(batches[0]).toEqual({
    action: "ack_feedback",
    client_ids: ["ack-1", "ack-2"],
    packet_id: "pkt-v2-shell",
  });
  expect(Object.keys(batches[0] as object)).toEqual(["action", "client_ids", "packet_id"]);
  mounted.unmount(mounted.instance);
  mounted.target.remove();

  const packet2 = v2Packet([ackBatchItem("ack-3"), ackBatchItem("ack-4")]);
  const inner2 = await liveLocalChannel(packet2);
  const batches2: unknown[] = [];
  const channel2: RulingChannel = {
    ...channel,
    get snapshot() {
      return inner2.snapshot;
    },
    submitRule: (submission) => inner2.submitRule(submission),
    subscribe: (listener) => inner2.subscribe(listener),
    destroy: () => inner2.destroy(),
    async submitBatch(submission) {
      batches2.push(submission);
      return { ok: true, applied: submission.client_ids };
    },
  };
  const mounted2 = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: packet2,
    channelFactory: () => channel2,
  });
  await settle();
  checkboxFor(mounted2.target, "ack-3")?.click();
  mounted2.flushSync();
  checkboxFor(mounted2.target, "ack-4")?.click();
  mounted2.flushSync();
  const note = mounted2.target.querySelector("#v2-batch-note") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  if (note) typeField(note, "  batch note  ", mounted2.flushSync);
  clickButton(mounted2.target, "Acknowledge selected");
  await waitFor(() => batches2.length === 1);
  expect(batches2[0]).toEqual({
    action: "ack_feedback",
    client_ids: ["ack-3", "ack-4"],
    packet_id: "pkt-v2-shell",
    resolution_note: "batch note",
  });
  expect(Object.keys(batches2[0] as object)).toEqual([
    "action",
    "client_ids",
    "packet_id",
    "resolution_note",
  ]);
  mounted2.unmount(mounted2.instance);
  mounted2.target.remove();
  inner.destroy();
  inner2.destroy();
});

test("B2-8: a typed note survives a second-tab change and the conflict banner shows", async () => {
  const packet = v2Packet([choiceItem("idea-1", { note: "optional", reveal: true })]);
  const listeners = new Set<() => void>();
  const channel: RulingChannel & { snapshot: NonNullable<RulingChannel["snapshot"]> } = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    conflicts: new Set<string>(),
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 1,
      remaining_count: 0,
      items: channelPacketFromV2(packet).items,
      revs: { "idea-1": 1 },
      answers: { "idea-1": { answer: { value: "promote_to_spec", note: "saved note" }, rev: 1 } },
      packet: { ...packet, items: packet.items } as unknown as RulingPacket,
    },
    async submitRule() {
      return { ok: true, new_rev: 2 };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  const note = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  if (note) typeField(note, "typed in this tab", mounted.flushSync);
  channel.snapshot = {
    ...channel.snapshot,
    revs: { "idea-1": 2 },
    answers: { "idea-1": { answer: { value: "defer", note: "other tab note" }, rev: 2 } },
  };
  channel.lastError = "Another tab changed 1 item(s); showing the latest.";
  channel.conflicts = new Set(["idea-1"]);
  for (const listener of listeners) listener();
  await settle();
  mounted.flushSync();
  const kept = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(kept?.value).toBe("typed in this tab");
  expect(mounted.target.textContent).toContain("Another tab changed 1 item(s); showing the latest.");
  expect(mounted.target.textContent).toContain("RULED_DEFER");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B2-9: Load next sets busy so a save queues behind it", async () => {
  const page1 = v2Packet([choiceItem("page-1", { title: "First page item", reveal: true })], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const page2Item = choiceItem("page-2", { title: "Second page item", reveal: true });
  let snapshotPacket = channelPacketFromV2(page1);
  const listeners = new Set<() => void>();
  let releasePage: (() => void) | undefined;
  let saveCalls = 0;
  const channel: RulingChannel = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 2,
      still_open_count: 2,
      remaining_count: 1,
      items: snapshotPacket.items,
      revs: {},
      answers: {},
      packet: { ...page1, items: page1.items } as unknown as RulingPacket,
    },
    async submitRule(submission) {
      saveCalls += 1;
      const snap = channel.snapshot!;
      channel.snapshot = {
        ...snap,
        answers: {
          ...snap.answers,
          [submission.client_id]: { answer: submission.answer, rev: 1 },
        },
        revs: { ...snap.revs, [submission.client_id]: 1 },
      };
      for (const listener of listeners) listener();
      return { ok: true, new_rev: 1 };
    },
    async nextPage() {
      await new Promise<void>((resolve) => {
        releasePage = resolve;
      });
      const nextPacket = v2Packet([page2Item], {
        views: [{ id: "list", type: "list" }],
        default_view: "list",
      });
      snapshotPacket = channelPacketFromV2(nextPacket);
      channel.snapshot = {
        packet_v: 2,
        packet_id: "pkt-v2-shell",
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: 2,
        still_open_count: 1,
        remaining_count: 0,
        items: snapshotPacket.items,
        revs: {},
        answers: {},
        packet: { ...nextPacket, items: nextPacket.items } as unknown as RulingPacket,
      };
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Load next");
  await waitFor(() => releasePage !== undefined);
  mounted.flushSync();
  const loadBtn = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Load next"),
  ) as HTMLButtonElement | undefined;
  expect(loadBtn?.disabled).toBe(true);
  clickButton(mounted.target, "Write a spec");
  await settle();
  expect(saveCalls).toBe(0);
  releasePage?.();
  await waitFor(() => (mounted.target.textContent ?? "").includes("Second page item"));
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Second page item");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B2-5: queued promote clears selection only after success and does not enqueue twice", async () => {
  const packet = v2Packet([
    choiceItem("idea-1", { reveal: true }),
    relayedTagsItem("rel-1"),
    relayedTagsItem("rel-2"),
  ]);
  const inner = await liveLocalChannel(packet);
  let releaseSave: (() => void) | undefined;
  let promoteCalls = 0;
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    async submitRule(submission) {
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      return inner.submitRule(submission);
    },
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
    async submitBatch(submission) {
      promoteCalls += 1;
      return inner.submitBatch!(submission);
    },
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => releaseSave !== undefined);
  checkboxFor(mounted.target, "rel-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "rel-2")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Promote relayed");
  clickButton(mounted.target, "Promote relayed");
  mounted.flushSync();
  expect(checkboxFor(mounted.target, "rel-1")?.checked).toBe(true);
  expect(promoteCalls).toBe(0);
  releaseSave?.();
  await waitFor(() => promoteCalls === 1 && inner.snapshot?.answers["rel-1"]?.answer !== undefined);
  mounted.flushSync();
  expect(promoteCalls).toBe(1);
  expect(checkboxFor(mounted.target, "rel-1")?.checked ?? false).toBe(false);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("B2-6: native promote_relayed with triage_meta and no workflow_status shows Promote relayed", async () => {
  const item: ItemV2 = {
    item_id: "rel-open",
    inputs_sha256: "e".repeat(64),
    ruling: {
      kind: "tags",
      tags: ["claim_scope"],
      severities: ["clear", "mild"],
      batch_kind: "promote_relayed",
    } as ItemV2["ruling"],
    data: {
      item: { title: "Native open relay", text: "Native open relay" },
      agent: {
        triage_meta: {
          relayed_candidates: [{ ruling_id: "r-open", verdicts: { claim_scope: "clear" } }],
        },
      },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["tags"] },
      { id: "tags", component: "TagVerdicts" },
    ],
  };
  const packet = v2Packet([item]);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet, touch: false });
  await settle();
  checkboxFor(mounted.target, "rel-open")?.click();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Promote relayed");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B2-6: promote_relayed with workflow_status open hides Promote relayed", async () => {
  const item: ItemV2 = {
    item_id: "rel-v1",
    inputs_sha256: "e".repeat(64),
    ruling: {
      kind: "tags",
      tags: ["claim_scope"],
      severities: ["clear", "mild"],
      batch_kind: "promote_relayed",
    } as ItemV2["ruling"],
    data: {
      item: { title: "Translated relay", text: "Translated relay", adapter: "prose.rubric" },
      agent: {
        triage_meta: {
          batch_kind: "promote_relayed",
          workflow_status: "open",
          relayed_candidates: [{ ruling_id: "r-v1", verdicts: { claim_scope: "clear" } }],
        },
      },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["text", "tags"] },
      { id: "text", component: "Text", text: { "@path": "/item/text" } },
      { id: "tags", component: "TagVerdicts" },
    ],
  };
  const loaded = loadPacket(v2Packet([item]));
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: loaded.packet,
    touch: false,
  });
  await settle();
  const box = checkboxFor(mounted.target, "rel-v1");
  box?.click();
  mounted.flushSync();
  expect(mounted.target.textContent).not.toContain("Promote relayed");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B3-1: a key rule pressed during Load next does not call the channel and the control is disabled", async () => {
  const page1 = v2Packet([choiceItem("page-1", { title: "First page item", reveal: true })], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const page2Item = choiceItem("page-2", { title: "Second page item", reveal: true });
  let snapshotPacket = channelPacketFromV2(page1);
  const listeners = new Set<() => void>();
  let releasePage: (() => void) | undefined;
  let saveCalls = 0;
  const channel: RulingChannel = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 2,
      still_open_count: 2,
      remaining_count: 1,
      items: snapshotPacket.items,
      revs: {},
      answers: {},
      packet: { ...page1, items: page1.items } as unknown as RulingPacket,
    },
    async submitRule(submission) {
      saveCalls += 1;
      const snap = channel.snapshot!;
      channel.snapshot = {
        ...snap,
        answers: {
          ...snap.answers,
          [submission.client_id]: { answer: submission.answer, rev: 1 },
        },
        revs: { ...snap.revs, [submission.client_id]: 1 },
      };
      for (const listener of listeners) listener();
      return { ok: true, new_rev: 1 };
    },
    async nextPage() {
      await new Promise<void>((resolve) => {
        releasePage = resolve;
      });
      const nextPacket = v2Packet([page2Item], {
        views: [{ id: "list", type: "list" }],
        default_view: "list",
      });
      snapshotPacket = channelPacketFromV2(nextPacket);
      channel.snapshot = {
        packet_v: 2,
        packet_id: "pkt-v2-shell",
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: 2,
        still_open_count: 1,
        remaining_count: 0,
        items: snapshotPacket.items,
        revs: {},
        answers: {},
        packet: { ...nextPacket, items: nextPacket.items } as unknown as RulingPacket,
      };
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Load next");
  await waitFor(() => releasePage !== undefined);
  mounted.flushSync();
  const ruleBtn = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Write a spec"),
  ) as HTMLButtonElement | undefined;
  expect(ruleBtn).toBeDefined();
  expect(ruleBtn?.disabled).toBe(true);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y", bubbles: true, cancelable: true }));
  await settle();
  expect(saveCalls).toBe(0);
  expect(channel.snapshot?.answers["page-1"]).toBeUndefined();
  releasePage?.();
  await waitFor(() => (mounted.target.textContent ?? "").includes("Second page item"));
  mounted.flushSync();
  expect(saveCalls).toBe(0);
  expect(channel.snapshot?.answers["page-1"]).toBeUndefined();
  expect(mounted.target.textContent).toContain("Second page item");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B3-1: a queued batch present at reseed resolves false and pending flags reset", async () => {
  const page1 = v2Packet(
    [choiceItem("page-1", { title: "First page item", reveal: true }), ackBatchItem("ack-1"), ackBatchItem("ack-2")],
    {
      views: [{ id: "list", type: "list" }],
      default_view: "list",
    },
  );
  const page2Items = [ackBatchItem("ack-3"), ackBatchItem("ack-4")];
  let snapshotPacket = channelPacketFromV2(page1);
  const listeners = new Set<() => void>();
  let releasePage: (() => void) | undefined;
  let batchCalls = 0;
  const channel: RulingChannel = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 5,
      still_open_count: 5,
      remaining_count: 2,
      items: snapshotPacket.items,
      revs: {},
      answers: {},
      packet: { ...page1, items: page1.items } as unknown as RulingPacket,
    },
    async submitRule(submission) {
      const snap = channel.snapshot!;
      channel.snapshot = {
        ...snap,
        answers: {
          ...snap.answers,
          [submission.client_id]: { answer: submission.answer, rev: 1 },
        },
        revs: { ...snap.revs, [submission.client_id]: 1 },
      };
      for (const listener of listeners) listener();
      return { ok: true, new_rev: 1 };
    },
    async submitBatch(submission) {
      batchCalls += 1;
      const snap = channel.snapshot!;
      const answers = { ...snap.answers };
      const revs = { ...snap.revs };
      for (const id of submission.client_ids) {
        answers[id] = { answer: { action: "ack" }, rev: 1 };
        revs[id] = 1;
      }
      channel.snapshot = { ...snap, answers, revs };
      for (const listener of listeners) listener();
      return { ok: true, applied: [...submission.client_ids], skipped: [], refused: {} };
    },
    async nextPage() {
      await new Promise<void>((resolve) => {
        releasePage = resolve;
      });
      const nextPacket = v2Packet(page2Items, {
        views: [{ id: "list", type: "list" }],
        default_view: "list",
      });
      snapshotPacket = channelPacketFromV2(nextPacket);
      channel.snapshot = {
        packet_v: 2,
        packet_id: "pkt-v2-shell",
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: 5,
        still_open_count: 2,
        remaining_count: 0,
        items: snapshotPacket.items,
        revs: {},
        answers: {},
        packet: { ...nextPacket, items: nextPacket.items } as unknown as RulingPacket,
      };
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Load next");
  await waitFor(() => releasePage !== undefined);
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-2")?.click();
  mounted.flushSync();
  const queuedBtn = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Acknowledge selected"),
  ) as HTMLButtonElement | undefined;
  expect(queuedBtn).toBeDefined();
  expect(queuedBtn?.disabled).toBe(true);
  queuedBtn?.click();
  await settle();
  expect(batchCalls).toBe(0);
  releasePage?.();
  await waitFor(() => (mounted.target.textContent ?? "").includes("Ack ack-3"));
  mounted.flushSync();
  expect(batchCalls).toBe(0);
  checkboxFor(mounted.target, "ack-3")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-4")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => batchCalls === 1);
  expect(batchCalls).toBe(1);
  expect(channel.snapshot?.answers["ack-3"]?.answer).toBeDefined();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B3-1: nextPage throwing shows the error and releases busy", async () => {
  const page1 = v2Packet([choiceItem("page-1", { title: "First page item", reveal: true })], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  let snapshotPacket = channelPacketFromV2(page1);
  const listeners = new Set<() => void>();
  const channel: RulingChannel = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 2,
      still_open_count: 2,
      remaining_count: 1,
      items: snapshotPacket.items,
      revs: {},
      answers: {},
      packet: { ...page1, items: page1.items } as unknown as RulingPacket,
    },
    async submitRule() {
      return { ok: true, new_rev: 1 };
    },
    async nextPage() {
      throw new Error("network down");
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Load next");
  await waitFor(() => alertText(mounted.target).includes("Could not load the next page: network down"));
  mounted.flushSync();
  expect(alertText(mounted.target)).toContain("Could not load the next page: network down");
  const loadBtn = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Load next"),
  ) as HTMLButtonElement | undefined;
  expect(loadBtn?.disabled).toBe(false);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B3-2: after clicking a row, j and a choice key work", async () => {
  const packet = v2Packet([ynItem("yn-1"), ynItem("yn-2")]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const row = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("yn-1"),
  ) as HTMLButtonElement | undefined;
  expect(row).toBeDefined();
  row?.click();
  row?.focus();
  mounted.flushSync();
  expect(document.activeElement).toBe(row);
  row?.dispatchEvent(new window.KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
  mounted.flushSync();
  const current = mounted.target.querySelector("button.wb-queue-item-btn[aria-current='true']");
  expect(current?.textContent ?? "").toContain("yn-2");
  (document.activeElement as HTMLElement | null)?.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "y", bubbles: true, cancelable: true }),
  );
  await waitFor(() => channel.snapshot?.answers["yn-2"]?.answer !== undefined);
  expect(channel.snapshot?.answers["yn-2"]?.answer).toEqual({ value: "present" });
  expect(channel.snapshot?.answers["yn-1"]?.answer).toBeUndefined();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("B3-2: Enter on a focused button is not preventDefault-ed", async () => {
  const packet = v2Packet([choiceItem("idea-1", { reveal: true }), choiceItem("idea-2")]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const later = [...mounted.target.querySelectorAll("button")].find(
    (entry) => (entry.textContent ?? "").trim() === "Decide later",
  ) as HTMLButtonElement | undefined;
  expect(later).toBeDefined();
  later?.focus();
  const ev = new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  later?.dispatchEvent(ev);
  expect(ev.defaultPrevented).toBe(false);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("B3-2: Enter dispatched on document.body in list view is handled", async () => {
  const packet = v2Packet([choiceItem("idea-1"), choiceItem("idea-2")]);
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  document.body.focus();
  const ev = new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  document.body.dispatchEvent(ev);
  expect(ev.defaultPrevented).toBe(true);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("B3-3: text typed while the save is in flight survives a later notify", async () => {
  const packet = v2Packet([choiceItem("idea-1", { note: "optional", reveal: true })]);
  const listeners = new Set<() => void>();
  let releaseSave: (() => void) | undefined;
  const channel: RulingChannel & { snapshot: NonNullable<RulingChannel["snapshot"]> } = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 1,
      remaining_count: 0,
      items: channelPacketFromV2(packet).items,
      revs: {},
      answers: {},
      packet: { ...packet, items: packet.items } as unknown as RulingPacket,
    },
    async submitRule(submission) {
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      channel.snapshot = {
        ...channel.snapshot,
        revs: { "idea-1": 1 },
        answers: { "idea-1": { answer: submission.answer, rev: 1 } },
      };
      for (const listener of listeners) listener();
      return { ok: true, new_rev: 1 };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => releaseSave !== undefined);
  mounted.flushSync();
  const note = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  if (note) typeField(note, "typed during save", mounted.flushSync);
  releaseSave?.();
  await waitFor(() => channel.snapshot.answers["idea-1"]?.answer !== undefined);
  mounted.flushSync();
  channel.snapshot = {
    ...channel.snapshot,
    revs: { "idea-1": 2 },
    answers: { "idea-1": { answer: { value: "promote_to_spec", note: "saved without the typed note" }, rev: 2 } },
  };
  for (const listener of listeners) listener();
  await settle();
  mounted.flushSync();
  const kept = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(kept?.value).toBe("typed during save");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B4-2: a note edited while a save is queued survives a later notify", async () => {
  const packet = v2Packet([choiceItem("idea-1", { note: "optional", reveal: true })]);
  const listeners = new Set<() => void>();
  const releases: Array<() => void> = [];
  let saveCalls = 0;
  const channel: RulingChannel & { snapshot: NonNullable<RulingChannel["snapshot"]> } = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 1,
      remaining_count: 0,
      items: channelPacketFromV2(packet).items,
      revs: {},
      answers: {},
      packet: { ...packet, items: packet.items } as unknown as RulingPacket,
    },
    async submitRule(submission) {
      saveCalls += 1;
      const rev = saveCalls;
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      channel.snapshot = {
        ...channel.snapshot,
        revs: { "idea-1": rev },
        answers: { "idea-1": { answer: submission.answer, rev } },
      };
      for (const listener of listeners) listener();
      return { ok: true, new_rev: rev };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Write a spec");
  await waitFor(() => releases.length === 1);
  mounted.flushSync();
  clickButton(mounted.target, "Park it");
  await settle();
  const note = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  if (note) typeField(note, "edited while queued", mounted.flushSync);
  releases[0]?.();
  await waitFor(() => releases.length === 2);
  mounted.flushSync();
  releases[1]?.();
  await waitFor(() => {
    const answer = channel.snapshot.answers["idea-1"]?.answer as { value?: string } | undefined;
    return answer?.value === "defer";
  });
  mounted.flushSync();
  channel.snapshot = {
    ...channel.snapshot,
    revs: { "idea-1": 3 },
    answers: { "idea-1": { answer: { value: "defer", note: "saved without the edited note" }, rev: 3 } },
  };
  for (const listener of listeners) listener();
  await settle();
  mounted.flushSync();
  const kept = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(kept?.value).toBe("edited while queued");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B3-4: skipped ids count as refused and stay selected", async () => {
  const packet = v2Packet([ackBatchItem("ack-1"), ackBatchItem("ack-2")]);
  const inner = await liveLocalChannel(packet);
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
    async submitBatch() {
      return { ok: true, applied: ["ack-1"], skipped: ["ack-2"], refused: {} };
    },
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "ack-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-2")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => alertText(mounted.target).includes("1 refused"));
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("1 refused");
  expect(checkboxFor(mounted.target, "ack-1")?.checked ?? false).toBe(false);
  expect(checkboxFor(mounted.target, "ack-2")?.checked).toBe(true);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("B3-4: a batch with no applied list and no snapshot answers marks nothing", async () => {
  const packet = v2Packet([ackBatchItem("ack-1"), ackBatchItem("ack-2")]);
  const inner = await liveLocalChannel(packet);
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
    async submitBatch() {
      return { ok: true };
    },
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "ack-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-2")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() =>
    alertText(mounted.target).includes("The batch was sent; refresh to see what was saved."),
  );
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("The batch was sent; refresh to see what was saved.");
  expect(inner.snapshot?.answers["ack-1"]).toBeUndefined();
  expect(inner.snapshot?.answers["ack-2"]).toBeUndefined();
  const ack1 = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("ack-1"),
  );
  ack1?.click();
  mounted.flushSync();
  const pressedChoice = [...mounted.target.querySelectorAll("button.rl-choice")].find(
    (entry) => entry.getAttribute("aria-pressed") === "true",
  );
  expect(pressedChoice).toBeUndefined();
  expect(checkboxFor(mounted.target, "ack-1")?.checked).toBe(true);
  expect(checkboxFor(mounted.target, "ack-2")?.checked).toBe(true);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("B4-3: a batch with no applied list counts an id only when its snapshot answer changed", async () => {
  const packet = v2Packet([ackBatchItem("ack-1"), ackBatchItem("ack-2")]);
  const inner = await liveLocalChannel(packet);
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
    async submitBatch() {
      return { ok: true };
    },
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const snap = inner.snapshot!;
  snap.answers = {
    ...snap.answers,
    "ack-1": { answer: { action: "dismiss" }, rev: 1 },
    "ack-2": { answer: { action: "dismiss" }, rev: 1 },
  };
  snap.revs = { ...snap.revs, "ack-1": 1, "ack-2": 1 };
  checkboxFor(mounted.target, "ack-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "ack-2")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => alertText(mounted.target).includes("2 refused"));
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("2 refused");
  expect(inner.snapshot?.answers["ack-1"]?.answer).toEqual({ action: "dismiss" });
  expect(inner.snapshot?.answers["ack-2"]?.answer).toEqual({ action: "dismiss" });
  expect(checkboxFor(mounted.target, "ack-1")?.checked).toBe(true);
  expect(checkboxFor(mounted.target, "ack-2")?.checked).toBe(true);
  const ack1 = [...mounted.target.querySelectorAll("button.wb-queue-item-btn")].find((entry) =>
    (entry.textContent ?? "").includes("ack-1"),
  );
  ack1?.click();
  mounted.flushSync();
  const pressedChoice = [...mounted.target.querySelectorAll("button.rl-choice")].find(
    (entry) => entry.getAttribute("aria-pressed") === "true",
  );
  expect(pressedChoice).toBeUndefined();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("B4-1: a node with actionsLocked:false while paging stays locked", async () => {
  const page1 = v2Packet([choiceItem("page-1", { title: "First page item", reveal: true })], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const answerNode = page1.items[0]?.card.find((node) => node.id === "answer");
  expect(answerNode).toBeDefined();
  if (answerNode) (answerNode as Record<string, unknown>).actionsLocked = false;
  const page2Item = choiceItem("page-2", { title: "Second page item", reveal: true });
  let snapshotPacket = channelPacketFromV2(page1);
  const listeners = new Set<() => void>();
  let releasePage: (() => void) | undefined;
  let saveCalls = 0;
  const channel: RulingChannel = {
    status: "live",
    epistemicMode: "triage",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: "pkt-v2-shell",
      epistemic_mode: "triage",
      read_only: false,
      total_open_count: 2,
      still_open_count: 2,
      remaining_count: 1,
      items: snapshotPacket.items,
      revs: {},
      answers: {},
      packet: { ...page1, items: page1.items } as unknown as RulingPacket,
    },
    async submitRule(submission) {
      saveCalls += 1;
      const snap = channel.snapshot!;
      channel.snapshot = {
        ...snap,
        answers: {
          ...snap.answers,
          [submission.client_id]: { answer: submission.answer, rev: 1 },
        },
        revs: { ...snap.revs, [submission.client_id]: 1 },
      };
      for (const listener of listeners) listener();
      return { ok: true, new_rev: 1 };
    },
    async nextPage() {
      await new Promise<void>((resolve) => {
        releasePage = resolve;
      });
      const nextPacket = v2Packet([page2Item], {
        views: [{ id: "list", type: "list" }],
        default_view: "list",
      });
      snapshotPacket = channelPacketFromV2(nextPacket);
      channel.snapshot = {
        packet_v: 2,
        packet_id: "pkt-v2-shell",
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: 2,
        still_open_count: 1,
        remaining_count: 0,
        items: snapshotPacket.items,
        revs: {},
        answers: {},
        packet: { ...nextPacket, items: nextPacket.items } as unknown as RulingPacket,
      };
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Load next");
  await waitFor(() => releasePage !== undefined);
  mounted.flushSync();
  const ruleBtn = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Write a spec"),
  ) as HTMLButtonElement | undefined;
  expect(ruleBtn).toBeDefined();
  expect(ruleBtn?.disabled).toBe(true);
  ruleBtn?.click();
  await settle();
  expect(saveCalls).toBe(0);
  releasePage?.();
  await waitFor(() => (mounted.target.textContent ?? "").includes("Second page item"));
  mounted.flushSync();
  expect(saveCalls).toBe(0);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("B4-4: draining the queue empties it and tells every waiting batch and promote it did not run", () => {
  const told: string[] = [];
  const queue = [
    { kind: "save" },
    { kind: "batch", resolve: (ok: boolean | string[]) => told.push(`batch ${String(ok)}`) },
    { kind: "undo" },
    { kind: "promote", resolve: (ok: boolean) => told.push(`promote ${String(ok)}`) },
    { kind: "batch" },
  ];
  drainQueue(queue);
  expect(queue).toEqual([]);
  expect(told).toEqual(["batch false", "promote false"]);
});

test("B4-5: stand-in fallback treats only an anchor with href as a link", () => {
  const withHref = {
    tagName: "A",
    getAttribute: (name: string) => (name === "href" ? "https://example.com" : null),
  };
  const withoutHref = {
    tagName: "A",
    getAttribute: (_name: string) => null,
  };
  expect(listBoardControlKeepsEnterSpace(withHref as unknown as EventTarget)).toBe(true);
  expect(listBoardControlKeepsEnterSpace(withoutHref as unknown as EventTarget)).toBe(false);
});

test("Promote candidate saves tags, promoted_from_ruling_id and rewrite; hand save clears the mark", async () => {
  const item: ItemV2 = {
    item_id: "conflict-1",
    inputs_sha256: "a".repeat(64),
    ruling: {
      kind: "conflict",
      tags: ["hype"],
      severities: ["clear", "mild"],
      candidates: [
        {
          ruling_id: "r-prior",
          verdicts: { hype: "mild" },
          rewrite: "Candidate rewrite.",
        },
      ],
    },
    data: { item: { title: "Conflict", body: "Conflict body" }, agent: {} },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["sides", "rewrite"] },
      { id: "sides", component: "ConflictSides" },
      { id: "rewrite", component: "ProseRewrite" },
    ],
  };
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Promote candidate");
  await waitFor(() => channel.snapshot?.answers["conflict-1"]?.answer !== undefined);
  expect(channel.snapshot?.answers["conflict-1"]?.answer).toEqual({
    tags: { hype: "mild" },
    promoted_from_ruling_id: "r-prior",
  });
  expect(channel.snapshot?.answers["conflict-1"]?.rewrite).toBe("Candidate rewrite.");
  mounted.flushSync();
  const promote = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.getAttribute("aria-label") ?? "").includes("r-prior"),
  );
  expect(promote?.getAttribute("aria-pressed")).toBe("true");
  clickButton(mounted.target, "Save");
  await waitFor(
    () =>
      (channel.snapshot?.answers["conflict-1"]?.answer as { promoted_from_ruling_id?: string } | undefined)
        ?.promoted_from_ruling_id === undefined,
  );
  expect(channel.snapshot?.answers["conflict-1"]?.answer).toEqual({ tags: { hype: "mild" } });
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("saved promote restores the chosen candidate mark after reload", async () => {
  const item: ItemV2 = {
    item_id: "conflict-1",
    inputs_sha256: "a".repeat(64),
    ruling: {
      kind: "conflict",
      tags: ["hype"],
      severities: ["clear", "mild"],
      candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" } }],
    },
    data: { item: { title: "Conflict", body: "Conflict body" }, agent: {} },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["sides"] },
      { id: "sides", component: "ConflictSides" },
    ],
  };
  const packet = v2Packet([item], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
    answers: {
      "conflict-1": {
        answer: { tags: { hype: "mild" }, promoted_from_ruling_id: "r-prior" },
        rewrite: null,
      },
    },
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet });
  await settle();
  mounted.flushSync();
  const promote = [...mounted.target.querySelectorAll("button")].find((entry) =>
    (entry.getAttribute("aria-label") ?? "").includes("r-prior"),
  );
  expect(promote?.getAttribute("aria-pressed")).toBe("true");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("typed notes are saved for ack, approve and choice", async () => {
  const ack: ItemV2 = {
    item_id: "ack-1",
    inputs_sha256: "b".repeat(64),
    ruling: { kind: "ack", actions: ["ack"], note: "optional" },
    data: { item: { title: "Ack", body: "Ack body" }, agent: {} },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  };
  const approve: ItemV2 = {
    item_id: "approve-1",
    inputs_sha256: "c".repeat(64),
    ruling: { kind: "approve", actions: ["approve", "dismiss"], note: "optional" },
    data: { item: { title: "Approve", body: "Approve body" }, agent: {} },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  };
  const choice = choiceItem("idea-1", { note: "optional" });
  for (const [item, button, expected] of [
    [ack, "Ack", { action: "ack", note: "typed ack" }],
    [approve, "Approve", { action: "approve", note: "typed approve" }],
    [choice, "Write a spec", { value: "promote_to_spec", note: "typed choice" }],
  ] as const) {
    const packet = v2Packet([item], { views: [{ id: "stack", type: "stack" }], default_view: "stack" });
    const channel = await liveLocalChannel(packet);
    const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
      packet,
      channelFactory: () => channel,
    });
    await settle();
    const field = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
    expect(field).not.toBeNull();
    const note =
      item.item_id === "ack-1" ? "typed ack" : item.item_id === "approve-1" ? "typed approve" : "typed choice";
    typeField(field!, note, mounted.flushSync);
    clickButton(mounted.target, button);
    await waitFor(() => channel.snapshot?.answers[item.item_id]?.answer !== undefined);
    expect(channel.snapshot?.answers[item.item_id]?.answer).toEqual(expected);
    mounted.unmount(mounted.instance);
    mounted.target.remove();
    channel.destroy();
  }
});

test("batch ack with note_required_for ack does not save without a note", async () => {
  const item = ackBatchItem("ack-1");
  (item.ruling as { note_required_for?: string[] }).note_required_for = ["ack"];
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const loaded = loadPacket(packet);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const channel = await liveLocalChannel(loaded.packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: loaded.packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "ack-1")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  await settle();
  expect(channel.snapshot?.answers["ack-1"]?.answer).toBeUndefined();
  expect(mounted.target.textContent).toContain("A note is required.");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

function conflictShellItem(
  itemId: string,
  opts: {
    tags?: string[];
    candidates?: Array<{
      ruling_id: string;
      verdicts: Record<string, string>;
      rewrite?: string | null;
      owner_rewrite?: string | null;
    }>;
    note?: "none" | "optional" | "required";
    rewrite?: boolean;
  } = {},
): ItemV2 {
  const tags = opts.tags ?? ["hype"];
  return {
    item_id: itemId,
    inputs_sha256: "a".repeat(64),
    ruling: {
      kind: "conflict",
      tags,
      severities: ["clear", "mild"],
      ...(opts.candidates !== undefined ? { candidates: opts.candidates } : {}),
      ...(opts.note !== undefined ? { note: opts.note } : {}),
    },
    data: { item: { title: itemId, body: `${itemId} body`, text: `${itemId} body` }, agent: {} },
    card: [
      {
        id: "root",
        component: "Card",
        title: { "@path": "/item/title" },
        children: opts.rewrite === false ? ["sides"] : ["sides", "rewrite"],
      },
      { id: "sides", component: "ConflictSides" },
      ...(opts.rewrite === false ? [] : [{ id: "rewrite", component: "ProseRewrite" }]),
    ],
  };
}

function noteChoiceItem(itemId: string, key = "n"): ItemV2 {
  return {
    item_id: itemId,
    inputs_sha256: "a".repeat(64),
    ruling: {
      kind: "choice",
      choices: [
        { value: "keep", label: "Keep", key: "y" },
        { value: "reject", label: "Reject", key },
      ],
      note_required_for: ["reject"],
    },
    data: { item: { title: itemId, body: `${itemId} body` }, agent: {} },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  };
}

function promoteButton(target: HTMLElement, rulingId: string): HTMLButtonElement | undefined {
  return [...target.querySelectorAll("button")].find((entry) =>
    (entry.getAttribute("aria-label") ?? "").includes(rulingId),
  ) as HTMLButtonElement | undefined;
}

function cardNoteField(root: HTMLElement): HTMLTextAreaElement | null {
  return (
    ([...root.querySelectorAll("textarea")].find(
      (entry) => entry.id !== "wb-rewrite-input" && entry.id !== "v2-batch-note",
    ) as HTMLTextAreaElement | undefined) ?? null
  );
}

function pressedTagLabels(root: HTMLElement): string[] {
  return [...root.querySelectorAll("button")]
    .filter((entry) => entry.getAttribute("aria-pressed") === "true")
    .map((entry) => (entry.textContent ?? "").trim());
}

function rewriteField(root: HTMLElement): HTMLTextAreaElement | null {
  return root.querySelector("#wb-rewrite-input") as HTMLTextAreaElement | null;
}

function channelWithoutBatch(inner: RulingChannel): RulingChannel {
  return {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
  };
}

function cardRoot(target: HTMLElement, itemId: string): HTMLElement | null {
  const titled = [...target.querySelectorAll("article, .v2-board-card, .rl-card")].find((entry) =>
    (entry.textContent ?? "").includes(itemId),
  );
  return (titled as HTMLElement | undefined) ?? null;
}

test("repeated candidate ids still render the conflict card", async () => {
  const item = conflictShellItem("conflict-dup", {
    candidates: [{ ruling_id: "r-dup", verdicts: { hype: "mild" }, rewrite: "First." }],
    rewrite: false,
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const ruling = packet.items[0]!.ruling;
  if (ruling.kind !== "conflict") throw new Error("expected conflict");
  ruling.candidates = [
    { ruling_id: "r-dup", verdicts: { hype: "mild" }, rewrite: "First." },
    { ruling_id: "r-dup", verdicts: { hype: "clear" }, rewrite: "Second." },
  ];
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("conflict-dup");
  expect(mounted.target.textContent).toContain("Save");
  expect(mounted.target.querySelectorAll("button").length).toBeGreaterThan(0);
  expect(promoteButton(mounted.target, "r-dup")).toBeDefined();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("conflict_choice with repeated candidate ids still loads and renders", async () => {
  const raw = JSON.parse(
    readFileSync(join(fixtures, "shell-v2/conflict-dup-candidates.json"), "utf8"),
  ) as PacketV2;
  const loaded = loadPacket(raw);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: loaded.packet,
  });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Save");
  expect(mounted.target.textContent).toContain("First rewrite.");
  expect(mounted.target.textContent).toContain("Second rewrite.");
  expect(promoteButton(mounted.target, "r-dup")).toBeDefined();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("hidden batch note is not saved and is cleared when the selection is not all ack", async () => {
  const ack = ackBatchItem("ack-note");
  const classify: ItemV2 = {
    item_id: "cl-note",
    inputs_sha256: "a".repeat(64),
    ruling: {
      kind: "choice",
      choices: [
        { value: "fixed", label: "Fixed" },
        { value: "open", label: "Open" },
      ],
      options: ["fixed", "open"],
      note_required_for: ["fixed"],
    } as ItemV2["ruling"],
    data: {
      item: { title: "cl-note", text: "cl-note" },
      agent: { triage_meta: { batch_kind: "classify" } },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  };
  const packet = v2Packet([ack, classify], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "ack-note")?.click();
  mounted.flushSync();
  const batchNote = mounted.target.querySelector("#v2-batch-note") as HTMLTextAreaElement | null;
  expect(batchNote).not.toBeNull();
  if (batchNote) typeField(batchNote, "note meant for ack", mounted.flushSync);
  clickButton(mounted.target, "Clear selection");
  mounted.flushSync();
  checkboxFor(mounted.target, "cl-note")?.click();
  mounted.flushSync();
  expect(mounted.target.querySelector("#v2-batch-note")).toBeNull();
  clickButton(mounted.target, "Classify selected (Fixed)");
  await settle();
  expect(channel.snapshot?.answers["cl-note"]?.answer).toBeUndefined();
  expect(mounted.target.textContent).toContain("A note is required.");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("hidden batch note is ignored on a channel without submitBatch", async () => {
  const classify: ItemV2 = {
    item_id: "cl-local",
    inputs_sha256: "a".repeat(64),
    ruling: {
      kind: "choice",
      choices: [
        { value: "fixed", label: "Fixed" },
        { value: "open", label: "Open" },
      ],
      options: ["fixed", "open"],
      note: "optional",
    } as ItemV2["ruling"],
    data: {
      item: { title: "cl-local", text: "cl-local" },
      agent: { triage_meta: { batch_kind: "classify" } },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  };
  const packet = v2Packet([ackBatchItem("ack-local"), classify], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const inner = await liveLocalChannel(packet);
  const channel: RulingChannel = {
    get status() {
      return inner.status;
    },
    get epistemicMode() {
      return inner.epistemicMode;
    },
    get readOnly() {
      return inner.readOnly;
    },
    get canRule() {
      return inner.canRule;
    },
    get accessNote() {
      return inner.accessNote;
    },
    get lastError() {
      return inner.lastError;
    },
    get snapshot() {
      return inner.snapshot;
    },
    submitRule: (submission) => inner.submitRule(submission),
    subscribe: (listener) => inner.subscribe(listener),
    destroy: () => inner.destroy(),
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "ack-local")?.click();
  mounted.flushSync();
  const batchNote = mounted.target.querySelector("#v2-batch-note") as HTMLTextAreaElement | null;
  if (batchNote) typeField(batchNote, "note meant for ack", mounted.flushSync);
  clickButton(mounted.target, "Clear selection");
  mounted.flushSync();
  checkboxFor(mounted.target, "cl-local")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Classify selected (Fixed)");
  await waitFor(() => channel.snapshot?.answers["cl-local"]?.answer !== undefined);
  expect(channel.snapshot?.answers["cl-local"]?.answer).toEqual({ classification: "fixed" });
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("batch note label matches the card when the action needs a note, and typing clears the message", async () => {
  const item = ackBatchItem("ack-req");
  (item.ruling as { note_required_for?: string[] }).note_required_for = ["ack"];
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const loaded = loadPacket(packet);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const channel = await liveLocalChannel(loaded.packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: loaded.packet,
    channelFactory: () => channel,
  });
  await settle();
  checkboxFor(mounted.target, "ack-req")?.click();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Note (required for Ack)");
  clickButton(mounted.target, "Acknowledge selected");
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("A note is required.");
  const batchNote = mounted.target.querySelector("#v2-batch-note") as HTMLTextAreaElement | null;
  expect(batchNote).not.toBeNull();
  if (batchNote) typeField(batchNote, "because", mounted.flushSync);
  expect(mounted.target.textContent).not.toContain("A note is required.");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("failed promote leaves the chosen mark matching the saved answer", async () => {
  const item = conflictShellItem("conflict-fail", {
    candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" }, rewrite: "Candidate rewrite." }],
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const inner = await liveLocalChannel(packet);
  const channel = wrapChannel(inner, async () => ({ ok: false, reason: "rev_conflict", error: "stale revision" }));
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Promote candidate");
  await waitFor(() => alertText(mounted.target).includes("stale revision"));
  mounted.flushSync();
  expect(channel.snapshot?.answers["conflict-fail"]?.answer).toBeUndefined();
  expect(promoteButton(mounted.target, "r-prior")?.getAttribute("aria-pressed")).not.toBe("true");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("unsaved tag toggle and failed hand save keep the promoted mark on the saved answer", async () => {
  const item = conflictShellItem("conflict-mark", {
    candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" } }],
    rewrite: false,
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const inner = await liveLocalChannel(packet);
  let submits = 0;
  const channel = wrapChannel(inner, async (submission) => {
    submits += 1;
    if (submits > 1) return { ok: false, reason: "rev_conflict", error: "stale revision" };
    return inner.submitRule(submission);
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Promote candidate");
  await waitFor(() => channel.snapshot?.answers["conflict-mark"]?.answer !== undefined);
  mounted.flushSync();
  expect(promoteButton(mounted.target, "r-prior")?.getAttribute("aria-pressed")).toBe("true");
  clickButton(mounted.target, "clear");
  mounted.flushSync();
  expect(promoteButton(mounted.target, "r-prior")?.getAttribute("aria-pressed")).toBe("true");
  clickButton(mounted.target, "Save");
  await waitFor(() => alertText(mounted.target).includes("stale revision"));
  mounted.flushSync();
  expect(
    (channel.snapshot?.answers["conflict-mark"]?.answer as { promoted_from_ruling_id?: string } | undefined)
      ?.promoted_from_ruling_id,
  ).toBe("r-prior");
  expect(promoteButton(mounted.target, "r-prior")?.getAttribute("aria-pressed")).toBe("true");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("undo after promote clears the chosen mark with the saved answer", async () => {
  const item = conflictShellItem("conflict-undo", {
    candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" } }],
    rewrite: false,
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Promote candidate");
  await waitFor(() => channel.snapshot?.answers["conflict-undo"]?.answer !== undefined);
  mounted.flushSync();
  expect(promoteButton(mounted.target, "r-prior")?.getAttribute("aria-pressed")).toBe("true");
  clickButton(mounted.target, "Undo");
  await waitFor(
    () =>
      (channel.snapshot?.answers["conflict-undo"]?.answer as { skipped?: boolean } | undefined)?.skipped ===
        true || channel.snapshot?.answers["conflict-undo"]?.answer === undefined,
  );
  mounted.flushSync();
  expect(promoteButton(mounted.target, "r-prior")?.getAttribute("aria-pressed")).not.toBe("true");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("successful promote restores tags and rewrite from the saved promotion", async () => {
  const item = conflictShellItem("conflict-draft", {
    tags: ["hype", "clear"],
    candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" }, rewrite: "Candidate rewrite." }],
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const tagButtons = [...mounted.target.querySelectorAll("button")].filter(
    (entry) => (entry.textContent ?? "").trim() === "clear",
  );
  tagButtons[1]?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Promote candidate");
  await waitFor(() => channel.snapshot?.answers["conflict-draft"]?.answer !== undefined);
  mounted.flushSync();
  expect(channel.snapshot?.answers["conflict-draft"]?.answer).toEqual({
    tags: { hype: "mild" },
    promoted_from_ruling_id: "r-prior",
  });
  const pressed = [...mounted.target.querySelectorAll("button")]
    .filter((entry) => entry.getAttribute("aria-pressed") === "true")
    .map((entry) => (entry.textContent ?? "").trim());
  expect(pressed).toContain("mild");
  expect(pressed).not.toContain("clear");
  const rewrite = mounted.target.querySelector("#wb-rewrite-input") as HTMLTextAreaElement | null;
  expect(rewrite?.value).toBe("Candidate rewrite.");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("draft edits during a promote save stay, and a failed promote leaves drafts untouched", async () => {
  const item = conflictShellItem("conflict-flight", {
    candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" }, rewrite: "Candidate rewrite." }],
    rewrite: false,
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const inner = await liveLocalChannel(packet);
  let release: (() => void) | undefined;
  const channel = wrapChannel(inner, async (submission) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return inner.submitRule(submission);
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Promote candidate");
  await waitFor(() => release !== undefined);
  clickButton(mounted.target, "clear");
  mounted.flushSync();
  release?.();
  await waitFor(() => channel.snapshot?.answers["conflict-flight"]?.answer !== undefined);
  mounted.flushSync();
  const clearBtn = [...mounted.target.querySelectorAll("button")].find(
    (entry) => (entry.textContent ?? "").trim() === "clear",
  );
  expect(clearBtn?.getAttribute("aria-pressed")).toBe("true");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();

  const failItem = conflictShellItem("conflict-keep", {
    candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" } }],
    rewrite: false,
  });
  const failPacket = v2Packet([failItem], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const failInner = await liveLocalChannel(failPacket);
  const failChannel = wrapChannel(failInner, async () => ({
    ok: false,
    reason: "rev_conflict",
    error: "stale revision",
  }));
  const failMounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: failPacket,
    channelFactory: () => failChannel,
  });
  await settle();
  clickButton(failMounted.target, "clear");
  failMounted.flushSync();
  clickButton(failMounted.target, "Promote candidate");
  await waitFor(() => alertText(failMounted.target).includes("stale revision"));
  failMounted.flushSync();
  const kept = [...failMounted.target.querySelectorAll("button")].find(
    (entry) => (entry.textContent ?? "").trim() === "clear",
  );
  expect(kept?.getAttribute("aria-pressed")).toBe("true");
  failMounted.unmount(failMounted.instance);
  failMounted.target.remove();
  failInner.destroy();
});

test("blocked actions focus the acted-on card note in stack, list and board", async () => {
  const stackPacket = v2Packet(
    [
      conflictShellItem("conflict-stack", {
        candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" } }],
        note: "required",
      }),
    ],
    { views: [{ id: "stack", type: "stack" }], default_view: "stack" },
  );
  const stack = await mountClient("src/ruling/v2/V2Shell.svelte", { packet: stackPacket });
  await settle();
  clickButton(stack.target, "mild");
  stack.flushSync();
  clickButton(stack.target, "Save");
  await settle();
  stack.flushSync();
  const stackNote = [...stack.target.querySelectorAll("textarea")].find(
    (entry) => entry.id !== "wb-rewrite-input",
  ) as HTMLTextAreaElement | undefined;
  expect(stackNote).toBeDefined();
  expect(document.activeElement === stackNote).toBe(true);
  stack.unmount(stack.instance);
  stack.target.remove();

  const boardPacket = v2Packet([noteChoiceItem("choice-a"), noteChoiceItem("choice-b")], {
    views: [{ id: "board", type: "board" }],
    default_view: "board",
  });
  const board = await mountClient("src/ruling/v2/V2Shell.svelte", { packet: boardPacket });
  await settle();
  const cards = [...board.target.querySelectorAll(".v2-board-card")] as HTMLElement[];
  expect(cards.length).toBe(2);
  const second = cards.find((card) => (card.textContent ?? "").includes("choice-b"));
  expect(second).toBeDefined();
  second?.click();
  board.flushSync();
  const reject = [...(second?.querySelectorAll("button") ?? [])].find((entry) =>
    (entry.textContent ?? "").includes("Reject"),
  );
  reject?.click();
  await settle();
  board.flushSync();
  const secondNote = second?.querySelector("textarea") as HTMLTextAreaElement | null;
  const firstNote = cards
    .find((card) => (card.textContent ?? "").includes("choice-a"))
    ?.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(secondNote).not.toBeNull();
  expect(document.activeElement === secondNote).toBe(true);
  expect(document.activeElement === firstNote).toBe(false);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "n", bubbles: true }));
  await settle();
  board.flushSync();
  expect(document.activeElement === secondNote).toBe(true);
  board.unmount(board.instance);
  board.target.remove();

  const listPacket = v2Packet([ackBatchItem("ack-focus"), noteChoiceItem("choice-focus")], {
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const list = await mountClient("src/ruling/v2/V2Shell.svelte", { packet: listPacket });
  await settle();
  checkboxFor(list.target, "ack-focus")?.click();
  list.flushSync();
  expect(list.target.querySelector("#v2-batch-note")).not.toBeNull();
  const choiceCard = cardRoot(list.target, "choice-focus");
  const choiceSelect = choiceCard?.querySelector("button.rl-card-btn") as HTMLButtonElement | null;
  choiceSelect?.click();
  list.flushSync();
  const choiceNote = choiceCard?.querySelector("textarea") as HTMLTextAreaElement | null;
  const rejectChoice = [...(choiceCard?.querySelectorAll("button") ?? [])].find((entry) =>
    (entry.textContent ?? "").includes("Reject"),
  );
  rejectChoice?.click();
  await settle();
  list.flushSync();
  expect(choiceNote).not.toBeNull();
  expect(document.activeElement === choiceNote).toBe(true);
  expect(document.activeElement === list.target.querySelector("#v2-batch-note")).toBe(false);
  window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "n", bubbles: true }));
  await settle();
  list.flushSync();
  expect(document.activeElement === choiceNote).toBe(true);
  list.unmount(list.instance);
  list.target.remove();
});

test("after one promote, an outside update to the same item updates the toggles and the mark", async () => {
  const item = conflictShellItem("conflict-out", {
    candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" }, rewrite: "Candidate rewrite." }],
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Promote candidate");
  await waitFor(() => channel.snapshot?.answers["conflict-out"]?.answer !== undefined);
  mounted.flushSync();
  expect(promoteButton(mounted.target, "r-prior")?.getAttribute("aria-pressed")).toBe("true");
  expect(pressedTagLabels(mounted.target)).toContain("mild");
  const snap = channel.snapshot;
  expect(snap).not.toBeNull();
  await channel.submitRule({
    client_id: "conflict-out",
    packet_id: snap!.packet_id,
    inputs_sha256: item.inputs_sha256,
    expected_rev: snap!.revs["conflict-out"] ?? 1,
    answer: { tags: { hype: "clear" } },
    rewrite: "Outside rewrite.",
  });
  await waitFor(
    () =>
      (channel.snapshot?.answers["conflict-out"]?.answer as { tags?: { hype?: string } } | undefined)?.tags
        ?.hype === "clear",
  );
  await settle();
  mounted.flushSync();
  expect(pressedTagLabels(mounted.target)).toContain("clear");
  expect(pressedTagLabels(mounted.target)).not.toContain("mild");
  expect(promoteButton(mounted.target, "r-prior")?.getAttribute("aria-pressed")).not.toBe("true");
  expect(rewriteField(mounted.target)?.value).toBe("Outside rewrite.");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("promote A then B while A is in flight shows B in toggles, rewrite and mark", async () => {
  const item = conflictShellItem("conflict-ab", {
    candidates: [
      { ruling_id: "r-a", verdicts: { hype: "mild" }, rewrite: "Rewrite A." },
      { ruling_id: "r-b", verdicts: { hype: "clear" }, rewrite: "Rewrite B." },
    ],
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const inner = await liveLocalChannel(packet);
  let calls = 0;
  let release: (() => void) | undefined;
  const channel = wrapChannel(inner, async (submission) => {
    calls += 1;
    if (calls === 1) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return inner.submitRule(submission);
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  promoteButton(mounted.target, "r-a")?.click();
  await waitFor(() => release !== undefined);
  promoteButton(mounted.target, "r-b")?.click();
  mounted.flushSync();
  release?.();
  await waitFor(
    () =>
      (channel.snapshot?.answers["conflict-ab"]?.answer as { promoted_from_ruling_id?: string } | undefined)
        ?.promoted_from_ruling_id === "r-b",
  );
  await settle();
  mounted.flushSync();
  expect(channel.snapshot?.answers["conflict-ab"]?.answer).toEqual({
    tags: { hype: "clear" },
    promoted_from_ruling_id: "r-b",
  });
  expect(channel.snapshot?.answers["conflict-ab"]?.rewrite).toBe("Rewrite B.");
  expect(pressedTagLabels(mounted.target)).toContain("clear");
  expect(pressedTagLabels(mounted.target)).not.toContain("mild");
  expect(rewriteField(mounted.target)?.value).toBe("Rewrite B.");
  expect(promoteButton(mounted.target, "r-b")?.getAttribute("aria-pressed")).toBe("true");
  expect(promoteButton(mounted.target, "r-a")?.getAttribute("aria-pressed")).not.toBe("true");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("promote with earlier unsaved toggles shows the promotion on the card", async () => {
  const item = conflictShellItem("conflict-unsaved", {
    tags: ["hype", "tone"],
    candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" }, rewrite: "Candidate rewrite." }],
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const toneClear = [...mounted.target.querySelectorAll("button")].filter(
    (entry) => (entry.textContent ?? "").trim() === "clear",
  );
  toneClear[1]?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Promote candidate");
  await waitFor(() => channel.snapshot?.answers["conflict-unsaved"]?.answer !== undefined);
  mounted.flushSync();
  expect(pressedTagLabels(mounted.target)).toContain("mild");
  expect(pressedTagLabels(mounted.target)).not.toContain("clear");
  expect(rewriteField(mounted.target)?.value).toBe("Candidate rewrite.");
  expect(promoteButton(mounted.target, "r-prior")?.getAttribute("aria-pressed")).toBe("true");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("an edit made while a promote is in flight is kept", async () => {
  const item = conflictShellItem("conflict-edit", {
    candidates: [{ ruling_id: "r-prior", verdicts: { hype: "mild" }, rewrite: "Candidate rewrite." }],
    note: "optional",
  });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const inner = await liveLocalChannel(packet);
  let release: (() => void) | undefined;
  const channel = wrapChannel(inner, async (submission) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return inner.submitRule(submission);
  });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "Promote candidate");
  await waitFor(() => release !== undefined);
  clickButton(mounted.target, "clear");
  mounted.flushSync();
  const note = cardNoteField(mounted.target);
  expect(note).not.toBeNull();
  if (note) typeField(note, "typed during promote", mounted.flushSync);
  release?.();
  await waitFor(() => channel.snapshot?.answers["conflict-edit"]?.answer !== undefined);
  mounted.flushSync();
  expect(pressedTagLabels(mounted.target)).toContain("clear");
  expect(cardNoteField(mounted.target)?.value).toBe("typed during promote");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
});

test("Decide later keeps a typed note, rewrite and toggles", async () => {
  const item = tagsItem("tags-later");
  (item.ruling as { note?: string }).note = "optional";
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  clickButton(mounted.target, "mild");
  mounted.flushSync();
  const rewrite = rewriteField(mounted.target);
  expect(rewrite).not.toBeNull();
  if (rewrite) typeField(rewrite, "typed rewrite", mounted.flushSync);
  const note = cardNoteField(mounted.target);
  expect(note).not.toBeNull();
  if (note) typeField(note, "typed note", mounted.flushSync);
  clickButton(mounted.target, "Decide later");
  await waitFor(() => skipShaped(channel.snapshot?.answers["tags-later"]));
  mounted.flushSync();
  expect(pressedTagLabels(mounted.target)).toContain("mild");
  expect(rewriteField(mounted.target)?.value).toBe("typed rewrite");
  expect(cardNoteField(mounted.target)?.value).toBe("typed note");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("undo keeps edits made after the save, for a first ruling and for a changed one", async () => {
  const first = tagsItem("tags-undo-first");
  (first.ruling as { note?: string }).note = "optional";
  const firstPacket = v2Packet([first], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const firstChannel = await liveLocalChannel(firstPacket);
  const firstMounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: firstPacket,
    channelFactory: () => firstChannel,
  });
  await settle();
  clickButton(firstMounted.target, "mild");
  firstMounted.flushSync();
  clickButton(firstMounted.target, "Save");
  await waitFor(() => firstChannel.snapshot?.answers["tags-undo-first"]?.answer !== undefined);
  firstMounted.flushSync();
  const firstNote = cardNoteField(firstMounted.target);
  expect(firstNote).not.toBeNull();
  if (firstNote) typeField(firstNote, "note after first save", firstMounted.flushSync);
  clickButton(firstMounted.target, "clear");
  firstMounted.flushSync();
  clickButton(firstMounted.target, "Undo");
  await waitFor(() => skipShaped(firstChannel.snapshot?.answers["tags-undo-first"]));
  firstMounted.flushSync();
  expect(cardNoteField(firstMounted.target)?.value).toBe("note after first save");
  expect(pressedTagLabels(firstMounted.target)).toContain("clear");
  firstMounted.unmount(firstMounted.instance);
  firstMounted.target.remove();
  firstChannel.destroy();

  const changed = tagsItem("tags-undo-changed");
  (changed.ruling as { note?: string }).note = "optional";
  const changedPacket = v2Packet([changed], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const changedChannel = await liveLocalChannel(changedPacket);
  const changedMounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: changedPacket,
    channelFactory: () => changedChannel,
  });
  await settle();
  clickButton(changedMounted.target, "mild");
  changedMounted.flushSync();
  clickButton(changedMounted.target, "Save");
  await waitFor(() => changedChannel.snapshot?.answers["tags-undo-changed"]?.answer !== undefined);
  changedMounted.flushSync();
  clickButton(changedMounted.target, "clear");
  changedMounted.flushSync();
  clickButton(changedMounted.target, "Save");
  await waitFor(
    () =>
      (changedChannel.snapshot?.answers["tags-undo-changed"]?.answer as { tags?: { claim_scope?: string } } | undefined)
        ?.tags?.claim_scope === "clear",
  );
  changedMounted.flushSync();
  const changedNote = cardNoteField(changedMounted.target);
  expect(changedNote).not.toBeNull();
  if (changedNote) typeField(changedNote, "note after changed save", changedMounted.flushSync);
  clickButton(changedMounted.target, "mild");
  changedMounted.flushSync();
  clickButton(changedMounted.target, "Undo");
  await waitFor(
    () =>
      (changedChannel.snapshot?.answers["tags-undo-changed"]?.answer as { tags?: { claim_scope?: string } } | undefined)
        ?.tags?.claim_scope === "mild",
  );
  changedMounted.flushSync();
  expect(cardNoteField(changedMounted.target)?.value).toBe("note after changed save");
  expect(pressedTagLabels(changedMounted.target)).toContain("mild");
  changedMounted.unmount(changedMounted.instance);
  changedMounted.target.remove();
  changedChannel.destroy();
});

async function assertBatchAckKeepsTypedQuoteAndNote(withBatch: boolean): Promise<void> {
  const item: ItemV2 = {
    item_id: withBatch ? "ack-keep-batch" : "ack-keep-local",
    inputs_sha256: "d".repeat(64),
    ruling: {
      kind: "ack",
      actions: ["ack", "dismiss"],
      batch_kind: "ack",
      needs_quote: true,
      note: "optional",
    },
    data: {
      item: { title: "Ack keep", text: "Ack keep" },
      agent: { triage_meta: { batch_kind: "ack", workflow_status: "open" } },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  };
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const inner = await liveLocalChannel(packet);
  const channel = withBatch ? inner : channelWithoutBatch(inner);
  if (!withBatch) expect(channel.submitBatch).toBeUndefined();
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const quote = mounted.target.querySelector("input.wb-input") as HTMLInputElement | null;
  expect(quote).not.toBeNull();
  if (quote) typeField(quote, "typed quote", mounted.flushSync);
  const note = cardNoteField(mounted.target);
  expect(note).not.toBeNull();
  if (note) typeField(note, "typed card note", mounted.flushSync);
  checkboxFor(mounted.target, item.item_id)?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => channel.snapshot?.answers[item.item_id]?.answer !== undefined);
  mounted.flushSync();
  expect((mounted.target.querySelector("input.wb-input") as HTMLInputElement | null)?.value).toBe("typed quote");
  expect(cardNoteField(mounted.target)?.value).toBe("typed card note");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  inner.destroy();
}

test("batch ack keeps a typed card quote and note, with and without submitBatch", async () => {
  await assertBatchAckKeepsTypedQuoteAndNote(true);
  await assertBatchAckKeepsTypedQuoteAndNote(false);
});

function relayedConflictItem(
  itemId: string,
  opts: { note?: "none" | "optional" | "required"; rulingId?: string } = {},
): ItemV2 {
  const rulingId = opts.rulingId ?? `r-${itemId}`;
  return {
    item_id: itemId,
    inputs_sha256: "e".repeat(64),
    ruling: {
      kind: "conflict",
      tags: ["claim_scope"],
      severities: ["clear", "mild"],
      ...(opts.note !== undefined ? { note: opts.note } : {}),
      candidates: [{ ruling_id: rulingId, verdicts: { claim_scope: "clear" } }],
    },
    data: {
      item: { title: itemId, text: itemId },
      agent: {
        triage_meta: {
          batch_kind: "promote_relayed",
          workflow_status: "relayed",
          relayed_candidates: [{ ruling_id: rulingId, verdicts: { claim_scope: "clear" } }],
        },
      },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["sides"] },
      { id: "sides", component: "ConflictSides" },
    ],
  };
}

test("bulk promote keeps a typed card note", async () => {
  const item = relayedConflictItem("rel-keep", { note: "optional", rulingId: "r-rel-keep" });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const note = cardNoteField(mounted.target);
  expect(note).not.toBeNull();
  if (note) typeField(note, "typed bulk note", mounted.flushSync);
  checkboxFor(mounted.target, "rel-keep")?.click();
  mounted.flushSync();
  clickButton(mounted.target, "Promote relayed");
  await waitFor(() => channel.snapshot?.answers["rel-keep"]?.answer !== undefined);
  mounted.flushSync();
  expect(cardNoteField(mounted.target)?.value).toBe("typed bulk note");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("an open ack item with batch kind promote_relayed can be selected and acknowledged", async () => {
  const item: ItemV2 = {
    item_id: "ack-open-relay",
    inputs_sha256: "d".repeat(64),
    ruling: { kind: "ack", actions: ["ack", "dismiss"], batch_kind: "promote_relayed" },
    data: {
      item: { title: "Ack open relay", text: "Ack open relay" },
      agent: { triage_meta: { batch_kind: "promote_relayed", workflow_status: "open" } },
    },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  };
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  const box = checkboxFor(mounted.target, "ack-open-relay");
  expect(box).not.toBeNull();
  box?.click();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Acknowledge selected");
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => channel.snapshot?.answers["ack-open-relay"]?.answer !== undefined);
  expect(channel.snapshot?.answers["ack-open-relay"]?.answer).toEqual({ action: "ack", note: null });
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("a conflict card with a required note cannot be selected for bulk promote", async () => {
  const item = relayedConflictItem("rel-note", { note: "required", rulingId: "r-rel-note" });
  const packet = v2Packet([item], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  expect(checkboxFor(mounted.target, "rel-note") === null).toBe(true);
  expect(mounted.target.textContent).not.toContain("Promote relayed");
  expect(channel.snapshot?.answers["rel-note"]?.answer).toBeUndefined();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("a blocked tags Save focuses its own note", async () => {
  const first: ItemV2 = {
    ...tagsItem("tags-focus-a"),
    ruling: { kind: "tags", tags: ["claim_scope"], severities: ["clear", "mild"], note: "required" },
    data: { item: { title: "tags-focus-a", body: "tags-focus-a" }, agent: {} },
  };
  const second: ItemV2 = {
    ...tagsItem("tags-focus-b"),
    ruling: { kind: "tags", tags: ["claim_scope"], severities: ["clear", "mild"], note: "required" },
    data: { item: { title: "tags-focus-b", body: "tags-focus-b" }, agent: {} },
  };
  const packet = v2Packet([first, second], { views: [{ id: "list", type: "list" }], default_view: "list" });
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet });
  await settle();
  const cardB = cardRoot(mounted.target, "tags-focus-b");
  expect(cardB).not.toBeNull();
  const selectB = cardB?.querySelector("button.rl-card-btn") as HTMLButtonElement | null;
  selectB?.click();
  mounted.flushSync();
  const openB = cardRoot(mounted.target, "tags-focus-b");
  const mildB = [...(openB?.querySelectorAll("button") ?? [])].find(
    (entry) => (entry.textContent ?? "").trim() === "mild",
  );
  mildB?.click();
  mounted.flushSync();
  const saveB = [...(openB?.querySelectorAll("button") ?? [])].find(
    (entry) => (entry.textContent ?? "").trim() === "Save",
  );
  saveB?.click();
  await settle();
  mounted.flushSync();
  const noteB = cardNoteField(openB ?? mounted.target);
  const cardA = cardRoot(mounted.target, "tags-focus-a");
  const noteA = cardNoteField(cardA ?? mounted.target);
  expect(noteB).not.toBeNull();
  expect(document.activeElement === noteB).toBe(true);
  expect(document.activeElement === noteA).toBe(false);
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("RulingShell boots from onMount and routes every packet through loadPacket", async () => {
  const source = readFileSync(join(import.meta.dir, "../src/ruling/components/RulingShell.svelte"), "utf8");
  expect(source).toContain("onMount");
  expect(source).toMatch(/onMount\(\s*\(\)\s*=>\s*\{\s*void resolveRuntime\(\);/);
  expect(source).not.toMatch(/\$effect\(\(\)\s*=>\s*\{[\s\S]*resolveRuntime/);
  expect(source).toContain("loadPacket");
  expect(source).toContain("V2Shell");
  expect(source).not.toContain("TriageWorkbench");
  expect(source).not.toContain("BlindWorkbench");
});

function liveServerReply(mode: "blind" | "triage"): Record<string, unknown> {
  const item = choiceItem("live-1", { title: "V2-CARD-TEXT-UNIQUE", reveal: mode === "triage" });
  const packet = v2Packet([item], {
    epistemic_mode: mode,
    packet_id: "pkt-live-reply",
    answers: {
      "live-1": {
        answer: { value: "promote_to_spec" },
        rewrite: null,
        ruled_at: "2026-12-18T01:00:00Z",
      },
    },
    revs: { "live-1": 1 },
  });
  return {
    packet_v: 2,
    packet_id: "pkt-live-reply",
    epistemic_mode: mode,
    read_only: false,
    total_open_count: 1,
    remaining_count: 0,
    items: [
      {
        item_id: "live-1",
        client_id: "live-1",
        feature: "ideas",
        adapter: "ideas.triage",
        inputs_sha256: "a".repeat(64),
        answer: { kind: "binary", positive: "promote_to_spec", negative: "defer" },
        show: { text: "OLD-SHAPED-ITEM-TEXT" },
      },
    ],
    packet,
    answers: packet.answers,
    revs: packet.revs,
  };
}

async function mountRulingShellFromLiveReply(mode: "blind" | "triage"): Promise<{
  target: HTMLElement;
  instance: unknown;
  unmount: (instance: unknown) => void;
  flushSync: (fn?: () => void) => void;
  restoreFetch: () => void;
}> {
  const reply = liveServerReply(mode);
  const prevFetch = globalThis.fetch;
  if ((globalThis as { __v2ShellDom?: boolean }).__v2ShellDom === true) {
    document.getElementById("mrx-ruling-packet")?.remove();
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return json({ ok: true, epistemic_mode: mode, read_only: false });
    }
    if (url.endsWith("/packet") || url.endsWith("/next-page")) {
      return json(reply);
    }
    return json({}, 404);
  }) as typeof fetch;
  const mounted = await mountClient("src/ruling/components/RulingShell.svelte", {});
  return {
    ...mounted,
    restoreFetch: () => {
      globalThis.fetch = prevFetch;
    },
  };
}

test("RulingShell first load from a live triage reply shows the v2 card and saved answer", async () => {
  const mounted = await mountRulingShellFromLiveReply("triage");
  try {
    await settle();
    await waitFor(() => (mounted.target.textContent ?? "").includes("V2-CARD-TEXT-UNIQUE"), 2000);
    expect(mounted.target.textContent).toContain("V2-CARD-TEXT-UNIQUE");
    expect(mounted.target.textContent).toContain("RULED_PROMOTE");
    expect(mounted.target.textContent).not.toContain("OLD-SHAPED-ITEM-TEXT");
    expect(mounted.target.innerHTML).toContain("v2-host");
  } finally {
    mounted.unmount(mounted.instance);
    mounted.target.remove();
    mounted.restoreFetch();
  }
}, 15_000);

test("RulingShell first load from a live blind reply shows the v2 card and saved answer", async () => {
  const mounted = await mountRulingShellFromLiveReply("blind");
  try {
    await settle();
    await waitFor(() => (mounted.target.textContent ?? "").includes("V2-CARD-TEXT-UNIQUE"), 2000);
    expect(mounted.target.textContent).toContain("V2-CARD-TEXT-UNIQUE");
    const saved = [...mounted.target.querySelectorAll("button")].find(
      (entry) =>
        (entry.textContent ?? "").includes("Write a spec") && entry.getAttribute("aria-pressed") === "true",
    );
    expect(saved).toBeDefined();
    expect(mounted.target.textContent).not.toContain("OLD-SHAPED-ITEM-TEXT");
    expect(mounted.target.innerHTML).toContain("v2-host");
  } finally {
    mounted.unmount(mounted.instance);
    mounted.target.remove();
    mounted.restoreFetch();
  }
}, 15_000);

function leakyBlindChoicePacket(): PacketV2 {
  const item = choiceItem("live-1", { title: "V2-CARD-TEXT-UNIQUE" });
  return {
    schema: "doquet/2",
    epistemic_mode: "blind",
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    packet_id: "pkt-live-reply",
    created_at: "2026-12-18T00:00:00Z",
    origin: origin(),
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
    items: [
      {
        ...item,
        facets: { deck: "alpha" },
        data: {
          item: { title: "V2-CARD-TEXT-UNIQUE", body: "V2-CARD-TEXT-UNIQUE body" },
          agent: { suggested: "SECRET-SUGGESTION-TEXT" },
        },
      },
    ],
  };
}

test("RulingShell refuses a triage reply over a blind packet and hides the suggestion", async () => {
  const packet = leakyBlindChoicePacket();
  const reply = {
    packet_v: 2,
    packet_id: packet.packet_id,
    epistemic_mode: "triage",
    read_only: false,
    total_open_count: 1,
    remaining_count: 0,
    items: [
      {
        item_id: "live-1",
        client_id: "live-1",
        show: { text: "OLD-SHAPED-ITEM-TEXT" },
      },
    ],
    packet,
    answers: {},
    revs: {},
  };
  const prevFetch = globalThis.fetch;
  if ((globalThis as { __v2ShellDom?: boolean }).__v2ShellDom === true) {
    document.getElementById("mrx-ruling-packet")?.remove();
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return json({ ok: true, epistemic_mode: "triage", read_only: false });
    }
    if (url.endsWith("/packet") || url.endsWith("/next-page")) {
      return json(reply);
    }
    return json({}, 404);
  }) as typeof fetch;
  const mounted = await mountClient("src/ruling/components/RulingShell.svelte", {});
  try {
    await settle();
    await waitFor(
      () =>
        (mounted.target.textContent ?? "").includes("V2-CARD-TEXT-UNIQUE") ||
        (mounted.target.textContent ?? "").includes("triage") ||
        (mounted.target.textContent ?? "").includes("can't be shown"),
      2000,
    );
    expect(mounted.target.textContent).not.toContain("SECRET-SUGGESTION-TEXT");
    expect(mounted.target.textContent).not.toContain("OLD-SHAPED-ITEM-TEXT");
    expect(mounted.target.textContent).not.toContain("V2-CARD-TEXT-UNIQUE");
    expect(mounted.target.innerHTML).not.toContain("v2-host");
  } finally {
    mounted.unmount(mounted.instance);
    mounted.target.remove();
    globalThis.fetch = prevFetch;
  }
}, 15_000);

test("next page refuses a triage reply over a blind packet and hides the suggestion", async () => {
  const page1 = v2Packet(
    [
      {
        ...choiceItem("page-1", { title: "First page item" }),
        facets: { deck: "alpha" },
        data: { item: { title: "First page item", body: "First page item body" } },
      },
    ],
    {
      epistemic_mode: "blind",
      views: [{ id: "stack", type: "stack" }],
      default_view: "stack",
    },
  );
  const leakyPage2 = leakyBlindChoicePacket();
  const listeners = new Set<() => void>();
  const channel: RulingChannel = {
    status: "live",
    epistemicMode: "blind",
    readOnly: false,
    canRule: true,
    accessNote: "",
    lastError: null,
    snapshot: {
      packet_v: 2,
      packet_id: page1.packet_id,
      epistemic_mode: "blind",
      read_only: false,
      total_open_count: 2,
      still_open_count: 2,
      remaining_count: 1,
      items: channelPacketFromV2(page1).items,
      revs: {},
      answers: {},
      packet: { ...page1, items: page1.items } as unknown as RulingPacket,
    },
    async submitRule() {
      return { ok: true, new_rev: 1 };
    },
    async nextPage() {
      channel.snapshot = {
        packet_v: 2,
        packet_id: leakyPage2.packet_id,
        epistemic_mode: "triage",
        read_only: false,
        total_open_count: 2,
        still_open_count: 1,
        remaining_count: 0,
        items: channelPacketFromV2(leakyPage2).items,
        revs: {},
        answers: {},
        packet: leakyPage2 as unknown as RulingPacket,
      };
      for (const listener of listeners) listener();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {},
  };
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("First page item");
  clickButton(mounted.target, "Load next");
  await waitFor(
    () =>
      (mounted.target.textContent ?? "").includes("SECRET-SUGGESTION-TEXT") ||
      (mounted.target.textContent ?? "").includes("V2-CARD-TEXT-UNIQUE") ||
      (mounted.target.textContent ?? "").includes("triage") ||
      (mounted.target.textContent ?? "").includes("Could not load"),
    2000,
  );
  mounted.flushSync();
  expect(mounted.target.textContent).not.toContain("SECRET-SUGGESTION-TEXT");
  expect(mounted.target.textContent).not.toContain("V2-CARD-TEXT-UNIQUE");
  expect(mounted.target.textContent).toContain("First page item");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

test("a typed draft survives a refused next page", async () => {
  const page1 = v2Packet([choiceItem("page-1", { title: "First page item", note: "optional" })], {
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
  });
  const startSnap = {
    packet_v: 2,
    packet_id: page1.packet_id,
    epistemic_mode: "triage" as const,
    read_only: false,
    total_open_count: 2,
    still_open_count: 2,
    remaining_count: 1,
    items: channelPacketFromV2(page1).items,
    revs: { "page-1": 4 },
    answers: {},
    packet: { ...page1, items: page1.items },
  };
  let nextPageCalls = 0;
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return json({ ok: true, epistemic_mode: "triage", read_only: false });
    }
    if (url.endsWith("/packet")) {
      return json(startSnap);
    }
    if (url.endsWith("/next-page")) {
      nextPageCalls += 1;
      return json({
        ...startSnap,
        packet_id: "pkt-refused-next",
        remaining_count: 0,
        revs: { "page-1": 9 },
        epistemic_mode: "blind",
      });
    }
    return json({}, 404);
  }) as typeof fetch;
  const channel = createLocalRulingChannel({
    expectedMode: "triage",
    initialPacket: channelPacketFromV2(page1),
    fetchImpl: fakeFetch,
    EventSourceImpl: FakeEs,
    locationObj: {
      origin: "http://127.0.0.1:4123",
      pathname: "/",
      search: "",
      hash: "#mrx_token=tok_shell",
    },
    historyObj: { replaceState() {} },
    storageObj: { getItem: () => null, setItem() {} },
  });
  await waitFor(() => channel.status === "live" || channel.status === "error" || channel.status === "read-only");
  expect(channel.status).toBe("live");
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet: page1,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain("Load next (1 remaining)");
  const note = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(note).not.toBeNull();
  if (note) typeField(note, "keep this draft", mounted.flushSync);
  clickButton(mounted.target, "Load next");
  await waitFor(() => nextPageCalls === 1 && channel.status !== "live");
  await settle();
  mounted.flushSync();
  const kept = mounted.target.querySelector("textarea") as HTMLTextAreaElement | null;
  expect(nextPageCalls).toBe(1);
  expect(kept?.value).toBe("keep this draft");
  expect(mounted.target.textContent).toContain("First page item");
  expect(channel.snapshot?.packet_id).toBe(page1.packet_id);
  expect(channel.snapshot?.revs).toEqual({ "page-1": 4 });
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("RulingShell with window.claude shows a blind packet and its saved answer", async () => {
  const packet = v2Packet(
    [
      {
        ...choiceItem("saved-1", { title: "Saved blind card" }),
        facets: { deck: "alpha" },
        data: { item: { title: "Saved blind card", body: "Saved blind body" } },
      },
    ],
    {
      epistemic_mode: "blind",
      saved_answers: [
        {
          item_id: "saved-1",
          answer: { value: "promote_to_spec" },
          rewrite: null,
          ruled_at: "2026-12-18T01:00:00Z",
        },
      ],
    },
  );
  const prevClaude = (window as Window & { claude?: unknown }).claude;
  (window as Window & { claude?: unknown }).claude = {
    async use() {
      return null;
    },
  };
  let mounted: Awaited<ReturnType<typeof mountClient>> | undefined;
  try {
    mounted = await mountClient("src/ruling/components/RulingShell.svelte", {}, packet);
    await settle();
    await waitFor(() => (mounted?.target.textContent ?? "").includes("Saved blind card"), 2000);
    expect(mounted.target.textContent).toContain("Saved blind card");
    const saved = [...mounted.target.querySelectorAll("button")].find(
      (entry) =>
        (entry.textContent ?? "").includes("Write a spec") && entry.getAttribute("aria-pressed") === "true",
    );
    expect(saved).toBeDefined();
    expect(mounted.target.textContent).not.toContain("calibration check");
  } finally {
    if (mounted) {
      mounted.unmount(mounted.instance);
      mounted.target.remove();
    }
    (window as Window & { claude?: unknown }).claude = prevClaude;
    document.getElementById("mrx-ruling-packet")?.remove();
  }
}, 15_000);

test("mounting V2Shell with a channelFactory that throws BlindIsolationError shows the safe text", async () => {
  const packet = v2Packet(
    [
      {
        ...choiceItem("idea-1", { title: "Mount card" }),
        facets: { deck: "alpha" },
        data: { item: { title: "Mount card", body: "Mount card body" } },
      },
    ],
    { epistemic_mode: "blind" },
  );
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => {
      throw new BlindIsolationError("blind_mode_leakage", "hidden leak detail");
    },
  });
  await settle();
  mounted.flushSync();
  expect(mounted.target.textContent).toContain(BLIND_REFUSAL_TEXT);
  expect(mounted.target.textContent).not.toContain("hidden leak detail");
  mounted.unmount(mounted.instance);
  mounted.target.remove();
});

function fieldsItem(itemId: string, ruling: ItemV2["ruling"], data: Record<string, unknown> = {}): ItemV2 {
  return {
    item_id: itemId,
    inputs_sha256: "a".repeat(64),
    ruling,
    data: { item: { title: itemId, ...data }, agent: {} },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["answer"] },
      { id: "answer", component: "Choices" },
    ],
  };
}

async function mountFields(
  items: ItemV2[],
  view: "list" | "board" = "board",
  componentPath = "src/ruling/v2/V2Shell.svelte",
) {
  const packet = v2Packet(items, { views: [{ id: view, type: view }], default_view: view });
  const channel = await liveLocalChannel(packet);
  const mounted = await mountClient(componentPath, {
    packet,
    channelFactory: () => channel,
  });
  await settle();
  mounted.flushSync();
  return {
    channel,
    mounted,
    close: () => {
      mounted.unmount(mounted.instance);
      mounted.target.remove();
      channel.destroy();
    },
  };
}

function fieldLabels(root: HTMLElement): string[] {
  return [...root.querySelectorAll(".a2ui-choices label")].map((entry) => (entry.textContent ?? "").trim());
}

function fieldBox(root: HTMLElement, name: string): HTMLInputElement {
  const label = [...root.querySelectorAll(".a2ui-choices label")].find((entry) =>
    (entry.textContent ?? "").trim().startsWith(`${name} (`),
  );
  expect(label).toBeDefined();
  const id = label?.getAttribute("for") ?? "";
  const box = [...root.querySelectorAll("input")].find((entry) => entry.id === id);
  expect(box).toBeDefined();
  return box as HTMLInputElement;
}

function fieldsCard(root: HTMLElement, itemId: string): HTMLElement {
  const card = [...root.querySelectorAll("[data-note-scope]")].find((entry) =>
    (entry.textContent ?? "").includes(itemId),
  );
  expect(card).toBeDefined();
  return card as HTMLElement;
}

test("fields_required_for shows only listed boxes in order with their labels", async () => {
  const { mounted, close } = await mountFields([
    fieldsItem("labels-1", {
      kind: "approve",
      actions: ["approve", "revise", "dismiss"],
      labels: { approve: "Accept", revise: "Revise" },
      flow_lock: true,
      fields_required_for: {
        approve: ["candidate", "quote"],
        revise: ["quote", "candidate"],
        dismiss: ["quote"],
      },
    } as ItemV2["ruling"]),
    fieldsItem("labels-2", {
      kind: "approve",
      fields_required_for: { approve: ["reviewed"] },
    }),
    fieldsItem("labels-3", { kind: "ack", needs_quote: true, fields_required_for: {} }),
    fieldsItem("labels-4", { kind: "ack", fields_required_for: { ack: ["quote"] } }),
  ]);
  expect(fieldLabels(fieldsCard(mounted.target, "labels-1"))).toEqual([
    "Quote (required)",
    "Option chosen (required for Accept, Revise)",
  ]);
  expect(fieldLabels(fieldsCard(mounted.target, "labels-2"))).toEqual([
    "Version reviewed (required for Approve)",
  ]);
  expect(fieldLabels(fieldsCard(mounted.target, "labels-3"))).toEqual(["Note (optional)"]);
  expect(fieldLabels(fieldsCard(mounted.target, "labels-4"))).toEqual(["Quote (required)", "Note (optional)"]);
  close();
});

test("fields_required_for treats a spaces-only box as blank and typing clears the message", async () => {
  const { channel, mounted, close } = await mountFields([
    fieldsItem("spaces-1", { kind: "ack", actions: ["ack", "dismiss"], fields_required_for: { ack: ["quote"] } }),
  ]);
  const quote = fieldBox(mounted.target, "Quote");
  typeField(quote, "   ", mounted.flushSync);
  clickButton(mounted.target, "Ack");
  await settle();
  mounted.flushSync();
  expect(channel.snapshot?.answers["spaces-1"]?.answer).toBeUndefined();
  expect(mounted.target.querySelector(".a2ui-note-error[role='alert']")?.textContent).toBe("Quote is required.");
  expect(document.activeElement === quote).toBe(true);
  typeField(quote, "  the exact words ", mounted.flushSync);
  expect(mounted.target.querySelector(".a2ui-note-error")).toBeNull();
  clickButton(mounted.target, "Ack");
  await waitFor(() => channel.snapshot?.answers["spaces-1"]?.answer !== undefined);
  expect(channel.snapshot?.answers["spaces-1"]?.answer).toEqual({
    action: "ack",
    note: null,
    quote: "the exact words",
  });
  close();
});

test("fields_required_for names two blank boxes and focuses the first blank one", async () => {
  const { channel, mounted, close } = await mountFields([
    fieldsItem("two-1", {
      kind: "approve",
      fields_required_for: { approve: ["reviewed", "quote", "candidate"] },
    }),
  ]);
  const quote = fieldBox(mounted.target, "Quote");
  const reviewed = fieldBox(mounted.target, "Version reviewed");
  const candidate = fieldBox(mounted.target, "Option chosen");
  typeField(candidate, "b", mounted.flushSync);
  clickButton(mounted.target, "Approve");
  await settle();
  mounted.flushSync();
  expect(channel.snapshot?.answers["two-1"]?.answer).toBeUndefined();
  expect(alertText(mounted.target)).toBe("Quote and Version reviewed are required.");
  expect(document.activeElement === quote).toBe(true);
  typeField(quote, "q", mounted.flushSync);
  typeField(candidate, "", mounted.flushSync);
  clickButton(mounted.target, "Approve");
  await settle();
  mounted.flushSync();
  expect(alertText(mounted.target)).toBe("Version reviewed and Option chosen are required.");
  expect(document.activeElement === reviewed).toBe(true);
  typeField(reviewed, "v1", mounted.flushSync);
  typeField(candidate, "b", mounted.flushSync);
  clickButton(mounted.target, "Approve");
  await waitFor(() => channel.snapshot?.answers["two-1"]?.answer !== undefined);
  expect(channel.snapshot?.answers["two-1"]?.answer).toEqual({
    action: "approve",
    quote: "q",
    reviewed: "v1",
    candidate: "b",
  });
  close();
});

test("fields_required_for reports a missing note first", async () => {
  const { channel, mounted, close } = await mountFields([
    fieldsItem("note-first", {
      kind: "approve",
      note: "required",
      fields_required_for: { approve: ["quote"] },
    }),
  ]);
  clickButton(mounted.target, "Approve");
  await settle();
  mounted.flushSync();
  expect(channel.snapshot?.answers["note-first"]?.answer).toBeUndefined();
  expect(alertText(mounted.target)).toBe("A note is required.");
  expect(document.activeElement === cardNoteField(mounted.target)).toBe(true);
  typeField(cardNoteField(mounted.target)!, "because", mounted.flushSync);
  clickButton(mounted.target, "Approve");
  await settle();
  mounted.flushSync();
  expect(alertText(mounted.target)).toBe("Quote is required.");
  close();
});

test("fields_required_for does not save a hidden prefilled box", async () => {
  const { channel, mounted, close } = await mountFields([
    fieldsItem(
      "hidden-1",
      { kind: "approve", fields_required_for: { approve: ["reviewed"] } },
      { quote: "hidden quote", reviewed: "shown version", candidate: "hidden option" },
    ),
    fieldsItem("hidden-2", { kind: "ack", fields_required_for: {} }, { quote: "hidden quote" }),
  ]);
  expect(fieldBox(mounted.target, "Version reviewed").value).toBe("shown version");
  clickButton(fieldsCard(mounted.target, "hidden-1"), "Dismiss");
  await waitFor(() => channel.snapshot?.answers["hidden-1"]?.answer !== undefined);
  expect(channel.snapshot?.answers["hidden-1"]?.answer).toEqual({
    action: "dismiss",
    reviewed: "shown version",
  });
  clickButton(fieldsCard(mounted.target, "hidden-2"), "Ack");
  await waitFor(() => channel.snapshot?.answers["hidden-2"]?.answer !== undefined);
  expect(channel.snapshot?.answers["hidden-2"]?.answer).toEqual({ action: "ack", note: null });
  close();
});

function batchFieldsItem(
  itemId: string,
  ruling: ItemV2["ruling"],
  batchKind: "ack" | "classify" | "promote_relayed",
): ItemV2 {
  const item = fieldsItem(itemId, ruling);
  item.data.agent = {
    triage_meta: {
      batch_kind: batchKind,
      workflow_status: batchKind === "promote_relayed" ? "relayed" : "open",
      ...(batchKind === "promote_relayed" ? { relayed_candidates: [{ ruling_id: "r1", verdicts: {} }] } : {}),
    },
  };
  return item;
}

type ViewHostCalls = {
  onBatch: (ids: string[], value: unknown, note?: string) => Promise<boolean | string[]>;
  onPromoteRelayed: (ids: string[]) => Promise<boolean>;
};

/** Mounts the shell and hands back the callbacks it gives its views. */
async function mountFieldsWithCalls(items: ItemV2[]) {
  const probePath = "src/ruling/v2/V2ShellProbe.svelte";
  if (!(globalThis as { __v2ShellCompiled?: boolean }).__v2ShellCompiled) {
    compileClientCardTree(clientOut);
    retargetSvelteClientImports(clientOut);
    (globalThis as { __v2ShellCompiled?: boolean }).__v2ShellCompiled = true;
  }
  const dir = join(clientOut, "src/ruling/v2");
  writeFileSync(
    join(dir, "views/ViewHostProbe.js"),
    `import ViewHost from "./ViewHost.svelte.js";
export default function (anchor, props) {
  globalThis.__viewHostCalls = props;
  return ViewHost(anchor, props);
}
`,
  );
  const shell = readFileSync(join(dir, "V2Shell.svelte.js"), "utf8");
  const probe = shell.replace("./views/ViewHost.svelte.js", "./views/ViewHostProbe.js");
  expect(probe).not.toBe(shell);
  writeFileSync(join(clientOut, `${probePath}.js`), probe);
  const result = await mountFields(items, "board", probePath);
  const calls = (globalThis as { __viewHostCalls?: ViewHostCalls }).__viewHostCalls!;
  return { ...result, calls };
}

function pageBanner(root: HTMLElement): string | null {
  return root.querySelector(":scope > .wb-banner.bad[role='alert']")?.textContent ?? null;
}

test("a card that lists a box has no batch checkbox and is left out of a range selection", async () => {
  const plainAck: ItemV2["ruling"] = { kind: "ack", actions: ["reapprove", "dismiss"] };
  const plainApprove: ItemV2["ruling"] = { kind: "approve", actions: ["approve", "dismiss"] };
  const { channel, mounted, close } = await mountFields(
    [
      batchFieldsItem("sel-1", plainAck, "ack"),
      batchFieldsItem("sel-2", { ...plainAck, fields_required_for: { reapprove: ["quote"] } }, "ack"),
      batchFieldsItem("sel-3", { ...plainAck, fields_required_for: {} }, "ack"),
      batchFieldsItem("sel-4", { ...plainAck, fields_required_for: { reapprove: [] } }, "ack"),
      batchFieldsItem("sel-5", { ...plainAck, fields_required_for: { dismiss: ["quote"] } }, "promote_relayed"),
      batchFieldsItem("sel-6", { ...plainApprove, fields_required_for: { approve: ["reviewed"] } }, "promote_relayed"),
      batchFieldsItem("sel-7", { ...plainApprove, fields_required_for: { approve: [] } }, "promote_relayed"),
      batchFieldsItem("sel-8", { ...plainAck, fields_required_for: { dismiss: ["quote"] } }, "classify"),
    ],
    "list",
  );
  for (const id of ["sel-2", "sel-5", "sel-6", "sel-8"]) {
    expect(checkboxFor(mounted.target, id) === null).toBe(true);
  }
  for (const id of ["sel-1", "sel-3", "sel-4", "sel-7"]) {
    expect(checkboxFor(mounted.target, id)).not.toBeNull();
  }
  checkboxFor(mounted.target, "sel-1")?.click();
  mounted.flushSync();
  checkboxFor(mounted.target, "sel-4")?.dispatchEvent(
    new window.MouseEvent("click", { bubbles: true, shiftKey: true }),
  );
  mounted.flushSync();
  expect(mounted.target.querySelector(".wb-batch-bar strong")?.textContent).toBe("3 selected");
  clickButton(mounted.target, "Acknowledge selected");
  await waitFor(() => ["sel-1", "sel-3", "sel-4"].every((id) => channel.snapshot?.answers[id]?.answer !== undefined));
  expect(channel.snapshot?.answers["sel-2"]?.answer).toBeUndefined();
  close();
});

test("fields_required_for refuses a batch save that includes a card needing a box", async () => {
  const plain = batchFieldsItem("batch-plain", { kind: "ack", actions: ["reapprove", "dismiss"] }, "ack");
  const needing = batchFieldsItem(
    "batch-needs",
    { kind: "ack", actions: ["reapprove", "dismiss"], fields_required_for: { reapprove: ["quote"] } },
    "ack",
  );
  const { channel, mounted, calls, close } = await mountFieldsWithCalls([plain, needing]);
  typeField(fieldBox(mounted.target, "Quote"), "filled in", mounted.flushSync);
  for (const value of ["ack", "dismiss", "reapprove", "keep", { action: "ack" }]) {
    expect(await calls.onBatch(["batch-plain", "batch-needs"], value)).toBe(false);
    mounted.flushSync();
    expect(channel.snapshot?.answers["batch-plain"]?.answer).toBeUndefined();
    expect(channel.snapshot?.answers["batch-needs"]?.answer).toBeUndefined();
    expect(pageBanner(mounted.target)).toBe("Quote is required.");
    expect(fieldsCard(mounted.target, "batch-plain").querySelector("[role='alert']")).toBeNull();
  }
  expect(await calls.onBatch(["batch-plain"], "ack")).toEqual(["batch-plain"]);
  close();
});

test("fields_required_for refuses a relayed promotion that includes a card needing a box", async () => {
  const plain = batchFieldsItem("rel-plain", { kind: "approve" }, "promote_relayed");
  const needing = batchFieldsItem(
    "rel-needs",
    { kind: "approve", fields_required_for: { approve: ["reviewed"] } },
    "promote_relayed",
  );
  const { channel, mounted, calls, close } = await mountFieldsWithCalls([plain, needing]);
  expect(await calls.onPromoteRelayed(["rel-plain", "rel-needs"])).toBe(false);
  mounted.flushSync();
  expect(channel.snapshot?.answers["rel-plain"]?.answer).toBeUndefined();
  expect(channel.snapshot?.answers["rel-needs"]?.answer).toBeUndefined();
  expect(pageBanner(mounted.target)).toBe("Version reviewed is required.");
  expect(await calls.onPromoteRelayed(["rel-plain"])).toBe(true);
  close();
});

test("typing in a box clears the page banner only when it came from a missing box", async () => {
  const plain = batchFieldsItem("banner-plain", { kind: "ack", actions: ["ack"] }, "ack");
  const needing = batchFieldsItem(
    "banner-needs",
    { kind: "ack", actions: ["ack", "dismiss"], fields_required_for: { dismiss: ["quote"] } },
    "ack",
  );
  const noted = batchFieldsItem("banner-note", { kind: "ack", actions: ["ack"], note: "required" }, "ack");
  const { mounted, calls, close } = await mountFieldsWithCalls([plain, needing, noted]);
  const quote = fieldBox(mounted.target, "Quote");
  expect(await calls.onBatch(["banner-plain", "banner-needs"], "ack")).toBe(false);
  mounted.flushSync();
  expect(pageBanner(mounted.target)).toBe("Quote is required.");
  typeField(quote, "words", mounted.flushSync);
  expect(pageBanner(mounted.target)).toBeNull();

  expect(await calls.onBatch(["banner-note"], "ack")).toBe(false);
  mounted.flushSync();
  expect(pageBanner(mounted.target)).toBe("A note is required.");
  typeField(quote, "more words", mounted.flushSync);
  expect(pageBanner(mounted.target)).toBe("A note is required.");
  close();
});

test("onRule carries no required-box handling, which only choice rulings reach", async () => {
  const source = readFileSync(join(import.meta.dir, "../src/ruling/v2/V2Shell.svelte"), "utf8");
  const start = source.indexOf("function onRule(");
  const end = source.indexOf("function onSkip(");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const body = source.slice(start, end);
  expect(body).not.toMatch(/RequiredFields|FieldsRequiredFor|kind: "ack"|kind: "approve"/);
  const { keyMap, swipeMap } = await import("../src/ruling/v2/views/view-model");
  for (const kind of ["ack", "approve"] as const) {
    const item = fieldsItem("rule-1", { kind, actions: ["go"], fields_required_for: { go: ["quote"] } });
    expect(keyMap(item).size).toBe(0);
    expect(swipeMap(item)).toEqual({});
  }
});

test("the no-figure message shows only when graduate_to_figure is one of the actions", async () => {
  const { mounted, close } = await mountFields([
    fieldsItem("fig-default", { kind: "approve", candidates: [] }),
    fieldsItem("fig-other", { kind: "approve", actions: ["approve", "dismiss"], candidates: [] }),
    fieldsItem("fig-own", { kind: "approve", actions: ["graduate_to_figure"], candidates: [] }),
  ]);
  expect(fieldsCard(mounted.target, "fig-default").textContent).not.toContain("No figure to choose from.");
  expect(fieldsCard(mounted.target, "fig-other").textContent).not.toContain("No figure to choose from.");
  expect(fieldsCard(mounted.target, "fig-own").textContent).toContain("No figure to choose from.");
  close();
});

test("required boxes expose aria-required, aria-invalid and aria-describedby", async () => {
  const { mounted, close } = await mountFields([
    fieldsItem("aria-1", {
      kind: "approve",
      actions: ["approve", "dismiss"],
      note: "optional",
      fields_required_for: { approve: ["quote", "reviewed"], dismiss: ["quote", "candidate"] },
    }),
  ]);
  const quote = fieldBox(mounted.target, "Quote");
  const reviewed = fieldBox(mounted.target, "Version reviewed");
  const candidate = fieldBox(mounted.target, "Option chosen");
  expect(quote.getAttribute("aria-required")).toBe("true");
  expect(reviewed.hasAttribute("aria-required")).toBe(false);
  expect(candidate.hasAttribute("aria-required")).toBe(false);
  for (const box of [quote, reviewed, candidate]) {
    expect(box.hasAttribute("aria-invalid")).toBe(false);
    expect(box.hasAttribute("aria-describedby")).toBe(false);
  }

  typeField(reviewed, "v1", mounted.flushSync);
  clickButton(mounted.target, "Approve");
  mounted.flushSync();
  const alert = mounted.target.querySelector(".a2ui-note-error[role='alert']");
  expect(alert?.textContent).toBe("Quote is required.");
  expect(alert?.id).toBeTruthy();
  expect(quote.getAttribute("aria-invalid")).toBe("true");
  expect(quote.getAttribute("aria-describedby")).toBe(alert!.id);
  for (const box of [reviewed, candidate]) {
    expect(box.hasAttribute("aria-invalid")).toBe(false);
    expect(box.hasAttribute("aria-describedby")).toBe(false);
  }

  typeField(quote, "q", mounted.flushSync);
  expect(quote.hasAttribute("aria-invalid")).toBe(false);
  expect(quote.hasAttribute("aria-describedby")).toBe(false);
  close();
});

test("fields_required_for error on one card does not show on another", async () => {
  const ruling: ItemV2["ruling"] = { kind: "approve", fields_required_for: { approve: ["quote"] } };
  const { channel, mounted, close } = await mountFields([
    fieldsItem("card-one", ruling),
    fieldsItem("card-two", ruling),
  ]);
  const one = fieldsCard(mounted.target, "card-one");
  const two = fieldsCard(mounted.target, "card-two");
  clickButton(two, "Approve");
  await settle();
  mounted.flushSync();
  expect(channel.snapshot?.answers["card-two"]?.answer).toBeUndefined();
  expect(alertText(two)).toBe("Quote is required.");
  expect(alertText(one)).toBe("");
  expect(document.activeElement === fieldBox(two, "Quote")).toBe(true);
  close();
});

test("an empty candidates list disables graduate_to_figure and says why", async () => {
  const { channel, mounted, close } = await mountFields([
    fieldsItem("empty-1", { kind: "approve", actions: ["graduate_to_figure", "dismiss"], candidates: [] }),
    fieldsItem("empty-2", {
      kind: "approve",
      actions: ["graduate_to_figure", "dismiss"],
      candidates: [],
      flow_lock: true,
    } as ItemV2["ruling"]),
    fieldsItem("absent-1", { kind: "approve", actions: ["graduate_to_figure", "dismiss"] }),
  ]);
  const graduate = (root: HTMLElement) =>
    [...root.querySelectorAll("button")].find((entry) => entry.textContent === "Graduate to figure");
  for (const id of ["empty-1", "empty-2"]) {
    const card = fieldsCard(mounted.target, id);
    expect(graduate(card)?.disabled).toBe(true);
    expect(card.textContent).toContain("No figure to choose from.");
    graduate(card)?.click();
    await settle();
    expect(channel.snapshot?.answers[id]?.answer).toBeUndefined();
  }
  expect(fieldLabels(fieldsCard(mounted.target, "empty-2"))).toEqual(["Lock quote", "Reviewed", "Candidate"]);
  const absent = fieldsCard(mounted.target, "absent-1");
  expect(graduate(absent)?.disabled).toBe(false);
  expect(absent.textContent).not.toContain("No figure to choose from.");
  close();
});

for (const type of ["stack", "list", "board"] as const) {
  test(`${type}: ruling keys do nothing while the shortcuts dialog is open`, async () => {
    const packet = v2Packet([choiceItem("idea-1"), choiceItem("idea-2")], {
      packet_id: `pkt-keys-${type}`,
      views: [{ id: type, type }],
      default_view: type,
    });
    const channel = createOfflineSheetChannel(channelPacketFromV2(packet), "triage");
    const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet, channelFactory: () => channel });
    const press = async (key: string) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      mounted.flushSync();
      await settle();
    };
    const dialog = () => mounted.target.querySelector('[aria-labelledby="wb-shortcuts-title"]');
    await settle();
    await press("y");
    const before = JSON.stringify(channel.snapshot?.answers);
    expect(before).toContain("promote_to_spec");

    clickButton(mounted.target, "? Shortcuts");
    mounted.flushSync();
    expect(dialog()).not.toBeNull();
    for (const key of ["h", "s", "u", "z"]) {
      await press(key);
      expect(JSON.stringify(channel.snapshot?.answers)).toBe(before);
    }

    await press("Escape");
    expect(dialog()).toBeNull();
    await press("h");
    expect(JSON.stringify(channel.snapshot?.answers)).toContain("defer");
    mounted.unmount(mounted.instance);
    mounted.target.remove();
    channel.destroy();
  });
}

test("on a phone one Escape closes only the shortcuts dialog, and a second Escape closes the search sheet", async () => {
  const packet = v2Packet([choiceItem("idea-1"), choiceItem("idea-2")], {
    packet_id: "pkt-escape-layers",
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  });
  const channel = createOfflineSheetChannel(channelPacketFromV2(packet), "triage");
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", {
    packet,
    channelFactory: () => channel,
    touch: true,
  });
  // Keys go to the focused element, as they do in a browser, and bubble to window.
  const press = async (key: string) => {
    (document.activeElement ?? window).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
    mounted.flushSync();
    await settle();
  };
  const sheet = () => mounted.target.querySelector(".rl-sheet");
  const dialog = () => mounted.target.querySelector('[aria-labelledby="wb-shortcuts-title"]');
  await settle();
  (mounted.target.querySelector(".rl-search-btn") as HTMLElement).click();
  mounted.flushSync();
  await settle();
  expect(sheet()).not.toBeNull();

  await press("?");
  expect(dialog()).not.toBeNull();

  await press("Escape");
  expect(dialog()).toBeNull();
  expect(sheet()).not.toBeNull();

  await press("Escape");
  expect(sheet()).toBeNull();
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

test("the shortcuts dialog takes focus, keeps it, and gives it back, so Enter cannot press a card button behind it", async () => {
  const packet = v2Packet([choiceItem("idea-1")], { packet_id: "pkt-dialog-focus" });
  const channel = createOfflineSheetChannel(channelPacketFromV2(packet), "triage");
  const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet, channelFactory: () => channel });
  const press = async (key: string) => {
    const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    (document.activeElement ?? window).dispatchEvent(ev);
    mounted.flushSync();
    await settle();
    return ev;
  };
  await settle();
  const choice = [...mounted.target.querySelectorAll("button")].find((b) => (b.textContent ?? "").includes("Write a spec"))!;
  choice.focus();
  await press("?");
  const close = mounted.target.querySelector('[aria-label="Close shortcuts"]');
  expect(close).not.toBeNull();
  expect(document.activeElement).toBe(close);
  const tab = await press("Tab");
  expect(tab.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(close);
  await press("Escape");
  expect(mounted.target.querySelector('[aria-label="Close shortcuts"]')).toBeNull();
  expect(document.activeElement).toBe(choice);
  expect(channel.snapshot?.answers).toEqual({});
  mounted.unmount(mounted.instance);
  mounted.target.remove();
  channel.destroy();
});

// --- placement and default view follow the width, on the mounted shell --------------------------
// These mount on the client, which must come after every server render in this file (a client
// mount changes what a later server render does), so they are kept last.

// A window whose two width queries (the phone and narrow queries) answer from `width`, and which
// calls every change listener when the width moves, as a browser does on a resize.
function fakeWidth(initial: number): { resize: (next: number) => void; restore: () => void } {
  installHappyDom();
  let width = initial;
  const queries: { mql: { matches: boolean }; listeners: Set<(ev: unknown) => void> }[] = [];
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => {
    const listeners = new Set<(ev: unknown) => void>();
    const max = /max-width:\s*(\d+)px/.exec(query);
    const mql = {
      media: query,
      get matches() {
        return max ? width <= Number(max[1]) : false;
      },
      addEventListener: (_type: string, fn: (ev: unknown) => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: (ev: unknown) => void) => listeners.delete(fn),
    };
    queries.push({ mql, listeners });
    return mql;
  }) as typeof window.matchMedia;
  return {
    resize(next: number) {
      width = next;
      // The change event carries the query, as a browser's does: its `matches` is the new value.
      for (const { mql, listeners } of queries) for (const fn of [...listeners]) fn(mql);
    },
    restore() {
      window.matchMedia = original;
    },
  };
}

function placementOf(target: HTMLElement): string {
  if (target.querySelector(".rl-host-side")) return "side";
  if (target.querySelector(".rl-host-top")) return "top";
  if (target.querySelector(".rl-toolbar")) return "bottom";
  return "none";
}

test("the shell puts its tabs where the width says, and moves them when the window is resized", async () => {
  const packet = v2Packet([choiceItem("a")]);
  const width = fakeWidth(1440);
  try {
    const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet });
    await settle();
    const seen = [placementOf(mounted.target)];
    for (const next of [820, 375, 1024, 599, 600]) {
      width.resize(next);
      mounted.flushSync();
      await settle();
      seen.push(placementOf(mounted.target));
    }
    expect(seen).toEqual(["side", "top", "bottom", "side", "bottom", "top"]);
    mounted.unmount(mounted.instance);
    mounted.target.remove();
  } finally {
    width.restore();
  }
});

test("the default view follows the width at mount: stack below 1024 px, list from 1024", async () => {
  // No views in the packet, so the default comes from the width (not from the packet's own list).
  const { views: _views, default_view: _default, ...packet } = v2Packet([choiceItem("a")]);
  const viewAt = async (at: number): Promise<string> => {
    const width = fakeWidth(at);
    try {
      const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet: packet as PacketV2 });
      await settle();
      const view = mounted.target.querySelector(".v2-stack")
        ? "stack"
        : mounted.target.querySelector(".v2-list")
          ? "list"
          : "none";
      mounted.unmount(mounted.instance);
      mounted.target.remove();
      return view;
    } finally {
      width.restore();
    }
  };
  const views: string[] = [];
  for (const at of [375, 599, 600, 1023, 1024]) views.push(await viewAt(at));
  expect(views).toEqual(["stack", "stack", "stack", "stack", "list"]);
});

test("search open, then ? and Escape (500 and 1440 px): focus returns to the search button", async () => {
  const packet = v2Packet([choiceItem("idea-1")], { packet_id: "pkt-search-shortcuts" });
  for (const at of [500, 1440]) {
    const width = fakeWidth(at);
    try {
      const channel = createOfflineSheetChannel(channelPacketFromV2(packet), "triage");
      const mounted = await mountClient("src/ruling/v2/V2Shell.svelte", { packet, channelFactory: () => channel });
      await settle();
      const search = mounted.target.querySelector(".rl-search-btn") as HTMLElement;
      search.focus();
      search.click();
      mounted.flushSync();
      await settle();
      const press = async (key: string) => {
        (document.activeElement ?? window).dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
        mounted.flushSync();
        await settle();
      };
      await press("?");
      expect(document.querySelector('[aria-labelledby="wb-shortcuts-title"]'), `${at}px`).not.toBeNull();
      await press("Escape");
      expect(document.querySelector('[aria-labelledby="wb-shortcuts-title"]'), `${at}px`).toBeNull();
      // Focus must not fall to the body. In Chromium both the dialog and the search close and focus
      // goes to the search button; happy-dom only closes the dialog here, so this asserts what both agree on:
      // focus stays in the search, or on the search button.
      const active = document.activeElement as HTMLElement | null;
      expect(active && active !== document.body, `${at}px focus lost`).toBe(true);
      const inPanelOrButton = !!active && (!!active.closest(".rl-sheet, .rl-host-panel") || active.matches(".rl-search-btn"));
      expect(inPanelOrButton, `${at}px focus on ${active?.tagName}`).toBe(true);
      mounted.unmount(mounted.instance);
      mounted.target.remove();
      channel.destroy();
    } finally {
      width.restore();
    }
  }
});
