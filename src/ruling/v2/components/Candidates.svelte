<script lang="ts">
  import type { ItemSurface } from "../surface";

  interface Props {
    surface: ItemSurface;
    id: string;
  }

  let { surface, id }: Props = $props();

  const spec = $derived(surface.ruling);
  const draft = $derived(surface.draft);
  const candidates = $derived(spec.kind === "approve" ? (spec.candidates ?? []) : []);

  $effect(() => {
    if (spec.kind !== "approve") return;
    if (draft.figureId !== "") return;
    if (draft.unavailableFigureId !== "") return;
    const first = candidates[0]?.figure_id;
    if (typeof first === "string" && first !== "") draft.figureId = first;
  });
</script>

{#if spec.kind === "approve" && candidates.length > 0}
  <div class="a2ui-candidates">
    <label class="wb-pane-label" for={`${id}-figure`}>Target figure (.figure.toml)</label>
    <select id={`${id}-figure`} class="wb-select" bind:value={draft.figureId}>
      {#if draft.unavailableFigureId}
        <option value="" disabled>{draft.unavailableFigureId} (no longer available)</option>
      {/if}
      {#each candidates as cand (cand.figure_id)}
        <option value={cand.figure_id}>{cand.figure_id}{cand.title ? ` — ${cand.title}` : ""}</option>
      {/each}
    </select>
  </div>
{/if}
