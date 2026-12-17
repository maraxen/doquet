<script lang="ts">
  import { tick } from "svelte";
  import type { EpistemicMode } from "../types";
  import { dialogClosesOn, focusReturnTarget, nextTrapIndex } from "../dialog-focus";

  interface Props {
    open: boolean;
    mode: EpistemicMode;
    onClose: () => void;
  }

  let { open, mode, onClose }: Props = $props();

  let dialogEl: HTMLElement | undefined = $state();
  let closeBtn: HTMLButtonElement | undefined = $state();
  let opener: HTMLElement | null = null;
  let wasOpen = false;

  // On open, focus moves into the dialog; on close, focus returns to the element that opened it,
  // if that element is still in the document.
  $effect(() => {
    const isOpen = open;
    if (isOpen && !wasOpen) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      void tick().then(() => closeBtn?.focus());
    } else if (!isOpen && wasOpen) {
      focusReturnTarget(opener)?.focus();
      opener = null;
    }
    wasOpen = isOpen;
  });

  /** Tab and Shift+Tab cycle through the dialog's own controls and never leave it. */
  function trapTab(ev: KeyboardEvent): void {
    if (ev.key !== "Tab" || !dialogEl) return;
    const items = Array.from(
      dialogEl.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"),
    );
    const next = nextTrapIndex(items.indexOf(document.activeElement as HTMLElement), items.length, ev.shiftKey);
    if (next < 0) return;
    ev.preventDefault();
    items[next]!.focus();
  }

  // ? closes the dialog in the page's window handler, which also ignores every other shortcut while
  // the dialog is open. Closing on ? here as well would toggle the dialog twice.
  // Tab and Escape are this dialog's own: they stop here so a sheet behind it never handles them.
  function onDialogKeydown(ev: KeyboardEvent): void {
    if (ev.key === "Tab") {
      trapTab(ev);
      ev.stopPropagation();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      onClose();
    }
  }
</script>

{#if open}
  <div
    class="wb-modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-labelledby="wb-shortcuts-title"
    tabindex="-1"
    bind:this={dialogEl}
    onkeydown={onDialogKeydown}
  >
    <div class="wb-modal">
      <div class="wb-modal-head">
        <h2 id="wb-shortcuts-title">Keyboard shortcuts</h2>
        <button
          type="button"
          class="wb-btn-sm"
          onclick={onClose}
          aria-label="Close shortcuts"
          bind:this={closeBtn}
        >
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
          <tr><td><kbd>y</kbd> / <kbd>n</kbd> / <kbd>s</kbd></td><td>Yes / No on yes-or-no items / Decide later</td></tr>
          <tr><td><kbd>r</kbd></td><td>Focus the rewrite box (<kbd>Esc</kbd> returns to queue)</td></tr>
          <tr><td><kbd>Enter</kbd> / <kbd>⌘Enter</kbd></td><td>Save the marked defects and go to the next open item. Other items are ruled with their buttons.</td></tr>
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
