import { assertBlindSafePacket, BlindIsolationError, BLIND_REFUSAL_TEXT, refusalText } from "./blind-filter";
import type {
  BatchResult,
  BatchSubmission,
  ChannelStatus,
  EditorLinkResult,
  EpistemicMode,
  RuleResult,
  RuleSubmission,
  RulingChannel,
  RulingPacket,
  SavedAnswerEntry,
  WorkbenchSnapshot,
} from "./types";
import { isChannelAdapterPacket, loadPacket, loadReply } from "./v2/load";

export interface LocalEventSource {
  addEventListener(type: string, listener: (ev: { data: string }) => void): void;
  removeEventListener?(type: string, listener: (ev: { data: string }) => void): void;
  close(): void;
  onerror: ((ev: unknown) => void) | null;
  onopen?: ((ev: unknown) => void) | null;
}

export interface LocalRulingChannelOptions {
  apiBase?: string;
  expectedMode?: EpistemicMode;
  initialPacket?: RulingPacket | null;
  fetchImpl?: typeof fetch;
  EventSourceImpl?: new (url: string, init?: { withCredentials?: boolean }) => LocalEventSource;
  locationObj?: {
    origin: string;
    pathname: string;
    search: string;
    hash: string;
  };
  historyObj?: {
    replaceState(data: unknown, unused: string, url?: string | null): void;
  };
  storageObj?: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
}

const STORAGE_PREFIX = "mrx_workbench_token:";

export function extractTokenFromHash(hash: string): string {
  if (!hash || !hash.startsWith("#")) return "";
  const raw = hash.slice(1);
  if (!raw) return "";
  const params = new URLSearchParams(raw);
  const token = params.get("mrx_token");
  if (token) return token.trim();
  if (raw.startsWith("mrx_token=")) {
    return decodeURIComponent(raw.slice("mrx_token=".length)).trim();
  }
  return "";
}

export function stripTokenFromUrl(
  locationObj: { pathname: string; search: string; hash: string },
  historyObj?: { replaceState(data: unknown, unused: string, url?: string | null): void },
): string {
  const token = extractTokenFromHash(locationObj.hash);
  if (token && historyObj && typeof historyObj.replaceState === "function") {
    historyObj.replaceState(null, "", `${locationObj.pathname}${locationObj.search}`);
  }
  return token;
}

function snapshotItemId(item: unknown): string {
  if (!item || typeof item !== "object") return "";
  const rec = item as { client_id?: unknown; item_id?: unknown };
  if (typeof rec.client_id === "string" && rec.client_id !== "") return rec.client_id;
  if (typeof rec.item_id === "string" && rec.item_id !== "") return rec.item_id;
  return "";
}

function selectV2Slice<T>(loadedItems: readonly T[], slice: readonly unknown[]): T[] {
  const byId = new Map<string, T>();
  for (const item of loadedItems) {
    const id = snapshotItemId(item);
    if (id !== "") byId.set(id, item);
  }
  const selected: T[] = [];
  for (const entry of slice) {
    const id = snapshotItemId(entry);
    const found = id !== "" ? byId.get(id) : undefined;
    if (found !== undefined) selected.push(found);
  }
  return selected;
}

function snapshotPacketMode(snap: WorkbenchSnapshot): unknown {
  const embedded = snap.packet as (RulingPacket & { epistemic_mode?: unknown }) | undefined;
  return embedded && typeof embedded === "object" ? embedded.epistemic_mode : undefined;
}

function snapshotEmbedsDoquet2(snap: WorkbenchSnapshot): boolean {
  const embedded = snap.packet as (RulingPacket & { schema?: unknown }) | undefined;
  return Boolean(embedded && typeof embedded === "object" && embedded.schema === "doquet/2");
}

