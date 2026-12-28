<script lang="ts">
  import {
    NOTE_REQUIRED_MESSAGE,
    answerRewrite,
    answerValue,
    dispatchNote,
    noteBlocksDispatch,
    noteFieldLabel,
    noteFieldVisible,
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
  const noteId = $derived(`${surface.noteScope}-${id}-note`);
  const tags = $derived(spec.kind === "tags" ? spec.tags : []);
  const severities = $derived(
    spec.kind === "tags" ? spec.severities : ["clear", "mild"],
  );
  const canSave = $derived(draft.fine || Object.keys(draft.tags).length > 0);

  function toggleFine(): void {
    draft.fine = !draft.fine;
    if (draft.fine) draft.tags = {};
  }

  function setTagSeverity(tag: string, sev: string): void {
    draft.fine = false;
    if (draft.tags[tag] === sev) {
      const next = { ...draft.tags };
      delete next[tag];
      draft.tags = next;
    } else {
      draft.tags = { ...draft.tags, [tag]: sev };
    }
  }

  function focusNote(): void {
    const field = document.getElementById(noteId);
    if (field instanceof HTMLTextAreaElement) field.focus();
  }

  function save(): void {
    if (actionsLocked) return;
    if (spec.kind !== "tags") return;
    if (!canSave) return;
    if (noteBlocksDispatch(spec, draft.note)) {
      draft.noteError = NOTE_REQUIRED_MESSAGE;
      focusNote();
      return;
    }
    draft.noteError = "";
    const input = {
      kind: "tags" as const,
      tags: draft.tags,
      fine: draft.fine,
      rewrite: draft.rewrite,
    };
    surface.dispatch(id, {
      name: "rule",
      context: {
        value: answerValue(spec, input),
        note: dispatchNote(draft.note),
        rewrite: answerRewrite(spec, input),
      },
    });
  }
</script>

{#if spec.kind === "tags"}
  <div class="a2ui-mark-verdicts wb-controls">
    <div class="wb-action-row">
      <button
        type="button"
        class="wb-btn"
        aria-pressed={draft.fine}
        data-fine=""
        onclick={toggleFine}
      >
        Fine (no defect) [f]
      </button>
    </div>
    <div class="wb-dim-list" role="group" aria-label="Rubric tags">
      {#each tags as tag, idx (tag)}
        {@const curVal = draft.tags[tag]}
        <div class="wb-dim-row">
          <span class="wb-dim-name">{idx + 1}. {tag}</span>
          <div class="wb-seg-group">
            {#each severities as sev (sev)}
              <button
                type="button"
                class="wb-seg-btn"
                aria-pressed={curVal === sev}
                onclick={() => setTagSeverity(tag, sev)}
              >
                {sev}
              </button>
            {/each}
          </div>
        </div>
      {/each}
    </div>
    {#if showNote}
      <div class="a2ui-field">
        <label class="wb-pane-label" for={noteId}>
          {noteFieldLabel(spec)}
        </label>
        <textarea
          id={noteId}
          class="wb-textarea"
          data-note-field=""
          rows="2"
          bind:value={draft.note}
        ></textarea>
      </div>
    {/if}
    {#if draft.noteError}
      <p class="a2ui-note-error" role="alert">{draft.noteError}</p>
    {/if}
    <div class="wb-action-row">
      <button type="button" class="wb-btn primary" disabled={!canSave || actionsLocked} onclick={save}>
        Save
      </button>
    </div>
  </div>
{/if}
