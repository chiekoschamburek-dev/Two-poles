<template>
  <div class="period-report" :class="variant">
    <header class="period-head">
      <div>
        <span class="micro kick"><i></i>{{ kicker }}</span>
        <h2>{{ heading }}</h2>
        <p>{{ sub }}</p>
      </div>
      <span class="period-meta">{{ report.blocks.length }} 个时间块 · {{ report.totalSessions }} 条训练</span>
    </header>

    <div class="vitals">
      <StatStrip :items="stats" tone="ink" />
    </div>

    <p v-if="empty" class="empty-note" role="status">所选时段还没有训练或饮食记录。</p>

    <div class="pulse-grid">
      <BaseCard variant="flush" class="pulse-card">
        <div class="card-head">
          <div>
            <span class="micro">每日记录</span>
            <h3>{{ variant === 'month' ? '本月训练热力' : '28 天训练热力' }}</h3>
          </div>
          <span class="chip">{{ daily.length }} 天</span>
        </div>
        <div class="chart-body">
          <CalendarHeatmap
            :days="heatDays"
            :start-offset="startOffset"
            :show-weekdays="variant === 'month'"
            :description="`${heading}每日训练热力，深色代表负荷更高，斜纹代表缺 RPE`"
          />
        </div>
        <div class="heat-legend">
          <span><i class="lv0"></i>无记录</span>
          <span><i class="lv2"></i>有记录</span>
          <span><i class="hatch"></i>缺 RPE</span>
          <span><i class="planned"></i>计划日</span>
        </div>
      </BaseCard>

      <div class="side-stack">
        <BaseCard variant="flush" tone="ink" class="load-card">
          <div class="card-head">
            <div>
              <span class="micro">训练负荷</span>
              <h3>分块负荷</h3>
            </div>
            <div class="legend">
              <span><i class="sw solid"></i>已计算</span>
              <span><i class="sw hatch"></i>缺 RPE</span>
              <span><i class="sw none"></i>未记录</span>
            </div>
          </div>
          <div class="chart-body">
            <LoadBars :items="blockItems" :description="`${heading}分块训练负荷`" tone="ink" :height="128" />
          </div>
          <p class="axis-note">柱高只累计可计算的日期；缺 RPE 的块不按 0 补齐。</p>
        </BaseCard>

        <BaseCard variant="flush" class="meal-card">
          <div class="card-head">
            <div>
              <span class="micro">餐食结构</span>
              <h3>餐食结构</h3>
            </div>
            <span class="chip">{{ report.totalMeals ? `${report.mealDays} 天有记录` : '未记录' }}</span>
          </div>
          <div class="chart-body meal-body">
            <CategoryRing :counts="report.categoryCoverage" :size="146" />
          </div>
          <div v-if="missingCats.length" class="mx-foot">
            <span class="micro">这段窗口没出现过</span>
            <span class="tags"
              ><i v-for="c in missingCats" :key="c">{{ c }}</i></span
            >
          </div>
          <p class="axis-note">出现次数按记录条目累计，不代表分量或营养摄入量。</p>
        </BaseCard>
      </div>
    </div>

    <BaseCard variant="flush" class="ledger-card">
      <div class="card-head">
        <div>
          <span class="micro">分块摘要</span>
          <h3>
            分块摘要 <em>{{ report.blocks.length }} 块 · {{ report.totalSessions }} 条训练</em>
          </h3>
        </div>
        <span class="micro">缺 RPE 的块标“不完整”</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>时间块</th>
              <th>有记录</th>
              <th>训练</th>
              <th>时长</th>
              <th>训练负荷</th>
              <th>餐食</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="block in report.blocks" :key="block.start">
              <td class="d">{{ block.label }}</td>
              <td class="num">{{ block.trainingDays }} 天</td>
              <td class="num">{{ block.sessions }} 次</td>
              <td class="num">{{ block.minutes }} min</td>
              <td class="num">
                {{ block.load === null ? '—' : block.load }}
                <em v-if="block.loadCompleteness === 'incomplete'" class="incomplete">不完整</em>
              </td>
              <td class="num">{{ block.mealDays }} 天</td>
            </tr>
          </tbody>
        </table>
      </div>
    </BaseCard>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import BaseCard from '@/components/common/BaseCard.vue'
import StatStrip, { type StatItem } from '@/components/common/StatStrip.vue'
import LoadBars, { type LoadBarItem } from '@/components/charts/LoadBars.vue'
import CategoryRing from '@/components/charts/CategoryRing.vue'
import CalendarHeatmap, { type HeatmapDay } from '@/components/charts/CalendarHeatmap.vue'
import { FOOD_CATEGORIES } from '@/services/mealRules'
import type { PeriodReport, ReportBlock } from '@/services/reportRules'
import { buildDailyActivity } from '@/services/reportRules'
import { allPlannedDates } from '@/services/weekRules'
import { useAppStore } from '@/stores/app'
import { toISODate } from '@/utils/time'

