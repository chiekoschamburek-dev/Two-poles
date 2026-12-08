<template>
  <div class="body-report">
    <BaseCard class="entry">
      <h2>记录体重</h2>
      <p class="sub">同一天只保留一条，再次录入会覆盖；体脂率选填。</p>
      <form class="form" @submit.prevent="submit">
        <label>
          <span>日期</span>
          <input v-model="date" type="date" :max="today" />
        </label>
        <label>
          <span>体重 kg</span>
          <input
            v-model="weight"
            type="number"
            inputmode="decimal"
            min="20"
            max="400"
            step="0.1"
            placeholder="例如 68.5"
          />
        </label>
        <label>
          <span>体脂 %（选填）</span>
          <input
            v-model="bodyFat"
            type="number"
            inputmode="decimal"
            min="3"
            max="70"
            step="0.1"
            placeholder="例如 18.2"
          />
        </label>
        <BaseButton @click="submit">保存</BaseButton>
      </form>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </BaseCard>

    <BaseCard class="trend">
      <div class="head">
        <h2>体重趋势</h2>
        <span class="micro">最近 90 天</span>
      </div>
      <template v-if="latest">
        <div class="summary">
          <strong class="num">{{ latest.weightKg.toFixed(1) }}</strong>
          <span class="unit">kg</span>
          <span v-if="change30 !== null" class="delta" :class="change30 > 0 ? 'up' : change30 < 0 ? 'down' : ''">
            {{ change30 > 0 ? '+' : '' }}{{ change30.toFixed(1) }} kg / 30 天
          </span>
          <span v-else class="delta muted">30 天内没有更早的记录可比</span>
        </div>
        <svg
          v-if="points.length > 1"
          class="chart"
          :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
          role="img"
          :aria-label="chartLabel"
        >
          <polyline
            :points="polyline"
            fill="none"
            stroke="var(--color-accent)"
            stroke-width="2"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
          <circle
            v-for="(point, index) in points"
            :key="point.date"
            :cx="xAt(index)"
            :cy="yAt(point.weightKg)"
            r="2.5"
            fill="var(--color-accent)"
          />
        </svg>
        <p v-else class="empty">至少两条记录才能画趋势。</p>
      </template>
      <p v-else class="empty">还没有体重记录。记下第一条后，这里会出现趋势。</p>
    </BaseCard>

    <BaseCard v-if="recent.length" class="list">
      <h2>最近记录</h2>
      <ul>
        <li v-for="item in recent" :key="item.id">
          <span class="date">{{ item.date }}</span>
          <strong>{{ item.weightKg.toFixed(1) }} kg</strong>
          <span v-if="item.bodyFatPct" class="fat">{{ item.bodyFatPct.toFixed(1) }}%</span>
          <span v-if="item.note" class="note">{{ item.note }}</span>
          <button type="button" class="remove" @click="store.removeWeighIn(item.id)">删除</button>
        </li>
      </ul>
    </BaseCard>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import { useAppStore } from '@/stores/app'
import { useToday } from '@/composables/useToday'
import { latestWeight, recentPoints, weightChange } from '@/services/bodyMetrics'

const store = useAppStore()
const { today } = useToday()
const date = ref(today.value)
const weight = ref('')
const bodyFat = ref('')
const error = ref('')

const points = computed(() => recentPoints(store.weighIns, 90))
const latest = computed(() => latestWeight(store.weighIns))
const change30 = computed(() => weightChange(store.weighIns, 30))
const recent = computed(() => store.weighIns.slice(0, 10))

const WIDTH = 320
const HEIGHT = 96
const bounds = computed(() => {
  const values = points.value.map(point => point.weightKg)
  const min = Math.min(...values)
  const max = Math.max(...values)
  return max - min < 1 ? { min: min - 0.5, max: max + 0.5 } : { min, max }
})
function xAt(index: number): number {
  return points.value.length <= 1 ? 0 : (index / (points.value.length - 1)) * WIDTH
}
function yAt(value: number): number {
  const { min, max } = bounds.value
  return HEIGHT - ((value - min) / (max - min)) * HEIGHT
}
const polyline = computed(() =>
  points.value.map((point, index) => `${xAt(index).toFixed(1)},${yAt(point.weightKg).toFixed(1)}`).join(' ')
)
const chartLabel = computed(() => {
  const first = points.value[0]
  const last = points.value[points.value.length - 1]
  return `体重趋势：${first.date} ${first.weightKg} kg 到 ${last.date} ${last.weightKg} kg`
})

function submit() {
  error.value = ''
  const value = Number(weight.value)
  if (!Number.isFinite(value) || weight.value === '') {
    error.value = '请先填体重'
    return
  }
  const fat = bodyFat.value === '' ? undefined : Number(bodyFat.value)
  const saved = store.addWeighIn({
    date: date.value || today.value,
    weightKg: value,
    bodyFatPct: fat
  })
  if (!saved) {
    error.value = '保存失败，请检查日期与数值范围'
    return
  }
  weight.value = ''
  bodyFat.value = ''
  date.value = today.value
}
</script>

<style scoped>
.body-report {
  display: grid;
  gap: var(--space-4);
}
h2 {
  margin: 0;
  font-size: 14px;
}
.sub {
  margin: 6px 0 14px;
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.6;
}
.form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: var(--space-3);
  align-items: end;
}
label {
  display: grid;
  gap: 6px;
}
label span {
  font-size: 11px;
  color: var(--color-text-muted);
}
input {
  min-height: var(--target-size);
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-card);
  color: var(--color-ink);
  font: inherit;
  font-size: 13px;
}
input:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.error {
  margin: 10px 0 0;
  color: var(--color-danger);
  font-size: 12px;
}
.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.summary {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 12px;
}
.num {
  font-family: var(--font-num);
  font-size: 44px;
  line-height: 1;
  letter-spacing: var(--tracking-display);
}
.unit {
  color: var(--color-text-muted);
  font-size: 12px;
}
.delta {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-text-muted);
}
.delta.up {
  color: var(--color-caution);
}
.delta.down {
  color: var(--color-accent);
}
.delta.muted {
  color: var(--color-text-muted);
}
.chart {
  display: block;
  width: 100%;
  height: auto;
  margin-top: 12px;
}
.empty {
  margin: 12px 0 0;
  color: var(--color-text-muted);
  font-size: 12px;
}
.list ul {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
}
.list li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-top: 1px solid var(--color-divider);
  font-size: 12px;
}
.list li:first-child {
  border-top: 0;
}
.date {
  color: var(--color-text-muted);
  min-width: 84px;
}
.fat {
  color: var(--color-text-secondary);
}
.note {
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.remove {
  margin-left: auto;
  min-height: 32px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: 11px;
}
.remove:hover {
  color: var(--color-danger);
  border-color: var(--color-danger);
}
.remove:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
</style>
