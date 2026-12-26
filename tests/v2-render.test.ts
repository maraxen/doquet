import { afterAll, expect, test } from "bun:test";
import { plugin } from "bun";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { CATALOG_ID } from "../src/ruling/v2/catalog";
import { loadPacket } from "../src/ruling/v2/load";
import type { ItemV2, PacketV2 } from "../src/ruling/v2/types";
import { installHappyDom } from "./helpers/happy-dom";
import { compileClientAnswers, compileClientCardTree } from "./helpers/svelte-client";

plugin({
  name: "svelte-v2-render",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const { js } = compile(source, { filename: path, generate: "server" });
      return { contents: js.code, loader: "js" };
    });
    build.onLoad({ filter: /\.svelte\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const transpiled = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
      const { js } = compileModule(transpiled, {
        filename: path.replace(/\.ts$/, ".js"),
        generate: "client",
      });
      return { contents: js.code, loader: "js" };
    });
  },
});

const clientOut = join(import.meta.dir, ".v2-render-client");

afterAll(() => {
  try {
    rmSync(clientOut, { recursive: true, force: true });
  } catch {
    // Client output is written only by the mount tests.
  }
});

function ideaPacket(): PacketV2 {
  return {
    schema: "doquet/2",
    epistemic_mode: "triage",
    catalog: CATALOG_ID,
    a2ui_version: "1.0",
    packet_id: "pkt-v2-render",
    items: [
      {
        item_id: "idea-1",
        inputs_sha256: "a".repeat(64),
        facets: { date: "2026-06-14" },
        ruling: {
          kind: "choice",
          choices: [
            { value: "promote_to_spec", label: "Write a spec", key: "y" },
            { value: "defer", label: "Park it", key: "h" },
          ],
        },
        data: {
          item: { title: "Cache the ruling queue", body: "Keep the last packet in memory." },
          agent: { suggested: "promote_to_spec", reason: "The queue reloads on every visit." },
        },
        card: [
          {
            id: "root",
            component: "Card",
            title: { "@path": "/item/title" },
            children: ["body", "sugg"],
          },
          { id: "body", component: "Text", text: { "@path": "/item/body" } },
          { id: "sugg", component: "Reveal", when: { "@call": "isRuled" }, child: "suggText" },
          {
            id: "suggText",
            component: "Suggestion",
            value: { "@path": "/agent/suggested" },
            text: { "@path": "/agent/reason" },
          },
        ],
      },
    ],
  };
}

function loadItem(packet: PacketV2): ItemV2 {
  const result = loadPacket(packet);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("packet failed to load");
  const item = result.packet.items[0];
  if (item === undefined) throw new Error("packet has no items");
  return item;
}

function packetWithCard(card: ItemV2["card"], data: ItemV2["data"] = { item: {}, agent: {} }): PacketV2 {
  const base = ideaPacket();
  const item = base.items[0]!;
  return { ...base, items: [{ ...item, data, card }] };
}

async function loadSurfaceApi() {
  return import("../src/ruling/v2/surface");
}

async function loadA2uiCard() {
  const mod = await import("../src/ruling/v2/components/A2uiCard.svelte");
  return mod.default;
}

test("createItemSurface starts unruled and setRuling writes /ruling", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const item = loadItem(ideaPacket());
  const actions: Array<{ name: string }> = [];
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  expect(surface.surfaceId).toBe("idea-1");
  expect(surface.model.get("/item/title")).toBe("Cache the ruling queue");
  expect(surface.model.get("/agent/suggested")).toBe("promote_to_spec");
  expect(surface.model.get("/mode")).toBe("triage");
  expect(surface.model.get("/facets")).toEqual({ date: "2026-06-14" });
  expect(surface.model.get("/ruling")).toEqual({ status: "unruled", value: null });
  expect(surface.components.get("root")?.component).toBe("Card");
  surface.setRuling({ status: "ruled", value: "promote_to_spec" });
  expect(surface.model.get("/ruling")).toEqual({ status: "ruled", value: "promote_to_spec" });
  expect(actions).toEqual([]);
});

