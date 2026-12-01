<script setup lang="ts">
/**
 * The quick search: one field, and the four kinds of thing a Docker window holds, as rows to jump
 * to.
 *
 * The palette reads nothing of its own beyond the two lists the store already keeps — containers
 * and images arrive with the session — and asks the engine for the two it does not: the Compose
 * projects and the volumes. Those two reads are made when the palette opens, because a palette that
 * opened on an empty project list would be a palette that could not find a project; a read that
 * fails is not a strip here, because the other three kinds still answer and the failure of one
 * kind is not the failure of the search.
 *
 * The matching and the ranking live in `lib/container/quickSearch`, so what this component owns is
 * the field, the keyboard and the jump. The keyboard is the palette's whole idiom: up and down move
 * the highlight, Enter takes the row, Escape leaves — and the pointer does the same three things by
 * hovering and clicking, because a palette a mouse cannot use is a palette half the window cannot
 * reach.
 *
 * Choosing a row is a jump, not a filter. A container is shown in the list narrowed to itself, an
 * image in the list narrowed to what runs it, a project and a volume in the page that owns them —
 * and a volume arrives with the containers that mount it, which is the question somebody typing a
 * volume name is usually about to ask.
 */
import { Search, X } from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import {
  quickSearch,
  quickSearchEntries,
  type QuickSearchEntry,
  type QuickSearchHit,
  type QuickSearchKind,
} from "@/lib/container/quickSearch";
import { backend } from "@/lib/backend/api";
import type { ContainerSession } from "@/stores/container";
import type { ComposeProject, VolumeSummary } from "@/types/container";

const props = defineProps<{
  open: boolean;
  /** The session whose answers the palette searches; absent before the engine is connected. */
  session: ContainerSession | undefined;
}>();

const emit = defineEmits<{
  close: [];
  /** A container: the list narrows to its id, and the pane switches to it. */
  "pick-container": [id: string];
  /** An image: the list narrows to the containers running it. */
  "pick-image": [reference: string];
  /** A project: the Compose page shows, with the project's name in its own filter. */
  "pick-project": [name: string];
  /** A volume: the containers page shows, narrowed to the ones mounting it. */
  "pick-volume": [ids: readonly string[]];
}>();

const { t } = useI18n();

const query = ref("");
const field = ref<HTMLInputElement | null>(null);
const highlighted = ref(0);
const projects = ref<ComposeProject[]>([]);
const volumes = ref<VolumeSummary[]>([]);
const list = ref<HTMLElement | null>(null);

/** What the palette can show: the store's two lists, plus the two the palette read. */
const entries = computed<QuickSearchEntry[]>(() =>
  quickSearchEntries({
    containers: props.session?.containers ?? [],
    images: props.session?.images ?? [],
    projects: projects.value,
    volumes: volumes.value,
  }),
);

const hits = computed<QuickSearchHit[]>(() => quickSearch(entries.value, query.value));

const KIND_KEYS: Readonly<Record<QuickSearchKind, string>> = {
  container: "container.rail.containers",
  image: "container.rail.images",
  project: "container.rail.compose",
  volume: "container.rail.volumes",
};

function kindLabel(kind: QuickSearchKind): string {
  return t(KIND_KEYS[kind]);
}

/**
 * The two reads the store does not keep.
 *
 * Both are best-effort: a project listing or a volume listing the engine would not answer leaves
 * that one kind absent, and the field still finds containers and images. The failures are not
 * drawn, because the palette is a jump and a jump that refuses to open over a failed side-read
 * would be a jump nobody could make.
 */
async function readSideLists(): Promise<void> {
  const connectionId = props.session?.connectionId ?? null;
  if (connectionId === null) {
    projects.value = [];
    volumes.value = [];
    return;
  }
  const [projectList, volumeList] = await Promise.all([
    backend.compose.list(connectionId).catch(() => [] as ComposeProject[]),
    backend.dockerVolumes.list(connectionId).catch(() => [] as VolumeSummary[]),
  ]);
  if ((props.session?.connectionId ?? null) !== connectionId) {
    return;
  }
  projects.value = projectList;
  volumes.value = volumeList;
}

watch(
  () => props.open,
  (open) => {
    if (!open) {
      return;
    }
    query.value = "";
    highlighted.value = 0;
    void readSideLists();
    void nextTick(() => field.value?.focus());
  },
  { immediate: true },
);

// A query that leaves fewer rows than the highlight was pointing at would otherwise point past the
// end: the highlight follows the answer rather than the position it was.
watch(hits, (rows) => {
  if (highlighted.value >= rows.length) {
    highlighted.value = Math.max(0, rows.length - 1);
  }
});

