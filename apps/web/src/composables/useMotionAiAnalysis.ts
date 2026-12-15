// AI 动作分析运行状态：默认开启；把测量数据与关键帧截图发给模型，失败时保留错误并允许重试。
// 设置是模块级共享的：在设置页关闭后，下一次分析立即不再上传截图。
import { onUnmounted, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { callLlmChat, canUseLlm, extractJson } from '@/services/llm'
import type { LlmConfig } from '@/services/llm'
import {
  MOTION_AI_TIMEOUT_MS,
  buildMotionAiMessages,
  loadMotionAiSettings,
  saveMotionAiSettings,
  validateMotionAiResult,
  type MotionAiFrameInput,
  type MotionAiSettings
} from '@/services/motionAiAnalysis'
import type { MotionAiAnalysis, MotionAnalysisResult } from '@/types/domain'

export type MotionAiStatus = 'idle' | 'running' | 'done' | 'error' | 'disabled' | 'unavailable'

const settings = ref<MotionAiSettings>(loadMotionAiSettings())

/** 设置页与结果页共用同一份开关状态 */
export function useMotionAiSettings() {
  function setEnabled(enabled: boolean) {
    settings.value = { enabled }
    saveMotionAiSettings(settings.value)
  }
  return { settings, setEnabled }
}

/** 模型不支持图片输入时优先给出可操作的提示，而不是原始上游错误 */
export function friendlyMotionAiError(error: string): string {
  if (/image|vision|multimodal|image_url|not support.*image|unsupported.*image/i.test(error)) {
    return '当前模型可能不支持图片输入，请在设置中换用支持图片的模型后重试。'
  }
  return error
}

export function useMotionAiAnalysis() {
  const store = useAppStore()
  const result = ref<MotionAiAnalysis | null>(null)
  const status = ref<MotionAiStatus>('idle')
  const error = ref('')
  let abort: AbortController | null = null
  let runSeq = 0

  function reset() {
    runSeq++
    abort?.abort()
    abort = null
    result.value = null
    status.value = 'idle'
    error.value = ''
  }

  function dispose() {
    abort?.abort()
    abort = null
  }

  async function run(input: {
    actionLabel: string
    viewLabel: string
    actionConfirmed: boolean
    action: string
    analysis: MotionAnalysisResult
    lowConfidenceReasons?: string[]
    frames: MotionAiFrameInput[]
  }): Promise<MotionAiAnalysis | null> {
    const seq = ++runSeq
    abort?.abort()
    abort = null
    result.value = null
    error.value = ''
    if (!settings.value.enabled) {
      status.value = 'disabled'
      return null
    }
    if (!canUseLlm(store.llmConfig, store.llmDefault)) {
      status.value = 'unavailable'
      return null
    }
    status.value = 'running'
    const controller = new AbortController()
    abort = controller
    const timer = setTimeout(() => controller.abort(), MOTION_AI_TIMEOUT_MS)
    try {
      const request = buildMotionAiMessages({
        actionLabel: input.actionLabel,
        viewLabel: input.viewLabel,
        actionConfirmed: input.actionConfirmed,
        action: input.action,
        result: input.analysis,
        lowConfidenceReasons: input.lowConfidenceReasons,
        frames: input.frames
      })
      const config: LlmConfig = store.llmConfig
      const res = await callLlmChat(
        config,
        [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user }
        ],
        { temperature: 0.3, signal: controller.signal }
      )
      if (seq !== runSeq) return null
      if (res.error) {
        error.value = friendlyMotionAiError(res.error)
        status.value = 'error'
        return null
      }
      const parsed = validateMotionAiResult(extractJson(res.text), res.model || config.model)
      if (!parsed) {
        error.value = 'AI 返回的内容格式无法识别，请重试。'
        status.value = 'error'
        return null
      }
      result.value = parsed
      status.value = 'done'
      return parsed
    } catch (cause) {
      if (seq !== runSeq) return null
      const aborted = cause instanceof Error && cause.name === 'AbortError'
      error.value = aborted
        ? 'AI 分析超时，请重试或在设置中换用更快的模型。'
        : `AI 分析失败：${cause instanceof Error ? cause.message : String(cause)}`
      status.value = 'error'
      return null
    } finally {
      clearTimeout(timer)
      if (seq === runSeq) abort = null
    }
  }

  onUnmounted(dispose)

  return { result, status, error, run, reset, dispose }
}