test("(a) the idea card renders title and body, and not the suggestion, while unruled", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const item = loadItem(ideaPacket());
  const reveal = item.card.find((node) => node.id === "sugg");
  expect(reveal?.when).toEqual({
    "@call": "isRuled",
    args: { ruling: { "@path": "/ruling" } },
  });
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const { body } = render(A2uiCard, { props: { surface } });
  expect(body).toContain("Cache the ruling queue");
  expect(body).toContain("Keep the last packet in memory.");
  expect(body).not.toContain("The queue reloads on every visit.");
  expect(body).not.toContain("Matches the agent");
});

test("(c) OpenLink emits only safe hrefs; a bound unsafe url renders as plain text", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();

  const safeItem = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["https", "http", "rel"] },
        {
          id: "https",
          component: "OpenLink",
          url: "https://ok.example/docs",
          label: "HTTPS docs",
        },
        { id: "http", component: "OpenLink", url: "http://ok.example/docs", label: "HTTP docs" },
        { id: "rel", component: "OpenLink", url: "/relative/path", label: "Relative docs" },
      ],
      { item: {}, agent: {} },
    ),
  );
  const safeHtml = render(A2uiCard, {
    props: { surface: createItemSurface(safeItem, { mode: "triage", onAction: () => {} }) },
  }).body;
  expect(safeHtml).toContain('href="https://ok.example/docs"');
  expect(safeHtml).toContain('href="http://ok.example/docs"');
  expect(safeHtml).toContain('href="/relative/path"');
  expect(safeHtml).toContain('rel="noopener noreferrer"');
  expect(safeHtml).toContain('target="_blank"');
  expect(safeHtml).not.toMatch(/href\s*=\s*["']javascript:/i);

  const unsafeItem = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["link"] },
        {
          id: "link",
          component: "OpenLink",
          url: { "@path": "/item/url" },
          label: "Dangerous",
        },
      ],
      { item: { url: "javascript:alert(1)" }, agent: {} },
    ),
  );
  const unsafeHtml = render(A2uiCard, {
    props: { surface: createItemSurface(unsafeItem, { mode: "triage", onAction: () => {} }) },
  }).body;
  expect(unsafeHtml).toContain("Dangerous");
  expect(unsafeHtml).not.toContain("<a ");
  expect(unsafeHtml).not.toMatch(/href\s*=/i);
  expect(unsafeHtml).not.toMatch(/javascript:/i);
});

test("(e) Markdown given <script> renders it as text", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["md"] },
        { id: "md", component: "Markdown", text: "<script>alert(1)</script>" },
      ],
      { item: {}, agent: {} },
    ),
  );
  const { body } = render(A2uiCard, {
    props: { surface: createItemSurface(item, { mode: "triage", onAction: () => {} }) },
  });
  expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(body).not.toContain("<script>alert(1)</script>");
});

test("Markdown supports the escaped subset and drops unsafe links", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["md"] },
        {
          id: "md",
          component: "Markdown",
          text: "Hello **bold** and *italic* and `code`.\n\n- one\n- two\n\n[ok](https://ok.example) [bad](javascript:alert(1))",
        },
      ],
      { item: {}, agent: {} },
    ),
  );
  const { body } = render(A2uiCard, {
    props: { surface: createItemSurface(item, { mode: "triage", onAction: () => {} }) },
  });
  expect(body).toContain("<strong>bold</strong>");
  expect(body).toContain("<em>italic</em>");
  expect(body).toContain("<code>code</code>");
  expect(body).toContain("<li>one</li>");
  expect(body).toContain('href="https://ok.example"');
  expect(body).toContain("bad");
  expect(body).not.toMatch(/href\s*=\s*["']javascript:/i);
});

test("unknown component at render time renders nothing and does not throw", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const item = loadItem(ideaPacket());
  const mutated: ItemV2 = {
    ...item,
    card: [
      { id: "root", component: "Card", title: "Has unknown", children: ["ghost"] },
      { id: "ghost", component: "NotARealComponent", text: "should not appear" },
    ],
  };
  const surface = createItemSurface(mutated, { mode: "triage", onAction: () => {} });
  const { body } = render(A2uiCard, { props: { surface } });
  expect(body).toContain("Has unknown");
  expect(body).not.toContain("should not appear");
});

