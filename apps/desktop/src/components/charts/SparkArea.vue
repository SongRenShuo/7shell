<script setup lang="ts">
/**
 * One short trend, as the container windows draw it: an area, not a bare line.
 *
 * The shape replaces the polyline the Docker window used to draw, and the change is the ruling the
 * chart vocabulary was built on: a bare line tells the eye the values between the samples were
 * measured, and they were not — the engine is sampled on a timer. The area keeps the trend legible
 * (the reference's own stat graph is an area) while the fill says what the line alone hid: this is
 * a band of samples, not a continuous reading.
 *
 * The measure and the maths are the chart layer's own (`areaPaths`); this is the shell both the
 * overview and a single container's monitor draw — a titled panel, no library and no animation,
 * because a live chart is data arriving rather than a transition. A series too young to draw says
 * so with the same dash the numbers use, rather than an empty box that could be mistaken for a
 * flat line.
 */
import { computed } from "vue";

import { areaPaths, SPARK_HEIGHT, SPARK_WIDTH, sharedPeak } from "./areaPath";
import { TONE_TOKENS, type ChartTone } from "./tone";

/** A second series drawn on the same scale, for the readings that come in pairs. */
export interface SparkCompanion {
  /** The series as sampled, oldest first. */
  readonly values: readonly number[];
  /** The token this series is stroked with — it is told apart by colour, so it must differ. */
  readonly tone: ChartTone;
  /** What the series is, for a reader who is told about the chart rather than shown it. */
  readonly label: string;
}

const props = withDefaults(
  defineProps<{
    /** The panel's title, already translated. */
    label: string;
    /** The series as sampled, oldest first. */
    values: readonly number[];
    /** Which token the area is filled and stroked with; a usage reading names its tier. */
    tone?: ChartTone;
    /** A reading shown beside the title, already formatted — the network rate, for one. */
    value?: string;
    /**
     * A second series of the same measure, drawn over the first on one shared scale.
     *
     * Two areas normalized apart would cross each other the moment the quieter one moved, which is
     * a picture of nothing: in and out of an interface are comparable numbers, and the taller of the
     * two sets the height both are drawn against. The companion carries no fill, only its edge —
     * two translucent bands on top of one another is mud, while two edges are two readings.
     */
    companion?: SparkCompanion;
  }>(),
  { tone: "accent", value: undefined, companion: undefined },
);

/** The scale both series are drawn at: the taller value across them, or the one series' own. */
const peak = computed(() =>
  sharedPeak(props.companion === undefined ? [props.values] : [props.values, props.companion.values]),
);

const paths = computed(() => areaPaths(props.values, SPARK_WIDTH, SPARK_HEIGHT, peak.value));
const companionPaths = computed(() =>
  props.companion === undefined ? null : areaPaths(props.companion.values, SPARK_WIDTH, SPARK_HEIGHT, peak.value),
);

const token = computed(() => TONE_TOKENS[props.tone]);
const companionToken = computed(() => (props.companion === undefined ? "" : TONE_TOKENS[props.companion.tone]));
</script>

<template>
  <section class="rounded-md border border-border bg-card px-3 py-2.5">
    <h3
      class="mb-1.5 flex items-center justify-between text-[10px] font-medium tracking-wide text-muted-foreground uppercase"
    >
      <span>{{ label }}</span>
      <span v-if="value !== undefined" class="nums text-[10px] normal-case">{{ value }}</span>
    </h3>
    <svg
      v-if="paths !== null"
      :viewBox="`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`"
      :width="SPARK_WIDTH"
      :height="SPARK_HEIGHT"
      role="img"
      :aria-label="companion === undefined ? label : `${label} — ${companion.label}`"
    >
      <path :d="paths.area" :fill="token" fill-opacity="0.16" stroke="none" />
      <!-- The companion is an edge only: a second translucent band over the first would be mud. -->
      <path
        v-if="companionPaths !== null"
        :d="companionPaths.line"
        fill="none"
        :stroke="companionToken"
        stroke-width="1.5"
        stroke-linejoin="round"
        stroke-dasharray="3 2"
        :data-companion-line="companion?.label"
      />
      <path :d="paths.line" fill="none" :stroke="token" stroke-width="1.5" stroke-linejoin="round" />
    </svg>
    <p v-else class="text-[11px] text-muted-foreground">—</p>
  </section>
</template>
