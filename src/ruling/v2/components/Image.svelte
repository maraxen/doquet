<script lang="ts">
  import { isSafeUrl } from "../load";

  interface Props {
    src?: unknown;
    alt?: unknown;
  }

  let { src, alt }: Props = $props();

  const srcText = $derived(typeof src === "string" ? src : "");
  const altText = $derived(typeof alt === "string" ? alt : "Visual subject under review");
  const showImg = $derived.by(() => {
    if (typeof src !== "string") return false;
    if (isSafeUrl(srcText)) return true;
    return /^data:image\/(png|jpeg|gif|webp|svg\+xml)([;,])/i.test(srcText.trim());
  });
</script>

{#if showImg}
  <img src={srcText} alt={altText} />
{:else}
  {altText}
{/if}