test("Suggestion shows Differs from the agent when ruled value disagrees", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const item = loadItem(ideaPacket());
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  surface.setRuling({ status: "ruled", value: "defer" });
  const { body } = render(A2uiCard, { props: { surface } });
  expect(body).toContain("The queue reloads on every visit.");
  expect(body).toContain("Differs from the agent");
  expect(body).not.toContain("Matches the agent");
});

test("Diff reuses word-diff.ts", () => {
  const diffSrc = readFileSync(
    join(import.meta.dir, "../src/ruling/v2/components/Diff.svelte"),
    "utf8",
  );
  expect(diffSrc).toContain("word-diff");
  expect(diffSrc).toContain("computeWordDiff");
});

test("registerComponent is exported for answer surfaces", async () => {
  const registry = await import("../src/ruling/v2/components/registry");
  expect(typeof registry.registerComponent).toBe("function");
});

test("Image renders img for https, relative and data:image src; unsafe src is alt only", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();

  async function renderImage(src: string, alt: string): Promise<string> {
    const item = loadItem(
      packetWithCard(
        [
          { id: "root", component: "Card", children: ["img"] },
          { id: "img", component: "Image", src, alt },
        ],
        { item: {}, agent: {} },
      ),
    );
    return render(A2uiCard, {
      props: { surface: createItemSurface(item, { mode: "triage", onAction: () => {} }) },
    }).body;
  }

  const httpsSrc = "https://ok.example/pic.png";
  const httpsHtml = await renderImage(httpsSrc, "HTTPS figure");
  expect(httpsHtml).toContain("<img");
  expect(httpsHtml).toContain(`src="${httpsSrc}"`);
  expect(httpsHtml).toContain('alt="HTTPS figure"');

  const relativeSrc = "/relative/pic.png";
  const relativeHtml = await renderImage(relativeSrc, "Relative figure");
  expect(relativeHtml).toContain("<img");
  expect(relativeHtml).toContain(`src="${relativeSrc}"`);

  const pngSrc = "data:image/png;base64,iVBORw0KGgo=";
  const pngHtml = await renderImage(pngSrc, "PNG figure");
  expect(pngHtml).toContain("<img");
  expect(pngHtml).toContain(`src="${pngSrc}"`);

  const svgSrc = "data:image/svg+xml;base64,PHN2Zy8+";
  const svgHtml = await renderImage(svgSrc, "SVG figure");
  expect(svgHtml).toContain("<img");
  expect(svgHtml).toContain(`src="${svgSrc}"`);

  const jsHtml = await renderImage("javascript:x", "JS figure");
  expect(jsHtml).toContain("JS figure");
  expect(jsHtml).not.toContain("<img");

  const fileHtml = await renderImage("file:///x", "File figure");
  expect(fileHtml).toContain("File figure");
  expect(fileHtml).not.toContain("<img");

  const htmlData = await renderImage("data:text/html,<script>alert(1)</script>", "HTML figure");
  expect(htmlData).toContain("HTML figure");
  expect(htmlData).not.toContain("<img");

  const bmpHtml = await renderImage("data:image/bmp;base64,aaa", "BMP figure");
  expect(bmpHtml).toContain("BMP figure");
  expect(bmpHtml).not.toContain("<img");
});

test("M4: NodeView skips a node whose resolve throws", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const item = loadItem(
    packetWithCard(
      [
        {
          id: "root",
          component: "Reveal",
          when: { "@call": "and", args: { values: [true, true] } },
          child: "body",
        },
        { id: "body", component: "Text", text: "Hello" },
      ],
      { item: {}, agent: {} },
    ),
  );
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const root = surface.components.get("root");
  expect(root).toBeDefined();
  if (root) root.when = { "@call": "and", args: { values: [true] } };
  const html = render(A2uiCard, { props: { surface } }).body;
  expect(html).not.toContain("Hello");
});

test("Markdown link label with a code span renders code inside the link and no NUL", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["md"] },
        { id: "md", component: "Markdown", text: "[`x`](https://a)" },
      ],
      { item: {}, agent: {} },
    ),
  );
  const { body } = render(A2uiCard, {
    props: { surface: createItemSurface(item, { mode: "triage", onAction: () => {} }) },
  });
  expect(body).toContain("<code>x</code>");
  expect(body).toMatch(/<a[^>]*>[\s\S]*<code>x<\/code>[\s\S]*<\/a>/);
  expect(body).not.toContain("\u0000");
});

