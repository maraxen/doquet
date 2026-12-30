import { expect, test } from "bun:test";
import {
  createArtifactRulingChannel,
  createOfflineSheetChannel,
  RULINGS_COLLECTION,
  type ArtifactRulingQuerySnapshot,
  type ClaudeRulingHost,
} from "../src/ruling/ArtifactRulingChannel";
import {
  createLocalRulingChannel,
  extractTokenFromHash,
  stripTokenFromUrl,
  type LocalEventSource,
} from "../src/ruling/LocalRulingChannel";
import { BlindIsolationError, getBlindAnswerStatus } from "../src/ruling/blind-filter";
import { readEmbeddedPacket } from "../src/ruling/channel-factory";
import { canDownloadLabels } from "../src/ruling/labels-download";
import type { RulingPacket } from "../src/ruling/types";
import { CATALOG_ID } from "../src/ruling/v2/catalog";
import type { PacketV2 } from "../src/ruling/v2/types";
import { loadReply, OLD_PACKET_REFUSAL } from "../src/ruling/v2/load";

function blindSnapshot(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const packet = makePacket("blind");
  return {
    packet_v: 2,
    packet_id: packet.packet_id,
    epistemic_mode: "blind",
    read_only: false,
    total_open_count: 1,
    remaining_count: 0,
    items: packet.items,
    revs: {},
    answers: {},
    packet,
    ...extra,
  };
}

function makePacket(mode: "blind" | "triage" = "blind"): RulingPacket {
  const packet: PacketV2 & {
    client_id?: string;
    items: Array<PacketV2["items"][number] & { client_id: string }>;
    answers?: RulingPacket["answers"];
  } = {
    schema: "doquet/2",
    epistemic_mode: mode,
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    packet_id: "pkt-chan-1",
    created_at: "2026-12-03T00:00:00Z",
    origin: {
      host: "local",
      store_kind: "rubric_store",
      store_path: "/tmp/store",
      session_id: "s1",
      task_id: "t1",
    },
    items: [
      {
        item_id: "blind_1111222233334444",
        client_id: "blind_1111222233334444",
        inputs_sha256: "a".repeat(64),
        ruling: { kind: "tags", tags: ["claim_scope"], severities: ["clear", "mild"] },
        data: {
          item: {
            title: "Sample sentence.",
            text: "Sample sentence.",
            context: "Deck: d. Surface: slide_text.",
          },
        },
        card: [
          {
            id: "root",
            component: "Card",
            title: { "@path": "/item/title" },
            children: ["text", "context", "tags"],
          },
          { id: "text", component: "Text", text: { "@path": "/item/text" } },
          { id: "context", component: "Text", text: { "@path": "/item/context" } },
          { id: "tags", component: "TagVerdicts" },
        ],
      },
    ],
  };
  return packet as unknown as RulingPacket;
}

