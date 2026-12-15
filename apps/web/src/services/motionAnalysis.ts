// 视频动作分析的纯函数接缝：不碰 DOM、不依赖 Vue，selfcheck 可直接断言。
import type { NormalizedLandmark } from '@mediapipe/tasks-vision'
import type {
  AnalysisAction,
  AnalysisView,
  MotionAnalysisFinding,
  MotionAnalysisMetric,
  MotionAnalysisResult,
  MotionPrecheckResult,
  RepAnalysisRecord,
  RepMeasurement
} from '@/types/domain'
import { createRepMachine } from '@/composables/repMachine'
import type { RepInterval, RepRule } from '@/composables/repMachine'
import {
  angleAt,
  clampVisibility,
  frameVisibility,
  jointScore,
  jointVisibility,
  trunkAngleAt,
  pointInFrame,
  LANDMARK_INDEX,
  JOINT_POINTS,
  type PoseJoint,
  type PoseSide
} from '@/composables/poseMath'
import { hasPlankSupport } from '@/services/motion-engine/pose/support'
import { templateFor, repRuleForTemplate, type MotionActionTemplate } from '@/services/motionTemplates'
import { OFFLINE_TIMING, REP_MEASUREMENT_MIN_VISIBILITY } from '@/services/motionConfig'
import { rulesFor } from '@/services/motionRules'
import { consistencyRulesFor } from '@/services/motionConsistency'
import { computeKinematics, kinematicsMetrics } from '@/services/motionKinematics'
import {
  estimateView,
  projectedView,
  suggestedViewFromEstimate,
  viewToAnalysisView
} from '@/services/motion-engine/view/estimate'
import { PLANK_TRUNK_DEG } from '@/services/motion-engine/recognition/family'
import { ACTION_CONFIDENCE, recognizeAction } from '@/services/motion-engine/recognition/actions'
import {
  segmentRepsAdaptive,
  intervalHasTargetSwitch,
  type PartialRepetition
} from '@/services/motion-engine/segmentation/reps'
import { measureSquatPhases, type SquatPhaseMeasurement } from '@/services/motion-engine/segmentation/squatPhases'
import { buildMotionEvidence } from '@/services/motion-engine/evidence/evidence'
import {
  estimateGaitEvents,
  estimateSingleSideGait,
  selectGaitMeasurementSide
} from '@/services/motion-engine/temporal/gait'
import { measurableElbowPoints, selectElbowSide } from '@/services/motion-engine/features/elbow'
import { estimateRunningPace } from '@/services/motion-engine/temporal/runningPace'

export interface MotionPoint {
  x: number
  y: number
  visibility: number
}

export interface MotionFrame {
  timeMs: number
  /** 画面宽高比（width / height）；V2 视角估计需要它把归一化坐标还原成像素比例。旧序列没有该字段 */
  aspect?: number
  /** 八点核心关节的平均可见度，用于预检与低置信度判定 */
  visibility: number
  /** 这一帧有偏离人体轨迹的点。被拒绝的坐标已在 points 中留空。 */
  poseOutlier?: true
  points: {
    shoulder: { left: MotionPoint | null; right: MotionPoint | null }
    /** 上肢动作需要；旧夹具/旧序列可能没有 */
    elbow?: { left: MotionPoint | null; right: MotionPoint | null }
    wrist?: { left: MotionPoint | null; right: MotionPoint | null }
    hip: { left: MotionPoint | null; right: MotionPoint | null }
    knee: { left: MotionPoint | null; right: MotionPoint | null }
    ankle: { left: MotionPoint | null; right: MotionPoint | null }
    heel: { left: MotionPoint | null; right: MotionPoint | null }
    toe: { left: MotionPoint | null; right: MotionPoint | null }
  }
}

export interface MotionFramesInput {
  action: AnalysisAction
  fps: number
  frames: MotionFrame[]
  /** 本次分析实际覆盖的区间；V2 由活跃区间精扫给出，旧调用不传按全片处理 */
  range?: { startMs: number; endMs: number; source: string }
}

export interface MotionFrameSeries extends MotionFramesInput {
  view: AnalysisView
}

export type RepAnalysis = RepAnalysisRecord

export interface GaitAnalysis {
  footStrikes: number
  cycles: number
  cadence: number | null
  contactTimeMs: number | null
  contactTimeDiffMs: number | null
  contactKneeAngle: number | null
  contactKneeAnkleRatio: number | null
  shoulderHeightDiff: number | null
  hipHeightDiff: number | null
  trunkAngle: number | null
  verticalOscillation: number | null
  durationSec: number
  /** 左右脚交替触地且间隔合理；用于区分跑步与双脚同时起落的动作 */
  alternating: boolean
  /** 首个触地或中间帧，供关键帧与结果定位使用 */
  sampleTimeMs: number | null
}

export const MIN_FRAME_VISIBILITY = 0.5
/**
 * 视角分档：侧面 ≤0.34、正面 ≥0.40，中间留给用户选。
 * 原来的 0.28/0.42 是拍脑袋定的，用真实素材量出来：侧面硬拉到 0.320（deadlift-demo），
 * 正面深蹲可以低到 0.422（squat-front）——正好压在旧阈值线上，规范视频也会被判「无法判定」。
 * 阈值只决定「自动判定是否有把握」，真正的兜底是让用户点一下视角（view-unclear）。
 */
const SIDE_MAX_RATIO = 0.34
const FRONT_MIN_RATIO = 0.4
const FINDINGS_LIMIT = 20
const METRICS_LIMIT = 30
const REP_TIMING_MIN_COVERAGE = 0.7

function readPoint(landmarks: NormalizedLandmark[], index: number): MotionPoint | null {
  const landmark = landmarks[index]
  if (!landmark || !Number.isFinite(landmark.x) || !Number.isFinite(landmark.y)) return null
  return { x: landmark.x, y: landmark.y, visibility: clampVisibility(landmark.visibility) }
}

function midpoint(a: MotionPoint | null, b: MotionPoint | null): MotionPoint | null {
  if (!a || !b) return null
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, visibility: Math.min(a.visibility, b.visibility) }
}

export function jointMeasurementSide(frame: MotionFrame, joint: PoseJoint) {
  return sideTriple(frame, joint)?.side ?? null
}

/** 供验证夹具直接断言逐帧测量口径，与内部计数/规则用的是同一个函数。 */
export function measureJointAngle(
  frame: MotionFrame,
  joint: 'knee' | 'hip' | 'elbow'
): { angle: number | null; visibility: number } {
  const { angle, visibility } = jointAngle(frame, joint)
  return { angle, visibility }
}

export function measureTrunkAngle(
  shoulder: MotionPoint | null,
  hip: MotionPoint | null,
  aspect?: number
): number | null {
  return trunkAngle(shoulder, hip, aspect)
}

function trunkAngle(shoulder: MotionPoint | null, hip: MotionPoint | null, aspect?: number): number | null {
  const exact = trunkAngleAt(shoulder, hip, aspect)
  return exact === null ? null : Math.round(exact)
}

/**
 * 选侧口径：用顶点关节自身可见度（膝角看膝、髋角看髋），与实时侧统一。
 * 对外返回的 visibility 仍是三点最小值——那是喂状态机的口径，不改。
 */
function sideTriple(
  frame: MotionFrame,
  joint: 'knee' | 'hip' | 'elbow'
): { side: 'left' | 'right'; score: number; visibility: number } | null {
  const read = (side: 'left' | 'right') => {
    const [a, b, c] = jointPoints(frame, joint, side)
    if (!a || !b || !c) return null
    const angle = angleAt(a, b, c, frame.aspect)
    return {
      side,
      score: angle === null ? 0 : jointScore(b),
      visibility: angle === null ? 0 : jointVisibility([a, b, c])
    }
  }
  const left = read('left')
  const right = read('right')
  if (!left && !right) return null
  if (!left) return right
  if (!right) return left
  return right.score > left.score ? right : left
}

function sideJointPoint(
  frame: MotionFrame,
  joint: 'knee' | 'hip' | 'elbow'
): { point: MotionPoint; side: 'left' | 'right' } | null {
  const chosen = sideTriple(frame, joint)
  const sidePoints = frame.points[joint]
  if (!chosen || !sidePoints) return null
  const point = sidePoints[chosen.side]
  return point ? { point, side: chosen.side } : null
}

interface JointAngleReading {
  angle: number | null
  visibility: number
  inFrame: boolean
}

function jointAngle(
  frame: MotionFrame,
  joint: 'knee' | 'hip' | 'elbow',
  fixedSide?: 'left' | 'right' | null
): JointAngleReading {
  const chosen = fixedSide === undefined ? sideTriple(frame, joint) : null
  const side = chosen?.side ?? fixedSide
  if (!side) return { angle: null, visibility: 0, inFrame: false }
  const [a, b, c] = jointPoints(frame, joint, side)
  if (!a || !b || !c) return { angle: null, visibility: 0, inFrame: false }
  const angle = angleAt(a, b, c, frame.aspect)
  return {
    angle,
    visibility: angle === null ? 0 : (chosen?.visibility ?? jointVisibility([a, b, c])),
    inFrame: pointInFrame(a) && pointInFrame(b) && pointInFrame(c)
  }
}

function jointPoints(frame: MotionFrame, joint: 'knee' | 'hip' | 'elbow', side: 'left' | 'right') {
  if (joint === 'elbow') return measurableElbowPoints(frame, side) ?? ([null, null, null] as const)
  const [a, b, c] = JOINT_POINTS[joint]
  return [frame.points[a]?.[side], frame.points[b]?.[side], frame.points[c]?.[side]] as const
}

function observable(...points: (MotionPoint | null | undefined)[]): boolean {
  return points.every(point => point && point.visibility >= REP_MEASUREMENT_MIN_VISIBILITY)
}

function measuredAngle(reading: JointAngleReading | null): boolean {
  return !!reading?.inFrame && reading.visibility >= REP_MEASUREMENT_MIN_VISIBILITY
}

/** 指定侧的主关节角，用于左右对称测量。 */
function sideAngleAt(frame: MotionFrame, joint: 'knee' | 'hip' | 'elbow', side: 'left' | 'right'): number | null {
  const [a, b, c] = jointPoints(frame, joint, side)
  return a && b && c ? angleAt(a, b, c, frame.aspect) : null
}