test("Markdown strips literal NUL from input before processing", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["md"] },
        { id: "md", component: "Markdown", text: "hello\u0000world" },
      ],
      { item: {}, agent: {} },
    ),
  );
  const { body } = render(A2uiCard, {
    props: { surface: createItemSurface(item, { mode: "triage", onAction: () => {} }) },
  });
  expect(body).toContain("helloworld");
  expect(body).not.toContain("\u0000");
});

test("B4-1: a node with ancestors:[] cannot defeat the depth/cycle guard", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const base = ideaPacket().items[0]!;
  const cyclic: ItemV2 = {
    ...base,
    item_id: "cycle-ancestors",
    card: [
      { id: "root", component: "Card", title: "Cycle root", children: ["a"], ancestors: [] },
      { id: "a", component: "Card", title: "Cycle child", children: ["root"], ancestors: [] },
    ],
  };
  const surface = createItemSurface(cyclic, { mode: "triage", onAction: () => {} });
  const { body } = render(A2uiCard, { props: { surface } });
  expect(body).toContain("Cycle root");
  expect(body).toContain("Cycle child");
}, 3000);

test("hand-built cyclic surface renders without hanging", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const base = ideaPacket().items[0]!;
  const cyclic: ItemV2 = {
    ...base,
    item_id: "cycle-1",
    card: [
      { id: "root", component: "Card", title: "Cycle root", children: ["a"] },
      { id: "a", component: "Card", title: "Cycle child", children: ["root"] },
    ],
  };
  const surface = createItemSurface(cyclic, { mode: "triage", onAction: () => {} });
  const { body } = render(A2uiCard, { props: { surface } });
  expect(body).toContain("Cycle root");
  expect(body).toContain("Cycle child");
}, 3000);

async function loadA2uiCardWithAnswers() {
  const { registerAnswerSurfaces } = await import("../src/ruling/v2/components/answers");
  registerAnswerSurfaces();
  return loadA2uiCard();
}

function packetWithRuling(
  ruling: ItemV2["ruling"],
  card: ItemV2["card"],
  data: ItemV2["data"] = { item: {}, agent: {} },
): PacketV2 {
  const base = ideaPacket();
  const item = base.items[0]!;
  return { ...base, items: [{ ...item, ruling, data, card }] };
}

test("a card title renders as h2.a2ui-card-title", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCard();
  const item = loadItem(ideaPacket());
  const { body } = render(A2uiCard, {
    props: { surface: createItemSurface(item, { mode: "triage", onAction: () => {} }) },
  });
  expect(body).toContain('<h2 class="a2ui-card-title">Cache the ruling queue</h2>');
});

test("quote, reviewed, candidate and note fields each sit in their own a2ui-field", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCardWithAnswers();

  const quoteItem = loadItem(
    packetWithRuling(
      { kind: "ack", actions: ["ack"], needs_quote: true, note: "optional" },
      [
        { id: "root", component: "Card", children: ["choices"] },
        { id: "choices", component: "Choices" },
      ],
    ),
  );
  const quoteHtml = render(A2uiCard, {
    props: { surface: createItemSurface(quoteItem, { mode: "triage", onAction: () => {} }) },
  }).body;
  expect(quoteHtml).toMatch(
    /<div class="a2ui-field">\s*<label[^>]*for="[^"]+-quote"[^>]*>[\s\S]*?<\/label>\s*<input[^>]*id="[^"]+-quote"/,
  );
  expect(quoteHtml).toMatch(
    /<div class="a2ui-field">\s*<label[^>]*for="[^"]+-note"[^>]*>[\s\S]*?<\/label>\s*<textarea[^>]*id="[^"]+-note"[^>]*data-note-field/,
  );

  const lockItem = loadItem(
    packetWithRuling(
      { kind: "approve", actions: ["approve"], flow_lock: true, note: "optional" },
      [
        { id: "root", component: "Card", children: ["choices"] },
        { id: "choices", component: "Choices" },
      ],
    ),
  );
  const lockHtml = render(A2uiCard, {
    props: { surface: createItemSurface(lockItem, { mode: "triage", onAction: () => {} }) },
  }).body;
  expect(lockHtml).toContain('placeholder="Reviewed ref (outline/visuals)…"');
  expect(lockHtml).toContain('placeholder="Candidate ref (outline/visuals)…"');
  expect(lockHtml).toMatch(
    /<div class="a2ui-field">\s*<label[^>]*for="[^"]+-lock-quote"[^>]*>[\s\S]*?<\/label>\s*<input[^>]*id="[^"]+-lock-quote"/,
  );
  expect(lockHtml).toMatch(
    /<div class="a2ui-field">\s*<label[^>]*for="[^"]+-reviewed"[^>]*>[\s\S]*?<\/label>\s*<input[^>]*id="[^"]+-reviewed"/,
  );
  expect(lockHtml).toMatch(
    /<div class="a2ui-field">\s*<label[^>]*for="[^"]+-candidate"[^>]*>[\s\S]*?<\/label>\s*<input[^>]*id="[^"]+-candidate"/,
  );
  expect(lockHtml).toMatch(
    /<div class="a2ui-field">\s*<label[^>]*for="[^"]+-note"[^>]*>[\s\S]*?<\/label>\s*<textarea[^>]*id="[^"]+-note"[^>]*data-note-field/,
  );
});

