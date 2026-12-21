<script lang="ts">
  interface Props {
    label?: unknown;
    value?: unknown;
    unit?: unknown;
  }

  let { label, value, unit }: Props = $props();
</script>

<div class="a2ui-metric">
  <span class="a2ui-metric-label">{typeof label === "string" ? label : label == null ? "" : String(label)}</span>
  <strong class="a2ui-metric-value">{value == null ? "" : String(value)}</strong>
  {#if typeof unit === "string" && unit !== ""}
    <span class="a2ui-metric-unit">{unit}</span>
  {/if}
</div>
