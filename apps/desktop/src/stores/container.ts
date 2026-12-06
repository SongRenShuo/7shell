/**
 * One container engine per open tab: what it holds, what is being read from it, and the streams
 * that are still arriving.
 *
 * Four rules shape this file, and each of them is here because the alternative leaves something
 * behind:
 *
 * 1. **A tab owns its connection, by id.** `terminals` closes the tab and lets the connection go by
 *    way of `tab.connectionId`; the store writes that field the moment the engine answers, so a
 *    connection can never outlive the only tab that could show it. The pane itself only *forgets*
 *    its state on unmount — closing there as well would be a second disconnect of the same id.
 * 2. **Answers are applied only to the session that asked.** A tab closed, or reconnected, while a
 *    list was on its way must not have the old answer land in the new state; every asynchronous
 *    read carries the session it was started for and compares identity before writing.
 * 3. **Streams are looked up, never owned twice.** Logs and image transfers all arrive on one pair of
 *    backend events keyed by stream id. This store subscribes once, routes each line to the sink
 *    registered for that id, and removes the sink before the backend is even asked to stop — so a
 *    late line reaches nothing rather than a view that has been closed.
 * 4. **The runtime is a capability, not a variant.** What `wslc` cannot do (restart, rename, commit,
 *    tag, a per-command TLS switch) is a predicate here, so a button that would fail is not drawn
 *    and the same predicate is what the tests assert.
 */

import { defineStore } from "pinia";
import { ref } from "vue";

import { backend } from "@/lib/backend/api";
import { type ShellError, asShellError } from "@/lib/backend/errors";
import { describeErrorFields, describeShellError, type DescribedError, type Translate } from "@/i18n/errors";
import type {
  ContainerActionOutcome,
  ContainerChannelBudget,
  ContainerCommitRequest,
  ContainerCreateRequest,
  ContainerDetail,
  ContainerEvent,
  ContainerImage,
  ContainerImageRemoteDigest,
  ContainerImageTransfer,
  ContainerRegistryLogin,
  ContainerRuntime,
  ContainerRuntimeInfo,
  ContainerSummary,
  ImageLayer,
} from "@/types/container";
import type { ContainerTab } from "@/stores/terminals";

/** What the container commands accept for a single-container action, in the CLI's own words. */
export const CONTAINER_ACTIONS = {
  start: "start",
  stop: "stop",
  restart: "restart",
  remove: "rm",
} as const;

export type ContainerActionName = (typeof CONTAINER_ACTIONS)[keyof typeof CONTAINER_ACTIONS];

/** How many lines one image transfer keeps for its expandable log. */
export const TASK_LOG_LIMIT = 500;
/** How many lines a log view keeps; older ones fall off the top. */
export const LOG_LINE_LIMIT = 5000;

/**
 * How long the list waits for the engine to stop talking before it follows what it said.
 *
 * A restart of a Compose project arrives as a burst of start/die events, one per container; one
 * read after the burst is both cheaper and more truthful than a read per event.
 */
export const EVENT_REFRESH_DEBOUNCE_MS = 300;
/** The first wait before an events stream that ended connects again. Doubles with every failure. */
export const EVENT_RECONNECT_BASE_MS = 1_000;
/** The last wait before an events stream that ended connects again. */
export const EVENT_RECONNECT_MAX_MS = 30_000;
/**
 * The refresh a degraded events stream runs instead of following the engine.
 *
 * Degraded is the state after the connection's channel budget refused the stream — the engine's
 * push is what costs the channel, and a read every ten seconds follows the list without holding
 * anything. It runs until the person closes other streams and reconnects by hand.
 */
export const EVENTS_DEGRADED_POLL_MS = 10_000;

/** The code a budget refusal travels under, and the params its message carries. */
const CHANNEL_REFUSED_CODE = "SSH-CHANNEL-REFUSED";

/** Whether the refusal is this build's own budget — the envelope carries the held/limit arithmetic. */
export function isBudgetRefusal(error: unknown): boolean {
  try {
    const shellError = asShellError(error, "container_stream");
    return shellError.code === CHANNEL_REFUSED_CODE && "held" in shellError.messageParams;
  } catch {
    return false;
  }
}

/**
 * Renders a container error, giving a budget refusal its own sentence.
 *
 * The shared refused-channel message speaks of a server that refused an open; a refusal this
 * build's own budget made never reached the server, and its envelope carries the arithmetic
 * (held/limit) the dedicated sentence needs. Anything else renders the way every other error
 * does.
 */
export function describeContainerError(t: Translate, error: ShellError): DescribedError {
  if (error.code === CHANNEL_REFUSED_CODE && error.messageParams.held && error.messageParams.limit) {
    return describeErrorFields(t, {
      code: error.code,
      messageKey: "container.errors.channelBudget",
      messageParams: { held: error.messageParams.held, limit: error.messageParams.limit },
      detail: error.detail,
    });
  }
  return describeShellError(t, error);
}

/**
 * Whether one engine event should move the container list.
 *
 * The runtimes that name a kind word use `container` for everything a list follows; a runtime that
 * says no kind at all (older daemons put only the action on the line) is speaking its container
 * stream by construction. Everything else — `image`, `network`, a kind this build never met —
 * names nothing a container row shows.
 */
export function eventMovesList(event: ContainerEvent): boolean {
  const kind = (event.eventType ?? "").trim().toLowerCase();
  return kind === "" || kind === "container";
}

