<template>
  <BaseCard class="pace-panel">
    <h2>分段速度</h2>
    <p v-if="!rows.length" class="muted">
      {{
        pace.status === 'unavailable' && pace.reason === 'view'
          ? '需要清楚的侧面画面才能估计各段速度。'
          : '这段视频里没有找到连续且清楚的左右脚落地画面。'
      }}
    </p>
    <template v-else>
      <p class="muted">每个连续片段的第一段记为 100，120 表示约快 20%。遇到缺测时，从下一个连续片段重新比较。</p>
      <div class="pace-table-scroll">
        <table aria-label="各视频区间的相对速度">
          <thead>
            <tr>
              <th scope="col">视频区间</th>
              <th scope="col">相对速度</th>
              <th v-if="canReplay" scope="col">回放</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.startMs">
              <th scope="row">
                {{ rangeLabel(row) }}
                <small v-if="row.interval">{{ row.interval.stepCount }} 次落地</small>
              </th>
              <td v-if="row.interval">
                <strong>{{ row.interval.speedIndex }}</strong>
                <small>{{ row.baseline ? '基准' : changeLabel(row.interval.speedIndex) }}</small>
              </td>
              <td v-else class="muted">未测得</td>
              <td v-if="canReplay">
                <BaseButton
                  v-if="row.interval"
                  size="sm"
                  variant="ghost"
                  :aria-label="'回放 ' + rangeLabel(row) + ' 的测量画面'"
                  @click="$emit('seek', row.interval.sampleTimeMs, '分段速度测量画面')"
                  >查看</BaseButton
                >
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <details class="pace-guide">
        <summary>速度是怎么估计的</summary>
        <p>
          根据落地时身体相对支撑脚的移动来估计速度。每段取 2 到 4
          次连续落地，按同一人的身体大小折算。换算成米/秒需要已知的实际距离。
        </p>
      </details>
    </template>
  </BaseCard>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import type { RunningPace, RunningPaceInterval } from '@/types/domain'

type TimeRange = Pick<RunningPaceInterval, 'startMs' | 'endMs'>
type PaceRow = TimeRange & { interval: RunningPaceInterval | null; baseline?: boolean }

const props = defineProps<{ pace: RunningPace; range?: TimeRange; canReplay: boolean }>()
defineEmits<{ seek: [timeMs: number, label: string] }>()

const rows = computed(() => {
  const groups = props.pace.intervalGroups ?? []
  if (!groups.length) return []
  const output: PaceRow[] = []
  let endMs = props.range?.startMs
  const addGap = (untilMs: number | undefined) => {
    if (endMs !== undefined && untilMs !== undefined && untilMs - endMs >= 100) {
      output.push({ startMs: endMs, endMs: untilMs, interval: null })
    }
  }
  for (const group of groups) {
    for (const [index, interval] of group.entries()) {
      addGap(interval.startMs)
      output.push({ startMs: interval.startMs, endMs: interval.endMs, interval, baseline: index === 0 })
      endMs = interval.endMs
    }
  }
  addGap(props.range?.endMs)
  return output
})

function rangeLabel(range: TimeRange) {
  return (range.startMs / 1000).toFixed(1) + '–' + (range.endMs / 1000).toFixed(1) + ' 秒'
}

function changeLabel(speedIndex: number) {
  const change = speedIndex - 100
  if (Math.abs(change) < 5) return '接近基准'
  return '约' + (change > 0 ? '快 ' : '慢 ') + Math.abs(change) + '%'
}
</script>

<style scoped>
.pace-panel h2 {
  margin: 0 0 8px;
  font-size: 18px;
}
.muted,
.pace-guide p {
  color: var(--color-text-secondary);
  font-size: 14px;
  line-height: 1.6;
}
.pace-panel > p {
  margin: 0 0 8px;
}
.pace-panel > p:last-child {
  margin-bottom: 0;
}
.pace-table-scroll {
  max-height: 20rem;
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}
th,
td {
  text-align: left;
  padding: 8px 6px;
  border-bottom: 1px solid var(--color-divider);
}
thead th {
  font-size: 13px;
  color: var(--color-text-secondary);
}
tbody th {
  font-size: 14px;
  font-weight: 500;
}
td strong {
  margin-inline-end: 6px;
}
small {
  color: var(--color-text-secondary);
  white-space: nowrap;
  font-weight: 400;
}
tbody th small {
  display: block;
  margin-top: 2px;
}
.pace-guide {
  margin-top: 10px;
  font-size: 14px;
}
.pace-guide summary {
  cursor: pointer;
}
.pace-guide p {
  margin-bottom: 0;
}
</style>
