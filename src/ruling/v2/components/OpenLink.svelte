<script lang="ts">
  import { isSafeUrl } from "../load";
  import type { ItemSurface } from "../surface";

  interface Props {
    surface: ItemSurface;
    id: string;
    url?: unknown;
    label?: unknown;
    action?: unknown;
  }

  let { surface, id, url, label, action }: Props = $props();
  const href = $derived(typeof url === "string" && isSafeUrl(url) ? url : null);
  const text = $derived(typeof label === "string" ? label : label == null ? "" : String(label));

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

  function onOpen(): void {
    if (href === null) return;
    if (actionName(action) !== "open") return;
    surface.dispatch(id, { event: { name: "open", context: { url: href } } });
  }
</script>

{#if href}
  <a {href} rel="noopener noreferrer" target="_blank" onclick={onOpen}>{text}</a>
{:else}
  {text}
{/if}
