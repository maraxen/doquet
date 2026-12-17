import { choicesFor, type Choice } from "./choices";
import type { RulingAnswerSpec } from "./types";

export type VerdictSize = "compact" | "large";
export type VerdictRole = "primary" | "pair" | "quiet" | "grid";

export interface OrderedVerdict {
  value: string;
  label: string;
  payload: Record<string, unknown>;
  role: VerdictRole;
}

/**
 * The verdict that leads, when the spec names one: `swipe.right`, if it is one of the buttons and
 * is not irreversible. A leading button is the easiest to hit, so an irreversible one never leads.
 */
export function primaryOf(spec: RulingAnswerSpec): string | null {
  if (spec.kind === "preview") return null;
  const right = spec.swipe?.right;
  if (typeof right !== "string") return null;
  if (!choicesFor(spec).some((c) => c.value === right)) return null;
  if (spec.irreversible?.includes(right)) return null;
  return right;
}

/**
 * The source line on the current card: "file, local id" when the id's last `|` segment is
 * `file:local`, otherwise "source, segment". The adapter is never repeated.
 */
export function sourceLine(adapter: string, id: string, metaSource?: string | null): string {
  const segment = id.split("|").pop() ?? id;
  const colon = segment.lastIndexOf(":");
  if (colon > 0 && colon < segment.length - 1) {
    return `${segment.slice(0, colon)}, ${segment.slice(colon + 1)}`;
  }
  return `${metaSource ?? adapter}, ${segment}`;
}

/**
 * Click-time guard for a feed verdict: rule only when the card's item is the selected one;
 * otherwise select it and rule nothing. Returns whether `rule` ran.
 */
export function ruleIfSelected(
  itemId: string,
  selectedId: string | null | undefined,
  rule: () => void,
  select: (id: string) => void,
): boolean {
  if (selectedId !== itemId) {
    select(itemId);
    return false;
  }
  rule();
  return true;
}

/** Order and role of each verdict button. Pure: it only reorders and labels the choices it is given. */
export function orderVerdicts(choices: Choice[], primary: string | null, size: VerdictSize): OrderedVerdict[] {
  const lead = primary === null ? undefined : choices.find((c) => c.value === primary);
  const rest = choices.filter((c) => c !== lead);
  const make = (c: Choice, role: VerdictRole): OrderedVerdict => ({
    value: c.value,
    label: c.label,
    payload: c.payload,
    role,
  });
  if (size === "compact") {
    return [...(lead ? [lead] : []), ...rest].map((c) => make(c, "grid"));
  }
  return [
    ...(lead ? [make(lead, "primary")] : []),
    ...rest.map((c, i) => make(c, i < 2 ? "pair" : "quiet")),
  ];
}
