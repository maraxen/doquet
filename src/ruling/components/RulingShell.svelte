<script lang="ts">
  import { onMount } from "svelte";
  import { assertBlindSafePacket, BLIND_REFUSAL_TEXT, refusalText } from "../blind-filter";
  import { readEmbeddedPacket, readWorkbenchApiMeta } from "../channel-factory";
  import { loadPacket } from "../v2/load";
  import type { LoadError, PacketV2 } from "../v2/types";
  import V2Shell from "../v2/V2Shell.svelte";

  let errorMsg = $state<string | null>(null);
  let v2Packet = $state<PacketV2 | null>(null);
  let v2Translated = $state(false);
  let loadErrors = $state<LoadError[] | null>(null);

  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function loadErrorMessage(err: LoadError): string {
    if (err.code === "blind_leak") return BLIND_REFUSAL_TEXT;
    return err.message;
  }

  /**
   * Every packet, v1 or doquet/2, goes through loadPacket. A v1 blind packet
   * still passes the v1 blind gate first so a forbidden key is refused rather
   * than dropped by the translator.
   */
  function acceptRaw(raw: unknown): void {
    let input = raw;
    if (isRecord(raw) && raw.schema !== "doquet/2" && raw.epistemic_mode === "blind") {
      input = assertBlindSafePacket(raw as never);
    }
    const loaded = loadPacket(input);
    if (!loaded.ok) {
      loadErrors = loaded.errors;
      return;
    }
    v2Packet = loaded.packet;
    v2Translated = loaded.translated;
  }

  /**
   * Embedded packets are validated synchronously, before V2Shell mounts: a blind
   * packet is projected through the one blind gate here, so a bad item becomes the
   * error banner instead of a throw inside the shell.
   */
  function resolveEmbedded(): boolean {
    try {
      const read = readEmbeddedPacket();
      if (read.kind === "invalid") throw new Error(read.error);
      if (read.kind !== "packet") return false;
      acceptRaw(read.packet);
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
        acceptRaw(await res.json());
      }
    } catch (err) {
      errorMsg = refusalText(err);
    }
  }

  onMount(() => {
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
  <V2Shell packet={v2Packet} translated={v2Translated} />
{:else}
  <div class="wb-banner" role="status">Loading workbench…</div>
{/if}
