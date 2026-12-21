<script lang="ts">
  interface FacetOpts {
    decks: string[];
    surfaces: string[];
    adapters: string[];
    severities: string[];
    sources: string[];
    clusters: string[];
    probes: boolean;
  }

  interface Props {
    blind: boolean;
    facetOpts: FacetOpts;
    activeFilterCount: number;
    searchQuery: string;
    deckFilter: string;
    surfaceFilter: string;
    adapterFilter: string;
    statusFilter: "" | "unruled" | "ruled" | "skipped";
    severityFilter: string;
    sourceFilter: string;
    clusterFilter: string;
    probeFilter: "" | "probe" | "finding";
  }

  let {
    blind,
    facetOpts,
    activeFilterCount,
    searchQuery = $bindable(),
    deckFilter = $bindable(),
    surfaceFilter = $bindable(),
    adapterFilter = $bindable(),
    statusFilter = $bindable(),
    severityFilter = $bindable(),
    sourceFilter = $bindable(),
    clusterFilter = $bindable(),
    probeFilter = $bindable(),
  }: Props = $props();

  function selectValue(event: Event): string {
    return (event.currentTarget as HTMLSelectElement).value;
  }
</script>

{#if activeFilterCount > 0}
  <p class="wb-muted">{activeFilterCount} filter{activeFilterCount === 1 ? "" : "s"} active</p>
{/if}
<div class="wb-filters-body">
  <input
    type="search"
    class="wb-input search"
    bind:value={searchQuery}
    placeholder={blind ? "Search unit text or context (/)" : "Search text, quote, reason, or id (/)"}
    aria-label={blind ? "Search unit text or context" : "Search triage queue"}
  />
  {#if facetOpts.decks.length > 0}
    <select
      class="wb-select"
      aria-label="Filter by deck"
      onchange={(event) => (deckFilter = selectValue(event))}
    >
      <option value="" selected={deckFilter === ""}>All decks</option>
      {#each facetOpts.decks as d (d)}<option value={d} selected={deckFilter === d}>{d}</option>{/each}
    </select>
  {/if}
  {#if facetOpts.surfaces.length > 0}
    <select
      class="wb-select"
      aria-label="Filter by surface"
      onchange={(event) => (surfaceFilter = selectValue(event))}
    >
      <option value="" selected={surfaceFilter === ""}>All surfaces</option>
      {#each facetOpts.surfaces as s (s)}<option value={s} selected={surfaceFilter === s}>{s}</option>{/each}
    </select>
  {/if}
  {#if facetOpts.adapters.length > 0}
    <select
      class="wb-select"
      aria-label="Filter by adapter"
      onchange={(event) => (adapterFilter = selectValue(event))}
    >
      <option value="" selected={adapterFilter === ""}>All adapters</option>
      {#each facetOpts.adapters as a (a)}<option value={a} selected={adapterFilter === a}>{a}</option>{/each}
    </select>
  {/if}
  <select
    class="wb-select"
    aria-label="Filter by answer status"
    onchange={(event) => (statusFilter = selectValue(event) as typeof statusFilter)}
  >
    <option value="" selected={statusFilter === ""}>All statuses</option>
    <option value="unruled" selected={statusFilter === "unruled"}>unruled</option>
    <option value="ruled" selected={statusFilter === "ruled"}>ruled</option>
    <option value="skipped" selected={statusFilter === "skipped"}>skipped</option>
  </select>
  {#if !blind && facetOpts.severities.length > 0}
    <select
      class="wb-select"
      aria-label="Filter by severity"
      onchange={(event) => (severityFilter = selectValue(event))}
    >
      <option value="" selected={severityFilter === ""}>All severities</option>
      {#each facetOpts.severities as sev (sev)}<option value={sev} selected={severityFilter === sev}>{sev}</option>{/each}
    </select>
  {/if}
  {#if !blind && facetOpts.sources.length > 0}
    <select
      class="wb-select"
      aria-label="Filter by source"
      onchange={(event) => (sourceFilter = selectValue(event))}
    >
      <option value="" selected={sourceFilter === ""}>All sources</option>
      {#each facetOpts.sources as src (src)}<option value={src} selected={sourceFilter === src}>{src}</option>{/each}
    </select>
  {/if}
  {#if !blind && facetOpts.clusters.length > 0}
    <select
      class="wb-select"
      aria-label="Filter by pattern cluster"
      onchange={(event) => (clusterFilter = selectValue(event))}
    >
      <option value="" selected={clusterFilter === ""}>All clusters</option>
      {#each facetOpts.clusters as c (c)}<option value={c} selected={clusterFilter === c}>{c}</option>{/each}
    </select>
  {/if}
  {#if !blind && facetOpts.probes}
    <select
      class="wb-select"
      aria-label="Filter by probe status"
      onchange={(event) => (probeFilter = selectValue(event) as typeof probeFilter)}
    >
      <option value="" selected={probeFilter === ""}>All items (probe + finding)</option>
      <option value="probe" selected={probeFilter === "probe"}>probe</option>
      <option value="finding" selected={probeFilter === "finding"}>finding</option>
    </select>
  {/if}
</div>
