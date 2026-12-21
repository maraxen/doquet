<script lang="ts">
  import { isSafeUrl } from "../load";

  interface Props {
    src?: unknown;
    alt?: unknown;
    targetWidthPx?: unknown;
  }

  let { src, alt, targetWidthPx }: Props = $props();

  let zoom = $state(1);

  const srcText = $derived(typeof src === "string" ? src : "");
  const altText = $derived(typeof alt === "string" ? alt : "Visual subject under review");
  const targetWidth = $derived(
    typeof targetWidthPx === "number" && targetWidthPx > 0 ? targetWidthPx : null,
  );
  const showImg = $derived.by(() => {
    if (typeof src !== "string") return false;
    if (isSafeUrl(srcText)) return true;
    return /^data:image\/(png|jpeg|gif|webp|svg\+xml)([;,])/i.test(srcText.trim());
  });
  const widthStyle = $derived.by(() => {
    if (targetWidth !== null) {
      return `width: ${Math.round(targetWidth * zoom)}px; max-width: ${zoom > 1 ? "none" : "100%"};`;
    }
    return zoom !== 1 ? `width: ${Math.round(zoom * 100)}%; max-width: none;` : "max-width: 100%;";
  });
</script>

{#if showImg}
  <div class="wb-image-wrap">
    <div class="wb-image-toolbar">
      <span class="wb-muted">
        {targetWidth ? `Target ${targetWidth}px` : "Figure"} · {Math.round(zoom * 100)}%
      </span>
      <div class="wb-zoom-btns">
        <button
          type="button"
          class="wb-btn-sm"
          onclick={() => (zoom = Math.max(0.5, Number((zoom - 0.25).toFixed(2))))}
          aria-label="Zoom out"
        >
          -
        </button>
        <button type="button" class="wb-btn-sm" onclick={() => (zoom = 1)} aria-label="Reset zoom">
          100%
        </button>
        <button
          type="button"
          class="wb-btn-sm"
          onclick={() => (zoom = Math.min(3, Number((zoom + 0.25).toFixed(2))))}
          aria-label="Zoom in"
        >
          +
        </button>
      </div>
    </div>
    <div class="wb-image-scroll">
      <img src={srcText} alt={altText} class="wb-image" style={widthStyle} />
    </div>
  </div>
{:else}
  {altText}
{/if}
