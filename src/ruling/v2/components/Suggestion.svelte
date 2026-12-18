<script lang="ts">
  import { resolveDynamic } from "../a2ui/resolve";
  import { rulingCatalog } from "../catalog";
  import type { ItemSurface } from "../surface";

  interface Props {
    surface: ItemSurface;
    value?: unknown;
    text?: unknown;
  }

  let { surface, text }: Props = $props();

  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  const ruling = $derived(surface.model.data.ruling);
  const ruled = $derived(isRecord(ruling) && ruling.status === "ruled");
  const agrees = $derived(
    resolveDynamic(
      {
        "@call": "agreesWithSuggestion",
        args: {
          ruling: { "@path": "/ruling" },
          suggested: { "@path": "/agent/suggested" },
        },
      },
      surface.model.data,
      rulingCatalog.functions,
    ) === true,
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
