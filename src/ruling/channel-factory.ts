import {
  createArtifactRulingChannel,
  createOfflineSheetChannel,
  type ClaudeRulingHost,
} from "./ArtifactRulingChannel";
import { createLocalRulingChannel } from "./LocalRulingChannel";
import type { EpistemicMode, RulingChannel, RulingPacket } from "./types";

declare global {
  interface Window {
    claude?: ClaudeRulingHost;
  }
}

export type EmbeddedPacketResult =
  | { kind: "none" }
  | { kind: "runtime" }
  | { kind: "packet"; packet: RulingPacket }
  | { kind: "invalid"; error: string };

export function readEmbeddedPacket(doc?: Document): EmbeddedPacketResult {
  const d = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!d) return { kind: "none" };
  const el = d.getElementById("mrx-ruling-packet");
  if (!el) return { kind: "none" };
  const raw = el.textContent?.trim() ?? "";
  if (!raw) return { kind: "none" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { kind: "invalid", error: `invalid_packet: embedded packet is not valid JSON (${why})` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { kind: "invalid", error: "invalid_packet: embedded packet is not a JSON object" };
  }
  if ((parsed as { shell_mode?: unknown }).shell_mode === "runtime") return { kind: "runtime" };
  return { kind: "packet", packet: parsed as RulingPacket };
}

export function readWorkbenchApiMeta(doc?: Document): string | null {
  const d = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!d) return null;
  const meta = d.querySelector('meta[name="mrx:workbench-api"], meta[name="mrx:review-api"]');
  const content = meta?.getAttribute("content")?.trim() ?? "";
  if (!content) return null;
  if (!/^\/(?!\/)[^\s?#\\]*$/.test(content)) return null;
  return content;
}

export function createRulingChannelForRuntime(options: {
  expectedMode?: EpistemicMode;
  initialPacket?: RulingPacket | null;
} = {}): RulingChannel {
  let embedded: RulingPacket | null = options.initialPacket ?? null;
  if (!embedded) {
    const read = readEmbeddedPacket();
    if (read.kind === "invalid") throw new Error(read.error);
    embedded = read.kind === "packet" ? read.packet : null;
  }
  const claude = typeof window !== "undefined" ? window.claude : undefined;

  if (claude && typeof claude.use === "function" && embedded) {
    return createArtifactRulingChannel(claude, embedded, {
      expectedMode: options.expectedMode,
    });
  }

  const apiMeta = readWorkbenchApiMeta();
  if (apiMeta || !embedded) {
    const apiBase =
      apiMeta && apiMeta !== "/api"
        ? apiMeta
        : "/api/workbench";
    return createLocalRulingChannel({
      apiBase,
      expectedMode: options.expectedMode,
      initialPacket: embedded,
    });
  }

  return createOfflineSheetChannel(embedded, options.expectedMode);
}
