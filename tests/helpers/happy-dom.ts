import { Window } from "happy-dom";

const SKIP_KEYS = new Set([
  "undefined",
  "NaN",
  "Infinity",
  "globalThis",
  "global",
  "window",
  "self",
  "top",
  "parent",
  "frames",
  "process",
  "Bun",
  "Buffer",
  "console",
  "performance",
  "crypto",
  "fetch",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
  "structuredClone",
  "URL",
  "URLSearchParams",
  "TextEncoder",
  "TextDecoder",
]);

/**
 * Installs a happy-dom Window onto globalThis so Svelte client `mount` can run.
 * happy-dom 21 does not ship GlobalRegistrator; this is the equivalent setup.
 */
let installed: Window | undefined;

export function installHappyDom(url = "https://doquet.invalid/"): Window {
  // A second Window would replace document while leaving Node/HTMLElement
  // constructors from the first Window, which breaks Svelte sibling walks.
  if (installed) return installed;
  const window = new Window({ url });
  const g = globalThis as Record<string, unknown>;

  g.window = window;
  g.self = window;
  g.document = window.document;
  g.navigator = window.navigator;

  for (const key of Object.getOwnPropertyNames(window)) {
    if (SKIP_KEYS.has(key)) continue;
    if (key in g && key !== "navigator" && key !== "document") continue;
    try {
      g[key] = (window as unknown as Record<string, unknown>)[key];
    } catch {
      // Some window properties are getters that throw until used.
    }
  }

  installed = window;
  return window;
}
