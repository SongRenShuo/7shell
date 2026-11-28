<script setup lang="ts">
/**
 * One network in full: what it rides, the addresses it hands out, and the containers holding it.
 *
 * The drawer exists for the question the list row cannot answer. The row counts the containers
 * attached; this lists them — by name, with the address each was given — because "the engine says
 * three are attached" is only half of "which three, and can I remove it".
 *
 * The read is one inspect, made when the drawer opens and when its retry is pressed, and at no
 * other time. The list page's own count is the same engine answer, but it was read when that list
 * was: a container may have attached since, and a drawer that opened with a stale count would be
 * answering a question about a network that has moved on.
 *
 * A failure is drawn in the drawer and leaves the list behind it alone — the drawer's read failing
 * is not the page's read failing, and a strip on the page would blame the wrong thing. The retry is
 * in place, because this is a read: asking again is exactly what a person would do.
 */
import { LoaderCircle, RotateCw, X } from "@lucide/vue";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { describeShellError } from "@/i18n/errors";
import { backend } from "@/lib/backend/api";
import { asShellError, type ShellError } from "@/lib/backend/errors";
import type { NetworkDetail, NetworkSummary } from "@/types/container";

const props = defineProps<{
  /** The network to read, or null when the drawer is closed. */
  target: NetworkSummary | null;
  connectionId: string | null;
}>();

const emit = defineEmits<{
  close: [];
  /**
   * Somebody asked which containers hold this network: the pane shows the list, filtered to them.
   * The whole answer travels, because the list filters by the containers this read named — the
   * row's count names no ids, so the count alone could not aim the list anywhere.
   */
  "view-containers": [detail: NetworkDetail];
}>();

const { t } = useI18n();

const detail = ref<NetworkDetail | null>(null);
const failure = ref<ShellError | null>(null);
const loading = ref(false);
let generation = 0;

function translate(key: string, params?: Record<string, string>): string {
  return params ? t(key, params) : t(key);
}

function describe(error: ShellError): string {
  return describeShellError(translate, error).message;
}

const open = computed(() => props.target !== null);
const title = computed(() => t("container.desktop.networks.detailTitle", { name: props.target?.name ?? "" }));

/**
 * What the drawer draws while its own read is on its way: the row's readings, which the list
 * already has. They are the same engine answer minus the containers, so the drawer opens with
 * something true on it rather than three empty lines.
 */
const shown = computed<NetworkDetail | null>(() => {
  const target = props.target;
  if (detail.value !== null) {
    return detail.value;
  }
  if (target === null) {
    return null;
  }
  return {
    name: target.name,
    driver: target.driver,
    scope: target.scope,
    subnet: target.subnet,
    gateway: target.gateway,
    ipRange: target.ipRange,
    ipv6: target.ipv6,
    internal: target.internal,
  };
});

const attached = computed(() => detail.value?.attached ?? []);
const attachedCount = computed(() => attached.value.length);

/** The rows the drawer draws: a dash wherever the engine gave nothing, never a made-up zero. */
const readings = computed(() => {
  const row = shown.value;
  if (row === null) {
    return [];
  }
  return [
    { key: "driver", label: t("container.desktop.networks.driver"), value: row.driver },
    { key: "scope", label: t("container.desktop.networks.scope"), value: row.scope ?? "" },
    { key: "subnet", label: t("container.desktop.networks.subnet"), value: row.subnet ?? "" },
    { key: "gateway", label: t("container.desktop.networks.gateway"), value: row.gateway ?? "" },
    { key: "ipRange", label: t("container.desktop.networks.ipRange"), value: row.ipRange ?? "" },
    {
      key: "ipv6",
      label: t("container.desktop.networks.ipv6"),
      value: row.ipv6 ? t("container.desktop.networks.on") : t("container.desktop.networks.off"),
    },
    {
      key: "internal",
      label: t("container.desktop.networks.internal"),
      value: row.internal ? t("container.desktop.networks.on") : t("container.desktop.networks.off"),
    },
  ];
});

/**
 * Reads the network the drawer is open on. Called when it opens and when the retry is pressed: a
 * read whose answer arrived for a network the drawer has moved on from is dropped, so a quick open
 * and close cannot leave one network's containers under another's name.
 */
