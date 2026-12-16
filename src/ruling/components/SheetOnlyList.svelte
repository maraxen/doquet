<script lang="ts">
  import type { AnyRulingItem } from "../types";

  interface Props {
    /** Sheet-only items from the packet the page holds. Shown as plain text, never selectable. */
    items: AnyRulingItem[];
    /** How many ids the packet names as sheet-only. The heading counts the larger of this and items. */
    sheetOnlyCount?: number;
  }

  let { items, sheetOnlyCount = 0 }: Props = $props();

  const count = $derived(Math.max(items.length, sheetOnlyCount));
  const heading = $derived(`${count} ${count === 1 ? "item needs" : "items need"} the offline sheet`);
</script>

{#if count > 0}
  <section class="wb-sheet-only" aria-label="Items on the offline sheet">
    <h2 class="wb-queue-group-title">{heading}</h2>
    {#if items.length > 0}
      <ul class="wb-sheet-list">
        {#each items as item, i (i)}
          {@const text = item.show?.text}
          <li class="wb-sheet-row">
            <div class="wb-queue-snippet">{typeof text === "string" && text.trim() !== "" ? text : "(figure)"}</div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}
