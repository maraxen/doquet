<script lang="ts">
  import { childIds } from "../child-ids";
  import type { ItemSurface } from "../surface";
  import NodeView from "./NodeView.svelte";

  interface Props {
    surface: ItemSurface;
    id: string;
    title?: unknown;
    children?: unknown;
  }

  let { surface, title, children }: Props = $props();
  const ids = $derived(childIds(children));
</script>

<section class="a2ui-section">
  {#if typeof title === "string" && title !== ""}
    <h3 class="a2ui-section-title">{title}</h3>
  {/if}
  {#each ids as childId (childId)}
    <NodeView {surface} id={childId} />
  {/each}
</section>