test("TagVerdicts wraps the note label and textarea in a2ui-field", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCardWithAnswers();
  const item = loadItem(
    packetWithRuling(
      { kind: "tags", tags: ["scope"], severities: ["clear", "mild"], note: "optional" },
      [
        { id: "root", component: "Card", children: ["tags"] },
        { id: "tags", component: "TagVerdicts" },
      ],
    ),
  );
  const html = render(A2uiCard, {
    props: { surface: createItemSurface(item, { mode: "triage", onAction: () => {} }) },
  }).body;
  expect(html).toMatch(
    /<div class="a2ui-field">\s*<label[^>]*for="[^"]+-note"[^>]*>[\s\S]*?<\/label>\s*<textarea[^>]*id="[^"]+-note"[^>]*data-note-field/,
  );
  const forId = html.match(/<label[^>]*for="([^"]+-note)"/);
  expect(forId).not.toBeNull();
  expect(html).toContain(`id="${forId![1]}"`);
  expect(html).toContain("data-note-field");
});

test("ConflictSides wraps the note label and textarea in a2ui-field", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const A2uiCard = await loadA2uiCardWithAnswers();
  const item = loadItem(
    packetWithRuling(
      { kind: "conflict", tags: ["scope"], severities: ["clear", "mild"], note: "optional" },
      [
        { id: "root", component: "Card", children: ["sides"] },
        { id: "sides", component: "ConflictSides" },
      ],
    ),
  );
  const html = render(A2uiCard, {
    props: { surface: createItemSurface(item, { mode: "triage", onAction: () => {} }) },
  }).body;
  expect(html).toMatch(
    /<div class="a2ui-field">\s*<label[^>]*for="[^"]+-note"[^>]*>[\s\S]*?<\/label>\s*<textarea[^>]*id="[^"]+-note"[^>]*data-note-field/,
  );
  const forId = html.match(/<label[^>]*for="([^"]+-note)"/);
  expect(forId).not.toBeNull();
  expect(html).toContain(`id="${forId![1]}"`);
  expect(html).toContain("data-note-field");
});

test("(b) setRuling reveals the suggestion and Matches the agent without remounting", async () => {
  installHappyDom();
  mkdirSync(clientOut, { recursive: true });
  const cardUrl = compileClientCardTree(clientOut);
  const { createItemSurface } = await loadSurfaceApi();
  const { default: A2uiCard } = (await import(cardUrl)) as { default: unknown };
  const { mount, unmount, flushSync } = (await import(
    pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/index-client.js")).href
  )) as {
    mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown;
    unmount: (instance: unknown) => void;
    flushSync: (fn?: () => void) => void;
  };

  const item = loadItem(ideaPacket());
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(A2uiCard, { target, props: { surface } });
  flushSync();

  expect(target.textContent).toContain("Cache the ruling queue");
  expect(target.textContent).toContain("Keep the last packet in memory.");
  expect(target.textContent).not.toContain("The queue reloads on every visit.");
  expect(target.textContent).not.toContain("Matches the agent");

  surface.setRuling({ status: "ruled", value: "promote_to_spec" });
  flushSync();

  expect(target.textContent).toContain("The queue reloads on every visit.");
  expect(target.textContent).toContain("Matches the agent");

  unmount(instance);
  target.remove();
});

