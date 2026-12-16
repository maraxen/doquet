<script lang="ts">
  import type { EpistemicMode } from "../types";

  interface Props {
    open: boolean;
    mode: EpistemicMode;
    onClose: () => void;
  }

  let { open, mode, onClose }: Props = $props();
</script>

{#if open}
  <div
    class="wb-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-labelledby="wb-shortcuts-title"
  >
    <div class="wb-modal">
      <div class="wb-modal-head">
        <h2 id="wb-shortcuts-title">Keyboard shortcuts</h2>
        <button type="button" class="wb-btn-sm" onclick={onClose} aria-label="Close shortcuts">
          Close (Esc)
        </button>
      </div>
      <table class="wb-shortcuts-table">
        <tbody>
          <tr><td><kbd>j</kbd> / <kbd>k</kbd> or <kbd>↓</kbd> / <kbd>↑</kbd></td><td>Next / previous item, in the order the queue shows</td></tr>
          <tr><td><kbd>/</kbd></td><td>Focus search box</td></tr>
          <tr><td><kbd>f</kbd></td><td>Toggle "Fine (no defect)"</td></tr>
          <tr><td><kbd>1</kbd>..<kbd>9</kbd></td><td>Cycle rubric dimension (unset → clear → mild → unset)</td></tr>
          <tr><td><kbd>c</kbd> / <kbd>m</kbd></td><td>Set focused dimension to clear / mild</td></tr>
          <tr><td><kbd>y</kbd> / <kbd>n</kbd> / <kbd>s</kbd></td><td>Present / absent / Decide later [s]</td></tr>
          <tr><td><kbd>r</kbd></td><td>Focus rewrite / note editor (<kbd>Esc</kbd> returns to queue)</td></tr>
          <tr><td><kbd>Enter</kbd> / <kbd>⌘Enter</kbd></td><td>Save answer and advance to next open item</td></tr>
          {#if mode === "triage"}
            <tr><td><kbd>x</kbd></td><td>Toggle item in batch selection</td></tr>
            <tr><td><kbd>o</kbd></td><td>Open slide/figure in editor</td></tr>
          {/if}
          <tr><td><kbd>?</kbd></td><td>Toggle this shortcuts dialog</td></tr>
        </tbody>
      </table>
    </div>
  </div>
{/if}
