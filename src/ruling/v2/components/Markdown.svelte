<script lang="ts">
  import { renderMarkdown } from "../markdown";

  interface Props {
    text?: unknown;
  }

  let { text }: Props = $props();
  const html = $derived(renderMarkdown(typeof text === "string" ? text : text == null ? "" : String(text)));
</script>

<div class="a2ui-markdown">{@html html}</div>
