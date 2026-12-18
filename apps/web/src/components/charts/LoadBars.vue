<template>
  <div class="load-bars" :class="tone" role="img" :aria-label="description">
    <div class="plot" :style="{ '--chart-h': height + 'px', '--cols': items.length }">
      <div v-for="item in items" :key="item.key" class="col">
        <span class="value" :class="{ dim: item.value === null }">
          {{ item.value === null ? '—' : item.value }}
        </span>
        <div class="bar-area">
          <span class="gridline g75" aria-hidden="true"></span>
          <span class="gridline g50" aria-hidden="true"></span>
          <span class="gridline g25" aria-hidden="true"></span>
          <span
            class="bar"
            :class="[item.state, { empty: item.value === null }]"
            :style="{ height: barHeight(item) + '%' }"
            :title="item.title || `${item.label} ${item.value ?? '未记录'}`"
          ></span>
          <span v-if="item.planned" class="planned" aria-hidden="true"></span>
        </div>
        <span class="label" :class="{ today: item.today, 'is-planned': item.planned }">{{ item.label }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

export interface LoadBarItem {
  key: string
  label: string
  /** null = 未记录；0 = 有记录但负荷为 0（如休息） */
  value: number | null
  /** complete = 有 RPE；incomplete = 缺 RPE；none = 未记录 */
  state: 'complete' | 'incomplete' | 'none'
  planned?: boolean
  today?: boolean
  title?: string
}

const props = withDefaults(
  defineProps<{
    items: LoadBarItem[]
    max?: number
    height?: number
    description: string
    tone?: 'paper' | 'ink'
  }>(),
  { max: 0, height: 150, tone: 'paper' }
)

const maxValue = computed(() => {
  const values = props.items.map(item => item.value ?? 0)
  return Math.max(props.max || 0, 1, ...values)
})

function barHeight(item: LoadBarItem): number {
  if (item.value === null) return 0
  return Math.max(3, Math.round(((item.value ?? 0) / maxValue.value) * 100))
}
</script>

<style scoped>
.load-bars {
  width: 100%;
}
.plot {
  display: grid;
  grid-template-columns: repeat(var(--cols, 7), minmax(0, 1fr));
  gap: 10px;
  align-items: end;
  height: var(--chart-h, 150px);
  padding: 0 2px;
}
.col {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  height: 100%;
  gap: 6px;
}
.value {
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  white-space: nowrap;
}
.value.dim {
  color: var(--color-text-muted);
  font-weight: 500;
}
.bar-area {
  position: relative;
  width: 100%;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  border-bottom: 1px solid var(--color-chart-grid);
}
.gridline {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: var(--color-chart-grid);
  opacity: 0.5;
}
.g25 {
  bottom: 25%;
}
.g50 {
  bottom: 50%;
}
.g75 {
  bottom: 75%;
}
.bar {
  position: relative;
  z-index: var(--z-local-base);
  width: 100%;
  max-width: 44px;
  min-height: 2px;
  border-radius: var(--radius-sm) var(--radius-sm) 0 0;
  background: linear-gradient(
    180deg,
    var(--pole-nutrition),
    color-mix(in srgb, var(--pole-nutrition) 62%, var(--color-solar))
  );
  transform-origin: bottom;
  transition: height var(--motion-slow) var(--easing-ease-out);
}
.bar.incomplete {
  background: repeating-linear-gradient(45deg, var(--color-solar) 0 2px, transparent 2px 6px);
  box-shadow: inset 0 0 0 1px var(--color-solar-line);
}
.bar.none,
.bar.empty {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--color-chart-ghost);
  border-radius: var(--radius-sm);
  min-height: 8px;
}
.planned {
  position: absolute;
  bottom: 2px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  border: 1.5px solid var(--color-solar);
  background: var(--color-card);
  z-index: var(--z-local-raised);
}
.label {
  font-family: var(--font-family);
  font-size: 11px;
  color: var(--color-text-muted);
  line-height: 1.2;
  white-space: nowrap;
}
.label.today {
  color: var(--color-ink);
  font-weight: 700;
}
.label.is-planned {
  color: var(--color-solar-strong);
}

/* 墨面：给报告页的大图用 */
.ink .value {
  color: var(--ink-panel-fg);
}
.ink .value.dim,
.ink .label {
  color: var(--ink-panel-muted);
}
.ink .label.today {
  color: var(--ink-panel-fg);
}
.ink .label.is-planned {
  color: var(--color-solar);
}
.ink .bar-area {
  border-bottom-color: var(--ink-panel-line);
}
.ink .gridline {
  background: var(--ink-panel-line);
}
.ink .planned {
  background: var(--ink-panel);
}
.ink .bar {
  background: linear-gradient(
    180deg,
    var(--brand-pole-b-dark),
    color-mix(in srgb, var(--brand-pole-b-dark) 58%, var(--color-solar))
  );
}
.ink .bar.none,
.ink .bar.empty {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--ink-panel-line);
}
.ink .bar.incomplete {
  background: repeating-linear-gradient(45deg, var(--color-solar) 0 2px, transparent 2px 6px);
  box-shadow: inset 0 0 0 1px var(--color-solar-line);
}

@media (prefers-reduced-motion: no-preference) {
  .bar {
    animation: barRise var(--motion-slower) var(--easing-ease-out) both;
  }
}

@keyframes barRise {
  from {
    transform: scaleY(0.12);
    opacity: 0.4;
  }
  to {
    transform: scaleY(1);
    opacity: 1;
  }
}

@media (max-width: 767px) {
  .plot {
    gap: 6px;
  }
  .bar {
    max-width: 30px;
  }
}
</style>
