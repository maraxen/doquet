<script lang="ts">
  import { onMount } from "svelte";
  import { assertBlindSafePacket } from "../blind-filter";
  import { readEmbeddedPacket, readWorkbenchApiMeta } from "../channel-factory";
  import type { EpistemicMode, RulingPacket } from "../types";

  type WorkbenchCtor = typeof import("./BlindWorkbench.svelte").default | typeof import("./TriageWorkbench.svelte").default;

  let mode = $state<EpistemicMode | null>(null);
  let loadedPacket = $state<RulingPacket | null>(null);
  let errorMsg = $state<string | null>(null);
  let ActiveComponent = $state<WorkbenchCtor | null>(null);

  /**
   * Embedded packets are validated synchronously, before any workbench mounts: a blind
   * packet is projected through the one blind gate here, so a bad item becomes the error
   * banner instead of a throw inside the workbench's initialisation.
   */
  function resolveEmbedded(): boolean {
    try {
      const read = readEmbeddedPacket();
      if (read.kind === "invalid") throw new Error(read.error);
      if (read.kind !== "packet") return false;
      const embedded = read.packet;
      if (embedded.epistemic_mode !== "blind" && embedded.epistemic_mode !== "triage") {
        throw new Error(`epistemic_mode_mismatch: unsupported mode ${String(embedded.epistemic_mode)}`);
      }
      loadedPacket = embedded.epistemic_mode === "blind" ? assertBlindSafePacket(embedded) : embedded;
      mode = embedded.epistemic_mode;
      return true;
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
      return true;
    }
  }

  const embeddedResolved = resolveEmbedded();

  async function resolveRuntime(): Promise<void> {
    if (errorMsg) return;
    try {
      if (!embeddedResolved) {
        const apiMeta = readWorkbenchApiMeta();
        const apiBase = apiMeta && apiMeta !== "/api" ? apiMeta : "/api/workbench";
        const res = await fetch(`${apiBase}/packet`, { credentials: "same-origin" });
        if (!res.ok) {
          throw new Error(`Failed to fetch workbench packet (${res.status})`);
        }
        const snap = (await res.json()) as { epistemic_mode?: unknown };
        if (snap.epistemic_mode !== "blind" && snap.epistemic_mode !== "triage") {
          throw new Error(`epistemic_mode_mismatch: unsupported mode ${String(snap.epistemic_mode)}`);
        }
        mode = snap.epistemic_mode;
      }

      if (mode === "blind") {
        const mod = await import("./BlindWorkbench.svelte");
        ActiveComponent = mod.default;
      } else {
        const mod = await import("./TriageWorkbench.svelte");
        ActiveComponent = mod.default;
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    }
  }

  onMount(() => {
    void resolveRuntime();
  });
</script>

{#if errorMsg}
  <div class="wb-banner bad" role="alert">{errorMsg}</div>
{:else if ActiveComponent}
  <ActiveComponent initialPacket={loadedPacket} />
{:else}
  <div class="wb-banner" role="status">Loading workbench…</div>
{/if}
