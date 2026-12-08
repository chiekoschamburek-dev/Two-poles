import type { MotionFrame } from '@/services/motionAnalysis'
import { templateFor } from '@/services/motionTemplates'
import { planAnalysisWindow } from './precheck'
import { recognizeAction } from '@/services/motion-engine/recognition/actions'
import { mostActiveSpan } from '@/services/motion-engine/temporal/activeWindow'
import { estimateGaitEvents } from '@/services/motion-engine/temporal/gait'
import type { MotionPrecheckResult } from '@/types/domain'

export const COARSE_FPS = 5
export const ANALYSIS_FPS = 15
export const GAIT_FPS = 30
export const RUNNING_MAX_SECONDS = 20

export function planPrecheckSampling(
  frames: MotionFrame[],
  coarseFps: number,
  durationMs: number,
  templateId?: string
) {
  const plan = planAnalysisWindow(frames, coarseFps, durationMs)
  const events = estimateGaitEvents(frames, coarseFps)
  const recognition = recognizeAction(frames, coarseFps)
  const { kneeSync, ankleLiftAmp } = recognition.features
  const gaitCandidate =
    Boolean(templateId && templateFor(templateId).kind === 'gait') ||
    (events.method === 'periodicity' && (events.periodicityR ?? 0) >= 0.3 && events.cycles >= 2) ||
    (kneeSync !== null && kneeSync <= 0.2 && (ankleLiftAmp ?? 0) >= 0.08)
  const activeGaitSpan = gaitCandidate
    ? mostActiveSpan(plan.energy, { startMs: 0, endMs: durationMs }, Math.min(durationMs, RUNNING_MAX_SECONDS * 1000))
    : null
  const range = activeGaitSpan ?? plan.range
  const fps = gaitCandidate ? GAIT_FPS : ANALYSIS_FPS
  const sampling: NonNullable<MotionPrecheckResult['sampling']> = {
    coarseFps,
    fineFps: fps,
    gaitCandidate,
    rangeSource: range.source,
    coarseGait: {
      cycles: events.cycles,
      cadence: events.cadence,
      periodSec: events.periodSec,
      method: events.method,
      periodicityR: events.periodicityR
    },
    coarseRecognition: {
      family: recognition.family,
      action: recognition.action,
      confident: recognition.confident,
      kneeSync,
      ankleLiftAmp
    }
  }
  return { range, fps, energy: plan.energy, sampling }
}
