import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { plugin } from "bun";
import { compile } from "svelte/compiler";
import { render } from "svelte/server";
import { FORBIDDEN_SHOW_KEYS } from "../src/ruling/blind-filter";
import {
  isRevealed,
  suggestionAgreement,
  suggestionLabel,
  visibleSuggestion,
} from "../src/ruling/reveal";
import type { TriageRulingItem, WorkbenchSnapshot } from "../src/ruling/types";

plugin({
  name: "svelte-server-compile",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const { js } = compile(source, { filename: path, generate: "server" });
      return { contents: js.code, loader: "js" };
    });
  },
});

const SUGGESTION = "Agent suggests Dismiss \u2014 done: the hook writes the log itself (hooks/a.sh:10).";
const ack = { kind: "ack", actions: ["keep", "dismiss"] } as const;

function item(id: string, reveal?: "always" | "after_ruling"): TriageRulingItem {
  return {
    client_id: id,
    item_id: `item|${id}`,
    feature: "idea.triage",
    adapter: "idea.triage",
    inputs_sha256: "5".repeat(64),
    answer: ack,
    show: { text: `Idea text ${id}.` },
    triage_meta: { suggestion: SUGGESTION, ...(reveal ? { suggestion_reveal: reveal } : {}) },
  } as unknown as TriageRulingItem;
}

function snapshot(items: TriageRulingItem[], answers: WorkbenchSnapshot["answers"] = {}): WorkbenchSnapshot {
  return {
    packet_v: 2,
    packet_id: "pkt-reveal",
    epistemic_mode: "triage",
    read_only: false,
    total_open_count: items.length,
    remaining_count: 0,
    items,
    revs: {},
    answers,
  } as unknown as WorkbenchSnapshot;
}

async function html(snap: WorkbenchSnapshot, initialTab: "open" | "done" = "open"): Promise<string> {
  const { default: TriageWorkbench } = await import("../src/ruling/components/TriageWorkbench.svelte");
  return render(TriageWorkbench, { props: { initialSnapshot: snap, narrow: false, initialTab } }).body;
}

const MARKER = "the hook writes the log itself";

test("held back: an unruled after_ruling item has no suggestion anywhere in the DOM", async () => {
  const out = await html(snapshot([item("a", "after_ruling"), item("b", "after_ruling")]));
  expect(out).not.toContain(MARKER);
  expect(out).not.toContain("Suggested");
  expect(out).not.toContain("Suggestion:");
  // The Details drawer does not appear just because a suggestion exists.
  expect(out).not.toContain("wb-meta-details");
});

test("revealed: once ruled, the suggestion shows with the chosen answer", async () => {
  const out = await html(
    snapshot([item("a", "after_ruling")], { a: { answer: { action: "dismiss" }, rev: 1 } as never }),
  );
  // The ruled item is on screen as the open item, with its full text.
  expect(out).toContain(MARKER);
  expect(out).toContain("<strong>Suggested:</strong>");
  // And its row in the Done list carries a short chip next to the chosen answer.
  const done = await html(
    snapshot([item("a", "after_ruling")], { a: { answer: { action: "dismiss" }, rev: 1 } as never }),
    "done",
  );
  expect(done).toContain("Suggested: Dismiss (same)");
});

test("agree and differ are marked differently", async () => {
  const same = await html(
    snapshot([item("a", "after_ruling")], { a: { answer: { action: "dismiss" }, rev: 1 } as never }),
  );
  expect(same).toContain('data-suggestion-agreement="agree"');
  expect(same).not.toContain('data-suggestion-agreement="differ"');
  const other = await html(
    snapshot([item("a", "after_ruling")], { a: { answer: { action: "keep" }, rev: 1 } as never }),
    "done",
  );
  expect(other).toContain("Suggested: Dismiss (differs)");
  expect(other).toContain('data-suggestion-agreement="differ"');
  expect(other).not.toContain('data-suggestion-agreement="agree"');
});

test("a skipped item is not ruled, so the suggestion stays held back", async () => {
  const out = await html(
    snapshot([item("a", "after_ruling")], { a: { answer: { skipped: true }, skipped: true, rev: 1 } as never }),
  );
  expect(out).not.toContain(MARKER);
});

