<script lang="ts">
  interface Props {
    text?: unknown;
  }

  let { text }: Props = $props();
</script>

<p class="a2ui-text">{typeof text === "string" ? text : text == null ? "" : String(text)}</p>
