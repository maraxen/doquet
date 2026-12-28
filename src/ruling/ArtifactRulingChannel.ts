import { assertBlindSafePacket, BlindIsolationError, BLIND_REFUSAL_TEXT, refusalText } from "./blind-filter";
import { isChannelAdapterPacket, loadPacket } from "./v2/load";
import type {
  ChannelStatus,
  EpistemicMode,
  RuleResult,
  RuleSubmission,
  RulingChannel,
  RulingPacket,
  SavedAnswerEntry,
  WorkbenchSnapshot,
} from "./types";

export const RULINGS_COLLECTION = "cisternal_rulings";

export interface ArtifactRulingDocSnapshot {
  id: string;
  data(): unknown;
}

export interface ArtifactRulingQuerySnapshot {
  docs: readonly ArtifactRulingDocSnapshot[];
  metadata?: { fromCache?: boolean };
}

export interface ArtifactRulingDocRef {
  set(data: Record<string, unknown>): Promise<unknown>;
}

export interface ArtifactRulingCollectionRef {
  onSnapshot(
    onNext: (snap: ArtifactRulingQuerySnapshot) => void,
    onError?: (err: unknown) => void,
  ): () => void;
}

export interface ArtifactRulingDb {
  collection(name: string): ArtifactRulingCollectionRef;
  doc(path: string): ArtifactRulingDocRef;
}

export interface ArtifactRulingUser {
  isOwner(): Promise<boolean>;
  id(): Promise<string | null | undefined>;
}

export interface ClaudeRulingHost {
  use(cap: "db"): Promise<ArtifactRulingDb | null | undefined>;
  use(cap: "user"): Promise<ArtifactRulingUser | null | undefined>;
  use(cap: string): Promise<unknown>;
}

export interface ArtifactRulingChannelOptions {
  expectedMode?: EpistemicMode;
  connectTimeoutMs?: number;
  now?: () => string;
  sha256Hex?: (input: string) => Promise<string>;
}

