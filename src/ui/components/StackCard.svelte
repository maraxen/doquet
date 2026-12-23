<script lang="ts">
  // One card at a time: the card that is up now, which can be swiped left or right on a touch
  // screen. A swipe that starts in a text field does nothing. Every swipe has a button elsewhere
  // on the page; the card only adds the gesture.
  import type { Snippet } from "svelte";
  import { keysBlockedByTarget, swipeDirection } from "../layout";

  interface Props {
    /** Called with the direction of a finished swipe. Without it the card does not swipe. */
    onSwipe?: (direction: "left" | "right") => void;
    /** The card element, for a page that needs to reach inside it (to focus a field, say). */
    element?: HTMLElement | null;
    /** Extra classes for the card. */
    class?: string;
    children: Snippet;
    /** Any other attribute (a data-* attribute, say) goes on the card element. */
    [attribute: `data-${string}`]: unknown;
  }

  let { onSwipe, element = $bindable(null), class: extra = "", children, ...rest }: Props = $props();

  let startX: number | null = null;

  function onPointerDown(ev: PointerEvent): void {
    startX = keysBlockedByTarget(ev.target) ? null : ev.clientX;
  }

  function onPointerCancel(): void {
    startX = null;
  }

  function onPointerUp(ev: PointerEvent): void {
    if (startX === null) return;
    const from = startX;
    startX = null;
    if (!onSwipe || keysBlockedByTarget(ev.target)) return;
    const direction = swipeDirection(ev.clientX - from);
    if (direction) onSwipe(direction);
  }
</script>

<div
  {...rest}
  class={`rl-stack-card ${extra}`.trim()}
  data-stack-card
  bind:this={element}
  onpointerdown={onPointerDown}
  onpointerup={onPointerUp}
  onpointercancel={onPointerCancel}
>
  {@render children()}
</div>
