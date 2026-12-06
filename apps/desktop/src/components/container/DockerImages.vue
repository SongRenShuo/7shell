<script setup lang="ts">
/**
 * The Docker window's image page: what the engine has pulled, what it costs, and what uses it.
 *
 * The used-status column is the question the list exists to answer — "can I delete this?" is
 * "is anything running from it?", so the count of containers on each image is drawn right beside
 * the image, and "show the containers" is the row's first menu entry. Removal keeps the gate the
 * whole workspace uses: the confirmation, the `acknowledged` flag it travels with, and the
 * consequence in the message.
 *
 * Pulling is one dialog — repository and tag — with the tag checked against Docker's own grammar
 * as it is typed, because a tag the engine will refuse is cheaper to catch before the pull. The
 * pull itself becomes a task in the panel below, where every transfer of this workspace already
 * lives; the dialog is not a progress bar.
 *
 * The update check is the same pull, entered from the other end: the row asks the registry what a
 * tag names now, and the answer — a newer image or an honest failure to learn either way — lives
 * on the row until a pull of that image completes. The whole list can be asked at once from the
 * page's own button: every image the engine can question is checked, a few at a time, each row
 * saying where it is, and an answer that turns an image from "unknown" to "newer" is told to the
 * notification centre, because the sweep is usually started and then left alone. An engine whose
 * command line cannot answer the question offers the manual pull only; the check is the one thing
 * the capability bit trims.
 *
 * The write verbs are the application-level image view's own, drawn in this window's toolbar and
 * row menu rather than in a second implementation: a push is the same transfer dialog the flat view
 * opens, a tag is the same form with the same grammar, loading an archive is the same native dialog
 * and toast, signing in to a registry is the same form, and the prune is the same `image prune`
 * behind the same gate. The prune's confirmation quotes the bytes the engine itself says the prune
 * would give back — read first, so the question carries a number rather than a promise — and falls
 * back to the plain sentence when that reading was refused.
 */
import { ArrowUpFromLine, Ellipsis, LogIn, PackagePlus, RefreshCcw, RotateCw, Tag, Trash2 } from "@lucide/vue";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import WbButton from "@/components/ui/WbButton.vue";
import WbEmpty from "@/components/ui/WbEmpty.vue";
import WbTag, { type WbTagTone } from "@/components/ui/WbTag.vue";
import { useContextMenu } from "@/composables/useContextMenu";
import { useToast } from "@/composables/useToast";
import { describeShellError } from "@/i18n/errors";
import { asShellError } from "@/lib/backend/errors";
import { backend } from "@/lib/backend/api";
import { runLimited } from "@/lib/concurrency";
import type { MenuEntry } from "@/lib/menu/types";
import { TABLE, rowClass } from "@/lib/table";
import { cn } from "@/lib/utils";
import {
  type ContainerSession,
  filterImages,
  imageRef,
  loadedImages,
  matchesImage,
  relatedContainers,
  supportsImageLoad,
  supportsTag,
  useContainerStore,
} from "@/stores/container";
import { useNotificationsStore } from "@/stores/notifications";
import type { ContainerTab } from "@/stores/terminals";
import type { ContainerImage, ContainerImageTransfer } from "@/types/container";

import { formatBytes } from "./cleanup";
import ContainerDialog from "./ContainerDialog.vue";
import ImageTaskPanel from "./ImageTaskPanel.vue";
import ImageTransferDialog from "./ImageTransferDialog.vue";
import ImageUpdateDialog from "./ImageUpdateDialog.vue";
import RegistryCard from "./RegistryCard.vue";
import RegistryLoginDialog from "./RegistryLoginDialog.vue";
import { imageReference, isValidImageName, isValidImageReference, isValidImageTag } from "./imageTags";

const props = defineProps<{ tab: ContainerTab; session: ContainerSession }>();

const emit = defineEmits<{
  /** Somebody asked which containers run an image: the pane shows the list, filtered to it. */
  "view-related": [reference: string];
}>();

const { t } = useI18n();
const containers = useContainerStore();
const { openMenu } = useContextMenu();

function translate(key: string, params?: Record<string, string>): string {
  return params ? t(key, params) : t(key);
}

const text = ref("");
const rows = computed(() => filterImages(props.session.images, text.value));