async function defaultSha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function initialSnapshotFromPacket(
  rawPacket: RulingPacket,
  expectedMode?: EpistemicMode,
): WorkbenchSnapshot {
  if (expectedMode && rawPacket.epistemic_mode !== expectedMode) {
    throw new Error(
      `epistemic_mode_mismatch: expected ${expectedMode}, packet is ${rawPacket.epistemic_mode}`,
    );
  }
  const schema = (rawPacket as RulingPacket & { schema?: string }).schema;
  let packet = rawPacket;
  if (rawPacket.epistemic_mode === "blind") {
    if (schema === "doquet/2") {
      const loaded = loadPacket(rawPacket);
      if (!loaded.ok) {
        const first = loaded.errors[0];
        throw new BlindIsolationError(
          first?.code === "blind_leak" ? "forbidden_key" : "blind_mode_leakage",
          first?.message ?? "Blind Mode refuses a leaky v2 packet",
          first?.path,
        );
      }
      packet = loaded.packet as unknown as RulingPacket;
    } else if (isChannelAdapterPacket(rawPacket)) {
      packet = assertBlindSafePacket(rawPacket);
    } else {
      throw new BlindIsolationError("blind_mode_leakage", BLIND_REFUSAL_TEXT);
    }
  }
  const answers: Record<string, SavedAnswerEntry> = { ...(packet.answers ?? {}) };
  const revs: Record<string, number> = { ...(packet.revs ?? {}) };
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


type StorageLike = Pick<Storage, "getItem" | "setItem">;

function getSessionStorage(): StorageLike | null {
  try {
    const st = (globalThis as { sessionStorage?: StorageLike }).sessionStorage;
    return st ?? null;
  } catch {
    return null;
  }
}

function itemClientId(item: unknown): string {
  if (!item || typeof item !== "object") return "";
  const rec = item as { client_id?: string; item_id?: string };
  if (typeof rec.client_id === "string" && rec.client_id !== "") return rec.client_id;
  if (typeof rec.item_id === "string") return rec.item_id;
  return "";
}

function persistOffline(snapshot: WorkbenchSnapshot, key: string): void {
  try {
    const inputs_sha256: Record<string, string> = {};
    for (const item of snapshot.items) {
      const id = itemClientId(item);
      const hash = (item as { inputs_sha256?: string }).inputs_sha256;
      if (id !== "" && typeof hash === "string") inputs_sha256[id] = hash;
    }
    getSessionStorage()?.setItem(
      key,
      JSON.stringify({ answers: snapshot.answers, revs: snapshot.revs, inputs_sha256 }),
    );
  } catch {
    // Persistence is best-effort; failure is non-fatal.
  }
}

function restoreOffline(snapshot: WorkbenchSnapshot, key: string): WorkbenchSnapshot {
  let parsed: unknown;
  try {
    const raw = getSessionStorage()?.getItem(key);
    if (!raw) return snapshot;
    parsed = JSON.parse(raw);
  } catch {
    return snapshot;
  }
  if (!parsed || typeof parsed !== "object") return snapshot;
  const { answers, revs, inputs_sha256: storedHashes } = parsed as {
    answers?: unknown;
    revs?: unknown;
    inputs_sha256?: unknown;
  };
  if (!answers || typeof answers !== "object" || !revs || typeof revs !== "object") {
    return snapshot;
  }
  const hashMap =
    storedHashes && typeof storedHashes === "object" && !Array.isArray(storedHashes)
      ? (storedHashes as Record<string, unknown>)
      : null;
  const nextAnswers = { ...snapshot.answers };
  const nextRevs = { ...snapshot.revs };
  const itemsById = new Map<string, { inputs_sha256?: string }>();
  for (const item of snapshot.items) {
    const rec = item as { client_id?: string; item_id?: string; inputs_sha256?: string };
    const id = itemClientId(item);
    if (id !== "") itemsById.set(id, rec);
  }
  for (const [cid, entry] of Object.entries(answers as Record<string, unknown>)) {
    const item = itemsById.get(cid);
    if (item === undefined) continue;
    const rev = (revs as Record<string, unknown>)[cid];
    if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 1) continue;
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    if (!e.answer || typeof e.answer !== "object" || Array.isArray(e.answer)) continue;
    if (e.rewrite !== undefined && e.rewrite !== null && typeof e.rewrite !== "string") continue;
    if (e.ruled_at !== undefined && typeof e.ruled_at !== "string") continue;
    if (e.rev !== rev) continue;
    if (e.epistemic_mode !== snapshot.epistemic_mode) continue;
    if (rev < (nextRevs[cid] ?? 0)) continue;
    if (hashMap) {
      const stored = hashMap[cid];
      if (
        typeof stored === "string" &&
        typeof item.inputs_sha256 === "string" &&
        stored !== item.inputs_sha256
      ) {
        continue;
      }
    }
    if (
      typeof e.inputs_sha256 === "string" &&
      typeof item.inputs_sha256 === "string" &&
      e.inputs_sha256 !== item.inputs_sha256
    ) {
      continue;
    }
    nextAnswers[cid] = entry as SavedAnswerEntry;
    nextRevs[cid] = rev;
  }
  return { ...snapshot, answers: nextAnswers, revs: nextRevs };
}

