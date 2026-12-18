// 主体切换保护：画面里有人经过、教练入镜、家人走过时，单人姿态模型可能把跟踪目标切到别人。
// 用髋部位置的帧间大跳变 + 直立时的躯干尺度突变识别主体切换，触发后暂停当前动作并要求回到起始姿势。
// 纯函数接缝：不碰 DOM、不依赖 Vue，selfcheck 可直接断言。
import type { MotionFrame, MotionPoint } from '@/services/motionAnalysis'
import { trunkAngleAt } from '@/composables/poseMath'

export const SUBJECT_GUARD = {
  /** 单帧髋部跳变下限（归一化画幅高度单位） */
  minStepJump: 0.18,
  /** 相对躯干长的跳变阈值：正常深蹲/硬拉单帧位移远小于它 */
  maxStepTorsoRatio: 0.6,
  /** 直立时躯干长度相对基线的变化超过它，连续若干帧就判为主体切换（不同的人/不同距离） */
  maxScaleChangeRatio: 0.3,
  scaleConfirmFrames: 3,
  /** 只把躯干基本直立时的尺度当作基线，避免俯身/下蹲造成的投影缩短误判 */
  uprightTrunkMaxDeg: 25,
  /** 两帧间隔超过它（遮挡/离开）视为重新捕获，不比较跳变 */
  maxGapMs: 700,
  minTorso: 0.03,
  baselineWindow: 20
} as const

export interface SubjectCheck {
  switched: boolean
  reason: 'position' | 'scale' | null
}

interface Sample {
  hipX: number
  hipY: number
  torso: number
  timeMs: number
  upright: boolean
}

function visible(point: MotionPoint | null | undefined): point is MotionPoint {
  return !!point && Number.isFinite(point.x) && Number.isFinite(point.y) && point.visibility >= 0.5
}

function pairPoint(
  a: MotionPoint | null | undefined,
  b: MotionPoint | null | undefined
): { x: number; y: number } | null {
  const va = visible(a)
  const vb = visible(b)
  if (va && vb) return { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 }
  if (va) return { x: a!.x, y: a!.y }
  if (vb) return { x: b!.x, y: b!.y }
  return null
}

function read(frame: MotionFrame): Sample | null {
  const hip = pairPoint(frame.points.hip.left, frame.points.hip.right)
  const shoulder = pairPoint(frame.points.shoulder.left, frame.points.shoulder.right)
  if (!hip || !shoulder) return null
  const aspect = typeof frame.aspect === 'number' && frame.aspect > 0 ? frame.aspect : 1
  const torso = Math.hypot((hip.x - shoulder.x) * aspect, hip.y - shoulder.y)
  if (!Number.isFinite(torso) || torso < SUBJECT_GUARD.minTorso) return null
  const tilt = trunkAngleAt(shoulder, hip, aspect)
  return {
    hipX: hip.x,
    hipY: hip.y,
    torso,
    timeMs: frame.timeMs,
    upright: tilt !== null && tilt <= SUBJECT_GUARD.uprightTrunkMaxDeg
  }
}

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

export function createSubjectGuard() {
  let previous: Sample | null = null
  let uprightTorsos: number[] = []
  let scaleStreak = 0

  function reset() {
    previous = null
    uprightTorsos = []
    scaleStreak = 0
  }

  function accept(sample: Sample) {
    previous = sample
    if (sample.upright) uprightTorsos.push(sample.torso)
  }

  function push(frame: MotionFrame): SubjectCheck {
    const sample = read(frame)
    if (!sample) return { switched: false, reason: null }
    if (!previous) {
      accept(sample)
      return { switched: false, reason: null }
    }
    const dt = sample.timeMs - previous.timeMs
    if (!Number.isFinite(dt) || dt <= 0) return { switched: false, reason: null }
    if (dt > SUBJECT_GUARD.maxGapMs) {
      reset()
      accept(sample)
      return { switched: false, reason: null }
    }
    const aspect = typeof frame.aspect === 'number' && frame.aspect > 0 ? frame.aspect : 1
    const baseline = median(uprightTorsos) ?? sample.torso
    const jump = Math.hypot((sample.hipX - previous.hipX) * aspect, sample.hipY - previous.hipY)
    if (jump > Math.max(SUBJECT_GUARD.minStepJump, SUBJECT_GUARD.maxStepTorsoRatio * baseline)) {
      reset()
      accept(sample)
      return { switched: true, reason: 'position' }
    }
    const reference = median(uprightTorsos)
    if (sample.upright && reference !== null) {
      const ratio = Math.abs(sample.torso - reference) / reference
      if (ratio > SUBJECT_GUARD.maxScaleChangeRatio) {
        scaleStreak++
        if (scaleStreak >= SUBJECT_GUARD.scaleConfirmFrames) {
          reset()
          accept(sample)
          return { switched: true, reason: 'scale' }
        }
      } else {
        scaleStreak = 0
        uprightTorsos.push(sample.torso)
        if (uprightTorsos.length > SUBJECT_GUARD.baselineWindow) uprightTorsos.shift()
      }
    } else {
      scaleStreak = 0
    }
    previous = sample
    return { switched: false, reason: null }
  }

  return { push, reset }
}
