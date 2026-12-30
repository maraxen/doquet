<script lang="ts">
  // One card at a time: the card that is up now, which can be swiped left or right with a finger
  // or a pen. A swipe that starts in a text field, outside the card, or with a second finger down
  // (a pinch) does nothing, nor does a drag that selected text. Every swipe has a button elsewhere
  // on the page; the card only adds the gesture.
  import type { Snippet } from "svelte";
  import { isSwipePointerType, keysBlockedByTarget, selectionAllowsSwipe, swipeDirection } from "../layout";

  interface Props {
    /** Called with the direction of a finished swipe. Without it the card does not swipe. */
    onSwipe?: (direction: "left" | "right") => void;
    /** What the card shows (an item id, say). A swipe belongs to the card it started on: if this
     *  changes before the finger lifts, the swipe does nothing. */
    identity?: unknown;
    /** The card element, for a page that needs to reach inside it (to focus a field, say). */
    element?: HTMLElement | null;
    /** Extra classes for the card. */
    class?: string;
    children: Snippet;
    /** Any other attribute (a data-* attribute, say) goes on the card element. */
    [attribute: `data-${string}`]: unknown;
  }

  let { onSwipe, identity, element = $bindable(null), class: extra = "", children, ...rest }: Props = $props();

  let startX: number | null = null;
  let swipePointerId: number | null = null;
  let startIdentity: unknown = undefined;
  /** Touch and pen pointers still down: pointerId to pointerType. */
  const activePointers = new Map<number, string>();
  let pinchBlocked = false;

  function dropSwipe(): void {
    startX = null;
    swipePointerId = null;
    startIdentity = undefined;
  }

  function releasePointer(pointerId: number): void {
    activePointers.delete(pointerId);
    if (pinchBlocked && activePointers.size === 0) pinchBlocked = false;
  }

  function insideCard(target: EventTarget | null): boolean {
    if (element === null || target === null || typeof target !== "object") return false;
    const node = target as Node;
    return element === node || element.contains(node);
  }

  function onPointerDown(ev: PointerEvent): void {
    if (!isSwipePointerType(ev.pointerType)) return;
    if (ev.isPrimary) {
      // A new primary pointer clears only leftovers of its own type (an "up" never seen).
      // A pointer of the other type that is still down keeps the block in place.
      for (const [pointerId, pointerType] of activePointers) {
        if (pointerType === ev.pointerType) activePointers.delete(pointerId);
      }
      if (activePointers.size === 0) pinchBlocked = false;
    }
    activePointers.set(ev.pointerId, ev.pointerType);
    if (activePointers.size > 1) {
      dropSwipe();
      pinchBlocked = true;
      return;
    }
    if (!ev.isPrimary || !insideCard(ev.target) || keysBlockedByTarget(ev.target)) {
      dropSwipe();
      return;
    }
    if (pinchBlocked) return;
    startX = ev.clientX;
    swipePointerId = ev.pointerId;
    startIdentity = identity;
  }

  function onPointerCancel(ev: PointerEvent): void {
    if (!activePointers.has(ev.pointerId) && swipePointerId !== ev.pointerId) return;
    if (swipePointerId === ev.pointerId) dropSwipe();
    releasePointer(ev.pointerId);
  }

  function onPointerUp(ev: PointerEvent): void {
    const wasTracked = activePointers.has(ev.pointerId) || swipePointerId === ev.pointerId;
    releasePointer(ev.pointerId);
    if (pinchBlocked || !wasTracked) {
      if (swipePointerId === ev.pointerId) dropSwipe();
      return;
    }
    if (startX === null || swipePointerId === null || ev.pointerId !== swipePointerId) return;
    const from = startX;
    const started = startIdentity;
    dropSwipe();
    if (!onSwipe || !isSwipePointerType(ev.pointerType)) return;
    if (started !== identity) return;
    if (keysBlockedByTarget(ev.target)) return;
    if (!selectionAllowsSwipe(window.getSelection())) return;
    const direction = swipeDirection(ev.clientX - from);
    if (direction) onSwipe(direction);
  }

  // On the window, in the capture phase: a pinch's second finger may land outside the card, and an
  // "up" may come after the finger has left it.
  $effect(() => {
    const opts: AddEventListenerOptions = { capture: true };
    window.addEventListener("pointerdown", onPointerDown, opts);
    window.addEventListener("pointerup", onPointerUp, opts);
    window.addEventListener("pointercancel", onPointerCancel, opts);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, opts);
      window.removeEventListener("pointerup", onPointerUp, opts);
      window.removeEventListener("pointercancel", onPointerCancel, opts);
    };
  });
</script>

<div {...rest} class={`rl-stack-card ${extra}`.trim()} data-stack-card bind:this={element}>
  {@render children()}
</div>
