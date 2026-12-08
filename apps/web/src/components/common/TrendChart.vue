<template>
  <div class="tc">
    <svg
      v-if="sortedPoints.length > 1"
      class="tc-svg"
      :viewBox="`0 0 ${width} ${height}`"
      role="img"
      :aria-label="ariaLabel"
    >
      <polyline
        :points="polyline"
        fill="none"
        stroke="var(--color-accent)"
        :stroke-width="strokeWidth"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
      <circle
        v-for="(point, index) in sortedPoints"
        :key="`${point.date}-${index}`"
        :cx="xAt(index)"
        :cy="yAt(point.value)"
        r="2.5"
        fill="var(--color-accent)"
      />
    </svg>
    <p v-else class="tc-empty">{{ emptyText }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

export interface TrendSeriesPoint {
  date: string
  value: number
}

/**
 * 轻量折线图：只画一条线 + 数据点，纵轴自适应。
 * 不做刻度与交互——需要那些的页面（动作趋势）继续用专用组件。
 */
const props = withDefaults(
  defineProps<{
    points: TrendSeriesPoint[]
    /** 无障碍描述；不传时用首末点生成 */
    label?: string
    unit?: string
    width?: number
    height?: number
    strokeWidth?: number
    emptyText?: string
  }>(),
  {
    label: undefined,
    unit: '',
    width: 320,
    height: 96,
    strokeWidth: 2,
    emptyText: '至少两条记录才能画趋势。'
  }
)

const sortedPoints = computed(() => props.points.slice().sort((a, b) => a.date.localeCompare(b.date)))

const bounds = computed(() => {
  const values = sortedPoints.value.map(point => point.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  // 全平时给一条 1 的虚拟跨度，避免除以 0 把线画到边界外
  return max - min < 1 ? { min: min - 0.5, max: max + 0.5 } : { min, max }
})

function xAt(index: number): number {
  return sortedPoints.value.length <= 1 ? 0 : (index / (sortedPoints.value.length - 1)) * props.width
}
function yAt(value: number): number {
  const { min, max } = bounds.value
  return props.height - ((value - min) / (max - min)) * props.height
}

const polyline = computed(() =>
  sortedPoints.value.map((point, index) => `${xAt(index).toFixed(1)},${yAt(point.value).toFixed(1)}`).join(' ')
)

const ariaLabel = computed(() => {
  if (props.label) return props.label
  const first = sortedPoints.value[0]
  const last = sortedPoints.value[sortedPoints.value.length - 1]
  if (!first || !last) return '趋势'
  return `趋势：${first.date} ${first.value}${props.unit} 到 ${last.date} ${last.value}${props.unit}`
})
</script>

<style scoped>
.tc {
  display: block;
}
.tc-svg {
  display: block;
  width: 100%;
  height: auto;
}
.tc-empty {
  margin: 12px 0 0;
  color: var(--color-text-muted);
  font-size: 12px;
}
</style>