export function extractMotionFrame(landmarks: NormalizedLandmark[], timeMs: number, aspect?: number): MotionFrame {
  const point = (joint: keyof typeof LANDMARK_INDEX, side: 'left' | 'right') =>
    readPoint(landmarks, LANDMARK_INDEX[joint][side])
  const visibility = frameVisibility(landmarks)
  return {
    timeMs,
    ...(typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0 ? { aspect } : {}),
    visibility,
    points: {
      shoulder: { left: point('shoulder', 'left'), right: point('shoulder', 'right') },
      elbow: { left: point('elbow', 'left'), right: point('elbow', 'right') },
      wrist: { left: point('wrist', 'left'), right: point('wrist', 'right') },
      hip: { left: point('hip', 'left'), right: point('hip', 'right') },
      knee: { left: point('knee', 'left'), right: point('knee', 'right') },
      ankle: { left: point('ankle', 'left'), right: point('ankle', 'right') },
      heel: { left: point('heel', 'left'), right: point('heel', 'right') },
      toe: { left: point('toe', 'left'), right: point('toe', 'right') }
    }
  }
}

/** 侧面时左右肩/髋几乎重合，正面时明显分开；用分离度/躯干高度判断。 */
export function detectView(frames: MotionFrame[]): {
  view: AnalysisView | null
  confidence: number
  /** 判不准时按中位数离哪边更近给出建议；判准了就等于 view */
  suggested: AnalysisView | null
} {
  const ratios: number[] = []
  for (const frame of frames) {
    const { shoulder, hip } = frame.points
    if (!shoulder.left || !shoulder.right || !hip.left || !hip.right) continue
    const shoulderSep = Math.abs(shoulder.left.x - shoulder.right.x)
    const hipSep = Math.abs(hip.left.x - hip.right.x)
    const torso = (Math.abs(shoulder.left.y - hip.left.y) + Math.abs(shoulder.right.y - hip.right.y)) / 2
    if (!Number.isFinite(torso) || torso < 0.05) continue
    ratios.push(Math.max(shoulderSep, hipSep) / torso)
  }
  if (ratios.length < 5) return { view: null, confidence: 0, suggested: null }
  ratios.sort((a, b) => a - b)
  const median = ratios[Math.floor(ratios.length / 2)]
  if (median <= SIDE_MAX_RATIO)
    return { view: 'side', confidence: Math.min(1, 1 - median / SIDE_MAX_RATIO), suggested: 'side' }
  if (median >= FRONT_MIN_RATIO)
    return { view: 'front', confidence: Math.min(1, (median - FRONT_MIN_RATIO) / 0.25), suggested: 'front' }
  const boundary = (SIDE_MAX_RATIO + FRONT_MIN_RATIO) / 2
  return { view: null, confidence: 0, suggested: median >= boundary ? 'front' : 'side' }
}

/** 计数区间校验结果：保留的区间 + 被丢弃区间及原因（评测/界面解释 live 计数用） */
export interface RepValidationDebug {
  fixed: number
  kept: number
  dropped: { startMs: number; endMs: number; reason: string }[]
  /** 状态机原始命中的区间（校验前） */
  fixedIntervals?: { startMs: number; endMs: number }[]
  /** 最终保留的区间（含多策略合并） */
  keptIntervals?: { startMs: number; endMs: number }[]
  /** 副信号（硬拉用膝角）状态机的原始命中数，仅供排查补漏为何没生效 */
  secondaryFixed?: number
  secondaryIntervals?: { startMs: number; endMs: number }[]
  /** 通过合并补进来的区间数 */
  mergedExtra?: number
}

function validateRepIntervals(
  frames: MotionFrame[],
  template: MotionActionTemplate,
  intervals: RepInterval[],
  identityRisk: boolean,
  jointOverride?: 'knee' | 'hip' | 'elbow',
  ruleOverride?: RepRule
): { intervals: RepInterval[]; debug: RepValidationDebug } {
  const debug: RepValidationDebug = {
    fixed: intervals.length,
    kept: 0,
    dropped: [],
    fixedIntervals: intervals.map(interval => ({ startMs: interval.startMs, endMs: interval.endMs }))
  }
  const keep = (list: RepInterval[]) => {
    debug.kept = list.length
    debug.keptIntervals = list.map(interval => ({ startMs: interval.startMs, endMs: interval.endMs }))
    return { intervals: list, debug }
  }
  const drop = (interval: RepInterval, reason: string) => {
    debug.dropped.push({ startMs: interval.startMs, endMs: interval.endMs, reason })
  }
  if (!intervals.length) return keep([])
  // 自适应分段产出的区间必须用生成它的自适应阈值校验；否则会拿固定配置的
  // neutral/bottom 去要求另一套信号，浅蹲/相扑硬拉这类真实素材会被误杀。
  const rule = ruleOverride ?? repRuleForTemplate(template)
  const segmentation = template.segmentation
  if (!rule || !segmentation) return keep(intervals)
  const joint = jointOverride ?? segmentation.joint
  const samples = frames.map(frame => ({ timeMs: frame.timeMs, angle: jointAngle(frame, joint).angle }))
  const values = samples.map(sample => sample.angle).filter((value): value is number => value !== null)
  if (values.length < 8) return keep(intervals)
  const percentile = (p: number) => {
    const sorted = [...values].sort((a, b) => a - b)
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
  }
  const p10 = percentile(0.1)
  const p90 = percentile(0.9)
  const range = p90 - p10
  if (!(range > 1)) return keep(intervals)
  const increasing = rule.bottom > rule.neutral
  const amplitudeFloor = range * 0.55
  const switchThreshold = identityRisk ? 0.6 : 1
  const kept: RepInterval[] = []
  for (const interval of intervals) {
    const inside = samples
      .filter(sample => sample.timeMs >= interval.startMs && sample.timeMs <= interval.endMs && sample.angle !== null)
      .map(sample => sample.angle as number)
    if (inside.length < 5) {
      drop(interval, '区间内有效帧不足')
      continue
    }
    const min = Math.min(...inside)
    const max = Math.max(...inside)
    if (max - min < amplitudeFloor) {
      drop(interval, `幅度不足（${(max - min).toFixed(0)}° < 全局行程 55% = ${amplitudeFloor.toFixed(0)}°）`)
      continue
    }
    if (interval.endMs - interval.startMs < OFFLINE_TIMING.minRepMs) {
      drop(interval, `时长不足（${interval.endMs - interval.startMs}ms < ${OFFLINE_TIMING.minRepMs}ms）`)
      continue
    }
    // 副信号区间（例如硬拉用膝角补漏）只校幅度/时长/换人/起始俯身；
    // 起始姿势检查依赖主信号的动作阈值，副信号不适用。
    if (!jointOverride) {
      const before = samples.filter(
        sample =>
          sample.timeMs <= interval.startMs - 100 && sample.timeMs >= interval.startMs - 1500 && sample.angle !== null
      )
      // 视频从半程开始 / 从底部开始时，开始前没有稳定的起始姿势：
      // 这种区间只能算半程，不能算完整重复。这里看"最近的起始姿势极值"，
      // 而不是窗口均值——均值会被同一次动作的下降段污染。
      if (before.length >= 3) {
        const beforeAngles = before.map(sample => sample.angle as number)
        const span = Math.abs(rule.neutral - rule.bottom)
        const startLevel = increasing ? rule.neutral + span * 0.2 : rule.neutral - span * 0.2
        const nearest = increasing ? Math.min(...beforeAngles) : Math.max(...beforeAngles)
        if (increasing ? nearest > startLevel : nearest < startLevel) {
          drop(interval, `开始前没有稳定起始姿势（最近值 ${nearest.toFixed(0)}°）`)
          continue
        }
      }
    }
    if (intervalHasTargetSwitch(frames, interval, switchThreshold)) {
      drop(interval, '疑似跟踪目标切换')
      continue
    }
    // 视频从"已经俯身/下蹲"的姿态开始时，若这段只是从底部起身，或者相对起点没有明显下放，
    // 就只是一次动作的后半程，不能算完整重复。用起始 0.3s 的躯干前倾做初判，
    // 但视频从半程下放开始、先到最低点再起身的，仍是完整往返（硬拉示范片头常见）：
    // 只要区间内相对起点有足够明显的下放（≥20° 且 ≥35% 行程），就按完整重复计。
    if (interval.startMs <= (frames[0]?.timeMs ?? 0) + 800) {
      const head = frames.slice(0, 5)
      const leans = head
        .map(frame => {
          const shoulder = frame.points.shoulder.left
          const hip = frame.points.hip.left
          if (!shoulder || !hip) return null
          return (Math.atan2(Math.abs(shoulder.x - hip.x), Math.max(0, hip.y - shoulder.y)) * 180) / Math.PI
        })
        .filter((value): value is number => value !== null)
      if (leans.length >= 3) {
        const meanLean = leans.reduce((sum, value) => sum + value, 0) / leans.length
        if (meanLean > 20) {
          const span = Math.abs(rule.neutral - rule.bottom)
          const startAngle = inside[0]
          const descent = increasing ? min - startAngle : startAngle - min
          const requiredDescent = Math.max(20, span * 0.35)
          if (descent < requiredDescent) {
            drop(interval, `视频开头已俯身（起始 ${meanLean.toFixed(0)}° > 20°），只能算半程`)
            continue
          }
        }
      }
    }
    kept.push(interval)
  }
  return keep(kept)
}