test("(d) Copy calls navigator.clipboard.writeText and emits no ruling action", async () => {
  installHappyDom();
  mkdirSync(clientOut, { recursive: true });
  const cardUrl = compileClientCardTree(clientOut);
  const { createItemSurface } = await loadSurfaceApi();
  const { default: A2uiCard } = (await import(cardUrl)) as { default: unknown };
  const { mount, unmount, flushSync } = (await import(
    pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/index-client.js")).href
  )) as {
    mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown;
    unmount: (instance: unknown) => void;
    flushSync: (fn?: () => void) => void;
  };

  const writes: string[] = [];
  const clipboard = navigator.clipboard;
  const original = clipboard.writeText.bind(clipboard);
  clipboard.writeText = async (text: string) => {
    writes.push(text);
    return original(text);
  };

  const actions: Array<{ name: string }> = [];
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["copy"] },
        {
          id: "copy",
          component: "Copy",
          text: "copied-token",
          label: "Copy token",
          action: { event: { name: "copy" } },
        },
      ],
      { item: {}, agent: {} },
    ),
  );
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(A2uiCard, { target, props: { surface } });
  flushSync();

  const button = target.querySelector("button");
  expect(button).not.toBeNull();
  expect(button?.textContent).toContain("Copy token");
  button?.click();
  await settle();

  expect(writes).toEqual(["copied-token"]);
  expect(actions.filter((action) => action.name === "copy")).toHaveLength(1);
  expect(actions.filter((action) => action.name === "rule")).toHaveLength(0);

  unmount(instance);
  target.remove();
});

async function mountCard(surface: unknown): Promise<{
  target: HTMLElement;
  instance: unknown;
  unmount: (instance: unknown) => void;
  flushSync: (fn?: () => void) => void;
}> {
  installHappyDom();
  mkdirSync(clientOut, { recursive: true });
  const cardUrl = compileClientCardTree(clientOut);
  const { default: A2uiCard } = (await import(cardUrl)) as { default: unknown };
  const { mount, unmount, flushSync } = (await import(
    pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/index-client.js")).href
  )) as {
    mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown;
    unmount: (instance: unknown) => void;
    flushSync: (fn?: () => void) => void;
  };
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(A2uiCard, { target, props: { surface } });
  flushSync();
  return { target, instance, unmount, flushSync };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

test("Copy with action rule dispatches no rule action", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const actions: Array<{ name: string }> = [];
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["copy"] },
        {
          id: "copy",
          component: "Copy",
          text: "copied-token",
          label: "Copy token",
          action: { event: { name: "rule" } },
        },
      ],
      { item: {}, agent: {} },
    ),
  );
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount } = await mountCard(surface);
  const button = target.querySelector("button");
  expect(button).not.toBeNull();
  button?.click();
  await settle();
  expect(actions.filter((action) => action.name === "rule")).toHaveLength(0);
  unmount(instance);
  target.remove();
});

test("OpenLink with action rule dispatches no rule action", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const actions: Array<{ name: string }> = [];
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["link"] },
        {
          id: "link",
          component: "OpenLink",
          url: "https://ok.example/docs",
          label: "Docs",
          action: { event: { name: "rule" } },
        },
      ],
      { item: {}, agent: {} },
    ),
  );
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount } = await mountCard(surface);
  const anchor = target.querySelector("a");
  expect(anchor).not.toBeNull();
  anchor?.click();
  await settle();
  expect(actions.filter((action) => action.name === "rule")).toHaveLength(0);
  unmount(instance);
  target.remove();
});

test("OpenLink with action open dispatches only open for a safe url", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const actions: Array<{ name: string; context: Record<string, unknown> }> = [];
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["link"] },
        {
          id: "link",
          component: "OpenLink",
          url: "https://ok.example/docs",
          label: "Docs",
          action: { event: { name: "open" } },
        },
      ],
      { item: {}, agent: {} },
    ),
  );
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount } = await mountCard(surface);
  const anchor = target.querySelector("a");
  expect(anchor).not.toBeNull();
  anchor?.click();
  await settle();
  expect(actions).toEqual([
    {
      name: "open",
      sourceComponentId: "link",
      context: { url: "https://ok.example/docs" },
    },
  ]);
  unmount(instance);
  target.remove();
});

