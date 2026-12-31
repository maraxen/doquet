<script lang="ts">
  // A mountable FeedHost for tests: the placement, width and search state live here, so a test can
  // change them with `globalThis.__feedHost` and check what survives.
  import FeedHost from "../../src/ui/components/FeedHost.svelte";
  import type { TabsAt } from "../../src/ui/layout";

  const state = $state({ tabsAt: "bottom" as TabsAt | undefined,narrow: false, toolsOpen: false, query: "" });
  (globalThis as { __feedHost?: typeof state }).__feedHost = state;
</script>

<FeedHost
  tabs={[
    { key: "a", label: "A" },
    { key: "b", label: "B" },
  ]}
  activeTab="a"
  onTab={() => {}}
  narrow={state.narrow}
  tabsAt={state.tabsAt}
  bind:toolsOpen={state.toolsOpen}
>
  {#snippet children()}
    <div id="content">
      <textarea id="note"></textarea>
      <!-- A card button with the same text as the first tab: focus must never be sent here. -->
      <button type="button" id="card-a">A</button>
    </div>
  {/snippet}
  {#snippet tools()}
    <input id="filter" bind:value={state.query} />
  {/snippet}
</FeedHost>
