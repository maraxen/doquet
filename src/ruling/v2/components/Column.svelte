<script lang="ts">
  import { childIds } from "../child-ids";
  import type { ItemSurface } from "../surface";
  import NodeView from "./NodeView.svelte";

  interface Props {
    surface: ItemSurface;
    id: string;
    children?: unknown;
    ancestors?: string[];
    actionsLocked?: boolean;
  }

  let { surface, children, ancestors = [], actionsLocked = false }: Props = $props();
  const ids = $derived(childIds(children));
</script>

<div class="a2ui-column">
  {#each ids as childId (childId)}
    <NodeView {surface} id={childId} {ancestors} {actionsLocked} />
  {/each}
</div>