function usedCount(image: ContainerImage): number {
  return relatedContainers(props.session.containers, image);
}

function usedLabel(count: number): string {
  return count > 0 ? t("container.desktop.images.used") : t("container.desktop.images.unused");
}

// -- the pull dialog ------------------------------------------------------------

const pullingOpen = ref(false);
const pullName = ref("");
const pullTag = ref("");
const pullBusy = ref(false);

function openPull(): void {
  pullName.value = "";
  pullTag.value = "";
  pullBusy.value = false;
  pullingOpen.value = true;
}

/** Said only when it is true: an untouched tag field is not an error. */
const tagValid = computed(() => isValidImageTag(pullTag.value));
const nameValid = computed(() => isValidImageName(pullName.value));
const pullReady = computed(() => nameValid.value && tagValid.value && !pullBusy.value);

async function submitPull(): Promise<void> {
  if (!pullReady.value) {
    return;
  }
  pullBusy.value = true;
  try {
    await containers.pullImage(props.tab.id, {
      image: imageReference(pullName.value, pullTag.value),
      platform: undefined,
      allTags: false,
    });
    pullingOpen.value = false;
  } catch {
    // The store kept the envelope; the pane's banner shows it.
  } finally {
    pullBusy.value = false;
  }
}

// -- the update check ------------------------------------------------------------

/**
 * What one row knows about its tag, from the last time it asked.
 *
 * `newer` is the badge; `current` and `undecided` are answers without one; `failed` keeps the
 * sentence the registry answered with. The map is keyed by the reference a pull would carry, so a
 * list refresh does not lose it and a finished pull clears it.
 */
type UpdateCheck =
  | { kind: "checking" }
  | { kind: "newer" }
  | { kind: "current" }
  | { kind: "undecided" }
  | { kind: "failed"; message: string };

const updateChecks = ref(new Map<string, UpdateCheck>());

/** The check is offered wherever the engine's capability bit does not say no. */
const checkOffered = computed(() => props.session.info?.manifestInspectAvailable !== false);

/** An image with no tag has no registry question: the id names it locally, not remotely. */
function hasNamedReference(image: ContainerImage): boolean {
  return image.repository !== "<none>" && image.tag !== "" && image.tag !== "<none>";
}

function updateOffered(image: ContainerImage): boolean {
  return checkOffered.value && hasNamedReference(image);
}

async function checkUpdate(image: ContainerImage): Promise<void> {
  const reference = imageRef(image);
  const connectionId = props.session.connectionId;
  if (connectionId === null || updateChecks.value.get(reference)?.kind === "checking") {
    return;
  }
  updateChecks.value.set(reference, { kind: "checking" });
  try {
    const answer = await backend.dockerRegistry.remoteDigest(connectionId, reference);
    if (answer.upToDate === true) {
      updateChecks.value.set(reference, { kind: "current" });
    } else if (answer.upToDate === false) {
      updateChecks.value.set(reference, { kind: "newer" });
    } else {
      // The registry answered and the local half did not: an image loaded from an archive has no
      // pull record to compare against, and calling that either way would be a guess.
      updateChecks.value.set(reference, { kind: "undecided" });
    }
  } catch (error) {
    updateChecks.value.set(reference, {
      kind: "failed",
      message: describeShellError(translate, asShellError(error, "image_remote_digest")).message,
    });
  }
}

// A pull that finished is the answer the badge was waiting for: the list has been refreshed with
// what the pull brought, so the row's check is history. A failed or stopped pull leaves the badge
// — the newer image is still there to be pulled.
watch(
  () => props.session.tasks.map((task) => `${task.kind}:${task.image}:${task.status}`).join("\n"),
  () => {
    for (const task of props.session.tasks) {
      if (task.kind === "pull" && task.status === "done") {
        updateChecks.value.delete(task.image);
      }
    }
  },
);

/**
 * How many images one sweep keeps in flight. Registries rate-limit, and a hundred images asked at
 * once is a hundred waits queued behind one connection; four is where the sweep stays quick
 * without turning the question into a flood.
 */
const IMAGE_CHECK_CONCURRENCY = 4;

const checkAllRunning = ref(false);
const checkAllDone = ref(0);
const checkAllTotal = ref(0);

