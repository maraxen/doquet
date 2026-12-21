import type { Component } from "svelte";

const components = new Map<string, Component>();

/** Registers a catalog component so `NodeView` can render it by name. */
export function registerComponent(name: string, component: Component): void {
  components.set(name, component);
}

export function getComponent(name: string): Component | undefined {
  return components.get(name);
}