test("LocalRulingChannel extracts #mrx_token, clears URL fragment via replaceState, exchanges session, and opens EventSource", async () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  let replacedUrl: string | null | undefined;
  let storedToken = "";
  let openedEsUrl = "";
  const esListeners = new Map<string, Array<(ev: { data: string }) => void>>();

  class FakeEs implements LocalEventSource {
    onerror: ((ev: unknown) => void) | null = null;
    constructor(url: string) {
      openedEsUrl = url;
    }
    addEventListener(type: string, listener: (ev: { data: string }) => void) {
      const list = esListeners.get(type) ?? [];
      list.push(listener);
      esListeners.set(type, list);
    }
    close() {}
  }

  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, method, headers });
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), {
        status: 200,
      });
    }
    if (url.endsWith("/packet")) {
      return new Response(
        JSON.stringify(blindSnapshot()),
        { status: 200 },
      );
    }
    if (url.endsWith("/rule")) {
      return new Response(
        JSON.stringify({ ok: true, ruling_id: "r1", new_rev: 1, still_open_count: 0 }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const loc = { origin: "http://127.0.0.1:4123", pathname: "/", search: "", hash: "#mrx_token=tok_secret_99" };
  expect(extractTokenFromHash(loc.hash)).toBe("tok_secret_99");
  expect(stripTokenFromUrl({ pathname: "/", search: "?x=1", hash: "#mrx_token=abc" })).toBe("abc");

  const ch = createLocalRulingChannel({
    expectedMode: "blind",
    fetchImpl: fakeFetch,
    EventSourceImpl: FakeEs,
    locationObj: loc,
    historyObj: {
      replaceState(_d, _u, url) {
        replacedUrl = url;
      },
    },
    storageObj: {
      getItem: () => storedToken || null,
      setItem: (_k, v) => {
        storedToken = v;
      },
    },
  });

  await new Promise((r) => setTimeout(r, 20));
  expect(replacedUrl).toBe("/");
  expect(storedToken).toBe("tok_secret_99");
  expect(calls[0]?.url).toBe("/api/workbench/session");
  expect(calls[0]?.headers["X-MRX-Workbench-Token"]).toBe("tok_secret_99");
  expect(calls[1]?.url).toBe("/api/workbench/packet");
  expect(openedEsUrl).toBe("/api/workbench/events");
  expect(ch.status).toBe("live");
  expect(ch.canRule).toBe(true);

  // Batch & editorLink forbidden in blind mode
  const batchRes = await ch.submitBatch!({
    action: "promote_relayed",
    client_ids: ["x"],
    packet_id: "pkt-chan-1",
  });
  expect(batchRes.ok).toBe(false);
  expect(batchRes.reason).toBe("epistemic_mode_mismatch");

  const linkRes = await ch.getEditorLink!("blind_1111222233334444");
  expect(linkRes.available).toBe(false);
  expect(linkRes.reason).toBe("epistemic_mode_mismatch");

  const ruleRes = await ch.submitRule({
    client_id: "blind_1111222233334444",
    packet_id: "pkt-chan-1",
    inputs_sha256: "a".repeat(64),
    expected_rev: 0,
    answer: { tags: {} },
  });
  expect(ruleRes.ok).toBe(true);
  expect(ruleRes.new_rev).toBe(1);
  // M7: total_open_count stays fixed to packet size while still_open_count reflects remaining open items
  expect(ch.snapshot?.total_open_count).toBe(1);
  expect(ch.snapshot?.still_open_count).toBe(0);
  ch.destroy();
});

test("M4: LocalRulingChannel locks readOnly and preserves auth error on 401/403 from /session even if /packet has read_only=false", async () => {
  let esOpened = false;
  class FakeEs implements LocalEventSource {
    onerror: ((ev: unknown) => void) | null = null;
    constructor() {
      esOpened = true;
    }
    addEventListener() {}
    close() {}
  }

  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(
        JSON.stringify({ ok: false, reason: "invalid_token", error: "bad capability token" }),
        { status: 401 },
      );
    }
    if (url.endsWith("/packet")) {
      return new Response(
        JSON.stringify(blindSnapshot()),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const ch = createLocalRulingChannel({
    expectedMode: "blind",
    fetchImpl: fakeFetch,
    EventSourceImpl: FakeEs,
    locationObj: { origin: "http://127.0.0.1:4123", pathname: "/", search: "", hash: "#mrx_token=bad" },
  });

  await new Promise((r) => setTimeout(r, 25));
  expect(ch.status).toBe("read-only");
  expect(ch.readOnly).toBe(true);
  expect(ch.canRule).toBe(false);
  expect(ch.accessNote).toContain("invalid_token");
  expect(ch.lastError).toContain("bad capability token");
  expect(esOpened).toBe(false);
  ch.destroy();
});

test("LocalRulingChannel fails closed on epistemic_mode_mismatch", async () => {
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "triage", read_only: false }), {
        status: 200,
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const ch = createLocalRulingChannel({
    expectedMode: "blind",
    fetchImpl: fakeFetch,
    locationObj: { origin: "http://127.0.0.1:4123", pathname: "/", search: "", hash: "#mrx_token=t1" },
  });

  await new Promise((r) => setTimeout(r, 20));
  expect(ch.status).toBe("error");
  expect(ch.canRule).toBe(false);
  expect(ch.lastError).toContain("epistemic_mode_mismatch");
  ch.destroy();
});

test("ArtifactRulingChannel enforces owner check, writes hashed cisternal_rulings doc, and syncs snapshots", async () => {
  const savedDocs = new Map<string, Record<string, unknown>>();
  let snapCb: ((snap: ArtifactRulingQuerySnapshot) => void) | undefined;
  let isOwnerFlag = false;

  const claude: ClaudeRulingHost = {
    async use(cap: string) {
      if (cap === "db") {
        return {
          collection(name: string) {
            expect(name).toBe(RULINGS_COLLECTION);
            return {
              onSnapshot(onNext) {
                snapCb = onNext;
                onNext({ docs: [], metadata: { fromCache: false } });
                return () => {};
              },
            };
          },
          doc(path: string) {
            return {
              async set(data: Record<string, unknown>) {
                savedDocs.set(path, data);
              },
            };
          },
        };
      }
      if (cap === "user") {
        return {
          isOwner: async () => isOwnerFlag,
          id: async () => "viewer-owner-1",
        };
      }
      return null;
    },
  };

  // Non-owner -> locked read-only
  const readOnlyCh = createArtifactRulingChannel(claude, makePacket("blind"));
  await new Promise((r) => setTimeout(r, 20));
  expect(readOnlyCh.readOnly).toBe(true);
  expect(readOnlyCh.canRule).toBe(false);
  const denied = await readOnlyCh.submitRule({
    client_id: "blind_1111222233334444",
    packet_id: "pkt-chan-1",
    inputs_sha256: "a".repeat(64),
    expected_rev: 0,
    answer: { tags: {} },
  });
  expect(denied.ok).toBe(false);
  expect(savedDocs.size).toBe(0);
  readOnlyCh.destroy();

  // Owner -> allowed
  isOwnerFlag = true;
  const ownerCh = createArtifactRulingChannel(claude, makePacket("blind"), {
    now: () => "2026-12-03T12:00:00Z",
  });
  await new Promise((r) => setTimeout(r, 20));
  expect(ownerCh.canRule).toBe(true);
  const okRes = await ownerCh.submitRule({
    client_id: "blind_1111222233334444",
    packet_id: "pkt-chan-1",
    inputs_sha256: "a".repeat(64),
    expected_rev: 0,
    answer: { tags: { claim_scope: "clear" } },
    rewrite: "Scoped sentence.",
  });
  expect(okRes.ok).toBe(true);
  expect(okRes.new_rev).toBe(1);
  expect(savedDocs.size).toBe(1);
  const stored = [...savedDocs.values()][0]!;
  expect(stored.client_id).toBe("blind_1111222233334444");
  expect(stored.viewer_id).toBe("viewer-owner-1");
  expect(stored.epistemic_mode).toBe("blind");
  expect(stored.rev).toBe(1);

  // Incoming snapshot update populates answers
  snapCb?.({
    docs: [{ id: "d1", data: () => stored }],
    metadata: { fromCache: false },
  });
  expect(ownerCh.snapshot?.revs["blind_1111222233334444"]).toBe(1);
  ownerCh.destroy();
});

test("createOfflineSheetChannel tracks local answers cleanly", async () => {
  const ch = createOfflineSheetChannel(makePacket("blind"), "blind");
  expect(ch.status).toBe("offline");
  expect(ch.canRule).toBe(true);
  const res = await ch.submitRule({
    client_id: "blind_1111222233334444",
    packet_id: "pkt-chan-1",
    inputs_sha256: "a".repeat(64),
    expected_rev: 0,
    answer: { tags: {} },
  });
  expect(res.ok).toBe(true);
  expect(ch.snapshot?.revs["blind_1111222233334444"]).toBe(1);
  ch.destroy();
});

// ---- H2: artifact channel correctness -------------------------------------

const CID = "blind_1111222233334444";

interface FakeHost {
  claude: ClaudeRulingHost;
  saved: Map<string, Record<string, unknown>>;
  emit(snap: ArtifactRulingQuerySnapshot): void;
  subscribed(): number;
}

function makeHost(owner: boolean): FakeHost {
  const saved = new Map<string, Record<string, unknown>>();
  let cb: ((snap: ArtifactRulingQuerySnapshot) => void) | undefined;
  let subs = 0;
  const claude: ClaudeRulingHost = {
    async use(cap: string) {
      if (cap === "db") {
        return {
          collection() {
            return {
              onSnapshot(onNext) {
                subs += 1;
                cb = onNext;
                return () => {};
              },
            };
          },
          doc(path: string) {
            return {
              async set(data: Record<string, unknown>) {
                saved.set(path, data);
              },
            };
          },
        };
      }
      if (cap === "user") return { isOwner: async () => owner, id: async () => "viewer-1" };
      return null;
    },
  };
  return { claude, saved, emit: (s) => cb?.(s), subscribed: () => subs };
}

const tick = () => new Promise((r) => setTimeout(r, 20));
const sub = (over: Record<string, unknown> = {}) => ({
  client_id: CID,
  packet_id: "pkt-chan-1",
  inputs_sha256: "a".repeat(64),
  expected_rev: 0,
  answer: { tags: {} },
  ...over,
});

test("artifact doc id includes packet_id", async () => {
  const host = makeHost(true);
  const a = createArtifactRulingChannel(host.claude, makePacket("blind"));
  const pb = { ...makePacket("blind"), packet_id: "pkt-chan-2" };
  const b = createArtifactRulingChannel(host.claude, pb);
  await tick();
  host.emit({ docs: [], metadata: { fromCache: false } });
  await a.submitRule(sub());
  await b.submitRule(sub({ packet_id: "pkt-chan-2" }));
  expect(host.saved.size).toBe(2);
  for (const path of host.saved.keys()) expect(path).toMatch(/^cisternal_rulings\/[0-9a-f]{32}$/);
  a.destroy();
  b.destroy();
});

test("fromCache snapshot does not wipe embedded answers", async () => {
  const host = makeHost(true);
  const pkt = makePacket("blind");
  pkt.answers = { [CID]: { answer: { tags: {} }, rev: 2, epistemic_mode: "blind" } };
  const ch = createArtifactRulingChannel(host.claude, pkt);
  await tick();
  host.emit({ docs: [], metadata: { fromCache: true } });
  expect(ch.snapshot?.answers[CID]?.rev).toBe(2);
  expect(ch.status).toBe("connecting");
  host.emit({ docs: [], metadata: { fromCache: false } });
  expect(ch.snapshot?.answers[CID]?.rev).toBe(2);
  expect(ch.status).toBe("live");
  ch.destroy();
});

test("server snapshot merges by rev", async () => {
  const host = makeHost(true);
  const pkt = makePacket("blind");
  pkt.answers = { [CID]: { answer: { tags: { a: 1 } }, rev: 3, epistemic_mode: "blind" } };
  pkt.revs = { [CID]: 3 };
  const ch = createArtifactRulingChannel(host.claude, pkt);
  await tick();
  const rec = (rev: number, mark: string) => ({
    packet_id: "pkt-chan-1",
    client_id: CID,
    answer: { mark },
    rev,
  });
  host.emit({ docs: [{ id: "d", data: () => rec(2, "old") }], metadata: { fromCache: false } });
  expect(ch.snapshot?.answers[CID]?.answer).toEqual({ tags: { a: 1 } });
  expect(ch.snapshot?.revs[CID]).toBe(3);
  host.emit({ docs: [{ id: "d", data: () => rec(4, "new") }], metadata: { fromCache: false } });
  expect(ch.snapshot?.answers[CID]?.answer).toEqual({ mark: "new" });
  expect(ch.snapshot?.revs[CID]).toBe(4);
  ch.destroy();
});

test("skip round-trips as skipped", async () => {
  const host = makeHost(true);
  const ch = createArtifactRulingChannel(host.claude, makePacket("blind"));
  await tick();
  host.emit({ docs: [], metadata: { fromCache: false } });
  const r = await ch.submitRule(sub({ answer: { skipped: true } }));
  expect(r.ok).toBe(true);
  const stored = [...host.saved.values()][0]!;
  expect(stored.skipped).toBe(true);
  host.emit({ docs: [{ id: "d", data: () => stored }], metadata: { fromCache: false } });
  const item = (ch.snapshot!.items[0]) as never;
  expect(getBlindAnswerStatus(item, ch.snapshot!.answers, new Set())).toBe("skipped");
  ch.destroy();
});

test("non-owner does not subscribe", async () => {
  const host = makeHost(false);
  const ch = createArtifactRulingChannel(host.claude, makePacket("blind"), {
    connectTimeoutMs: 60_000,
  });
  await tick();
  expect(host.subscribed()).toBe(0);
  expect(ch.status).toBe("read-only");
  expect(ch.canRule).toBe(false);
  expect(ch.snapshot?.items.length).toBe(1);
  ch.destroy();
});

test("offline refuses read_only and stale rev", async () => {
  const ro = createOfflineSheetChannel({ ...makePacket("blind"), read_only: true }, "blind");
  const denied = await ro.submitRule(sub());
  expect(denied.ok).toBe(false);
  expect(denied.reason).toBe("read_only");
  ro.destroy();

  const ch = createOfflineSheetChannel(makePacket("blind"), "blind");
  expect((await ch.submitRule(sub())).ok).toBe(true);
  const stale = await ch.submitRule(sub({ expected_rev: 0 }));
  expect(stale.ok).toBe(false);
  expect(stale.reason).toBe("rev_conflict");
  expect((await ch.submitRule(sub({ expected_rev: 1 }))).new_rev).toBe(2);
  ch.destroy();
});

test("offline answers survive channel re-creation", async () => {
  const store = new Map<string, string>();
  const g = globalThis as { sessionStorage?: unknown };
  const prev = g.sessionStorage;
  g.sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  try {
    const a = createOfflineSheetChannel(makePacket("blind"), "blind");
    await a.submitRule(sub());
    a.destroy();
    expect([...store.keys()]).toEqual(["doquet:offline:pkt-chan-1"]);
    const b = createOfflineSheetChannel(makePacket("blind"), "blind");
    expect(b.snapshot?.revs[CID]).toBe(1);
    expect(b.snapshot?.answers[CID]).toBeDefined();
    b.destroy();
    store.set("doquet:offline:pkt-chan-1", "not json{");
    const c = createOfflineSheetChannel(makePacket("blind"), "blind");
    expect(c.snapshot?.revs[CID]).toBeUndefined();
    c.destroy();
    g.sessionStorage = {
      getItem() { throw new Error("denied"); },
      setItem() { throw new Error("denied"); },
    };
    const d = createOfflineSheetChannel(makePacket("blind"), "blind");
    expect((await d.submitRule(sub())).ok).toBe(true);
    d.destroy();
  } finally {
    g.sessionStorage = prev;
  }
});

test("two tabs same packet: conflict surfaced, server answer shown, next rev = server+1", async () => {
  const host = makeHost(true);
  const ch = createArtifactRulingChannel(host.claude, makePacket("blind"), {
    now: () => "2026-12-15T10:00:00Z",
  });
  await tick();
  host.emit({ docs: [], metadata: { fromCache: false } });
  expect((await ch.submitRule(sub({ answer: { mine: 1 } }))).new_rev).toBe(1);
  const own = [...host.saved.values()][0]!;
  // Echo of our own write: no conflict.
  host.emit({ docs: [{ id: "d", data: () => own }], metadata: { fromCache: false } });
  expect(ch.conflicts?.size).toBe(0);
  expect(ch.lastError).toBeNull();
  // Other tab overwrote the same doc at the same rev.
  const theirs = { ...own, answer: { theirs: 1 }, ruled_at: "2026-12-15T10:00:05Z" };
  host.emit({ docs: [{ id: "d", data: () => theirs }], metadata: { fromCache: false } });
  expect(ch.conflicts?.has(CID)).toBe(true);
  expect(ch.lastError).toBe("Another tab changed 1 item(s); showing the latest.");
  expect(ch.snapshot?.answers[CID]?.answer).toEqual({ theirs: 1 });
  expect(ch.snapshot?.revs[CID]).toBe(1);
  const next = await ch.submitRule(sub({ expected_rev: 1, answer: { mine: 2 } }));
  expect(next.new_rev).toBe(2);
  expect(ch.conflicts?.size).toBe(0);
  expect(ch.lastError).toBeNull();
  ch.destroy();
});

test("legacy id doc and new doc at equal rev resolve by ruled_at regardless of order", async () => {
  const mk = (mark: string, at: string) => ({
    packet_id: "pkt-chan-1",
    client_id: CID,
    answer: { mark },
    rev: 1,
    ruled_at: at,
  });
  const older = mk("legacy", "2026-12-01T00:00:00Z");
  const newer = mk("new", "2026-12-02T00:00:00Z");
  for (const order of [[older, newer], [newer, older]]) {
    const host = makeHost(true);
    const ch = createArtifactRulingChannel(host.claude, makePacket("blind"));
    await tick();
    host.emit({
      docs: order.map((r, i) => ({ id: `d${i}`, data: () => r })),
      metadata: { fromCache: false },
    });
    expect(ch.snapshot?.answers[CID]?.answer).toEqual({ mark: "new" });
    ch.destroy();
  }
});

test("restore drops entry with wrong epistemic_mode", async () => {
  const store = new Map<string, string>();
  const g = globalThis as { sessionStorage?: unknown };
  const prev = g.sessionStorage;
  g.sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  try {
    const entry = (mode: string) => ({
      answer: { x: 1 },
      rewrite: null,
      rev: 1,
      epistemic_mode: mode,
    });
    store.set(
      "doquet:offline:pkt-chan-1",
      JSON.stringify({ answers: { [CID]: entry("triage") }, revs: { [CID]: 1 } }),
    );
    const bad = createOfflineSheetChannel(makePacket("blind"), "blind");
    expect(bad.snapshot?.answers[CID]).toBeUndefined();
    bad.destroy();
    store.set(
      "doquet:offline:pkt-chan-1",
      JSON.stringify({ answers: { [CID]: entry("blind") }, revs: { [CID]: 1 } }),
    );
    const good = createOfflineSheetChannel(makePacket("blind"), "blind");
    expect(good.snapshot?.answers[CID]?.rev).toBe(1);
    good.destroy();
  } finally {
    g.sessionStorage = prev;
  }
});

function docWith(text: string | null): Document {
  return {
    getElementById: (id: string) =>
      id === "mrx-ruling-packet" && text !== null ? { textContent: text } : null,
  } as unknown as Document;
}

test("H3: readEmbeddedPacket returns a discriminated result", () => {
  expect(readEmbeddedPacket(docWith(null))).toEqual({ kind: "none" });
  expect(readEmbeddedPacket(docWith("   "))).toEqual({ kind: "none" });
  expect(readEmbeddedPacket(docWith(JSON.stringify({ shell_mode: "runtime", items: [] })))).toEqual({
    kind: "runtime",
  });
  const packet = makePacket("blind");
  expect(readEmbeddedPacket(docWith(JSON.stringify(packet)))).toEqual({ kind: "packet", packet });
  const bad = readEmbeddedPacket(docWith('{"packet_id": "x", "items": ['));
  expect(bad.kind).toBe("invalid");
  if (bad.kind === "invalid") expect(bad.error.length).toBeGreaterThan(0);
  expect(readEmbeddedPacket(docWith("null")).kind).toBe("invalid");
  expect(readEmbeddedPacket(docWith("[1]")).kind).toBe("invalid");
});

test("M-2: artifact snapshot ignores a record whose epistemic_mode differs from the channel", async () => {
  const host = makeHost(true);
  const ch = createArtifactRulingChannel(host.claude, makePacket("blind"));
  await tick();
  const rec = (mode: string) => ({
    packet_id: "pkt-chan-1",
    client_id: CID,
    answer: { tags: {} },
    rev: 1,
    epistemic_mode: mode,
  });
  host.emit({ docs: [{ id: "d", data: () => rec("triage") }], metadata: { fromCache: false } });
  expect(ch.snapshot?.answers[CID]).toBeUndefined();
  host.emit({ docs: [{ id: "d", data: () => rec("blind") }], metadata: { fromCache: false } });
  expect(ch.snapshot?.answers[CID]?.rev).toBe(1);
  ch.destroy();
});

test("M-4: local channel stores skipped on the saved entry", async () => {
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session"))
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), { status: 200 });
    if (url.endsWith("/packet"))
      return new Response(
        JSON.stringify(blindSnapshot()),
        { status: 200 },
      );
    if (url.endsWith("/rule"))
      return new Response(JSON.stringify({ ok: true, ruling_id: "r1", new_rev: 1, still_open_count: 0 }), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  class FakeEs implements LocalEventSource {
    onerror: ((ev: unknown) => void) | null = null;
    addEventListener() {}
    close() {}
  }
  const ch = createLocalRulingChannel({
    expectedMode: "blind",
    fetchImpl: fakeFetch,
    EventSourceImpl: FakeEs,
    locationObj: { origin: "http://127.0.0.1:4123", pathname: "/", search: "", hash: "#mrx_token=t" },
    historyObj: { replaceState() {} },
    storageObj: { getItem: () => null, setItem() {} },
  });
  await new Promise((r) => setTimeout(r, 20));
  const cid = "blind_1111222233334444";
  const r = await ch.submitRule({
    client_id: cid,
    packet_id: "pkt-chan-1",
    inputs_sha256: "a".repeat(64),
    expected_rev: 0,
    answer: { skipped: true },
  });
  expect(r.ok).toBe(true);
  expect(ch.snapshot?.answers[cid]?.skipped).toBe(true);
  expect(ch.snapshot?.answers[cid]?.ruling_id).toBe("r1");
});

