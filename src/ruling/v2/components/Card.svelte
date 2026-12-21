<script lang="ts">
  import { childIds } from "../child-ids";
  import type { ItemSurface } from "../surface";
  import NodeView from "./NodeView.svelte";

  interface Props {
    surface: ItemSurface;
    id: string;
    title?: unknown;
    children?: unknown;
    ancestors?: string[];
    actionsLocked?: boolean;
  }

  let { surface, title, children, ancestors = [], actionsLocked = false }: Props = $props();
  const ids = $derived(childIds(children));
</script>

<article class="a2ui-card">
  {#if typeof title === "string" && title !== ""}
    <h2 class="a2ui-card-title">{title}</h2>
  {/if}
  {#each ids as childId (childId)}
    <NodeView {surface} id={childId} {ancestors} {actionsLocked} />
  {/each}
</article>
