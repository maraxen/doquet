import { expect, test } from "bun:test";
import { batchEligible, promoteRelayedEligible } from "../src/ruling/v2/item-adapt";
import type { ItemV2, RulingSpecV2 } from "../src/ruling/v2/types";

type BatchKind = "promote_relayed" | "ack" | "classify";
type RulingKind = RulingSpecV2["kind"];

type Row = {
  kind: RulingKind;
  batch: BatchKind | undefined;
  workflow: string | undefined;
  translated: boolean;
  note: "required" | undefined;
  eligible: boolean;
};

// Literal expected values from 0.3.0 batchEligible, except a conflict ruling
// with note "required" and batch kind promote_relayed, which stays unselectable.
const ROWS: Row[] = [
  { kind: "ack", batch: undefined, workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: undefined, workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: undefined, workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: undefined, workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: undefined, workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: undefined, workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: undefined, workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: undefined, workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "promote_relayed", workflow: undefined, translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "promote_relayed", workflow: "", translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "promote_relayed", workflow: "open", translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "promote_relayed", workflow: "relayed", translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "promote_relayed", workflow: "rejected", translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "promote_relayed", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "promote_relayed", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "promote_relayed", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "ack", workflow: undefined, translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "ack", workflow: "", translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "ack", workflow: "open", translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "ack", workflow: "relayed", translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "ack", workflow: "rejected", translated: false, note: undefined, eligible: true },
  { kind: "ack", batch: "ack", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "ack", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "ack", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "classify", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "classify", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "classify", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "classify", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "classify", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "classify", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "classify", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "ack", batch: "classify", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: undefined, workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: undefined, workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: undefined, workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: undefined, workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: undefined, workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: undefined, workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: undefined, workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: undefined, workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "promote_relayed", workflow: undefined, translated: false, note: undefined, eligible: true },
  { kind: "approve", batch: "promote_relayed", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "promote_relayed", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "promote_relayed", workflow: "relayed", translated: false, note: undefined, eligible: true },
  { kind: "approve", batch: "promote_relayed", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "promote_relayed", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "promote_relayed", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "promote_relayed", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "ack", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "ack", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "ack", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "ack", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "ack", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "ack", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "ack", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "ack", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "classify", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "classify", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "classify", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "classify", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "classify", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "classify", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "classify", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "approve", batch: "classify", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: undefined, workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: undefined, workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: undefined, workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: undefined, workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: undefined, workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: undefined, workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: undefined, workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: undefined, workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "promote_relayed", workflow: undefined, translated: false, note: undefined, eligible: true },
  { kind: "choice", batch: "promote_relayed", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "promote_relayed", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "promote_relayed", workflow: "relayed", translated: false, note: undefined, eligible: true },
  { kind: "choice", batch: "promote_relayed", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "promote_relayed", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "promote_relayed", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "promote_relayed", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "ack", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "ack", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "ack", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "ack", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "ack", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "ack", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "ack", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "ack", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "classify", workflow: undefined, translated: false, note: undefined, eligible: true },
  { kind: "choice", batch: "classify", workflow: "", translated: false, note: undefined, eligible: true },
  { kind: "choice", batch: "classify", workflow: "open", translated: false, note: undefined, eligible: true },
  { kind: "choice", batch: "classify", workflow: "relayed", translated: false, note: undefined, eligible: true },
  { kind: "choice", batch: "classify", workflow: "rejected", translated: false, note: undefined, eligible: true },
  { kind: "choice", batch: "classify", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "classify", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "choice", batch: "classify", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: undefined, workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: undefined, workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: undefined, workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: undefined, workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: undefined, workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: undefined, workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: undefined, workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: undefined, workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "promote_relayed", workflow: undefined, translated: false, note: undefined, eligible: true },
  { kind: "tags", batch: "promote_relayed", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "promote_relayed", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "promote_relayed", workflow: "relayed", translated: false, note: undefined, eligible: true },
  { kind: "tags", batch: "promote_relayed", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "promote_relayed", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "promote_relayed", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "promote_relayed", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "ack", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "ack", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "ack", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "ack", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "ack", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "ack", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "ack", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "ack", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "classify", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "classify", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "classify", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "classify", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "classify", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "classify", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "classify", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "tags", batch: "classify", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: undefined, workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: undefined, workflow: undefined, translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: undefined, workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: undefined, workflow: "", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: undefined, workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: undefined, workflow: "open", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: undefined, workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: undefined, workflow: "relayed", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: undefined, workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: undefined, workflow: "rejected", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: undefined, workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: undefined, workflow: "conflict", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: undefined, workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: undefined, workflow: "confirmed", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: undefined, workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: undefined, workflow: "acked", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: undefined, translated: false, note: undefined, eligible: true },
  { kind: "conflict", batch: "promote_relayed", workflow: undefined, translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "open", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "relayed", translated: false, note: undefined, eligible: true },
  { kind: "conflict", batch: "promote_relayed", workflow: "relayed", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "rejected", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "conflict", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "confirmed", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "promote_relayed", workflow: "acked", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "ack", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "ack", workflow: undefined, translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "ack", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "ack", workflow: "", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "ack", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "ack", workflow: "open", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "ack", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "ack", workflow: "relayed", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "ack", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "ack", workflow: "rejected", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "ack", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "ack", workflow: "conflict", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "ack", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "ack", workflow: "confirmed", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "ack", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "ack", workflow: "acked", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "classify", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "classify", workflow: undefined, translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "classify", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "classify", workflow: "", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "classify", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "classify", workflow: "open", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "classify", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "classify", workflow: "relayed", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "classify", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "classify", workflow: "rejected", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "classify", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "classify", workflow: "conflict", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "classify", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "classify", workflow: "confirmed", translated: false, note: "required", eligible: false },
  { kind: "conflict", batch: "classify", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "conflict", batch: "classify", workflow: "acked", translated: false, note: "required", eligible: false },
  { kind: "preview", batch: undefined, workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: undefined, workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: undefined, workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: undefined, workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: undefined, workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: undefined, workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: undefined, workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: undefined, workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "promote_relayed", workflow: undefined, translated: false, note: undefined, eligible: true },
  { kind: "preview", batch: "promote_relayed", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "promote_relayed", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "promote_relayed", workflow: "relayed", translated: false, note: undefined, eligible: true },
  { kind: "preview", batch: "promote_relayed", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "promote_relayed", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "promote_relayed", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "promote_relayed", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "ack", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "ack", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "ack", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "ack", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "ack", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "ack", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "ack", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "ack", workflow: "acked", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "classify", workflow: undefined, translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "classify", workflow: "", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "classify", workflow: "open", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "classify", workflow: "relayed", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "classify", workflow: "rejected", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "classify", workflow: "conflict", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "classify", workflow: "confirmed", translated: false, note: undefined, eligible: false },
  { kind: "preview", batch: "classify", workflow: "acked", translated: false, note: undefined, eligible: false },
];