async function load(): Promise<void> {
  const target = props.target;
  const connectionId = props.connectionId;
  if (target === null || connectionId === null) {
    return;
  }
  const current = ++generation;
  loading.value = true;
  failure.value = null;
  try {
    const answer = await backend.dockerNetworks.detail(connectionId, target.name);
    if (current === generation) {
      detail.value = answer;
    }
  } catch (error) {
    if (current === generation) {
      failure.value = asShellError(error, "network_detail");
    }
  } finally {
    if (current === generation) {
      loading.value = false;
    }
  }
}

watch(
  () => props.target?.name ?? null,
  (name) => {
    detail.value = null;
    failure.value = null;
    if (name !== null) {
      void load();
    }
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="open" class="absolute inset-0 z-20" @click.self="emit('close')">
    <div
      class="absolute inset-y-0 right-0 flex w-[min(36rem,100%)] flex-col border-l border-border bg-card shadow-xl"
      role="dialog"
      :aria-label="title"
      data-network-detail
    >
      <header class="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
        <span class="min-w-0 truncate font-mono text-xs" :title="title">{{ title }}</span>
        <span class="flex shrink-0 items-center gap-1">
          <button
            type="button"
            class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            :title="t('container.retry')"
            :aria-label="t('container.retry')"
            data-network-detail-retry
            @click="load()"
          >
            <RotateCw :size="12" />
          </button>
          <button
            type="button"
            class="grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            :title="t('common.action.close')"
            :aria-label="t('common.action.close')"
            @click="emit('close')"
          >
            <X :size="12" />
          </button>
        </span>
      </header>

      <!-- The drawer's own read failing is the drawer's, not the page's: the strip is in here. -->
      <div
        v-if="failure"
        role="alert"
        class="flex shrink-0 items-start gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 select-text"
        data-network-detail-failure
      >
        <span class="min-w-0 flex-1 text-[11px]">{{ describe(failure) }}</span>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        <p v-if="loading && detail === null" class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <LoaderCircle :size="12" class="animate-spin" />
          {{ t("container.desktop.networks.detailLoading") }}
        </p>

        <dl data-network-detail-readings>
          <div
            v-for="reading in readings"
            :key="reading.key"
            class="flex gap-3 border-b border-border/50 py-1 last:border-b-0"
          >
            <dt class="w-24 shrink-0 text-[10px] tracking-wide text-muted-foreground uppercase">
              {{ reading.label }}
            </dt>
            <dd class="min-w-0 flex-1 font-mono text-[11px] break-all select-text">
              {{ reading.value !== "" ? reading.value : "—" }}
            </dd>
          </div>
        </dl>

        <!--
          The containers, which is the thing the row only counted. The count is the drawer's own
          answer, so it says what this read saw rather than what the list saw.
        -->
        <div class="mt-3">
          <div class="flex items-baseline gap-2">
            <h3 class="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
              {{ t("container.desktop.networks.attached") }}
            </h3>
            <span class="nums text-[10px] text-muted-foreground" data-network-detail-count>
              {{ attachedCount }}
            </span>
            <div class="min-w-0 flex-1"></div>
            <button
              v-if="attachedCount > 0"
              type="button"
              class="shrink-0 rounded-sm border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              data-network-detail-view-containers
              @click="detail !== null && emit('view-containers', detail)"
            >
              {{ t("container.desktop.networks.viewContainers") }}
            </button>
          </div>

          <p
            v-if="attachedCount === 0 && !loading"
            class="mt-1 text-[11px] text-muted-foreground"
            data-network-detail-empty
          >
            {{ t("container.desktop.networks.attachedNone") }}
          </p>
          <ul v-else class="mt-1">
            <li
              v-for="container in attached"
              :key="container.id"
              class="flex items-baseline gap-2 border-b border-border/50 py-1 last:border-b-0"
              data-network-detail-container
            >
              <span
                class="min-w-0 flex-1 truncate font-mono text-[11px] select-text"
                :title="container.name || container.id"
              >
                {{ container.name !== "" && container.name !== undefined ? container.name : container.id }}
              </span>
              <span class="nums shrink-0 text-[10px] text-muted-foreground">
                {{ container.ipv4Address !== "" && container.ipv4Address !== undefined ? container.ipv4Address : "—" }}
              </span>
            </li>
          </ul>
        </div>
      </div>
    </div>
  </div>
</template>
