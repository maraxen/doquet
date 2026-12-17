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
  }

  let { choices, primary, chosen, size, disabled, onChoose, irreversible = [], disabledValues = [] }: Props =
    $props();

  const DROP_NAMES = ["dismiss", "drop", "reject", "absent"];
  const ordered = $derived(orderVerdicts(choices, primary, size));

  function toneOf(value: string, role: string): string {
    if (role === "primary") return "primary";
    if (DROP_NAMES.includes(value) || irreversible.includes(value)) return "drop";
    if (role === "quiet") return "neutral";
    return "keep";
  }
</script>

<div
  class={`rl-choices ${size === "compact" ? "rl-choices-compact" : "rl-choices-large"}`}
  role="group"
  aria-label="Your ruling"
>
  {#each ordered as v (v.value)}
    {@const tone = toneOf(v.value, v.role)}
    <button
      type="button"
      class={`rl-choice rl-choice-${tone} rl-choice-${v.role}${chosen === v.value ? " rl-choice-pill" : ""}`}
      aria-pressed={chosen === v.value ? "true" : "false"}
      disabled={disabled || disabledValues.includes(v.value)}
      onclick={() => onChoose({ value: v.value, label: v.label, payload: v.payload })}
    >{v.label}</button>
  {/each}
</div>
