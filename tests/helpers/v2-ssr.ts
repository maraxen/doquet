import { render } from "svelte/server";
import { loadPacket } from "../../src/ruling/v2/load";
import { savedAnswersOf } from "../../src/ruling/v2/shell-save";
import type { PacketV2, RulingState } from "../../src/ruling/v2/types";

export function loadOrThrow(raw: unknown): PacketV2 {
  const loaded = loadPacket(raw);
  if (!loaded.ok) {
    throw new Error(loaded.errors.map((err) => err.message).join("; "));
  }
  return loaded.packet;
}

export function withStackView(packet: PacketV2): PacketV2 {
  return {
    ...packet,
    views: [{ id: "stack", type: "stack" }],
    default_view: "stack",
  };
}

export async function renderV2Shell(packet: PacketV2, touch = false): Promise<string> {
  const { registerAnswerSurfaces } = await import("../../src/ruling/v2/components/answers");
  const { default: V2Shell } = await import("../../src/ruling/v2/V2Shell.svelte");
  registerAnswerSurfaces();
  return render(V2Shell, { props: { packet, touch } }).body;
}

export async function renderV2List(packet: PacketV2, touch = false): Promise<string> {
  const shown: PacketV2 = {
    ...packet,
    views: [{ id: "list", type: "list" }],
    default_view: "list",
  };
  return renderV2Shell(shown, touch);
}

export async function renderV2Cards(packet: PacketV2, ruled = false): Promise<string> {
  const { registerAnswerSurfaces } = await import("../../src/ruling/v2/components/answers");
  const { createItemSurface } = await import("../../src/ruling/v2/surface");
  const { default: A2uiCard } = await import("../../src/ruling/v2/components/A2uiCard.svelte");
  registerAnswerSurfaces();
  const answers = savedAnswersOf(packet);
  const parts: string[] = [];
  for (const item of packet.items) {
    const surface = createItemSurface(item, { mode: packet.epistemic_mode, onAction: () => {} });
    if (ruled) {
      const entry = answers[item.item_id];
      if (entry?.answer) {
        const skipped = entry.answer.skipped === true || entry.skipped === true;
        surface.setRuling({
          status: skipped ? "skipped" : "ruled",
          value: skipped
            ? null
            : (entry.answer.value ??
              entry.answer.classification ??
              entry.answer.action ??
              entry.answer.tags ??
              null),
        });
      } else {
        surface.setRuling({ status: "ruled", value: null });
      }
    }
    parts.push(render(A2uiCard, { props: { surface } }).body);
  }
  return parts.join("\n");
}

export async function renderPacketHtml(
  raw: unknown,
  opts: { stack?: boolean; ruledCards?: boolean; touch?: boolean } = {},
): Promise<{
  packet: PacketV2;
  html: string;
}> {
  const packet = loadOrThrow(raw);
  const shown = opts.stack === false ? packet : withStackView(packet);
  const shell = await renderV2Shell(shown, opts.touch === true);
  const cards = await renderV2Cards(packet, opts.ruledCards === true);
  return { packet, html: `${shell}\n${cards}` };
}

export function rulingState(status: RulingState["status"], value: unknown = null): RulingState {
  return { status, value };
}
