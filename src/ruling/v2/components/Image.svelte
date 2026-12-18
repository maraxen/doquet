<script lang="ts">
  import ImageViewer from "../../components/ImageViewer.svelte";

  interface Props {
    src?: unknown;
    alt?: unknown;
  }

  let { src, alt }: Props = $props();

  const srcText = $derived(typeof src === "string" ? src : "");
  const altText = $derived(typeof alt === "string" ? alt : "Visual subject under review");
  const isSvg = $derived.by(() => {
    const trimmed = srcText.trim();
    return trimmed.startsWith("<svg") || trimmed.startsWith("data:image/svg");
  });
</script>

<ImageViewer imageSvg={isSvg ? srcText : null} imagePng={isSvg ? null : srcText || null} alt={altText} />
