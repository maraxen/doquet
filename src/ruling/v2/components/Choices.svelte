<script lang="ts">
  import VerdictGroup from "../../components/VerdictGroup.svelte";
  import type { Choice } from "../../choices";
  import {
    NOTE_REQUIRED_MESSAGE,
    answerValue,
    asChoiceList,
    dispatchNote,
    fieldAlwaysRequired,
    fieldsRequiredMessage,
    hasFieldsRequiredFor,
    missingRequiredFields,
    noteBlocksDispatch,
    noteFieldLabel,
    noteFieldPlaceholder,
    noteFieldVisible,
    primaryChoice,
    requiredFieldLabel,
    shownRequiredFields,
  } from "../answer";
  import type { ItemSurface } from "../surface";
  import type { RequiredField } from "../types";

  interface Props {
    surface: ItemSurface;
    id: string;
    actionsLocked?: boolean;
  }

  let { surface, id, actionsLocked = false }: Props = $props();

  const spec = $derived(surface.ruling);
  const draft = $derived(surface.draft);
  const showNote = $derived(noteFieldVisible(spec));
  const noteLabel = $derived(noteFieldLabel(spec));
  const noteId = $derived(`${surface.noteScope}-${id}-note`);
  const choices = $derived(
    asChoiceList(spec).map(
      (choice): Choice => ({
        value: choice.value,
        label: choice.label,
        payload: choice.payload,
      }),
    ),
  );
  const hints = $derived.by(() => {
    const out: Record<string, string> = {};
    for (const choice of asChoiceList(spec)) {
      if (choice.key) out[choice.value] = choice.key;
    }
    return out;
  });
  // Display-only: a detail is never part of the saved answer.
  const details = $derived.by(() => {
    const out: Record<string, string> = {};
    for (const choice of asChoiceList(spec)) {
      if (choice.detail !== undefined) out[choice.value] = choice.detail;
    }
    return out;
  });
  const detailScope = $derived(`${surface.noteScope}-${id}`);
  const rulingState = $derived(surface.model.data.ruling);
  const chosen = $derived.by(() => {
    if (rulingState === null || typeof rulingState !== "object" || Array.isArray(rulingState)) {
      return null;
    }
    const rec = rulingState as { status?: unknown; value?: unknown };
    return rec.status === "ruled" && typeof rec.value === "string" ? rec.value : null;
  });
  const perAction = $derived(hasFieldsRequiredFor(spec));
  const requiredFields = $derived(shownRequiredFields(spec));
  const showQuote = $derived(!perAction && spec.kind === "ack" && spec.needs_quote === true);
  const showLock = $derived(!perAction && spec.kind === "approve" && spec.flow_lock === true);
  const noCandidates = $derived(
    spec.kind === "approve" &&
      Array.isArray(spec.candidates) &&
      spec.candidates.length === 0 &&
      choices.some((choice) => choice.value === "graduate_to_figure"),
  );
  const errorId = $derived(`${surface.noteScope}-${id}-error`);
  const invalidFields = $derived.by((): RequiredField[] => {
    const missing = draft.missingFields ?? [];
    if (missing.length === 0 || draft.noteError !== fieldsRequiredMessage(missing)) return [];
    return missing.filter((field) => draft[field].trim() === "");
  });
  const disabledValues = $derived(
    noCandidates || (spec.kind === "approve" && spec.candidates?.length && !draft.figureId)
      ? ["graduate_to_figure"]
      : [],
  );

  function fieldId(field: RequiredField): string {
    return `${surface.noteScope}-${id}-field-${field}`;
  }

  function ruleChoice(choice: Choice): void {
    if (actionsLocked) return;
    if (spec.kind === "preview") return;
    if (noteBlocksDispatch(spec, draft.note, choice.value)) {
      draft.noteError = NOTE_REQUIRED_MESSAGE;
      const field = document.getElementById(noteId);
      if (field instanceof HTMLTextAreaElement) field.focus();
      return;
    }
    const missing = missingRequiredFields(spec, draft, choice.value);
    if (missing.length > 0) {
      draft.missingFields = missing;
      draft.noteError = fieldsRequiredMessage(missing);
      const field = document.getElementById(fieldId(missing[0]!));
      if (field instanceof HTMLInputElement) field.focus();
      return;
    }
    draft.noteError = "";
    let value: unknown = null;
    if (spec.kind === "choice") {
      value = answerValue(spec, { kind: "choice", value: choice.value });
    } else if (spec.kind === "ack") {
      value = answerValue(spec, {
        kind: "ack",
        action: choice.value,
        note: draft.note,
        quote: draft.quote,
      });
    } else if (spec.kind === "approve") {
      value = answerValue(spec, {
        kind: "approve",
        action: choice.value,
        figure_id: draft.figureId,
        quote: draft.quote,
        reviewed: draft.reviewed,
        candidate: draft.candidate,
      });
    } else {
      return;
    }
    surface.dispatch(id, {
      name: "rule",
      context: { value, note: dispatchNote(draft.note) },
    });
  }
