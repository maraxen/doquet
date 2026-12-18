<script lang="ts">
  import { computeWordDiff } from "../../word-diff";

  interface Props {
    before?: unknown;
    after?: unknown;
  }

  let { before, after }: Props = $props();
  const tokens = $derived(
    computeWordDiff(
      typeof before === "string" ? before : before == null ? "" : String(before),
      typeof after === "string" ? after : after == null ? "" : String(after),
    ),
  );
</script>

<p class="a2ui-diff wb-diff-line" aria-label="Word diff">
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
