<script lang="ts">
  interface Props {
    values?: unknown;
  }

  let { values }: Props = $props();
  const tags = $derived(
    Array.isArray(values) ? values.map((entry) => (entry == null ? "" : String(entry))) : [],
  );
</script>

<ul class="a2ui-chips">
  {#each tags as tag, i (i)}
    <li class="wb-chip">{tag}</li>
  {/each}
</ul>
