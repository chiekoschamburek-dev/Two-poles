import { ref, shallowRef } from 'vue'
import type { MotionAnalysisSegments, MotionFrame } from '@/services/motionAnalysis'
import type { AnalysisView } from '@/types/domain'

const stageIds = ['read', 'coarse', 'window', 'fine', 'recognize', 'measure', 'segment', 'report', 'capture'] as const
type StageId = (typeof stageIds)[number]
export type MotionScanStage = 'coarse' | 'fine' | 'measure'

export interface MotionScanPass {
  id: MotionScanStage
  fps: number
  range: { startMs: number; endMs: number }
  action?: string
  view?: AnalysisView
  detail?: string
}

export interface MotionProcessStage {
  id: StageId
  status: 'active' | 'done' | 'stopped'
  detail?: string
  scan?: { pass: MotionScanPass; done: number; total: number; reused: number; rejected: number }
}

export interface MotionProcessSample {
  id: MotionScanStage
  timeMs: number
  src: string
  action?: string
  frame: MotionFrame | null
  reused?: boolean
}

export interface MotionProcessReport {
  usableRatio: number
  metricCount: number
  findingCount: number
  skippedCount: number
}

const PREVIEW_INTERVAL_MS = 160
const PREVIEWS_PER_PASS = 4

export function useMotionAnalysisProcess() {
  const stages = ref<MotionProcessStage[]>([])
  const samples = shallowRef<MotionProcessSample[]>([])
  const segments = shallowRef<MotionAnalysisSegments | null>(null)
  const report = shallowRef<MotionProcessReport | null>(null)
  let thumbnail: HTMLCanvasElement | null = null
  let lastPreviewAt = -Infinity
  let reusableSamples = new Map<number, MotionProcessSample>()

  function start(id: StageId, detail?: string) {
    const index = stageIds.indexOf(id)
    stages.value = stages.value.filter(stage => stageIds.indexOf(stage.id) < index)
    stages.value.push({ id, status: 'active', detail })
    samples.value = samples.value.filter(sample => stageIds.indexOf(sample.id) < index)
    if (index <= stageIds.indexOf('segment')) segments.value = null
    if (index <= stageIds.indexOf('report')) report.value = null
    lastPreviewAt = -Infinity
  }

  function finish(detail?: string) {
    const current = stages.value[stages.value.length - 1]
    if (!current || current.status !== 'active') return
    current.status = 'done'
    if (detail !== undefined) current.detail = detail
  }

  function stop() {
    const current = stages.value[stages.value.length - 1]
    if (current?.status === 'active') current.status = 'stopped'
  }

  function startScan(pass: MotionScanPass, total: number) {
    reusableSamples = new Map()
    if (pass.id === 'measure') {
      for (const sample of samples.value) {
        if (sample.id !== 'coarse' && sample.frame) reusableSamples.set(sample.timeMs, sample)
      }
    }
    start(pass.id, pass.detail)
    stages.value[stages.value.length - 1].scan = { pass, total, done: 0, reused: 0, rejected: 0 }
  }

  function advance(done: number, reused: number, rejected: number) {
    const scan = stages.value[stages.value.length - 1]?.scan
    if (scan) Object.assign(scan, { done, reused, rejected })
  }

  function shouldPreview() {
    return performance.now() - lastPreviewAt >= PREVIEW_INTERVAL_MS
  }

  function append(pass: MotionScanPass, sample: MotionProcessSample) {
    // Keep a frame from each part of the scan so earlier stages stay inspectable.
    const { startMs, endMs } = pass.range
    const span = Math.max(1, endMs - startMs)
    const slot = (timeMs: number) =>
      Math.min(PREVIEWS_PER_PASS - 1, Math.floor((PREVIEWS_PER_PASS * (timeMs - startMs)) / span))
    const currentSlot = slot(sample.timeMs)
    const retained = samples.value.filter(
      candidate => candidate.id !== sample.id || slot(candidate.timeMs) !== currentSlot
    )
    samples.value = [...retained, sample]
    lastPreviewAt = performance.now()
  }

  function extracted(pass: MotionScanPass, timeMs: number, input: OffscreenCanvas | HTMLCanvasElement) {
    try {
      // Copy the exact input before transferToImageBitmap consumes the drawing buffer.
      thumbnail ??= document.createElement('canvas')
      const scale = Math.min(1, 384 / Math.max(input.width, input.height))
      thumbnail.width = Math.max(1, Math.round(input.width * scale))
      thumbnail.height = Math.max(1, Math.round(input.height * scale))
      const context = thumbnail.getContext('2d')
      if (!context) return
      context.drawImage(input, 0, 0, thumbnail.width, thumbnail.height)
      append(pass, {
        id: pass.id,
        action: pass.action,
        timeMs,
        src: thumbnail.toDataURL('image/jpeg', 0.78),
        frame: null
      })
    } catch {
      // A preview failure must leave decoding and inference usable.
    }
  }

  function measured(pass: MotionScanPass, frame: MotionFrame) {
    const latest = samples.value[samples.value.length - 1]
    if (latest?.id !== pass.id || latest.timeMs !== frame.timeMs) return
    samples.value = [...samples.value.slice(0, -1), { ...latest, frame }]
  }

  function reuse(pass: MotionScanPass, frame: MotionFrame) {
    const existing = reusableSamples.get(frame.timeMs)
    if (existing) append(pass, { ...existing, id: pass.id, action: pass.action, frame, reused: true })
  }

  function reset() {
    stages.value = []
    samples.value = []
    segments.value = null
    report.value = null
    thumbnail = null
    reusableSamples.clear()
  }

  function snapshot() {
    return { stages: stages.value, samples: samples.value, segments: segments.value, report: report.value }
  }

  function restore(previous: ReturnType<typeof snapshot>) {
    stages.value = previous.stages
    samples.value = previous.samples
    segments.value = previous.segments
    report.value = previous.report
  }

  return {
    stages,
    samples,
    segments,
    report,
    start,
    finish,
    stop,
    startScan,
    advance,
    shouldPreview,
    extracted,
    measured,
    reuse,
    reset,
    snapshot,
    restore
  }
}
