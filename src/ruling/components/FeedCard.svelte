<script lang="ts" generics="T">
  // One card in the feed. The select button wraps the row content; the verdicts, when given, sit
  // after it as a sibling inside the article, never inside the button (no nested interactive content).
  import type { Snippet } from "svelte";

  interface Props {
    item: T;
    current: boolean;
    blind: boolean;
    /** An `--identity-N` custom property reference, or null (always null on blind pages). */
    identity: string | null;
    /** Position in the list, for the alternating corner radius. */
    index: number;
    onSelect: () => void;
    body: Snippet;
    /** A control that sits beside the select button (a checkbox, say). */
    action?: Snippet;
    verdicts?: Snippet;
  }

  let { current, blind, identity, index, onSelect, body, action, verdicts }: Props = $props();
</script>

<article class={`rl-card ${index % 2 === 0 ? "rl-card-a" : "rl-card-b"}`} class:rl-card-current={current}>
  {#if !blind && identity}
    <span class="rl-identity" style:--identity={identity} aria-hidden="true"></span>
  {/if}
  {#if action}
    <div class="rl-card-action">{@render action()}</div>
  {/if}
  <div class="rl-card-main">
    <button
      type="button"
      class="rl-card-btn wb-queue-item-btn"
      aria-current={current ? "true" : undefined}
      onclick={onSelect}
    >
      {@render body()}
    </button>
    {#if current && verdicts}
      <div class="rl-card-choices">{@render verdicts()}</div>
    {/if}
  </div>
</article>