function sanitizeSnapshotForMode(
  snap: WorkbenchSnapshot,
  expectedMode?: EpistemicMode,
  allowAdapter = false,
): WorkbenchSnapshot {
  if (expectedMode && snap.epistemic_mode != null && snap.epistemic_mode !== expectedMode) {
    throw new Error(
      `epistemic_mode_mismatch: expected ${expectedMode}, received ${snap.epistemic_mode}`,
    );
  }
  const packetMode = snapshotPacketMode(snap);
  const blind =
    expectedMode === "blind" || snap.epistemic_mode === "blind" || packetMode === "blind";
  if (!blind) {
    if (allowAdapter) {
      const adapterPacket = snap.packet ?? {
        packet_id: snap.packet_id,
        created_at: "",
        epistemic_mode: snap.epistemic_mode,
        origin: {
          host: "",
          store_kind: "",
          store_path: "",
          session_id: "",
          task_id: "",
        },
        items: snap.items,
      };
      if (isChannelAdapterPacket(snap.packet) || isChannelAdapterPacket(adapterPacket)) {
        return snap;
      }
    }
    if (snapshotEmbedsDoquet2(snap)) {
      const loaded = loadReply(snap);
      if (!loaded.ok) throw new Error(loaded.errors[0]!.message);
      return snap;
    }
    // Triage refusals name the real problem; the blind-page text is for blind pages only.
    if (snap.packet != null) {
      const loaded = loadPacket(snap.packet);
      if (!loaded.ok) throw new Error(loaded.errors[0]!.message);
    }
    throw new Error("This page can't be shown because the reply has no doquet/2 packet.");
  }
  if (allowAdapter) {
    const adapterPacket = snap.packet ?? {
      packet_id: snap.packet_id,
      created_at: "",
      epistemic_mode: "blind" as const,
      origin: {
        host: "",
        store_kind: "",
        store_path: "",
        session_id: "",
        task_id: "",
      },
      items: snap.items,
    };
    if (isChannelAdapterPacket(snap.packet) || (!snapshotEmbedsDoquet2(snap) && isChannelAdapterPacket(adapterPacket))) {
      const safePacket = assertBlindSafePacket({
        packet_v: snap.packet_v,
        packet_id: snap.packet_id,
        created_at: snap.packet?.created_at ?? "",
        epistemic_mode: "blind",
        read_only: snap.read_only,
        origin: snap.packet?.origin ?? {
          host: "",
          store_kind: "",
          store_path: "",
          session_id: "",
          task_id: "",
        },
        items: snap.items,
        sheet_only: snap.packet?.sheet_only ?? [],
        sheet_items: snap.packet?.sheet_items ?? [],
        total_open_count: snap.total_open_count,
        remaining_count: snap.remaining_count,
        answers: snap.answers,
        revs: snap.revs,
      });
      return {
        ...snap,
        items: safePacket.items,
        packet: {
          ...safePacket,
          ...(typeof snap.packet?.title === "string" ? { title: snap.packet.title } : {}),
        },
        waivers: undefined,
      };
    }
  }
  if (!snapshotEmbedsDoquet2(snap)) {
    throw new BlindIsolationError("blind_mode_leakage", BLIND_REFUSAL_TEXT);
  }
  const loaded = loadReply(snap);
  if (!loaded.ok) {
    const first = loaded.errors[0];
    if (first?.path === "$.epistemic_mode") {
      throw new Error(first.message);
    }
    throw new BlindIsolationError(
      first?.code === "blind_leak" ? "forbidden_key" : "blind_mode_leakage",
      first?.message ?? "Blind Mode refuses a leaky v2 snapshot",
      first?.path,
    );
  }
  if (expectedMode && loaded.packet.epistemic_mode !== expectedMode) {
    throw new Error(
      `epistemic_mode_mismatch: expected ${expectedMode}, received ${loaded.packet.epistemic_mode}`,
    );
  }
  const currentItems = Array.isArray(snap.items)
    ? selectV2Slice(loaded.packet.items, snap.items)
    : loaded.packet.items;
  // Do not fall back to item_id when client_id differs: answers are saved under item_id, so the
  // server would get them under an id it does not use. The message names no ids; the page may be blind.
  if (currentItems.length === 0 && Array.isArray(snap.items) && snap.items.length > 0) {
    throw new Error(
      `page_slice_mismatch: none of the ${snap.items.length} item(s) on this page are in the packet`,
    );
  }
  const packet = { ...loaded.packet, items: currentItems };
  return {
    ...snap,
    epistemic_mode: loaded.packet.epistemic_mode,
    items: currentItems as unknown as RulingPacket["items"],
    packet: packet as unknown as RulingPacket,
    answers: loaded.packet.answers ?? snap.answers,
    revs: loaded.packet.revs ?? snap.revs,
    waivers: undefined,
  };
}

