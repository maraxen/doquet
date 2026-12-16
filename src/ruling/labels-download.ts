import type { ChannelStatus } from "./types";

/**
 * The labels.json download is offered only by the offline sheet channel, which is the one that
 * writes labels.json itself. Any other status, or a channel without the method, gets no button.
 * Both workbench pages use this one condition.
 */
export function canDownloadLabels(
  status: ChannelStatus,
  channel: { downloadLabels?: () => void } | null | undefined,
): boolean {
  return status === "offline" && typeof channel?.downloadLabels === "function";
}