// ---- I3: the local blind snapshot keeps the packet title -----------------------------

function localTitleChannel(packetExtra: Record<string, unknown>) {
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session"))
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), { status: 200 });
    if (url.endsWith("/packet"))
      return new Response(JSON.stringify(blindSnapshot(packetExtra)), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  class FakeEs implements LocalEventSource {
    onerror: ((ev: unknown) => void) | null = null;
    addEventListener() {}
    close() {}
  }
  return createLocalRulingChannel({
    expectedMode: "blind",
    fetchImpl: fakeFetch,
    EventSourceImpl: FakeEs,
    locationObj: { origin: "http://127.0.0.1:4123", pathname: "/", search: "", hash: "#mrx_token=t" },
    historyObj: { replaceState() {} },
    storageObj: { getItem: () => null, setItem() {} },
  });
}

test("I3: LocalRulingChannel passes the packet title through on a blind snapshot", async () => {
  const ch = localTitleChannel({ packet: { ...makePacket("blind"), title: "My title" } });
  await new Promise((r) => setTimeout(r, 20));
  expect(ch.snapshot?.packet?.title).toBe("My title");
  ch.destroy();
});

test("I3: a blind snapshot without a title gets no title key", async () => {
  const ch = localTitleChannel({ packet: makePacket("blind") });
  await new Promise((r) => setTimeout(r, 20));
  expect(ch.snapshot?.packet).toBeDefined();
  expect("title" in (ch.snapshot?.packet ?? {})).toBe(false);
  ch.destroy();
});