function rulingOf(kind: RulingKind, note: "required" | undefined): RulingSpecV2 {
  if (kind === "ack") return { kind: "ack", actions: ["ack", "dismiss"] };
  if (kind === "approve") return { kind: "approve", actions: ["approve", "dismiss"] };
  if (kind === "choice") {
    return {
      kind: "choice",
      choices: [
        { value: "keep", label: "Keep" },
        { value: "drop", label: "Drop" },
      ],
    };
  }
  if (kind === "tags") return { kind: "tags", tags: ["claim_scope"], severities: ["clear", "mild"] };
  if (kind === "conflict") {
    return {
      kind: "conflict",
      tags: ["claim_scope"],
      severities: ["clear", "mild"],
      ...(note !== undefined ? { note } : {}),
      candidates: [{ ruling_id: "r-x", verdicts: { claim_scope: "clear" } }],
    };
  }
  return { kind: "preview" };
}

function itemOf(row: Row): ItemV2 {
  const meta: Record<string, unknown> = {};
  if (row.batch !== undefined) meta.batch_kind = row.batch;
  if (row.workflow !== undefined) meta.workflow_status = row.workflow;
  if (row.batch === "promote_relayed" && row.kind !== "ack") {
    meta.relayed_candidates = [{ ruling_id: "r-x", verdicts: { claim_scope: "clear" } }];
  }
  return {
    item_id: "x",
    inputs_sha256: "a".repeat(64),
    ruling: rulingOf(row.kind, row.note),
    data: {
      item: { title: "x" },
      agent: Object.keys(meta).length > 0 ? { triage_meta: meta } : {},
    },
    card: [],
  };
}

test("batchEligible matches 0.3.0 except required-note conflict promote_relayed", () => {
  expect(ROWS.length).toBe(224);
  const mismatches: string[] = [];
  for (const row of ROWS) {
    const got = batchEligible(itemOf(row), new Map());
    if (got !== row.eligible) {
      mismatches.push(
        `${row.kind} batch=${String(row.batch)} workflow=${JSON.stringify(row.workflow)} translated=${row.translated} note=${String(row.note)} expected ${row.eligible} got ${got}`,
      );
    }
  }
  expect(mismatches).toEqual([]);
});

function withFields(row: Row, fields: Record<string, string[]>): ItemV2 {
  const item = itemOf(row);
  item.ruling = { ...item.ruling, fields_required_for: fields } as RulingSpecV2;
  return item;
}

test("a card that lists any box in fields_required_for is not batch eligible", () => {
  const rows = ROWS.filter((row) => row.kind === "ack" || row.kind === "approve");
  for (const row of rows) {
    const action = row.kind === "ack" ? "ack" : "approve";
    const listed = withFields(row, { dismiss: ["quote"] });
    expect(batchEligible(listed, new Map())).toBe(false);
    expect(promoteRelayedEligible(listed)).toBe(false);
    expect(batchEligible(withFields(row, { [action]: ["quote"] }), new Map())).toBe(false);

    for (const empty of [{}, { [action]: [], dismiss: [] }]) {
      const plain = itemOf(row);
      const none = withFields(row, empty);
      expect(batchEligible(none, new Map())).toBe(row.eligible);
      expect(promoteRelayedEligible(none)).toBe(promoteRelayedEligible(plain));
    }
  }
});