const props = withDefaults(
  defineProps<{
    report: PeriodReport
    kicker: string
    heading: string
    sub: string
    variant?: 'rolling' | 'month'
  }>(),
  { variant: 'rolling' }
)

const store = useAppStore()

const stats = computed<StatItem[]>(() => {
  const r = props.report
  return [
    {
      label: '计划天数',
      value: r.plannedDays,
      unit: r.plannedDays ? '天' : '',
      hint: r.plannedDays ? '计划条目排了训练的天数' : '这段窗口没有计划，不计算计划记录覆盖率'
    },
    {
      label: '有记录天数',
      value: r.trainingDays,
      unit: '天',
      hint:
        r.completionRate === null
          ? '所选时段没有训练计划'
          : `计划记录覆盖率 ${Math.round(r.completionRate * 100)}%${r.offPlanSessions ? ` · 另有 ${r.offPlanSessions} 天不在计划日` : ''}`,
      tone: r.trainingDays ? 'accent' : 'default'
    },
    {
      label: '总时长',
      value: r.totalMinutes,
      unit: 'min',
      hint: '来自实际记录，不含估算'
    },
    {
      label: '训练负荷',
      value: r.totalLoad === null ? '—' : r.totalLoad,
      unit: r.totalLoad === null ? '' : 'AU',
      hint:
        r.totalLoad === null
          ? '这段窗口没有一条带 RPE 的记录'
          : `RPE × 时长 · 覆盖 ${r.loadDays} 天${r.unloadedDays > 0 ? `，${r.unloadedDays} 天缺 RPE 未计入` : ''}`
    }
  ]
})

const empty = computed(() => props.report.totalSessions === 0 && props.report.totalMeals === 0)

const daily = computed(() =>
  buildDailyActivity(
    store.sessions,
    store.meals,
    props.report.start,
    props.report.end,
    allPlannedDates([...store.planHistory, ...store.plans])
  )
)

const maxDailyLoad = computed(() => Math.max(1, ...daily.value.map(day => day.load ?? 0)))
const today = toISODate(new Date())

const heatDays = computed<HeatmapDay[]>(() =>
  daily.value.map(day => {
    const level =
      day.load === null || day.load <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((day.load / maxDailyLoad.value) * 4)))
    return {
      date: day.date,
      day: Number(day.date.slice(8)),
      level,
      state:
        day.loadCompleteness === 'complete'
          ? 'complete'
          : day.loadCompleteness === 'incomplete'
            ? 'incomplete'
            : day.sessions
              ? 'rest'
              : 'none',
      planned: day.planned,
      today: day.date === today,
      value: day.load,
      title: `${day.date} ${day.load === null ? '未记录负荷' : `${day.load} AU`}${day.planned ? ' · 计划日' : ''}`
    }
  })
)

const startOffset = computed(() => {
  if (props.variant !== 'month') return 0
  const date = new Date(`${props.report.start}T00:00:00`)
  return Number.isNaN(date.getTime()) ? 0 : (date.getDay() + 6) % 7
})

const blockItems = computed<LoadBarItem[]>(() =>
  props.report.blocks.map((block: ReportBlock) => ({
    key: block.start,
    label: block.label,
    value: block.load,
    state:
      block.loadCompleteness === 'complete'
        ? 'complete'
        : block.loadCompleteness === 'incomplete'
          ? 'incomplete'
          : 'none',
    planned: block.plannedDays > 0,
    title: `${block.label} ${block.load === null ? '未记录负荷' : `${block.load} AU`}`
  }))
)

const categoryRows = computed(() =>
  FOOD_CATEGORIES.slice(0, 8).map(name => ({ name, count: props.report.categoryCoverage[name] ?? 0 }))
)
const missingCats = computed(() => categoryRows.value.filter(row => row.count === 0).map(row => row.name))
</script>

<style scoped>
.period-report {
  display: grid;
  gap: 0;
}
.period-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px;
  padding: 18px 0 14px;
}
.kick {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.kick i {
  width: 14px;
  height: 1px;
  background: var(--color-solar);
  display: block;
}
.period-head h2 {
  margin: 8px 0 0;
  font-family: var(--font-display);
  font-size: 44px;
  letter-spacing: var(--tracking-display);
}
.period-head p {
  margin: 8px 0 0;
  font-size: 13px;
  color: var(--color-text-muted);
  line-height: 1.6;
}
.period-meta {
  flex: none;
  font-size: 11px;
  color: var(--color-text-muted);
  white-space: nowrap;
}

.vitals {
  margin-top: 2px;
  padding: 6px 10px;
  border: 1px solid var(--ink-panel-line);
  border-radius: var(--radius-xl);
  background:
    linear-gradient(var(--ink-panel-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--ink-panel-line) 1px, transparent 1px), var(--gradient-ink-panel);
  background-size:
    40px 40px,
    40px 40px,
    auto;
  box-shadow: var(--shadow-card-lg);
}
.vitals :deep(.strip) {
  border-top: 0;
}
.vitals :deep(.strip)::before {
  display: none;
}

.empty-note {
  margin: 12px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text-muted);
  background: var(--color-neutral-soft);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
}