function move(step: number): void {
  if (hits.value.length === 0) {
    return;
  }
  const next = (highlighted.value + step + hits.value.length) % hits.value.length;
  highlighted.value = next;
  void nextTick(() => {
    list.value?.querySelector(`[data-quick-search-row="${next}"]`)?.scrollIntoView({ block: "nearest" });
  });
}

/** The chosen row becomes the jump the pane knows how to make. */
function choose(hit: QuickSearchHit): void {
  switch (hit.kind) {
    case "container": {
      const container = props.session?.containers.find((entry) => entry.name === hit.label);
      if (container !== undefined) {
        emit("pick-container", container.id);
      }
      break;
    }
    case "image":
      emit("pick-image", hit.label);
      break;
    case "project":
      emit("pick-project", hit.label);
      break;
    case "volume": {
      const volume = volumes.value.find((entry) => entry.name === hit.label);
      emit("pick-volume", volume?.containers ?? []);
      break;
    }
  }
  emit("close");
}

/**
 * The field's keys, and only the field's: the palette is a modal with one control, so the handler
 * lives on it rather than on the window — a global handler would eat Enter in whatever dialog is
 * behind this one the moment two were open.
 */
function onKeydown(event: KeyboardEvent): void {
  switch (event.key) {
    case "Escape":
      event.preventDefault();
      // The modal's own listener is a backstop for the pointer shape; a key handled here must not
      // also reach it, or one Escape would leave twice.
      event.stopPropagation();
      emit("close");
      return;
    case "ArrowDown":
      event.preventDefault();
      move(1);
      return;
    case "ArrowUp":
      event.preventDefault();
      move(-1);
      return;
    case "Enter": {
      event.preventDefault();
      const hit = hits.value[highlighted.value];
      if (hit !== undefined) {
        choose(hit);
      }
      return;
    }
    default:
      return;
  }
}

/** Escape anywhere in the modal leaves it, which is the gesture every dialog in this window honours. */
function onModalKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
  }
}

// The field takes the leaf; the modal's own listener is a backstop for the click-outside shape.
onMounted(() => {
  if (props.open) {
    void readSideLists();
    void nextTick(() => field.value?.focus());
  }
});

onBeforeUnmount(() => {
  // Nothing to release: the two reads are one-shot and unlistened.
});
</script>

<template>
  <div
    v-if="props.open"
    class="fixed inset-0 z-40 flex items-start justify-center bg-overlay pt-[14vh]"
    role="dialog"
    aria-modal="true"
    :aria-label="t('container.quickSearch.title')"
    data-quick-search
    @click.self="emit('close')"
    @keydown="onModalKeydown"
  >
    <div
      class="flex w-[min(38rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-lg border border-border bg-card shadow-[var(--wb-shadow-elevated)]"
    >
      <div class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <Search :size="13" class="shrink-0 text-muted-foreground" />
        <input
          ref="field"
          v-model="query"
          type="text"
          spellcheck="false"
          autocomplete="off"
          data-quick-search-field
          class="min-w-0 flex-1 bg-transparent text-xs focus:outline-none"
          :placeholder="t('container.quickSearch.placeholder')"
          :aria-label="t('container.quickSearch.placeholder')"
          @keydown="onKeydown"
        />
        <button
          type="button"
          class="grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          :title="t('common.action.close')"
          :aria-label="t('common.action.close')"
          @click="emit('close')"
        >
          <X :size="12" />
        </button>
      </div>

      <div ref="list" class="max-h-[50vh] min-h-0 overflow-y-auto py-1">
        <p v-if="query.trim() === ''" class="px-3 py-2 text-[11px] text-muted-foreground">
          {{ t("container.quickSearch.hint") }}
        </p>
        <p v-else-if="hits.length === 0" class="px-3 py-2 text-[11px] text-muted-foreground" data-quick-search-empty>
          {{ t("container.quickSearch.none") }}
        </p>
        <button
          v-for="(hit, index) in hits"
          :key="`${hit.kind}:${hit.label}`"
          type="button"
          :data-quick-search-row="index"
          :data-quick-search-kind="hit.kind"
          class="flex w-full items-baseline gap-2 px-3 py-1.5 text-left transition-colors"
          :class="index === highlighted ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/50'"
          @mouseenter="highlighted = index"
          @click="choose(hit)"
        >
          <span class="w-20 shrink-0 text-[10px] tracking-wide uppercase">{{ kindLabel(hit.kind) }}</span>
          <span class="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">{{ hit.label }}</span>
          <span v-if="hit.detail" class="max-w-48 shrink-0 truncate text-[10px]">{{ hit.detail }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