const notifications = useNotificationsStore();

/**
 * Tells the notification centre that one image came back newer.
 *
 * The sweep is the notice's source on purpose: it runs while the person may be elsewhere, so the
 * discovery is worth a line the centre keeps. A row menu check is read off the row itself, the
 * person is looking straight at the answer, and saying it twice would be noise.
 */
function announceUpdate(reference: string): void {
  notifications.push({
    source: "image",
    titleKey: "workbench.notices.image.update",
    bodyKey: "workbench.notices.image.updateDetail",
    params: { image: reference },
    // The image list is a page of the Docker manager, so that is the window a pull starts from —
    // and the page it starts on: the row the notice names is drawn there.
    target: "docker",
    page: "images",
  });
}

/**
 * Asks the registry about every image the engine can question, a few at a time.
 *
 * The list does not wait: each row flips to "checking" as its question leaves and is answered in
 * place, the button's label carries the count, and a row that lands on "newer" — arriving from a
 * state that was not already "newer", so re-running the sweep does not re-announce what it said
 * last time — is told to the notification centre.
 */
async function checkAllUpdates(): Promise<void> {
  if (checkAllRunning.value) {
    return;
  }
  const targets = props.session.images.filter((image) => updateOffered(image));
  if (targets.length === 0) {
    return;
  }
  checkAllRunning.value = true;
  checkAllDone.value = 0;
  checkAllTotal.value = targets.length;
  try {
    await runLimited(targets, IMAGE_CHECK_CONCURRENCY, async (image) => {
      const reference = imageRef(image);
      const before = updateChecks.value.get(reference)?.kind;
      await checkUpdate(image);
      checkAllDone.value += 1;
      if (before !== "newer" && updateChecks.value.get(reference)?.kind === "newer") {
        announceUpdate(reference);
      }
    });
  } finally {
    checkAllRunning.value = false;
  }
}

interface UpdateTag {
  label: string;
  tone: WbTagTone;
  title?: string;
}

/**
 * What the update column says about one image, always something: the column is a three-state
 * indicator, so a row the engine has never asked reads "not checked" rather than a blank —
 * the honest third state between "up to date" and "newer".
 */
function updateTagFor(image: ContainerImage): UpdateTag {
  const check = updateChecks.value.get(imageRef(image));
  if (!check) {
    return { label: t("container.desktop.images.unknownTag"), tone: "neutral" };
  }
  switch (check.kind) {
    case "checking":
      return { label: t("container.desktop.images.checkingTag"), tone: "neutral" };
    case "newer":
      return { label: t("container.desktop.images.updateTag"), tone: "warning" };
    case "current":
      return { label: t("container.desktop.images.currentTag"), tone: "success" };
    case "undecided":
      return { label: t("container.desktop.images.undecidedTag"), tone: "neutral" };
    case "failed":
      return { label: t("container.desktop.images.checkFailedTag"), tone: "neutral", title: check.message };
  }
}

// -- the update dialog -------------------------------------------------------------

const updateOpen = ref(false);
const updateBusy = ref(false);
/** The reference the open dialog would pull, or null while it is closed. */
const updating = ref<string | null>(null);

function openUpdate(image: ContainerImage): void {
  updating.value = imageRef(image);
  updateOpen.value = true;
}

const affectedForUpdate = computed(() =>
  updating.value === null
    ? []
    : props.session.containers.filter((container) => matchesImage(container, updating.value as string)),
);

async function confirmUpdate(): Promise<void> {
  const reference = updating.value;
  if (reference === null || updateBusy.value) {
    return;
  }
  // The pull is its own guard: an update already running for this image is not started again —
  // the panel below is where it lives, and a second one would only fight it for the tag.
  if (
    props.session.tasks.some((task) => task.kind === "pull" && task.image === reference && task.status === "running")
  ) {
    updateOpen.value = false;
    return;
  }
  updateBusy.value = true;
  try {
    await containers.pullImage(props.tab.id, { image: reference, platform: undefined, allTags: false });
    updateOpen.value = false;
  } catch {
    // The store kept the envelope; the pane's banner shows it.
  } finally {
    updateBusy.value = false;
  }
}

// -- push and tagging ------------------------------------------------------------

