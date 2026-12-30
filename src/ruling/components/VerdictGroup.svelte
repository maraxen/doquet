<script lang="ts">
  // The verdict buttons for one item: a compact connected grid on a feed card, or a large group on
  // the open item. It owns no ruling logic; choosing calls `onChoose` and the workbench does the rest.
  // Class names say "choice", not "verdict": the blind page must not carry that word.
  import type { Choice } from "../choices";
  import { orderVerdicts, type VerdictSize } from "../verdicts";

  interface Props {
    choices: Choice[];
    primary: string | null;
    chosen: string | null;
    size: VerdictSize;
    disabled: boolean;
    onChoose: (choice: Choice) => void;
    /** Raw values that cannot be undone; they get the drop colours. */
    irreversible?: readonly string[];
    /** Raw values that cannot be chosen right now (a figure is needed first, say). */
    disabledValues?: readonly string[];
    /** Raw value to key hint ("y"), shown after the label as "[y]". */
    hints?: Readonly<Record<string, string>>;
    /** Raw value to a detail line shown under the label. Plain text; a blank detail is not shown. */
    details?: Readonly<Record<string, string>>;
    /** Prefix for the label and detail ids. Pass the surface's scope so ids stay unique on a board. */
    detailScope?: string;
  }

  let {
    choices,
    primary,
    chosen,
    size,
    disabled,
    onChoose,
    irreversible = [],
    disabledValues = [],
    hints = {},
    details = {},
    detailScope = "rl",
  }: Props = $props();

  function detailOf(value: string): string | null {
    const text = Object.hasOwn(details, value) ? details[value] : undefined;
    return typeof text === "string" && text.trim() !== "" ? text : null;
  }

  // aria-labelledby and aria-describedby take space-separated ids, so an id must not contain white space.
  const idScope = $derived(detailScope.replace(/[\s%]/g, (ch) => `%${ch.charCodeAt(0).toString(16)};`));

  function partId(value: string, part: "label" | "detail"): string {
    const index = choices.findIndex((choice) => choice.value === value);
    return `${idScope}-choice-${index}-${part}`;
  }

  const DROP_NAMES = ["dismiss", "drop", "reject", "absent"];
  const ordered = $derived(orderVerdicts(choices, primary, size));
  // A two-line button beside another in a half-width column is too tight, so any detail stacks the group.
  const anyDetail = $derived(choices.some((choice) => detailOf(choice.value) !== null));

  const isDrop = (value: string): boolean => DROP_NAMES.includes(value) || irreversible.includes(value);
  // Compact: the first button that is neither primary nor drop-type is "keep"; the rest are neutral.
  const compactKeep = $derived(ordered.find((v) => v.value !== primary && !isDrop(v.value))?.value ?? null);

  function toneOf(value: string, role: string): string {
    if (value === primary || role === "primary") return "primary";
    if (isDrop(value)) return "drop";
    if (size === "compact") return value === compactKeep ? "keep" : "neutral";
    if (role === "quiet") return "neutral";
    return "keep";
  }
</script>

<div
  class={`rl-choices ${size === "compact" ? "rl-choices-compact" : "rl-choices-large"}${anyDetail ? " rl-choices-detailed" : ""}`}
  role="group"
  aria-label="Your ruling"
>
  {#each ordered as v (v.value)}
    {@const tone = toneOf(v.value, v.role)}
    {@const detail = detailOf(v.value)}
    {@const labelText = hints[v.value] ? `${v.label} [${hints[v.value]}]` : v.label}
    <!-- Two branches so a button without a detail keeps the exact markup it had before. -->
    {#if detail !== null}
      <button
        type="button"
        class={`rl-choice rl-choice-${tone} rl-choice-${v.role}${chosen === v.value ? " rl-choice-pill" : ""} rl-choice-has-detail`}
        aria-pressed={chosen === v.value ? "true" : "false"}
        aria-labelledby={partId(v.value, "label")}
        aria-describedby={partId(v.value, "detail")}
        disabled={disabled || disabledValues.includes(v.value)}
        onclick={() => onChoose({ value: v.value, label: v.label, payload: v.payload })}
      ><span class="rl-choice-label" id={partId(v.value, "label")}>{labelText}</span><span class="rl-choice-detail" id={partId(v.value, "detail")}>{detail}</span></button>
    {:else}
      <button
        type="button"
        class={`rl-choice rl-choice-${tone} rl-choice-${v.role}${chosen === v.value ? " rl-choice-pill" : ""}`}
        aria-pressed={chosen === v.value ? "true" : "false"}
        disabled={disabled || disabledValues.includes(v.value)}
        onclick={() => onChoose({ value: v.value, label: v.label, payload: v.payload })}
      >{labelText}</button>
    {/if}
  {/each}
</div>
