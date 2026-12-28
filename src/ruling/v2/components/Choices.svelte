<script lang="ts">
  import VerdictGroup from "../../components/VerdictGroup.svelte";
  import type { Choice } from "../../choices";
  import {
    NOTE_REQUIRED_MESSAGE,
    answerValue,
    asChoiceList,
    dispatchNote,
    noteBlocksDispatch,
    noteFieldLabel,
    noteFieldPlaceholder,
    noteFieldVisible,
    primaryChoice,
  } from "../answer";
  import type { ItemSurface } from "../surface";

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
  const rulingState = $derived(surface.model.data.ruling);
  const chosen = $derived.by(() => {
    if (rulingState === null || typeof rulingState !== "object" || Array.isArray(rulingState)) {
      return null;
    }
    const rec = rulingState as { status?: unknown; value?: unknown };
    return rec.status === "ruled" && typeof rec.value === "string" ? rec.value : null;
  });
  const showQuote = $derived(spec.kind === "ack" && spec.needs_quote === true);
  const showLock = $derived(spec.kind === "approve" && spec.flow_lock === true);
  const disabledValues = $derived(
    spec.kind === "approve" && spec.candidates?.length && !draft.figureId
      ? ["graduate_to_figure"]
      : [],
  );

  function ruleChoice(choice: Choice): void {
    if (actionsLocked) return;
    if (spec.kind === "preview") return;
    if (noteBlocksDispatch(spec, draft.note, choice.value)) {
      draft.noteError = NOTE_REQUIRED_MESSAGE;
      const field = document.getElementById(noteId);
      if (field instanceof HTMLTextAreaElement) field.focus();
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
    {/if}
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
      <p class="a2ui-note-error" role="alert">{draft.noteError}</p>
    {/if}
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
      onChoose={ruleChoice}
    />
  </div>
{/if}