const transferOpen = ref(false);
const transferMode = ref<"pull" | "push">("pull");
const transferImage = ref("");

function openTransfer(mode: "pull" | "push", image = ""): void {
  transferMode.value = mode;
  transferImage.value = image;
  transferOpen.value = true;
}

/**
 * Hands one transfer to the task panel.
 *
 * The dialog does not wait for it: a push is minutes long, the panel below is where every transfer
 * of this workspace lives, and the dialog's job ended when it was answered.
 */
function startTransfer(request: ContainerImageTransfer): void {
  const starting =
    transferMode.value === "pull"
      ? containers.pullImage(props.tab.id, request)
      : containers.pushImage(props.tab.id, request);
  // The task panel owns the outcome from here; a refusal to start is drawn on its row.
  void starting;
}

const tagging = ref<ContainerImage | null>(null);
const tagText = ref("");
const tagProblem = ref<string | null>(null);
const tagBusy = ref(false);

/** Opens the tag form on the reference the image already has, the way the flat view seeds it. */
function startTag(image: ContainerImage): void {
  tagging.value = image;
  tagText.value = imageRef(image);
  tagProblem.value = null;
}

/**
 * Applies the typed reference.
 *
 * The value is a whole reference — repository and tag — because that is what `docker tag` takes and
 * what the flat view asks for. The tag half is held to Docker's grammar here as well as in the
 * engine, so a reference the engine would refuse is caught before the call rather than as its
 * refusal. An empty field is its own sentence: it is not a syntax error, it is a missing answer.
 */
async function submitTag(): Promise<void> {
  const target = tagging.value;
  const value = tagText.value.trim();
  if (!target || tagBusy.value) {
    return;
  }
  if (value === "") {
    tagProblem.value = t("container.image.tagRequired");
    return;
  }
  if (!isValidImageReference(value)) {
    tagProblem.value = t("container.image.tagInvalid");
    return;
  }
  tagBusy.value = true;
  try {
    await containers.tagImage(props.tab.id, imageRef(target), value);
    tagging.value = null;
  } catch (error) {
    tagProblem.value = describeShellError(translate, asShellError(error, "container_image_tag")).message;
  } finally {
    tagBusy.value = false;
  }
}

function closeTag(): void {
  tagging.value = null;
}

// -- loading an archive ----------------------------------------------------------

const loadingArchive = ref(false);
const { toast } = useToast();

/**
 * Asks the host for an archive and waits for the runtime to take it.
 *
 * A dismissal changes nothing, so it says nothing, and a refusal is not repeated here: the store
 * kept the envelope and the pane's banner is where it is shown. What this owns is the button, held
 * down while a large archive is being read, and the receipt — a load otherwise leaves no trace on
 * this page except the row that appears.
 */
async function loadArchive(): Promise<void> {
  if (loadingArchive.value) {
    return;
  }
  loadingArchive.value = true;
  try {
    const loaded = await containers.loadImage(props.tab.id, t("container.image.loadTitle"));
    if (loaded === null) {
      return;
    }
    const names = loadedImages(loaded);
    toast(
      names.length > 0 ? t("container.image.loaded", { name: names.join(", ") }) : t("container.image.loadedUnnamed"),
      "result",
    );
  } catch {
    // The store kept the envelope; the pane's banner is where it is shown.
  } finally {
    loadingArchive.value = false;
  }
}

// -- registry sign-in ------------------------------------------------------------

const loginOpen = ref(false);

// -- pruning ---------------------------------------------------------------------

const pruning = ref(false);
const pruneBusy = ref(false);
/**
 * What the engine says an image prune would give back, in bytes, read before the question is asked.
 *
 * `null` means the reading did not arrive — the engine has no `system df`, or it refused — and the
 * confirmation then says what a prune takes without quoting a number rather than quoting a zero.
 */
const pruneReclaimable = ref<number | null>(null);

function usageReclaimable(answer: readonly { kind: string; reclaimable: number }[]): number | null {
  const images = answer.find((row) => row.kind === "images");
  return images === undefined ? null : images.reclaimable;
}

/**
 * Reads the engine's own number and then asks.
 *
 * The read is what makes the question honest: a prune whose result nobody can size is a prune
 * somebody guesses at. A refused reading does not block the question — the prune itself is the
 * engine's and its answer is final — it only takes the number out of the sentence.
 */
