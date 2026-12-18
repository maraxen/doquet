<script lang="ts">
  import { isSafeUrl } from "../load";

  interface Props {
    items?: unknown;
  }

  let { items }: Props = $props();

  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function evidenceText(item: unknown): string {
    if (typeof item === "string") return item;
    if (!isRecord(item)) return item == null ? "" : String(item);
    if (typeof item.label === "string") return item.label;
    if (typeof item.path === "string" && (typeof item.line === "number" || typeof item.line === "string")) {
      return `${item.path}:${item.line}`;
    }
    if (typeof item.path === "string") return item.path;
    if (typeof item.commit === "string") return item.commit;
    if (typeof item.url === "string") return item.url;
    return JSON.stringify(item);
  }

  function evidenceUrl(item: unknown): string | null {
    if (typeof item === "string" && isSafeUrl(item)) return item;
    if (isRecord(item) && typeof item.url === "string" && isSafeUrl(item.url)) return item.url;
    return null;
  }

  const list = $derived(Array.isArray(items) ? items : []);
</script>

<ul class="a2ui-evidence">
  {#each list as item, i (i)}
    {@const href = evidenceUrl(item)}
    {@const text = evidenceText(item)}
    <li>
      {#if href}
        <a {href} rel="noopener noreferrer" target="_blank">{text}</a>
      {:else}
        {text}
      {/if}
    </li>
  {/each}
</ul>
