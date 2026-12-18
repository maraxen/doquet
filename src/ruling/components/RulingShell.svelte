<script lang="ts">
  import { assertBlindSafePacket, BLIND_REFUSAL_TEXT, refusalText } from "../blind-filter";
  import { readEmbeddedPacket, readWorkbenchApiMeta } from "../channel-factory";
  import type { EpistemicMode, RulingPacket } from "../types";
  import { loadPacket } from "../v2/load";
  import type { LoadError, PacketV2 } from "../v2/types";
  import V2Shell from "../v2/V2Shell.svelte";

  type WorkbenchCtor = typeof import("./BlindWorkbench.svelte").default | typeof import("./TriageWorkbench.svelte").default;

  let mode = $state<EpistemicMode | null>(null);
  let loadedPacket = $state<RulingPacket | null>(null);
  let errorMsg = $state<string | null>(null);
  let ActiveComponent = $state<WorkbenchCtor | null>(null);
  let v2Packet = $state<PacketV2 | null>(null);
  let loadErrors = $state<LoadError[] | null>(null);

  function isDoquet2(raw: unknown): boolean {
    return Boolean(raw && typeof raw === "object" && !Array.isArray(raw) && (raw as { schema?: unknown }).schema === "doquet/2");
  }

  function acceptV2(raw: unknown): boolean {
    const loaded = loadPacket(raw);
    if (!loaded.ok) {
      loadErrors = loaded.errors;
      return true;
    }
    v2Packet = loaded.packet;
    return true;
  }

  function loadErrorMessage(err: LoadError): string {
    if (err.code === "blind_leak") return BLIND_REFUSAL_TEXT;
    return err.message;
  }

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
      if (isDoquet2(embedded)) return acceptV2(embedded);
      if (embedded.epistemic_mode !== "blind" && embedded.epistemic_mode !== "triage") {
        throw new Error(`epistemic_mode_mismatch: unsupported mode ${String(embedded.epistemic_mode)}`);
      }
      loadedPacket = embedded.epistemic_mode === "blind" ? assertBlindSafePacket(embedded) : embedded;
      mode = embedded.epistemic_mode;
      return true;
    } catch (err) {
      errorMsg = refusalText(err);
      return true;
    }
  }

  const embeddedResolved = resolveEmbedded();

  async function resolveRuntime(): Promise<void> {
    if (errorMsg || loadErrors || v2Packet) return;
    try {
      if (!embeddedResolved) {
        const apiMeta = readWorkbenchApiMeta();
        const apiBase = apiMeta && apiMeta !== "/api" ? apiMeta : "/api/workbench";
        const res = await fetch(`${apiBase}/packet`, { credentials: "same-origin" });
        if (!res.ok) {
          throw new Error(`Failed to fetch workbench packet (${res.status})`);
        }
        const snap = (await res.json()) as { epistemic_mode?: unknown; schema?: unknown };
        if (isDoquet2(snap)) {
          acceptV2(snap);
          return;
        }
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
      errorMsg = refusalText(err);
    }
  }

  let runtimeStarted = false;
  $effect(() => {
    if (runtimeStarted) return;
    runtimeStarted = true;
    void resolveRuntime();
  });
</script>

{#if loadErrors}
  <div class="wb-banner bad" role="alert">
    {#each loadErrors as err, i (i)}
      <div>{loadErrorMessage(err)}</div>
      {#if err.code !== "blind_leak"}
        <div class="wb-muted">{err.path}</div>
      {/if}
    {/each}
  </div>
{:else if errorMsg}
  <div class="wb-banner bad" role="alert">{errorMsg}</div>
{:else if v2Packet}
  <V2Shell packet={v2Packet} />
{:else if ActiveComponent}
  <ActiveComponent initialPacket={loadedPacket} />
{:else}
  <div class="wb-banner" role="status">Loading workbench…</div>
{/if}