/** The engine event a line carries, read once for every stream line. */
export function parseEngineEvent(line: string): ContainerEvent | null {
  try {
    const parsed = JSON.parse(line) as ContainerEvent;
    if (typeof parsed?.id !== "string" || parsed.id === "") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * The next wait before a stream that ended connects again.
 *
 * One second after the first end, then two, four, and so on up to the ceiling — long enough that a
 * stopped daemon stops costing anything, short enough that it starts again the moment it can.
 */
export function eventsReconnectDelay(attempts: number): number {
  const doubled = EVENT_RECONNECT_BASE_MS * 2 ** Math.max(0, attempts - 1);
  return Math.min(doubled, EVENT_RECONNECT_MAX_MS);
}

/** One runtime line of a pull or push, reduced to what a progress bar can be drawn from. */
export interface LayerProgress {
  /** Bytes moved for this layer, as far as the runtime has said. */
  moved: number;
  /** Bytes in the layer, `0` until the runtime has said. */
  total: number;
  done: boolean;
}

export type ImageTaskStatus = "running" | "done" | "failed" | "stopped";

/** One pull or push, kept until somebody clears it. */
export interface ImageTask {
  readonly id: string;
  readonly kind: "pull" | "push";
  readonly image: string;
  status: ImageTaskStatus;
  /** The raw output, capped; what the expandable log draws. */
  lines: string[];
  layers: Map<string, LayerProgress>;
  startedAt: number;
  /** When it stopped being running, for the elapsed reading; `0` while it runs. */
  endedAt: number;
  streamId: string | null;
  /** The refusal, when starting it was refused rather than stopping part-way. */
  failure: ShellError | null;
  /** Why the stream ended, when it ended badly; the backend's own sentence. */
  streamError: string | null;
}

/** Everything one tab knows about its engine. */
export interface ContainerSession {
  connectionId: string | null;
  readonly runtime: ContainerRuntime;
  namespace: string;
  containers: ContainerSummary[];
  images: ContainerImage[];
  namespaces: string[];
  /** The connection is being opened; the lists load afterwards. */
  loading: boolean;
  refreshing: boolean;
  imagesLoading: boolean;
  /** The last failure, kept until a read or an action succeeds. */
  error: ShellError | null;
  info: ContainerRuntimeInfo | null;
  tasks: ImageTask[];
  /** The engine's event stream, when the engine has one and it is being followed. */
  eventsStreamId: string | null;
  /**
   * Whether the events stream yielded its channel and the list is following by refreshing.
   *
   * The backend says so with the stream end's `yielded` marker, or with a refusal the stream's
   * own open got back from the channel budget. Nothing reconnects on its own in this state —
   * the person closes other streams and reconnects by hand.
   */
  eventsDegraded: boolean;
}

/** Where a stream's lines go. Registered before the backend starts writing, removed on stop. */
interface StreamSink {
  readonly session: ContainerSession;
  onLine: (line: string) => void;
  onEnd: (error?: string, yielded?: string) => void;
}

/** Per-session counters, so an answer that is no longer wanted cannot overwrite a newer one. */
interface SessionSequences {
  containers: number;
  images: number;
  info: number;
  namespaces: number;
}

/** What a container list is narrowed to. */
export interface ContainerQuery {
  readonly text?: string;
  readonly state?: string | null;
  /** An image reference, as the images view names it. */
  readonly image?: string | null;
  /**
   * The containers to keep, by id — the jump a network or a volume makes ("show what holds this").
   * The ids come from the engine's own inspect, which prints the full 64-character id, while a `ps`
   * row carries the twelve the runtime prints, so the match is a prefix either way.
   */
  readonly ids?: readonly string[] | null;
  readonly runningOnly?: boolean;
}

// -- pure helpers ------------------------------------------------------------

/**
 * The twelve characters a runtime prints beside a full id.
 *
 * The `sha256:` prefix is dropped first: it is the same for every id, and keeping it would spend
 * six of the twelve characters on it.
 */
export function shortId(id: string): string {
  const raw = id.replace(/^sha256:/, "");
  return raw.length > 12 ? raw.slice(0, 12) : raw;
}

/** How an image is named on a command line or in a container's image column. */
export function imageRef(image: ContainerImage): string {
  if (image.repository === "<none>" || !image.tag || image.tag === "<none>") {
    return image.id;
  }
  return `${image.repository}:${image.tag}`;
}

/**
 * Whether a container was made from an image.
 *
 * Two shapes, because a runtime reports two: the `repo:tag` it was started from, and — for an image
 * with no tag, or one whose tag was removed afterwards — the image id.
 */
export function matchesImage(container: ContainerSummary, reference: string): boolean {
  if (container.image === reference) {
    return true;
  }
  const id = reference.replace(/^sha256:/, "");
  return id !== "" && container.image.replace(/^sha256:/, "").startsWith(id);
}

/** How many listed containers run an image. */
export function relatedContainers(containers: readonly ContainerSummary[], image: ContainerImage): number {
  const reference = imageRef(image);
  return containers.filter((container) => matchesImage(container, reference)).length;
}

/** The containers a query leaves, in the order the backend gave them. */
export function filterContainers(
  containers: readonly ContainerSummary[],
  query: ContainerQuery = {},
): ContainerSummary[] {
  const text = (query.text ?? "").trim().toLowerCase();
  const state = query.state ?? null;
  const image = query.image ?? null;
  // An empty list is "the jump found nothing to keep", which is a list with nothing on it — not
  // "no filter". Reading it as no filter would show the whole engine to somebody who asked to see
  // the containers holding one network.
  const ids = query.ids ? new Set(query.ids.map((id) => id.replace(/^sha256:/, ""))) : null;

  return containers.filter((container) => {
    if (query.runningOnly && container.state !== "running") {
      return false;
    }
    if (state !== null && container.state !== state) {
      return false;
    }
    if (image !== null && !matchesImage(container, image)) {
      return false;
    }
    if (ids !== null) {
      const id = container.id.replace(/^sha256:/, "");
      let kept = false;
      for (const wanted of ids) {
        if (id === wanted || id.startsWith(wanted) || wanted.startsWith(id)) {
          kept = true;
          break;
        }
      }
      if (!kept) {
        return false;
      }
    }
    if (text !== "") {
      const haystack = `${container.name}\n${container.image}\n${container.id}`.toLowerCase();
      if (!haystack.includes(text)) {
        return false;
      }
    }
    return true;
  });
}

/** The images a text filter leaves. */
export function filterImages(images: readonly ContainerImage[], text: string): ContainerImage[] {
  const needle = text.trim().toLowerCase();
  if (needle === "") {
    return [...images];
  }
  return images.filter(
    (image) =>
      image.repository.toLowerCase().includes(needle) ||
      image.tag.toLowerCase().includes(needle) ||
      image.id.toLowerCase().includes(needle),
  );
}

/** Whether a runtime can restart a container. The WSL container service cannot. */
export function supportsRestart(runtime: ContainerRuntime): boolean {
  return runtime !== "wslc";
}

/** Whether a runtime can rename a container. */
export function supportsRename(runtime: ContainerRuntime): boolean {
  return runtime !== "wslc";
}

/** Whether a runtime can turn a container into an image. Only the Docker CLI has `commit`. */
export function supportsCommit(runtime: ContainerRuntime): boolean {
  return runtime === "docker";
}

/**
 * Whether a runtime can load an image archive from a file.
 *
 * Docker and Podman both read a save archive on standard input, which is what the backend hands
 * them. nerdctl and the WSL container service are left out because neither was verified on a
 * machine this build can reach — a button that always refuses is worse than no button.
 */
export function supportsImageLoad(runtime: ContainerRuntime): boolean {
  return runtime === "docker" || runtime === "podman";
}

/** The CLI's wording in front of a reference it reports after a load. */
const LOADED_PREFIX = /^Loaded image(?: ID)?:\s*/i;

/**
 * The image references a `load` reported, in the order it printed them.
 *
 * `docker load` answers with one `Loaded image: repo:tag` line per image and `Loaded image ID:`
 * when the archive carried no tag; the person wants the reference, not the sentence around it.
 */
export function loadedImages(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim().replace(LOADED_PREFIX, ""))
    .filter((line) => line !== "");
}

/** Whether a runtime can add a second tag to an image. */
export function supportsTag(runtime: ContainerRuntime): boolean {
  return runtime !== "wslc";
}

/**
 * Whether a pull, push or login can be asked to skip TLS verification for one command.
 *
 * The Docker CLI has no per-command switch — it is a daemon setting — so offering the checkbox
 * there would be a switch that changes nothing.
 */
export function supportsInsecure(runtime: ContainerRuntime): boolean {
  return runtime === "podman" || runtime === "nerdctl";
}

/** Whether the runtime has namespaces at all. Only containerd behind `nerdctl` does. */
export function supportsNamespace(runtime: ContainerRuntime): boolean {
  return runtime === "nerdctl";
}

/** Whether `create` takes `--interactive` and `--tty`. */
export function supportsTerminalOptions(runtime: ContainerRuntime): boolean {
  return runtime !== "wslc";
}

/** One layer state line, with its layer id when the runtime printed one. */
const LAYER_STATE =
  /^\s*(?:(\S+):\s+)?(Pulling fs layer|Waiting|Downloading|Extracting|Verifying Checksum|Download complete|Pull complete|Pushing|Pushed|Preparing|Layer already exists|Already exists)\b(.*)$/;

/** `5.25MB/52.5MB`, which is how both the byte count and the extraction count are printed. */
const SIZE_PAIR = /(\d+(?:\.\d+)?)\s*([kKmMgGtT]?[bB])\s*\/\s*(\d+(?:\.\d+)?)\s*([kKmMgGtT]?[bB])/;

const SIZE_UNITS: Readonly<Record<string, number>> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
};

