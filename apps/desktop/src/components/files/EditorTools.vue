<script setup lang="ts">
/**
 * The editor's own small tools: find, wrap, whitespace, and the size of the text.
 *
 * One row, drawn by both surfaces that hold an editor, because it is the same set of switches either
 * way — a dialog with its own copy of these and a window with another is two places for the same
 * three choices to drift. The switches are *view options*, not settings: they live for as long as
 * the editor is on screen, they cost nothing to flip, and putting them in the settings page would
 * mean a trip to another window to see whether a long line wraps.
 *
 * Nothing here touches the file. Find opens the search panel inside the editor; wrap and whitespace
 * reconfigure it; the size buttons change a number the editor is drawn with. Save is deliberately
 * absent — it belongs to the surface's own footer, next to the other thing a save can do (close).
 */
import { Minus, Plus, Search, TextWrap, WholeWord } from "@lucide/vue";
import { useI18n } from "vue-i18n";

const props = withDefaults(
  defineProps<{
    wrap: boolean;
    whitespace: boolean;
    /** The face's size in pixels, for the readout between the two size buttons. */
    fontSize: number;
    /** Whether the tools are live. A read-only preview still finds, but nothing here writes. */
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{
  find: [];
  "update:wrap": [value: boolean];
  "update:whitespace": [value: boolean];
  "update:fontSize": [value: number];
}>();

const { t } = useI18n();

/** The two sizes worth stepping between, and the bounds a step stops at. */
const FONT_SIZE_MIN = 9;
const FONT_SIZE_MAX = 22;
const FONT_SIZE_STEP = 1;

/** The button `title` and the switch's own pressed state, both read by a screen reader. */
function step(delta: number): void {
  const next = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, props.fontSize + delta));
  if (next !== props.fontSize) {
    emit("update:fontSize", next);
  }
}
</script>

<template>
  <div class="flex shrink-0 items-center gap-1" data-editor-tools>
    <button
      type="button"
      class="flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      :title="t('files.editor.find')"
      :aria-label="t('files.editor.find')"
      data-editor-find
      @click="emit('find')"
    >
      <Search :size="12" />
    </button>

    <button
      type="button"
      class="grid size-6 place-items-center rounded-sm transition-colors hover:bg-accent"
      :class="props.wrap ? 'bg-accent text-foreground' : 'text-muted-foreground'"
      :title="t('files.editor.wrap')"
      :aria-label="t('files.editor.wrap')"
      :aria-pressed="props.wrap"
      data-editor-wrap
      @click="emit('update:wrap', !props.wrap)"
    >
      <TextWrap :size="12" />
    </button>

    <button
      type="button"
      class="grid size-6 place-items-center rounded-sm transition-colors hover:bg-accent"
      :class="props.whitespace ? 'bg-accent text-foreground' : 'text-muted-foreground'"
      :title="t('files.editor.whitespace')"
      :aria-label="t('files.editor.whitespace')"
      :aria-pressed="props.whitespace"
      data-editor-whitespace
      @click="emit('update:whitespace', !props.whitespace)"
    >
      <WholeWord :size="12" />
    </button>

    <!--
      The size, as two steps and a readout. A number input would be a field somebody has to type into
      and blur out of; two buttons are what a person actually does with a size, which is nudge it.
    -->
    <div class="flex items-center rounded-sm border border-border" data-editor-font-size>
      <button
        type="button"
        class="grid size-5 place-items-center text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
        :title="t('files.editor.fontSizeDecrease')"
        :aria-label="t('files.editor.fontSizeDecrease')"
        :disabled="props.fontSize <= FONT_SIZE_MIN"
        data-editor-font-smaller
        @click="step(-FONT_SIZE_STEP)"
      >
        <Minus :size="11" />
      </button>
      <span class="nums min-w-5 text-center text-[10px] text-muted-foreground" data-editor-font-readout>
        {{ props.fontSize }}
      </span>
      <button
        type="button"
        class="grid size-5 place-items-center text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
        :title="t('files.editor.fontSizeIncrease')"
        :aria-label="t('files.editor.fontSizeIncrease')"
        :disabled="props.fontSize >= FONT_SIZE_MAX"
        data-editor-font-larger
        @click="step(FONT_SIZE_STEP)"
      >
        <Plus :size="11" />
      </button>
    </div>
  </div>
</template>
