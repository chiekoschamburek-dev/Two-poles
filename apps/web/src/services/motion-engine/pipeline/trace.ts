import { prepareMotionAnalysis, precheckMotion, type MotionFrame } from '@/services/motionAnalysis'
import { ENGINE_VERSIONS, MOTION_RULES_VERSION } from '@/services/motion-engine/core/versions'
import { MOTION_TEMPLATES } from '@/services/motionTemplates'
import type { AnalysisAction, AnalysisView, MotionAnalysisResult, MotionPrecheckResult } from '@/types/domain'

type Range = NonNullable<MotionAnalysisResult['analyzedRange']>

export interface SampledMotionFrames {
  frames: MotionFrame[]
  sources: ('inference' | 'cache')[]
}

export interface MotionSequence extends SampledMotionFrames {
  fps: number
  range: Range
}

function summarizePrecheck(result: MotionPrecheckResult) {
  const { verdict, reasons, action, actionConfident, view, suggestedView, repCount, gaitCycles, holdSeconds } = result
  return { verdict, reasons, action, actionConfident, view, suggestedView, repCount, gaitCycles, holdSeconds }
}

function summarizeAnalysis(result: MotionAnalysisResult) {
  const {
    repCount,
    gaitCycles,
    runningPace,
    holdSeconds,
    elbowMeasurementSide,
    usableRatio,
    analyzedRange,
    segmentation,
    partialRepetitions,
    repValidation,
    metrics
  } = result
  return {
    repCount,
    gaitCycles,
    runningPace,
    holdSeconds,
    elbowMeasurementSide,
    usableRatio,
    analyzedRange,
    segmentation,
    partialRepetitions,
    repValidation,
    metrics,
    ...(result.gaitReplay?.singleSide ? { singleSide: result.gaitReplay.singleSide } : {}),
    reps: result.reps?.map(({ startMs, bottomMs, endMs, phases, measurementSide, quality }) => ({
      startMs,
      bottomMs,
      endMs,
      phases,
      measurementSide,
      quality
    })),
    findings: result.findings.map(({ ruleId, timeMs, measured, level, confidence }) => ({
      ruleId,
      timeMs,
      measured,
      level,
      confidence
    })),
    skippedRules: result.skippedRules
  }
}

export const motionTraceVersions = { ...ENGINE_VERSIONS, rules: MOTION_RULES_VERSION }

export interface MotionTrace {
  schemaVersion: 1
  versions: typeof motionTraceVersions
  durationMs: number
  coarse: MotionSequence
  precheck: {
    sequence: MotionSequence
    templateId?: string
    sampling?: MotionPrecheckResult['sampling']
    expected: ReturnType<typeof summarizePrecheck>
  }
  analysis?: {
    sequence: MotionSequence
    action: AnalysisAction
    view: AnalysisView
    expected: ReturnType<typeof summarizeAnalysis>
  }
}

// The browser and the replay command invoke the same pure functions on the same
// timestamps and points. Frame provenance is diagnostic and never changes a rule.
export function evaluatePrecheck(sequence: MotionSequence, templateId?: string) {
  const result = precheckMotion({ fps: sequence.fps, frames: sequence.frames, range: sequence.range, templateId })
  return { result, expected: summarizePrecheck(result) }
}

export function prepareAnalysis(sequence: MotionSequence, action: AnalysisAction, view: AnalysisView) {
  const analysis = prepareMotionAnalysis({
    fps: sequence.fps,
    frames: sequence.frames,
    range: sequence.range,
    action,
    view
  })
  return {
    segments: analysis.segments,
    complete() {
      const result = analysis.complete()
      return { result, expected: summarizeAnalysis(result) }
    }
  }
}

export function evaluateAnalysis(sequence: MotionSequence, action: AnalysisAction, view: AnalysisView) {
  return prepareAnalysis(sequence, action, view).complete()
}

const joints = ['shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle', 'heel', 'toe']
const actions = new Set<string>(MOTION_TEMPLATES.map(template => template.id))
const views = new Set<string>(['side', 'front', 'oblique'])

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function visible(value: unknown): value is number {
  return finite(value) && value >= 0 && value <= 1
}

function point(value: unknown): boolean {
  return value === null || (record(value) && finite(value.x) && finite(value.y) && visible(value.visibility))
}

function sequence(value: unknown, duration: number): value is MotionSequence {
  if (!record(value) || !finite(value.fps) || value.fps <= 0 || value.fps > 120 || !record(value.range)) return false
  const { startMs, endMs, source } = value.range
  if (
    !finite(startMs) ||
    !finite(endMs) ||
    startMs < 0 ||
    endMs <= startMs ||
    endMs > duration ||
    typeof source !== 'string'
  )
    return false
  if (
    !Array.isArray(value.frames) ||
    !Array.isArray(value.sources) ||
    !value.frames.length ||
    value.frames.length > 7200 ||
    value.frames.length !== value.sources.length
  )
    return false
  if (!value.sources.every(item => item === 'inference' || item === 'cache')) return false
  let previousTime = -1
  return value.frames.every(frame => {
    if (
      !record(frame) ||
      !finite(frame.timeMs) ||
      frame.timeMs <= previousTime ||
      frame.timeMs > duration ||
      frame.timeMs < startMs ||
      frame.timeMs > endMs ||
      !visible(frame.visibility) ||
      !record(frame.points)
    )
      return false
    if (frame.aspect !== undefined && (!finite(frame.aspect) || frame.aspect <= 0)) return false
    previousTime = frame.timeMs
    const points = frame.points
    return joints.every(joint => {
      const pair = points[joint]
      if (pair === undefined && (joint === 'elbow' || joint === 'wrist')) return true
      return record(pair) && point(pair.left) && point(pair.right)
    })
  })
}

export function parseMotionTrace(value: unknown): MotionTrace {
  if (
    !record(value) ||
    value.schemaVersion !== 1 ||
    !finite(value.durationMs) ||
    value.durationMs < 1 ||
    !record(value.versions) ||
    !Object.keys(motionTraceVersions).every(
      key => typeof (value.versions as Record<string, unknown>)[key] === 'string'
    ) ||
    !sequence(value.coarse, value.durationMs)
  ) {
    throw new Error('动作记录版本或粗扫序列无效')
  }
  const precheck = value.precheck
  if (
    !record(precheck) ||
    !sequence(precheck.sequence, value.durationMs) ||
    !record(precheck.expected) ||
    (precheck.templateId !== undefined &&
      (typeof precheck.templateId !== 'string' || !actions.has(precheck.templateId)))
  ) {
    throw new Error('动作记录的预检序列无效')
  }
  const analysis = value.analysis
  if (
    analysis !== undefined &&
    (!record(analysis) ||
      !sequence(analysis.sequence, value.durationMs) ||
      !record(analysis.expected) ||
      typeof analysis.action !== 'string' ||
      !actions.has(analysis.action) ||
      typeof analysis.view !== 'string' ||
      !views.has(analysis.view))
  ) {
    throw new Error('动作记录的正式分析序列无效')
  }
  return value as unknown as MotionTrace
}
