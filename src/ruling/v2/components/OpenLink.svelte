<script lang="ts">
  import { isSafeUrl } from "../load";

  interface Props {
    url?: unknown;
    label?: unknown;
  }

  let { url, label }: Props = $props();
  const href = $derived(typeof url === "string" && isSafeUrl(url) ? url : null);
  const text = $derived(typeof label === "string" ? label : label == null ? "" : String(label));
</script>

{#if href}
  <a {href} rel="noopener noreferrer" target="_blank">{text}</a>
{:else}
  {text}
{/if}