async function openPrune(): Promise<void> {
  const connectionId = props.session.connectionId;
  if (connectionId === null) {
    return;
  }
  pruneReclaimable.value = null;
  try {
    pruneReclaimable.value = usageReclaimable(await backend.dockerCleanup.df(connectionId));
  } catch {
    // No reading, no number: the confirmation keeps its plain sentence.
  }
  pruning.value = true;
}

/** The confirmation's consequence, with the engine's number in it when there was one. */
const pruneMessage = computed(() =>
  pruneReclaimable.value === null || pruneReclaimable.value <= 0
    ? t("container.image.pruneMessage")
    : t("container.image.pruneMessageBytes", { size: formatBytes(pruneReclaimable.value) }),
);

async function confirmPrune(): Promise<void> {
  if (pruneBusy.value) {
    return;
  }
  pruning.value = false;
  pruneBusy.value = true;
  try {
    await containers.pruneImages(props.tab.id);
  } catch {
    // A failed prune leaves the list as it was and the banner says why.
  } finally {
    pruneBusy.value = false;
  }
}

// -- the row menu and removal ----------------------------------------------------

const removing = ref<ContainerImage | null>(null);

function openRowMenu(event: MouseEvent, image: ContainerImage): void {
  const reference = imageRef(image);
  const entries: MenuEntry[] = [
    {
      kind: "action",
      id: "related",
      labelKey: "container.desktop.images.showRelated",
      run: () => emit("view-related", reference),
    },
  ];
  // Tagging names a second reference for an image that already has one; a runtime without the verb
  // is not offered it, which is the flat view's own gate.
  if (supportsTag(props.session.runtime)) {
    entries.push({
      kind: "action",
      id: "tag",
      labelKey: "container.images.tag",
      icon: Tag,
      params: { name: reference },
      run: () => startTag(image),
    });
  }
  entries.push({
    kind: "action",
    id: "push",
    labelKey: "container.image.push",
    icon: ArrowUpFromLine,
    run: () => openTransfer("push", reference),
  });
  if (updateOffered(image)) {
    entries.push({
      kind: "action",
      id: "checkUpdate",
      labelKey: "container.desktop.images.checkUpdate",
      run: () => {
        void checkUpdate(image);
      },
    });
    if (updateChecks.value.get(reference)?.kind === "newer") {
      entries.push({
        kind: "action",
        id: "update",
        labelKey: "container.desktop.images.update",
        run: () => openUpdate(image),
      });
    }
  }
  entries.push({
    kind: "action",
    id: "remove",
    labelKey: "container.image.remove",
    danger: true,
    run: () => {
      removing.value = image;
    },
  });
  openMenu(event, { key: "container.image.menu", params: { name: reference } }, entries);
}

async function removeImage(): Promise<void> {
  const image = removing.value;
  removing.value = null;
  if (!image) {
    return;
  }
  try {
    await containers.removeImage(props.tab.id, imageRef(image));
  } catch {
    // The store kept the envelope; the pane's banner shows it.
  }
}
</script>