/** `5.25MB` as bytes. */
export function parseByteSize(value: string, unit: string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    return 0;
  }
  return Math.round(amount * (SIZE_UNITS[unit.toLowerCase()] ?? 1));
}

/**
 * Folds one output line of a pull or push into the per-layer progress.
 *
 * The runtimes do not print a percentage: they print a line per layer state, and the byte counts
 * beside some of those states. A layer identified by nothing — the older Docker output — is folded
 * into one aggregate entry so a bar still has something to draw.
 */
export function applyImageProgress(layers: Map<string, LayerProgress>, line: string): void {
  const match = LAYER_STATE.exec(line);
  if (!match) {
    return;
  }

  const key = match[1] ?? "";
  const state = match[2] ?? "";
  const rest = match[3] ?? "";

  let layer = layers.get(key);
  if (!layer) {
    layer = { moved: 0, total: 0, done: false };
    layers.set(key, layer);
  }

  const size = SIZE_PAIR.exec(rest);
  if (size) {
    const moved = parseByteSize(size[1] ?? "0", size[2] ?? "b");
    const total = parseByteSize(size[3] ?? "0", size[4] ?? "b");
    if (total > 0) {
      layer.total = total;
    }
    if (moved > layer.moved) {
      layer.moved = moved;
    }
  }

  if (
    state === "Pull complete" ||
    state === "Pushed" ||
    state === "Layer already exists" ||
    state === "Already exists" ||
    state === "Download complete"
  ) {
    layer.done = true;
    if (layer.total > 0) {
      layer.moved = layer.total;
    }
  }
}

/**
 * How far a transfer has got, or `null` while nothing has been seen that a bar could measure.
 *
 * Byte counts are summed across the layers when the runtime prints them; otherwise the fraction of
 * layers finished is the best answer there is. Both are real readings, so the bar never moves
 * backwards by switching between them mid-run.
 */
export function imageProgressPercent(layers: ReadonlyMap<string, LayerProgress>): number | null {
  if (layers.size === 0) {
    return null;
  }

  let total = 0;
  let moved = 0;
  let done = 0;
  for (const layer of layers.values()) {
    if (layer.done) {
      done += 1;
    }
    if (layer.total > 0) {
      total += layer.total;
      moved += layer.done ? layer.total : Math.min(layer.moved, layer.total);
    }
  }

  if (total > 0) {
    return Math.min(100, Math.round((moved / total) * 100));
  }
  return Math.round((done / layers.size) * 100);
}

/** How many layers the runtime has named, and how many of them finished. */
export function layerCounts(layers: ReadonlyMap<string, LayerProgress>): { done: number; total: number } {
  let done = 0;
  for (const layer of layers.values()) {
    if (layer.done) {
      done += 1;
    }
  }
  return { done, total: layers.size };
}

/** A log line split into the timestamp the runtime prefixed and the message itself. */
export function splitLogLine(line: string): { timestamp: string; message: string } {
  const match = /^(\d{4}-\d{2}-\d{2}T\S+)\s(.*)$/s.exec(line);
  if (!match) {
    return { timestamp: "", message: line };
  }
  return { timestamp: match[1] ?? "", message: match[2] ?? "" };
}

/**
 * Appends a line to a bounded buffer, dropping the oldest once it is full.
 *
 * The buffer's entries are whatever the view holds — a lone stream's lines, or a merged view's
 * lines each carrying the container they came from — because the bound is on memory, and memory
 * does not care what the entries say.
 */