.pulse-grid {
  display: grid;
  grid-template-columns: 1.25fr 1fr;
  gap: 14px;
  margin-top: 14px;
}
.pulse-card,
.load-card,
.meal-card {
  display: flex;
  flex-direction: column;
}
.side-stack {
  display: grid;
  gap: 14px;
  align-content: start;
}
.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 15px 20px 0;
}
.card-head h3 {
  margin: 6px 0 0;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
}
.card-head h3 em {
  font-style: normal;
  font-family: var(--font-family);
  font-size: 12px;
  font-weight: 400;
  color: var(--color-text-muted);
  margin-left: 6px;
}
.chip {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-card);
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.chart-body {
  padding: 16px 20px 0;
}
.meal-body {
  padding: 14px 20px 4px;
}
.heat-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 20px 2px;
}
.heat-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--color-text-muted);
}
.heat-legend i {
  width: 11px;
  height: 11px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-card);
}
.heat-legend .lv2 {
  background: color-mix(in srgb, var(--pole-nutrition) 34%, var(--color-card));
}
.heat-legend .hatch {
  background: repeating-linear-gradient(45deg, var(--color-solar) 0 2px, transparent 2px 5px);
  border-color: var(--color-solar-line);
}
.heat-legend .planned {
  border-color: var(--color-solar);
  background: transparent;
}
.axis-note {
  margin: auto 0 0;
  padding: 10px 20px 14px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-muted);
}
.load-card .card-head h3 em {
  color: var(--ink-panel-muted);
}
.load-card .axis-note {
  color: var(--ink-panel-muted);
}
.load-card .legend {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 3px;
}
.load-card .legend span {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--ink-panel-muted);
}
.sw {
  width: 11px;
  height: 9px;
  border-radius: var(--radius-sm);
  display: inline-block;
}
.sw.solid {
  background: var(--brand-pole-b-dark);
}
.sw.hatch {
  background: repeating-linear-gradient(45deg, var(--color-solar) 0 2px, transparent 2px 5px);
  box-shadow: inset 0 0 0 1px var(--ink-panel-line);
}
.sw.none {
  box-shadow: inset 0 0 0 1px var(--ink-panel-line);
}
.mx-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 20px 0;
  margin: auto 0 0;
  border-top: 1px solid var(--hair-soft);
}
.mx-foot .tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.mx-foot .tags i {
  font-style: normal;
  font-size: 11px;
  color: var(--color-text-muted);
  padding: 3px 7px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}

.ledger-card {
  margin-top: 14px;
}
.table-wrap {
  overflow-x: auto;
  padding: 10px 20px 4px;
}
table {
  width: 100%;
  border-collapse: collapse;
  min-width: 660px;
}
th {
  text-align: left;
  padding: 0 10px 8px 0;
  font-family: var(--font-family);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
  border-bottom: 1px solid var(--color-ink);
  white-space: nowrap;
}
td {
  padding: 9px 10px 9px 0;
  font-size: 13px;
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--hair-soft);
  vertical-align: middle;
}
tbody tr:last-child td {
  border-bottom: 0;
}
td.num {
  font-family: var(--font-num);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
}
td.d {
  font-family: var(--font-num);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
  font-size: 12px;
  white-space: nowrap;
}
.incomplete {
  font-style: normal;
  font-size: 11px;
  color: var(--color-caution);
  margin-left: 4px;
}
@media (max-width: 1099px) {
  .pulse-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 767px) {
  .period-head {
    padding: 14px 0 12px;
  }
  .period-head h2 {
    font-size: 34px;
  }
  .period-meta {
    display: none;
  }
  .card-head {
    padding: 13px 14px 0;
  }
  .card-head h3 {
    font-size: 18px;
  }
  .chart-body,
  .meal-body {
    padding: 12px 14px 0;
  }
  .heat-legend {
    padding: 10px 14px 2px;
  }
  .axis-note {
    padding: 9px 14px 12px;
  }
  .mx-foot {
    padding: 10px 14px 0;
  }
  .table-wrap {
    padding: 8px 14px 2px;
  }
}
</style>