test("Copy rejection shows Couldn't copy and dispatches nothing", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const actions: Array<{ name: string }> = [];
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["copy"] },
        {
          id: "copy",
          component: "Copy",
          text: "copied-token",
          label: "Copy token",
          action: { event: { name: "copy" } },
        },
      ],
      { item: {}, agent: {} },
    ),
  );
  const surface = createItemSurface(item, {
    mode: "triage",
    onAction: (action) => {
      actions.push(action);
    },
  });
  const { target, instance, unmount } = await mountCard(surface);
  const clipboard = navigator.clipboard;
  clipboard.writeText = async () => {
    throw new Error("denied");
  };
  const button = target.querySelector("button");
  expect(button).not.toBeNull();
  button?.click();
  await settle();
  expect(target.textContent).toContain("Couldn't copy");
  expect(actions).toEqual([]);
  unmount(instance);
  target.remove();
});

async function mountCardWithAnswers(surface: unknown): Promise<{
  target: HTMLElement;
  instance: unknown;
  unmount: (instance: unknown) => void;
  flushSync: (fn?: () => void) => void;
}> {
  installHappyDom();
  mkdirSync(clientOut, { recursive: true });
  const cardUrl = compileClientCardTree(clientOut);
  const answersUrl = compileClientAnswers(clientOut);
  const { registerAnswerSurfaces } = (await import(answersUrl + "?t=" + Date.now())) as {
    registerAnswerSurfaces: () => void;
  };
  registerAnswerSurfaces();
  const { default: A2uiCard } = (await import(cardUrl + "?answers=" + Date.now())) as { default: unknown };
  const { mount, unmount, flushSync } = (await import(
    pathToFileURL(join(import.meta.dir, "../node_modules/svelte/src/index-client.js")).href
  )) as {
    mount: (component: unknown, options: { target: Element; props: Record<string, unknown> }) => unknown;
    unmount: (instance: unknown) => void;
    flushSync: (fn?: () => void) => void;
  };
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(A2uiCard, { target, props: { surface } });
  flushSync();
  return { target, instance, unmount, flushSync };
}

function fieldControls(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll(".a2ui-field")] as HTMLElement[];
}

test("each a2ui-field wraps one label and its control and keeps the for link", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const item = loadItem(
    packetWithRuling(
      { kind: "approve", actions: ["approve"], flow_lock: true, note: "optional" },
      [
        { id: "root", component: "Card", children: ["choices"] },
        { id: "choices", component: "Choices" },
      ],
    ),
  );
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const { target, instance, unmount } = await mountCardWithAnswers(surface);
  const fields = fieldControls(target);
  expect(fields.length).toBeGreaterThanOrEqual(4);
  for (const field of fields) {
    const labels = field.querySelectorAll("label");
    const controls = field.querySelectorAll("input, textarea");
    expect(labels).toHaveLength(1);
    expect(controls).toHaveLength(1);
    const labelled = labels[0]?.getAttribute("for");
    expect(labelled).toBeTruthy();
    expect(controls[0]?.id).toBe(labelled);
  }
  const note = target.querySelector("textarea[data-note-field]");
  expect(note).not.toBeNull();
  unmount(instance);
  target.remove();
});

test("a read-only preview with a command has an enabled Copy command button that copies", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const writes: string[] = [];
  const item = loadItem(
    packetWithRuling(
      { kind: "preview", command: "echo read-only-preview", read_only: true },
      [
        { id: "root", component: "Card", children: ["cmd"] },
        { id: "cmd", component: "CommandPreview" },
      ],
    ),
  );
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const { target, instance, unmount, flushSync } = await mountCardWithAnswers(surface);
  const clipboard = navigator.clipboard;
  const original = clipboard.writeText.bind(clipboard);
  clipboard.writeText = async (text: string) => {
    writes.push(text);
  };
  const button = [...target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Copy command"),
  ) as HTMLButtonElement | undefined;
  expect(button).toBeDefined();
  expect(button?.disabled).toBe(false);
  button?.click();
  await settle();
  flushSync();
  expect(writes).toEqual(["echo read-only-preview"]);
  const after = [...target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Copied") || (entry.textContent ?? "").includes("Copy command"),
  );
  expect(after?.textContent).toContain("Copied");
  clipboard.writeText = original;
  unmount(instance);
  target.remove();
});

