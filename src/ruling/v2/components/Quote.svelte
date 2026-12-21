<script lang="ts">
  interface Props {
    text?: unknown;
    cite?: unknown;
  }

  let { text, cite }: Props = $props();
</script>

<blockquote class="a2ui-quote">
  <p>{typeof text === "string" ? text : text == null ? "" : String(text)}</p>
  {#if typeof cite === "string" && cite !== ""}
    <cite>{cite}</cite>
  {/if}
</blockquote>
