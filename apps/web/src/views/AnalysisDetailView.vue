<template>
  <div class="page">
    <template v-if="record">
      <header class="detail-bar">
        <div class="bar-copy">
          <button type="button" class="back" @click="goBack">← 返回</button>
          <div class="title-row">
            <span class="detail-seal" aria-hidden="true">析</span>
            <h1>{{ record.exerciseName }} · {{ viewLabel(record.view) }}视角</h1>
          </div>
          <p>{{ record.date }}</p>
        </div>
        <StatusBadge :variant="record.status === 'low-confidence' ? 'warning' : 'success'">
          {{ record.status === 'low-confidence' ? '低置信度结果' : '分析完成' }}
        </StatusBadge>
      </header>

      <BaseCard class="panel result-summary">
        <span class="eyebrow">分析结果</span>
        <h2>{{ record.exerciseName }}</h2>
        <div class="result-count">
          <b>{{ countDisplay.number }}</b>
          <span v-if="countDisplay.unit">{{ countDisplay.unit }}</span>
        </div>
        <p class="result-count-label">{{ countDisplay.label }}</p>
      </BaseCard>

      <BaseCard v-if="record.status === 'low-confidence'" class="panel warn-panel">
        <strong>低置信度结果</strong>
        <ul class="warn-list">
          <li v-for="reason in record.lowConfidenceReasons" :key="reason">{{ reason }}</li>
        </ul>
      </BaseCard>

      <BaseCard class="panel ai-analysis">
        <div class="ai-head">
          <div>
            <span class="eyebrow">AI 动作分析</span>
            <h2>这段动作说明了什么</h2>
          </div>
          <label class="ai-switch">
            <input
              type="checkbox"
              :checked="aiEnabled"
              @change="toggleAiEnabled(($event.target as HTMLInputElement).checked)"
            />
            <span>开启 AI 分析</span>
          </label>
        </div>
        <p class="ai-note">
          AI 分析基于本次的测量数据（角度、节奏、规则关注项）生成，不包含截图与视频；截图只在刚分析完的当次结果页可用。
        </p>

        <template v-if="!aiEnabled && !aiResult">
          <p class="muted">AI 分析已关闭。开启后会对这条历史记录重新生成分析。</p>
        </template>
        <template v-else-if="aiStatus === 'unavailable'">
          <p class="muted">还没有可用的模型，暂时无法生成 AI 分析。可在「设置 → 模型接入」配置后重试。</p>
        </template>
        <template v-else-if="aiStatus === 'running'">
          <p class="ai-running" role="status">正在结合测量数据生成分析…</p>
        </template>
        <template v-else-if="aiStatus === 'error'">
          <p class="ai-error" role="alert">{{ aiError }}</p>
          <div class="actions">
            <BaseButton size="sm" @click="runAiAnalysis">重试 AI 分析</BaseButton>
          </div>
        </template>
        <template v-else-if="!aiResult">
          <p class="muted">这条历史记录还没有 AI 分析。</p>
          <div class="actions">
            <BaseButton size="sm" @click="runAiAnalysis">生成 AI 分析</BaseButton>
          </div>
        </template>
        <template v-else-if="aiResult">
          <p class="ai-summary">{{ aiResult.summary }}</p>
          <article v-for="(item, index) in aiResult.observations" :key="index" class="ai-observation">
            <h3>{{ item.title }}</h3>
            <p>{{ item.detail }}</p>
            <small v-if="item.basis">依据：{{ item.basis }}</small>
          </article>
          <div v-if="aiResult.suggestions.length" class="ai-suggestions">
            <h3>下一步建议</h3>
            <ul>
              <li v-for="(item, index) in aiResult.suggestions" :key="index">{{ item }}</li>
            </ul>
          </div>
          <p v-if="aiResult.limitations" class="muted">{{ aiResult.limitations }}</p>
          <p class="disclaimer">AI 分析基于姿态测量数据，仅供复盘参考，不构成诊断或训练处方。</p>
          <div class="actions">
            <BaseButton size="sm" variant="ghost" @click="runAiAnalysis">重新分析</BaseButton>
          </div>
        </template>
      </BaseCard>

      <BaseCard class="panel">
        <h2>关联训练记录</h2>
        <template v-if="linkedSession">
          <p class="muted">{{ linkedSession.date }} · {{ linkedSession.exerciseName }}</p>
          <div class="actions">
            <BaseButton variant="ghost" size="sm" @click="unlink">取消关联</BaseButton>
          </div>
        </template>
        <template v-else>
          <p v-if="record.sessionId" class="muted">关联的训练记录已不存在，可以重新选择。</p>
          <div class="link-row">
            <label>
              <span>日期</span>
              <input v-model="linkDate" type="date" />
            </label>
            <label class="grow">
              <span>训练记录</span>
              <select v-model="selectedSessionId">
                <option value="">不关联</option>
                <option v-for="session in sessionsForDate" :key="session.id" :value="session.id">
                  {{ session.exerciseName }}{{ session.rpe !== null ? ` · RPE ${session.rpe}` : '' }}
                </option>
              </select>
            </label>
            <BaseButton size="sm" variant="secondary" @click="saveLink">保存关联</BaseButton>
          </div>
          <p v-if="!sessionsForDate.length" class="muted small">这一天没有训练记录，可换一个日期。</p>
        </template>
      </BaseCard>

      <div class="actions">
        <BaseButton variant="danger" @click="remove">删除这条记录</BaseButton>
      </div>
    </template>

    <BaseCard v-else class="panel">
      <h2>分析记录不存在</h2>
      <p class="muted">这条记录可能已被删除，或只在其他设备上保存。</p>
      <div class="actions">
        <BaseButton variant="secondary" @click="goBack">返回上一页</BaseButton>
      </div>
    </BaseCard>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import StatusBadge from '@/components/common/StatusBadge.vue'