function segmentReps(
  sourceFrames: MotionFrame[],
  template: MotionActionTemplate,
  fps: number,
  identityRisk = false
): {
  intervals: RepInterval[]
  count: number
  partials: PartialRepetition[]
  segmentation: { signal: string; neutral: number; bottom: number; amplitude: number; noise: number } | null
  validation: RepValidationDebug | null
  elbowSide?: PoseSide | null
} {
  const rule = repRuleForTemplate(template)
  if (!rule || !template.segmentation)
    return { intervals: [], count: 0, partials: [], segmentation: null, validation: null }
  // 一次弯举要在同一只手上完成，固定使用全片可测帧最多的一侧，避免拼接左右臂。
  const elbowSide = template.segmentation.joint === 'elbow' ? selectElbowSide(sourceFrames) : undefined
  const frames = elbowSide
    ? sourceFrames.map(frame => ({
        ...frame,
        points: {
          ...frame.points,
          elbow: {
            left: elbowSide === 'left' ? (frame.points.elbow?.left ?? null) : null,
            right: elbowSide === 'right' ? (frame.points.elbow?.right ?? null) : null
          }
        }
      }))
    : sourceFrames
  // V2：先尝试自适应分段（主信号 + 稳健分位数），失败才回退模板固定阈值。
  // 浅蹲/个体幅度差异靠这次自适应吃下；文献质量阈值仍由规则层单独判断。
  const adaptive = segmentRepsAdaptive(frames, fps, {
    joint: template.segmentation.joint,
    pattern: template.pattern,
    minStageMs: template.segmentation.minStageMs,
    maxStageMs: template.segmentation.maxStageMs,
    identityRisk
  })
  const segmentation = adaptive.usable
    ? {
        signal: adaptive.signal,
        neutral: adaptive.neutral,
        bottom: adaptive.bottom,
        amplitude: adaptive.amplitude,
        noise: adaptive.noise
      }
    : null
  // 固定阈值状态机是保守基线：它计数正确时优先采信（真实素材上更稳）。
  // 离线视频可能从起始侧直接开始（尤其硬拉），允许首帧在起始侧时直接武装；
  // 实时跟练仍使用不带该开关的原规则。
  const fixedRule: RepRule = {
    ...rule,
    armOnFirstSample: true,
    // 弯举中途放低到起始半区不算回位，仍需接近下垂时的肘角。
    ...(template.pattern === 'curl' ? { returnBand: Math.max(2, Math.abs(rule.neutral - rule.bottom) * 0.1) } : {})
  }
  const runFixedFor = (joint: 'knee' | 'hip' | 'elbow') => {
    const machine = createRepMachine(fixedRule)
    const intervals: RepInterval[] = []
    for (const frame of frames) {
      const sample = jointAngle(frame, joint)
      const snapshot = machine.feed(sample.angle, sample.visibility, frame.timeMs)
      if (snapshot.counted && snapshot.lastRep) intervals.push(snapshot.lastRep)
    }
    return { intervals, count: machine.snapshot().count }
  }
  const fixed = runFixedFor(template.segmentation.joint)
  // 铰链类动作（硬拉）用髋角作主信号，但侧向/背向机位下髋角常被躯干遮挡，
  // 膝角反而能保住完整周期。膝角状态机只作为"补漏"输入，仍要过同一套区间校验。
  const secondary =
    template.pattern === 'hinge' && template.segmentation.joint === 'hip'
      ? runFixedFor('knee')
      : { intervals: [] as RepInterval[], count: 0 }
  const finalize = (
    intervals: RepInterval[],
    partials: PartialRepetition[],
    extraIntervals: RepInterval[] = [],
    secondary?: { count: number; intervals: RepInterval[] },
    primaryRule?: RepRule,
    mergeSecondaryAlways = false
  ) => {
    const primary = validateRepIntervals(frames, template, intervals, identityRisk, undefined, primaryRule)
    const kept = [...primary.intervals]
    let mergedExtra = 0
    const merge = (candidates: RepInterval[]) => {
      for (const interval of candidates) {
        const overlaps = kept.some(
          existing =>
            Math.min(existing.endMs, interval.endMs) - Math.max(existing.startMs, interval.startMs) >
            0.3 * Math.min(existing.endMs - existing.startMs, interval.endMs - interval.startMs)
        )
        if (!overlaps) {
          kept.push(interval)
          mergedExtra++
        }
      }
    }
    // 固定阈值状态机与自适应状态机可能各自漏掉不同的重复（机位切换/幅度差异）。
    // 固定机全部通过时才合并两套主信号；固定机自己丢过区间时只允许用副信号补漏
    // （例如相扑硬拉正面段髋角被遮挡，膝角仍能保住第二段）。
    if (primary.intervals.length === intervals.length) {
      if (extraIntervals.length) {
        merge(validateRepIntervals(frames, template, extraIntervals, identityRisk).intervals)
      }
      if (secondary?.intervals.length) {
        const jointOverride =
          template.segmentation && template.segmentation.joint === 'hip' ? ('knee' as const) : undefined
        if (jointOverride) {
          merge(validateRepIntervals(frames, template, secondary.intervals, identityRisk, jointOverride).intervals)
        }
      }
    } else if (mergeSecondaryAlways && secondary?.intervals.length) {
      const jointOverride =
        template.segmentation && template.segmentation.joint === 'hip' ? ('knee' as const) : undefined
      if (jointOverride) {
        merge(validateRepIntervals(frames, template, secondary.intervals, identityRisk, jointOverride).intervals)
      }
    }
    kept.sort((a, b) => a.startMs - b.startMs)
    const debug: RepValidationDebug = {
      ...primary.debug,
      kept: kept.length,
      keptIntervals: kept.map(interval => ({ startMs: interval.startMs, endMs: interval.endMs })),
      mergedExtra,
      ...(secondary
        ? {
            secondaryFixed: secondary.count,
            secondaryIntervals: secondary.intervals.map(interval => ({
              startMs: interval.startMs,
              endMs: interval.endMs
            }))
          }
        : {})
    }
    return { intervals: kept, count: kept.length, partials, segmentation, validation: debug, elbowSide }
  }
  if (!adaptive.usable) return finalize(fixed.intervals, [], secondary.intervals, secondary)
  const fixedValid = validateRepIntervals(frames, template, fixed.intervals, identityRisk)
  // 固定机的区间只要还有通过校验的，就保留它作为主信号；副信号（硬拉膝角）
  // 即使固定机自己丢过区间也允许补漏，避免正面段髋角被遮挡时整段第二次硬拉丢失。
  if (fixed.count > 0 && fixedValid.intervals.length > 0) {
    return finalize(fixed.intervals, adaptive.partials, adaptive.intervals, secondary, undefined, true)
  }
  // 固定阈值全被校验丢弃（或一次都没数到）：仅在"幅度足够大 + 视角稳定"时改用自适应，
  // 否则宁可保守报 0，也不把多人画面里的跟踪抖动算成动作。
  const expectedRange = Math.abs(rule.neutral - rule.bottom)
  const strongAmplitude = adaptive.amplitude >= Math.max(expectedRange * 0.35, adaptive.noise * 2)
  const adaptiveValid = validateRepIntervals(
    frames,
    template,
    adaptive.intervals,
    identityRisk,
    undefined,
    adaptive.rule
  )
  if (!identityRisk && strongAmplitude && adaptiveValid.intervals.length > fixedValid.intervals.length) {
    return finalize(adaptive.intervals, adaptive.partials, [], undefined, adaptive.rule)
  }
  return finalize(fixed.intervals, adaptive.partials, adaptive.intervals, secondary)
}

