<template>
  <div class="page">
    <PageHeader
      pole="neutral"
      seal="报"
      label="报告"
      title="记录报告"
      subtitle="本周、近四周、本月与长期趋势；没记录不当作 0。"
      class="report-header"
    >
      <template #actions>
        <div class="report-tabs" role="tablist" aria-label="报告时间窗">
          <button
            v-for="tab in tabs"
            :id="`report-tab-${tab.id}`"
            :key="tab.id"
            type="button"
            role="tab"
            :aria-selected="active === tab.id"
            :aria-controls="`report-panel-${tab.id}`"
            :class="{ on: active === tab.id }"
            @click="selectTab(tab.id)"
          >
            {{ tab.label }}
          </button>
        </div>
      </template>
    </PageHeader>

    <WeekReport v-if="active === 'week'" />
    <RollingWeeksReport v-else-if="active === 'four-weeks'" />
    <MonthReport v-else-if="active === 'month'" :key="monthTarget ?? 'current'" :initial-month="monthTarget" />
    <LongTermReport v-else-if="active === 'long-term'" @open-month="openMonth" />
    <BodyReport v-else-if="active === 'body'" />
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import PageHeader from '@/components/common/PageHeader.vue'
import WeekReport from './WeekReport.vue'
import RollingWeeksReport from './RollingWeeksReport.vue'
import MonthReport from './MonthReport.vue'
import LongTermReport from './LongTermReport.vue'
import BodyReport from '@/components/reports/BodyReport.vue'

type ReportWindow = 'week' | 'four-weeks' | 'month' | 'long-term' | 'body'

const WINDOWS: readonly ReportWindow[] = ['week', 'four-weeks', 'month', 'long-term', 'body']
const tabs: { id: ReportWindow; label: string }[] = [
  { id: 'week', label: '本周' },
  { id: 'four-weeks', label: '近四周' },
  { id: 'month', label: '本月' },
  { id: 'long-term', label: '长期' },
  { id: 'body', label: '体重' }
]

const route = useRoute()
const router = useRouter()

function windowFromQuery(): ReportWindow {
  const value = String(route.query.window ?? '')
  return WINDOWS.includes(value as ReportWindow) ? (value as ReportWindow) : 'week'
}
function monthFromQuery(): string | null {
  const value = route.query.month
  return typeof value === 'string' && /^\d{4}-\d{2}$/.test(value) ? value : null
}

// 时间窗写进 URL：刷新、分享、从长期图点进某个月都能复现，不再回到“本周”。
const active = ref<ReportWindow>(windowFromQuery())
const monthTarget = ref<string | null>(monthFromQuery())

function syncQuery() {
  const query: Record<string, string | string[] | null | undefined> = { ...route.query, window: active.value }
  if (active.value === 'month' && monthTarget.value) query.month = monthTarget.value
  else delete query.month
  void router.replace({ query })
}

function selectTab(id: ReportWindow) {
  // 手动点“本月”回到当前月；从长期图点月份时由 openMonth 指定目标月
  if (id === 'month') monthTarget.value = null
  active.value = id
  syncQuery()
}

function openMonth(month: string) {
  monthTarget.value = month
  active.value = 'month'
  syncQuery()
}

watch(
  () => route.query,
  () => {
    const next = windowFromQuery()
    if (next !== active.value) active.value = next
    const month = monthFromQuery()
    if (month !== monthTarget.value) monthTarget.value = month
  }
)
</script>

<style scoped>
.page {
  max-width: var(--page-max-width);
  margin: 0 auto;
}

.report-header :deep(.ph-title) {
  font-size: 34px;
}
.report-header :deep(.ph-sub) {
  max-width: 680px;
}

/* 页头由 PageHeader 统一负责；这里只留时间窗切换条 */
.report-tabs {
  display: inline-flex;
  gap: 4px;
  padding: 4px;
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--color-neutral-soft) 78%, transparent);
  box-shadow: inset 0 0 0 1px var(--color-border);
  flex: none;
}
.report-tabs button {
  font-family: var(--font-family);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-muted);
  padding: 8px 14px;
  border-radius: var(--radius-md);
  white-space: nowrap;
  transition:
    background var(--motion-fast),
    color var(--motion-fast),
    box-shadow var(--motion-fast);
}
.report-tabs button:hover {
  color: var(--color-ink);
}
.report-tabs button.on {
  background: var(--color-card);
  color: var(--color-ink);
  box-shadow:
    var(--shadow-soft),
    inset 0 0 0 1px var(--color-border);
}

@media (max-width: 767px) {
  .report-tabs {
    max-width: 100%;
    overflow-x: auto;
  }
  .report-tabs button {
    padding: 6px 11px;
  }
}
</style>
