<script lang="ts">
  interface Props {
    imageSvg?: string | null;
    imagePng?: string | null;
    targetWidthPx?: number | null;
    alt?: string;
  }

  let {
    imageSvg = null,
    imagePng = null,
    targetWidthPx = null,
    alt = "Visual subject under review",
  }: Props = $props();

  let zoom = $state(1);

  const imgSrc = $derived.by(() => {
    if (typeof imageSvg === "string" && imageSvg.trim()) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(imageSvg)}`;
    }
    if (typeof imagePng === "string" && imagePng.trim()) {
      return imagePng.startsWith("data:") ? imagePng : `data:image/png;base64,${imagePng}`;
    }
    return null;
  });

  const widthStyle = $derived.by(() => {
    if (typeof targetWidthPx === "number" && targetWidthPx > 0) {
      return `width: ${Math.round(targetWidthPx * zoom)}px; max-width: ${zoom > 1 ? "none" : "100%"};`;
    }
    return zoom !== 1 ? `width: ${Math.round(zoom * 100)}%; max-width: none;` : "max-width: 100%;";
  });
</script>

{#if imgSrc}
  <div class="wb-image-wrap">
    <div class="wb-image-toolbar">
      <span class="wb-muted">
        {targetWidthPx ? `Target ${targetWidthPx}px` : "Figure"} · {Math.round(zoom * 100)}%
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
      <img src={imgSrc} {alt} class="wb-image" style={widthStyle} />
    </div>
  </div>
{/if}
