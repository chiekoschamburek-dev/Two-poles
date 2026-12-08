<template>
  <div class="curve">
    <svg class="plot" :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="ariaLabel" @click="onPlotClick">
      <line class="base" :x1="PAD" :y1="H - AXIS" :x2="W - PAD" :y2="H - AXIS" />

      <g v-if="zeroY !== null">
        <line class="zero" :x1="PAD" :y1="zeroY" :x2="W - PAD" :y2="zeroY" />
        <text class="axis-label" :x="PAD - 4" :y="zeroY + 3" text-anchor="end">0</text>
      </g>
      <text class="axis-label" :x="PAD - 4" :y="y(maxValue) + 3" text-anchor="end">{{ formatAxis(maxValue) }}</text>
      <text class="axis-label" :x="PAD - 4" :y="y(minValue) + 3" text-anchor="end">{{ formatAxis(minValue) }}</text>

      <!-- 缺失或遮挡帧断线；绝不补 0，也不跨缺口连线 -->
      <polyline v-for="seg in segments" :key="seg.key" class="line" :points="seg.points" />

      <g v-for="marker in markers" :key="marker.key">
        <line class="marker-line" :x1="x(marker.timeMs)" :y1="TOP" :x2="x(marker.timeMs)" :y2="H - AXIS" />
        <circle v-if="marker.value !== null" class="marker-dot" :cx="x(marker.timeMs)" :cy="y(marker.value)" r="4" />
      </g>

      <line class="cursor-line" :x1="x(activeTime)" :x2="x(activeTime)" :y1="TOP" :y2="H - AXIS" />
      <circle v-if="reading !== null" class="cursor-dot" :cx="x(activeTime)" :cy="y(reading)" r="4" />
      <text
        v-for="(time, index) in timeTicks"
        :key="time"
        class="axis-label"
        :x="x(time)"
        :y="H - 8"
        :text-anchor="index === 0 ? 'start' : index === timeTicks.length - 1 ? 'end' : 'middle'"
      >
        {{ formatSeconds(time) }} 秒
      </text>
    </svg>

    <label class="timeline">
      <span>拖动时间查看这一刻</span>
      <input
        type="range"
        :min="span.start"
        :max="span.end"
        :value="activeTime"
        :step="Math.max(1, Math.round(1000 / fps))"
        :aria-valuetext="formatSeconds(activeTime) + ' 秒'"
        @input="onTimeInput"
      />
    </label>
    <div class="curve-readout">
      <output>
        <span class="readout-time">{{ formatSeconds(activeTime) }} 秒</span>
        <strong v-if="reading !== null">{{ formatValue(reading) }} {{ unit }}</strong>
        <span class="readout-explanation">{{ reading === null ? '这一刻缺少可靠读数' : describe(reading) }}</span>
      </output>
      <BaseButton v-if="canReplay" variant="ghost" size="sm" @click="$emit('seek', activeTime)"
        >看这一刻的原片</BaseButton
      >
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'

const props = withDefaults(
  defineProps<{
    points: { timeMs: number; value: number | null }[]
    unit: string
    title: string
    fps: number
    markerTimes?: number[]
    /** 固定纵轴；不传则按数据自动，zeroLine 时强制包含 0 */
    domain?: [number, number] | null
    zeroLine?: boolean
    digits?: number
    describe: (value: number) => string
    canReplay?: boolean
  }>(),
  {
    markerTimes: () => [],
    domain: null,
    zeroLine: false,
    digits: 1,
    canReplay: false
  }
)

defineEmits<{ seek: [timeMs: number] }>()

const W = 620
const H = 185
const PAD = 58
const TOP = 16
const AXIS = 26

const validPoints = computed(() =>
  props.points.filter(
    (point): point is { timeMs: number; value: number } => point.value !== null && Number.isFinite(point.value)
  )
)

const bounds = computed(() => {
  if (props.domain) return { min: props.domain[0], max: props.domain[1] }
  const values = validPoints.value.map(point => point.value)
  if (!values.length) return { min: -1, max: 1 }
  let min = Math.min(...values)
  let max = Math.max(...values)
  if (props.zeroLine) {
    min = Math.min(min, 0)
    max = Math.max(max, 0)
  }
  if (min === max) {
    min -= 1
    max += 1
  }
  const padding = (max - min) * 0.08
  return { min: min - padding, max: max + padding }
})

const minValue = computed(() => bounds.value.min)
const maxValue = computed(() => bounds.value.max)

const span = computed(() => {
  if (!props.points.length) return { start: 0, end: 1 }
  let start = Infinity
  let end = -Infinity
  for (const point of props.points) {
    if (!Number.isFinite(point.timeMs)) continue
    if (point.timeMs < start) start = point.timeMs
    if (point.timeMs > end) end = point.timeMs
  }
  return Number.isFinite(start) && Number.isFinite(end)
    ? { start, end: Math.max(end, start + 1) }
    : { start: 0, end: 1 }
})

const x = (timeMs: number) => {
  const { start, end } = span.value
  return PAD + ((timeMs - start) / (end - start)) * (W - PAD * 2)
}

const y = (value: number) => {
  const { min, max } = bounds.value
  const clamped = Math.max(min, Math.min(max, value))
  return H - AXIS - ((clamped - min) / (max - min)) * (H - AXIS - TOP)
}

