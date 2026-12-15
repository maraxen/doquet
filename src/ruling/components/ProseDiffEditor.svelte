<script lang="ts">
  import { computeWordDiff } from "../word-diff";

  interface Props {
    original: string;
    rewrite: string;
    disabled?: boolean;
    onChange: (value: string) => void;
    textareaEl?: HTMLTextAreaElement | null;
  }

  let {
    original,
    rewrite,
    disabled = false,
    onChange,
    textareaEl = $bindable(null),
  }: Props = $props();

  const trimmedRewrite = $derived(rewrite.trim());
  const hasDiff = $derived(trimmedRewrite.length > 0 && trimmedRewrite !== original.trim());
  const tokens = $derived(hasDiff ? computeWordDiff(original, trimmedRewrite) : []);
</script>

<div class="wb-rewrite-grid">
  <div class="wb-rewrite-pane">
    <div class="wb-pane-label">Original text</div>
    <div class="wb-original-text">{original}</div>
  </div>
  <div class="wb-rewrite-pane">
    <label class="wb-pane-label" for="wb-rewrite-input">Owner rewrite (optional, <kbd>r</kbd> to edit)</label>
    <textarea
      id="wb-rewrite-input"
      bind:this={textareaEl}
      class="wb-textarea"
      rows="4"
      value={rewrite}
      {disabled}
      placeholder="Optional rewritten sentence…"
      oninput={(e) => onChange((e.currentTarget as HTMLTextAreaElement).value)}
    ></textarea>
  </div>
</div>

{#if hasDiff}
  <div class="wb-diff-preview" aria-label="Word diff preview">
    <span class="wb-pane-label">Diff preview</span>
    <p class="wb-diff-line">
      {#each tokens as tok, i (i)}
        {#if tok.kind === "equal"}
          <span>{tok.text}</span>
        {:else if tok.kind === "del"}
          <del class="wb-diff-del">{tok.text}</del>
        {:else}
          <ins class="wb-diff-ins">{tok.text}</ins>
        {/if}
      {/each}
    </p>
  </div>
{/if}