test("absent or always: shown in the Details drawer before ruling, as before", async () => {
  for (const reveal of [undefined, "always"] as const) {
    const out = await html(snapshot([item("a", reveal)]));
    expect(out).toContain("wb-meta-details");
    expect(out).toContain(`<strong>Suggestion:</strong> ${SUGGESTION.replace("\u2014", "\u2014")}`);
    expect(out).not.toContain("data-suggestion-agreement");
  }
});

test("reveal helpers", () => {
  const held = { suggestion: SUGGESTION, suggestion_reveal: "after_ruling" as const };
  expect(visibleSuggestion(held, "unruled")).toBeUndefined();
  expect(visibleSuggestion(held, "skipped")).toBeUndefined();
  expect(visibleSuggestion(held, "ruled")).toBe(SUGGESTION);
  expect(visibleSuggestion({ suggestion: SUGGESTION }, "unruled")).toBe(SUGGESTION);
  expect(visibleSuggestion({ suggestion: "  " }, "ruled")).toBeUndefined();
  expect(visibleSuggestion(undefined, "ruled")).toBeUndefined();
  expect(isRevealed(held, "ruled")).toBe(true);
  expect(isRevealed(held, "unruled")).toBe(false);
  expect(isRevealed({ suggestion: SUGGESTION }, "ruled")).toBe(false);
  expect(suggestionLabel(SUGGESTION)).toBe("Dismiss");
  expect(suggestionLabel("Agent suggests Keep as is.")).toBe("Keep as is");
  expect(suggestionLabel("no verb here")).toBeNull();
  expect(suggestionAgreement(SUGGESTION, "dismiss", "Dismiss")).toBe("agree");
  expect(suggestionAgreement(SUGGESTION, "keep", "Keep")).toBe("differ");
  expect(suggestionAgreement("free text", "keep", "Keep")).toBe("unknown");
  expect(suggestionAgreement(SUGGESTION, null, null)).toBe("unknown");
});

function valueItem(suggestedValue: string, text: string): TriageRulingItem {
  const base = item("v", "after_ruling") as unknown as Record<string, unknown>;
  return {
    ...base,
    answer: {
      kind: "ack",
      actions: ["seen", "dismiss"],
      labels: { seen: "Seen, no action" },
    },
    triage_meta: { suggestion: text, suggestion_reveal: "after_ruling", suggested_value: suggestedValue },
  } as unknown as TriageRulingItem;
}

test("suggested_value drives agreement and the chip label, not the text", async () => {
  const text = "Agent suggests something else entirely \u2014 reason.";
  const agree = await html(
    snapshot([valueItem("seen", text)], { v: { answer: { action: "seen" }, rev: 1 } as never }),
    "done",
  );
  expect(agree).toContain('data-suggestion-agreement="agree"');
  expect(agree).toContain("Suggested: Seen, no action (same)");
  const differ = await html(
    snapshot([valueItem("dismiss", text)], { v: { answer: { action: "seen" }, rev: 1 } as never }),
    "done",
  );
  expect(differ).toContain('data-suggestion-agreement="differ"');
  expect(differ).toContain("Suggested: Dismiss (differs)");
});

test("text fallback keeps commas inside a label", () => {
  const t = "Agent suggests Seen, no action \u2014 x";
  expect(suggestionLabel(t)).toBe("Seen, no action");
  expect(suggestionLabel("Agent suggests Defer (later) - x")).toBe("Defer");
  expect(suggestionAgreement(t, "seen", "Seen, no action")).toBe("agree");
  expect(suggestionAgreement(t, "dismiss", "Dismiss")).toBe("differ");
  expect(suggestionAgreement(t, "seen", "Seen", "dismiss")).toBe("differ");
  expect(suggestionAgreement("free", "ack", null, "ack")).toBe("agree");
  expect(suggestionAgreement("free", null, null, "ack")).toBe("unknown");
});

test("blind mode: the filter blocks suggestion and suggestion_reveal", () => {
  expect(FORBIDDEN_SHOW_KEYS.has("suggested_value")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("suggestion")).toBe(true);
  expect(FORBIDDEN_SHOW_KEYS.has("suggestion_reveal")).toBe(true);
});
