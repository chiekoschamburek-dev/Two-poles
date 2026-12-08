<template>
  <div class="trend" role="img" :aria-label="description">
    <svg class="plot" :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient :id="fillId" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--pole-nutrition)" stop-opacity="0.32" />
          <stop offset="100%" stop-color="var(--pole-nutrition)" stop-opacity="0" />
        </linearGradient>
      </defs>

      <line v-for="line in gridLines" :key="line" class="grid" :x1="PAD" :x2="W - PAD" :y1="line" :y2="line" />

      <path v-for="area in areas" :key="area.key" class="area" :d="area.area" :fill="`url(#${fillId})`" />
      <polyline v-for="seg in segments" :key="seg.key" class="line" :points="seg.points" />

      <template v-for="point in plotted" :key="point.label">
        <circle
          v-if="point.value !== null"
          class="dot"
          :class="{ partial: point.partial }"
          :cx="point.x"
          :cy="point.y"
          :r="point.partial ? 3.4 : 3"
        />
        <text v-if="point.value !== null" class="value" :x="point.x" :y="point.y - 9" text-anchor="middle">
          {{ point.value }}
        </text>
      </template>
    </svg>
    <div class="labels">
      <span v-for="point in points" :key="point.label" :class="{ partial: point.partial }">{{ point.label }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance } from 'vue'

export interface TrendPoint {
  label: string
  value: number | null
  partial?: boolean
}

const props = withDefaults(
  defineProps<{
    points: TrendPoint[]
    description: string
    height?: number
    unit?: string
  }>(),
  { height: 160, unit: '' }
)

const uid = getCurrentInstance()?.uid ?? 0
const fillId = `trend-fill-${uid}`
const W = 660
const H = 176
const PAD = 34

const max = computed(() => Math.max(1, ...props.points.map(point => point.value ?? 0)))
const step = computed(() => (W - PAD * 2) / Math.max(1, props.points.length - 1))

const x = (index: number): number => PAD + step.value * index
const y = (value: number): number => H - 28 - (value / max.value) * (H - 58)

const plotted = computed(() =>
  props.points.map((point, index) => ({
    ...point,
    x: x(index),
    y: point.value === null ? H - 28 : y(point.value)
  }))
)

const gridLines = computed(() => [0.25, 0.5, 0.75].map(ratio => H - 28 - ratio * (H - 58)))

const segments = computed(() => {
  const out: { key: string; points: string }[] = []
  let current: string[] = []
  let start = 0
  plotted.value.forEach((point, index) => {
    if (point.value !== null) {
      if (!current.length) start = index
      current.push(`${point.x},${point.y}`)
    } else if (current.length) {
      out.push({ key: `${start}-${index - 1}`, points: current.join(' ') })
      current = []
    }
  })
  if (current.length) out.push({ key: `${start}-${plotted.value.length - 1}`, points: current.join(' ') })
  return out
})

const areas = computed(() =>
  segments.value.map(seg => {
    const coords = seg.points.split(' ')
    const first = coords[0].split(',')
    const last = coords[coords.length - 1].split(',')
    const line = `M ${seg.points.split(' ').join(' L ')}`
    const area = `${line} L ${last[0]} ${H - 28} L ${first[0]} ${H - 28} Z`
    return { key: `a-${seg.key}`, area }
  })
)
</script>

<style scoped>
.trend {
  width: 100%;
}
.plot {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}
.grid {
  stroke: var(--color-chart-grid);
  stroke-width: 1;
}
.line {
  fill: none;
  stroke: var(--pole-nutrition);
  stroke-width: 2.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.area {
  stroke: none;
}
.dot {
  fill: var(--pole-nutrition);
  stroke: var(--color-card);
  stroke-width: 1.6;
}
.dot.partial {
  fill: var(--color-card);
  stroke: var(--color-solar);
  stroke-width: 2;
}
.value {
  font-family: var(--font-num);
  font-size: 14px;
  font-weight: 600;
  fill: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.labels {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
  padding: 0 4px;
}
.labels span {
  flex: 1;
  text-align: center;
  font-family: var(--font-family);
  font-size: 11px;
  color: var(--color-text-muted);
  white-space: nowrap;
}
.labels span.partial {
  color: var(--color-solar-strong);
}
</style>
