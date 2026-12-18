<script lang="ts">
  import type { ItemSurface } from "../surface";
  import NodeView from "./NodeView.svelte";

  interface Props {
    surface: ItemSurface;
    when?: unknown;
    child?: unknown;
  }

  let { surface, when, child }: Props = $props();
</script>

{#if when && typeof child === "string" && child !== ""}
  <NodeView {surface} id={child} />
{/if}