<template>
  <!--
    The page is its own container. The images page is drawn in the desktop's Docker window and in
    the workspace's tab beside the sidebar and the monitor panel, so the width it gets is never the
    window's — and its toolbar is where the difference shows first, because it carries more verbs
    than any other page.
  -->
  <div class="@container/images flex min-h-0 flex-1 flex-col">
    <!--
      The page head: the reference's own measure — the page's name bold, the search, the writes and
      the primary action at the far end. Two things keep it usable at any width:

      - It wraps rather than clipping. This row carries more verbs than the window's other pages,
        and an entry that fell off the edge would be an entry nobody could press.
      - Below the page's own narrow width the secondary verbs keep their icons, their titles and
        their names and give up only their words. Seven labelled controls on one line is a row that
        wraps into three at 900px; the words are what goes, so the row stays one line and nothing
        leaves it. What is *not* folded: the pull — the page's primary action — and the search,
        which are what the row exists for.
    -->
    <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <h2 class="shrink-0 text-lg font-bold leading-none">{{ t("container.rail.images") }}</h2>
      <input
        v-model="text"
        type="text"
        spellcheck="false"
        class="h-7 w-[300px] max-w-full rounded-sm border border-border bg-background px-2.5 text-xs focus:outline-none @max-[40rem]/images:w-40"
        :placeholder="t('container.images.filter')"
        :aria-label="t('container.images.filter')"
      />
      <div class="min-w-0 flex-1"></div>
      <!--
        The page's writes, in the flat view's order: an archive in, a registry signed in to, unused
        images pruned. Each is the same call the application-level image view makes; the words are
        this window's own size.
      -->
      <button
        v-if="supportsImageLoad(props.session.runtime)"
        type="button"
        data-docker-images-load
        class="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
        :disabled="loadingArchive"
        :title="t('container.image.loadTitle')"
        :aria-label="t('container.image.loadTitle')"
        @click="loadArchive()"
      >
        <PackagePlus :size="11" />
        <span class="@max-[52rem]/images:hidden">{{
          loadingArchive ? t("container.image.loading") : t("container.image.load")
        }}</span>
      </button>
      <button
        type="button"
        data-docker-images-login
        class="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] transition-colors hover:bg-accent"
        :title="t('container.registry.title')"
        :aria-label="t('container.registry.title')"
        @click="loginOpen = true"
      >
        <LogIn :size="11" />
        <span class="@max-[52rem]/images:hidden">{{ t("container.registry.short") }}</span>
      </button>
      <!--
        Prune carries an icon for the same reason the others do: under the page's narrow width the
        word goes, and a button whose whole content went with it would be a blank square. The icon
        was missing here before the width mattered — a lone word is a perfectly good button at full
        size, and it stops being one the moment the row has to fold.
      -->
      <button
        type="button"
        data-docker-images-prune
        class="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-60"
        :disabled="pruneBusy"
        :title="t('container.image.prune')"
        :aria-label="t('container.image.prune')"
        @click="openPrune()"
      >
        <Trash2 :size="11" />
        <span class="@max-[52rem]/images:hidden">{{
          pruneBusy ? t("container.loadingActions.pruning") : t("container.image.prune")
        }}</span>
      </button>
      <!--
        The one sweep: every image the engine can question, checked a few at a time. The label
        carries the count while it runs, so progress is read where the button was, and the list
        keeps answering while the sweep is on its way.
      -->
      <button
        v-if="checkOffered"
        type="button"
        data-docker-images-checkall
        class="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
        :disabled="checkAllRunning"
        :title="t('container.desktop.images.checkUpdate')"
        :aria-label="t('container.desktop.images.checkUpdate')"
        @click="checkAllUpdates()"
      >
        <RefreshCcw :size="11" />
        <!--
          The count is a reading, not decoration: it stays while running, because a sweep whose
          progress folded away would be a button that looked idle halfway through.
        -->
        <span :class="checkAllRunning ? undefined : '@max-[52rem]/images:hidden'">
          {{
            checkAllRunning
              ? t("container.desktop.images.checkingProgress", {
                  done: String(checkAllDone),
                  total: String(checkAllTotal),
                })
              : t("container.desktop.images.checkUpdate")
          }}
        </span>
      </button>
      <WbButton variant="primary" data-docker-images-pull @click="openPull()">
        {{ t("container.image.pull") }}
      </WbButton>
      <button
        type="button"
        class="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--workbench-on-picture)_6%,transparent)] hover:text-foreground"
        :title="t('container.refresh')"
        :aria-label="t('container.refresh')"
        @click="containers.loadImages(props.tab.id)"
      >
        <RotateCw :size="12" />
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-auto px-3">
      <table
        :class="cn(TABLE.page.table, 'table-fixed')"
        :style="{ minWidth: '720px' }"
        :aria-label="t('container.rail.images')"
      >
        <thead :class="TABLE.page.head">
          <tr :class="TABLE.page.headRow">
            <th class="w-[34%]" :class="TABLE.page.headCell">{{ t("container.col.tag") }}</th>
            <th class="w-[12%]" :class="TABLE.page.headCell">{{ t("container.col.update") }}</th>
            <th class="w-[12%]" :class="TABLE.page.headCell">{{ t("container.col.size") }}</th>
            <th class="w-[16%]" :class="TABLE.page.headCell">{{ t("container.col.created") }}</th>
            <th class="w-[18%]" :class="TABLE.page.headCell">{{ t("container.desktop.images.usedBy") }}</th>
            <th class="w-[3rem]" :class="TABLE.page.headCell">{{ t("container.col.actions") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="image in rows" :key="image.id" :class="cn(rowClass('page', { clickable: true, striped: true }))">
            <td :class="TABLE.page.cell">
              <span class="block min-w-0 truncate font-mono text-[11px]" :title="imageRef(image)">
                {{ imageRef(image) }}
              </span>
            </td>
            <!--
              The question the column exists to answer, one of three ways: the registry said there
              is nothing newer, it said there is, or it has not been asked yet. A finer answer the
              engine can give — cannot compare, refused — is still drawn, in the unknown's own
              neutral wash, with its reason in the tooltip.
            -->
            <td :class="TABLE.page.cell">
              <WbTag :tone="updateTagFor(image).tone" :title="updateTagFor(image).title" data-docker-image-update>
                {{ updateTagFor(image).label }}
              </WbTag>
            </td>
            <td :class="TABLE.page.cell">
              <span class="block truncate font-mono text-[11px]">{{ image.size }}</span>
            </td>
            <td :class="TABLE.page.cell">
              <span class="block truncate text-[11px] text-muted-foreground">{{ image.createdAt }}</span>
            </td>
            <td :class="TABLE.page.cell">
              <WbTag :tone="usedCount(image) > 0 ? 'success' : 'neutral'" data-docker-image-used>
                {{ usedLabel(usedCount(image)) }}
              </WbTag>
            </td>
            <td :class="TABLE.page.cell">
              <span class="flex items-center gap-0.5">
                <!--
                  Pushing is the one write common enough to sit on the row: it is the same transfer
                  dialog the menu opens, one press closer.
                -->
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--workbench-on-picture)_6%,transparent)] hover:text-foreground"
                  :title="t('container.image.push')"
                  :aria-label="t('container.image.push')"
                  data-docker-image-push
                  @click="openTransfer('push', imageRef(image))"
                >
                  <ArrowUpFromLine :size="12" />
                </button>
                <button
                  type="button"
                  class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-[color-mix(in_srgb,var(--workbench-on-picture)_6%,transparent)] hover:text-foreground"
                  :title="t('container.image.more', { name: imageRef(image) })"
                  :aria-label="t('container.image.more', { name: imageRef(image) })"
                  data-docker-image-menu
                  @click="openRowMenu($event, image)"
                >
                  <Ellipsis :size="12" />
                </button>
              </span>
            </td>
          </tr>
          <tr v-if="rows.length === 0">
            <td :colspan="6" :class="cn(TABLE.page.cell, TABLE.page.emptyCell)">
              <WbEmpty scenario="noData" size="sm" :description="t('container.images.none')" class="mx-auto" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- The transfers this workspace has started, wherever in the window they were started. -->
    <ImageTaskPanel :tab-id="props.tab.id" :tasks="props.session.tasks" />

    <!--
      Where this engine pulls from — the facts the update dialog quotes, said once on the page the
      updates happen on. A read, like everything else on this page; the copy button carries the
      fragment away and writes nothing.
    -->
    <div class="shrink-0 px-3 pb-3">
      <RegistryCard :connection-id="props.session.connectionId" />
    </div>

    <!--
      The pull: a repository and, optionally, a tag. The tag is checked while it is typed, against
      Docker's own grammar; the hint is said only when it is true, for the same reason the shortcut
      dialog's is.
    -->
    <ContainerDialog
      :open="pullingOpen"
      :title="t('container.transfer.pullTitle')"
      :busy="pullBusy"
      @update:open="pullingOpen = $event"
    >
      <label class="flex flex-col gap-1">
        <span class="text-[11px] text-muted-foreground">{{ t("container.transfer.image") }}</span>
        <input
          v-model="pullName"
          type="text"
          spellcheck="false"
          class="rounded-md border border-border bg-background px-2 py-1 font-mono text-xs focus:outline-none"
          :placeholder="t('container.create.imagePlaceholder')"
          :aria-label="t('container.transfer.image')"
          @keydown.enter.prevent="submitPull()"
        />
      </label>
      <label class="mt-2 flex flex-col gap-1">
        <span class="text-[11px] text-muted-foreground">{{ t("container.desktop.images.tagLabel") }}</span>
        <input
          v-model="pullTag"
          type="text"
          spellcheck="false"
          class="rounded-md border border-border bg-background px-2 py-1 font-mono text-xs focus:outline-none"
          :placeholder="t('container.desktop.images.tagPlaceholder')"
          :aria-label="t('container.desktop.images.tagLabel')"
          @keydown.enter.prevent="submitPull()"
        />
      </label>
      <p v-if="!tagValid" class="mt-2 text-[11px] text-destructive">{{ t("container.desktop.images.tagInvalid") }}</p>
      <template #footer>
        <WbButton @click="pullingOpen = false">{{ t("common.action.cancel") }}</WbButton>
        <WbButton variant="primary" :busy="pullBusy" :disabled="!nameValid" @click="submitPull()">
          {{ pullBusy ? t("container.loadingActions.pulling") : t("container.transfer.submit") }}
        </WbButton>
      </template>
    </ContainerDialog>

    <!--
      Removal keeps the workspace's gate: the confirmation carries the consequence, and the flag it
      sends is the backend's permission to act.
    -->
    <ConfirmDialog
      :open="removing !== null"
      :title="t('container.image.removeTitle', { name: removing ? imageRef(removing) : '' })"
      :message="t('container.image.removeMessage')"
      :confirm-label="t('container.image.removeVerb')"
      danger
      @confirm="removeImage()"
      @update:open="removing = null"
    />

    <!--
      The prune's own gate. `docker image prune` takes every image no container uses, and the engine
      answers with what it gave back; the question quotes the number the engine itself reported a
      moment ago, so the answer is proportionate to something rather than to a hunch.
    -->
    <ConfirmDialog
      :open="pruning"
      :title="t('container.image.prune')"
      :message="pruneMessage"
      :confirm-label="t('container.image.prune')"
      danger
      @confirm="confirmPrune()"
      @update:open="pruning = $event"
    />

    <!--
      The tag form, the flat view's own: a whole reference, checked against Docker's grammar before
      the call rather than after its refusal.
    -->
    <ContainerDialog
      :open="tagging !== null"
      :title="t('container.image.tagTitle')"
      :description="t('container.image.tagMessage', { name: tagging ? imageRef(tagging) : '' })"
      :busy="tagBusy"
      @update:open="closeTag()"
    >
      <input
        v-model="tagText"
        type="text"
        spellcheck="false"
        data-docker-image-tag-field
        class="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs focus:outline-none"
        :aria-label="t('container.image.tagTitle')"
        @keydown.enter.prevent="submitTag()"
      />
      <p v-if="tagProblem" class="mt-2 text-[11px] text-destructive" data-docker-image-tag-problem>
        {{ tagProblem }}
      </p>
      <template #footer>
        <WbButton @click="closeTag()">{{ t("common.action.cancel") }}</WbButton>
        <WbButton variant="primary" :busy="tagBusy" data-docker-image-tag-submit @click="submitTag()">
          {{ t("container.image.tagVerb") }}
        </WbButton>
      </template>
    </ContainerDialog>

    <!--
      The push and the pull share one dialog, as they do in the flat view: what travels is the same
      reference and the same task panel owns either.
    -->
    <ImageTransferDialog
      :open="transferOpen"
      :mode="transferMode"
      :runtime="props.session.runtime"
      :initial-image="transferImage"
      @update:open="transferOpen = $event"
      @start="startTransfer"
    />

    <RegistryLoginDialog
      :open="loginOpen"
      :tab-id="props.tab.id"
      :runtime="props.session.runtime"
      @update:open="loginOpen = $event"
    />

    <!--
      The update's own gate: five questions walked in order, each with its way out, and the confirm
      is the existing pull — the same task panel row, the same stream, no second pipeline.
    -->
    <ImageUpdateDialog
      :open="updateOpen"
      :reference="updating ?? ''"
      :affected="affectedForUpdate"
      :connection-id="props.session.connectionId"
      :busy="updateBusy"
      @confirm="confirmUpdate()"
      @update:open="updateOpen = $event"
    />
  </div>
</template>
