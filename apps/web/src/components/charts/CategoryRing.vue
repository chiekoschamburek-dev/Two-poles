<template>
  <div class="ring-wrap" role="img" :aria-label="label">
    <div class="ring" :style="{ '--ring-size': size + 'px' }">
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <circle class="track" cx="100" cy="100" r="72" />
        <path
          v-for="seg in segments"
          :key="seg.name"
          class="seg"
          :class="{ on: seg.count > 0 }"
          :d="seg.path"
          :title="`${seg.name} ${seg.count} 次`"
        />
      </svg>
      <div class="center">
        <b>{{ covered }}</b><span>/ 8 类</span>
        <small>已覆盖</small>
      </div>
    </div>

    <ul class="legend" :aria-label="label">
      <li v-for="seg in segments" :key="seg.name" :class="{ on: seg.count > 0 }">
        <i aria-hidden="true"></i>
        <span>{{ seg.name }}</span>
        <b>{{ seg.count || '—' }}</b>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { FOOD_CATEGORIES } from '@/services/mealRules'
import type { FoodCategory } from '@/types/domain'

const props = withDefaults(
  defineProps<{
    counts: Record<FoodCategory, number>
    size?: number
    description?: string
  }>(),
  { size: 176, description: '' }
)

const categories = FOOD_CATEGORIES.slice(0, 8)

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]
}

function arcPath(start: number, end: number, r = 72): string {
  const [x1, y1] = polar(100, 100, r, start)
  const [x2, y2] = polar(100, 100, r, end)
  const large = end - start > 180 ? 1 : 0
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`
}

const segments = computed(() => {
  const step = 360 / categories.length
  const gap = 4
  return categories.map((name, index) => {
    const start = index * step + gap / 2
    const end = (index + 1) * step - gap / 2
    return { name, count: props.counts[name] ?? 0, path: arcPath(start, end) }
  })
})

const covered = computed(() => segments.value.filter(seg => seg.count > 0).length)
const label = computed(
  () =>
    props.description ||
    `食物类别覆盖 ${covered.value}/8 类，${segments.value.map(seg => `${seg.name} ${seg.count} 次`).join('，')}`
)
</script>

<style scoped>
.ring-wrap {
  display: flex;
  align-items: center;
  gap: 18px;
}
.ring {
  position: relative;
  width: var(--ring-size, 176px);
  height: var(--ring-size, 176px);
  flex: none;
}
.ring svg {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.track {
  fill: none;
  stroke: var(--color-chart-ghost);
  stroke-width: 10;
}
.seg {
  fill: none;
  stroke: var(--pole-nutrition);
  stroke-width: 12;
  stroke-linecap: round;
  opacity: 0.14;
  transition: opacity var(--motion-base);
}
.seg.on {
  opacity: 1;
}
.center {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  text-align: center;
}
.center b {
  font-family: var(--font-num);
  font-size: 34px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: var(--tracking-display);
  color: var(--color-ink);
}
.center span {
  font-family: var(--font-num);
  font-size: 12px;
  color: var(--color-text-muted);
}
.center small {
  display: block;
  margin-top: 4px;
  font-family: var(--font-family);
  font-size: 11px;
  color: var(--color-text-muted);
}
.legend {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px 16px;
  min-width: 0;
  flex: 1;
}
.legend li {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
  color: var(--color-text-muted);
}
.legend li i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px var(--color-chart-ghost);
  flex: none;
}
.legend li.on {
  color: var(--color-text-secondary);
}
.legend li.on i {
  background: var(--pole-nutrition);
  box-shadow: none;
}
.legend li span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.legend li b {
  margin-left: auto;
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.legend li.on b {
  color: var(--color-ink);
}

@media (max-width: 767px) {
  .ring-wrap {
    flex-direction: column;
    align-items: flex-start;
    gap: 12px;
  }
  .ring {
    align-self: center;
  }
  .legend {
    width: 100%;
  }
}
</style>
