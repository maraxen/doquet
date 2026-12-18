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
</script>

<div class="a2ui-suggestion">
  {#if typeof text === "string" && text !== ""}
    <p class="a2ui-suggestion-text">{text}</p>
  {/if}
  {#if ruled}
    {#if agrees}
      <span class="wb-chip a2ui-suggestion-chip">Matches the agent</span>
    {:else}
      <span class="wb-chip a2ui-suggestion-chip">Differs from the agent</span>
    {/if}
  {/if}
</div>
