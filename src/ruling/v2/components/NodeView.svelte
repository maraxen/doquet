<script module lang="ts">
  import type { Component } from "svelte";
  import Card from "./Card.svelte";
  import Code from "./Code.svelte";
  import Column from "./Column.svelte";
  import Copy from "./Copy.svelte";
  import Diff from "./Diff.svelte";
  import Divider from "./Divider.svelte";
  import Evidence from "./Evidence.svelte";
  import Image from "./Image.svelte";
  import Markdown from "./Markdown.svelte";
  import Metric from "./Metric.svelte";
  import OpenLink from "./OpenLink.svelte";
  import Quote from "./Quote.svelte";
  import Reveal from "./Reveal.svelte";
  import Row from "./Row.svelte";
  import Section from "./Section.svelte";
  import Suggestion from "./Suggestion.svelte";
  import Tags from "./Tags.svelte";
  import Text from "./Text.svelte";
  import { registerComponent as register } from "./registry";

  register("Card", Card);
  register("Column", Column);
  register("Row", Row);
  register("Section", Section);
  register("Divider", Divider);
  register("Text", Text);
  register("Markdown", Markdown);
  register("Quote", Quote);
  register("Code", Code);
  register("Diff", Diff);
  register("Image", Image);
  register("Metric", Metric);
  register("Tags", Tags);
  register("Evidence", Evidence);
  register("Suggestion", Suggestion);
  register("Reveal", Reveal);
  register("OpenLink", OpenLink);
  register("Copy", Copy);

  export function registerComponent(name: string, component: Component): void {
    register(name, component);
  }
</script>

<script lang="ts">
  import { resolveDynamic } from "../a2ui/resolve";
  import { rulingCatalog } from "../catalog";
  import type { ItemSurface } from "../surface";
  import { getComponent } from "./registry";

  interface Props {
    surface: ItemSurface;
    id: string;
    ancestors?: string[];
    actionsLocked?: boolean;
  }

  let { surface, id, ancestors = [], actionsLocked = false }: Props = $props();

  const blocked = $derived(ancestors.includes(id) || ancestors.length > 64);
  const childAncestors = $derived([...ancestors, id]);
  const node = $derived(blocked ? undefined : surface.components.get(id));

  const resolved = $derived.by(() => {
    const current = node;
    if (current === undefined) return {};
    try {
      const out: Record<string, unknown> = {};
      for (const [key, prop] of Object.entries(current)) {
        if (key === "id" || key === "component") continue;
        out[key] = resolveDynamic(prop, surface.model.data, rulingCatalog.functions);
      }
      return out;
    } catch {
      return null;
    }
  });

  const Comp = $derived.by(() => {
    const current = node;
    if (current === undefined) return undefined;
    return getComponent(current.component);
  });
</script>

{#if Comp && !blocked && resolved}
  <Comp {surface} {id} ancestors={childAncestors} {actionsLocked} {...resolved} />
{/if}
