import type { Component } from "svelte";
import { registerComponent } from "./registry";
import Candidates from "./Candidates.svelte";
import Choices from "./Choices.svelte";
import CommandPreview from "./CommandPreview.svelte";
import ConflictSides from "./ConflictSides.svelte";
import ProseRewrite from "./ProseRewrite.svelte";
import TagVerdicts from "./TagVerdicts.svelte";
import Waivers from "./Waivers.svelte";

const ANSWER_SURFACES: Array<[string, Component]> = [
  ["Choices", Choices],
  ["TagVerdicts", TagVerdicts],
  ["ProseRewrite", ProseRewrite],
  ["ConflictSides", ConflictSides],
  ["Candidates", Candidates],
  ["CommandPreview", CommandPreview],
  ["Waivers", Waivers],
];

/** Registers the seven answer surfaces. Call once; importing this module does not register. */
export function registerAnswerSurfaces(): void {
  for (const [name, component] of ANSWER_SURFACES) {
    registerComponent(name, component);
  }
}
