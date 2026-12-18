<script lang="ts">
  import type { ItemSurface } from "../surface";

  interface Props {
    surface: ItemSurface;
    id: string;
    text?: unknown;
    label?: unknown;
    action?: unknown;
  }

  let { surface, id, text, label, action }: Props = $props();
  const caption = $derived(typeof label === "string" ? label : label == null ? "Copy" : String(label));

  async function copyText(): Promise<void> {
    const value = typeof text === "string" ? text : text == null ? "" : String(text);
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(value);
    }
    if (action !== undefined) {
      surface.dispatch(id, action);
    }
  }
</script>

<button type="button" class="a2ui-copy" onclick={() => void copyText()}>{caption}</button>
