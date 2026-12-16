import { expect, test } from "bun:test";
import { choicesFor, chosenLabel, chosenValue, labelFor } from "../src/ruling/choices";
import type { RulingAnswerSpec, SavedAnswerEntry } from "../src/ruling/types";

test("labelFor prefers an explicit label", () => {
  expect(labelFor({ kind: "ack", actions: ["ack"], labels: { ack: "Seen, no action" } }, "ack")).toBe(
    "Seen, no action",
  );
});

test("labelFor humanises a raw value: underscores to spaces, first letter capital", () => {
  expect(labelFor({ kind: "ack", actions: ["promote_to_spec"] }, "promote_to_spec")).toBe("Promote to spec");
});

test("a blank or non-string label falls back to the humanised value", () => {
  const blank = { kind: "ack", actions: ["promote_to_spec"], labels: { promote_to_spec: "   " } } as unknown as RulingAnswerSpec;
  const numeric = { kind: "ack", actions: ["promote_to_spec"], labels: { promote_to_spec: 3 } } as unknown as RulingAnswerSpec;
  expect(labelFor(blank, "promote_to_spec")).toBe("Promote to spec");
  expect(labelFor(numeric, "promote_to_spec")).toBe("Promote to spec");
});

test("a label for an unknown value adds no choice", () => {
  const spec: RulingAnswerSpec = {
    kind: "ack",
    actions: ["ack"],
    labels: { ack: "Seen", ghost: "Not an action" },
  };
  expect(choicesFor(spec).map((c) => c.value)).toEqual(["ack"]);
});

test("binary present/absent without labels keeps the default button text", () => {
  const spec: RulingAnswerSpec = { kind: "binary", positive: "present", negative: "absent" };
  expect(labelFor(spec, "present")).toBe("Yes, defect present");
  expect(labelFor(spec, "absent")).toBe("No, absent");
});

test("binary with a custom positive uses the humanised value", () => {
  const spec: RulingAnswerSpec = { kind: "binary", positive: "Archive", negative: "keep" };
  expect(labelFor(spec, "Archive")).toBe("Archive");
});

test("binary choices carry {value} payloads, positive first", () => {
  const spec: RulingAnswerSpec = { kind: "binary", positive: "present", negative: "absent" };
  expect(choicesFor(spec)).toEqual([
    { value: "present", label: "Yes, defect present", payload: { value: "present" } },
    { value: "absent", label: "No, absent", payload: { value: "absent" } },
  ]);
});

test("ack and approve choices carry {action} payloads", () => {
  expect(choicesFor({ kind: "ack", actions: ["ack"] })).toEqual([
    { value: "ack", label: "Ack", payload: { action: "ack" } },
  ]);
  expect(choicesFor({ kind: "approve", actions: ["approve", "dismiss"] }).map((c) => c.payload)).toEqual([
    { action: "approve" },
    { action: "dismiss" },
  ]);
});

test("classify choices carry {classification} payloads", () => {
  expect(choicesFor({ kind: "classify", options: ["fixed"] })).toEqual([
    { value: "fixed", label: "Fixed", payload: { classification: "fixed" } },
  ]);
});

test("defaults apply when a list is absent", () => {
  expect(choicesFor({ kind: "ack" }).map((c) => c.value)).toEqual(["ack"]);
  expect(choicesFor({ kind: "approve" }).map((c) => c.value)).toEqual(["approve", "dismiss"]);
  expect(choicesFor({ kind: "classify" }).map((c) => c.value)).toEqual([
    "fixed",
    "false_positive",
    "accepted",
  ]);
});

test("tags, conflict_choice and preview have no choices", () => {
  expect(choicesFor({ kind: "tags", tags: ["a"], severities: [] })).toEqual([]);
  expect(choicesFor({ kind: "conflict_choice" })).toEqual([]);
  expect(choicesFor({ kind: "preview" })).toEqual([]);
});

test("chosenValue reads value, action or classification, and null otherwise", () => {
  const binary: SavedAnswerEntry = { answer: { value: "absent" } };
  const ack: SavedAnswerEntry = { answer: { action: "promote_to_spec", note: null } };
  const classify: SavedAnswerEntry = { answer: { classification: "fixed" } };
  const tags: SavedAnswerEntry = { answer: { verdicts: { a: "keep" } } };
  const skipped: SavedAnswerEntry = { answer: { value: "absent" }, skipped: true };
  expect(chosenValue(binary)).toBe("absent");
  expect(chosenValue(ack)).toBe("promote_to_spec");
  expect(chosenValue(classify)).toBe("fixed");
  expect(chosenValue(tags)).toBeNull();
  expect(chosenValue(skipped)).toBeNull();
  expect(chosenValue(undefined)).toBeNull();
});

test("chosenLabel uses the spec label for the chosen value", () => {
  const spec: RulingAnswerSpec = { kind: "ack", actions: ["ack"], labels: { ack: "Seen" } };
  expect(chosenLabel(spec, { answer: { action: "ack" } })).toBe("Seen");
  expect(chosenLabel(spec, undefined)).toBeNull();
  expect(chosenLabel(spec, { answer: { verdicts: {} } })).toBeNull();
});
