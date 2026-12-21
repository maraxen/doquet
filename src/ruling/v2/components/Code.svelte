<script lang="ts">
  interface Props {
    text?: unknown;
    language?: unknown;
  }

  let { text, language }: Props = $props();
  const className = $derived(
    typeof language === "string" && language !== "" ? `language-${language}` : undefined,
  );
</script>

<pre class="a2ui-code"><code class={className}>{typeof text === "string" ? text : text == null ? "" : String(text)}</code></pre>