import { useAppBack } from '@/composables/useAppBack'
import { useMotionAiAnalysis, useMotionAiSettings } from '@/composables/useMotionAiAnalysis'
import { useAppStore } from '@/stores/app'
import { templateFor } from '@/services/motionTemplates'
import type { AnalysisView, MotionAnalysis, MotionAnalysisResult } from '@/types/domain'

const route = useRoute()
const router = useRouter()
/** 详情页：有来路回分析页上一次的位置，直接打开时回分析页 */
const goBack = useAppBack('/analysis')
const store = useAppStore()
const ai = useMotionAiAnalysis()
const { settings: aiSettings, setEnabled: setAiEnabled } = useMotionAiSettings()
const aiEnabled = computed(() => aiSettings.value.enabled)
const aiStatus = ai.status
const aiError = ai.error
const aiResult = computed(() => ai.result.value ?? record.value?.aiAnalysis ?? null)

const record = computed(() => store.analyses.find(item => item.id === route.params.id) ?? null)
const linkDate = ref('')
const selectedSessionId = ref('')
const sessionsForDate = computed(() => store.sessions.filter(session => session.date === linkDate.value))
const linkedSession = computed(() => {
  const id = record.value?.sessionId
  if (!id) return null
  return store.sessions.find(session => session.id === id || session.clientId === id || session.serverId === id) ?? null
})

function viewLabel(view: AnalysisView): string {
  return view === 'side' ? '侧面' : view === 'oblique' ? '斜侧' : '正面'
}

const countDisplay = computed(() => {
  const current = record.value
  if (!current) return { number: '—', unit: '', label: '' }
  const template = templateFor(current.action)
  if (template.kind === 'gait') {
    return { number: current.gaitCycles ?? '—', unit: '个周期', label: `${current.exerciseName}步态周期` }
  }
  if (template.kind === 'hold') {
    const hold = current.metrics.find(metric => metric.id === 'metric-hold-duration')
    return { number: hold?.value ?? '—', unit: '秒', label: `${current.exerciseName}保持时长` }
  }
  return { number: current.repCount ?? '—', unit: '次', label: `${current.exerciseName}完整重复` }
})

/** 历史记录没有保存逐帧序列与逐次摘要，AI 分析用记录里已有的测量值与关注项 */
function analysisResultFromRecord(current: MotionAnalysis): MotionAnalysisResult {
  return {
    findings: current.findings,
    metrics: current.metrics,
    repCount: current.repCount,
    gaitCycles: current.gaitCycles,
    usableRatio: current.usableRatio ?? 1,
    fps: 15,
    ...(current.analyzedRange ? { analyzedRange: current.analyzedRange } : {}),
    ...(current.skippedRules?.length ? { skippedRules: current.skippedRules } : {})
  }
}

