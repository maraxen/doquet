<script lang="ts">
  import type { ItemSurface } from "../surface";
  import NodeView from "./NodeView.svelte";

  interface Props {
    surface: ItemSurface;
  }

  let { surface }: Props = $props();
</script>

<NodeView {surface} id="root" />
