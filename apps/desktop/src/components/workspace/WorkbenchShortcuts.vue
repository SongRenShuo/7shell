<script lang="ts">
/**
 * The desktop's help overlay: every key it listens on, and what each one does.
 *
 * The rows arrive already translated and already spelled — the owner reads
 * `lib/workbench/desktopShortcuts`, the table the pane's own key handling is built on — so this
 * component imports no key names and can never advertise a key the desktop does not answer to.
 * That is the whole reason it exists as a component rather than as a paragraph in the pane: the
 * single source of the keys is the table, and the overlay is a view of it.
 *
 * It is presentational in the same way the notification panel is: a sheet, a header, a definition
 * list, and two ways out (the button and a press on the mask).
 */
export interface ShortcutHelpRow {
  readonly id: string;
  /** What the key does, already translated. */
  readonly label: string;
  /** How each press of it is written, already spelled for the platform. */
  readonly keys: readonly string[];
}
</script>

<script setup lang="ts">
import { Keyboard, X } from "@lucide/vue";

defineProps<{
  /** The keys to list, in the table's order. */
  rows: readonly ShortcutHelpRow[];
  labels: {
    /** The sheet's accessible name and its heading. */
    title: string;
    /** Said under the heading: what this sheet is, since "Shortcuts" alone is a menu entry. */
    hint: string;
    /** The close button's name. */
    close: string;
  };
}>();

const emit = defineEmits<{
  /** The sheet was asked to go away. */
  close: [];
}>();
</script>

<template>
  <section
    data-workbench-shortcuts
    role="dialog"
    aria-modal="true"
    :aria-label="labels.title"
    class="shortcuts"
    @click.self="emit('close')"
  >
    <header class="shortcuts-head">
      <span class="shortcuts-heading">
        <Keyboard :size="16" aria-hidden="true" />
        <h2 class="shortcuts-title">{{ labels.title }}</h2>
      </span>
      <button
        type="button"
        data-workbench-shortcuts-close
        class="shortcuts-close"
        :title="labels.close"
        :aria-label="labels.close"
        @click="emit('close')"
      >
        <X :size="16" />
      </button>
    </header>

    <p class="shortcuts-hint">{{ labels.hint }}</p>

    <dl class="shortcuts-list">
      <div
        v-for="row in rows"
        :key="row.id"
        data-workbench-shortcut-row
        :data-shortcut-id="row.id"
        class="shortcuts-row"
      >
        <dt class="shortcuts-what">{{ row.label }}</dt>
        <dd class="shortcuts-keys">
          <template v-for="(key, index) in row.keys" :key="key">
            <span v-if="index > 0" class="shortcuts-or" aria-hidden="true">/</span>
            <kbd class="shortcuts-key">{{ key }}</kbd>
          </template>
        </dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
/*
 * The sheet draws from the desktop's own tokens, the way the starter, the taskbar and the
 * notification centre do — chrome over whatever the desk is wearing, not a themed surface of its
 * own. It is a card rather than a full-screen fill: this is a reference sheet somebody reads for
 * ten seconds, and a modal that took the whole desk would read as an interruption of the work.
 */
.shortcuts {
  display: flex;
  width: 420px;
  max-width: calc(100vw - 24px);
  max-height: min(70vh, 620px);
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--workbench-glass-border);
  border-radius: var(--wb-radius-content);
  background: var(--workbench-surface-2);
  color: var(--workbench-on-picture);
  box-shadow: var(--wb-shadow-elevated);
  backdrop-filter: blur(15px);
  -webkit-backdrop-filter: blur(15px);
}

.shortcuts-head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--workbench-glass-border);
}

.shortcuts-heading {
  display: flex;
  align-items: center;
  gap: 8px;
}

.shortcuts-title {
  font-size: 14px;
  font-weight: 500;
}

.shortcuts-close {
  display: flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  color: var(--workbench-on-picture-muted);
  transition:
    background-color var(--wb-dur-base),
    color var(--wb-dur-base);
  cursor: pointer;
}

.shortcuts-close:hover,
.shortcuts-close:focus-visible {
  background: var(--workbench-wash-hover);
  color: var(--workbench-on-picture);
}

.shortcuts-close:focus-visible {
  outline: 1px solid var(--workbench-focus-outline);
  outline-offset: -1px;
}

.shortcuts-hint {
  flex: none;
  padding: 10px 14px 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--workbench-on-picture-muted);
}

.shortcuts-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 6px 10px;
}

/* One key and its sentence: the sentence yields and the key does not, so a long label wraps. */
.shortcuts-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  padding: 7px 8px;
  border-radius: 6px;
}

.shortcuts-row:hover {
  background: var(--workbench-wash-hover);
}

.shortcuts-what {
  min-width: 0;
  font-size: 13px;
  line-height: 1.4;
}

.shortcuts-keys {
  display: flex;
  flex: none;
  align-items: center;
  gap: 5px;
}

.shortcuts-key {
  display: inline-flex;
  min-width: 22px;
  height: 22px;
  align-items: center;
  justify-content: center;
  padding: 0 6px;
  border: 1px solid var(--workbench-glass-border);
  border-radius: 5px;
  font-family: var(--font-mono, ui-monospace);
  font-size: 11px;
  line-height: 1;
  color: var(--workbench-on-picture);
  background: color-mix(in srgb, var(--workbench-on-picture) 8%, transparent);
}

/* Between two spellings of one gesture: Meta / Alt. */
.shortcuts-or {
  font-size: 11px;
  color: var(--workbench-on-picture-muted);
}
</style>
