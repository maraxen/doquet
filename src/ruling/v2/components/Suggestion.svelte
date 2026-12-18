<script lang="ts">
  import type { ItemSurface } from "../surface";

  interface Props {
    surface: ItemSurface;
    value?: unknown;
    text?: unknown;
  }

  let { surface, value, text }: Props = $props();

  function isRecord(rec: unknown): rec is Record<string, unknown> {
    return rec !== null && typeof rec === "object" && !Array.isArray(rec);
  }

  const ruling = $derived(surface.model.data.ruling);
  const ruled = $derived(isRecord(ruling) && ruling.status === "ruled");
  const agrees = $derived(
    ruled &&
      value !== undefined &&
      isRecord(ruling) &&
      ruling.value === value,
  );
  const suggestionText = $derived(typeof text === "string" ? text : "");
</script>

<div class="a2ui-suggestion">
  {#if suggestionText !== ""}
    <p class="a2ui-suggestion-text">{suggestionText}</p>
  {/if}
  {#if ruled}
    <div
      class="a2ui-just-ruled"
      data-suggestion-agreement={agrees ? "agree" : "differ"}
    >
      <strong>Just ruled</strong>
      {#if suggestionText !== ""}
        <span class="a2ui-just-ruled-suggestion">{suggestionText}</span>
      {/if}
      <span class="a2ui-just-ruled-agreement">{agrees ? "agreed" : "differed"}</span>
    </div>
    {#if agrees}
      <span class="wb-chip a2ui-suggestion-chip">Matches the agent</span>
    {:else}
      <span class="wb-chip a2ui-suggestion-chip">Differs from the agent</span>
    {/if}
  {/if}
</div>