export function createArtifactRulingChannel(
  claude: ClaudeRulingHost,
  rawPacket: RulingPacket,
  options: ArtifactRulingChannelOptions = {},
): RulingChannel {
  const expectedMode = options.expectedMode;
  const connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
  const now = options.now ?? (() => new Date().toISOString());
  const sha256Hex = options.sha256Hex ?? defaultSha256Hex;

  let snapshot: WorkbenchSnapshot | null = null;
  let status: ChannelStatus = "connecting";
  let epistemicMode: EpistemicMode = rawPacket.epistemic_mode;
  let readOnly = true;
  let accessNote = "Checking Artifact owner access…";
  let lastError: string | null = null;
  let viewerId: string | null = null;
  let db: ArtifactRulingDb | null = null;
  let destroyed = false;
  let unsubSnap: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  // Last entry this tab wrote per client_id, and items another tab has since changed.
  const lastSubmitted: Record<string, SavedAnswerEntry> = {};
  const conflicts = new Set<string>();
  const conflictMessage = (): string | null =>
    conflicts.size > 0
      ? `Another tab changed ${conflicts.size} item(s); showing the latest.`
      : null;

  try {
    snapshot = initialSnapshotFromPacket(rawPacket, expectedMode);
    epistemicMode = snapshot.epistemic_mode;
  } catch (err) {
    if (err instanceof BlindIsolationError) throw err;
    status = "error";
    lastError = refusalText(err);
    accessNote = lastError;
  }

  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  async function init(): Promise<void> {
    if (status === "error" || !snapshot) return;
    let user: ArtifactRulingUser | null | undefined;
    try {
      db = (await claude.use("db")) ?? null;
      user = (await claude.use("user")) ?? null;
    } catch {
      db = null;
      user = null;
    }
    if (destroyed) return;
    if (!db || !user) {
      status = "read-only";
      readOnly = true;
      accessNote =
        "Read-only: this view cannot save rulings. Open the page as a Claude Artifact to rule.";
      notify();
      return;
    }

    let owner = false;
    let uid: string | null = null;
    try {
      owner = (await user.isOwner()) === true;
      const rawId = await user.id();
      uid = typeof rawId === "string" && rawId.length > 0 ? rawId : null;
    } catch {
      owner = false;
      uid = null;
    }
    if (destroyed) return;

    viewerId = uid;
    const allowed = owner && Boolean(uid) && !rawPacket.read_only;
    readOnly = !allowed;
    accessNote = allowed
      ? ""
      : "Read-only: only the owner of this Artifact page can record rulings.";

    if (!owner) {
      // Non-owners see the embedded packet only; never subscribe.
      status = "read-only";
      notify();
      return;
    }

    timer = setTimeout(() => {
      if (!destroyed && status === "connecting") {
        status = "unreachable";
        lastError = "Timed out waiting for Artifact rulings snapshot";
        notify();
      }
    }, connectTimeoutMs);

    try {
      unsubSnap = db.collection(RULINGS_COLLECTION).onSnapshot(
        (snap) => {
          if (destroyed || !snapshot) return;
          if (!snap.metadata?.fromCache && timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
          if (snap.metadata?.fromCache) return;
          const nextAnswers: Record<string, SavedAnswerEntry> = { ...snapshot.answers };
          const nextRevs: Record<string, number> = { ...snapshot.revs };
          const seen = new Map<string, { rev: number; ruledAt: string }>();
          for (const doc of snap.docs) {
            const raw = doc.data();
            if (!raw || typeof raw !== "object") continue;
            const rec = raw as Record<string, unknown>;
            if (rec.packet_id !== snapshot.packet_id) continue;
            const cid =
              typeof rec.client_id === "string"
                ? rec.client_id
                : typeof rec.item_id === "string"
                  ? rec.item_id
                  : "";
            if (!cid || !rec.answer || typeof rec.answer !== "object") continue;
            if (rec.epistemic_mode !== undefined && rec.epistemic_mode !== epistemicMode) continue;
            const rev = typeof rec.rev === "number" && Number.isInteger(rec.rev) ? rec.rev : 1;
            const ruledAtStr = typeof rec.ruled_at === "string" ? rec.ruled_at : "";
            // Within one snapshot, equal revs resolve by later ruled_at (order-independent).
            const prior = seen.get(cid);
            if (
              prior &&
              (rev < prior.rev || (rev === prior.rev && ruledAtStr <= prior.ruledAt))
            ) {
              continue;
            }
            if (rev < (nextRevs[cid] ?? 0)) continue;
            seen.set(cid, { rev, ruledAt: ruledAtStr });
            const answerObj = rec.answer as Record<string, unknown>;
            const skipped = rec.skipped === true || answerObj.skipped === true;
            const entry: SavedAnswerEntry = {
              answer: answerObj,
              rewrite: typeof rec.rewrite === "string" ? rec.rewrite : null,
              ruled_at: typeof rec.ruled_at === "string" ? rec.ruled_at : undefined,
              rev,
              ...(skipped ? { skipped: true } : {}),
              epistemic_mode: epistemicMode,
            };
            const mine = lastSubmitted[cid];
            if (mine) {
              const same =
                JSON.stringify(mine.answer) === JSON.stringify(entry.answer) &&
                (mine.rewrite ?? null) === (entry.rewrite ?? null) &&
                Boolean(mine.skipped) === Boolean(entry.skipped);
              if (same) conflicts.delete(cid);
              else conflicts.add(cid);
            }
            nextAnswers[cid] = entry;
            nextRevs[cid] = rev;
          }
          snapshot = {
            ...snapshot,
            answers: nextAnswers,
            revs: nextRevs,
          };
          status = readOnly ? "read-only" : "live";
          lastError = conflictMessage();
          notify();
        },
        (err) => {
          if (destroyed) return;
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
          readOnly = true;
          status = "unreachable";
          const code =
            err && typeof err === "object" && "code" in err
              ? String((err as { code: unknown }).code)
              : "unavailable";
          lastError = `Artifact rulings unavailable (${code})`;
          accessNote = lastError;
          notify();
        },
      );
    } catch (err) {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      status = "unreachable";
      readOnly = true;
      lastError = refusalText(err);
      accessNote = lastError;
      notify();
    }
  }

  void init();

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
    get conflicts(): ReadonlySet<string> {
      return conflicts;
    },
    get snapshot(): WorkbenchSnapshot | null {
      return snapshot;
    },
    async submitRule(submission: RuleSubmission): Promise<RuleResult> {
      if (!db || readOnly || !viewerId || !snapshot) {
        return {
          ok: false,
          reason: "owner_confirmation_required",
          error: accessNote || "Artifact page is read-only",
        };
      }
      if (submission.packet_id !== snapshot.packet_id) {
        return {
          ok: false,
          reason: "packet_mismatch",
          error: "Packet ID does not match active Artifact packet",
        };
      }
      const prevRev = snapshot.revs[submission.client_id] ?? 0;
      if (submission.expected_rev !== prevRev) {
        return {
          ok: false,
          reason: "rev_conflict",
          error: `Expected rev ${submission.expected_rev}, current rev is ${prevRev}`,
        };
      }
      const newRev = prevRev + 1;
      const ruledAt = now();
      const record: Record<string, unknown> = {
        item_id: submission.client_id,
        client_id: submission.client_id,
        packet_id: snapshot.packet_id,
        inputs_sha256: submission.inputs_sha256,
        answer: submission.answer,
        rewrite: submission.rewrite ?? null,
        viewer_id: viewerId,
        ruled_at: ruledAt,
        rev: newRev,
        epistemic_mode: epistemicMode,
        ...(submission.answer.skipped === true ? { skipped: true } : {}),
      };
      try {
        const docId = (
          await sha256Hex(`${snapshot.packet_id}\u001f${submission.client_id}`)
        ).slice(0, 32);
        await db.doc(`${RULINGS_COLLECTION}/${docId}`).set(record);
        snapshot = {
          ...snapshot,
          answers: {
            ...snapshot.answers,
            [submission.client_id]: {
              answer: submission.answer,
              rewrite: submission.rewrite ?? null,
              ruled_at: ruledAt,
              rev: newRev,
              ...(submission.answer.skipped === true ? { skipped: true } : {}),
              epistemic_mode: epistemicMode,
            },
          },
          revs: {
            ...snapshot.revs,
            [submission.client_id]: newRev,
          },
        };
        lastSubmitted[submission.client_id] = snapshot.answers[submission.client_id]!;
        conflicts.delete(submission.client_id);
        lastError = conflictMessage();
        notify();
        return { ok: true, new_rev: newRev };
      } catch (err) {
        const msg = refusalText(err);
        lastError = `Failed to save ruling (${msg})`;
        notify();
        return { ok: false, reason: "artifact_write_failed", error: msg };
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
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      unsubSnap?.();
      unsubSnap = null;
      listeners.clear();
    },
  };
}

/**
 * Offline Path B fallback channel (in-memory + labels.json export).
 */
export function createOfflineSheetChannel(
  rawPacket: RulingPacket,
  expectedMode?: EpistemicMode,
): RulingChannel {
  let snapshot: WorkbenchSnapshot | null = null;
  let status: ChannelStatus = "offline";
  let lastError: string | null = null;
  let accessNote = "Offline sheet mode: save rulings locally, then download labels.json to import.";
  const listeners = new Set<() => void>();

  const storageKey = `doquet:offline:${rawPacket.packet_id}`;

  try {
    snapshot = initialSnapshotFromPacket(rawPacket, expectedMode);
    snapshot = restoreOffline(snapshot, storageKey);
  } catch (err) {
    status = "error";
    lastError = refusalText(err);
    accessNote = lastError;
  }

  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  return {
    get status(): ChannelStatus {
      return status;
    },
    get epistemicMode(): EpistemicMode {
      return snapshot?.epistemic_mode ?? rawPacket.epistemic_mode;
    },
    get readOnly(): boolean {
      return status === "error" || Boolean(rawPacket.read_only);
    },
    get canRule(): boolean {
      return status === "offline" && !rawPacket.read_only;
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
      if (!snapshot || status === "error") {
        return { ok: false, reason: "invalid_state", error: accessNote };
      }
      if (rawPacket.read_only) {
        return { ok: false, reason: "read_only", error: "Packet is read-only" };
      }
      const prevRev = snapshot.revs[submission.client_id] ?? 0;
      if (submission.expected_rev !== prevRev) {
        return {
          ok: false,
          reason: "rev_conflict",
          error: `Expected rev ${submission.expected_rev}, current rev is ${prevRev}`,
        };
      }
      const newRev = prevRev + 1;
      const ruledAt = new Date().toISOString();
      snapshot = {
        ...snapshot,
        answers: {
          ...snapshot.answers,
          [submission.client_id]: {
            answer: submission.answer,
            rewrite: submission.rewrite ?? null,
            ruled_at: ruledAt,
            rev: newRev,
            ...(submission.answer.skipped === true ? { skipped: true } : {}),
            epistemic_mode: snapshot.epistemic_mode,
          },
        },
        revs: {
          ...snapshot.revs,
          [submission.client_id]: newRev,
        },
      };
      persistOffline(snapshot, storageKey);
      notify();
      return { ok: true, new_rev: newRev };
    },
    downloadLabels(): void {
      if (!snapshot || typeof document === "undefined") return;
      const rulings = Object.entries(snapshot.answers).map(([cid, entry]) => ({
        item_id: cid,
        client_id: cid,
        answer: entry.answer,
        rewrite: entry.rewrite ?? null,
        viewer_id: null,
        ruled_at: entry.ruled_at ?? new Date().toISOString(),
        doc_version: entry.rev ?? 1,
        source_path: "sheet",
      }));
      const body = JSON.stringify({ packet_id: snapshot.packet_id, rulings }, null, 2) + "\n";
      const blob = new Blob([body], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "labels.json";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy(): void {
      listeners.clear();
    },
  };
}
