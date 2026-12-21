<script lang="ts">
  import WaiversPreview from "../../components/WaiversPreview.svelte";
  import type { WaiverPreview } from "../../types";
  import type { ItemSurface } from "../surface";

  interface Props {
    surface: ItemSurface;
    id: string;
    items?: unknown;
  }

  let { items }: Props = $props();

  function isWaiver(value: unknown): value is WaiverPreview {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const row = value as Record<string, unknown>;
    return (
      typeof row.code === "string" &&
      typeof row.target === "string" &&
      typeof row.content_hash === "string" &&
      typeof row.command === "string"
    );
  }

  const waivers = $derived(Array.isArray(items) ? items.filter(isWaiver) : []);
</script>

<WaiversPreview {waivers} />
