<script lang="ts">
  import type { ItemSurface } from "../surface";
  import NodeView from "./NodeView.svelte";

  interface Props {
    surface: ItemSurface;
    actionsLocked?: boolean;
  }

  let { surface, actionsLocked = false }: Props = $props();
</script>

<NodeView {surface} id="root" {actionsLocked} />
