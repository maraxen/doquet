<script lang="ts">
  import type { WaiverPreview } from "../types";

  interface Props {
    waivers: WaiverPreview[];
  }

  let { waivers }: Props = $props();
  let copiedIndex = $state<number | null>(null);

  async function copyCommand(cmd: string, idx: number): Promise<void> {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(cmd);
      }
      copiedIndex = idx;
      setTimeout(() => {
        if (copiedIndex === idx) copiedIndex = null;
      }, 2000);
    } catch {
      copiedIndex = null;
    }
  }
</script>

{#if waivers.length > 0}
  <section class="wb-waivers-box" aria-label="Waivers preview (CLI-only)">
    <div class="wb-queue-head" style="padding: 0 0 6px; border-bottom: 1px solid var(--rule);">
      <strong>Waivers preview (read-only · run in terminal with ! prefix)</strong>
      <span class="wb-muted">{waivers.length} waiver(s)</span>
    </div>
    {#each waivers as w, idx (`${w.code}:${w.target}:${w.content_hash}`)}
      <div class="wb-waiver-row">
        <div style="display: flex; flex-direction: column; gap: 4px; min-width: 0;">
          <div class="wb-queue-row-meta">
            <span class="wb-chip warn">{w.code}</span>
            <span class="wb-chip">{w.target}</span>
            <span class="wb-muted">{w.content_hash.slice(0, 12)}</span>
          </div>
          {#if w.reason}
            <div class="wb-muted">{w.reason}</div>
          {/if}
          <code class="wb-cmd-code">{w.command}</code>
        </div>
        <button
          type="button"
          class="wb-btn-sm"
          onclick={() => void copyCommand(w.command, idx)}
        >
          {copiedIndex === idx ? "Copied" : "Copy command"}
        </button>
      </div>
    {/each}
  </section>
{/if}
