<script lang="ts">
  import type { ItemSurface } from "../surface";
  import NodeView from "./NodeView.svelte";

  interface Props {
    surface: ItemSurface;
    when?: unknown;
    child?: unknown;
    ancestors?: string[];
    actionsLocked?: boolean;
  }

  let { surface, when, child, ancestors = [], actionsLocked = false }: Props = $props();
</script>

{#if when && typeof child === "string" && child !== ""}
  <NodeView {surface} id={child} {ancestors} {actionsLocked} />
{/if}
