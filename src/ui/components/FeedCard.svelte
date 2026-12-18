<script lang="ts">
  // One card in the feed. The select button wraps the row content; the choices, when given, sit
  // after it as a sibling inside the article, never inside the button (no nested interactive content).
  import type { Snippet } from "svelte";

  interface Props {
    current: boolean;
    /** An `--identity-N` custom property reference for the colour rail, or null for none. */
    identity: string | null;
    /** Position in the list, for the alternating corner radius. */
    index: number;
    onSelect: () => void;
    body: Snippet;
    /** A control that sits beside the select button (a checkbox, say). */
    action?: Snippet;
    /** Shown under the current card's button (its choices, or an Open button). */
    choices?: Snippet;
    /** Extra classes for the select button. */
    buttonClass?: string;
  }

  let { current, identity, index, onSelect, body, action, choices, buttonClass = "" }: Props = $props();
</script>

<article class={`rl-card ${index % 2 === 0 ? "rl-card-a" : "rl-card-b"}`} class:rl-card-current={current}>
  {#if identity}
    <span class="rl-identity" style:--identity={identity} aria-hidden="true"></span>
  {/if}
  {#if action}
    <div class="rl-card-action">{@render action()}</div>
  {/if}
  <div class="rl-card-main">
    <button
      type="button"
      class={`rl-card-btn ${buttonClass}`.trim()}
      aria-current={current ? "true" : undefined}
      onclick={onSelect}
    >
      {@render body()}
    </button>
    {#if current && choices}
      <div class="rl-card-choices">{@render choices()}</div>
    {/if}
  </div>
</article>