async function runAiAnalysis() {
  const current = record.value
  if (!current) return
  const output = await ai.run({
    actionLabel: current.exerciseName,
    viewLabel: viewLabel(current.view),
    actionConfirmed: true,
    action: current.action,
    analysis: analysisResultFromRecord(current),
    lowConfidenceReasons: current.lowConfidenceReasons,
    frames: []
  })
  if (output) store.setAnalysisAiAnalysis(current.id, output)
}

async function toggleAiEnabled(enabled: boolean) {
  setAiEnabled(enabled)
  if (enabled && record.value && !aiResult.value && aiStatus.value !== 'running') await runAiAnalysis()
}

function remove() {
  const current = record.value
  if (!current) return
  if (!window.confirm('删除后这条分析记录会移除，确定删除？')) return
  store.removeAnalysis(current.id)
  router.push('/analysis')
}

function saveLink() {
  const current = record.value
  if (!current) return
  store.linkAnalysisToSession(current.id, selectedSessionId.value || undefined)
}

function unlink() {
  const current = record.value
  if (!current) return
  store.linkAnalysisToSession(current.id, undefined)
}

watch(
  record,
  current => {
    if (current) {
      linkDate.value = current.date
      selectedSessionId.value = current.sessionId ?? ''
    }
    ai.reset()
  },
  { immediate: true }
)
</script>

<style scoped>
.page {
  max-width: var(--page-max-width);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.detail-bar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 0 12px;
  border-bottom: 1px solid var(--color-divider);
}
.title-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 8px;
}
.detail-seal {
  width: 36px;
  height: 36px;
  flex: none;
  display: grid;
  place-items: center;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-sm);
  background: radial-gradient(120% 120% at 20% 0%, var(--color-wash-movement), transparent 68%), var(--color-card);
  color: var(--pole-movement-strong);
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
}
.bar-copy h1 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 34px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
}
.bar-copy p {
  margin: 5px 0 0;
  color: var(--color-text-muted);
  font-size: 12px;
}
.back {
  font-family: inherit;
  font-size: 12px;
  color: var(--color-accent);
  background: none;
  border: 0;
  padding: 4px 0;
  cursor: pointer;
}
.panel {
  padding: 18px;
}
.panel h2 {
  margin: 4px 0 10px;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
}
.muted {
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.7;
}
.small {
  font-size: 11px;
}
.eyebrow {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
}
.result-count {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 6px;
}
.result-count b {
  font-family: var(--font-num);
  font-size: 44px;
  line-height: 1;
  letter-spacing: var(--tracking-display);
}
.result-count span {
  font-size: 14px;
  color: var(--color-text-secondary);
}
.result-count-label {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--color-text-muted);
}
.warn-panel {
  border-left: 3px solid var(--color-caution);
}
.warn-panel strong {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
}
.warn-list {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.7;
}
.ai-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.ai-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--color-text-secondary);
  white-space: nowrap;
  cursor: pointer;
}
.ai-note {
  margin: 4px 0 12px;
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.6;
}
.ai-summary {
  font-size: 14px;
  line-height: 1.7;
  color: var(--color-ink);
  margin: 0 0 12px;
}
.ai-observation {
  padding: 12px 0;
  border-top: 1px dashed var(--color-divider);
}
.ai-observation h3 {
  font-size: 14px;
  margin: 0 0 4px;
}
.ai-observation p {
  margin: 0 0 4px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--color-text-secondary);
}
.ai-observation small {
  font-size: 11px;
  color: var(--color-text-muted);
}
.ai-suggestions {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--color-divider);
}
.ai-suggestions h3 {
  font-size: 13px;
  margin: 0 0 6px;
}
.ai-suggestions ul {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.8;
  color: var(--color-text-secondary);
}
.ai-running,
.ai-error {
  font-size: 13px;
  margin: 8px 0;
}
.ai-error {
  color: var(--color-danger);
}
.disclaimer {
  margin: 12px 0 0;
  font-size: 11px;
  color: var(--color-text-muted);
  line-height: 1.6;
}
.actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 10px;
}
.link-row {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  flex-wrap: wrap;
}
.link-row label {
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: var(--color-text-muted);
}
.link-row input,
.link-row select {
  padding: 7px 9px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  font-size: 13px;
  font-family: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
}
.link-row .grow {
  flex: 1;
  min-width: 160px;
}
@media (max-width: 767px) {
  .detail-bar {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