function snapshotFromPacket(packet: RulingPacket): WorkbenchSnapshot {
  const answers: Record<string, SavedAnswerEntry> = packet.answers ?? {};
  const revs: Record<string, number> = packet.revs ?? {};
  const totalOpen = packet.total_open_count ?? packet.items.length;
  const remaining = packet.remaining_count ?? Math.max(0, totalOpen - packet.items.length);
  return {
    packet_v: packet.packet_v ?? 2,
    packet_id: packet.packet_id,
    epistemic_mode: packet.epistemic_mode,
    read_only: Boolean(packet.read_only),
    total_open_count: totalOpen,
    remaining_count: remaining,
    items: packet.items,
    revs,
    answers,
    packet,
    waivers: packet.epistemic_mode === "triage" ? packet.waivers : undefined,
  };
}

/**
 * Channel status for a refusal raised while loading: a mode mismatch, or a page that does not match
 * its packet, is an error; anything else means the server could not be reached.
 */
export function statusForRefusal(msg: string): "error" | "unreachable" {
  return msg.includes("epistemic_mode_mismatch") ||
    msg.includes("epistemic_mode mismatch") ||
    msg.includes("page_slice_mismatch")
    ? "error"
    : "unreachable";
}

export function createLocalRulingChannel(options: LocalRulingChannelOptions = {}): RulingChannel {
  const apiBase = (options.apiBase ?? "/api/workbench").replace(/\/+$/, "");
  const expectedMode = options.expectedMode;
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const EventSourceCtor =
    options.EventSourceImpl ??
    (typeof EventSource !== "undefined"
      ? (EventSource as unknown as new (
          url: string,
          init?: { withCredentials?: boolean },
        ) => LocalEventSource)
      : undefined);

  const loc =
    options.locationObj ??
    (typeof window !== "undefined"
      ? window.location
      : { origin: "http://127.0.0.1", pathname: "/", search: "", hash: "" });
  const hist = options.historyObj ?? (typeof window !== "undefined" ? window.history : undefined);
  const storage =
    options.storageObj ??
    (typeof window !== "undefined" && typeof window.sessionStorage !== "undefined"
      ? window.sessionStorage
      : undefined);

  const storageKey = `${STORAGE_PREFIX}${loc.origin}`;
  let memoryToken = stripTokenFromUrl(loc, hist);
  if (memoryToken) {
    try {
      storage?.setItem(storageKey, memoryToken);
    } catch {
      // sessionStorage may be blocked; module memory still holds the token.
    }
  } else {
    try {
      memoryToken = storage?.getItem(storageKey) ?? "";
    } catch {
      memoryToken = "";
    }
  }

  let status: ChannelStatus = "connecting";
  let epistemicMode: EpistemicMode =
    options.initialPacket?.epistemic_mode ?? expectedMode ?? "blind";
  let readOnly = Boolean(options.initialPacket?.read_only);
  let authRejected = false;
  let authErrorNote = "";
  let accessNote = "Connecting to local workbench…";
  let lastError: string | null = null;
  let snapshot: WorkbenchSnapshot | null = options.initialPacket
    ? sanitizeSnapshotForMode(snapshotFromPacket(options.initialPacket), expectedMode, true)
    : null;
  let destroyed = false;
  let es: LocalEventSource | null = null;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  const applySnapshot = (rawSnap: WorkbenchSnapshot): boolean => {
    try {
      const checked = sanitizeSnapshotForMode(rawSnap, expectedMode);
      snapshot = checked;
      epistemicMode = checked.epistemic_mode;
      if (authRejected) {
        readOnly = true;
        status = "read-only";
        accessNote = authErrorNote;
        lastError = lastError ?? authErrorNote;
      } else {
        readOnly = checked.read_only;
        if (readOnly) {
          status = "read-only";
          accessNote =
            "Read-only preview mode. Launch with ! mrx workbench serve --confirm-owner to save rulings.";
        } else {
          status = "live";
          accessNote = "";
        }
        lastError = null;
      }
      notify();
      return true;
    } catch (err) {
      status = "error";
      readOnly = true;
      lastError = refusalText(err);
      accessNote = lastError;
      notify();
      return false;
    }
  };

  function authHeaders(withJson = false): Record<string, string> {
    const h: Record<string, string> = {};
    if (withJson) h["Content-Type"] = "application/json";
    if (memoryToken) h["X-MRX-Workbench-Token"] = memoryToken;
    return h;
  }

  function openEventStream(): void {
    if (destroyed || !EventSourceCtor) return;
    try {
      es?.close();
      const source = new EventSourceCtor(`${apiBase}/events`, { withCredentials: true });
      es = source;
      const handleData = (ev: { data: string }) => {
        if (destroyed) return;
        try {
          const parsed = JSON.parse(ev.data) as WorkbenchSnapshot;
          // A save, undo or status event has no page snapshot; leave the current page in place.
          if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.items)) return;
          applySnapshot(parsed);
        } catch (err) {
          lastError = refusalText(err);
          notify();
        }
      };
      source.addEventListener("snapshot", handleData);
      source.addEventListener("update", handleData);
      source.onerror = () => {
        if (destroyed) return;
        if (status === "live") {
          status = "unreachable";
          lastError = "Live connection interrupted; retrying…";
          notify();
        }
      };
    } catch {
      // Non-fatal if EventSource is unavailable in test environments
    }
  }

  async function bootstrap(): Promise<void> {
    try {
      // 1. Exchange capability token for HttpOnly; SameSite=Strict SSE cookie
      if (memoryToken) {
        const sessRes = await fetchFn(`${apiBase}/session`, {
          method: "POST",
          credentials: "same-origin",
          headers: authHeaders(true),
          body: "{}",
        });
        if (!sessRes.ok) {
          const body = (await sessRes.json().catch(() => ({}))) as Record<string, unknown>;
          const reason = String(body.reason ?? `http_${sessRes.status}`);
          if (sessRes.status === 401 || sessRes.status === 403) {
            authRejected = true;
            readOnly = true;
            status = "read-only";
            lastError = String(body.error ?? reason);
            authErrorNote = `Authentication failed (${reason}). Check your workbench URL token.`;
            accessNote = authErrorNote;
            notify();
          } else {
            throw new Error(String(body.error ?? reason));
          }
        } else {
          const sess = (await sessRes.json()) as {
            ok?: boolean;
            epistemic_mode?: EpistemicMode;
            read_only?: boolean;
          };
          if (expectedMode && sess.epistemic_mode && sess.epistemic_mode !== expectedMode) {
            throw new Error(
              `epistemic_mode_mismatch: expected ${expectedMode}, server is ${sess.epistemic_mode}`,
            );
          }
          if (sess.epistemic_mode) epistemicMode = sess.epistemic_mode;
          if (typeof sess.read_only === "boolean") readOnly = sess.read_only;
        }
      }

      // 2. Fetch initial packet snapshot
      const pktRes = await fetchFn(`${apiBase}/packet`, {
        method: "GET",
        credentials: "same-origin",
        headers: authHeaders(false),
      });
      if (!pktRes.ok) {
        const errBody = (await pktRes.json().catch(() => ({}))) as Record<string, unknown>;
        throw new Error(String(errBody.error ?? errBody.reason ?? `HTTP ${pktRes.status}`));
      }
      const pktData = (await pktRes.json()) as WorkbenchSnapshot;
      applySnapshot(pktData);

      // 3. Open SSE stream after session cookie is established
      if (!authRejected) {
        openEventStream();
      }
    } catch (err) {
      if (destroyed) return;
      const msg = refusalText(err);
      status = statusForRefusal(msg);
      readOnly = true;
      lastError = msg;
      accessNote = msg;
      notify();
    }
  }

  void bootstrap();

  return {
    get status(): ChannelStatus {
      return status;
    },
    get epistemicMode(): EpistemicMode {
      return epistemicMode;
    },
    get readOnly(): boolean {
      return readOnly;
    },
    get canRule(): boolean {
      return status === "live" && !readOnly;
    },
    get accessNote(): string {
      return accessNote;
    },
    get lastError(): string | null {
      return lastError;
    },
    get snapshot(): WorkbenchSnapshot | null {
      return snapshot;
    },
    async submitRule(submission: RuleSubmission): Promise<RuleResult> {
      if (readOnly || status === "error") {
        return {
          ok: false,
          reason: "owner_confirmation_required",
          error: accessNote || "Workbench is read-only",
        };
      }
      try {
        const res = await fetchFn(`${apiBase}/rule`, {
          method: "POST",
          credentials: "same-origin",
          headers: authHeaders(true),
          body: JSON.stringify(submission),
        });
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok || body.ok === false) {
          const reason = String(body.reason ?? `http_${res.status}`);
          const msg = String(body.error ?? body.detail ?? reason);
          lastError = `${reason}: ${msg}`;
          notify();
          return {
            ok: false,
            reason,
            error: msg,
            current: body.current as Record<string, unknown> | undefined,
          };
        }
        const newRev =
          typeof body.new_rev === "number" ? body.new_rev : submission.expected_rev + 1;
        if (snapshot) {
          const nextAnswers = {
            ...snapshot.answers,
            [submission.client_id]: {
              answer: submission.answer,
              rewrite: submission.rewrite ?? null,
              ruling_id: typeof body.ruling_id === "string" ? body.ruling_id : undefined,
              rev: newRev,
              ruled_at: new Date().toISOString(),
              ...(submission.answer?.skipped === true ? { skipped: true } : {}),
            },
          };
          const nextRevs = { ...snapshot.revs, [submission.client_id]: newRev };
          const stillOpen =
            typeof body.still_open_count === "number"
              ? body.still_open_count
              : snapshot.still_open_count;
          snapshot = {
            ...snapshot,
            answers: nextAnswers,
            revs: nextRevs,
            ...(typeof stillOpen === "number" ? { still_open_count: stillOpen } : {}),
          };
        }
        lastError = null;
        notify();
        return {
          ok: true,
          ruling_id: typeof body.ruling_id === "string" ? body.ruling_id : undefined,
          new_rev: newRev,
          still_open_count:
            typeof body.still_open_count === "number" ? body.still_open_count : undefined,
        };
      } catch (err) {
        const msg = refusalText(err);
        lastError = msg;
        notify();
        return { ok: false, reason: "network_error", error: msg };
      }
    },
    async submitBatch(submission: BatchSubmission): Promise<BatchResult> {
      if (epistemicMode !== "triage") {
        return {
          ok: false,
          reason: "epistemic_mode_mismatch",
          error: "Batch actions are forbidden in Blind Calibration Mode",
        };
      }
      if (readOnly || status === "error") {
        return {
          ok: false,
          reason: "owner_confirmation_required",
          error: accessNote || "Workbench is read-only",
        };
      }
      try {
        const res = await fetchFn(`${apiBase}/batch`, {
          method: "POST",
          credentials: "same-origin",
          headers: authHeaders(true),
          body: JSON.stringify(submission),
        });
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok || body.ok === false) {
          const reason = String(body.reason ?? `http_${res.status}`);
          const msg = String(body.error ?? body.detail ?? reason);
          lastError = `${reason}: ${msg}`;
          notify();
          return { ok: false, reason, error: msg };
        }
        // Refresh packet snapshot after batch
        const pktRes = await fetchFn(`${apiBase}/packet`, {
          method: "GET",
          credentials: "same-origin",
          headers: authHeaders(false),
        });
        if (pktRes.ok) {
          applySnapshot((await pktRes.json()) as WorkbenchSnapshot);
        }
        return {
          ok: true,
          applied: Array.isArray(body.applied) ? (body.applied as string[]) : [],
          skipped: Array.isArray(body.skipped) ? (body.skipped as string[]) : [],
          refused: (body.refused as Record<string, string>) ?? {},
          still_open_count:
            typeof body.still_open_count === "number" ? body.still_open_count : undefined,
        };
      } catch (err) {
        const msg = refusalText(err);
        lastError = msg;
        notify();
        return { ok: false, reason: "network_error", error: msg };
      }
    },
    async nextPage(): Promise<boolean> {
      try {
        const res = await fetchFn(`${apiBase}/next-page`, {
          method: "POST",
          credentials: "same-origin",
          headers: authHeaders(true),
          body: JSON.stringify({ packet_id: snapshot?.packet_id }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
          lastError = String(body.error ?? body.reason ?? `HTTP ${res.status}`);
          notify();
          return false;
        }
        const nextSnap = (await res.json()) as WorkbenchSnapshot;
        return applySnapshot(nextSnap);
      } catch (err) {
        lastError = refusalText(err);
        notify();
        return false;
      }
    },
    async getEditorLink(clientId: string): Promise<EditorLinkResult> {
      if (epistemicMode !== "triage") {
        return {
          available: false,
          reason: "epistemic_mode_mismatch",
        };
      }
      try {
        const res = await fetchFn(
          `${apiBase}/editor-link?client_id=${encodeURIComponent(clientId)}`,
          {
            method: "GET",
            credentials: "same-origin",
            headers: authHeaders(false),
          },
        );
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        return {
          available: Boolean(body.available),
          url: typeof body.url === "string" ? body.url : undefined,
          hint: typeof body.hint === "string" ? body.hint : undefined,
          reason: typeof body.reason === "string" ? body.reason : undefined,
        };
      } catch {
        return { available: false, hint: "mrx edit open" };
      }
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy(): void {
      destroyed = true;
      es?.close();
      es = null;
      listeners.clear();
    },
  };
}
