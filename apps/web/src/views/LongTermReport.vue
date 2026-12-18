<template>
  <div id="report-panel-long-term" class="long-report" role="tabpanel" aria-labelledby="report-tab-long-term">
    <header class="period-head">
      <div>
        <span class="micro kick"><i></i>长期趋势 · 最近 6 个自然月</span>
        <h2>长期趋势</h2>
        <p>按月聚合；当前月统计到今天，没记录的月份留空，不画成 0。</p>
      </div>
      <span class="period-meta">{{ points.length }} 个月</span>
    </header>

    <div class="long-grid">
      <BaseCard variant="flush" tone="ink" class="lt-card">
        <div class="card-head">
          <div>
            <span class="micro">训练负荷</span>
            <h3>负荷 <em>AU · 斜纹表示缺 RPE</em></h3>
          </div>
        </div>
        <div class="chart-body">
          <LoadBars :items="loadItems" :description="'最近 6 个月训练负荷'" tone="ink" :height="150" />
        </div>
        <p class="axis-note">只为可计算的月份累加；缺 RPE 的月份不按 0 补齐。</p>
      </BaseCard>

      <BaseCard variant="flush" class="lt-card">
        <div class="card-head">
          <div>
            <span class="micro">训练天数</span>
            <h3>有记录的天数 <em>没有训练的月份不画点</em></h3>
          </div>
        </div>
        <div class="chart-body">
          <TrendArea :points="dayPoints" :description="'最近 6 个月有记录训练天数'" />
        </div>
        <p class="axis-note">没有记录的月份不连成 0，折线在缺口处断开。</p>
      </BaseCard>
    </div>

    <div class="month-links" aria-label="按月查看">
      <button
        v-for="p in points"
        :key="p.month"
        type="button"
        :aria-label="`查看 ${p.label} 月报`"
        @click="emit('openMonth', p.month)"
      >
        <span>{{ p.label }}</span>
        <b>{{ p.hasSession ? `${p.trainingDays} 天` : '未记录' }}</b>
        <i v-if="p.partialMonth">截至今天</i>
      </button>
    </div>

    <div class="lt-notes">
      <p>本月统计截至今天。负荷为自评口径（RPE × 时长），只用于自己和自己比。</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import BaseCard from '@/components/common/BaseCard.vue'
import LoadBars, { type LoadBarItem } from '@/components/charts/LoadBars.vue'
import TrendArea, { type TrendPoint } from '@/components/charts/TrendArea.vue'
import { useAppStore } from '@/stores/app'
import { buildLongTermTrend } from '@/services/reportRules'
import { useToday } from '@/composables/useToday'

const emit = defineEmits<{ (e: 'openMonth', month: string): void }>()
const store = useAppStore()
const { now } = useToday()
const points = computed(() => buildLongTermTrend(store.sessions, now.value, 6))

const loadItems = computed<LoadBarItem[]>(() =>
  points.value.map(point => ({
    key: point.month,
    label: point.label,
    value: point.load,
    state:
      point.loadCompleteness === 'complete'
        ? 'complete'
        : point.loadCompleteness === 'incomplete'
          ? 'incomplete'
          : 'none',
    today: point.partialMonth,
    title: `${point.label} ${point.load === null ? '未记录负荷' : `${point.load} AU`}`
  }))
)

const dayPoints = computed<TrendPoint[]>(() =>
  points.value.map(point => ({
    label: point.label,
    value: point.hasSession ? point.trainingDays : null,
    partial: point.partialMonth
  }))
)
</script>

<style scoped>
.long-report {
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

.long-grid {
  display: grid;
  grid-template-columns: 1.08fr 1fr;
  gap: 14px;
}
.lt-card {
  display: flex;
  flex-direction: column;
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
  font-family: var(--font-family);
  font-style: normal;
  font-size: 12px;
  font-weight: 400;
  letter-spacing: 0;
  color: var(--color-text-muted);
  margin-left: 6px;
}
.chart-body {
  padding: 16px 20px 0;
}
.lt-card.ink .card-head h3 em,
.lt-card.ink .axis-note {
  color: var(--ink-panel-muted);
}
.axis-note {
  margin: auto 0 0;
  padding: 10px 20px 14px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-muted);
}

.month-links {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 8px;
  margin-top: 14px;
}
.month-links button {
  display: grid;
  gap: 3px;
  padding: 10px 12px;
  text-align: left;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-card);
  transition:
    border-color var(--motion-fast),
    transform var(--motion-fast);
}
.month-links button:hover {
  border-color: var(--color-solar);
  transform: translateY(-1px);
}
.month-links span {
  font-family: var(--font-family);
  font-size: 11px;
  color: var(--color-text-muted);
}
.month-links b {
  font-family: var(--font-num);
  font-size: 18px;
  font-weight: 600;
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
}
.month-links i {
  font-style: normal;
  font-size: 11px;
  color: var(--color-solar-strong);
}
.lt-notes {
  padding: 12px 0 0;
}
.lt-notes p {
  margin: 0;
  font-size: 11px;
  line-height: 1.65;
  color: var(--color-text-muted);
}

@media (max-width: 1099px) {
  .long-grid {
    grid-template-columns: 1fr;
  }
  .month-links {
    grid-template-columns: repeat(3, minmax(0, 1fr));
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
  .chart-body {
    padding: 12px 14px 0;
  }
  .axis-note {
    padding: 9px 14px 12px;
  }
  .month-links {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
