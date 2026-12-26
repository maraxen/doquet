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
  import type { ConflictCandidate } from "../types";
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
  const tags = $derived(spec.kind === "conflict" ? (spec.tags ?? []) : []);
  const severities = $derived(
    spec.kind === "conflict" ? (spec.severities ?? ["clear", "mild"]) : ["clear", "mild"],
  );
  const candidates = $derived(spec.kind === "conflict" ? (spec.candidates ?? []) : []);
  const canSave = $derived(draft.fine || Object.keys(draft.tags).length > 0);
  const noteId = $derived(`${surface.noteScope}-${id}-note`);
  const savedPromoted = $derived.by(() => {
    const ruling = surface.model.data.ruling;
    if (ruling === null || typeof ruling !== "object" || Array.isArray(ruling)) return "";
    const rec = ruling as { status?: unknown; promoted_from_ruling_id?: unknown };
    return rec.status === "ruled" && typeof rec.promoted_from_ruling_id === "string"
      ? rec.promoted_from_ruling_id
      : "";
  });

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

  function verdictText(verdicts: Record<string, string>): string {
    const entries = Object.entries(verdicts);
    if (entries.length === 0) return "no defects";
    return entries.map(([tag, severity]) => `${tag}: ${severity}`).join(", ");
  }

  function candidateRewrite(cand: ConflictCandidate): string | null {
    const rewrite = cand.rewrite ?? cand.owner_rewrite;
    return typeof rewrite === "string" && rewrite !== "" ? rewrite : null;
  }

  function focusNote(): void {
    const field = document.getElementById(noteId);
    if (field instanceof HTMLTextAreaElement) field.focus();
  }

  function blockIfNoteRequired(): boolean {
    if (!noteBlocksDispatch(spec, draft.note)) return false;
    draft.noteError = NOTE_REQUIRED_MESSAGE;
    focusNote();
    return true;
  }

  function save(): void {
    if (actionsLocked) return;
    if (spec.kind !== "conflict") return;
    if (!canSave) return;
    if (blockIfNoteRequired()) return;
    draft.noteError = "";
    const input = {
      kind: "conflict" as const,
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

  function promote(cand: ConflictCandidate): void {
    if (actionsLocked) return;
    if (spec.kind !== "conflict") return;
    if (blockIfNoteRequired()) return;
    draft.noteError = "";
    const rewrite = cand.rewrite ?? cand.owner_rewrite ?? null;
    const input = {
      kind: "conflict" as const,
      tags: { ...cand.verdicts },
      fine: false,
      rewrite,
      promoted_from_ruling_id: cand.ruling_id,
    };
    surface.dispatch(id, {
      name: "rule",
      context: {
        value: answerValue(spec, input),
        note: dispatchNote(draft.note),
        rewrite: typeof rewrite === "string" ? rewrite : null,
      },
    });
  }
</script>

{#if spec.kind === "conflict"}
  <div class="a2ui-conflict-sides wb-controls">
    {#if candidates.length > 0}
      <div class="wb-dim-list" role="group" aria-label="Candidates">
        {#each candidates as cand, index (index)}
          {@const rewrite = candidateRewrite(cand)}
          <div class="wb-dim-row">
            <div>
              <code>{cand.ruling_id}</code>
              <span> · {verdictText(cand.verdicts)}</span>
              {#if rewrite}
                <div class="wb-muted">{rewrite}</div>
              {/if}
            </div>
            <button
              type="button"
              class="wb-btn-sm primary"
              aria-label={`Promote candidate ${cand.ruling_id}`}
              aria-pressed={savedPromoted === cand.ruling_id}
              disabled={actionsLocked}
              onclick={() => promote(cand)}
            >
              Promote candidate
            </button>
          </div>
        {/each}
      </div>
    {/if}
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
    <div class="wb-dim-list" role="group" aria-label="Conflict tags">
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
          oninput={() => {
            draft.noteError = "";
          }}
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
