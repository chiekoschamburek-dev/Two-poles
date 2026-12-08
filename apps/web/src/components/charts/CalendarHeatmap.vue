<template>
  <div class="heatmap" :class="tone" role="img" :aria-label="description">
    <div v-if="showWeekdays" class="weekdays" aria-hidden="true">
      <span v-for="label in WEEK_LABELS" :key="label">{{ label }}</span>
    </div>
    <div class="grid">
      <span v-for="n in startOffset" :key="`blank-${n}`" class="blank" aria-hidden="true"></span>
      <div
        v-for="day in days"
        :key="day.date"
        class="cell"
        :class="[
          `lv${day.level}`,
          day.state,
          { planned: day.planned, today: day.today, outside: day.level === 0 && day.state === 'none' }
        ]"
        :title="day.title || `${day.date} ${day.value ?? '未记录'}`"
      >
        <span class="day-num">{{ day.day }}</span>
        <i v-if="day.state === 'complete'" class="pip" aria-hidden="true"></i>
        <i v-else-if="day.state === 'incomplete'" class="pip warn" aria-hidden="true"></i>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日']

export interface HeatmapDay {
  date: string
  day: number
  /** 0–4，只影响底色深浅；没有可靠负荷时为 0 */
  level: number
  state: 'complete' | 'incomplete' | 'none' | 'rest'
  planned?: boolean
  today?: boolean
  value?: number | null
  title?: string
}

withDefaults(
  defineProps<{
    days: HeatmapDay[]
    startOffset?: number
    description: string
    tone?: 'paper' | 'ink'
    showWeekdays?: boolean
  }>(),
  { startOffset: 0, tone: 'paper', showWeekdays: true }
)
</script>

<style scoped>
.heatmap {
  width: 100%;
}
.weekdays {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 5px;
}
.weekdays span {
  font-family: var(--font-family);
  font-size: 11px;
  color: var(--color-text-muted);
  text-align: center;
}
.grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 5px;
}
.blank {
  aspect-ratio: 1;
}
.cell {
  position: relative;
  aspect-ratio: 1;
  min-height: 26px;
  display: flex;
  align-items: flex-start;
  justify-content: flex-start;
  padding: 5px 6px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-card);
  overflow: hidden;
}
.day-num {
  position: relative;
  z-index: var(--z-local-base);
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 500;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.pip {
  position: absolute;
  left: 6px;
  bottom: 6px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--pole-nutrition);
}
.pip.warn {
  background: var(--color-solar);
}
.lv1 {
  background: color-mix(in srgb, var(--pole-nutrition) 12%, var(--color-card));
}
.lv2 {
  background: color-mix(in srgb, var(--pole-nutrition) 22%, var(--color-card));
}
.lv3 {
  background: color-mix(in srgb, var(--pole-nutrition) 34%, var(--color-card));
}
.lv4 {
  background: color-mix(in srgb, var(--pole-nutrition) 48%, var(--color-card));
  border-color: var(--pole-nutrition-line);
}
.lv1 .day-num,
.lv2 .day-num,
.lv3 .day-num,
.lv4 .day-num {
  color: var(--color-ink);
}
.cell.incomplete {
  background:
    repeating-linear-gradient(
      45deg,
      color-mix(in srgb, var(--color-solar) 16%, transparent) 0 2px,
      transparent 2px 5px
    ),
    var(--color-card);
  border-color: var(--color-solar-line);
}
.cell.none {
  background: transparent;
  border-style: dashed;
  border-color: var(--color-chart-ghost);
}
.cell.rest {
  background: color-mix(in srgb, var(--color-neutral-soft) 55%, transparent);
}
.cell.planned {
  box-shadow: inset 0 0 0 1px var(--color-solar);
}
.cell.today {
  outline: 2px solid var(--color-solar);
  outline-offset: 1px;
}
.cell.today .day-num {
  color: var(--color-ink);
  font-weight: 700;
}

.ink .weekdays span {
  color: var(--ink-panel-muted);
}
.ink .cell {
  background: rgba(255, 255, 255, 0.04);
  border-color: var(--ink-panel-line);
}
.ink .lv1 {
  background: color-mix(in srgb, var(--brand-pole-b-dark) 18%, var(--ink-panel));
}
.ink .lv2 {
  background: color-mix(in srgb, var(--brand-pole-b-dark) 30%, var(--ink-panel));
}
.ink .lv3 {
  background: color-mix(in srgb, var(--brand-pole-b-dark) 44%, var(--ink-panel));
}
.ink .lv4 {
  background: color-mix(in srgb, var(--brand-pole-b-dark) 60%, var(--ink-panel));
  border-color: var(--pole-nutrition-line);
}
.ink .lv1 .day-num,
.ink .lv2 .day-num,
.ink .lv3 .day-num,
.ink .lv4 .day-num {
  color: var(--ink-panel-fg);
}
.ink .cell.none {
  background: transparent;
  border-color: var(--ink-panel-line);
}
.ink .cell.rest {
  background: rgba(255, 255, 255, 0.035);
}
.ink .pip {
  background: var(--brand-pole-b-dark);
}
.ink .pip.warn {
  background: var(--color-solar);
}

@media (max-width: 767px) {
  .grid,
  .weekdays {
    gap: 4px;
  }
  .cell {
    min-height: 30px;
    padding: 5px;
  }
}
</style>
