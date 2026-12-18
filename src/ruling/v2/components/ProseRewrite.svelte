<script lang="ts">
  import ProseDiffEditor from "../../components/ProseDiffEditor.svelte";
  import { draftOf } from "../answer-draft.svelte";
  import type { ItemSurface } from "../surface";

  interface Props {
    surface: ItemSurface;
    id: string;
  }

  let { surface }: Props = $props();

  const spec = $derived(surface.ruling);
  const draft = $derived(draftOf(surface));
  const allowed = $derived(
    (spec.kind === "tags" || spec.kind === "conflict") && spec.allow_rewrite !== false,
  );
  const original = $derived.by(() => {
    const item = surface.model.get("/item");
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const text = (item as Record<string, unknown>).text;
      if (typeof text === "string") return text;
    }
    const direct = surface.model.get("/item/text");
    return typeof direct === "string" ? direct : "";
  });
</script>

{#if allowed}
  <ProseDiffEditor
    {original}
    rewrite={draft.rewrite}
    onChange={(value) => {
      draft.rewrite = value;
    }}
  />
{/if}
