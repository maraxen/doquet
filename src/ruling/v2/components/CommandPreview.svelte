<script lang="ts">
  import type { ItemSurface } from "../surface";

  interface Props {
    surface: ItemSurface;
    id: string;
  }

  let { surface }: Props = $props();

  const spec = $derived(surface.ruling);
  const command = $derived(
    spec.kind === "preview" && typeof spec.command === "string" ? spec.command.trim() : "",
  );
  const readOnly = $derived(spec.kind === "preview" && spec.read_only === true);
  let copied = $state(false);

  async function copyCommand(): Promise<void> {
    if (readOnly || command === "") return;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(command);
      }
      copied = true;
      setTimeout(() => {
        copied = false;
      }, 2000);
    } catch {
      copied = false;
    }
  }
</script>

{#if spec.kind === "preview"}
  {#if command !== ""}
    <div class="wb-waiver-row a2ui-command-preview">
      <div>
        <div class="wb-muted">Read-only CLI command (run with <code>!</code> prefix in terminal):</div>
        <code class="wb-cmd-code">{command}</code>
      </div>
      <button type="button" class="wb-btn-sm" disabled={readOnly} onclick={() => void copyCommand()}>
        {copied ? "Copied" : "Copy command"}
      </button>
    </div>
  {:else}
    <div class="wb-banner" role="status">
      Read-only audit item (already owner-confirmed).
    </div>
  {/if}
{/if}