const zeroY = computed(() => {
  if (!props.zeroLine) return null
  const { min, max } = bounds.value
  return min <= 0 && max >= 0 ? y(0) : null
})

const maxGapMs = computed(() => Math.max(60, (1000 / Math.max(1, props.fps)) * 2))

const segments = computed(() => {
  const out: { key: string; points: string }[] = []
  let current: { timeMs: number; value: number }[] = []
  const flush = () => {
    if (current.length > 1) {
      out.push({
        key: `seg-${out.length}`,
        points: current.map(point => `${x(point.timeMs).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ')
      })
    }
    current = []
  }
  for (const point of props.points) {
    if (!Number.isFinite(point.timeMs) || point.value === null || !Number.isFinite(point.value)) {
      flush()
      continue
    }
    const previous = current[current.length - 1]
    if (previous && point.timeMs - previous.timeMs > maxGapMs.value) flush()
    current.push({ timeMs: point.timeMs, value: point.value })
  }
  flush()
  return out
})

const markers = computed(() =>
  props.markerTimes
    .filter(timeMs => timeMs >= span.value.start && timeMs <= span.value.end)
    .map((timeMs, index) => {
      const nearest = validPoints.value.reduce<{ timeMs: number; value: number } | null>(
        (best, point) =>
          Math.abs(point.timeMs - timeMs) < Math.abs((best?.timeMs ?? Infinity) - timeMs) ? point : best,
        null
      )
      return { key: `m-${index}`, timeMs, value: nearest?.value ?? null }
    })
)

const timeTicks = computed(() => {
  const { start, end } = span.value
  return [start, (start + end) / 2, end]
})
const cursorTime = ref<number | null>(null)
watch(
  () => props.points,
  () => {
    cursorTime.value = null
  }
)
const activeTime = computed(
  () => cursorTime.value ?? validPoints.value[Math.floor(validPoints.value.length / 2)]?.timeMs ?? span.value.start
)
const reading = computed(() => {
  let best = maxGapMs.value / 2
  let value: number | null = null
  for (const point of props.points) {
    const distance = Math.abs(point.timeMs - activeTime.value)
    if (!Number.isFinite(distance) || distance > best) continue
    best = distance
    value = point.value
  }
  return value !== null && Number.isFinite(value) ? value : null
})
function formatValue(value: number) {
  const formatted = value.toFixed(props.digits)
  return Number(formatted) === 0 ? (0).toFixed(props.digits) : formatted
}
const formatAxis = formatValue
const formatSeconds = (milliseconds: number) => (milliseconds / 1000).toFixed(2).replace(/0$/, '')
const ariaLabel = computed(() => props.title + '，横轴为视频时间，单位为秒。纵轴单位 ' + props.unit)

function onTimeInput(event: Event) {
  cursorTime.value = (event.target as HTMLInputElement).valueAsNumber
}

function onPlotClick(event: MouseEvent) {
  const svg = event.currentTarget as SVGSVGElement
  const rect = svg.getBoundingClientRect()
  if (!rect.width) return
  const svgX = ((event.clientX - rect.left) / rect.width) * W
  const ratio = Math.max(0, Math.min(1, (svgX - PAD) / (W - 2 * PAD)))
  cursorTime.value = Math.round(span.value.start + ratio * (span.value.end - span.value.start))
}
</script>

<style scoped>
.curve {
  padding: 2px 0 0;
}
.plot {
  display: block;
  width: 100%;
  height: auto;
  cursor: crosshair;
}
.base {
  stroke: var(--hair-strong);
  stroke-width: 1;
}
.zero {
  stroke: var(--hair-strong);
  stroke-width: 1;
  stroke-dasharray: 3 3;
  opacity: 0.8;
}
.axis-label {
  font-family: var(--font-num);
  font-size: 12px;
  fill: var(--color-text-muted);
}
.line {
  fill: none;
  stroke: var(--pole-movement);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.marker-line {
  stroke: var(--color-caution);
  stroke-width: 1;
  stroke-dasharray: 2 3;
  opacity: 0.7;
}
.marker-dot {
  fill: var(--color-caution);
  stroke: var(--color-card);
  stroke-width: 1.5;
}
.cursor-line {
  stroke: var(--color-text-muted);
  stroke-width: 1;
  stroke-dasharray: 3 3;
}
.cursor-dot {
  fill: var(--pole-movement);
  stroke: var(--color-card);
  stroke-width: 1.5;
}
.timeline {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  gap: 10px;
  margin-block: 8px;
}
.timeline span {
  color: var(--color-text-secondary);
  font-size: 13px;
}
.timeline input {
  display: block;
  width: 100%;
  margin: 0;
  accent-color: var(--pole-movement);
}
.curve-readout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
}
.curve-readout output {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
}
.readout-time,
.readout-explanation {
  color: var(--color-text-secondary);
  font-size: 13px;
}
.curve-readout strong {
  font-family: var(--font-num);
  font-size: 16px;
}
@media (max-width: 600px) {
  .axis-label {
    font-size: 16px;
  }
  .timeline {
    grid-template-columns: 1fr;
    gap: 2px;
  }
}
</style>
