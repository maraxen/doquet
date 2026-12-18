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
  let status = $state("");

  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function actionName(value: unknown): string | undefined {
    if (typeof value === "string") return value;
    if (!isRecord(value)) return undefined;
    if (isRecord(value.event) && typeof value.event.name === "string") {
      return value.event.name;
    }
    if (typeof value.name === "string") return value.name;
    return undefined;
  }

  async function copyText(): Promise<void> {
    const value = typeof text === "string" ? text : text == null ? "" : String(text);
    status = "";
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(value);
      }
    } catch {
      status = "Couldn't copy";
      return;
    }
    if (actionName(action) === "copy") {
      surface.dispatch(id, { event: { name: "copy", context: { text: value } } });
    }
  }
</script>

<button type="button" class="a2ui-copy" onclick={() => void copyText()}>{caption}</button>
{#if status}
  <span class="a2ui-copy-status">{status}</span>
{/if}