</script>

{#if spec.kind === "choice" || spec.kind === "ack" || spec.kind === "approve"}
  <div class="a2ui-choices">
    {#if spec.kind === "ack" && spec.feedback_kind === "algedonic"}
      <span class="wb-chip bad">Algedonic alarm (owner confirmation required)</span>
    {/if}
    {#if showQuote}
      <div class="a2ui-field">
        <label class="wb-pane-label" for={`${surface.noteScope}-${id}-quote`}>Verbatim quote</label>
        <input
          id={`${surface.noteScope}-${id}-quote`}
          type="text"
          class="wb-input"
          bind:value={draft.quote}
          placeholder="Verbatim quote from storyboard/slide…"
        />
      </div>
    {:else if requiredFields.length > 0}
      {#each requiredFields as field (field)}
        <div class="a2ui-field">
          <label class="wb-pane-label" for={fieldId(field)}>{requiredFieldLabel(spec, field)}</label>
          <input
            id={fieldId(field)}
            type="text"
            class="wb-input"
            bind:value={draft[field]}
            aria-required={fieldAlwaysRequired(spec, field) ? "true" : undefined}
            aria-invalid={invalidFields.includes(field) ? "true" : undefined}
            aria-describedby={invalidFields.includes(field) ? errorId : undefined}
            oninput={() => {
              draft.noteError = "";
              surface.onFieldEdit?.();
            }}
          />
        </div>
      {/each}
    {/if}
    {#if showLock}
      <div class="a2ui-field">
        <label class="wb-pane-label" for={`${surface.noteScope}-${id}-lock-quote`}>Lock quote</label>
        <input
          id={`${surface.noteScope}-${id}-lock-quote`}
          type="text"
          class="wb-input"
          bind:value={draft.quote}
          placeholder="Verbatim approval quote…"
        />
      </div>
      <div class="a2ui-field">
        <label class="wb-pane-label" for={`${surface.noteScope}-${id}-reviewed`}>Reviewed</label>
        <input
          id={`${surface.noteScope}-${id}-reviewed`}
          type="text"
          class="wb-input"
          bind:value={draft.reviewed}
          placeholder="Reviewed ref (outline/visuals)…"
        />
      </div>
      <div class="a2ui-field">
        <label class="wb-pane-label" for={`${surface.noteScope}-${id}-candidate`}>Candidate</label>
        <input
          id={`${surface.noteScope}-${id}-candidate`}
          type="text"
          class="wb-input"
          bind:value={draft.candidate}
          placeholder="Candidate ref (outline/visuals)…"
        />
      </div>
    {/if}{#if noCandidates}<p class="wb-pane-label">No figure to choose from.</p>{/if}
    {#if showNote}
      <div class="a2ui-field">
        <label class="wb-pane-label" for={noteId}>
          {noteLabel}
        </label>
        <textarea
          id={noteId}
          class="wb-textarea"
          data-note-field=""
          rows="2"
          bind:value={draft.note}
          placeholder={noteFieldPlaceholder(spec)}
          oninput={() => {
            draft.noteError = "";
          }}
        ></textarea>
      </div>
    {/if}
    {#if draft.noteError}
      <p id={perAction ? errorId : undefined} class="a2ui-note-error" role="alert">{draft.noteError}</p>
    {/if}
    <!-- The box is the container the answer buttons size against: one column in a narrow card. -->
    <div class="v2-choices-box">
      <VerdictGroup
        {choices}
        primary={primaryChoice(spec)}
        {chosen}
        size="large"
        disabled={actionsLocked}
        irreversible={spec.kind === "choice" || spec.kind === "ack" || spec.kind === "approve"
          ? (spec.irreversible ?? [])
          : []}
        {disabledValues}
        {hints}
        {details}
        {detailScope}
        onChoose={ruleChoice}
      />
    </div>
  </div>
{/if}