test("Copy command says Copied only after the clipboard write", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const item = loadItem(
    packetWithRuling(
      { kind: "preview", command: "echo copied-ok" },
      [
        { id: "root", component: "Card", children: ["cmd"] },
        { id: "cmd", component: "CommandPreview" },
      ],
    ),
  );
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const { target, instance, unmount, flushSync } = await mountCardWithAnswers(surface);
  const writes: string[] = [];
  const clipboard = navigator.clipboard;
  const original = clipboard.writeText.bind(clipboard);
  clipboard.writeText = async (text: string) => {
    writes.push(text);
  };
  const button = [...target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Copy command"),
  ) as HTMLButtonElement | undefined;
  expect(button).toBeDefined();
  expect(button?.textContent).toContain("Copy command");
  expect(button?.textContent).not.toContain("Copied");
  button?.click();
  await settle();
  flushSync();
  expect(writes).toEqual(["echo copied-ok"]);
  const after = [...target.querySelectorAll("button")].find((entry) =>
    (entry.textContent ?? "").includes("Copied") || (entry.textContent ?? "").includes("Copy command"),
  );
  expect(after?.textContent).toContain("Copied");
  clipboard.writeText = original;
  unmount(instance);
  target.remove();
});

test("Copy command leaves the label unchanged when there is no clipboard", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const item = loadItem(
    packetWithRuling(
      { kind: "preview", command: "echo no-clipboard" },
      [
        { id: "root", component: "Card", children: ["cmd"] },
        { id: "cmd", component: "CommandPreview" },
      ],
    ),
  );
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const { target, instance, unmount, flushSync } = await mountCardWithAnswers(surface);
  const hadOwnClipboard = Object.prototype.hasOwnProperty.call(navigator, "clipboard");
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const clipboardBefore = navigator.clipboard;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  try {
    const button = [...target.querySelectorAll("button")].find((entry) =>
      (entry.textContent ?? "").includes("Copy command"),
    ) as HTMLButtonElement | undefined;
    expect(button).toBeDefined();
    button?.click();
    await settle();
    flushSync();
    const after = [...target.querySelectorAll("button")].find((entry) =>
      (entry.textContent ?? "").includes("Copied") || (entry.textContent ?? "").includes("Copy command"),
    );
    expect(after?.textContent).toContain("Copy command");
    expect(after?.textContent).not.toContain("Copied");
  } finally {
    if (hadOwnClipboard && descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
    else delete (navigator as { clipboard?: unknown }).clipboard;
    unmount(instance);
    target.remove();
  }
  expect(navigator.clipboard).toBe(clipboardBefore);
  expect(typeof navigator.clipboard?.writeText).toBe("function");
});

test("M-3: Image restores zoom in/out and target width from v1 ImageViewer", async () => {
  const { createItemSurface } = await loadSurfaceApi();
  const item = loadItem(
    packetWithCard(
      [
        { id: "root", component: "Card", children: ["img"] },
        {
          id: "img",
          component: "Image",
          src: "https://ok.example/pic.png",
          alt: "Zoom figure",
          targetWidthPx: 320,
        },
      ],
      { item: {}, agent: {} },
    ),
  );
  const surface = createItemSurface(item, { mode: "triage", onAction: () => {} });
  const { target, instance, unmount, flushSync } = await mountCard(surface);
  expect(target.textContent).toContain("Target 320px");
  expect(target.textContent).toContain("100%");
  const zoomIn = target.querySelector('button[aria-label="Zoom in"]') as HTMLButtonElement | null;
  const zoomOut = target.querySelector('button[aria-label="Zoom out"]') as HTMLButtonElement | null;
  expect(zoomIn).not.toBeNull();
  expect(zoomOut).not.toBeNull();
  zoomIn?.click();
  flushSync();
  expect(target.textContent).toContain("125%");
  const img = target.querySelector("img") as HTMLImageElement | null;
  expect(img?.getAttribute("style") ?? "").toContain("400px");
  zoomOut?.click();
  flushSync();
  expect(target.textContent).toContain("100%");
  unmount(instance);
  target.remove();
});