/** 实时跟练使用计数区间。离线深蹲可传入另外测得的动作阶段。 */
export function analyzeRep(
  frames: MotionFrame[],
  interval: RepInterval,
  index: number,
  fps: number,
  action: AnalysisAction,
  squat?: SquatPhaseMeasurement,
  elbowSide?: PoseSide | null
): RepAnalysis {
  const template = templateFor(action)
  // 主关节只由模板决定；未登记动作退回膝角，不再按动作名特判
  const joint: 'knee' | 'hip' | 'elbow' = template.segmentation?.joint ?? 'knee'
  const repFrames = frames.filter(frame => frame.timeMs >= interval.startMs && frame.timeMs <= interval.endMs)
  const fixedSide = squat ? squat.phases.side : elbowSide
  const samples = repFrames.map(frame => jointAngle(frame, joint, fixedSide))
  const frameStep = 1000 / Math.max(1, fps)
  const primaryCoverage = samples.filter(measuredAngle).length / Math.max(1, samples.length)
  const maxSampleGapMs = Math.max(120, 3 * frameStep)
  const hasSampleGap =
    repFrames.length < 2 ||
    repFrames[0].timeMs - interval.startMs > maxSampleGapMs ||
    interval.endMs - repFrames[repFrames.length - 1].timeMs > maxSampleGapMs ||
    repFrames.some((frame, index) => index > 0 && frame.timeMs - repFrames[index - 1].timeMs > maxSampleGapMs)
  const quality: NonNullable<RepAnalysis['quality']> = {
    primaryCoverage: Math.round(primaryCoverage * 1000) / 1000,
    hasSampleGap,
    timingObservable: false,
    withheld: [],
    notes: []
  }
  const measure = (name: RepMeasurement, value: number | null, supported: boolean): number | null => {
    if (value === null || !Number.isFinite(value)) return null
    if (supported) return value
    quality.withheld.push(name)
    return null
  }
  let bottomFrame: MotionFrame | null = null
  let bottomAngle: number | null = null
  let bottomVisible = false
  if (squat && squat.phases.bottomMs !== null) {
    bottomFrame = frames.find(frame => frame.timeMs === squat.phases.bottomMs) ?? null
    if (bottomFrame) {
      const reading = jointAngle(bottomFrame, joint, fixedSide)
      bottomAngle = reading.angle
      bottomVisible = measuredAngle(reading)
    }
  } else {
    // 深蹲底部被遮挡时 phases.bottomMs 为 null；退回逐帧扫描最接近最低角的可见帧，
    // 至少给出这一次的深度与幅度，而不是“计了数但所有测量都是空”。
    if (squat) quality.notes?.push('底部关键帧不可靠，已改用区间内最低角度的可见帧')
    for (const [i, frame] of repFrames.entries()) {
      const sample = samples[i]
      const { angle } = sample
      if (angle === null) continue
      const visible = measuredAngle(sample)
      if (bottomAngle === null || angle < bottomAngle || (angle === bottomAngle && visible && !bottomVisible)) {
        bottomAngle = angle
        bottomFrame = frame
        bottomVisible = visible
      }
    }
  }
  const endFrame = squat
    ? (frames.find(frame => frame.timeMs === squat.phases.endMs) ?? null)
    : bottomFrame && repFrames[repFrames.length - 1]
  const endKnee = endFrame ? jointAngle(endFrame, 'knee', fixedSide) : null
  const endHip = endFrame ? jointAngle(endFrame, 'hip', fixedSide) : null
  const endSide = fixedSide ?? (endFrame ? sideJointPoint(endFrame, joint)?.side : null) ?? 'left'
  const endShoulder = endFrame?.points.shoulder[endSide] ?? null
  const endHipPoint = endFrame?.points.hip[endSide] ?? null
  const endTrunk = trunkAngle(endShoulder, endHipPoint, endFrame?.aspect)
  const endKneeAngle = measure(
    'endKneeAngle',
    endKnee?.angle ?? null,
    (endKnee?.visibility ?? 0) >= REP_MEASUREMENT_MIN_VISIBILITY
  )
  const endHipAngle = measure(
    'endHipAngle',
    endHip?.angle ?? null,
    (endHip?.visibility ?? 0) >= REP_MEASUREMENT_MIN_VISIBILITY
  )
  const endTrunkAngle = measure('endTrunkAngle', endTrunk, observable(endShoulder, endHipPoint))
  const endPrimary = endFrame ? jointAngle(endFrame, joint, fixedSide) : null
  const endVisible = measuredAngle(endPrimary)
  if (!bottomFrame) {
    return {
      index,
      startMs: interval.startMs,
      endMs: interval.endMs,
      bottomMs: interval.endMs,
      bottomKneeAngle: null,
      bottomHipAngle: null,
      bottomTrunkAngle: null,
      endKneeAngle: squat ? endKneeAngle : null,
      endHipAngle: squat ? endHipAngle : null,
      endTrunkAngle: squat ? endTrunkAngle : null,
      depthOffset: null,
      leftKneeAngle: null,
      rightKneeAngle: null,
      kneeAnkleRatio: null,
      shoulderHeightDiff: null,
      hipHeightDiff: null,
      eccentricMs: null,
      bottomHoldMs: null,
      visibilityMean: null,
      primaryJoint: joint,
      bottomPrimaryAngle: null,
      endPrimaryAngle: squat && endVisible ? (endPrimary?.angle ?? null) : null,
      rangeOfMotion: null,
      bodyAlignment: null,
      leftPrimaryAngle: null,
      rightPrimaryAngle: null,
      ...(squat ? { phases: squat.phases } : {}),
      ...(elbowSide ? { measurementSide: elbowSide } : {}),
      quality
    }
  }
  const visibilityMean = repFrames.length
    ? repFrames.reduce((sum, frame) => sum + frame.visibility, 0) / repFrames.length
    : null
  const leftKnee = sideAngleAt(bottomFrame, 'knee', 'left')
  const rightKnee = sideAngleAt(bottomFrame, 'knee', 'right')
  const knee = jointAngle(bottomFrame, 'knee', fixedSide)
  const hipJoint = jointAngle(bottomFrame, 'hip', fixedSide)
  const side = fixedSide ?? sideJointPoint(bottomFrame, joint)?.side ?? 'left'
  const shoulder = bottomFrame.points.shoulder[side]
  const hipPoint = bottomFrame.points.hip[side]
  const anklePoint = bottomFrame.points.ankle[side]
  const trunk = trunkAngle(shoulder, hipPoint, bottomFrame.aspect)
  const leftPrimaryAngle = sideAngleAt(bottomFrame, joint, 'left')
  const rightPrimaryAngle = sideAngleAt(bottomFrame, joint, 'right')
  const hipMid = midpoint(bottomFrame.points.hip.left, bottomFrame.points.hip.right)
  const kneeMid = midpoint(bottomFrame.points.knee.left, bottomFrame.points.knee.right)
  const torsoAspect = bottomFrame.aspect && bottomFrame.aspect > 0 ? bottomFrame.aspect : 1
  const torsoLength =
    shoulder && hipPoint ? Math.hypot((shoulder.x - hipPoint.x) * torsoAspect, shoulder.y - hipPoint.y) : 0
  const depthOffset = hipMid && kneeMid && torsoLength > 0.05 ? (hipMid.y - kneeMid.y) / torsoLength : null
  const kneeSep =
    bottomFrame.points.knee.left && bottomFrame.points.knee.right
      ? Math.abs(bottomFrame.points.knee.left.x - bottomFrame.points.knee.right.x)
      : null
  const ankleSep =
    bottomFrame.points.ankle.left && bottomFrame.points.ankle.right
      ? Math.abs(bottomFrame.points.ankle.left.x - bottomFrame.points.ankle.right.x)
      : null
  const kneeAnkleRatio = kneeSep !== null && ankleSep !== null && ankleSep > 0.01 ? kneeSep / ankleSep : null
  const shoulderHeightDiff =
    bottomFrame.points.shoulder.left && bottomFrame.points.shoulder.right
      ? Math.abs(bottomFrame.points.shoulder.left.y - bottomFrame.points.shoulder.right.y)
      : null
  const hipHeightDiff =
    bottomFrame.points.hip.left && bottomFrame.points.hip.right
      ? Math.abs(bottomFrame.points.hip.left.y - bottomFrame.points.hip.right.y)
      : null
  const holdWindow = 10
  const holdFrames = samples.filter(
    sample =>
      sample.angle !== null && bottomAngle !== null && measuredAngle(sample) && sample.angle <= bottomAngle + holdWindow
  )
  const bottomHoldMs = squat ? squat.bottomHoldMs : holdFrames.length ? holdFrames.length * frameStep : null
  const rangeOfMotion =
    bottomAngle !== null && endPrimary?.angle != null ? Math.abs(endPrimary.angle - bottomAngle) : null
  const bodyAlignment =
    shoulder && hipPoint && anklePoint ? angleAt(shoulder, hipPoint, anklePoint, bottomFrame.aspect) : null
  const bottom = bottomFrame.points
  const measuredStartMs = squat ? squat.phases.startMs : interval.startMs
  const timingObservable =
    bottomVisible && !hasSampleGap && primaryCoverage >= REP_TIMING_MIN_COVERAGE && (!squat || squat.continuous)
  quality.timingObservable = timingObservable
  return {
    index,
    startMs: interval.startMs,
    endMs: interval.endMs,
    bottomMs: bottomFrame.timeMs,
    bottomKneeAngle: measure('bottomKneeAngle', knee.angle, knee.visibility >= REP_MEASUREMENT_MIN_VISIBILITY),
    bottomHipAngle: measure('bottomHipAngle', hipJoint.angle, hipJoint.visibility >= REP_MEASUREMENT_MIN_VISIBILITY),
    bottomTrunkAngle: measure('bottomTrunkAngle', trunk, observable(shoulder, hipPoint)),
    endKneeAngle,
    endHipAngle,
    endTrunkAngle,
    depthOffset: measure(
      'depthOffset',
      depthOffset,
      observable(shoulder, bottom.hip.left, bottom.hip.right, bottom.knee.left, bottom.knee.right)
    ),
    leftKneeAngle: measure('leftKneeAngle', leftKnee, observable(...jointPoints(bottomFrame, 'knee', 'left'))),
    rightKneeAngle: measure('rightKneeAngle', rightKnee, observable(...jointPoints(bottomFrame, 'knee', 'right'))),
    kneeAnkleRatio: measure(
      'kneeAnkleRatio',
      kneeAnkleRatio,
      observable(bottom.knee.left, bottom.knee.right, bottom.ankle.left, bottom.ankle.right)
    ),
    shoulderHeightDiff: measure(
      'shoulderHeightDiff',
      shoulderHeightDiff,
      observable(bottom.shoulder.left, bottom.shoulder.right)
    ),
    hipHeightDiff: measure('hipHeightDiff', hipHeightDiff, observable(bottom.hip.left, bottom.hip.right)),
    eccentricMs: measure(
      'eccentricMs',
      measuredStartMs === null ? null : Math.max(0, bottomFrame.timeMs - measuredStartMs),
      timingObservable
    ),
    bottomHoldMs: measure('bottomHoldMs', bottomHoldMs, timingObservable),
    visibilityMean,
    primaryJoint: joint,
    bottomPrimaryAngle: measure('bottomPrimaryAngle', bottomAngle, bottomVisible),
    endPrimaryAngle: measure('endPrimaryAngle', endPrimary?.angle ?? null, endVisible),
    rangeOfMotion: measure('rangeOfMotion', rangeOfMotion, bottomVisible && endVisible && side === endSide),
    bodyAlignment: measure('bodyAlignment', bodyAlignment, observable(shoulder, hipPoint, anklePoint)),
    leftPrimaryAngle: measure(
      'leftPrimaryAngle',
      leftPrimaryAngle,
      observable(...jointPoints(bottomFrame, joint, 'left'))
    ),
    rightPrimaryAngle: measure(
      'rightPrimaryAngle',
      rightPrimaryAngle,
      observable(...jointPoints(bottomFrame, joint, 'right'))
    ),
    ...(squat ? { phases: squat.phases } : {}),
    ...(elbowSide ? { measurementSide: elbowSide } : {}),
    quality
  }
}

