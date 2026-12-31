<script lang="ts">
  // A mountable FeedHost for tests: the placement, width and search state live here, so a test can
  // change them with `globalThis.__feedHost` and check what survives.
  import FeedHost from "../../src/ui/components/FeedHost.svelte";
  import type { TabsAt } from "../../src/ui/layout";

  const state = $state({ tabsAt: "bottom" as TabsAt, narrow: false, toolsOpen: false, query: "" });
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
    </div>
  {/snippet}
  {#snippet tools()}
    <input id="filter" bind:value={state.query} />
  {/snippet}
</FeedHost>