// ---- A4: the labels download is offered on the offline sheet only ---------

test("A4: canDownloadLabels is true only for offline status with a downloadLabels method", () => {
  const withMethod = { downloadLabels: () => {} };
  expect(canDownloadLabels("offline", withMethod)).toBe(true);
  for (const status of ["live", "connecting", "unreachable", "read-only", "error"] as const) {
    expect(canDownloadLabels(status, withMethod)).toBe(false);
  }
  expect(canDownloadLabels("offline", {})).toBe(false);
  expect(canDownloadLabels("offline", null)).toBe(false);
  expect(canDownloadLabels("offline", undefined)).toBe(false);
});

test("A4: the real offline channel offers the download; the Artifact channel has no downloadLabels", () => {
  const offline = createOfflineSheetChannel(makePacket("blind"), "blind");
  expect(canDownloadLabels(offline.status, offline)).toBe(true);
  offline.destroy();

  const claude = { use: async () => null } as unknown as ClaudeRulingHost;
  const artifact = createArtifactRulingChannel(claude, makePacket("blind"));
  expect(artifact.downloadLabels).toBeUndefined();
  expect(canDownloadLabels(artifact.status, artifact)).toBe(false);
  artifact.destroy();
});

test("H2: a blind v1 snapshot with a reviewer quote in answers is accepted", async () => {
  const packet = makePacket("blind");
  packet.answers = {
    [packet.items[0]!.client_id!]: {
      answer: { action: "ack", quote: "verbatim reviewer quote" },
      rev: 1,
    },
  };
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), {
        status: 200,
      });
    }
    if (url.endsWith("/packet")) {
      return new Response(
        JSON.stringify({
          packet_v: 2,
          packet_id: packet.packet_id,
          epistemic_mode: "blind",
          read_only: false,
          total_open_count: 1,
          remaining_count: 0,
          items: packet.items,
          revs: { [packet.items[0]!.client_id!]: 1 },
          answers: packet.answers,
          packet,
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  class FakeEs implements LocalEventSource {
    onerror: ((ev: unknown) => void) | null = null;
    addEventListener() {}
    close() {}
  }
  const ch = createLocalRulingChannel({
    expectedMode: "blind",
    initialPacket: packet,
    fetchImpl: fakeFetch,
    EventSourceImpl: FakeEs,
    locationObj: {
      origin: "http://127.0.0.1:9",
      pathname: "/",
      search: "",
      hash: "#mrx_token=tok",
    },
    historyObj: { replaceState() {} },
    storageObj: { getItem: () => null, setItem() {} },
  });
  const start = performance.now();
  while (ch.status !== "live" && ch.status !== "error" && performance.now() - start < 500) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(ch.status).toBe("live");
  expect(ch.snapshot?.answers[packet.items[0]!.client_id!]?.answer).toEqual({
    action: "ack",
    quote: "verbatim reviewer quote",
  });
  ch.destroy();
});

test("H3: blind v2 paging keeps the v2 card tree, facets and text", async () => {
  const v2 = {
    schema: "doquet/2",
    epistemic_mode: "blind",
    catalog: "https://github.com/maraxen/doquet/catalogs/ruling/v1",
    a2ui_version: "1.0",
    packet_id: "pkt-v2-page",
    items: [
      {
        item_id: "item-1",
        inputs_sha256: "abc123",
        facets: { deck: "alpha", surface: "prose", adapter: "plain", feature: "tone" },
        ruling: {
          kind: "choice",
          choices: [
            { value: "promote", label: "Promote" },
            { value: "defer", label: "Defer" },
          ],
        },
        data: { item: { title: "Paged card", text: "Keep this text" } },
        card: [
          { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["body"] },
          { id: "body", component: "Text", text: { "@path": "/item/text" } },
        ],
      },
    ],
  };
  const dummyItems = [
    {
      item_id: "item-1",
      client_id: "item-1",
      feature: "",
      adapter: "",
      inputs_sha256: "abc123",
      answer: { kind: "preview" as const },
      show: {},
    },
  ];
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), {
        status: 200,
      });
    }
    if (url.endsWith("/packet") || url.endsWith("/next-page")) {
      return new Response(
        JSON.stringify({
          packet_v: 2,
          packet_id: v2.packet_id,
          epistemic_mode: "blind",
          read_only: false,
          total_open_count: 1,
          remaining_count: 0,
          items: dummyItems,
          revs: {},
          answers: {},
          packet: v2,
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  class FakeEs implements LocalEventSource {
    onerror: ((ev: unknown) => void) | null = null;
    addEventListener() {}
    close() {}
  }
  const ch = createLocalRulingChannel({
    expectedMode: "blind",
    fetchImpl: fakeFetch,
    EventSourceImpl: FakeEs,
    locationObj: {
      origin: "http://127.0.0.1:9",
      pathname: "/",
      search: "",
      hash: "#mrx_token=tok",
    },
    historyObj: { replaceState() {} },
    storageObj: { getItem: () => null, setItem() {} },
  });
  const start = performance.now();
  while (ch.status !== "live" && ch.status !== "error" && performance.now() - start < 500) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(ch.status).toBe("live");
  expect(await ch.nextPage?.()).toBe(true);
  const snapPacket = ch.snapshot?.packet as { schema?: string; items?: Array<Record<string, unknown>> };
  expect(snapPacket?.schema).toBe("doquet/2");
  expect(snapPacket?.items?.[0]?.card).toEqual(v2.items[0]!.card);
  expect(snapPacket?.items?.[0]?.facets).toEqual(v2.items[0]!.facets);
  expect((snapPacket?.items?.[0]?.data as { item?: { text?: string } })?.item?.text).toBe("Keep this text");
  ch.destroy();
});

test("L4: offline restore drops answers for unknown item ids and mismatched inputs_sha256", async () => {
  const store = new Map<string, string>();
  const g = globalThis as { sessionStorage?: unknown };
  const prev = g.sessionStorage;
  g.sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  try {
    const packetA = makePacket("blind");
    const a = createOfflineSheetChannel(packetA, "blind");
    await a.submitRule({
      client_id: packetA.items[0]!.client_id!,
      packet_id: packetA.packet_id,
      inputs_sha256: packetA.items[0]!.inputs_sha256,
      expected_rev: 0,
      answer: { value: "promote" },
      rewrite: null,
    });
    a.destroy();
    expect([...store.keys()]).toEqual(["doquet:offline:pkt-chan-1"]);

    const packetB = makePacket("blind");
    packetB.items = [
      {
        ...packetB.items[0]!,
        client_id: "other-item",
        inputs_sha256: "b".repeat(64),
      },
    ];
    const b = createOfflineSheetChannel(packetB, "blind");
    expect(b.snapshot?.answers[packetA.items[0]!.client_id!]).toBeUndefined();
    expect(b.snapshot?.answers["other-item"]).toBeUndefined();
    b.destroy();

    const stored = JSON.parse(store.get("doquet:offline:pkt-chan-1") ?? "{}") as {
      answers: Record<string, Record<string, unknown>>;
      revs: Record<string, number>;
    };
    const cid = packetA.items[0]!.client_id!;
    stored.answers[cid] = { ...stored.answers[cid], inputs_sha256: "ffff" };
    store.set("doquet:offline:pkt-chan-1", JSON.stringify(stored));
    const c = createOfflineSheetChannel(packetA, "blind");
    expect(c.snapshot?.answers[cid]).toBeUndefined();
    c.destroy();
  } finally {
    g.sessionStorage = prev;
  }
});

test("A2-3: offline restore drops an answer when stored inputs_sha256 differs for the same packet_id and item_id", async () => {
  const store = new Map<string, string>();
  const g = globalThis as { sessionStorage?: unknown };
  const prev = g.sessionStorage;
  g.sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  try {
    const packetA = makePacket("blind");
    const cid = packetA.items[0]!.client_id!;
    const a = createOfflineSheetChannel(packetA, "blind");
    await a.submitRule({
      client_id: cid,
      packet_id: packetA.packet_id,
      inputs_sha256: packetA.items[0]!.inputs_sha256,
      expected_rev: 0,
      answer: { value: "promote" },
      rewrite: null,
    });
    a.destroy();

    const stored = JSON.parse(store.get("doquet:offline:pkt-chan-1") ?? "{}") as {
      answers: Record<string, unknown>;
      revs: Record<string, number>;
      inputs_sha256?: Record<string, string>;
    };
    expect(stored.inputs_sha256?.[cid]).toBe(packetA.items[0]!.inputs_sha256);
    expect(
      (stored.answers[cid] as Record<string, unknown> | undefined)?.inputs_sha256,
    ).toBeUndefined();

    const packetB = makePacket("blind");
    packetB.items = [
      {
        ...packetB.items[0]!,
        inputs_sha256: "b".repeat(64),
      },
    ];
    const b = createOfflineSheetChannel(packetB, "blind");
    expect(b.snapshot?.answers[cid]).toBeUndefined();
    b.destroy();

    store.set(
      "doquet:offline:pkt-chan-1",
      JSON.stringify({ answers: stored.answers, revs: stored.revs }),
    );
    const oldBlob = createOfflineSheetChannel(packetA, "blind");
    expect(oldBlob.snapshot?.answers[cid]?.answer).toEqual({ value: "promote" });
    oldBlob.destroy();
  } finally {
    g.sessionStorage = prev;
  }
});

test("A2-7: blind v2 snapshot keeps the page slice's items from a larger v2 packet", async () => {
  const makeItem = (id: string, title: string) => ({
    item_id: id,
    inputs_sha256: "abc123",
    facets: { deck: "alpha", surface: "prose", adapter: "plain", feature: "tone" },
    ruling: {
      kind: "choice",
      choices: [
        { value: "promote", label: "Promote" },
        { value: "defer", label: "Defer" },
      ],
    },
    data: { item: { title, text: `${title} text` } },
    card: [
      { id: "root", component: "Card", title: { "@path": "/item/title" }, children: ["body"] },
      { id: "body", component: "Text", text: { "@path": "/item/text" } },
    ],
  });
  const v2 = {
    schema: "doquet/2",
    epistemic_mode: "blind",
    catalog: "https://github.com/maraxen/doquet/catalogs/ruling/v1",
    a2ui_version: "1.0",
    packet_id: "pkt-v2-slice",
    items: [makeItem("item-1", "One"), makeItem("item-2", "Two"), makeItem("item-3", "Three")],
  };
  const dummyItems = [
    {
      item_id: "item-1",
      client_id: "item-1",
      feature: "",
      adapter: "",
      inputs_sha256: "abc123",
      answer: { kind: "preview" as const },
      show: {},
    },
    {
      item_id: "item-3",
      client_id: "item-3",
      feature: "",
      adapter: "",
      inputs_sha256: "abc123",
      answer: { kind: "preview" as const },
      show: {},
    },
  ];
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), {
        status: 200,
      });
    }
    if (url.endsWith("/packet") || url.endsWith("/next-page")) {
      return new Response(
        JSON.stringify({
          packet_v: 2,
          packet_id: v2.packet_id,
          epistemic_mode: "blind",
          read_only: false,
          total_open_count: 3,
          remaining_count: 1,
          items: dummyItems,
          revs: {},
          answers: {},
          packet: v2,
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  class FakeEs implements LocalEventSource {
    onerror: ((ev: unknown) => void) | null = null;
    addEventListener() {}
    close() {}
  }
  const ch = createLocalRulingChannel({
    expectedMode: "blind",
    fetchImpl: fakeFetch,
    EventSourceImpl: FakeEs,
    locationObj: {
      origin: "http://127.0.0.1:9",
      pathname: "/",
      search: "",
      hash: "#mrx_token=tok",
    },
    historyObj: { replaceState() {} },
    storageObj: { getItem: () => null, setItem() {} },
  });
  const start = performance.now();
  while (ch.status !== "live" && ch.status !== "error" && performance.now() - start < 500) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(ch.status).toBe("live");
  const snapItems = ch.snapshot?.items as Array<{ item_id?: string; client_id?: string }> | undefined;
  expect(snapItems?.map((item) => item.item_id ?? item.client_id)).toEqual(["item-1", "item-3"]);
  const snapPacket = ch.snapshot?.packet as {
    schema?: string;
    items?: Array<{ item_id?: string; card?: unknown; data?: { item?: { text?: string } } }>;
  };
  expect(snapPacket?.schema).toBe("doquet/2");
  expect(snapPacket?.items?.map((item) => item.item_id)).toEqual(["item-1", "item-3"]);
  expect(snapPacket?.items?.[0]?.card).toEqual(v2.items[0]!.card);
  expect(snapPacket?.items?.[1]?.data?.item?.text).toBe("Three text");
  ch.destroy();
});

const SECRET_ITEM_TEXT = "SECRET-BLIND-ITEM-TEXT";

function oldBlindPacket(): RulingPacket {
  return {
    schema_version: "ruling.v1",
    packet_id: "pkt-old-blind",
    created_at: "2026-12-18T00:00:00Z",
    epistemic_mode: "blind",
    origin: {
      host: "local",
      store_kind: "rubric_store",
      store_path: "",
      session_id: "s",
      task_id: "t",
    },
    items: [
      {
        item_id: "old-blind-1",
        client_id: "old-blind-1",
        feature: "ideas",
        adapter: "ideas.triage",
        inputs_sha256: "a".repeat(64),
        answer: { kind: "binary", positive: "yes", negative: "no" },
        show: { text: SECRET_ITEM_TEXT },
      },
    ],
  } as unknown as RulingPacket;
}

test("LocalRulingChannel throws BlindIsolationError for a blind snapshot with no embedded doquet/2 packet", () => {
  const packet = oldBlindPacket();
  expect(() =>
    createLocalRulingChannel({
      expectedMode: "blind",
      initialPacket: packet,
      fetchImpl: (async () => new Response("{}", { status: 404 })) as typeof fetch,
      EventSourceImpl: class {
        onerror = null;
        addEventListener() {}
        close() {}
      } as unknown as new () => LocalEventSource,
      locationObj: { origin: "http://127.0.0.1:4123", pathname: "/", search: "", hash: "" },
      historyObj: { replaceState() {} },
      storageObj: { getItem: () => null, setItem() {} },
    }),
  ).toThrow(BlindIsolationError);
  try {
    createLocalRulingChannel({
      expectedMode: "blind",
      initialPacket: packet,
      fetchImpl: (async () => new Response("{}", { status: 404 })) as typeof fetch,
      EventSourceImpl: class {
        onerror = null;
        addEventListener() {}
        close() {}
      } as unknown as new () => LocalEventSource,
      locationObj: { origin: "http://127.0.0.1:4123", pathname: "/", search: "", hash: "" },
      historyObj: { replaceState() {} },
      storageObj: { getItem: () => null, setItem() {} },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    expect(message).not.toContain(SECRET_ITEM_TEXT);
  }
});

test("ArtifactRulingChannel throws BlindIsolationError for a blind packet that is not doquet/2", () => {
  const host = makeHost(true);
  const packet = oldBlindPacket();
  expect(() => createArtifactRulingChannel(host.claude, packet)).toThrow(BlindIsolationError);
  try {
    createArtifactRulingChannel(host.claude, packet);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    expect(message).not.toContain(SECRET_ITEM_TEXT);
  }
});

function leakyBlindV2Packet(): PacketV2 {
  const packet = makePacket("blind") as unknown as PacketV2;
  packet.items[0] = {
    ...packet.items[0]!,
    data: {
      ...(packet.items[0]!.data as Record<string, unknown>),
      agent: { suggested: "SECRET-SUGGESTION-TEXT" },
    },
  };
  return packet;
}

async function waitForChannel(ch: { status: string }, ms = 500): Promise<void> {
  const start = performance.now();
  while (ch.status !== "live" && ch.status !== "error" && ch.status !== "read-only" && performance.now() - start < ms) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function channelOpts(fetchImpl: typeof fetch, expectedMode?: "blind" | "triage") {
  return {
    ...(expectedMode !== undefined ? { expectedMode } : {}),
    fetchImpl,
    EventSourceImpl: class {
      onerror = null;
      addEventListener() {}
      close() {}
    } as unknown as new () => LocalEventSource,
    locationObj: { origin: "http://127.0.0.1:4123", pathname: "/", search: "", hash: "#mrx_token=tok" },
    historyObj: { replaceState() {} },
    storageObj: { getItem: () => null, setItem() {} },
  };
}

test("LocalRulingChannel refuses a triage reply over a blind packet", async () => {
  const packet = leakyBlindV2Packet();
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) {
      return new Response(
        JSON.stringify({
          packet_v: 2,
          packet_id: packet.packet_id,
          epistemic_mode: "triage",
          read_only: false,
          total_open_count: 1,
          remaining_count: 0,
          items: [{ item_id: packet.items[0]!.item_id, show: { text: "SECRET-SUGGESTION-TEXT" } }],
          revs: {},
          answers: { [packet.items[0]!.item_id]: { answer: { value: "keep" }, rev: 1 } },
          packet,
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const ch = createLocalRulingChannel(channelOpts(fakeFetch));
  await waitForChannel(ch);
  expect(ch.status).not.toBe("live");
  expect(ch.canRule).toBe(false);
  const snapText = JSON.stringify(ch.snapshot ?? {});
  expect(snapText).not.toContain("SECRET-SUGGESTION-TEXT");
  ch.destroy();
});

test("LocalRulingChannel refuses a blind fetch whose packet is {items: []} with old-shaped items", async () => {
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) {
      return new Response(
        JSON.stringify({
          packet_v: 2,
          packet_id: "pkt-empty-adapter",
          epistemic_mode: "blind",
          read_only: false,
          total_open_count: 1,
          remaining_count: 0,
          items: [
            {
              item_id: "old-1",
              client_id: "old-1",
              show: { text: "SECRET-ITEM-TEXT" },
              answer: { kind: "binary" },
            },
          ],
          revs: {},
          answers: { "old-1": { answer: { value: "yes" }, rev: 1 } },
          packet: { items: [], title: "SECRET-TITLE" },
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const ch = createLocalRulingChannel(channelOpts(fakeFetch));
  await waitForChannel(ch);
  expect(ch.status).not.toBe("live");
  expect(ch.canRule).toBe(false);
  const snapText = JSON.stringify(ch.snapshot ?? {});
  expect(snapText).not.toContain("SECRET-ITEM-TEXT");
  expect(snapText).not.toContain("SECRET-TITLE");
  expect(ch.snapshot?.answers?.["old-1"]).toBeUndefined();
  ch.destroy();
});

test("LocalRulingChannel refuses a blind fetch with no packet", async () => {
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) {
      return new Response(
        JSON.stringify({
          packet_v: 2,
          packet_id: "pkt-no-packet",
          epistemic_mode: "blind",
          read_only: false,
          total_open_count: 1,
          remaining_count: 0,
          items: [
            {
              item_id: "old-1",
              client_id: "old-1",
              feature: "",
              adapter: "",
              inputs_sha256: "a".repeat(64),
              show: {},
              answer: { kind: "preview" },
              title: "SECRET-ITEM-TEXT",
            },
          ],
          revs: {},
          answers: { "old-1": { answer: { value: "yes" }, rev: 1 } },
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const ch = createLocalRulingChannel(channelOpts(fakeFetch));
  await waitForChannel(ch);
  expect(ch.status).not.toBe("live");
  expect(ch.canRule).toBe(false);
  const snapText = JSON.stringify(ch.snapshot ?? {});
  expect(snapText).not.toContain("SECRET-ITEM-TEXT");
  expect(ch.snapshot?.answers?.["old-1"]).toBeUndefined();
  ch.destroy();
});

test("LocalRulingChannel refuses a blind fetch with an adapter-shaped packet that has a title and waivers", async () => {
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) {
      return new Response(
        JSON.stringify({
          packet_v: 2,
          packet_id: "pkt-adapter-fetch",
          epistemic_mode: "blind",
          read_only: false,
          total_open_count: 1,
          remaining_count: 0,
          items: [
            {
              item_id: "adapt-1",
              client_id: "adapt-1",
              feature: "",
              adapter: "",
              inputs_sha256: "a".repeat(64),
              answer: { kind: "preview" },
              show: {},
            },
          ],
          revs: {},
          answers: { "adapt-1": { answer: { value: "yes" }, rev: 1 } },
          waivers: [{ code: "W1", reason: "SECRET-WAIVER" }],
          packet: {
            packet_id: "pkt-adapter-fetch",
            created_at: "",
            epistemic_mode: "blind",
            origin: { host: "", store_kind: "", store_path: "", session_id: "", task_id: "" },
            title: "SECRET-TITLE",
            waivers: [{ code: "W1", reason: "SECRET-WAIVER" }],
            items: [
              {
                item_id: "adapt-1",
                client_id: "adapt-1",
                feature: "",
                adapter: "",
                inputs_sha256: "a".repeat(64),
                answer: { kind: "preview" },
                show: {},
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const ch = createLocalRulingChannel(channelOpts(fakeFetch));
  await waitForChannel(ch);
  expect(ch.status).not.toBe("live");
  expect(ch.canRule).toBe(false);
  const snapText = JSON.stringify(ch.snapshot ?? {});
  expect(snapText).not.toContain("SECRET-TITLE");
  expect(snapText).not.toContain("SECRET-WAIVER");
  expect(ch.snapshot?.answers?.["adapt-1"]).toBeUndefined();
  ch.destroy();
});

function triagePacket(): PacketV2 {
  const packet = makePacket("triage") as unknown as PacketV2;
  packet.items[0] = {
    ...packet.items[0]!,
    data: {
      ...(packet.items[0]!.data as Record<string, unknown>),
      agent: { suggested: "keep" },
    },
  };
  return packet;
}

function triageSnapshot(packet: PacketV2, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    packet_v: 2,
    packet_id: packet.packet_id,
    epistemic_mode: "triage",
    read_only: false,
    total_open_count: 1,
    remaining_count: 1,
    items: packet.items,
    revs: { [packet.items[0]!.item_id]: 3 },
    answers: {},
    packet,
    ...extra,
  };
}

test("LocalRulingChannel refuses a triage fetch with no doquet/2 packet", async () => {
  const packet = triagePacket();
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "triage", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) {
      return new Response(
        JSON.stringify({
          packet_v: 2,
          packet_id: "pkt-triage-no-packet",
          epistemic_mode: "triage",
          read_only: false,
          total_open_count: 1,
          remaining_count: 0,
          items: packet.items,
          revs: {},
          answers: {},
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const ch = createLocalRulingChannel({
    ...channelOpts(fakeFetch, "triage"),
    initialPacket: packet as unknown as RulingPacket,
  });
  await waitForChannel(ch);
  expect(ch.status).not.toBe("live");
  expect(ch.canRule).toBe(false);
  expect(ch.snapshot?.packet_id).toBe(packet.packet_id);
  ch.destroy();
});

test("LocalRulingChannel nextPage returns false when the reply is refused and keeps the old snapshot", async () => {
  const packet = triagePacket();
  const start = triageSnapshot(packet);
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "triage", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) {
      return new Response(JSON.stringify(start), { status: 200 });
    }
    if (url.endsWith("/next-page")) {
      return new Response(
        JSON.stringify({
          ...triageSnapshot(packet, { packet_id: "pkt-next-refused", remaining_count: 0 }),
          epistemic_mode: "blind",
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const ch = createLocalRulingChannel(channelOpts(fakeFetch, "triage"));
  await waitForChannel(ch);
  expect(ch.status).toBe("live");
  expect(ch.snapshot?.packet_id).toBe(packet.packet_id);
  expect(ch.snapshot?.revs).toEqual({ [packet.items[0]!.item_id]: 3 });
  expect(await ch.nextPage?.()).toBe(false);
  expect(ch.snapshot?.packet_id).toBe(packet.packet_id);
  expect(ch.snapshot?.revs).toEqual({ [packet.items[0]!.item_id]: 3 });
  expect((ch.snapshot?.packet as { packet_id?: string } | undefined)?.packet_id).toBe(packet.packet_id);
  ch.destroy();
});

test("LocalRulingChannel reports a reply and packet mode mismatch with both modes named", async () => {
  const packet = triagePacket();
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "triage", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) {
      return new Response(
        JSON.stringify({
          ...triageSnapshot(packet),
          packet: { ...packet, epistemic_mode: "blind" },
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const ch = createLocalRulingChannel(channelOpts(fakeFetch, "triage"));
  await waitForChannel(ch);
  expect(ch.status).not.toBe("live");
  expect(ch.lastError).toBe('epistemic_mode mismatch: reply is "triage", packet is "blind"');

  ch.destroy();
});

test("LocalRulingChannel still saves after construction from the adapter packet", async () => {
  const packet = triagePacket();
  const adapter = {
    packet_id: packet.packet_id,
    created_at: "",
    epistemic_mode: "triage" as const,
    origin: packet.origin ?? {
      host: "",
      store_kind: "",
      store_path: "",
      session_id: "",
      task_id: "",
    },
    items: packet.items.map((item) => ({
      item_id: item.item_id,
      client_id: item.item_id,
      feature: "",
      adapter: "",
      inputs_sha256: item.inputs_sha256,
      answer: { kind: "preview" as const },
      show: {},
    })),
  };
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "triage", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) {
      return new Response(JSON.stringify(triageSnapshot(packet, { remaining_count: 0 })), { status: 200 });
    }
    if (url.endsWith("/rule")) {
      return new Response(JSON.stringify({ ok: true, ruling_id: "r-save", new_rev: 1, still_open_count: 0 }), {
        status: 200,
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const ch = createLocalRulingChannel({
    ...channelOpts(fakeFetch, "triage"),
    initialPacket: adapter as unknown as RulingPacket,
  });
  await waitForChannel(ch);
  expect(ch.status).toBe("live");
  const saved = await ch.submitRule({
    client_id: packet.items[0]!.item_id,
    packet_id: packet.packet_id,
    inputs_sha256: packet.items[0]!.inputs_sha256,
    expected_rev: 0,
    answer: { value: "keep" },
  });
  expect(saved.ok).toBe(true);
  expect(ch.snapshot?.answers[packet.items[0]!.item_id]?.rev).toBe(1);
  ch.destroy();
});

async function triageNextPageRefusal(bad: Record<string, unknown>) {
  const packet = triagePacket();
  const start = triageSnapshot(packet);
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "triage", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) {
      return new Response(JSON.stringify(start), { status: 200 });
    }
    if (url.endsWith("/next-page")) {
      return new Response(JSON.stringify(bad), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const ch = createLocalRulingChannel(channelOpts(fakeFetch, "triage"));
  await waitForChannel(ch);
  expect(ch.status).toBe("live");
  const ok = await ch.nextPage?.();
  const result = { ok, lastError: ch.lastError, packetId: ch.snapshot?.packet_id, revs: ch.snapshot?.revs, packet };
  ch.destroy();
  return result;
}

test("triage nextPage refuses a ruling.v1 packet with the old-packet text, not the blind text", async () => {
  const packet = triagePacket();
  const bad = triageSnapshot(packet, {
    packet_id: "pkt-next-v1",
    remaining_count: 0,
    packet: { schema_version: "ruling.v1", packet_id: "pkt-next-v1", items: packet.items },
  });
  const r = await triageNextPageRefusal(bad);
  expect(r.ok).toBe(false);
  expect(r.packetId).toBe(packet.packet_id);
  expect(r.revs).toEqual({ [packet.items[0]!.item_id]: 3 });
  expect(r.lastError).toBe(OLD_PACKET_REFUSAL);
  expect(r.lastError).not.toContain("calibration check");
});

test("triage nextPage refuses a reply with no packet with the no-doquet/2 text", async () => {
  const packet = triagePacket();
  const bad = triageSnapshot(packet, { packet_id: "pkt-next-none", remaining_count: 0 });
  delete (bad as Record<string, unknown>).packet;
  const r = await triageNextPageRefusal(bad);
  expect(r.ok).toBe(false);
  expect(r.packetId).toBe(packet.packet_id);
  expect(r.revs).toEqual({ [packet.items[0]!.item_id]: 3 });
  expect(r.lastError).toBe("This page can't be shown because the reply has no doquet/2 packet.");
  expect(r.lastError).not.toContain("calibration check");
});

test("triage nextPage refuses a malformed doquet/2 packet with the validation message", async () => {
  const packet = triagePacket();
  const badPacket = { schema: "doquet/2", packet_id: "pkt-next-bad", epistemic_mode: "triage" };
  const bad = triageSnapshot(packet, { packet_id: "pkt-next-bad", remaining_count: 0, packet: badPacket });
  const expected = loadReply(bad);
  expect(expected.ok).toBe(false);
  const r = await triageNextPageRefusal(bad);
  expect(r.ok).toBe(false);
  expect(r.packetId).toBe(packet.packet_id);
  expect(r.revs).toEqual({ [packet.items[0]!.item_id]: 3 });
  expect(r.lastError).toBe(expected.ok ? "" : expected.errors[0]!.message);
  expect(r.lastError).not.toContain("calibration check");
});

function pagedChannel(packetSlice: unknown[], nextSlice: unknown[] = packetSlice) {
  const v2Item = (id: string) => ({
    item_id: id,
    inputs_sha256: "abc123",
    ruling: { kind: "ack" },
    data: { item: { title: id } },
    card: [{ id: "root", component: "Text", text: { "@path": "/item/title" } }],
  });
  const packet = {
    schema: "doquet/2",
    epistemic_mode: "blind",
    catalog: "https://github.com/maraxen/doquet/catalogs/ruling/v1",
    a2ui_version: "1.0",
    packet_id: "pkt-slice-mismatch",
    items: [v2Item("item-1"), v2Item("item-2")],
  };
  const reply = (items: unknown[]) =>
    new Response(
      JSON.stringify({
        packet_v: 2,
        packet_id: packet.packet_id,
        epistemic_mode: "blind",
        read_only: false,
        total_open_count: 2,
        remaining_count: 1,
        items,
        revs: {},
        answers: {},
        packet,
      }),
      { status: 200 },
    );
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/session")) {
      return new Response(JSON.stringify({ ok: true, epistemic_mode: "blind", read_only: false }), { status: 200 });
    }
    if (url.endsWith("/packet")) return reply(packetSlice);
    if (url.endsWith("/next-page")) return reply(nextSlice);
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return createLocalRulingChannel({
    expectedMode: "blind",
    fetchImpl,
    EventSourceImpl: class implements LocalEventSource {
      onerror: ((ev: unknown) => void) | null = null;
      addEventListener() {}
      close() {}
    },
    locationObj: { origin: "http://127.0.0.1:9", pathname: "/", search: "", hash: "#mrx_token=tok" },
    historyObj: { replaceState() {} },
    storageObj: { getItem: () => null, setItem() {} },
  });
}

async function untilSettled(ch: { status: string }): Promise<void> {
  const start = performance.now();
  while (ch.status === "connecting" && performance.now() - start < 1000) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const slice = (itemId: string, clientId: string) => ({ item_id: itemId, client_id: clientId, show: {} });

test("a first page whose items match nothing in the packet is an error, not a blank page", async () => {
  const ch = pagedChannel([slice("item-1", "SECRET-ID-A")]);
  await untilSettled(ch);
  expect(ch.status).toBe("error");
  expect(ch.lastError).toContain("page_slice_mismatch");
  expect(ch.lastError).not.toContain("SECRET-ID-A");
  expect(ch.lastError).not.toContain("item-1");
  ch.destroy();
});

test("a next page whose items match nothing in the packet is refused and keeps the current page", async () => {
  const ch = pagedChannel([slice("item-1", "item-1")], [slice("item-2", "SECRET-ID-B")]);
  await untilSettled(ch);
  expect(ch.status).toBe("live");
  expect(await ch.nextPage?.()).toBe(false);
  expect(ch.lastError).toContain("page_slice_mismatch");
  expect(ch.snapshot?.items.map((item) => (item as { item_id?: string }).item_id)).toEqual(["item-1"]);
  ch.destroy();
});

test("an empty page is still accepted", async () => {
  const ch = pagedChannel([]);
  await untilSettled(ch);
  expect(ch.status).toBe("live");
  expect(ch.snapshot?.items).toEqual([]);
  ch.destroy();
});