function dedupeFindings(findings: MotionAnalysisFinding[]): MotionAnalysisFinding[] {
  const seen = new Set<string>()
  const out: MotionAnalysisFinding[] = []
  for (const finding of findings) {
    const key = `${finding.ruleId}|${finding.timeMs}|${finding.title}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(finding)
    if (out.length >= FINDINGS_LIMIT) break
  }
  return out
}

function capMetrics(metrics: MotionAnalysisMetric[]): MotionAnalysisMetric[] {
  const seen = new Set<string>()
  const out: MotionAnalysisMetric[] = []
  for (const metric of metrics) {
    if (seen.has(metric.id)) continue
    seen.add(metric.id)
    out.push(metric)
    if (out.length >= METRICS_LIMIT) break
  }
  return out
}

export function analyzeGait(
  frames: MotionFrame[],
  fps: number,
  gaitEstimate = estimateGaitEvents(frames, fps)
): GaitAnalysis {
  const durationSec = frames.length > 1 ? Math.max(0, (frames[frames.length - 1].timeMs - frames[0].timeMs) / 1000) : 0
  const strikeRecords = gaitEstimate.strikes
  const fixedSide = gaitEstimate.singleSide?.side
  const framesByTime = new Map(frames.map(frame => [frame.timeMs, frame]))
  const contactDurations: number[] = []
  const contactBySide: { left: number[]; right: number[] } = { left: [], right: [] }
  const contactKnees: number[] = []
  const contactRatios: number[] = []
  const shoulderDiffs: number[] = []
  const hipDiffs: number[] = []
  for (const strike of strikeRecords) {
    if (strike.contactTimeMs !== null) {
      contactDurations.push(strike.contactTimeMs)
      contactBySide[strike.side].push(strike.contactTimeMs)
    }
    const frame = framesByTime.get(strike.timeMs)
    if (!frame) continue
    const { knee: knees, ankle: ankles, shoulder: shoulders, hip: hips } = frame.points
    const { side } = strike
    const kneePoints = [hips[side], knees[side], ankles[side]]
    if (
      strike.contactTimeMs !== null &&
      kneePoints.every(
        point => point && point.visibility >= MIN_FRAME_VISIBILITY && (!fixedSide || pointInFrame(point))
      )
    ) {
      const knee = sideAngleAt(frame, 'knee', side)
      if (knee !== null) contactKnees.push(knee)
    }
    if (fixedSide) continue
    if (
      knees.left &&
      knees.right &&
      ankles.left &&
      ankles.right &&
      jointVisibility([knees.left, knees.right, ankles.left, ankles.right]) >= MIN_FRAME_VISIBILITY
    ) {
      const kneeSep = Math.abs(knees.left.x - knees.right.x)
      const ankleSep = Math.abs(ankles.left.x - ankles.right.x)
      if (ankleSep > 0.01) contactRatios.push(kneeSep / ankleSep)
    }
    if (shoulders.left && shoulders.right) shoulderDiffs.push(Math.abs(shoulders.left.y - shoulders.right.y))
    if (hips.left && hips.right) hipDiffs.push(Math.abs(hips.left.y - hips.right.y))
  }
  const footStrikes = strikeRecords.length
  const average = (values: number[]) =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
  const leftContact = average(contactBySide.left)
  const rightContact = average(contactBySide.right)
  let alternating =
    strikeRecords.length >= 4 &&
    strikeRecords.filter(strike => strike.side === 'left').length >= 2 &&
    strikeRecords.filter(strike => strike.side === 'right').length >= 2
  for (let index = 1; index < strikeRecords.length; index++) {
    const previous = strikeRecords[index - 1]
    const current = strikeRecords[index]
    if (previous.side === current.side || current.timeMs - previous.timeMs < 80) {
      alternating = false
      break
    }
  }
  const trunkValues = frames
    .map(frame => {
      const side = fixedSide ?? sideJointPoint(frame, 'knee')?.side ?? 'left'
      const shoulder = frame.points.shoulder[side]
      const hip = frame.points.hip[side]
      if (fixedSide && !observableBodyLine(shoulder, hip)) return null
      return trunkAngle(shoulder, hip, frame.aspect)
    })
    .filter((value): value is number => value !== null)
  const bilateralFrames = fixedSide ? [] : frames
  const hipYs = bilateralFrames
    .map(frame => midpoint(frame.points.hip.left, frame.points.hip.right)?.y)
    .filter((value): value is number => typeof value === 'number')
  const torsoLengths = bilateralFrames
    .map(frame => {
      const shoulder = midpoint(frame.points.shoulder.left, frame.points.shoulder.right)
      const hip = midpoint(frame.points.hip.left, frame.points.hip.right)
      return shoulder && hip ? Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y) : null
    })
    .filter((value): value is number => value !== null && value > 0.05)
  const averageTorso = average(torsoLengths)
  const hipRange = hipYs.length ? Math.max(...hipYs) - Math.min(...hipYs) : null
  // 周期数/步频/触地事件全部来自同一份 V2 估计（归一化踝抬升 + 步幅自相关）。
  return {
    footStrikes,
    cycles: gaitEstimate.cycles,
    cadence: gaitEstimate.cadence,
    contactTimeMs: average(contactDurations),
    contactTimeDiffMs: leftContact !== null && rightContact !== null ? Math.abs(leftContact - rightContact) : null,
    contactKneeAngle: average(contactKnees),
    contactKneeAnkleRatio: average(contactRatios),
    shoulderHeightDiff: average(shoulderDiffs),
    hipHeightDiff: average(hipDiffs),
    trunkAngle: average(trunkValues),
    verticalOscillation: hipRange !== null && averageTorso ? hipRange / averageTorso : null,
    durationSec,
    alternating,
    sampleTimeMs: strikeRecords[0]?.timeMs ?? frames[Math.floor(frames.length / 2)]?.timeMs ?? null
  }
}

export interface HoldAnalysis {
  durationSec: number
  usableRatio: number
  meanAlignment: number | null
  maxHipSag: number | null
  sway: number | null
  sampleTimeMs: number | null
  range?: NonNullable<MotionAnalysisResult['holdRange']>
}

export function holdMeasurementSide(frame: MotionFrame): 'left' | 'right' {
  const score = (side: 'left' | 'right') => {
    const shoulder = frame.points.shoulder[side]
    const hip = frame.points.hip[side]
    const ankle = frame.points.ankle[side]
    return shoulder && hip && ankle ? Math.min(shoulder.visibility, hip.visibility, ankle.visibility) : -1
  }
  return score('right') > score('left') ? 'right' : 'left'
}

export const HOLD_SEGMENT_THRESHOLDS = {
  /** 躯干与竖直方向夹角；站立准备约 0°，平板接近 90°。与识别层共用同一口径。 */
  minTrunkAngle: PLANK_TRUNK_DEG.minFrame,
  /** 膝盖基本伸直；屈膝准备位不算支撑 */
  minKneeAngle: 140,
  /** 肩-髋-踝不能折成锐角；允许一定程度的塌腰 */
  minAlignment: 120
} as const

/** 静态保持型动作：只测支撑段、肩-髋-踝对齐、髋部偏离与晃动，不出结论 */
export function analyzeHold(frames: MotionFrame[], fps: number): HoldAnalysis {
  const usable = frames.filter(frame => frame.visibility >= MIN_FRAME_VISIBILITY)
  const usableRatio = frames.length ? usable.length / frames.length : 0
  const frameStep = 1000 / Math.max(1, fps)
  const isHoldFrame = (frame: MotionFrame): boolean => {
    if (frame.visibility < MIN_FRAME_VISIBILITY || !hasPlankSupport(frame)) return false
    const side = holdMeasurementSide(frame)
    const shoulder = frame.points.shoulder[side]
    const hip = frame.points.hip[side]
    const ankle = frame.points.ankle[side]
    if (!shoulder || !hip || !ankle) return false
    const knee = jointAngle(frame, 'knee').angle
    const trunk = trunkAngle(shoulder, hip, frame.aspect)
    const alignment = angleAt(shoulder, hip, ankle, frame.aspect)
    return (
      knee !== null &&
      knee >= HOLD_SEGMENT_THRESHOLDS.minKneeAngle &&
      trunk !== null &&
      trunk >= HOLD_SEGMENT_THRESHOLDS.minTrunkAngle &&
      alignment !== null &&
      alignment >= HOLD_SEGMENT_THRESHOLDS.minAlignment
    )
  }

  // 站立准备/走动进入机位不算保持；取最长的一段连续支撑帧
  const runs: { start: number; end: number }[] = []
  let runStart = -1
  for (let index = 0; index < frames.length; index++) {
    if (isHoldFrame(frames[index])) {
      if (runStart < 0) runStart = index
    } else if (runStart >= 0) {
      runs.push({ start: runStart, end: index - 1 })
      runStart = -1
    }
  }
  if (runStart >= 0) runs.push({ start: runStart, end: frames.length - 1 })
  const best = runs.sort((a, b) => b.end - b.start - (a.end - a.start))[0]
  if (!best) {
    return { durationSec: 0, usableRatio, meanAlignment: null, maxHipSag: null, sway: null, sampleTimeMs: null }
  }

  const holdFrames = frames.slice(best.start, best.end + 1)
  const durationSec = Math.max(0, (holdFrames[holdFrames.length - 1].timeMs - holdFrames[0].timeMs + frameStep) / 1000)
  const alignments: number[] = []
  const sags: number[] = []
  const hipXs: number[] = []
  const torsoLengths: number[] = []
  for (const frame of holdFrames) {
    const side = holdMeasurementSide(frame)
    const shoulder = frame.points.shoulder[side]
    const hip = frame.points.hip[side]
    const ankle = frame.points.ankle[side]
    if (!shoulder || !hip || !ankle) continue
    const alignment = angleAt(shoulder, hip, ankle, frame.aspect)
    if (alignment !== null) alignments.push(alignment)
    const dx = ankle.x - shoulder.x
    const dy = ankle.y - shoulder.y
    const lineLength = Math.hypot(dx, dy)
    const torso = Math.hypot(hip.x - shoulder.x, hip.y - shoulder.y)
    if (lineLength > 0.05) {
      sags.push(Math.abs((hip.x - shoulder.x) * dy - (hip.y - shoulder.y) * dx) / lineLength)
    }
    if (torso > 0.05) torsoLengths.push(torso)
    hipXs.push(hip.x)
  }
  const mean = (values: number[]) =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
  const meanAlignment = mean(alignments)
  const maxHipSag = sags.length ? Math.max(...sags) : null
  const meanTorso = mean(torsoLengths)
  let sway: number | null = null
  if (hipXs.length > 1 && meanTorso) {
    const hipMean = mean(hipXs)!
    const variance = hipXs.reduce((sum, value) => sum + (value - hipMean) ** 2, 0) / hipXs.length
    sway = Math.sqrt(variance) / meanTorso
  }
  const sampleTimeMs = holdFrames[Math.floor(holdFrames.length / 2)].timeMs
  return {
    durationSec,
    usableRatio,
    meanAlignment,
    maxHipSag,
    sway,
    sampleTimeMs,
    range: { startMs: frames[best.start].timeMs, sampleTimeMs, endMs: frames[best.end].timeMs }
  }
}

function holdMetrics(hold: HoldAnalysis): MotionAnalysisMetric[] {
  const round2 = (value: number) => Math.round(value * 100) / 100
  return [
    { id: 'metric-hold-duration', label: '保持时长（分析区间）', value: round2(hold.durationSec), unit: '秒' },
    {
      id: 'metric-body-alignment',
      label: '肩-髋-踝平均对齐角',
      value: hold.meanAlignment === null ? '—' : Math.round(hold.meanAlignment),
      unit: '°'
    },
    {
      id: 'metric-hip-sag',
      label: '髋部偏离肩-踝连线',
      value: hold.maxHipSag === null ? '—' : round2(hold.maxHipSag),
      unit: '（归一化）'
    },
    {
      id: 'metric-sway',
      label: '髋部左右晃动',
      value: hold.sway === null ? '—' : round2(hold.sway),
      unit: '（归一化）'
    }
  ]
}

/** 关注项准入的置信分级：低于 0.45 丢弃，0.45–0.7 降为参考观察 */
export const FINDING_GRADE_THRESHOLDS = {
  official: 0.7,
  keep: 0.45
} as const

/**
 * 规则的视角/质量准入检查。
 * 不满足时不是"算一个低置信结果再贴免责标签"，而是根本不生成结论；
 * 返回的原因会进 skippedRules，界面必须显示"未评估项"。
 */
export function ruleRequirementFailure(
  rule: { requires?: { views?: AnalysisView[]; minViewReliability?: number; minPoseReliability?: number } },
  view: AnalysisView,
  viewConfidence: number,
  poseReliability: number
): string | null {
  const requirement = rule.requires
  if (!requirement) return null
  if (requirement.views && !requirement.views.includes(view)) {
    const label = (item: AnalysisView) => (item === 'side' ? '侧面' : item === 'front' ? '正面' : '斜侧')
    return `当前视角（${label(view)}）不支持该规则；需要${requirement.views.map(label).join('/')}`
  }
  if (requirement.minViewReliability !== undefined && viewConfidence < requirement.minViewReliability) {
    return `视角估计可靠性 ${Math.round(viewConfidence * 100)}% 低于 ${Math.round(requirement.minViewReliability * 100)}%，角度类结论不成立`
  }
  if (requirement.minPoseReliability !== undefined && poseReliability < requirement.minPoseReliability) {
    return `姿态可用帧 ${Math.round(poseReliability * 100)}% 低于 ${Math.round(requirement.minPoseReliability * 100)}%，测量不可靠`
  }
  return null
}

/**
 * 逐次关注项的复发门槛：单次偏离降为测量值，不当作结论。
 * 保留条件：受影响重复 ≥2 次，或占本次完整重复的一半以上。
 */
export function applyRecurrenceGate(
  findings: MotionAnalysisFinding[],
  reps: RepAnalysis[],
  metrics: MotionAnalysisMetric[]
): MotionAnalysisFinding[] {
  const totalReps = reps.length
  const perRep = new Map<string, MotionAnalysisFinding[]>()
  const rest: MotionAnalysisFinding[] = []
  for (const finding of findings) {
    if (finding.repIndex === undefined) {
      rest.push(finding)
      continue
    }
    const group = perRep.get(finding.ruleId) ?? []
    group.push(finding)
    perRep.set(finding.ruleId, group)
  }
  const admitted: MotionAnalysisFinding[] = [...rest]
  for (const [ruleId, group] of perRep) {
    const affected = new Set(group.map(finding => finding.repIndex)).size
    const keep = affected >= 2 || (totalReps > 0 && affected / totalReps >= 0.5)
    if (!keep) {
      const first = group[0]
      metrics.push({
        id: `metric-single-${ruleId.toLowerCase()}`,
        label: `${first.title}（单次偏离，仅参考）`,
        value: first.measured ?? '—',
        unit: first.unit
      })
      continue
    }
    if (group.length === 1) {
      admitted.push(group[0])
      continue
    }
    const sorted = [...group].sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
    const confidence = Math.max(...sorted.map(finding => finding.confidence ?? 0))
    admitted.push({
      ...sorted[0],
      detail:
        `${sorted.map(finding => `第 ${finding.repIndex} 次`).join('、')}出现同类偏离：` +
        sorted.map(finding => finding.detail).join('；'),
      confidence,
      level: confidence >= FINDING_GRADE_THRESHOLDS.official ? 'official' : 'reference'
    })
  }
  return admitted
}

export type MotionAnalysisSegments = Pick<
  MotionAnalysisResult,
  | 'repCount'
  | 'partialRepetitions'
  | 'repValidation'
  | 'gaitReplay'
  | 'gaitCycles'
  | 'holdRange'
  | 'holdSeconds'
  | 'elbowMeasurementSide'
> & { reps: RepAnalysisRecord[] }

function observableBodyLine(shoulder: MotionPoint | null, hip: MotionPoint | null) {
  return shoulder && hip && observable(shoulder, hip) && pointInFrame(shoulder) && pointInFrame(hip)
}

function gaitForView(frames: MotionFrame[], fps: number, view: AnalysisView) {
  const side = view === 'side' ? selectGaitMeasurementSide(frames, fps) : undefined
  return side ? estimateSingleSideGait(frames, fps, side) : estimateGaitEvents(frames, fps)
}

function segmentMotion(series: MotionFrameSeries) {
  const template = templateFor(series.action)
  const gaitEvents = template.kind === 'gait' ? gaitForView(series.frames, series.fps, series.view) : undefined
  const side = gaitEvents?.singleSide?.side
  const usable = series.frames.filter(frame =>
    side ? measuredAngle(jointAngle(frame, 'knee', side)) : frame.visibility >= MIN_FRAME_VISIBILITY
  )
  const usableRatio = series.frames.length ? usable.length / series.frames.length : 0
  const viewEstimate = estimateView(series.frames, series.fps, {
    aspect: series.frames.find(frame => frame.aspect)?.aspect
  })
  const segmented =
    template.kind === 'reps'
      ? segmentReps(series.frames, template, series.fps, viewEstimate.temporalStability < 0.35)
      : {
          intervals: [] as RepInterval[],
          count: 0,
          partials: [] as PartialRepetition[],
          segmentation: null,
          validation: null,
          elbowSide: undefined
        }
  const reps = segmented.intervals.map((interval, index) =>
    analyzeRep(
      series.frames,
      interval,
      index + 1,
      series.fps,
      series.action,
      series.action === 'squat' ? measureSquatPhases(series.frames, segmented.intervals, index, series.fps) : undefined,
      segmented.elbowSide
    )
  )
  const gait = gaitEvents ? analyzeGait(series.frames, series.fps, gaitEvents) : undefined
  const hold = template.kind === 'hold' ? analyzeHold(series.frames, series.fps) : undefined
  const segments: MotionAnalysisSegments = {
    reps,
    repCount: template.kind === 'reps' ? segmented.count : null,
    gaitCycles: gait?.cycles ?? null,
    ...(segmented.elbowSide ? { elbowMeasurementSide: segmented.elbowSide } : {}),
    ...(gaitEvents
      ? {
          gaitReplay: {
            strikes: gaitEvents.strikes,
            method: gaitEvents.method,
            periodSec: gaitEvents.periodSec,
            ...(gaitEvents.singleSide ? { singleSide: gaitEvents.singleSide } : {})
          }
        }
      : {}),
    ...(hold ? { holdSeconds: hold.durationSec, ...(hold.range ? { holdRange: hold.range } : {}) } : {}),
    ...(segmented.partials.length ? { partialRepetitions: segmented.partials } : {}),
    ...(segmented.validation ? { repValidation: segmented.validation } : {})
  }
  return { template, usableRatio, viewEstimate, segmented, gaitEvents, gait, hold, segments }
}

export function prepareMotionAnalysis(series: MotionFrameSeries) {
  const prepared = segmentMotion(series)
  return { segments: prepared.segments, complete: () => buildMotionAnalysisResult(series, prepared) }
}

export function analyzeMotion(series: MotionFrameSeries): MotionAnalysisResult {
  return buildMotionAnalysisResult(series, segmentMotion(series))
}

function buildMotionAnalysisResult(
  series: MotionFrameSeries,
  { template, usableRatio, viewEstimate, segmented, gaitEvents, gait, hold, segments }: ReturnType<typeof segmentMotion>
): MotionAnalysisResult {
  const { reps } = segments
  const fixedSide = gaitEvents?.singleSide?.side
  const kinematics = template.kinematics
    ? computeKinematics({ frames: series.frames, action: series.action, fps: series.fps, reps, fixedSide })
    : undefined
  const runningPace =
    series.action === 'running' && gaitEvents && !fixedSide
      ? estimateRunningPace(series.frames, gaitEvents.strikes, series.fps)
      : undefined
  const viewConfidence = viewEstimate.reliability
  const estimatedView = viewToAnalysisView(viewEstimate.category)
  const viewConflict = estimatedView !== null && estimatedView !== series.view && viewConfidence >= 0.6
  const context = {
    action: series.action,
    view: series.view,
    reps,
    fps: series.fps,
    gait,
    hold,
    viewConfidence,
    poseReliability: usableRatio
  }
  const findings: MotionAnalysisFinding[] = []
  const metrics: MotionAnalysisMetric[] = []
  const skippedRules: { ruleId: string; reason: string }[] = []
  // 斜侧：只保留通用/相对测量。组内一致性依赖矢状面角度，斜侧下不成立，直接不跑
  const consistencyRules = series.view === 'oblique' ? [] : consistencyRulesFor(series.action)
  for (const rule of [...rulesFor(series.action, series.view), ...consistencyRules]) {
    if (viewConflict && rule.output === 'finding') {
      skippedRules.push({ ruleId: rule.id, reason: '正式分析的视角与选定视角冲突' })
      continue
    }
    const failure = ruleRequirementFailure(rule, series.view, viewConfidence, usableRatio)
    if (failure) {
      if (rule.output === 'finding') skippedRules.push({ ruleId: rule.id, reason: failure })
      continue
    }
    const output = rule.evaluate(context)
    if (rule.output === 'finding') findings.push(...(output as MotionAnalysisFinding[]))
    else metrics.push(...(output as MotionAnalysisMetric[]))
  }
  if (gait) {
    const stepsPerSecond = gait.cadence === null ? '—' : Number((gait.cadence / 60).toFixed(2))
    metrics.push({ id: 'metric-cadence', label: '步频', value: stepsPerSecond, unit: '步/秒' })
  }
  if (kinematics) metrics.push(...kinematicsMetrics(kinematics, series.action))
  if (hold) metrics.push(...holdMetrics(hold))
  // 分析区间必须跟着结论走：V2 不再默认全片，用户要知道结论覆盖了哪几秒
  if (series.range) {
    const seconds = (ms: number) => (Math.max(0, ms) / 1000).toFixed(1)
    metrics.push({
      id: 'metric-analyzed-range',
      label: '分析区间',
      value: `${seconds(series.range.startMs)}–${seconds(series.range.endMs)}`,
      unit: '秒'
    })
  }
  // 模板没配可核验阈值时一律不出关注项：即使将来有人给该动作加了 finding 规则，
  // 也不会把测量值包装成结论（ADR-0003 的最后一道闸）
  if (!template.findingsReady) findings.length = 0
  // 置信分级：<0.45 直接丢弃，0.45–0.7 降为"参考观察"；再做逐次复发门槛
  const graded = findings.flatMap(finding => {
    const confidence = finding.confidence ?? 0.5
    if (confidence < FINDING_GRADE_THRESHOLDS.keep) return []
    return [
      {
        ...finding,
        confidence,
        level: confidence >= FINDING_GRADE_THRESHOLDS.official ? 'official' : 'reference'
      } as MotionAnalysisFinding
    ]
  })
  const admittedFindings = applyRecurrenceGate(graded, reps, metrics)
  const primaryJoint = template.segmentation?.joint ?? 'knee'
  const angles = series.frames.map(frame => {
    const knee = jointAngle(frame, 'knee', fixedSide)
    const hip = jointAngle(frame, 'hip', fixedSide)
    const elbow = jointAngle(frame, 'elbow', fixedSide ?? segmented.elbowSide)
    const side = fixedSide ?? sideJointPoint(frame, primaryJoint)?.side ?? 'left'
    const shoulder = frame.points.shoulder[side]
    const pelvis = frame.points.hip[side]
    const measured = (reading: JointAngleReading) => (!fixedSide || measuredAngle(reading) ? reading.angle : null)
    return {
      timeMs: frame.timeMs,
      visibility: frame.visibility,
      kneeAngle: measured(knee),
      hipAngle: measured(hip),
      trunkAngle:
        !fixedSide || observableBodyLine(shoulder, pelvis) ? trunkAngle(shoulder, pelvis, frame.aspect) : null,
      elbowAngle: measured(elbow)
    }
  })
  // 弯举类短片段可能只拍到半次往返：逐次统计是空的，但全程肘角范围仍是可核对测量
  if (template.segmentation?.joint === 'elbow') {
    const elbowAngles = angles.flatMap(sample => (sample.elbowAngle === null ? [] : [sample.elbowAngle]))
    if (elbowAngles.length) {
      metrics.push({
        id: 'metric-elbow-range',
        label: '全程肘角极差',
        value: Math.round(Math.max(...elbowAngles) - Math.min(...elbowAngles)),
        unit: '°'
      })
    }
  }
  const finalFindings = dedupeFindings(admittedFindings)
  const finalMetrics = capMetrics(metrics)
  const evidence = buildMotionEvidence({
    action: series.action,
    view: series.view,
    usableRatio,
    viewEstimate,
    count: template.kind === 'reps' ? segmented.count : (gait?.cycles ?? hold) ? 1 : 0,
    partialCount: segmented.partials.length,
    segmentation: segmented.segmentation,
    holdSeconds: hold?.durationSec ?? null,
    findings: finalFindings,
    metrics: finalMetrics,
    skippedRules,
    analyzedRange: series.range ?? null
  })
  return {
    findings: finalFindings,
    ...(skippedRules.length ? { skippedRules } : {}),
    metrics: finalMetrics,
    ...segments,
    ...(runningPace ? { runningPace } : {}),
    usableRatio,
    fps: series.fps,
    angles,
    evidence,
    ...(segmented.segmentation ? { segmentation: segmented.segmentation } : {}),
    ...(series.range ? { analyzedRange: series.range } : {}),
    viewEstimate: {
      category: viewEstimate.category,
      yawDeg: viewEstimate.yawDeg,
      reliability: viewEstimate.reliability,
      temporalStability: viewEstimate.temporalStability,
      observability: viewEstimate.observability
    },
    ...(kinematics ? { kinematics } : {})
  }
}

/** 动作自动判定阈值：端侧启发式，未经标注样本校准；判定结果允许用户在分析前/后改判 */
export const ACTION_CLASSIFY_THRESHOLDS = {
  /** 全程最小膝角（髋膝踝角，伸直为 180°）≤ 该值视为深蹲特征 */
  squatMaxKneeAngle: 100,
  /** 全程最大躯干前倾（相对竖直，度数）≥ 该值视为硬拉特征 */
  deadliftMinTrunkLean: 55,
  /** 跑姿判定（置信档）沿用原「动作不符」拒绝口径：交替触地次数与步频下限 */
  runMinFootStrikes: 8,
  runMinCadence: 140,
  /** 跑姿判定（存疑档）：像跑步但不够典型，按跑姿分析并降级标注，避免整段误判成力量动作 */
  runIshMinFootStrikes: 3,
  runIshMinCadence: 120
} as const

export interface ActionClassification {
  action: AnalysisAction
  /** false = 特征不明确，默认按深蹲分析并降级标注，用户可改判 */
  confident: boolean
  signals: {
    minKneeAngle: number | null
    maxTrunkLean: number | null
    gaitFootStrikes: number
    gaitCadence: number | null
  }
}

/**
 * 自动判定动作：交替足触地达标判跑姿；否则按「深蹲膝屈深、硬拉髋铰链躯干前倾大」二分。
 * 正面视角的躯干前倾在画面上投影很弱，判不出时走默认（深蹲）并标 confident=false，
 * 由用户改判兜底——不在端侧硬猜。
 */
export function classifyAction(frames: MotionFrame[], fps: number): ActionClassification {
  const gait = analyzeGait(frames, fps)
  const signals: ActionClassification['signals'] = {
    minKneeAngle: null,
    maxTrunkLean: null,
    gaitFootStrikes: gait.footStrikes,
    gaitCadence: gait.cadence
  }
  if (
    gait.alternating &&
    gait.footStrikes >= ACTION_CLASSIFY_THRESHOLDS.runMinFootStrikes &&
    gait.cadence !== null &&
    gait.cadence >= ACTION_CLASSIFY_THRESHOLDS.runMinCadence
  ) {
    return { action: 'running', confident: true, signals }
  }
  // 存疑档必须看 alternating：深蹲的踝部起伏也会被算成「触地」，但左右不交替；
  // alternating 要求 ≥4 次触地，很短的跑步片段可能判不出来——宁可按力量降级 + 用户改判，不硬猜
  if (
    gait.alternating &&
    gait.footStrikes >= ACTION_CLASSIFY_THRESHOLDS.runIshMinFootStrikes &&
    gait.cadence !== null &&
    gait.cadence >= ACTION_CLASSIFY_THRESHOLDS.runIshMinCadence
  ) {
    return { action: 'running', confident: false, signals }
  }
  for (const frame of frames) {
    if (frame.visibility < MIN_FRAME_VISIBILITY) continue
    const knee = jointAngle(frame, 'knee')
    if (knee.angle !== null && (signals.minKneeAngle === null || knee.angle < signals.minKneeAngle)) {
      signals.minKneeAngle = knee.angle
    }
    const side = sideJointPoint(frame, 'knee')?.side ?? 'left'
    const lean = trunkAngle(frame.points.shoulder[side], frame.points.hip[side], frame.aspect)
    if (lean !== null && (signals.maxTrunkLean === null || lean > signals.maxTrunkLean)) {
      signals.maxTrunkLean = lean
    }
  }
  const kneeHit = signals.minKneeAngle !== null && signals.minKneeAngle <= ACTION_CLASSIFY_THRESHOLDS.squatMaxKneeAngle
  const trunkHit =
    signals.maxTrunkLean !== null && signals.maxTrunkLean >= ACTION_CLASSIFY_THRESHOLDS.deadliftMinTrunkLean
  if (kneeHit && !trunkHit) return { action: 'squat', confident: true, signals }
  if (trunkHit && !kneeHit) return { action: 'deadlift', confident: true, signals }
  return { action: 'squat', confident: false, signals }
}

/**
 * 通用运动特征：分类器只看这些可解释的量，不直接看动作名字。
 * 新增动作时优先判断能否用这些特征区分，而不是给每个动作写一套全量分析。
 */
export interface MotionFeatures {
  durationSec: number
  usableRatio: number
  minKneeAngle: number | null
  maxKneeAngle: number | null
  meanKneeAngle: number | null
  kneeRange: number | null
  minElbowAngle: number | null
  maxElbowAngle: number | null
  elbowRange: number | null
  meanTrunkAngle: number | null
  maxTrunkAngle: number | null
  meanBodyAlignment: number | null
  /** 髋部竖直位移 / 躯干长；站立动作大，平板接近 0 */
  hipVerticalRange: number | null
  gait: GaitAnalysis
}

const meanOf = (values: number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
const rangeOf = (values: number[]) => (values.length ? Math.max(...values) - Math.min(...values) : null)

export function summarizeMotionFeatures(frames: MotionFrame[], fps: number): MotionFeatures {
  const usable = frames.filter(frame => frame.visibility >= MIN_FRAME_VISIBILITY)
  const usableRatio = frames.length ? usable.length / frames.length : 0
  const durationSec = frames.length > 1 ? Math.max(0, (frames[frames.length - 1].timeMs - frames[0].timeMs) / 1000) : 0
  const kneeAngles: number[] = []
  const elbowAngles: number[] = []
  const trunkAngles: number[] = []
  const alignments: number[] = []
  const hipYs: number[] = []
  const torsoLengths: number[] = []
  for (const frame of usable) {
    const knee = jointAngle(frame, 'knee')
    if (knee.angle !== null) kneeAngles.push(knee.angle)
    const elbow = jointAngle(frame, 'elbow')
    if (elbow.angle !== null) elbowAngles.push(elbow.angle)
    const side = sideJointPoint(frame, 'knee')?.side ?? 'left'
    const lean = trunkAngle(frame.points.shoulder[side], frame.points.hip[side], frame.aspect)
    if (lean !== null) trunkAngles.push(lean)
    const bodyS = holdMeasurementSide(frame)
    const shoulder = frame.points.shoulder[bodyS]
    const hip = frame.points.hip[bodyS]
    const ankle = frame.points.ankle[bodyS]
    if (shoulder && hip && ankle) {
      const alignment = angleAt(shoulder, hip, ankle, frame.aspect)
      if (alignment !== null) alignments.push(alignment)
    }
    const hipMid = midpoint(frame.points.hip.left, frame.points.hip.right)
    const shoulderMid = midpoint(frame.points.shoulder.left, frame.points.shoulder.right)
    if (hipMid && shoulderMid) {
      const torso = Math.hypot(hipMid.x - shoulderMid.x, hipMid.y - shoulderMid.y)
      if (torso > 0.05) {
        torsoLengths.push(torso)
        hipYs.push(hipMid.y)
      }
    }
  }
  const meanTorso = meanOf(torsoLengths)
  return {
    durationSec,
    usableRatio,
    minKneeAngle: kneeAngles.length ? Math.min(...kneeAngles) : null,
    maxKneeAngle: kneeAngles.length ? Math.max(...kneeAngles) : null,
    meanKneeAngle: meanOf(kneeAngles),
    kneeRange: rangeOf(kneeAngles),
    minElbowAngle: elbowAngles.length ? Math.min(...elbowAngles) : null,
    maxElbowAngle: elbowAngles.length ? Math.max(...elbowAngles) : null,
    elbowRange: rangeOf(elbowAngles),
    meanTrunkAngle: meanOf(trunkAngles),
    maxTrunkAngle: trunkAngles.length ? Math.max(...trunkAngles) : null,
    meanBodyAlignment: meanOf(alignments),
    hipVerticalRange: hipYs.length > 1 && meanTorso ? (Math.max(...hipYs) - Math.min(...hipYs)) / meanTorso : null,
    gait: analyzeGait(frames, fps)
  }
}

export interface TemplateClassification extends ActionClassification {
  signals: ActionClassification['signals'] & {
    kneeRange: number | null
    elbowRange: number | null
    meanTrunkAngle: number | null
    hipVerticalRange: number | null
    /** V2：一级大类与候选分差，便于排查"为什么判成这个动作" */
    family?: string
    margin?: number | null
    /** 识别原因（不含用户可读文案包装） */
    reasons?: string[]
  }
  /** 类内候选分数（调试/评测用；界面不直接展示） */
  candidates?: { action: string; family: string; score: number; margin: number | null }[]
  /** 关键识别特征快照：排查边界误判（例如 sit-to-stand vs deadlift）时看这些值 */
  recognitionFeatures?: {
    kneeRange: number | null
    hipRange: number | null
    kneeBottom: number | null
    hipKneeRomRatio: number | null
    wristBelowKneeMax: number | null
    startKnee: number | null
    endKnee: number | null
    startHipHeight: number | null
    endHipHeight: number | null
    seatedEnd: boolean
    oneWayTrip: boolean
    bottomPlateauMs: number
    hipDrop: number | null
    cycleCount: number
  }
}

/**
 * 模板级自动识别：V2 起改走"一级大类分流 + 类内软打分 + 未知拒识"，
 * 不再用"跑姿没过 → 掉进深蹲/硬拉二分 → 再被弯举覆盖"的瀑布判定。
 * 低置信时保留最可能的动作但标 confident=false，由用户改判。
 */
export function classifyTemplate(
  frames: MotionFrame[],
  fps: number,
  view?: AnalysisView | null
): TemplateClassification {
  const recognition = recognizeAction(frames, fps)
  let action = recognition.action
  if (view === 'side' && !recognition.confident && recognition.family !== 'locomotion') {
    const side = selectGaitMeasurementSide(frames, fps)
    if (side) {
      const gait = estimateSingleSideGait(frames, fps, side)
      const period = gait.periodSec
      if (period !== null && (gait.liftAmplitude ?? 0) >= 0.12) {
        const cycles = gait.singleSide?.cycles ?? []
        const consistent = cycles.filter(
          ({ startMs, endMs }) => Math.abs((endMs - startMs) / 1000 - period) <= period * 0.2
        )
        if (consistent.length >= 3) action = 120 / period >= ACTION_CONFIDENCE.runCadenceMid ? 'running' : 'walk'
      }
    }
  }
  return {
    action,
    confident: recognition.confident,
    signals: {
      minKneeAngle: recognition.signals.minKneeAngle,
      maxTrunkLean: recognition.signals.maxTrunkLean,
      gaitFootStrikes: recognition.signals.gaitFootStrikes,
      gaitCadence: recognition.signals.gaitCadence,
      kneeRange: recognition.signals.kneeRange,
      elbowRange: recognition.signals.elbowRange,
      meanTrunkAngle: recognition.signals.meanTrunkAngle,
      hipVerticalRange: recognition.signals.hipVerticalRange,
      family: recognition.family,
      margin: recognition.signals.margin,
      reasons: recognition.reasons
    },
    candidates: recognition.candidates.map(candidate => ({
      action: candidate.action,
      family: candidate.family,
      score: candidate.score,
      margin: candidate.margin
    })),
    recognitionFeatures: {
      kneeRange: recognition.features.kneeRange,
      hipRange: recognition.features.hipRange,
      kneeBottom: recognition.features.kneeBottom,
      hipKneeRomRatio: recognition.features.hipKneeRomRatio,
      wristBelowKneeMax: recognition.features.wristBelowKneeMax,
      startKnee: recognition.features.startKnee,
      endKnee: recognition.features.endKnee,
      startHipHeight: recognition.features.startHipHeight,
      endHipHeight: recognition.features.endHipHeight,
      seatedEnd: recognition.features.seatedEnd,
      oneWayTrip: recognition.features.oneWayTrip,
      bottomPlateauMs: recognition.features.bottomPlateauMs,
      hipDrop: recognition.features.hipDrop,
      cycleCount: recognition.features.cycleCount
    }
  }
}

export function precheckMotion(input: {
  fps: number
  frames: MotionFrame[]
  templateId?: string
  /** 预检覆盖区间；不传时按传入帧的首尾时间推断 */
  range?: { startMs: number; endMs: number; source: string }
  /** 画面宽高比；不传时用帧上携带的 aspect */
  aspect?: number
}): MotionPrecheckResult {
  const analyzedRange = input.range ?? {
    startMs: input.frames[0]?.timeMs ?? 0,
    endMs: input.frames[input.frames.length - 1]?.timeMs ?? 0,
    source: 'whole-clip'
  }
  const viewEstimate = estimateView(input.frames, input.fps, {
    aspect: input.aspect ?? input.frames.find(frame => frame.aspect)?.aspect
  })
  const selected = input.templateId ? templateFor(input.templateId) : undefined
  const knownView = viewToAnalysisView(viewEstimate.category)
  const potentialSide =
    (knownView === null || knownView === 'side') && (!selected || selected.kind === 'gait')
      ? selectGaitMeasurementSide(input.frames, input.fps)
      : undefined
  const profileFallback =
    !knownView &&
    potentialSide &&
    input.frames.length >= 8 &&
    input.frames.filter(frame => projectedView(frame, potentialSide) === 'side').length >= input.frames.length * 0.75
  const classification = selected
    ? { action: selected.id, confident: true }
    : classifyTemplate(input.frames, input.fps, profileFallback ? 'side' : knownView)
  const template = templateFor(classification.action)
  const estimatedView = knownView ?? (profileFallback && template.kind === 'gait' ? 'side' : null)
  const viewLabelText = (view: AnalysisView) => (view === 'side' ? '侧面' : view === 'front' ? '正面' : '斜侧')
  const viewEstimateSummary = {
    category: viewEstimate.category,
    yawDeg: viewEstimate.yawDeg,
    reliability: viewEstimate.reliability,
    temporalStability: viewEstimate.temporalStability,
    observability: viewEstimate.observability
  }
  /**
   * 视角判不准或模板不支持该视角时的统一返回形状：不直接拒绝，把视角交给用户选。
   * 三条分支（判不出视角 / hold 模板 / 自动识别到单视角模板）都走这里，
   * 免得字段各拼一份、漏一个就少一个 null。
   */
  const viewUnclear = (args: {
    reasons: string[]
    suggestedView?: AnalysisView | null
    action: AnalysisAction
    actionConfident: boolean
  }): MotionPrecheckResult => ({
    verdict: 'view-unclear',
    reasons: args.reasons,
    view: null,
    suggestedView: args.suggestedView ?? null,
    repCount: null,
    gaitCycles: null,
    holdSeconds: null,
    action: args.action,
    actionConfident: args.actionConfident,
    analyzedRange,
    viewEstimate: viewEstimateSummary
  })
  const visibleSide = estimatedView === 'side' && template.kind === 'gait' ? potentialSide : undefined
  const usable = input.frames.filter(
    frame =>
      frame.visibility >= MIN_FRAME_VISIBILITY || (visibleSide && measuredAngle(jointAngle(frame, 'knee', visibleSide)))
  )
  if (!input.frames.length || !usable.length) {
    return {
      verdict: 'rejected',
      reasons: ['没有检测到人体：请确认全身入镜、光线充足后重试'],
      view: null,
      repCount: null,
      gaitCycles: null,
      holdSeconds: null,
      action: selected?.id ?? null,
      actionConfident: !!selected,
      analyzedRange
    }
  }
  const reasons: string[] = []
  let degraded = false
  const usableRatio = usable.length / input.frames.length
  if (usableRatio < 0.4) {
    degraded = true
    reasons.push(`关键点可见度偏低（可用帧 ${Math.round(usableRatio * 100)}%），结果置信度低`)
  }
  if (!estimatedView) {
    // 人体和动作都在，只是机位判不准：不再一刀切拒绝，把视角交给用户点一下。
    // 选完按降级结果走，规则仍按所选视角执行，结果页会明确标注低置信度。
    const suggested =
      suggestedViewFromEstimate(viewEstimate) ?? (selected && selected.views.length ? selected.views[0] : null)
    return viewUnclear({
      reasons: [...reasons, '无法自动判定拍摄视角：请确认这段视频的拍摄方向（侧面/正面/斜侧），选完按低置信度分析'],
      suggestedView: suggested as AnalysisView | null,
      action: classification.action,
      actionConfident: classification.confident
    })
  }
  const viewResult = { view: estimatedView, confidence: viewEstimate.reliability, suggested: estimatedView }
  if (viewEstimate.reliability < 0.6) {
    degraded = true
    reasons.push(`视角判定可靠性偏低（${Math.round(viewEstimate.reliability * 100)}%），角度类结论会只作参考`)
  }
  if (!template.views.includes(viewResult.view)) {
    const supported = template.views.map(view => viewLabelText(view)).join(' / ')
    const source = selected ? `「${template.label}」` : `自动识别为「${template.label}」`
    // 平板/静态保持的身体接近水平，detectView 用竖直躯干高度做分母会把侧拍误判成正面；
    // 这类动作不直接拒绝，交给用户确认实际机位（只提供模板支持的视角）。
    if (template.kind === 'hold') {
      return viewUnclear({
        reasons: [
          ...reasons,
          `${source} 需要${supported}视角；自动判断为${viewLabelText(viewResult.view)}，请确认实际机位`
        ],
        suggestedView: template.views[0] ?? 'side',
        action: template.id,
        actionConfident: classification.confident
      })
    }
    if (selected) {
      return {
        verdict: 'rejected',
        reasons: [`「${template.label}」只支持${supported}视角：请按支持的机位重拍`],
        view: viewResult.view,
        repCount: null,
        gaitCycles: null,
        holdSeconds: null,
        action: template.id,
        actionConfident: true,
        analyzedRange
      }
    }
    // 自动识别猜到了只支持单一视角的模板时，不按不支持的机位直接分析，
    // 也不直接拒绝：交给用户确认支持的视角。
    return viewUnclear({
      reasons: [
        ...reasons,
        `${source} 只支持${supported}视角；自动判断为${viewLabelText(viewResult.view)}，请确认实际机位`
      ],
      suggestedView: template.views[0] ?? 'side',
      action: template.id,
      actionConfident: classification.confident
    })
  }
  let repCount: number | null = null
  let repValidation: RepValidationDebug | null = null
  let gaitCycles: number | null = null
  let holdSeconds: number | null = null
  if (template.kind === 'gait') {
    const gait = analyzeGait(input.frames, input.fps, gaitForView(input.frames, input.fps, viewResult.view))
    gaitCycles = gait.cycles
    // V2：帧数/周期不足是"这段素材能支撑什么分析"的问题，不是视频采集质量问题。
    // 不能因为周期为 0 就整段拒诊——基础测量与节律仍可交付，只是不出步态结论。
    if (gait.cycles === 0) {
      degraded = true
      reasons.push('没有识别到连续步态周期：结果只保留命中项与基础测量，步态节律类结论不出')
    } else if (gait.cycles < 5) {
      degraded = true
      reasons.push(`步态周期不足（识别到 ${gait.cycles} 个，至少 5 个），结果置信度低`)
    }
    if (!classification.confident) {
      degraded = true
      reasons.push('已检测到步态，请确认视频中是跑步还是步行')
    }
  } else if (template.kind === 'hold') {
    const hold = analyzeHold(input.frames, input.fps)
    holdSeconds = Math.round(hold.durationSec * 10) / 10
    if (hold.durationSec < 3) {
      degraded = true
      reasons.push('静态保持区间不足 3 秒：请拍摄完整的支撑过程后重试')
    }
  } else {
    const repSegmentation = segmentReps(input.frames, template, input.fps, viewEstimate.temporalStability < 0.35)
    repCount = repSegmentation.count
    repValidation = repSegmentation.validation
    if (repCount === 0) {
      degraded = true
      reasons.push('未识别到完整重复动作：请完整拍摄至少 1 次动作后重试')
    }
    if (!classification.confident) {
      degraded = true
      // 文案必须用实际模板名：自动识别可能预选的是弯举/平板候选，不是深蹲
      reasons.push(`动作特征不明确：已按「${template.label}」预检，请在分析前选择实际动作`)
    }
  }
  return {
    verdict: degraded ? 'degraded' : 'ok',
    reasons,
    view: viewResult.view,
    repCount,
    gaitCycles,
    holdSeconds,
    action: template.id,
    actionConfident: classification.confident,
    analyzedRange,
    ...(repValidation ? { repValidation } : {}),
    viewEstimate: viewEstimateSummary,
    classificationDebug: {
      action: classification.action,
      confident: classification.confident,
      candidates: (classification as TemplateClassification).candidates ?? [],
      recognitionFeatures: (classification as TemplateClassification).recognitionFeatures
    }
  }
}