export function appendLogLine<T>(buffer: T[], line: T, limit = LOG_LINE_LIMIT): void {
  buffer.push(line);
  if (buffer.length > limit) {
    buffer.splice(0, buffer.length - limit);
  }
}

// -- the store ---------------------------------------------------------------

export const useContainerStore = defineStore("container", () => {
  /** The live sessions, by tab id. */
  const sessions = ref<Record<string, ContainerSession>>({});

  /** Routing for the two stream events; empty means no stream is being read. */
  const sinks = new Map<string, StreamSink>();
  const sequences = new WeakMap<ContainerSession, SessionSequences>();
  /** Per-session events-stream bookkeeping: reconnect attempts and the two quiet timers. */
  const eventStates = new WeakMap<
    ContainerSession,
    {
      attempts: number;
      reconnectTimer: ReturnType<typeof setTimeout> | null;
      refreshTimer: ReturnType<typeof setTimeout> | null;
      /** An event arrived while the window was hidden; the return read is its answer. */
      pendingWhileHidden: boolean;
      /** The refresh a degraded events stream runs; it stands in for the engine's push. */
      degradedTimer: ReturnType<typeof setInterval> | null;
    }
  >();
  let listening = false;
  let unlisten: (() => void)[] = [];
  let subscription: Promise<void> | null = null;
  let subscriptionToken = 0;
  let transferSequence = 0;
  /** Write actions that are still on their way, keyed so a double click meets the first call. */
  const inflightActions = new Map<string, Promise<ContainerActionOutcome>>();
  let visibilityWatcherInstalled = false;

  function sessionFor(tabId: string): ContainerSession | undefined {
    return sessions.value[tabId];
  }

  function sequencesOf(session: ContainerSession): SessionSequences {
    let counts = sequences.get(session);
    if (!counts) {
      counts = { containers: 0, images: 0, info: 0, namespaces: 0 };
      sequences.set(session, counts);
    }
    return counts;
  }

  function eventsStateOf(session: ContainerSession): {
    attempts: number;
    reconnectTimer: ReturnType<typeof setTimeout> | null;
    refreshTimer: ReturnType<typeof setTimeout> | null;
    pendingWhileHidden: boolean;
    degradedTimer: ReturnType<typeof setInterval> | null;
  } {
    let state = eventStates.get(session);
    if (!state) {
      state = { attempts: 0, reconnectTimer: null, refreshTimer: null, pendingWhileHidden: false, degradedTimer: null };
      eventStates.set(session, state);
    }
    return state;
  }

  /** Stops an events stream's timers. The stream itself goes by way of its sink, like every other. */
  function cancelEventsTimers(session: ContainerSession): void {
    const state = eventStates.get(session);
    if (!state) {
      return;
    }
    if (state.reconnectTimer !== null) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    if (state.refreshTimer !== null) {
      clearTimeout(state.refreshTimer);
      state.refreshTimer = null;
    }
    if (state.degradedTimer !== null) {
      clearInterval(state.degradedTimer);
      state.degradedTimer = null;
    }
    state.attempts = 0;
    state.pendingWhileHidden = false;
  }

  function runtimeOf(tab: ContainerTab): ContainerRuntime {
    return tab.session.container?.runtime ?? "docker";
  }

  function namespaceOf(tab: ContainerTab): string {
    const chosen = tab.session.container?.namespace?.trim();
    return chosen && chosen !== "" ? chosen : "default";
  }

  /**
   * Reads the two stream events once for the whole store.
   *
   * One subscription rather than one per view: the events are keyed by stream id, and a second
   * listener would deliver every line twice to whichever two views happened to be open.
   */
  function listen(): Promise<void> {
    if (subscription) {
      return subscription;
    }
    listening = true;
    // A token rather than a boolean: a release that happens while the listeners are being made has
    // to be recognisable when they arrive, or a second start would have its listeners overwritten
    // by the first one's.
    const token = ++subscriptionToken;
    subscription = Promise.all([
      backend.containers.onStreamLine((payload) => {
        sinks.get(payload.streamId)?.onLine(payload.line);
      }),
      backend.containers.onStreamEnd((payload) => {
        const sink = sinks.get(payload.streamId);
        if (!sink) {
          return;
        }
        // Removed before the sink hears about it, so a second end event finds nothing to tell.
        sinks.delete(payload.streamId);
        sink.onEnd(payload.error, payload.yielded);
      }),
    ])
      .then((stops) => {
        if (!listening || token !== subscriptionToken) {
          for (const stop of stops) {
            stop();
          }
          return;
        }
        unlisten = stops;
      })
      .catch((error: unknown) => {
        if (token === subscriptionToken) {
          listening = false;
          subscription = null;
        }
        throw error;
      });
    return subscription;
  }

  /** Lets the events go once there is no session left that could register a sink. */
  function maybeRelease(): void {
    if (Object.keys(sessions.value).length > 0 || sinks.size > 0) {
      return;
    }
    listening = false;
    subscriptionToken += 1;
    for (const stop of unlisten) {
      stop();
    }
    unlisten = [];
    subscription = null;
  }

  /**
   * Starts a stream and registers where its lines go.
   *
   * The registration happens after the id exists, which is the earliest moment there is: a line that
   * arrives before the start command answered cannot be routed, and dropping it is the only honest
   * thing to do — the alternative is a buffer keyed by a stream nobody has named yet.
   */
  async function openStream(
    tabId: string,
    session: ContainerSession,
    start: () => Promise<string>,
    handlers: { onLine: (line: string) => void; onEnd: (error?: string, yielded?: string) => void },
  ): Promise<string | null> {
    await listen();
    const streamId = await start();
    if (sessions.value[tabId] !== session) {
      // The tab went away while the stream was being started: stop it and tell nobody.
      try {
        await backend.containers.streamStop(streamId);
      } catch {
        // The backend has no stream left to stop, which is the outcome that was wanted anyway.
      }
      handlers.onEnd();
      return null;
    }
    sinks.set(streamId, { session, onLine: handlers.onLine, onEnd: handlers.onEnd });
    return streamId;
  }

  /** Stops a stream: the router forgets it first, then the backend is asked to stop writing. */
  async function stopStream(streamId: string): Promise<void> {
    sinks.delete(streamId);
    try {
      await backend.containers.streamStop(streamId);
    } catch {
      // It is already gone from this side; a backend that forgot it has nothing to report.
    }
  }

  /** Stops every stream a session owns. Used when the tab goes away. */
  function stopSessionStreams(session: ContainerSession): void {
    // Deleting the entry being visited is what `Map` permits; the remaining entries are visited.
    for (const [streamId, sink] of sinks) {
      if (sink.session !== session) {
        continue;
      }
      sinks.delete(streamId);
      void backend.containers.streamStop(streamId).catch(() => {
        // Same reasoning as stopStream: the stream is already unreachable from here.
      });
    }
    session.eventsStreamId = null;
    cancelEventsTimers(session);
  }

  // -- the engine's event stream ----------------------------------------------
  //
  // The list follows the engine instead of being refreshed by hand: the engine says what happened,
  // the list reads itself once the engine stops talking. An engine without the capability bit is
  // followed exactly as before — no subscription, no poll, no error.

  function scheduleEventsReconnect(tabId: string, session: ContainerSession): void {
    session.eventsStreamId = null;
    if (sessions.value[tabId] !== session || session.connectionId === null) {
      return;
    }
    const state = eventsStateOf(session);
    state.attempts += 1;
    if (state.reconnectTimer !== null) {
      clearTimeout(state.reconnectTimer);
    }
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      void openEventsStream(tabId, session);
    }, eventsReconnectDelay(state.attempts));
  }

  /**
   * Stops following the engine and follows the list by refreshing instead.
   *
   * Degraded is the budget yield's landing place: the events stream costs a channel and the
   * connection has none to spare, so the push goes and a read every ten seconds stands in. The
   * engine's events are not lost to the person — the same list changes they carried arrive with
   * the reads, a beat later — and nothing reconnects on its own, because every automatic retry
   * would walk into the same refusal while the budget is full.
   */
  function degradeEventsStream(tabId: string, session: ContainerSession): void {
    session.eventsStreamId = null;
    if (sessions.value[tabId] !== session) {
      return;
    }
    session.eventsDegraded = true;
    const state = eventsStateOf(session);
    if (state.reconnectTimer !== null) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    state.attempts = 0;
    if (state.degradedTimer === null) {
      state.degradedTimer = setInterval(() => {
        // A session that went away between ticks has nothing left to read; the timer is taken
        // down by the forget path, and this guard only saves one stale tick.
        if (sessions.value[tabId] === session && session.connectionId !== null) {
          void refresh(tabId);
        }
      }, EVENTS_DEGRADED_POLL_MS);
    }
  }

  /** Reconnects the events stream after a degraded stretch, on the person's say-so. */
  function resumeEventsStream(tabId: string): void {
    const session = sessions.value[tabId];
    if (!session || !session.eventsDegraded) {
      return;
    }
    session.eventsDegraded = false;
    const state = eventsStateOf(session);
    if (state.degradedTimer !== null) {
      clearInterval(state.degradedTimer);
      state.degradedTimer = null;
    }
    void openEventsStream(tabId, session);
  }

  async function openEventsStream(tabId: string, session: ContainerSession): Promise<void> {
    if (sessions.value[tabId] !== session || session.connectionId === null) {
      return;
    }
    if (session.info?.eventsAvailable !== true) {
      return;
    }
    const connectionId = session.connectionId;
    try {
      const streamId = await openStream(tabId, session, () => backend.containers.eventsStart(connectionId), {
        onLine: (line) => handleEngineEvent(tabId, session, line),
        onEnd: (_error, yielded) => {
          // A yield is the backend saying it spent this stream's channel on something else: the
          // list follows by refreshing, and no reconnect is scheduled — the budget is still full.
          if (yielded) {
            degradeEventsStream(tabId, session);
            return;
          }
          scheduleEventsReconnect(tabId, session);
        },
      });
      if (streamId !== null) {
        session.eventsStreamId = streamId;
        const state = eventsStateOf(session);
        state.attempts = 0;
        // A stream that came back — through a manual resume, or the namespace switch that stops
        // and opens in one go — ends the degraded stretch with it.
        if (state.degradedTimer !== null) {
          clearInterval(state.degradedTimer);
          state.degradedTimer = null;
        }
        session.eventsDegraded = false;
        // A stream that just came back — or came up at all — may have missed states while it was
        // gone: the full read is the only answer that converges, and no amount of replaying what
        // the stream never carried can promise the same thing.
        void refresh(tabId, true);
      }
    } catch (error) {
      // The ask itself was refused. A refusal this build's own budget made would meet the same
      // wall on every retry while the budget is full, so it degrades instead of backing off;
      // anything else keeps the same backoff that answers a stream that ended.
      if (isBudgetRefusal(error)) {
        degradeEventsStream(tabId, session);
        return;
      }
      scheduleEventsReconnect(tabId, session);
    }
  }

  function handleEngineEvent(tabId: string, session: ContainerSession, line: string): void {
    const event = parseEngineEvent(line);
    if (event === null || !eventMovesList(event)) {
      return;
    }
    const state = eventsStateOf(session);
    // A hidden window neither reads nor queues: one read on return covers everything that happened
    // while nobody was looking, which is the same discipline the overview's sampling keeps.
    if (typeof document !== "undefined" && document.hidden) {
      state.pendingWhileHidden = true;
      return;
    }
    if (state.refreshTimer !== null) {
      return;
    }
    state.refreshTimer = setTimeout(() => {
      state.refreshTimer = null;
      void refresh(tabId);
    }, EVENT_REFRESH_DEBOUNCE_MS);
  }

  /** Re-reads what a hidden window missed, for the session that owns the tab. */
  function handleVisibilityReturn(tabId: string, session: ContainerSession): void {
    const state = eventStates.get(session);
    if (state?.pendingWhileHidden !== true) {
      return;
    }
    state.pendingWhileHidden = false;
    void refresh(tabId);
  }

  /**
   * Installs the one visibility watcher the store ever needs.
   *
   * Nothing polls while the window is hidden; what an engine said in that time is answered by the
   * read this runs on the way back — one read per session, not a backlog per event.
   */
  function ensureVisibilityWatcher(): void {
    if (visibilityWatcherInstalled || typeof document === "undefined") {
      return;
    }
    visibilityWatcherInstalled = true;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        return;
      }
      for (const [tabId, session] of Object.entries(sessions.value)) {
        handleVisibilityReturn(tabId, session);
      }
    });
  }

  /** Opens the engine for a tab.
   *
   * Safe to call twice — a second call while the first is running does nothing, and a call after a
   * refusal starts over — because the pane mounts and retries through the same entry.
   */
  async function connect(tab: ContainerTab): Promise<void> {
    const existing = sessions.value[tab.id];
    if (existing && (existing.connectionId !== null || existing.loading)) {
      return;
    }

    const fresh: ContainerSession = {
      connectionId: null,
      runtime: runtimeOf(tab),
      namespace: namespaceOf(tab),
      containers: [],
      images: [],
      namespaces: [],
      loading: true,
      refreshing: false,
      imagesLoading: false,
      error: null,
      info: null,
      tasks: [],
      eventsStreamId: null,
      eventsDegraded: false,
    };
    sessions.value[tab.id] = fresh;
    const session = sessions.value[tab.id];
    if (!session) {
      return;
    }

    try {
      // A desktop session's engine is the Docker of that very machine: it is opened on the
      // connection the session already holds, not asked to connect again as a container session
      // is. The rest of the flow — the id written back, the refusal kept, the reads after it — is
      // the same either way, because a desktop engine answers with a connection id like any other.
      const connectionId = await (tab.session.protocol === "linuxDesk"
        ? backend.containers.connectDesktop(tab.session.id)
        : backend.containers.connect(tab.session.id));
      if (sessions.value[tab.id] !== session) {
        // Closed while connecting: no tab can show this engine, so let it go.
        await backend.containers.disconnect(connectionId).catch(() => {
          // A connection that is already gone is the outcome that was wanted.
        });
        return;
      }
      session.connectionId = connectionId;
      session.loading = false;
      tab.connectionId = connectionId;
    } catch (error) {
      if (sessions.value[tab.id] === session) {
        session.error = asShellError(error, "container_connect");
        session.loading = false;
      }
      return;
    }

    await Promise.all([
      refresh(tab.id),
      loadImages(tab.id),
      loadInfo(tab.id),
      supportsNamespace(session.runtime) ? loadNamespaces(tab.id) : Promise.resolve(),
    ]);
    // The bit loadInfo answered decides whether there is a stream to follow at all; an engine
    // without it keeps the manual refresh and is never asked.
    ensureVisibilityWatcher();
    void openEventsStream(tab.id, session);
  }

  /**
   * Forgets a tab's session without touching the backend.
   *
   * This is what the pane calls on unmount: the tab's own close path has already let the connection
   * go by `tab.connectionId`, and asking twice would be a second disconnect of an id the backend no
   * longer holds. Streams, however, are this store's to stop, because the backend does not end them
   * when a connection is disconnected.
   */
  function forget(tabId: string): void {
    const session = sessions.value[tabId];
    if (!session) {
      return;
    }
    stopSessionStreams(session);
    cancelEventsTimers(session);
    delete sessions.value[tabId];
    maybeRelease();
  }

  /** Closes a tab's engine: its streams first, then the connection itself. */
  async function close(tabId: string): Promise<void> {
    const session = sessions.value[tabId];
    const connectionId = session?.connectionId ?? null;
    forget(tabId);
    if (connectionId !== null) {
      try {
        await backend.containers.disconnect(connectionId);
      } catch {
        // The connection is gone from the interface either way.
      }
    }
  }

  /** Re-reads the container list. `force` is for a namespace change, which outranks a read in flight. */
  async function refresh(tabId: string, force = false): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    if (session.refreshing && !force) {
      return;
    }

    const connectionId = session.connectionId;
    const counts = sequencesOf(session);
    const mark = ++counts.containers;
    session.refreshing = true;
    try {
      const containers = await backend.containers.list(connectionId);
      if (sessions.value[tabId] !== session || counts.containers !== mark) {
        return;
      }
      session.containers = containers;
      session.error = null;
    } catch (error) {
      if (sessions.value[tabId] === session && counts.containers === mark) {
        session.error = asShellError(error, "container_list");
      }
    } finally {
      if (sessions.value[tabId] === session && counts.containers === mark) {
        session.refreshing = false;
      }
    }
  }

  async function loadImages(tabId: string): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    const counts = sequencesOf(session);
    const mark = ++counts.images;
    session.imagesLoading = true;
    try {
      const images = await backend.containers.images(connectionId);
      if (sessions.value[tabId] !== session || counts.images !== mark) {
        return;
      }
      session.images = images;
    } catch (error) {
      if (sessions.value[tabId] === session && counts.images === mark) {
        session.error = asShellError(error, "container_images");
      }
    } finally {
      if (sessions.value[tabId] === session && counts.images === mark) {
        session.imagesLoading = false;
      }
    }
  }

  /**
   * Reads what the runtime says about itself.
   *
   * A runtime that cannot answer is not a failure of the page: `wslc` has no `info` in the shape the
   * others do, so the card is drawn empty rather than the whole pane turning red.
   */
  async function loadInfo(tabId: string): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    const counts = sequencesOf(session);
    const mark = ++counts.info;
    try {
      const info = await backend.containers.runtimeInfo(connectionId);
      if (sessions.value[tabId] === session && counts.info === mark) {
        session.info = info;
      }
    } catch {
      if (sessions.value[tabId] === session && counts.info === mark) {
        session.info = null;
      }
    }
  }

  async function loadNamespaces(tabId: string): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    const counts = sequencesOf(session);
    const mark = ++counts.namespaces;
    try {
      const namespaces = await backend.containers.namespaces(connectionId);
      if (sessions.value[tabId] === session && counts.namespaces === mark) {
        session.namespaces = namespaces;
      }
    } catch {
      if (sessions.value[tabId] === session && counts.namespaces === mark) {
        session.namespaces = [];
      }
    }
  }

  /** Switches the containerd namespace, then reads both lists again in it. */
  async function setNamespace(tabId: string, namespace: string): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    try {
      await backend.containers.setNamespace(connectionId, namespace);
    } catch (error) {
      session.error = asShellError(error, "container_set_namespace");
      throw error;
    }
    if (sessions.value[tabId] !== session) {
      return;
    }
    session.namespace = namespace;
    await Promise.all([refresh(tabId, true), loadImages(tabId)]);
    // The event stream runs on the old namespace's argv — a process, not a setting — so the only
    // way to follow the new one is to open the stream again in it.
    stopSessionEventsStream(session);
    void openEventsStream(tabId, session);
  }

  /** Stops a session's event stream only, leaving the timers that would open it again alone. */
  function stopSessionEventsStream(session: ContainerSession): void {
    const streamId = session.eventsStreamId;
    session.eventsStreamId = null;
    if (streamId !== null) {
      sinks.delete(streamId);
      void backend.containers.streamStop(streamId).catch(() => {
        // A stream that is already gone has nothing to report.
      });
    }
  }

  /**
   * Runs one container action, answering what the engine said it came back as.
   *
   * A second ask for the same write while the first is still on its way meets the first call and
   * shares its answer — a double click is one stop, not two, and a stop racing itself is a stop
   * that can answer 304 to itself. The refusal is thrown as well as kept: the view that asked is
   * where the person is looking, so it can say so in a toast without the pane's banner having to
   * be read first. The outcome (`done` / `alreadySatisfied`) is the caller's to read — a batch
   * summary counts the two apart, which is why it is not swallowed here.
   */
  function action(
    tabId: string,
    containerId: string,
    name: ContainerActionName,
    acknowledged = false,
  ): Promise<ContainerActionOutcome> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return Promise.resolve("done");
    }
    const key = `${tabId}\u0000${containerId}\u0000${name}`;
    const running = inflightActions.get(key);
    if (running) {
      return running;
    }
    const call = runAction(tabId, session, containerId, name, acknowledged).finally(() => {
      inflightActions.delete(key);
    });
    inflightActions.set(key, call);
    return call;
  }

  async function runAction(
    tabId: string,
    session: ContainerSession,
    containerId: string,
    name: ContainerActionName,
    acknowledged: boolean,
  ): Promise<ContainerActionOutcome> {
    const connectionId = session.connectionId;
    if (!connectionId) {
      return "done";
    }
    let outcome: ContainerActionOutcome;
    try {
      // A race the engine settled first answers `alreadySatisfied` — a success with a name. It is
      // not shown as anything: the state the person asked for is on its way to the list already.
      outcome = await backend.containers.action(connectionId, containerId, name, acknowledged);
    } catch (error) {
      const failure = asShellError(error, "container_action");
      session.error = failure;
      throw failure;
    }
    if (sessions.value[tabId] !== session) {
      return outcome;
    }
    session.error = null;
    await refresh(tabId);
    return outcome;
  }

  async function rename(tabId: string, containerId: string, name: string): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    try {
      await backend.containers.rename(connectionId, containerId, name);
    } catch (error) {
      const failure = asShellError(error, "container_rename");
      session.error = failure;
      throw failure;
    }
    if (sessions.value[tabId] !== session) {
      return;
    }
    await refresh(tabId);
  }

  async function create(tabId: string, request: ContainerCreateRequest): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    try {
      await backend.containers.create(connectionId, request);
    } catch (error) {
      const failure = asShellError(error, "container_create");
      session.error = failure;
      throw failure;
    }
    if (sessions.value[tabId] !== session) {
      return;
    }
    await refresh(tabId);
  }

  /** One container in full, read when its drawer opens rather than with the list. */
  async function inspect(tabId: string, containerId: string): Promise<ContainerDetail | null> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return null;
    }
    return backend.containers.inspect(session.connectionId, containerId);
  }

  async function startLogs(
    tabId: string,
    containerId: string,
    tail: number,
    timestamps: boolean,
    handlers: { onLine: (line: string) => void; onEnd: (error?: string) => void },
  ): Promise<string | null> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return null;
    }
    const connectionId = session.connectionId;
    return openStream(
      tabId,
      session,
      () => backend.containers.logsStart(connectionId, containerId, tail, timestamps),
      handlers,
    );
  }

  /** Opens the pty the backend made for a container; the terminal pane owns it from there. */
  async function exec(tabId: string, containerId: string, shell = "sh"): Promise<string | null> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return null;
    }
    return backend.containers.execOpen(session.connectionId, containerId, shell);
  }

  /**
   * How much room the connection's channel budget has left, or `null` for an engine that runs
   * here — a local command holds no SSH channel, and a merged view it serves opens every stream
   * it was asked for.
   */
  async function channels(tabId: string): Promise<ContainerChannelBudget | null> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return null;
    }
    try {
      return await backend.containers.channels(session.connectionId);
    } catch {
      // A read that fails says nothing about the room: a refused open will say it when it
      // happens, and this answer stays out of the way.
      return null;
    }
  }

  /** Keeps a failure this store did not make the call for, so the pane's banner can show it. */
  function reportError(tabId: string, error: unknown, operation: string): void {
    const session = sessions.value[tabId];
    if (session) {
      session.error = asShellError(error, operation);
    }
  }

  function dismissError(tabId: string): void {
    const session = sessions.value[tabId];
    if (session) {
      session.error = null;
    }
  }

  // -- images ----------------------------------------------------------------

  async function imageInspect(tabId: string, image: string): Promise<string | null> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return null;
    }
    return backend.containers.imageInspect(session.connectionId, image);
  }

  async function imageHistory(tabId: string, image: string): Promise<ImageLayer[]> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return [];
    }
    return backend.containers.imageHistory(session.connectionId, image);
  }

  /** Every tag one repository has on the engine — the image drawer's tags section. */
  async function imageTags(tabId: string, repository: string): Promise<ContainerImage[]> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return [];
    }
    return backend.containers.imageTags(session.connectionId, repository);
  }

  /**
   * Asks the registry what one reference names now, beside the digests the engine recorded. A
   * registry that would not speak arrives as its own error; "unknown" is the caller's to read.
   */
  async function remoteDigest(tabId: string, image: string): Promise<ContainerImageRemoteDigest> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      throw asShellError(new Error("the engine is not connected"), "image_remote_digest");
    }
    return backend.dockerRegistry.remoteDigest(session.connectionId, image);
  }

  async function removeImage(tabId: string, image: string): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    try {
      await backend.containers.imageRemove(connectionId, image, true);
    } catch (error) {
      const failure = asShellError(error, "container_image_remove");
      session.error = failure;
      throw failure;
    }
    await loadImages(tabId);
  }

  async function pruneImages(tabId: string): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    try {
      await backend.containers.imagePrune(connectionId, true);
    } catch (error) {
      const failure = asShellError(error, "container_image_prune");
      session.error = failure;
      throw failure;
    }
    await loadImages(tabId);
  }

  async function tagImage(tabId: string, image: string, tag: string): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    try {
      await backend.containers.imageTag(connectionId, image, tag);
    } catch (error) {
      const failure = asShellError(error, "container_image_tag");
      session.error = failure;
      throw failure;
    }
    await loadImages(tabId);
  }

  /** Writes a container's file system into a new image. Destructive enough to need the answer first. */
  async function commit(tabId: string, request: ContainerCommitRequest): Promise<string | null> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return null;
    }
    const connectionId = session.connectionId;
    let image: string;
    try {
      image = await backend.containers.imageCommit(connectionId, request, true);
    } catch (error) {
      const failure = asShellError(error, "container_image_commit");
      session.error = failure;
      throw failure;
    }
    await Promise.all([loadImages(tabId), refresh(tabId)]);
    return image;
  }

  /**
   * Loads an archive the host asked for in a native dialog, then reads the image list again.
   *
   * The answer is the runtime's own report, or `null` when the dialog was dismissed — which is not
   * a failure and must not touch the banner. A refusal is kept and rethrown, the same shape as the
   * other image actions, so the view that asked can say so where the person is looking.
   */
  async function loadImage(tabId: string, title: string): Promise<string | null> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return null;
    }
    const connectionId = session.connectionId;
    let loaded: string | null;
    try {
      loaded = await backend.containers.imageLoad(connectionId, title);
    } catch (error) {
      const failure = asShellError(error, "container_image_load");
      session.error = failure;
      throw failure;
    }
    if (loaded === null) {
      return null;
    }
    await loadImages(tabId);
    return loaded;
  }

  /** Folds one output line into a task's log and its progress. */
  function sinkFor(task: ImageTask): StreamSink["onLine"] {
    return (line: string) => {
      appendLogLine(task.lines, line, TASK_LOG_LIMIT);
      applyImageProgress(task.layers, line);
    };
  }

  /**
   * Starts one pull or push, as a row in the task panel.
   *
   * Multiple at once is the point: a pull is minutes on a slow registry, and waiting for it before
   * starting the next one is waiting for no reason. Each has its own stream and its own row, and
   * each finishes — or fails — on its own.
   */
  async function startTransfer(tabId: string, kind: "pull" | "push", request: ContainerImageTransfer): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;

    transferSequence += 1;
    session.tasks.push({
      id: `image-${transferSequence}`,
      kind,
      image: request.image,
      status: "running",
      lines: [],
      layers: new Map<string, LayerProgress>(),
      startedAt: Date.now(),
      endedAt: 0,
      streamId: null,
      failure: null,
      streamError: null,
    });
    const task = session.tasks[session.tasks.length - 1];
    if (!task) {
      return;
    }

    try {
      const streamId = await openStream(
        tabId,
        session,
        () =>
          kind === "pull"
            ? backend.containers.imagePull(connectionId, request)
            : backend.containers.imagePush(connectionId, request),
        {
          onLine: sinkFor(task),
          onEnd: (error) => {
            task.streamId = null;
            // Somebody already answered this one by stopping it; the stop stands.
            if (task.status !== "running") {
              return;
            }
            task.endedAt = Date.now();
            if (error) {
              task.status = "failed";
              task.streamError = error;
              return;
            }
            task.status = "done";
            if (kind === "pull") {
              void loadImages(tabId);
            }
          },
        },
      );
      if (streamId !== null) {
        task.streamId = streamId;
      } else if (task.status === "running") {
        // The tab went away before the stream could be registered; there is no row to draw.
        task.status = "failed";
        task.endedAt = Date.now();
      }
    } catch (error) {
      task.status = "failed";
      task.failure = asShellError(error, kind === "pull" ? "container_image_pull" : "container_image_push");
      task.endedAt = Date.now();
    }
  }

  function pullImage(tabId: string, request: ContainerImageTransfer): Promise<void> {
    return startTransfer(tabId, "pull", request);
  }

  function pushImage(tabId: string, request: ContainerImageTransfer): Promise<void> {
    return startTransfer(tabId, "push", request);
  }

  async function stopTask(tabId: string, taskId: string): Promise<void> {
    const session = sessions.value[tabId];
    const task = session?.tasks.find((entry) => entry.id === taskId);
    if (!task || task.status !== "running") {
      return;
    }
    task.status = "stopped";
    task.endedAt = Date.now();
    const streamId = task.streamId;
    task.streamId = null;
    if (streamId !== null) {
      await stopStream(streamId);
    }
  }

  /** Takes a finished row away. A running one stays: it still has bytes to show and a stop button. */
  function clearTask(tabId: string, taskId: string): void {
    const session = sessions.value[tabId];
    if (!session) {
      return;
    }
    session.tasks = session.tasks.filter((task) => task.id !== taskId || task.status === "running");
  }

  function clearFinishedTasks(tabId: string): void {
    const session = sessions.value[tabId];
    if (!session) {
      return;
    }
    session.tasks = session.tasks.filter((task) => task.status === "running");
  }

  async function registryLogin(tabId: string, request: ContainerRegistryLogin): Promise<void> {
    const session = sessions.value[tabId];
    if (!session?.connectionId) {
      return;
    }
    const connectionId = session.connectionId;
    try {
      await backend.containers.registryLogin(connectionId, request);
    } catch (error) {
      const failure = asShellError(error, "container_registry_login");
      session.error = failure;
      throw failure;
    }
  }

  return {
    sessions,
    sessionFor,
    connect,
    forget,
    close,
    refresh,
    loadImages,
    loadInfo,
    loadNamespaces,
    setNamespace,
    action,
    rename,
    create,
    inspect,
    startLogs,
    stopStream,
    exec,
    channels,
    resumeEventsStream,
    reportError,
    dismissError,
    imageInspect,
    imageHistory,
    imageTags,
    remoteDigest,
    removeImage,
    pruneImages,
    tagImage,
    commit,
    loadImage,
    pullImage,
    pushImage,
    stopTask,
    clearTask,
    clearFinishedTasks,
    registryLogin,
  };
});
