<template>
  <BaseCard class="ai-card">
    <div class="ai-heading">
      <h2>AI 动作解读</h2>
      <BaseButton variant="secondary" :disabled="loading" @click="generate">
        {{ interpretation ? '重新生成' : '生成分析建议' }}
      </BaseButton>
    </div>
    <p v-if="!interpretation" class="ai-note">生成时仅向 AI 服务发送测量摘要。</p>
    <p class="ai-status" :class="{ 'visually-hidden': !loading }" role="status">{{ status }}</p>
    <p v-if="error" class="ai-error" role="alert">{{ error }}</p>

    <template v-if="interpretation">
      <p class="ai-summary">{{ interpretation.summary }}</p>
      <h3>下次可以这样做</h3>
      <ul class="ai-suggestions">
        <li v-for="(suggestion, index) in interpretation.suggestions" :key="index">{{ suggestion }}</li>
      </ul>
    </template>
  </BaseCard>
</template>

<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import type { MotionAnalysisResult } from '@/types/domain'

const props = defineProps<{
  result: MotionAnalysisResult
  action: string
  view: string
  supportsFindings: boolean
  lowConfidence: boolean
  limitations: string[]
}>()

interface Interpretation {
  summary: string
  suggestions: string[]
}

const interpretation = ref<Interpretation | null>(null)
const loading = ref(false)
const status = ref('')
const error = ref('')
let pending: AbortController | null = null

function reset() {
  pending?.abort()
  pending = null
  interpretation.value = null
  loading.value = false
  status.value = ''
  error.value = ''
}

watch(() => [props.result, props.action, props.view], reset)
onUnmounted(reset)

async function generate() {
  if (loading.value) return
  const current = new AbortController()
  pending = current
  loading.value = true
  status.value = '正在生成动作解读……'
  error.value = ''
  const { result } = props
  const evidence = {
    action: props.action,
    view: props.view,
    mode: props.supportsFindings && props.view !== '斜侧' ? 'with-rules' : 'measurement-only',
    lowConfidence: props.lowConfidence,
    repetitions: result.repCount,
    gaitCycles: result.gaitCycles,
    holdSeconds: result.holdSeconds,
    metrics: result.metrics.filter(metric => metric.value !== '—').slice(0, 16)
      .map(({ label, value, unit }) => ({ label, value, unit })),
    findings: result.findings.slice(0, 8).map(({ level, title, detail }) => ({ level, title, detail })),
    limitations: [
      ...props.limitations,
      ...(result.skippedRules ?? []).map(item => item.reason)
    ].slice(0, 8)
  }
  try {
    const response = await fetch('/api/motion/interpret', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: current.signal,
      body: JSON.stringify(evidence)
    })
    const data = await response.json().catch(() => null)
    if (current.signal.aborted) return
    if (!response.ok) {
      error.value = typeof data?.error === 'string' ? data.error : 'AI 解读服务暂不可用，请稍后重试。'
      return
    }
    if (typeof data?.summary !== 'string' || !Array.isArray(data.suggestions)
        || !data.suggestions.length || !data.suggestions.every((item: unknown) => typeof item === 'string')) {
      error.value = 'AI 返回的解读格式不完整，请重试。'
      return
    }
    interpretation.value = { summary: data.summary, suggestions: data.suggestions }
    status.value = '动作解读已生成。'
  } catch {
    if (!current.signal.aborted) error.value = '无法连接 AI 解读服务，请稍后重试。'
  } finally {
    if (pending === current) {
      pending = null
      loading.value = false
      if (error.value) status.value = ''
    }
  }
}
</script>

<style scoped>
.ai-card { display: grid; gap: 10px; }
.ai-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 14px; }
.ai-heading h2 { font-size: 1.15rem; }
.ai-note, .ai-status, .ai-error, .ai-summary { margin: 0; overflow-wrap: anywhere; }
.ai-note, .ai-status { color: var(--color-text-secondary); font-size: .875rem; }
.ai-error { color: var(--color-danger); font-size: .875rem; }
.ai-card h3 { font-size: 1rem; }
.ai-suggestions { display: grid; gap: 5px; padding-inline-start: 1.25rem; list-style: disc; overflow-wrap: anywhere; }
</style>
