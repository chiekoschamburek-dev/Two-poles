// 实时计次与视频分析的纯逻辑回归。
import { readFileSync } from 'node:fs'
import { evaluateAnalysis, evaluatePrecheck, motionTraceVersions, parseMotionTrace, type MotionTrace } from '@/services/motion-engine/pipeline/trace'
import { resolve } from 'node:path'
import { useRepCounter } from '@/composables/useRepCounter'
import { createLiveJointTracker } from '@/composables/liveJointTracker'
import { createRepMachine } from '@/composables/repMachine'
import { configForName, repRuleFor } from '@/services/motionConfig'
import { consistencyRulesFor, findingConfidence } from '@/services/motionConsistency'
import { eventsFromFrames, createFrameBuffer, thresholdsFor, zoneFor } from '@/services/motionEvents'
import { MOTION_RULES_VERSION } from '@/services/motionRules'
import type { RepMachineSnapshot } from '@/composables/repMachine'
import { analyzeMotion, analyzeGait, analyzeHold, classifyAction, classifyTemplate, summarizeMotionFeatures, detectView, precheckMotion, extractMotionFrame, analyzeRep, measureJointAngle, ruleRequirementFailure, applyRecurrenceGate, type MotionFrame, type MotionFrameSeries, type RepAnalysis } from '@/services/motionAnalysis'
import { POSE_DETECT_TIMEOUT_MS, POSE_FIRST_DETECT_TIMEOUT_MS, POSE_INIT_TIMEOUT_MS, POSE_INPUT_MAX_WIDTH, PoseTimeoutError, isPoseTimeoutError, poseInputSize } from '@/services/analysisRuntime'
import { rulesFor } from '@/services/motionRules'
import { MOTION_TEMPLATES, findingsTemplates, motionTemplateProblems, repRuleForTemplate, templateFor, visibleTemplates } from '@/services/motionTemplates'
import { angleAt, angleAtExact, trunkAngleAt, computeMetrics, nextTimestamp } from '@/composables/poseMath'
import { computeKinematics, savitzkyGolay, kinematicsMetrics, isKinematicsMetric, MOTION_KINEMATICS_VERSION, KINEMATICS_CONFIG } from '@/services/motionKinematics'
import { estimateRunningPace } from '@/services/motion-engine/temporal/runningPace'
import { analyzeRunningArms } from '@/services/motion-engine/temporal/runningArms'
import { measureSquatPhases } from '@/services/motion-engine/segmentation/squatPhases'
import { measurementAt, replayFrameAt, replayRange, repetitionRange, type ReplayMeasurement } from '@/services/motion-engine/evidence/measurementReplay'
import { motionComparison } from '@/services/motion-engine/evidence/motionComparison'
import { interpretMotion } from '@/services/motion-engine/evidence/motionInterpretation'
import { createPoseTrackFilter } from '@/services/motion-engine/pose/track'
import { buildMotionFeatureSeries, assessPoseQuality, findPeaks, pearson, laggedAlternation, detectActiveWindows, sliceFeatureSeries, planAnalysisWindow, coarseGridTimes, fineGridTimes, estimateView, estimateGaitEvents, recognizeAction, extractRecognitionFeatures, decideFamily } from '@/services/motion-engine'
import type { MotionAnalysisFinding, MotionAnalysisMetric, MotionKinematicsSample, ExercisePhase } from '@/types/domain'

let failed = 0
let passed = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { passed++; console.log(`  ok  ${name}`) }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`) }
}

console.log('\n跑步相对速度')
{
  const fps = 30
  const strikes = Array.from({ length: 8 }, (_, i) => ({
    side: i % 2 ? 'right' as const : 'left' as const,
    timeMs: i * 400,
    contactTimeMs: 134,
    support: { startMs: i * 400, endMs: i * 400 + 134 }
  }))
  const viewFrames = (view: 'side' | 'front', options: { follows?: boolean; reverse?: boolean; steady?: boolean } = {}) =>
    strikes.flatMap((strike, index) => Array.from({ length: 5 }, (_, i): MotionFrame => {
      const offsetMs = Math.round(i * 1000 / fps)
      const timeMs = strike.timeMs + offsetMs
      const drift = options.follows ? Math.sin(timeMs / 325) * 0.13 : 0
      const speed = index < 4 || options.steady ? 0.4 : 0.6
      const hipX = 0.51 + drift + offsetMs / 1000 * speed
      const footX = 0.53 + drift
      const point = (x: number, y: number) => ({ x: options.reverse ? 1 - x : x, y, visibility: 0.98 })
      const pair = (x: number, y: number, width: number) => ({ left: point(x - width, y), right: point(x + width, y) })
      const width = view === 'side' ? 0.005 : 0.10
      return { timeMs, aspect: 16 / 9, visibility: 0.98, points: {
        hip: pair(hipX, 0.55, width),
        shoulder: pair(hipX, 0.35, width),
        knee: pair(hipX, 0.69, width),
        ankle: pair(footX, 0.84, 0),
        heel: { left: null, right: null },
        toe: { left: null, right: null }
      } }
    }))
  const rates = [viewFrames('side'), viewFrames('side', { follows: true }), viewFrames('side', { reverse: true })]
    .map(frames => estimateRunningPace(frames, strikes, fps))
  ok('侧拍根据支撑脚测到 50% 的变化，共同的画面平移和反向跑保留同样结果',
    rates.every(rate => rate.status === 'measured' && rate.changePercent === 50), JSON.stringify(rates))
  ok('分段速度用连续左右脚落地，各段可定位且正常腾空不标成缺测',
    rates.every(rate => {
      const [first, second] = rate.intervalGroups?.[0] ?? []
      return first?.speedIndex === 100 && first.stepCount === 4 && first.startMs === 0 && first.sampleTimeMs === 0
        && second?.speedIndex === 150 && second.stepCount === 4 && second.sampleTimeMs === 1600
        && first.endMs === second.startMs && second.endMs === 2934
    }), JSON.stringify(rates[0].intervalGroups))
  const steady = estimateRunningPace(viewFrames('side', { steady: true }), strikes, fps)
  ok('匀速跑各段保持在基准附近', steady.status === 'measured' && steady.changePercent === 0
    && steady.intervalGroups?.[0]?.every(interval => interval.speedIndex === 100))
  const frontal = estimateRunningPace(viewFrames('front'), strikes, fps)
  ok('前后机位没有可靠的水平速度变化', frontal.status === 'unavailable' && frontal.reason === 'view')
  const hidden = viewFrames('side').map(frame => frame.timeMs >= 1200 && frame.timeMs <= 1334
    ? { ...frame, points: { ...frame.points, ankle: { left: null, right: null } } } : frame)
  const interrupted = estimateRunningPace(hidden, strikes, fps)
  const [beforeGap, afterGap] = interrupted.intervalGroups ?? []
  ok('遮挡两边保留各自的速度区间，中间缺测且重新设基准',
    interrupted.status === 'unavailable' && interrupted.intervalGroups?.length === 2
    && beforeGap[0]?.endMs === 934 && afterGap[0]?.startMs === 1600
    && afterGap.every(interval => interval.speedIndex === 100), JSON.stringify(interrupted))
  const short = estimateRunningPace(viewFrames('side'), strikes.slice(0, 4), fps)
  ok('四步可估计两个短区间，无需等到有足够步数计算前后总览',
    short.status === 'unavailable' && short.intervalGroups?.[0]?.length === 2
    && short.intervalGroups[0].every(interval => interval.stepCount === 2))
  const odd = estimateRunningPace(viewFrames('side'), strikes.slice(0, 7), fps)
  const tail = odd.intervalGroups?.[0]?.at(-1)
  ok('奇数步时使用最后一次有证据的落地，且两脚都参与估计',
    tail?.stepCount === 3 && tail.endMs === 2534 && tail.speedIndex === 150)
  ok('没有成对落地证据或不是侧拍时保留速度缺测',
    !frontal.intervalGroups?.length
    && !estimateRunningPace(viewFrames('side'), strikes.slice(0, 1), fps).intervalGroups?.length
    && !estimateRunningPace(viewFrames('side'), strikes.map(({ support, ...strike }) => strike), fps).intervalGroups?.length)
}

console.log('\n跑步摆臂测量')
{
  const point = (x: number, y: number, visibility = 0.98) => ({ x, y, visibility })
  const strikes = Array.from({ length: 7 }, (_, index) => ({
    side: index % 2 ? 'right' as const : 'left' as const, timeMs: index * 400, contactTimeMs: null
  }))
  function runningArmFrame(timeMs: number, view: 'side' | 'front' | 'back', occludeRight = false): MotionFrame {
    const span = view === 'side' ? 0.012 : view === 'front' ? 0.18 : -0.18
    const left = 0.5 + span
    const right = 0.5 - span
    const swing = Math.sin(2 * Math.PI * timeMs / 800)
    const leftAngle = swing * 0.65
    const rightAngle = -swing * 0.4
    const leftElbow = point(left + Math.sin(leftAngle) * 0.16, 0.3 + Math.cos(leftAngle) * 0.16)
    const rightElbow = point(right + Math.sin(rightAngle) * 0.16, 0.3 + Math.cos(rightAngle) * 0.16, occludeRight ? 0.1 : 0.98)
    const crossed = timeMs % 800 >= 160 && timeMs % 800 <= 320
    return { timeMs, aspect: 1, visibility: 0.95, points: {
      shoulder: { left: point(left, 0.3), right: point(right, 0.3) },
      hip: { left: point(left, 0.65), right: point(right, 0.65) },
      elbow: { left: leftElbow, right: rightElbow },
      wrist: { left: view === 'side' ? point(leftElbow.x + 0.04, leftElbow.y + 0.08) : point(crossed ? 0.43 : 0.65, 0.5),
        right: view === 'side' ? point(rightElbow.x + 0.04, rightElbow.y + 0.08) : point(0.32, 0.5) },
      knee: { left: point(left, 0.75), right: point(right, 0.75) },
      ankle: { left: point(left, 0.85), right: point(right, 0.85) },
      heel: { left: point(left, 0.89), right: point(right, 0.89) },
      toe: { left: point(left + 0.04, 0.9), right: point(right + 0.04, 0.9) }
    } }
  }
  const armFrames = Array.from({ length: 61 }, (_, index) => {
    const time = index * 40
    return runningArmFrame(time, time < 800 || time > 2000 ? 'side' : 'front')
  })
  const [side, front, transition] = analyzeRunningArms(armFrames, strikes)
  ok('侧面周期测前后摆幅、肘角、左右差异和关键帧', side?.view === 'side'
    && (side.left?.forwardDeg ?? 0) > 25 && (side.left?.backwardDeg ?? 0) > 25
    && side.left?.elbowDeg != null && (side.differenceDeg ?? 0) > 15 && side.left.keyframesMs.length === 2)
  ok('正面周期以肩宽归一化，持续跨中线只计一次', front?.view === 'front'
    && front.left?.events === 1 && front.right?.events === 0 && (front.left.peakShoulderWidths ?? 0) > 0.15)
  ok('一周期内从正面切到侧面时暂停测量', transition?.view === 'skipped' && transition.reason === 'view')
  const backFrames = Array.from({ length: 21 }, (_, index) => runningArmFrame(index * 40, 'back'))
  ok('背向镜头时不给跨中线次数', analyzeRunningArms(backFrames, strikes.slice(0, 3))[0]?.view === 'skipped')
  const occludedArms = Array.from({ length: 21 }, (_, index) => runningArmFrame(index * 40, 'side', true))
  const [occluded] = analyzeRunningArms(occludedArms, strikes.slice(0, 3))
  ok('单臂遮挡时只保留可测一侧', occluded?.view === 'side' && occluded.left !== null && occluded.right === null && occluded.differenceDeg === null)
  const [gapped] = analyzeRunningArms(armFrames.filter(frame => frame.timeMs <= 240 || frame.timeMs >= 440), strikes.slice(0, 3))
  ok('长采样缺口中不测摆臂周期', gapped?.view === 'skipped' && gapped.reason === 'gap')
}

console.log('\n5. F05 计数状态机')
const c = useRepCounter({ neutral: 170, bottom: 55, hysteresis: 8, minStageMs: 100, minRepMs: 700, maxStageMs: 6000, minVisibility: 0.5 })
let t = 0
/** 按约 11 fps 喂帧：一个阶段 8 帧（约 0.7 s），符合一次动作的真实节奏 */
const stage = (angle: number | null, frames = 8, vis = 0.95) => {
  let res = { phase: 'idle' as ExercisePhase, counted: false, gate: null as string | null }
  for (let i = 0; i < frames; i++) { t += 90; res = c.feed(angle, vis, t) }
  return res
}
stage(172); stage(170)                     // 起始位稳定
stage(50); stage(48)                       // 弯举到顶并停留
stage(170); stage(172)                     // 回到起始 → 计一次
ok('一个完整行程计一次', c.count.value === 1, String(c.count.value))
for (const mirrored of [false, true]) {
  const lift = (angle: number) => mirrored ? 180 - angle : angle
  const cycle = createRepMachine({
    neutral: lift(170), bottom: lift(60), hysteresis: 8, minStageMs: 120,
    minRepMs: 500, maxStageMs: 8000, minVisibility: 0.5, returnBand: 10, armOnFirstSample: true
  })
  let timeMs = 0
  const hold = (angle: number) => {
    for (let i = 0; i < 6; i++) cycle.feed(lift(angle), 0.95, timeMs += 67)
  }
  hold(170)
  hold(65)
  hold(132)
  const premature = cycle.snapshot().count
  hold(63)
  hold(169)
  ok('未回位就再次屈伸不会拆成两次，' + (mirrored ? '朝增大方向' : '朝减小方向'),
    premature === 0 && cycle.snapshot().count === 1)
}
stage(50); stage(170)
ok('第二个完整行程计两次', c.count.value === 2, String(c.count.value))
const occ = useRepCounter({ neutral: 170, bottom: 55, hysteresis: 8, minStageMs: 100, minRepMs: 700, maxStageMs: 6000, minVisibility: 0.5 })
let t2 = 0
const occFeed = (angle: number | null, vis: number, frames = 8) => {
  for (let i = 0; i < frames; i++) { t2 += 90; occ.feed(angle, vis, t2) }
}
occFeed(170, 0.95)
occFeed(50, 0.95)
occFeed(170, 0.2)                          // 回程全程被遮挡
occFeed(50, 0.2)
occFeed(170, 0.95)
ok('遮挡期间不累计次数', occ.count.value === 0 && occ.phase.value === 'ready' && occ.gate.value === null, `count=${occ.count.value} phase=${occ.phase.value}`)

const fast = useRepCounter({ neutral: 170, bottom: 55, hysteresis: 8, minStageMs: 100, minRepMs: 700, maxStageMs: 6000, minVisibility: 0.5 })
let t3 = 0
const fastFeed = (angle: number, frames: number, ms: number) => {
  for (let i = 0; i < frames; i++) { t3 += ms; fast.feed(angle, 0.95, t3) }
}
fastFeed(170, 5, 80)
fastFeed(50, 3, 80)                        // 到顶并确认
fastFeed(170, 2, 60)                       // 回程总时长 330ms < minRepMs
ok('抖动行程不计入', fast.count.value === 0, String(fast.count.value))
ok('阈值可被机位校准改写', typeof c.calibrate === 'function' && c.lowThreshold.value < 170)

console.log('\n8. 姿态几何与帧时间戳（F05 端侧推理）')
type Lm = { x: number; y: number; z: number; visibility?: number }
const body = (over: Record<number, Partial<Lm>> = {}): Lm[] =>
  Array.from({ length: 33 }, (_, i) => ({ x: 0, y: 0, z: 0, visibility: 0.9, ...(over[i] ?? {}) }))
const straight = body({ 23: { x: 0.5, y: 0.2 }, 25: { x: 0.5, y: 0.5 }, 27: { x: 0.5, y: 0.8 } })
const bent = body({ 23: { x: 0.5, y: 0.2 }, 25: { x: 0.5, y: 0.5 }, 27: { x: 0.8, y: 0.5 } })
const elbowRight = body({ 11: { x: 0.3, y: 0.2 }, 13: { x: 0.3, y: 0.5 }, 15: { x: 0.6, y: 0.5 } })
ok('腿伸直时膝角 180°', computeMetrics(straight).kneeAngle === 180, String(computeMetrics(straight).kneeAngle))
ok('屈膝成直角时膝角 90°', computeMetrics(bent).kneeAngle === 90, String(computeMetrics(bent).kneeAngle))
ok('前臂水平时肘角 90°', computeMetrics(elbowRight).elbowAngle === 90)
// 关键点 x/y 分别按宽/高归一化，算角前必须按画幅还原尺度；否则同一像素几何换画幅会差 ~30°。
const pixelA = { x: 0.8, y: 0.5 }
const pixelV = { x: 0.5, y: 0.5 }
const pixelB = { x: 0.26, y: 0.82 }
const portraitA = { x: 1.0333333, y: 0.5 }
const portraitB = { x: 0.0733333, y: 0.68 }
const expectedAngle = 143.13010235415598
ok('横屏按画幅还原后关节角正确',
  Math.abs((angleAtExact(pixelA, pixelV, pixelB, 16 / 9) ?? 0) - expectedAngle) < 0.01,
  String(angleAtExact(pixelA, pixelV, pixelB, 16 / 9)))
ok('竖屏按画幅还原后关节角正确',
  Math.abs((angleAtExact(portraitA, pixelV, portraitB, 9 / 16) ?? 0) - expectedAngle) < 0.01,
  String(angleAtExact(portraitA, pixelV, portraitB, 9 / 16)))
ok('忽略画幅会让横竖屏角度相差 20° 以上',
  Math.abs((angleAtExact(pixelA, pixelV, pixelB) ?? 0) - (angleAtExact(portraitA, pixelV, portraitB) ?? 0)) > 20)
ok('关键点不足 28 个时不出角度', computeMetrics(body({}).slice(0, 27)).kneeAngle === null)
// 帧级可见度口径已统一到离线侧：8 个双侧核心点均值、缺失按 0。
// 旧实现取 6 个左侧点且缺失默认 1（乐观），同一个 0.5 门槛在两条路径上含义不同。
// 这是刻意修正：喂状态机的是三点最小值，不是帧级均值，所以计数不受影响（下面有断言守住）。
const dimCore = body(Object.fromEntries([11, 12, 23, 24, 25, 26, 27, 28].map(i => [i, { visibility: 0.4 }])))
ok('帧级可见度取 8 个双侧核心点均值', Math.abs(computeMetrics(dimCore).visibility - 0.4) < 1e-9, String(computeMetrics(dimCore).visibility))
ok('帧级可见度不超过 1', computeMetrics(body({})).visibility <= 1)
const missingCore = body({})
missingCore[24] = { x: 0.5, y: 0.2, visibility: 0 }
ok('缺失核心点按 0 计而不是按 1', computeMetrics(missingCore).visibility < computeMetrics(body({})).visibility)
ok('实时与离线帧级可见度口径一致', Math.abs(computeMetrics(dimCore).visibility - extractMotionFrame(dimCore, 0).visibility) < 1e-9)
// 口径修正不得改变计数：状态机吃的是构成角三点最小值
const dimJoint = body({
  23: { x: 0.5, y: 0.2, visibility: 0.4 },
  25: { x: 0.5, y: 0.5, visibility: 0.4 },
  27: { x: 0.8, y: 0.5, visibility: 0.4 }
})
ok('关节可见度仍取三点最小值（计数口径未变）', Math.abs(computeMetrics(dimJoint).kneeVisibility - 0.4) < 1e-9)
// 选侧口径：选侧看顶点（单点），对外可见度为三点最小值；两者是不同用途，不能混
const vertexDim = body({
  23: { x: 0.5, y: 0.2 },
  25: { x: 0.5, y: 0.5, visibility: 0.4 },
  27: { x: 0.8, y: 0.5 }
})
ok('选侧看顶点可见度而非三点最小值', (() => {
  const bothDim = body({
    23: { x: 0.5, y: 0.2, visibility: 0.3 },
    25: { x: 0.5, y: 0.5, visibility: 0.9 },
    27: { x: 0.8, y: 0.5, visibility: 0.3 }
  })
  // 三点最小值会选右侧（0 分）；顶点口径会选左侧（膝 0.9）
  return computeMetrics(bothDim).kneeSide === 'left'
})())
ok('对外可见度仍取三点最小值', computeMetrics(vertexDim).kneeVisibility === 0.4)
const bothLegs = body({
  23: { x: 0.3, y: 0.3, visibility: 0.96 }, 25: { x: 0.3, y: 0.5, visibility: 0.98 },
  27: { x: 0.3, y: 0.7, visibility: 0.96 },
  24: { x: 0.6, y: 0.3 }, 26: { x: 0.6, y: 0.5 }, 28: { x: 0.8, y: 0.5 }
})
const weakLeftAnkle = bothLegs.map((point, index) => index === 27 ? { ...point, visibility: 0.38 } : point)
const alternativeSide = createLiveJointTracker('knee', 0.5).read(weakLeftAnkle, 100)
ok('实时跟练用完整可测的另一条腿，避免清晰膝盖掩盖低置信脚踝',
  computeMetrics(weakLeftAnkle).kneeVisibility === 0.38 && alternativeSide.angle === 90 && alternativeSide.visibility === 0.9)
const stableLeft = createLiveJointTracker('knee', 0.5)
stableLeft.read(bothLegs, 100)
const strongerRight = bothLegs.map((point, index) => index === 26 || index === 24 || index === 28
  ? { ...point, visibility: 0.99 } : point)
const steadySample = stableLeft.read(strongerRight, 167)
ok('两侧都可测时实时保留当前侧，避免置信分数细微波动打断完整动作',
  steadySample.angle === 180 && !steadySample.switched)
const dip = stableLeft.read(weakLeftAnkle, 234)
const recovery = stableLeft.read(strongerRight, 301)
ok('当前侧短时遮挡且恢复时不切侧', dip.visibility < 0.5 && !dip.switched && recovery.angle === 180 && !recovery.switched)
stableLeft.read(weakLeftAnkle, 368)
stableLeft.read(weakLeftAnkle, 435)
const sustained = stableLeft.read(weakLeftAnkle, 535)
ok('当前侧持续不可测后才切到另一侧，明确通知计数器重新确认起始位',
  sustained.angle === 90 && sustained.switched)
ok('三点重合时不给角度', angleAt({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }) === null)
ok('重复帧时间戳被跳过', nextTimestamp(100, 100) === null)
ok('新帧时间戳单调放行', nextTimestamp(120, 100) === 120)
ok('非有限值不当成新帧', nextTimestamp(NaN, 0) === null && nextTimestamp(0, 0) === null)

console.log('\n24. 实时计数：帧连续性、遮挡、重置与校准')
ok('浮点媒体时间统一为整数毫秒避免推理图时间戳冲突', nextTimestamp(1000.99999999, 999) === 1000)
ok('同一毫秒内的伪新帧不会再次送入 MediaPipe', nextTimestamp(1000.00000001, 1000) === null)
const counterRule = { neutral: 170, bottom: 55, hysteresis: 8, minStageMs: 100, minRepMs: 700, maxStageMs: 6000, minVisibility: 0.5 }
function counterFixture(rule = counterRule) {
  const counter = useRepCounter(rule)
  let timestamp = 0
  return { counter,
    stage(angle: number | null, frames = 8, visibility = 0.95) {
      for (let i = 0; i < frames; i++) { timestamp += 90; counter.feed(angle, visibility, timestamp) }
    },
    jump(ms: number) { timestamp += ms },
    timestamp: () => timestamp
  }
}
const missingFrame = counterFixture()
missingFrame.stage(170); missingFrame.stage(50); missingFrame.stage(null, 1); missingFrame.stage(170)
ok('关键点丢失后不能把残留半次记为一次', missingFrame.counter.count.value === 0)
missingFrame.stage(50); missingFrame.stage(170)
ok('关键点恢复并重新起始后可正常计数', missingFrame.counter.count.value === 1)
const resetCounter = counterFixture()
resetCounter.stage(170); resetCounter.stage(50); resetCounter.stage(170)
resetCounter.counter.reset()
resetCounter.stage(50); resetCounter.stage(170)
ok('换组重置后必须重新确认起始位', resetCounter.counter.count.value === 0)
resetCounter.stage(50); resetCounter.stage(170)
ok('新组确认起始位后从 1 重新计数', resetCounter.counter.count.value === 1)
const pauseCounter = counterFixture()
pauseCounter.stage(170); pauseCounter.stage(50); pauseCounter.stage(170)
pauseCounter.stage(50); pauseCounter.counter.interrupt(); pauseCounter.stage(170)
ok('暂停保留已完成次数并丢弃未完成半次', pauseCounter.counter.count.value === 1)
pauseCounter.stage(50); pauseCounter.stage(170)
ok('暂停后可继续累计次数', pauseCounter.counter.count.value === 2)
const gapCounter = counterFixture()
gapCounter.stage(170); gapCounter.stage(50); gapCounter.jump(2000); gapCounter.stage(170)
ok('摄像头断帧不能跨越缺失画面补计次数', gapCounter.counter.count.value === 0)
const recoveringCounter = counterFixture()
recoveringCounter.stage(170); recoveringCounter.stage(50); recoveringCounter.stage(50, 1, 0.4)
ok('短时遮挡显示暂停', recoveringCounter.counter.phase.value === 'occluded')
recoveringCounter.stage(50, 1)
ok('可靠画面恢复时立即清除旧的不可见提示', recoveringCounter.counter.gate.value === null)
recoveringCounter.stage(170)
ok('短时遮挡恢复后完整往返仍可计数', recoveringCounter.counter.count.value === 1)
const gapThenOcclusion = counterFixture()
gapThenOcclusion.stage(170); gapThenOcclusion.stage(50); gapThenOcclusion.jump(2000)
gapThenOcclusion.stage(50, 1, 0.4); gapThenOcclusion.stage(170)
ok('推理断帧后的首帧低置信也必须中断旧的行程', gapThenOcclusion.counter.count.value === 0)
const invalidCounter = counterFixture()
invalidCounter.stage(170); invalidCounter.stage(50); invalidCounter.stage(NaN, 1); invalidCounter.stage(170)
ok('非有限角度中断行程且不污染平滑窗口', invalidCounter.counter.count.value === 0)
invalidCounter.stage(50); invalidCounter.stage(170)
ok('无效角度恢复后仍可计数', invalidCounter.counter.count.value === 1)
const repeated = counterFixture()
repeated.stage(170)
const sameTimestamp = repeated.timestamp()
for (let i = 0; i < 100; i++) repeated.counter.feed(50, 0.95, sameTimestamp)
repeated.stage(170)
ok('同一个推理帧不能反复参与平滑或计数', repeated.counter.count.value === 0)
repeated.counter.feed(null, 0, sameTimestamp - 10)
ok('倒退帧不会覆盖当前有效阶段', repeated.counter.phase.value === 'ready')
const opposite = counterFixture({ ...counterRule, neutral: 20, bottom: 155 })
opposite.stage(20); opposite.stage(160); opposite.stage(20)
ok('角度递增方向也按完整往返计一次', opposite.counter.count.value === 1)
const calibratedCount = pauseCounter.counter.count.value
const briefReturn = counterFixture({ ...counterRule, minStageMs: 220 })
briefReturn.stage(170); briefReturn.stage(50); briefReturn.stage(170, 3)
ok('自然回程短暂停留也能确认一次，不要求末端停住很久', briefReturn.counter.count.value === 1)
const slowMovement = counterFixture()
slowMovement.stage(170); slowMovement.stage(112, 45); slowMovement.stage(50, 20); slowMovement.stage(112, 5); slowMovement.stage(170)
ok('单阶段未超时的缓慢完整行程不因总时长超过六秒漏计', slowMovement.counter.count.value === 1)
const calibrated = await pauseCounter.counter.calibrate(() => ({ angle: 165, visibility: 0.95 }), 300)
ok('机位校准保留已计次数', calibrated && pauseCounter.counter.count.value === calibratedCount)
const stalledCalibration = await pauseCounter.counter.calibrate(() => ({ angle: 165, visibility: 0.95, timestamp: 10 }), 300)
ok('冻结画面不能靠重复采样通过机位校准', !stalledCalibration)
const failedStart = await pauseCounter.counter.calibrate(() => ({ angle: 55, visibility: 0.95 }), 300)
ok('在动作末端校准不会生成失效阈值', !failedStart && pauseCounter.counter.calibratedNeutral.value === 165)
const visibleRight = body({
  11: { x: 0.4, y: 0.2, visibility: 0.2 }, 13: { x: 0.4, y: 0.4, visibility: 0.2 }, 15: { x: 0.6, y: 0.4, visibility: 0.2 },
  12: { x: 0.6, y: 0.2 }, 14: { x: 0.6, y: 0.4 }, 16: { x: 0.8, y: 0.4 }
})
const rightMetrics = computeMetrics(visibleRight)
ok('左臂遮挡时选择可见的右臂关节计数', rightMetrics.elbowSide === 'right' && rightMetrics.elbowAngle === 90 && rightMetrics.elbowVisibility === 0.9)
const hiddenWrist = body({ 11: { x: 0.4, y: 0.2 }, 13: { x: 0.4, y: 0.4 }, 15: { x: 0.6, y: 0.4, visibility: 0.1 } })
ok('单个关键关节遮挡不能被全身平均可见度掩盖', computeMetrics(hiddenWrist).elbowVisibility === 0.1)
ok('非有限关键点坐标不产生角度', angleAt({ x: NaN, y: 0 } as Lm, { x: 0, y: 0 } as Lm, { x: 1, y: 1 } as Lm) === null)

console.log('\n28. 视频分析：计数状态机纯函数复用')
const pureRule = { neutral: 170, bottom: 55, hysteresis: 8, minStageMs: 100, minRepMs: 700, maxStageMs: 6000, minVisibility: 0.5 }
const machine = createRepMachine(pureRule)
let mt = 0
let countedEvents = 0
let countedSnapshot: RepMachineSnapshot | null = null
let machineSnapshot = machine.snapshot()
const machineStage = (angle: number | null, frames = 8, vis = 0.95) => {
  for (let i = 0; i < frames; i++) {
    mt += 90
    machineSnapshot = machine.feed(angle, vis, mt)
    if (machineSnapshot.counted) { countedEvents++; countedSnapshot = machineSnapshot }
  }
  return machineSnapshot
}
machineStage(172); machineStage(170)
machineStage(50); machineStage(48)
machineStage(170); machineStage(172)
ok('纯状态机复现完整行程计数', machineSnapshot.count === 1 && countedEvents === 1, `count=${machineSnapshot.count}`)
ok('纯状态机给出这次重复的起止时间', !!countedSnapshot?.lastRep && countedSnapshot.lastRep.endMs > countedSnapshot.lastRep.startMs)
ok('计数瞬间阶段为 complete 且无门禁', countedSnapshot?.phase === 'complete' && countedSnapshot.gate === null)

const wrapped = useRepCounter(pureRule)
const mirrored = createRepMachine(pureRule)
const mixedSequence: (number | null)[] = [172, 172, 170, 90, 50, 48, 60, 120, 170, 172, 50, 55, 170, 172, null, 170]
let replayTs = 0
let mismatch = 0
for (const angle of mixedSequence) {
  replayTs += 90
  const live = wrapped.feed(angle, 0.95, replayTs)
  const pure = mirrored.feed(angle, 0.95, replayTs)
  if (live.phase !== pure.phase || live.counted !== pure.counted || live.gate !== pure.gate) mismatch++
}
ok('纯状态机与实时包装逐步一致', mismatch === 0 && wrapped.count.value === mirrored.snapshot().count,
  `mismatch=${mismatch} live=${wrapped.count.value} pure=${mirrored.snapshot().count}`)

machine.interrupt('暂停')
ok('interrupt 把阶段重置并把门禁交回调用方', machine.snapshot().phase === 'ready' && machine.snapshot().gate === '暂停')
machine.reset('开始')
ok('reset 清空次数与最近一次重复', machine.snapshot().count === 0 && machine.snapshot().lastRep === null)

console.log('\n29. 视频分析：深蹲侧面规则')
const pointAt = (x: number, y: number, visibility = 0.95) => ({ x, y, visibility })
function legFrame(timeMs: number, kneeAngle: number, lean: number, hipBelow: boolean): MotionFrame {
  const knee = pointAt(0.5, 0.6)
  const thighAngle = hipBelow ? 8 : -82
  const hip = pointAt(
    knee.x + 0.2 * Math.cos(thighAngle * Math.PI / 180),
    knee.y + 0.2 * Math.sin(thighAngle * Math.PI / 180)
  )
  const shinAngle = thighAngle + kneeAngle
  const ankle = pointAt(
    knee.x + 0.2 * Math.cos(shinAngle * Math.PI / 180),
    knee.y + 0.2 * Math.sin(shinAngle * Math.PI / 180)
  )
  const leanRad = lean * Math.PI / 180
  const shoulder = pointAt(hip.x + 0.4 * Math.sin(leanRad), hip.y - 0.4 * Math.cos(leanRad))
  // 深蹲手臂在胸前，手腕应高于膝；硬拉手臂下垂，手腕应低于膝。
  // 合成帧必须带上肘/腕，否则“手腕缺失”会触发新加的歧义降级，测的就不是动作几何了。
  const armDrop = lean > 40 ? 0.45 : 0.1
  const elbow = pointAt(shoulder.x + 0.05, shoulder.y + armDrop * 0.5)
  const wrist = pointAt(shoulder.x + 0.05, shoulder.y + armDrop)
  return {
    timeMs,
    visibility: 0.95,
    points: {
      shoulder: { left: shoulder, right: shoulder },
      elbow: { left: elbow, right: elbow },
      wrist: { left: wrist, right: wrist },
      hip: { left: hip, right: hip },
      knee: { left: knee, right: knee },
      ankle: { left: ankle, right: ankle },
      heel: { left: null, right: null },
      toe: { left: null, right: null }
    }
  }
}
function withOffset(frame: MotionFrame, offset: number): MotionFrame {
  const shift = (p: { x: number; y: number; visibility: number } | null) => p ? { ...p, x: p.x + offset } : null
  return {
    timeMs: frame.timeMs,
    visibility: frame.visibility,
    points: {
      shoulder: { left: shift(frame.points.shoulder.left), right: shift(frame.points.shoulder.right) },
      elbow: { left: shift(frame.points.elbow?.left ?? null), right: shift(frame.points.elbow?.right ?? null) },
      wrist: { left: shift(frame.points.wrist?.left ?? null), right: shift(frame.points.wrist?.right ?? null) },
      hip: { left: shift(frame.points.hip.left), right: shift(frame.points.hip.right) },
      knee: { left: shift(frame.points.knee.left), right: shift(frame.points.knee.right) },
      ankle: { left: shift(frame.points.ankle.left), right: shift(frame.points.ankle.right) },
      heel: { left: null, right: null },
      toe: { left: null, right: null }
    }
  }
}
function buildSquatSeries(options: { reps: number; bottomKnee?: number; hipBelow?: boolean; lean?: number }): MotionFrameSeries {
  const fps = 15
  const step = 1000 / fps
  const bottom = options.bottomKnee ?? 100
  const frames: MotionFrame[] = []
  let time = step
  const push = (angle: number) => {
    const depthLean = options.lean ?? 25
    const range = 172 - bottom
    const progress = range === 0 ? 0 : Math.max(0, Math.min(1, (172 - angle) / range))
    const lean = 5 + (depthLean - 5) * progress
    frames.push(legFrame(time, angle, lean, (options.hipBelow ?? true) && angle < 130))
    time += step
  }
  for (let rep = 0; rep < options.reps; rep++) {
    for (let i = 0; i < 5; i++) push(172)
    for (let i = 1; i <= 8; i++) push(172 + (bottom - 172) * i / 8)
    for (let i = 0; i < 5; i++) push(bottom)
    for (let i = 1; i <= 8; i++) push(bottom + (172 - bottom) * i / 8)
  }
  // 收尾停稳，让最后一次回到起始位也能被确认
  for (let i = 0; i < 5; i++) push(172)
  return { action: 'squat', fps, frames }
}
const goodSquat = buildSquatSeries({ reps: 2 })
ok('侧面视角识别为 side', detectView(goodSquat.frames).view === 'side')
const frontFrames = buildSquatSeries({ reps: 1 }).frames.map(frame =>
  ({
    ...withOffset(frame, -0.12),
    points: {
      ...withOffset(frame, -0.12).points,
      shoulder: { left: withOffset(frame, -0.12).points.shoulder.left, right: withOffset(frame, 0.12).points.shoulder.right },
      elbow: { left: withOffset(frame, -0.12).points.elbow?.left ?? null, right: withOffset(frame, 0.12).points.elbow?.right ?? null },
      wrist: { left: withOffset(frame, -0.12).points.wrist?.left ?? null, right: withOffset(frame, 0.12).points.wrist?.right ?? null },
      hip: { left: withOffset(frame, -0.12).points.hip.left, right: withOffset(frame, 0.12).points.hip.right },
      knee: { left: withOffset(frame, -0.12).points.knee.left, right: withOffset(frame, 0.12).points.knee.right },
      ankle: { left: withOffset(frame, -0.12).points.ankle.left, right: withOffset(frame, 0.12).points.ankle.right }
    }
  }) as MotionFrame)
ok('正面视角识别为 front', detectView(frontFrames).view === 'front')
const ambiguous = buildSquatSeries({ reps: 1 }).frames.map(frame => {
  const left = withOffset(frame, -0.07)
  const right = withOffset(frame, 0.07)
  return {
    ...frame,
    points: {
      shoulder: { left: left.points.shoulder.left, right: right.points.shoulder.right },
      elbow: { left: left.points.elbow?.left ?? null, right: right.points.elbow?.right ?? null },
      wrist: { left: left.points.wrist?.left ?? null, right: right.points.wrist?.right ?? null },
      hip: { left: left.points.hip.left, right: right.points.hip.right },
      knee: { left: left.points.knee.left, right: right.points.knee.right },
      ankle: { left: left.points.ankle.left, right: right.points.ankle.right },
      heel: { left: null, right: null },
      toe: { left: null, right: null }
    }
  } as MotionFrame
})
ok('模糊视角不硬判', detectView(ambiguous).view === null)
ok('模糊视角给出就近建议', detectView(ambiguous).suggested !== null)
const goodResult = analyzeMotion({ ...goodSquat, view: 'side' })
ok('两次完整深蹲计数为 2', goodResult.repCount === 2, String(goodResult.repCount))
ok('标准动作不产生关注项', goodResult.findings.length === 0, goodResult.findings.map(f => f.ruleId).join(','))
ok('节奏测量值随结果输出', goodResult.metrics.some(m => m.id === 'metric-rep-count' && m.value === 2)
  && goodResult.metrics.some(m => m.id === 'metric-eccentric' && m.value !== '—'))
const firstSquatRep = goodResult.reps![0]
const squatStep = 1000 / goodSquat.fps
const firstPhases = firstSquatRep.phases!
const closeToSample = (actual: number | null, frame: number) =>
  actual !== null && Math.abs(actual - frame * squatStep) <= squatStep + 1
ok('连续深蹲的阶段落在预设的起始、最低点和回位附近',
  closeToSample(firstPhases.startMs, 6) && closeToSample(firstPhases.bottomMs, 13) && closeToSample(firstPhases.endMs, 26)
  && firstSquatRep.quality?.timingObservable === true, JSON.stringify(firstPhases))
ok('有底部停顿时只测连续的近底时间',
  (firstSquatRep.bottomHoldMs ?? 0) >= 4 * squatStep - 1 && (firstSquatRep.bottomHoldMs ?? Infinity) < 7 * squatStep)
const squatIntervals = goodResult.reps!
const stationaryRight = legFrame(0, 170, 5, false).points
const oneVisibleLeg = goodSquat.frames.map(frame => ({
  ...frame,
  points: {
    ...frame.points,
    hip: { ...frame.points.hip, right: stationaryRight.hip.right },
    knee: { ...frame.points.knee, right: { ...stationaryRight.knee.right!, visibility: 1 } },
    ankle: { ...frame.points.ankle, right: { ...stationaryRight.ankle.right!, visibility: 0.3 } }
  }
}))
const visibleLegPhases = measureSquatPhases(oneVisibleLeg, squatIntervals, 0, goodSquat.fps)
const visibleLegRep = analyzeRep(oneVisibleLeg, firstSquatRep, 1, goodSquat.fps, 'squat', visibleLegPhases)
ok('整次固定三点可见的一侧，避开膝盖清楚但脚踝遮挡的另一侧',
  visibleLegRep.phases?.side === 'left' && visibleLegRep.bottomPrimaryAngle === 100 && visibleLegRep.endPrimaryAngle! > 155)
const hiddenBottom = goodSquat.frames.map(frame => {
  if (frame.timeMs < 13 * squatStep - 1 || frame.timeMs > 18 * squatStep + 1) return frame
  const hide = (point: MotionFrame['points']['ankle']['left']) => point && { ...point, visibility: 0.2 }
  return { ...frame, points: { ...frame.points, ankle: {
    left: hide(frame.points.ankle.left), right: hide(frame.points.ankle.right)
  } } }
})
const hiddenPhases = measureSquatPhases(hiddenBottom, squatIntervals, 0, goodSquat.fps)
const hiddenRep = analyzeRep(hiddenBottom, firstSquatRep, 1, goodSquat.fps, 'squat', hiddenPhases)
ok('遮住最低区间时保留候选计数，底部角度和节奏留空',
  hiddenRep.startMs === firstSquatRep.startMs && hiddenRep.endMs === firstSquatRep.endMs
  && hiddenRep.phases?.bottomMs === null && hiddenRep.bottomKneeAngle === null && hiddenRep.eccentricMs === null
  && hiddenRep.endPrimaryAngle !== null, JSON.stringify(hiddenRep.phases))
const squatReplay: ReplayMeasurement = {
  kind: 'joint', joint: 'knee', side: firstPhases.side, range: repetitionRange(firstSquatRep)
}
const replayBottom = replayFrameAt(goodSquat.frames, goodSquat.fps, firstPhases.bottomMs!, squatReplay.range)
ok('回放最低点使用正式测量帧和同一侧，膝角与结果一致',
  replayBottom?.timeMs === firstPhases.bottomMs && firstPhases.side !== null
  && measurementAt(replayBottom!, squatReplay)?.angle === firstSquatRep.bottomKneeAngle)
const replayGap = goodSquat.frames.filter(frame => Math.abs(frame.timeMs - firstPhases.bottomMs!) > squatStep)
ok('回放跨过缺帧或滑到该次动作之外时不补画骨架',
  replayFrameAt(replayGap, goodSquat.fps, firstPhases.bottomMs!, squatReplay.range) === null
  && replayFrameAt(goodSquat.frames, goodSquat.fps, goodSquat.frames.at(-1)!.timeMs, squatReplay.range) === null)
const lowVisibilityFrame = replayFrameAt(hiddenBottom, goodSquat.fps, 15 * squatStep, repetitionRange(hiddenRep))
const hiddenEvidence = lowVisibilityFrame
  ? measurementAt(lowVisibilityFrame, { ...squatReplay, side: hiddenRep.phases?.side }) : null
ok('回放指出测量侧脚踝看不清，保留髋和膝的观察点',
  hiddenEvidence?.angle === null && hiddenEvidence.points[2] === null
  && hiddenEvidence.points[0] !== null && hiddenEvidence.points[1] !== null
  && hiddenEvidence.missing.join(',') === 'ankle')
const obscuredShoulders = goodSquat.frames.map(frame => {
  if (frame.timeMs < firstSquatRep.startMs || frame.timeMs > firstSquatRep.endMs) return frame
  const hide = (point: MotionFrame['points']['shoulder']['left']) => point && { ...point, visibility: 0.2 }
  return { ...frame, points: {
    ...frame.points,
    shoulder: { left: hide(frame.points.shoulder.left), right: hide(frame.points.shoulder.right) }
  } }
})
const localizedQuality = analyzeMotion({ ...goodSquat, frames: obscuredShoulders, view: 'side' })
ok('一次肩部遮挡保留两次计数，仅撤下对应动作的躯干角',
  localizedQuality.repCount === 2 && localizedQuality.reps?.[0].bottomTrunkAngle === null
  && localizedQuality.reps?.[0].bottomKneeAngle !== null
  && localizedQuality.reps?.[0].quality?.withheld.includes('bottomTrunkAngle') === true
  && localizedQuality.reps?.[1].bottomTrunkAngle != null)
const gappedRepFrames = goodSquat.frames.filter(frame => frame.timeMs <= firstSquatRep.bottomMs
  || frame.timeMs >= firstSquatRep.bottomMs + 350)
const gappedRep = analyzeRep(gappedRepFrames, firstSquatRep, 1, goodSquat.fps, 'squat')
ok('一次采样断裂仅撤下节奏，最低点和回位角仍可测',
  gappedRep.quality?.hasSampleGap === true && gappedRep.quality.timingObservable === false
  && gappedRep.eccentricMs === null && gappedRep.bottomHoldMs === null
  && gappedRep.bottomPrimaryAngle !== null && gappedRep.endPrimaryAngle !== null)
const gappedKinematics = computeKinematics({ ...goodSquat, frames: gappedRepFrames, reps: [gappedRep] })
ok('逐次角速度峰值不从采样有缺口的重复中计算',
  gappedKinematics?.reps.length === 1 && gappedKinematics.reps[0].peakExtensionVelocity === null)
const shallowSquat = analyzeMotion({ ...buildSquatSeries({ reps: 1, hipBelow: false }), view: 'side' })
ok('浅蹲产生深度关注项', shallowSquat.findings.some(f => f.ruleId === 'SQ-SE-01'))
const bentSquat = analyzeMotion({ ...buildSquatSeries({ reps: 1, bottomKnee: 55 }), view: 'side' })
ok('膝角偏离参考区间产生关注项', bentSquat.findings.some(f => f.ruleId === 'SQ-SE-02'))
const leaningSquat = analyzeMotion({ ...buildSquatSeries({ reps: 1, lean: 60 }), view: 'side' })
ok('躯干前倾偏大产生关注项', leaningSquat.findings.some(f => f.ruleId === 'SQ-SE-03'),
  `reps=${leaningSquat.repCount} findings=${JSON.stringify(leaningSquat.findings.map(f => [f.ruleId, f.measured]))} metrics=${JSON.stringify(leaningSquat.metrics)}`)
ok('所有关注项都有文献出处', [shallowSquat, bentSquat, leaningSquat].every(result =>
  result.findings.every(f => f.sourceLabel.includes('NSCA'))))
ok('结果不含评分字段', !('score' in goodResult) && goodResult.findings.every(f => !('score' in f)))
const goodPrecheck = precheckMotion({ fps: goodSquat.fps, frames: goodSquat.frames })
ok('合格深蹲自动识别且不再提示歧义', goodPrecheck.verdict === 'ok'
  && goodPrecheck.action === 'squat' && goodPrecheck.actionConfident === true
  && goodPrecheck.view === 'side' && goodPrecheck.repCount === 2
  && !goodPrecheck.reasons.some(reason => reason.includes('深蹲与硬拉')))
const deadliftSeries = buildSquatSeries({ reps: 2, bottomKnee: 150, lean: 65 })
const deadliftPrecheck = precheckMotion({ fps: deadliftSeries.fps, frames: deadliftSeries.frames })
ok('髋铰链大前倾识别为硬拉', deadliftPrecheck.action === 'deadlift' && deadliftPrecheck.actionConfident === true
  && !deadliftPrecheck.reasons.some(reason => reason.includes('深蹲与硬拉')), JSON.stringify(deadliftPrecheck))
const ambiguousStrength = buildSquatSeries({ reps: 2, bottomKnee: 120, lean: 40 })
const ambiguousClass = classifyAction(ambiguousStrength.frames, ambiguousStrength.fps)
ok('特征不明确时默认深蹲并标注低置信', ambiguousClass.action === 'squat' && !ambiguousClass.confident)
const ambiguousStrengthPrecheck = precheckMotion({ fps: ambiguousStrength.fps, frames: ambiguousStrength.frames })
ok('特征接近时至少不误判成硬拉/不拒诊', ambiguousStrengthPrecheck.action === 'squat'
  && ambiguousStrengthPrecheck.verdict !== 'rejected'
  && (ambiguousStrengthPrecheck.actionConfident
    || ambiguousStrengthPrecheck.reasons.some(reason => reason.includes('不够强') || reason.includes('分差'))),
  JSON.stringify(ambiguousStrengthPrecheck))
const lowVisibility = goodSquat.frames.map((frame, index) => index % 3 === 0 ? frame : { ...frame, visibility: 0.2 })
const degradedPrecheck = precheckMotion({ fps: goodSquat.fps, frames: lowVisibility })
ok('可见度偏低走降级而不是拒绝', degradedPrecheck.verdict === 'degraded'
  && degradedPrecheck.reasons.some(reason => reason.includes('可见度')))
const stillFrames = buildSquatSeries({ reps: 1, bottomKnee: 172 })
const noRepPrecheck = precheckMotion({ fps: stillFrames.fps, frames: stillFrames.frames })
ok('没有完整重复时降级并说明', noRepPrecheck.verdict === 'degraded' && noRepPrecheck.repCount === 0
  && noRepPrecheck.reasons.some(reason => reason.includes('完整重复')))
const emptyPrecheck = precheckMotion({ fps: 15, frames: [] })
ok('没有人体时拒绝', emptyPrecheck.verdict === 'rejected' && emptyPrecheck.view === null && emptyPrecheck.action === null)
// V2 视角证据不足（肩/髋点大量缺失）时仍要交给用户选，而不是硬判或拒诊
const sparseViewEvidence = ambiguous.map((frame, index) => index < 4 ? frame : {
  ...frame,
  points: { ...frame.points, shoulder: { left: null, right: null }, hip: { left: null, right: null } }
})
const unknownViewPrecheck = precheckMotion({ fps: 15, frames: sparseViewEvidence })
ok('视角无法自动判定时不拒绝，交给用户选视角', unknownViewPrecheck.verdict === 'view-unclear'
  && unknownViewPrecheck.view === null
  && unknownViewPrecheck.suggestedView !== null
  && unknownViewPrecheck.action !== null
  && unknownViewPrecheck.reasons.some(reason => reason.includes('视角')),
  `verdict=${unknownViewPrecheck.verdict} action=${unknownViewPrecheck.action} suggested=${unknownViewPrecheck.suggestedView}`)

console.log('\n31. 视频分析：深蹲正面与硬拉规则')
const baseRep = (overrides: Partial<RepAnalysis> = {}): RepAnalysis => ({
  index: 1, startMs: 0, endMs: 1000, bottomMs: 500,
  bottomKneeAngle: 100, bottomHipAngle: 120, bottomTrunkAngle: 20,
  endKneeAngle: 170, endHipAngle: 170, endTrunkAngle: 5,
  depthOffset: 0.1, leftKneeAngle: 100, rightKneeAngle: 103,
  kneeAnkleRatio: 1, shoulderHeightDiff: 0.01, hipHeightDiff: 0.01,
  eccentricMs: 600, bottomHoldMs: 300, visibilityMean: 0.9,
  ...overrides
})
const squatFrontRules = rulesFor('squat', 'front')
const valgusContext = { action: 'squat' as const, view: 'front' as const, fps: 15, reps: [baseRep({ kneeAnkleRatio: 0.5 })] }
const valgusFindings = squatFrontRules.find(rule => rule.id === 'SQ-FR-01')!.evaluate(valgusContext) as MotionAnalysisFinding[]
ok('深蹲正面膝内扣命中并带出处', valgusFindings.length === 1
  && valgusFindings[0].measured === 0.5 && valgusFindings[0].sourceLabel.includes('Hewett'))
const normalValgus = squatFrontRules.find(rule => rule.id === 'SQ-FR-01')!
  .evaluate({ ...valgusContext, reps: [baseRep({ kneeAnkleRatio: 0.95 })] }) as MotionAnalysisFinding[]
ok('深蹲正面正常站距不误报', normalValgus.length === 0)
const symmetryMetrics = squatFrontRules.find(rule => rule.id === 'SQ-FR-02')!.evaluate(valgusContext) as MotionAnalysisMetric[]
ok('左右膝角差只进测量值', symmetryMetrics.some(metric => metric.id === 'metric-knee-asymmetry' && metric.value === 3))

const deadliftSideRules = rulesFor('deadlift', 'side')
const deadliftContext = { action: 'deadlift' as const, view: 'side' as const, fps: 15, reps: [baseRep({ endHipAngle: 150, endTrunkAngle: 30, bottomTrunkAngle: 55 })] }
const hipFindings = deadliftSideRules.find(rule => rule.id === 'DL-SE-03')!.evaluate(deadliftContext) as MotionAnalysisFinding[]
ok('硬拉锁定伸髋不完整命中', hipFindings.length === 1 && hipFindings[0].measured === 150)
const lockoutFindings = deadliftSideRules.find(rule => rule.id === 'DL-SE-02')!.evaluate(deadliftContext) as MotionAnalysisFinding[]
ok('硬拉锁定姿态偏离竖直命中', lockoutFindings.length === 1 && lockoutFindings[0].measured === 30)
const normalDeadlift = { ...deadliftContext, reps: [baseRep({ endHipAngle: 172, endTrunkAngle: 6 })] }
ok('硬拉正常锁定不误报', (deadliftSideRules.find(rule => rule.id === 'DL-SE-03')!.evaluate(normalDeadlift) as unknown[]).length === 0
  && (deadliftSideRules.find(rule => rule.id === 'DL-SE-02')!.evaluate(normalDeadlift) as unknown[]).length === 0)
const deadliftMetrics = deadliftSideRules.find(rule => rule.id === 'DL-SE-04')!.evaluate(deadliftContext) as MotionAnalysisMetric[]
ok('硬拉节奏与最低点躯干角进测量值', deadliftMetrics.some(metric => metric.id === 'metric-bottom-trunk' && metric.value === 55))
const deadliftFrontMetrics = rulesFor('deadlift', 'front')[0].evaluate({
  action: 'deadlift', view: 'front', fps: 15,
  reps: [baseRep({ shoulderHeightDiff: 0.03, hipHeightDiff: 0.02 })]
}) as MotionAnalysisMetric[]
ok('硬拉正面只出左右对称测量值', deadliftFrontMetrics.some(metric => metric.id === 'metric-shoulder-diff' && metric.value === 0.03)
  && deadliftFrontMetrics.some(metric => metric.id === 'metric-hip-diff' && metric.value === 0.02))

console.log('\n32. 视频分析：跑姿侧面步态与规则')
function runningFrame(timeMs: number, options: { spread?: number; kneeForward?: number; inwardFactor?: number; trunkLean?: number } = {}): MotionFrame {
  const spread = options.spread ?? 0
  const forward = options.kneeForward ?? 0.07
  const inward = options.inwardFactor ?? 1
  const lean = (options.trunkLean ?? 11) * Math.PI / 180
  const side = (direction: number, phase: number) => {
    const hipX = 0.5 + spread * direction
    const hipY = 0.38 + 0.004 * Math.sin(2 * Math.PI * timeMs / 500)
    const kneeX = 0.5 + spread * direction * inward
    const ankleY = 0.72 + 0.035 * Math.cos(2 * Math.PI * timeMs / 600 + phase)
    const ankleX = 0.5 + spread * direction + forward
    const shoulderX = hipX - 0.26 * Math.sin(lean)
    const shoulderY = hipY - 0.26 * Math.cos(lean)
    return {
      hip: pointAt(hipX, hipY),
      knee: pointAt(kneeX, 0.50),
      ankle: pointAt(ankleX, ankleY),
      shoulder: pointAt(shoulderX, shoulderY)
    }
  }
  const left = side(-1, 0)
  const right = side(1, Math.PI)
  return {
    timeMs,
    aspect: 16 / 9,
    visibility: 0.95,
    points: {
      shoulder: { left: left.shoulder, right: right.shoulder },
      hip: { left: left.hip, right: right.hip },
      knee: { left: left.knee, right: right.knee },
      ankle: { left: left.ankle, right: right.ankle },
      heel: { left: null, right: null },
      toe: { left: null, right: null }
    }
  }
}
const runningFrames = Array.from({ length: 120 }, (_, index) => runningFrame((index + 1) * (1000 / 30)))
const gait = analyzeGait(runningFrames, 30)
ok('跑姿至少识别 5 个步态周期', gait.cycles >= 5, `cycles=${gait.cycles}`)
ok('跑姿步频为合理正数', gait.cadence !== null && gait.cadence > 120, `cadence=${gait.cadence}`)
ok('跑姿触地时间与垂直振幅可测', gait.contactTimeMs !== null && gait.verticalOscillation !== null)
const runningClass = classifyAction(runningFrames, 30)
ok('步态特征命中时自动判为跑姿', runningClass.action === 'running' && runningClass.confident)
const runningPrecheck = precheckMotion({ fps: 30, frames: runningFrames })
ok('跑姿检查自动路由且不拒绝', runningPrecheck.action === 'running' && runningPrecheck.verdict !== 'rejected'
  && runningPrecheck.gaitCycles !== null)
const runningResult = analyzeMotion({ action: 'running', view: 'side', fps: 30, frames: runningFrames })
ok('跑姿结果给步态周期而不是重复次数', runningResult.repCount === null && runningResult.gaitCycles === gait.cycles)
ok('正常跑姿不误报触地膝过伸', !runningResult.findings.some(finding => finding.ruleId === 'RUN-SE-02'))
for (const action of ['running', 'walk']) {
  const gaitResult = action === 'running' ? runningResult : analyzeMotion({ action, view: 'side', fps: 30, frames: runningFrames })
  const estimated = estimateGaitEvents(runningFrames, 30)
  const strike = gaitResult.gaitReplay?.strikes.find(item => item.support)
  const measurement: ReplayMeasurement | null = strike ? { kind: 'strike', strike } : null
  const frame = measurement && replayFrameAt(runningFrames, 30, strike!.timeMs, replayRange(measurement))
  const reading = frame && measurement ? measurementAt(frame, measurement) : null
  ok(action + ' 回放使用原步态事件、对应脚踝和实际支撑区间',
    gaitResult.gaitReplay?.method === estimated.method
    && JSON.stringify(gaitResult.gaitReplay?.strikes) === JSON.stringify(estimated.strikes)
    && reading?.side === strike?.side && reading?.joints.join(',') === 'hip,ankle'
    && reading.angle === null && !!measurement && replayFrameAt(runningFrames, 30, 0, replayRange(measurement)) === null)
}
const cadencePerSecond = Number((gait.cadence! / 60).toFixed(2))
ok('跑姿按步/秒显示步频，保留其他测量', runningResult.metrics.some(metric =>
  metric.id === 'metric-cadence' && metric.unit === '步/秒' && metric.value === cadencePerSecond)
  && runningResult.metrics.some(metric => metric.id === 'metric-contact-time')
  && runningResult.metrics.some(metric => metric.id === 'metric-contact-diff')
  && runningResult.metrics.some(metric => metric.id === 'metric-vertical'))
{
  const frames = Array.from({ length: 240 }, (_, index) => {
    const frame = runningFrame((index + 1) * 1000 / 30)
    const ankle = frame.points.ankle
    const supportX = (offset: number) => 0.58 - 0.36 * (((frame.timeMs + offset + 300) % 600) - 300) / 1000
    return { ...frame, points: { ...frame.points,
      ankle: { left: { ...ankle.left!, x: supportX(0) }, right: { ...ankle.right!, x: supportX(300) } },
      elbow: { left: pointAt(0.43, 0.24), right: pointAt(0.45, 0.24) },
      wrist: { left: pointAt(0.48, 0.33), right: pointAt(0.5, 0.33) }
    } }
  })
  const withHiddenArm = frames.map(frame => ({ ...frame, points: { ...frame.points,
    elbow: { ...frame.points.elbow, left: { ...frame.points.elbow.left, visibility: 0.2 } },
    wrist: { ...frame.points.wrist, left: { ...frame.points.wrist.left, visibility: 0.2 } }
  } }))
  const run = { action: 'running', view: 'side', fps: 30 } as const
  const normal = analyzeMotion({ ...run, frames })
  const occluded = analyzeMotion({ ...run, frames: withHiddenArm })
  const cadenceOf = (result: ReturnType<typeof analyzeMotion>) => result.metrics.find(metric => metric.id === 'metric-cadence')?.value
  ok('只遮住肘腕时保留双侧步态周期、步频和实测相对速度',
    normal.runningPace?.status === 'measured' && (normal.runningPace.intervalGroups?.[0]?.length ?? 0) > 0
      && occluded.gaitReplay?.singleSide === undefined && normal.gaitCycles === occluded.gaitCycles
      && typeof cadenceOf(normal) === 'number' && cadenceOf(normal) === cadenceOf(occluded)
      && JSON.stringify(normal.runningPace) === JSON.stringify(occluded.runningPace),
    JSON.stringify([normal, occluded].map(result => ({
      cycles: result.gaitCycles, cadence: cadenceOf(result), method: result.gaitReplay?.method, pace: result.runningPace
    }))))
}
const overextendedFrames = Array.from({ length: 120 }, (_, index) => runningFrame((index + 1) * (1000 / 30), { kneeForward: 0.01 }))
const overextendedResult = analyzeMotion({ action: 'running', view: 'side', fps: 30, frames: overextendedFrames })
ok('触地膝角过伸命中', overextendedResult.findings.some(finding => finding.ruleId === 'RUN-SE-02'))
const leaningFrames = Array.from({ length: 120 }, (_, index) => runningFrame((index + 1) * (1000 / 30), { trunkLean: 30 }))
const leaningResult = analyzeMotion({ action: 'running', view: 'side', fps: 30, frames: leaningFrames })
ok('躯干前倾偏离参考区间命中', leaningResult.findings.some(finding => finding.ruleId === 'RUN-SE-01'))
const noGaitPrecheck = precheckMotion({ fps: 15, frames: stillFrames.frames })
ok('无步态的静止视频不判为跑姿，走力量/未知降级', noGaitPrecheck.verdict === 'degraded'
  && ['squat', 'unknown'].includes(noGaitPrecheck.action ?? '') && noGaitPrecheck.actionConfident === false,
  JSON.stringify(noGaitPrecheck))
const runningVideoPrecheck = precheckMotion({ fps: 30, frames: runningFrames })
ok('步态预检给出跑步建议并要求确认', runningVideoPrecheck.action === 'running'
  && !runningVideoPrecheck.actionConfident && runningVideoPrecheck.verdict === 'degraded')
const stillStrengthPrecheck = precheckMotion({ fps: 15, frames: stillFrames.frames })
ok('双脚不交替的动作不误判为跑姿', stillStrengthPrecheck.action !== 'running'
  && stillStrengthPrecheck.verdict !== 'rejected')
const fewCyclesPrecheck = precheckMotion({ fps: 30, frames: runningFrames.slice(0, 60) })
ok('跑步特征存疑时按跑姿降级而不是误判成力量', fewCyclesPrecheck.action === 'running'
  && fewCyclesPrecheck.actionConfident === false && fewCyclesPrecheck.verdict === 'degraded'
  && (fewCyclesPrecheck.gaitCycles ?? 0) < 5,
  `action=${fewCyclesPrecheck.action} confident=${fewCyclesPrecheck.actionConfident} verdict=${fewCyclesPrecheck.verdict} cycles=${fewCyclesPrecheck.gaitCycles}`)

console.log('\n33. 视频分析：跑姿正面规则')
const frontRunFrames = Array.from({ length: 120 }, (_, index) =>
  runningFrame((index + 1) * (1000 / 30), { spread: 0.06, inwardFactor: 0.5 }))
const frontRunGait = analyzeGait(frontRunFrames, 30)
ok('正面触地膝间/踝间比可测', frontRunGait.contactKneeAnkleRatio !== null
  && frontRunGait.contactKneeAnkleRatio < 0.8, String(frontRunGait.contactKneeAnkleRatio))
const frontRunResult = analyzeMotion({ action: 'running', view: 'front', fps: 30, frames: frontRunFrames })
ok('正面跑姿膝内扣命中', frontRunResult.findings.some(finding => finding.ruleId === 'RUN-FR-01'))
ok('正面跑姿不出侧面步频关注项', !frontRunResult.findings.some(finding => finding.ruleId.startsWith('RUN-SE')))
ok('正面跑姿左右对称进测量值', frontRunResult.metrics.some(metric => metric.id === 'metric-shoulder-diff')
  && frontRunResult.metrics.some(metric => metric.id === 'metric-hip-diff'))

// 步频回退：1.8s 内左脚 3 次触地、自相关证据不足时，步频应为 100 步/分。
function gaitProbeFrame(timeMs: number, leftAnkleY: number): MotionFrame {
  return {
    timeMs, aspect: 16 / 9, visibility: 0.95,
    points: {
      shoulder: { left: pointAt(0.45, 0.12), right: pointAt(0.55, 0.12) },
      elbow: { left: pointAt(0.4, 0.25), right: pointAt(0.6, 0.25) },
      wrist: { left: pointAt(0.4, 0.35), right: pointAt(0.6, 0.35) },
      hip: { left: pointAt(0.45, 0.38), right: pointAt(0.55, 0.38) },
      knee: { left: pointAt(0.45, 0.52), right: pointAt(0.55, 0.52) },
      ankle: { left: pointAt(0.45, leftAnkleY), right: pointAt(0.55, 0.64) },
      heel: { left: null, right: null }, toe: { left: null, right: null }
    }
  }
}
const probeDips = new Set([3, 11, 22])
const gaitProbeFrames = Array.from({ length: 28 }, (_, index) =>
  gaitProbeFrame(index * (1800 / 27), 0.64 + (probeDips.has(index) ? 0.15 : 0)))
const probeGait = analyzeGait(gaitProbeFrames, 15)
const probeEvents = estimateGaitEvents(gaitProbeFrames, 15)
ok('步频回退按触地步数计算（3 步 / 1.8s = 100，不再乘 2）',
  probeGait.cadence === 100 && probeGait.footStrikes === 3,
  JSON.stringify({ cadence: probeGait.cadence, strikes: probeGait.footStrikes }))
ok('步频/周期与触地指标共用同一套事件', probeGait.footStrikes === probeEvents.strikes.length,
  JSON.stringify({ footStrikes: probeGait.footStrikes, estimated: probeEvents.strikes.length }))
ok('单侧落地事件不能组成完整步态周期', probeGait.cycles === 0)

const oneSideGait = analyzeGait(gaitProbeFrames.map(frame => ({
  ...frame,
  points: {
    ...frame.points,
    knee: { left: { ...pointAt(0.55, 0.52), visibility: 0.65 }, right: frame.points.knee.right }
  }
})), 15)
ok('触地膝角取实际触地的左侧而不是更可见的右侧',
  oneSideGait.contactKneeAngle !== null && oneSideGait.contactKneeAngle < 145,
  String(oneSideGait.contactKneeAngle))
const mismatchedView = analyzeMotion({ action: 'running', view: 'side', fps: 30, frames: frontRunFrames })
ok('正面片段切到侧面口径时暂停侧面关注项',
  mismatchedView.viewEstimate?.category === 'front'
  && mismatchedView.findings.length === 0
  && !!mismatchedView.skippedRules?.some(rule => rule.ruleId === 'RUN-SE-02' && rule.reason.includes('冲突')))

const hiddenAnkles = runningFrames.map(frame => ({
  ...frame,
  points: {
    ...frame.points,
    ankle: { left: { ...frame.points.ankle.left!, visibility: 0 }, right: { ...frame.points.ankle.right!, visibility: 0 } }
  }
}))
const hiddenGait = estimateGaitEvents(hiddenAnkles, 30)
ok('低可见度踝点不贡献触地、周期或抬升幅度',
  hiddenGait.strikes.length === 0 && hiddenGait.cycles === 0
  && hiddenGait.cadence === null && hiddenGait.liftAmplitude === null)
const pausedGaitFrames = Array.from({ length: 301 }, (_, index) => {
  const timeMs = index * (1000 / 30)
  const frame = runningFrame(timeMs >= 3000 && timeMs < 7000 ? timeMs : 0)
  return { ...frame, timeMs }
})
const pausedGait = estimateGaitEvents(pausedGaitFrames, 30)
ok('前后静止不被外推成步态周期',
  pausedGait.cycles >= 5 && pausedGait.cycles <= 7,
  String(pausedGait.cycles))
const planted = Array.from({ length: 61 }, (_, index) =>
  gaitProbeFrame(index * (1000 / 30), index >= 9 && index <= 21 ? 0.8 : 0.64))
const flatStrike = estimateGaitEvents(planted, 30).strikes
ok('平坦支撑段可检测，持续时间使用连续边界',
  flatStrike.length === 1 && flatStrike[0].side === 'left'
  && flatStrike[0].contactTimeMs !== null && Math.abs(flatStrike[0].contactTimeMs - 400) <= 40,
  JSON.stringify(flatStrike))

console.log('\n33A. 动作模板：弯举与平板只测量')

function armFrame(timeMs: number, elbowAngle: number): MotionFrame {
  const shoulder = pointAt(0.5, 0.4)
  const elbow = pointAt(0.5, 0.55)
  const theta = (-90 + elbowAngle) * Math.PI / 180
  const wrist = pointAt(elbow.x + 0.15 * Math.cos(theta), elbow.y + 0.15 * Math.sin(theta))
  const hip = pointAt(0.5, 0.75)
  const knee = pointAt(0.5, 0.95)
  const ankle = pointAt(0.5, 1.1)
  return {
    timeMs,
    visibility: 0.95,
    points: {
      shoulder: { left: shoulder, right: shoulder },
      elbow: { left: elbow, right: elbow },
      wrist: { left: wrist, right: wrist },
      hip: { left: hip, right: hip },
      knee: { left: knee, right: knee },
      ankle: { left: ankle, right: ankle },
      heel: { left: null, right: null },
      toe: { left: null, right: null }
    }
  }
}
function curlAngleAt(ms: number): number {
  const cycle = 1400
  const phase = ms % cycle
  if (phase < 250) return 165
  if (phase < 700) return 165 - (165 - 60) * ((phase - 250) / 450)
  if (phase < 1000) return 60
  if (phase < 1300) return 60 + (165 - 60) * ((phase - 1000) / 300)
  return 165
}
const curlFrames = Array.from({ length: Math.ceil((3 * 1400 / 1000) * 15) }, (_, index) => {
  const timeMs = (index + 1) * (1000 / 15)
  return armFrame(timeMs, curlAngleAt(timeMs))
})
const curlResult = analyzeMotion({ action: 'curl', view: 'side', fps: 15, frames: curlFrames })
ok('弯举模板可分段计数', curlResult.repCount === 3, String(curlResult.repCount))
ok('弯举逐次摘要用肘角主关节', curlResult.reps?.[0]?.primaryJoint === 'elbow'
  && (curlResult.reps?.[0]?.bottomPrimaryAngle ?? 999) < 70, JSON.stringify(curlResult.reps?.[0]))
const oneClearArm = curlFrames.map(frame => ({
  ...frame,
  points: {
    ...frame.points,
    wrist: {
      left: { ...frame.points.wrist!.left!, x: 1.1 },
      right: { ...frame.points.wrist!.right!, visibility: 0.72 }
    }
  }
}))
const visibleCurl = analyzeMotion({ action: 'curl', view: 'side', fps: 15, frames: oneClearArm })
ok('弯举用一只完整入镜的手臂贯穿计数和测量，忽略另一侧出画的关节',
  visibleCurl.repCount === 3 && visibleCurl.elbowMeasurementSide === 'right'
  && visibleCurl.reps?.every(rep => rep.measurementSide === 'right' && rep.quality?.primaryCoverage === 1))
const clearElbowFrame = oneClearArm[0]
const curlShoulder = clearElbowFrame.points.shoulder.right!
const curlElbow = clearElbowFrame.points.elbow!.right!
const ambiguousWristPositions = [
  { ...curlElbow, x: curlElbow.x + 0.001 },
  { ...curlElbow, x: (curlElbow.x + curlShoulder.x) / 2, y: (curlElbow.y + curlShoulder.y) / 2 }
]
ok('弯举画面手臂投影缩短或重叠时，计数与回放不能采用该帧角度',
  ambiguousWristPositions.every(wrist => {
    const frame = { ...clearElbowFrame, points: { ...clearElbowFrame.points, wrist: { left: null, right: wrist } } }
    return measureJointAngle(frame, 'elbow').angle === null && measurementAt(frame, {
      kind: 'joint', joint: 'elbow', side: 'right', range: { startMs: frame.timeMs, endMs: frame.timeMs }
    })?.angle === null
  }))
const curlInterval = curlResult.reps![0]
const clippedCurl = curlFrames.map(frame => {
  const shift = (points: NonNullable<MotionFrame['points']['wrist']>) => ({
    left: points.left && { ...points.left, x: points.left.x + 1 },
    right: points.right && { ...points.right, x: points.right.x + 1 }
  })
  return { ...frame, points: {
    ...frame.points, shoulder: shift(frame.points.shoulder), elbow: shift(frame.points.elbow!), wrist: shift(frame.points.wrist!)
  } }
})
const clippedRep = analyzeRep(clippedCurl, curlInterval, 1, 15, 'curl')
ok('弯举肘部出画仍可核对原片，逐次角度不采用画面外的推算点',
  clippedRep.bottomPrimaryAngle === null && clippedRep.endPrimaryAngle === null
  && clippedRep.quality?.primaryCoverage === 0)
ok('弯举只出测量值不出关注项', curlResult.findings.length === 0
  && curlResult.metrics.some(metric => metric.id === 'metric-elbow-rom'))
ok('弯举全程肘角范围可测', curlResult.metrics.some(metric =>
  metric.id === 'metric-elbow-range' && typeof metric.value === 'number' && metric.value >= 90))
ok('弯举举起/下放时长标签正确', curlResult.metrics.find(metric => metric.id === 'metric-curl-lift')?.label.includes('举起') === true
  && curlResult.metrics.find(metric => metric.id === 'metric-curl-lower')?.label.includes('下放') === true,
  JSON.stringify(curlResult.metrics))
ok('弯举模板标记为只测量', templateFor('curl').findingsReady === false)
const curlPrecheck = precheckMotion({ fps: 15, frames: curlFrames, templateId: 'curl' })
ok('预检可指定弯举模板', curlPrecheck.action === 'curl' && curlPrecheck.actionConfident
  && curlPrecheck.repCount === 3, JSON.stringify(curlPrecheck))

function plankFrame(timeMs: number): MotionFrame {
  const shoulder = pointAt(0.39, 0.5)
  const elbow = pointAt(0.39, 0.62)
  const wrist = pointAt(0.31, 0.62)
  const hip = pointAt(0.5, 0.55)
  const knee = pointAt(0.545, 0.575)
  const ankle = pointAt(0.6, 0.6)
  return {
    timeMs,
    visibility: 0.95,
    points: {
      shoulder: { left: shoulder, right: shoulder },
      elbow: { left: elbow, right: elbow },
      wrist: { left: wrist, right: wrist },
      hip: { left: hip, right: hip },
      knee: { left: knee, right: knee },
      ankle: { left: ankle, right: ankle },
      heel: { left: null, right: null },
      toe: { left: null, right: null }
    }
  }
}
const plankFrames = Array.from({ length: 77 }, (_, index) => plankFrame((index + 1) * (1000 / 15)))
const holdResult = analyzeHold(plankFrames, 15)
ok('平板保持时长可测', holdResult.durationSec > 4.9 && holdResult.durationSec < 5.2, String(holdResult.durationSec))
ok('平板对齐角接近直线', holdResult.meanAlignment !== null && holdResult.meanAlignment > 175, String(holdResult.meanAlignment))
ok('平板髋部偏离接近 0', holdResult.maxHipSag !== null && holdResult.maxHipSag < 0.02, String(holdResult.maxHipSag))
const plankResult = analyzeMotion({ action: 'plank', view: 'side', fps: 15, frames: plankFrames })
ok('平板结果没有重复次数', plankResult.repCount === null)
ok('平板保持时长写入结果', plankResult.holdSeconds !== undefined && plankResult.holdSeconds > 4.8, String(plankResult.holdSeconds))
ok('平板只出测量值', plankResult.findings.length === 0
  && plankResult.metrics.some(metric => metric.id === 'metric-hold-duration'))
const lyingFrames = plankFrames.map(frame => ({
  ...frame,
  points: { ...frame.points, elbow: frame.points.hip, wrist: frame.points.knee }
}))
ok('仅身体近水平且双臂贴身时不确认平板支撑',
  classifyTemplate(lyingFrames, 15).action !== 'plank' && analyzeHold(lyingFrames, 15).durationSec === 0)

function standingFrame(timeMs: number): MotionFrame {
  const shoulder = pointAt(0.5, 0.3)
  const hip = pointAt(0.5, 0.5)
  const knee = pointAt(0.5, 0.7)
  const ankle = pointAt(0.5, 0.9)
  return {
    timeMs,
    visibility: 0.95,
    points: {
      shoulder: { left: shoulder, right: shoulder },
      hip: { left: hip, right: hip },
      knee: { left: knee, right: knee },
      ankle: { left: ankle, right: ankle },
      heel: { left: null, right: null },
      toe: { left: null, right: null }
    }
  }
}
const prepStep = 1000 / 15
const prepAndPlank = [
  ...Array.from({ length: 60 }, (_, index) => standingFrame((index + 1) * prepStep)),
  ...Array.from({ length: 90 }, (_, index) => plankFrame((61 + index) * prepStep))
]
const prepHold = analyzeHold(prepAndPlank, 15)
ok('平板保持时长不含站立准备', prepHold.durationSec > 5.9 && prepHold.durationSec < 6.1, String(prepHold.durationSec))
const prepHoldResult = analyzeMotion({ action: 'plank', view: 'side', fps: 15, frames: prepAndPlank })
const holdRange = prepHoldResult.holdRange
const holdFrame = holdRange && replayFrameAt(prepAndPlank, 15, holdRange.sampleTimeMs, holdRange)
const holdReading = holdFrame && holdRange ? measurementAt(holdFrame, { kind: 'hold', range: holdRange }) : null
ok('平板回放只用保持时长对应的实际支撑帧和肩髋踝',
  holdRange?.startMs === prepAndPlank[60].timeMs
  && holdRange.endMs === prepAndPlank.at(-1)?.timeMs
  && holdReading?.joints.join(',') === 'shoulder,hip,ankle' && holdReading.angle === prepHold.meanAlignment
  && replayFrameAt(prepAndPlank, 15, prepAndPlank[59].timeMs, holdRange) === null)
const prepPrecheck = precheckMotion({ fps: 15, frames: prepAndPlank, templateId: 'plank' })
ok('预检保持时长也只算支撑段', prepPrecheck.holdSeconds !== null
  && prepPrecheck.holdSeconds > 5.9 && prepPrecheck.holdSeconds < 6.1, JSON.stringify(prepPrecheck))
const curlFeatures = summarizeMotionFeatures(curlFrames, 15)
const plankFeatures = summarizeMotionFeatures(plankFrames, 15)
ok('弯举特征：肘角大幅往返、膝角稳定', (curlFeatures.elbowRange ?? 0) >= 60
  && (curlFeatures.kneeRange ?? 99) <= 30, JSON.stringify(curlFeatures))
ok('平板特征：近水平、髋部静止、膝角伸直', (plankFeatures.meanTrunkAngle ?? 0) >= 65
  && (plankFeatures.hipVerticalRange ?? 99) <= 0.12
  && (plankFeatures.meanKneeAngle ?? 0) >= 150, JSON.stringify(plankFeatures))
const curlAuto = classifyTemplate(curlFrames, 15)
ok('弯举可自动识别', curlAuto.action === 'curl' && curlAuto.confident, JSON.stringify(curlAuto))
const plankAuto = classifyTemplate(plankFrames, 15)
ok('平板可自动识别', plankAuto.action === 'plank' && plankAuto.confident, JSON.stringify(plankAuto))
const squatAuto = classifyTemplate(goodSquat.frames, 15)
ok('深蹲不被弯举/平板覆盖', squatAuto.action === 'squat' && squatAuto.confident, JSON.stringify(squatAuto))
const runningAuto = classifyTemplate(runningFrames, 30)
ok('仅凭步频保留跑姿建议，不给出已确认的动作',
  runningAuto.action === 'running' && !runningAuto.confident, JSON.stringify(runningAuto))
const plankPrecheck = precheckMotion({ fps: 15, frames: plankFrames, templateId: 'plank' })
ok('平板预检识别保持区间', plankPrecheck.action === 'plank' && plankPrecheck.holdSeconds !== null,
  JSON.stringify(plankPrecheck))
const plankFrontPrecheck = precheckMotion({ fps: 15, frames: plankFrames.map(frame => ({ ...frame,
  points: { ...frame.points, shoulder: { left: pointAt(0.45, 0.5), right: pointAt(0.55, 0.5) },
    hip: { left: pointAt(0.47, 0.6), right: pointAt(0.53, 0.6) } } })), templateId: 'plank' })
ok('平板正面视角交给用户确认侧面', plankFrontPrecheck.verdict === 'view-unclear'
  && plankFrontPrecheck.suggestedView === 'side', JSON.stringify(plankFrontPrecheck))
const plankFrontFrames = plankFrames.map(frame => ({
  ...frame,
  points: {
    ...frame.points,
    shoulder: { left: pointAt(0.34, 0.5), right: pointAt(0.44, 0.5) },
    hip: { left: pointAt(0.45, 0.55), right: pointAt(0.55, 0.55) },
    knee: { left: pointAt(0.49, 0.575), right: pointAt(0.59, 0.575) },
    ankle: { left: pointAt(0.55, 0.6), right: pointAt(0.65, 0.6) }
  }
})) as MotionFrame[]
const autoFrontPlank = precheckMotion({ fps: 15, frames: plankFrontFrames })
ok('自动识别平板也要确认侧面', autoFrontPlank.verdict === 'view-unclear'
  && autoFrontPlank.action === 'plank' && autoFrontPlank.suggestedView === 'side',
  JSON.stringify(autoFrontPlank))

ok('模板 id 唯一', new Set(MOTION_TEMPLATES.map(template => template.id)).size === MOTION_TEMPLATES.length)
ok('可分析动作列表包含弯举与平板', visibleTemplates().some(template => template.id === 'curl')
  && visibleTemplates().some(template => template.id === 'plank'))
for (const template of MOTION_TEMPLATES.filter(item => item.kind === 'reps')) {
  ok(`计数模板 ${template.id} 有分段规则`, repRuleForTemplate(template) !== null)
}
for (const template of findingsTemplates()) {
  ok(`关注项模板 ${template.id} 至少有一条 finding 规则`,
    rulesFor(template.id, 'side').some(rule => rule.output === 'finding'))
}
for (const template of MOTION_TEMPLATES.filter(item => !item.findingsReady && item.views.length)) {
  ok(`${template.id} 不出 finding`, template.views.every(view =>
    rulesFor(template.id, view).every(rule => rule.output === 'metric')))
}
ok('未登记动作有兜底标签', templateFor('mystery').id === 'mystery' && templateFor('').label === '未识别动作')
ok('未知动作规则为空', rulesFor('mystery', 'side').length === 0)
ok('模板注册表自检为空', motionTemplateProblems().length === 0, motionTemplateProblems().join('；'))
ok('兜底模板不冒充深蹲模式', templateFor('mystery').pattern === undefined)

// 弱弯举：肘角只往返 75°、膝盖在动、躯干前倾 → 只够候选分，不应自称认准了
function weakCurlFrame(timeMs: number, elbowAngle: number): MotionFrame {
  const swing = Math.sin(timeMs / 260)
  const shoulder = pointAt(0.42, 0.3)
  const hip = pointAt(0.62 + swing * 0.02, 0.5)
  const knee = pointAt(0.66 + swing * 0.1, 0.66 + swing * 0.12)
  const ankle = pointAt(0.7, 0.95)
  const elbow = pointAt(hip.x + 0.02, hip.y + 0.08)
  const theta = (-90 + elbowAngle) * Math.PI / 180
  const wrist = pointAt(elbow.x + 0.14 * Math.cos(theta), elbow.y + 0.14 * Math.sin(theta))
  return {
    timeMs,
    visibility: 0.95,
    points: {
      shoulder: { left: shoulder, right: shoulder },
      elbow: { left: elbow, right: elbow },
      wrist: { left: wrist, right: wrist },
      hip: { left: hip, right: hip },
      knee: { left: knee, right: knee },
      ankle: { left: ankle, right: ankle },
      heel: { left: null, right: null },
      toe: { left: null, right: null }
    }
  }
}
function weakCurlAngleAt(ms: number): number {
  const cycle = 1200
  const phase = ms % cycle
  if (phase < 200) return 135
  if (phase < 600) return 135 - (135 - 60) * ((phase - 200) / 400)
  if (phase < 900) return 60
  return 60 + (135 - 60) * ((phase - 900) / 300)
}
const weakCurlFrames = Array.from({ length: 60 }, (_, index) =>
  weakCurlFrame((index + 1) * (1000 / 15), weakCurlAngleAt((index + 1) * (1000 / 15))))
const weakCurlAuto = classifyTemplate(weakCurlFrames, 15)
ok('特征不够强的弯举只给候选、不自称认准', weakCurlAuto.action === 'curl' && weakCurlAuto.confident === false,
  JSON.stringify(weakCurlAuto))
const weakCurlPrecheck = precheckMotion({ fps: 15, frames: weakCurlFrames })
ok('弱弯举预检落在弯举而不是深蹲', weakCurlPrecheck.action === 'curl', JSON.stringify(weakCurlPrecheck))
ok('不确定的预检文案用的是实际模板名，不写死深蹲',
  weakCurlPrecheck.reasons.some(reason => reason.includes('弯举'))
  && !weakCurlPrecheck.reasons.some(reason => reason.includes('深蹲')), JSON.stringify(weakCurlPrecheck.reasons))

// 膝角测不到（脚踝出画）时留空，不拿髋角顶替。
// 这一段合成序列是膝主导的，硬拉的髋角不跨过分段阈值、数不出重复，
// 所以直接在 analyzeRep 上验这条不变量：主关节读髋角，膝盖单独读，读不到就是 null。
const noAnkleFrames = deadliftSeries.frames.map(frame => ({
  ...frame,
  points: { ...frame.points, ankle: { left: null, right: null } }
})) as MotionFrame[]
const noAnkleRep = analyzeRep(
  noAnkleFrames,
  { startMs: noAnkleFrames[0].timeMs, endMs: noAnkleFrames[noAnkleFrames.length - 1].timeMs },
  1, 15, 'deadlift'
)
ok('单次摘要里主关节仍可测且膝角为空',
  noAnkleRep.primaryJoint === 'hip' && noAnkleRep.bottomPrimaryAngle !== null && noAnkleRep.bottomKneeAngle === null,
  JSON.stringify({ joint: noAnkleRep.primaryJoint, primary: noAnkleRep.bottomPrimaryAngle, knee: noAnkleRep.bottomKneeAngle }))


console.log('\n39. 最低点自遮挡：冻结而不是丢弃半次行程')
// 实测 sit-to-stand.mp4 在最低点 kneeVisibility 掉到 0.4926，旧实现立即 clearMovement → 真实视频恒计 0 次
const occlRule = { neutral: 172, bottom: 95, hysteresis: 8, minStageMs: 200, minRepMs: 500, maxStageMs: 8000, minVisibility: 0.5 }
function occlusionFixture(maxOcclusionMs?: number) {
  const machine = createRepMachine(maxOcclusionMs === undefined ? occlRule : { ...occlRule, maxOcclusionMs })
  let ts = 0
  const feed = (angle: number | null, visibility: number, frames: number) => {
    for (let i = 0; i < frames; i++) { ts += 67; machine.feed(angle, visibility, ts) }
  }
  feed(172, 0.95, 8)          // 起始位确认
  feed(90, 0.95, 8)           // 下降到底部，end 区已确认
  feed(80, 0.45, 12)          // 底部自遮挡 ≈800ms，角度算得出但可见度低
  feed(172, 0.95, 8)          // 起身回位
  return machine.snapshot().count
}
ok('底部自遮挡 800ms 仍计满一次', occlusionFixture() === 1)
ok('宽限期设 0 复现旧行为（计 0）', occlusionFixture(0) === 0)
ok('超宽限期的长遮挡放弃该次', (() => {
  const machine = createRepMachine(occlRule)
  let ts = 0
  const feed = (angle: number | null, visibility: number, frames: number) => {
    for (let i = 0; i < frames; i++) { ts += 67; machine.feed(angle, visibility, ts) }
  }
  feed(172, 0.95, 8); feed(90, 0.95, 8); feed(80, 0.45, 30); feed(172, 0.95, 8)
  return machine.snapshot().count === 0
})())
ok('算不出角仍硬中断（防幻影计数保证未被削弱）', (() => {
  const machine = createRepMachine(occlRule)
  let ts = 0
  const feed = (angle: number | null, visibility: number, frames: number) => {
    for (let i = 0; i < frames; i++) { ts += 67; machine.feed(angle, visibility, ts) }
  }
  feed(172, 0.95, 8); feed(90, 0.95, 8); feed(null, 0.95, 1); feed(172, 0.95, 8)
  return machine.snapshot().count === 0
})())

console.log('\n41. rep 间一致性：旗舰例子「第 5 次 112° vs 前 4 次 88°」')
const driftReps = [88, 88, 88, 88, 112].map((angle, index) => baseRep({
  index: index + 1, bottomKneeAngle: angle, bottomMs: 500 + index * 2000, visibilityMean: 0.9
}))
const cnRules = consistencyRulesFor('squat')
const romRule = cnRules.find(rule => rule.id === 'SQ-CN-01')!
const romHits = romRule.evaluate({ action: 'squat', view: 'side', fps: 15, reps: driftReps, viewConfidence: 0.9 }) as MotionAnalysisFinding[]
ok('幅度衰减命中且只出一条聚合 finding', romHits.length === 1)
ok('文案含第 5 次与前 4 次均值', romHits[0].detail.includes('第 5 次') && romHits[0].detail.includes('前 4 次平均 88°'))
ok('实测值取该次角度 112', romHits[0].measured === 112)
ok('时间戳指向首个受影响 rep 的最低点', romHits[0].timeMs === driftReps[4].bottomMs)
ok('出处如实标注为项目自定义口径', romHits[0].sourceLabel.includes('项目自定义') && romHits[0].sourceLabel.includes('未经标注样本校准'))
ok('置信度在 0–1 且非零', (romHits[0].confidence ?? 0) > 0 && (romHits[0].confidence ?? 0) <= 1)
const stableReps = [88, 88, 88, 88, 90].map((angle, index) => baseRep({ index: index + 1, bottomKneeAngle: angle }))
ok('稳定组不误报', (romRule.evaluate({ action: 'squat', view: 'side', fps: 15, reps: stableReps }) as MotionAnalysisFinding[]).length === 0)
ok('前序不足 2 次不判定', (romRule.evaluate({ action: 'squat', view: 'side', fps: 15, reps: driftReps.slice(0, 2) }) as MotionAnalysisFinding[]).length === 0)
// 中位数抗单次异常：第 2 次异常浅，第 5 次回到正常不应被判衰减
const outlierReps = [88, 130, 88, 88, 90].map((angle, index) => baseRep({ index: index + 1, bottomKneeAngle: angle }))
ok('判定用中位数，单次异常不污染基线', (romRule.evaluate({ action: 'squat', view: 'side', fps: 15, reps: outlierReps }) as MotionAnalysisFinding[]).length === 0)
const tempoReps = [600, 600, 600, 1200].map((ms, index) => baseRep({ index: index + 1, eccentricMs: ms }))
ok('节奏一致性下降命中', (cnRules.find(r => r.id === 'SQ-CN-02')!.evaluate({ action: 'squat', view: 'side', fps: 15, reps: tempoReps }) as MotionAnalysisFinding[]).length === 1)
const lockoutReps = [172, 172, 172, 158].map((angle, index) => baseRep({ index: index + 1, endHipAngle: angle }))
ok('硬拉锁定完整度下降命中', (consistencyRulesFor('deadlift').find(r => r.id === 'DL-CN-01')!.evaluate({ action: 'deadlift', view: 'side', fps: 15, reps: lockoutReps }) as MotionAnalysisFinding[]).length === 1)
ok('跑步不做 rep 间一致性', consistencyRulesFor('running').length === 0)
// 上限：10 次持续漂移也只能占一条 finding，不能吃光服务端 20 条配额
const manyDrift = [88, 88, 95, 100, 105, 110, 115, 120, 125, 130].map((angle, index) => baseRep({ index: index + 1, bottomKneeAngle: angle }))
ok('多次漂移仍只出一条，守住 20 条上限', (romRule.evaluate({ action: 'squat', view: 'side', fps: 15, reps: manyDrift }) as MotionAnalysisFinding[]).length === 1)
ok('单条文案远低于 4000 字符上限', JSON.stringify(romHits[0]).length < 4000)
ok('finding 置信度可随 findings 一起过服务端（无模式 JSON）', (() => {
  const payload = JSON.stringify({ findings: romHits, metrics: [] })
  return payload.includes('"confidence"') && payload.length < 4000
})())
ok('绝对阈值规则也带置信度', valgusFindings[0].confidence !== undefined)
ok('规则版本已升到 v4', MOTION_RULES_VERSION === 'motion-analysis-rules-v4')

console.log('\n42. 置信度推导：质量/视角/幅度/基线四环')
ok('关键点质量差则置信度低', findingConfidence({ repVisibilityMean: 0.3, viewConfidence: 0.9, measured: 112, threshold: 88, scale: 15, priorCount: 4 })
  < findingConfidence({ repVisibilityMean: 0.95, viewConfidence: 0.9, measured: 112, threshold: 88, scale: 15, priorCount: 4 }))
ok('前序次数越多基线越强', findingConfidence({ repVisibilityMean: 0.9, viewConfidence: 0.9, measured: 112, threshold: 88, scale: 15, priorCount: 2 })
  < findingConfidence({ repVisibilityMean: 0.9, viewConfidence: 0.9, measured: 112, threshold: 88, scale: 15, priorCount: 4 }))
ok('缺失输入按保守值而非高置信', findingConfidence({ measured: null, threshold: 0, scale: 0 }) <= 0.5)
ok('置信度恒在 0–1', [0, 0.2, 0.5, 1].every(quality =>
  [0, 0.5, 1].every(view => {
    const value = findingConfidence({ repVisibilityMean: quality, viewConfidence: view, measured: 200, threshold: 0, scale: 1, priorCount: 9 })
    return value >= 0 && value <= 1
  })))

console.log('\n44. 统一事件流：因果性与两模式摘要一致')
const evFrames = buildSquatSeries({ reps: 3 }).frames
const evRule = repRuleFor(configForName('深蹲')!, 'offline')
const evResult = eventsFromFrames(evFrames, evRule, 'knee')
ok('离线事件流产出 3 次 rep-complete', evResult.events.filter(e => e.type === 'rep-complete').length === 3)
ok('rep-complete 带 interval 与序号', evResult.events.filter(e => e.type === 'rep-complete').every(e => e.type === 'rep-complete' && e.interval.endMs > e.interval.startMs && e.index > 0))
ok('事件流含相位与幅度变化', evResult.events.some(e => e.type === 'phase-change') && evResult.events.some(e => e.type === 'amplitude-change'))
ok('事件时间戳单调不减', evResult.events.every((e, i) => i === 0 || e.ts >= evResult.events[i - 1].ts))
const withSummary = eventsFromFrames(evFrames, evRule, 'knee', (frames, interval, index) => {
  const repFrames = frames.filter(f => f.timeMs >= interval.startMs && f.timeMs <= interval.endMs)
  return baseRep({ index, startMs: interval.startMs, endMs: interval.endMs, bottomMs: repFrames[0]?.timeMs ?? interval.startMs })
})
ok('传入 analyzeRep 时摘要随事件带出', withSummary.events.filter(e => e.type === 'rep-complete').every(e => e.type === 'rep-complete' && e.summary !== null))
const buffer = createFrameBuffer(5)
for (let i = 0; i < 10; i++) buffer.push({ ...evFrames[0], timeMs: i * 67 })
ok('环形缓冲守住上限', buffer.all().length === 5)
ok('缓冲按起始时间切片供 rep 摘要用', buffer.since(400).length === 4)
ok('三区口径与状态机一致', (() => {
  const thresholds = thresholdsFor(evRule)
  return zoneFor(172, thresholds) === 'start' && zoneFor(90, thresholds) === 'end' && zoneFor(133, thresholds) === 'between'
})())

console.log('\n48. 阈值单一来源：展示层不再重算状态机公式')
const thresholdCounter = useRepCounter(repRuleFor(configForName('深蹲')!, 'realtime'))
const expectedMid = (172 + 95) / 2
ok('未校准时低阈值 = 中位 - 迟滞', Math.abs(thresholdCounter.lowThreshold.value - (expectedMid - 8)) < 1e-9)
ok('未校准时高阈值 = 中位 + 迟滞', Math.abs(thresholdCounter.highThreshold.value - (expectedMid + 8)) < 1e-9)
ok('快照阈值与展示阈值一致', thresholdCounter.thresholds.value.low === thresholdCounter.lowThreshold.value
  && thresholdCounter.thresholds.value.high === thresholdCounter.highThreshold.value)
ok('深蹲方向为 decreasing（bottom < neutral）', thresholdCounter.thresholds.value.increasing === false)
const elbowCfg = configForName('站姿弯举')!
ok('弯举方向同样为 decreasing', repRuleFor(elbowCfg, 'realtime').bottom < repRuleFor(elbowCfg, 'realtime').neutral)
const pureMachine = createRepMachine(repRuleFor(configForName('深蹲')!, 'realtime'))
ok('纯状态机与 Vue 包装阈值逐位相同', pureMachine.snapshot().thresholds.low === thresholdCounter.lowThreshold.value
  && pureMachine.snapshot().thresholds.high === thresholdCounter.highThreshold.value)
ok('事件流三区口径与状态机阈值一致', (() => {
  const rule = repRuleFor(configForName('深蹲')!, 'realtime')
  const t = thresholdsFor(rule)
  const snap = pureMachine.snapshot().thresholds
  return Math.abs(t.low - snap.low) < 1e-9 && Math.abs(t.high - snap.high) < 1e-9 && t.increasing === snap.increasing
})())

console.log('\n49. 同一序列的实时计数和离线测量')
const paritySeries = buildSquatSeries({ reps: 4, bottomKnee: 95 })
const parityOffline = analyzeMotion({ ...paritySeries, view: 'side' })
const parityRule = repRuleFor(configForName('深蹲')!, 'offline')
const parityEvents = eventsFromFrames(paritySeries.frames, parityRule, 'knee',
  (frames, interval, index) => analyzeRep(frames, interval, index, paritySeries.fps, 'squat'))
ok('离线摘要次数与 repCount 一致', (parityOffline.reps?.length ?? 0) === parityOffline.repCount)
ok('事件流产出的摘要次数一致', parityEvents.intervals.length === (parityOffline.reps?.length ?? -1))
ok('同一合成序列两路计数和底部角度一致，离线节奏使用测量阶段', (() => {
  const complete = parityEvents.events.filter(event => event.type === 'rep-complete')
  if (complete.length !== (parityOffline.reps?.length ?? -1)) return false
  return complete.every((event, index) => {
    if (event.type !== 'rep-complete' || !event.summary) return false
    const offline = parityOffline.reps![index]
    const kneeClose = event.summary.bottomKneeAngle === null || offline.bottomKneeAngle === null
      ? event.summary.bottomKneeAngle === offline.bottomKneeAngle
      : Math.abs(event.summary.bottomKneeAngle - offline.bottomKneeAngle) <= 3
    const phases = offline.phases
    const tempoFromPhases = phases?.startMs != null && phases.bottomMs != null
      && offline.eccentricMs === phases.bottomMs - phases.startMs
    const visibilityClose = event.summary.visibilityMean === null || offline.visibilityMean === null
      ? event.summary.visibilityMean === offline.visibilityMean
      : Math.abs(event.summary.visibilityMean - offline.visibilityMean) <= 0.05
    return kneeClose && tempoFromPhases && visibilityClose && event.summary.phases === undefined
  })
})())
ok('analyzeMotion 现在带回逐帧角度序列', (parityOffline.angles?.length ?? 0) === paritySeries.frames.length)
ok('逐帧序列含膝/髋/躯干三个角度', (parityOffline.angles ?? []).every(a => 'kneeAngle' in a && 'hipAngle' in a && 'trunkAngle' in a))
ok('每次 rep 摘要带 visibilityMean', (parityOffline.reps ?? []).every(rep => rep.visibilityMean !== null))
// 一致性规则只在已完成 rep 上跑 → 因果安全：第 N 次结束后才可能出现结论
const causalReps = [88, 88, 88, 112].map((angle, index) => baseRep({ index: index + 1, bottomKneeAngle: angle }))
ok('因果性：前 3 次结束时还看不到第 4 次的衰减结论',
  (consistencyRulesFor('squat').find(r => r.id === 'SQ-CN-01')!
    .evaluate({ action: 'squat', view: 'side', fps: 15, reps: causalReps.slice(0, 3) }) as MotionAnalysisFinding[]).length === 0)
ok('因果性：第 4 次结束后才出现衰减结论',
  (consistencyRulesFor('squat').find(r => r.id === 'SQ-CN-01')!
    .evaluate({ action: 'squat', view: 'side', fps: 15, reps: causalReps }) as MotionAnalysisFinding[]).length === 1)

console.log('\n51. 运动学：SG 求导、固定侧别与指标')
const maxAbs = (values: number[]) => values.length ? Math.max(...values.map(value => Math.abs(value))) : NaN

// 线性斜坡：理想一阶导 50，二阶导 0
const rampSamples = Array.from({ length: 40 }, (_, index) => ({
  timeMs: Math.round(index * (1000 / 15)),
  value: 100 + 50 * (index / 15)
}))
const rampDerived = savitzkyGolay(rampSamples, { windowSec: 0.5, order: 2, minPoints: 5, maxGapMs: 200 })
const rampVelocities = rampDerived.map(row => row.velocity).filter((value): value is number => value !== null)
const rampAccelerations = rampDerived.map(row => row.acceleration).filter((value): value is number => value !== null)
ok('线性斜坡一阶导 ≈ 50°/s', rampVelocities.length > 20
  && maxAbs(rampVelocities.map(value => value - 50)) < 3,
  `n=${rampVelocities.length} maxErr=${maxAbs(rampVelocities.map(value => value - 50))}`)
ok('线性斜坡二阶导 ≈ 0', rampAccelerations.length > 10 && maxAbs(rampAccelerations) < 8,
  `n=${rampAccelerations.length} max=${maxAbs(rampAccelerations)}`)

// 0.5Hz 正弦：理论峰值 20π ≈ 62.8°/s、20π² ≈ 197.4°/s²
const sineSamples = Array.from({ length: 61 }, (_, index) => {
  const seconds = index / 15
  return {
    timeMs: Math.round(index * (1000 / 15)),
    value: 100 + 20 * Math.sin(2 * Math.PI * 0.5 * seconds)
  }
})
const sineDerived = savitzkyGolay(sineSamples, { windowSec: 0.5, order: 2, minPoints: 5, maxGapMs: 200 })
const sineVelocityPeak = maxAbs(sineDerived.map(row => row.velocity ?? 0))
const sineAccelerationPeak = maxAbs(sineDerived.map(row => row.acceleration ?? 0))
const expectedVelocity = 20 * Math.PI
const expectedAcceleration = 20 * Math.PI * Math.PI
ok('正弦峰值角速度在 ±25% 内', Math.abs(sineVelocityPeak - expectedVelocity) / expectedVelocity < 0.25,
  `${sineVelocityPeak.toFixed(1)} vs ${expectedVelocity.toFixed(1)}`)
ok('正弦峰值角加速度在 ±30% 内', Math.abs(sineAccelerationPeak - expectedAcceleration) / expectedAcceleration < 0.3,
  `${sineAccelerationPeak.toFixed(1)} vs ${expectedAcceleration.toFixed(1)}`)

// 缺口：不插值、不跨段
const gapSamples = Array.from({ length: 30 }, (_, index) => ({
  timeMs: index * 67,
  value: 100 + index
}))
for (let index = 12; index < 18; index++) gapSamples[index].value = null
const gapDerived = savitzkyGolay(gapSamples, { windowSec: 0.5, order: 2, minPoints: 5, maxGapMs: 200 })
ok('缺口内没有速度/加速度', gapDerived.slice(12, 18).every(row => row.velocity === null && row.acceleration === null))
ok('缺口两侧仍能求导', gapDerived[10].velocity !== null && gapDerived[21].velocity !== null)

// 精确角度：运动学不能吃取整后的 1° 量化
const exactTarget = 100.4
const exactRadians = exactTarget * Math.PI / 180
const exactPoint = { x: Math.cos(exactRadians), y: Math.sin(exactRadians) }
const exactValue = angleAtExact({ x: 1, y: 0 }, { x: 0, y: 0 }, exactPoint)
ok('精确角度不取整', exactValue !== null && Math.abs(exactValue - exactTarget) < 1e-6, String(exactValue))
ok('展示角度仍取整', angleAt({ x: 1, y: 0 }, { x: 0, y: 0 }, exactPoint) === Math.round(exactTarget))
const exactTrunk = trunkAngleAt(
  { x: Math.sin(Math.PI / 6), y: -Math.cos(Math.PI / 6), visibility: 0.9 },
  { x: 0, y: 0, visibility: 0.9 }
)
ok('精确躯干角不取整', exactTrunk !== null && Math.abs(exactTrunk - 30) < 1e-6, String(exactTrunk))

// 深蹲合成序列：符号、逐次峰值与归一化线运动学
const kinematics = computeKinematics({
  frames: goodSquat.frames,
  action: 'squat',
  fps: goodSquat.fps,
  reps: goodResult.reps ?? []
})
ok('深蹲序列产出运动学', kinematics !== null)
ok('三个关节都有序列', kinematics?.joints.length === 3)
ok('主关节为膝', kinematics?.primaryJoint === 'knee')
const kneeKinematics = kinematics?.joints.find(joint => joint.joint === 'knee') ?? null
ok('固定一侧而不是逐帧切换', kneeKinematics?.side === 'left' || kneeKinematics?.side === 'right')
ok('运动学版本写入', kinematics?.version === MOTION_KINEMATICS_VERSION)
ok('平滑窗口与配置一致', kinematics?.quality.windowSec === KINEMATICS_CONFIG.windowSec)
ok('analyzeMotion 带回实际 fps', goodResult.fps === goodSquat.fps)
ok('analyzeMotion 带回运动学', goodResult.kinematics?.version === MOTION_KINEMATICS_VERSION)

const nearestKneeSample = (timeMs: number): MotionKinematicsSample | null =>
  (kneeKinematics?.samples ?? []).reduce<MotionKinematicsSample | null>(
    (best, sample) => Math.abs(sample.timeMs - timeMs) < Math.abs((best?.timeMs ?? Infinity) - timeMs) ? sample : best,
    null
  )
const firstRep = goodResult.reps?.[0]
const descentSample = firstRep ? nearestKneeSample((firstRep.startMs + firstRep.bottomMs) / 2) : null
const ascentSample = firstRep ? nearestKneeSample((firstRep.bottomMs + firstRep.endMs) / 2) : null
ok('下降段角速度为负（屈曲）', descentSample !== null && descentSample.angularVelocity !== null
  && descentSample.angularVelocity < 0, String(descentSample?.angularVelocity))
ok('上升段角速度为正（伸展）', ascentSample !== null && ascentSample.angularVelocity !== null
  && ascentSample.angularVelocity > 0, String(ascentSample?.angularVelocity))
ok('逐次运动学与 repCount 对得上', kinematics?.reps.length === goodResult.repCount,
  `${kinematics?.reps.length} vs ${goodResult.repCount}`)
ok('每次重复都有起身峰值角速度', (kinematics?.reps ?? []).every(rep => rep.peakExtensionVelocity !== null))
ok('髋部归一化线运动学可用', kinematics?.linear !== null && kinematics?.linear?.unit === '躯干长/秒'
  && kinematics?.linear?.samples.some(sample => sample.velocity !== null))

const kinMetrics = kinematicsMetrics(kinematics, 'squat')
ok('运动学指标带峰值角速度', kinMetrics.some(metric => metric.id === 'kin-peak-angular-velocity'))
ok('运动学指标带起身峰值角速度', kinMetrics.some(metric => metric.id === 'kin-concentric-peak-angular-velocity'))
ok('两次以上出现组内峰值变化', kinMetrics.some(metric => metric.id === 'kin-rep-peak-change'))
ok('运动学指标带归一化线速度', kinMetrics.some(metric => metric.id === 'kin-linear-peak-velocity'))
ok('运动学指标统一前缀', kinMetrics.every(metric => isKinematicsMetric(metric)))
ok('运动学不产生关注项', goodResult.findings.length === 0)
ok('分析结果里的运动学指标可被过滤出来', goodResult.metrics.some(metric => isKinematicsMetric(metric))
  && goodResult.metrics.filter(isKinematicsMetric).every(metric => metric.id.startsWith('kin-')))

// 左右可见度交替时仍然整段固定一侧
const flippedFrames: MotionFrame[] = goodSquat.frames.map((frame, index) => {
  const leftVisibility = index % 2 === 0 ? 0.95 : 0.55
  const rightVisibility = index % 2 === 0 ? 0.55 : 0.95
  const withVisibility = (point: { x: number; y: number; visibility: number } | null, visibility: number) =>
    point ? { ...point, visibility } : null
  return {
    ...frame,
    points: {
      shoulder: {
        left: withVisibility(frame.points.shoulder.left, leftVisibility),
        right: withVisibility(frame.points.shoulder.right, rightVisibility)
      },
      hip: {
        left: withVisibility(frame.points.hip.left, leftVisibility),
        right: withVisibility(frame.points.hip.right, rightVisibility)
      },
      knee: {
        left: withVisibility(frame.points.knee.left, leftVisibility),
        right: withVisibility(frame.points.knee.right, rightVisibility)
      },
      ankle: {
        left: withVisibility(frame.points.ankle.left, leftVisibility),
        right: withVisibility(frame.points.ankle.right, rightVisibility)
      },
      heel: frame.points.heel,
      toe: frame.points.toe
    }
  }
})
const flippedKinematics = computeKinematics({ frames: flippedFrames, action: 'squat', fps: goodSquat.fps, reps: [] })
const flippedKnee = flippedKinematics?.joints.find(joint => joint.joint === 'knee') ?? null
ok('可见度左右交替时仍固定一侧', flippedKnee?.side === 'left' || flippedKnee?.side === 'right')
ok('固定侧别后仍有有效角速度', flippedKnee?.samples.some(sample => sample.angularVelocity !== null) === true)

// 跑姿：只出全程角量，不生成逐次峰值
const runningKinematics = computeKinematics({ frames: runningFrames, action: 'running', fps: 30, reps: [] })
ok('跑姿也能算角速度', runningKinematics !== null
  && runningKinematics.joints.some(joint => joint.samples.some(sample => sample.angularVelocity !== null)))
ok('跑姿不生成逐次峰值', runningKinematics?.reps.length === 0)

// 短序列与空输入：不编造
ok('过短序列不编造运动学', computeKinematics({
  frames: goodSquat.frames.slice(0, 3), action: 'squat', fps: goodSquat.fps, reps: []
}) === null)
ok('空输入不抛错', computeKinematics({ frames: [], action: 'squat', fps: 15, reps: [] }) === null)
ok('无运动学时指标为空', kinematicsMetrics(null, 'squat').length === 0)

console.log('\n54. 端侧分析超时降级：首帧预算放宽、1080p 缩帧、超时错误可识别')
ok('首帧预算大于常规帧', POSE_FIRST_DETECT_TIMEOUT_MS > POSE_DETECT_TIMEOUT_MS)
ok('常规帧预算不低于 8 秒', POSE_DETECT_TIMEOUT_MS >= 8000)
ok('Worker 初始化有独立超时，且不短于首帧预算',
  POSE_INIT_TIMEOUT_MS >= POSE_FIRST_DETECT_TIMEOUT_MS)
ok('1080p 缩到 960 宽并保留 16:9',
  JSON.stringify(poseInputSize(1920, 1080)) === JSON.stringify({ width: 960, height: 540 }),
  JSON.stringify(poseInputSize(1920, 1080)))
ok('竖屏 4K 只按宽度缩', poseInputSize(2160, 3840)?.width === POSE_INPUT_MAX_WIDTH)
ok('已在阈值内的相机帧不重复缩放',
  poseInputSize(640, 480) === null && poseInputSize(POSE_INPUT_MAX_WIDTH, 720) === null)
ok('尺寸非法时返回 null', poseInputSize(0, 0) === null && poseInputSize(Number.NaN, 480) === null)
ok('超时错误可识别', isPoseTimeoutError(new PoseTimeoutError()))
ok('跨线程丢失原型链后仍按 name 识别',
  isPoseTimeoutError(Object.assign(new Error('姿态推理超时'), { name: 'PoseTimeoutError' })))
ok('普通错误不误判为超时', !isPoseTimeoutError(new Error('模型初始化失败')))

console.log('\n57. Motion Engine V2 · M1 共享特征与姿态质量')
const m1Series = buildMotionFeatureSeries(goodSquat.frames, goodSquat.fps)
ok('特征序列与输入帧一一对应', m1Series.frames.length === goodSquat.frames.length)
ok('特征序列带版本号与尺度基准', m1Series.version.length > 0 && m1Series.scale.torsoLengthMedian !== null,
  JSON.stringify(m1Series.scale))
ok('真实几何的质量统计可用', m1Series.quality.usableRatio > 0.9 && m1Series.quality.meanReliability > 0.5,
  JSON.stringify(m1Series.quality))
const angleParity = m1Series.frames.every((frame, index) => {
  const measured = measureJointAngle(goodSquat.frames[index], 'knee').angle
  return measured === null ? frame.kneeAngle === null : frame.kneeAngle !== null && Math.round(frame.kneeAngle) === measured
})
ok('关节角口径与现有测量函数一致', angleParity)
const hipHeightVsKnee = pearson(
  m1Series.frames.map(frame => frame.hipHeightNorm),
  m1Series.frames.map(frame => frame.kneeAngle)
)
ok('髋部归一化高度与膝角同向（蹲得越深髋越低）', hipHeightVsKnee !== null && hipHeightVsKnee > 0.9, String(hipHeightVsKnee))
const kneeVelocity = m1Series.frames.map(frame => frame.kneeVelocity).filter((value): value is number => value !== null)
ok('Savitzky–Golay 角速度非空且量级合理',
  kneeVelocity.length > 10 && Math.max(...kneeVelocity.map(Math.abs)) > 50,
  JSON.stringify({ count: kneeVelocity.length, peak: Math.round(Math.max(...kneeVelocity.map(Math.abs))) }))

const teleported = goodSquat.frames.map((frame, index) => index === 20
  ? { ...frame, points: { ...frame.points, knee: { left: pointAt(0.8, 0.6), right: pointAt(0.8, 0.6) } } }
  : frame)
const teleportQuality = assessPoseQuality(teleported, 15)
ok('关键点瞬跳会拉低该帧可靠性',
  teleportQuality.reliability[20] < (teleportQuality.reliability[19] ?? 1) * 0.6,
  JSON.stringify({ at: teleportQuality.reliability[20], previous: teleportQuality.reliability[19] }))

const stretched = goodSquat.frames.map((frame, index) => index > 40
  ? {
      ...frame,
      points: {
        ...frame.points,
        ankle: {
          left: pointAt(frame.points.ankle.left!.x, frame.points.ankle.left!.y + 0.1),
          right: pointAt(frame.points.ankle.right!.x, frame.points.ankle.right!.y + 0.1)
        }
      }
    }
  : frame)
const cleanShank = assessPoseQuality(goodSquat.frames, 15).summary.boneStability.shankLeft
const stretchedQuality = assessPoseQuality(stretched, 15)
ok('骨长突变计入稳定性指标', stretchedQuality.summary.boneStability.shankLeft > cleanShank * 2,
  JSON.stringify({ clean: cleanShank, stretched: stretchedQuality.summary.boneStability.shankLeft }))

const gapped = goodSquat.frames.filter(frame => frame.timeMs < 1000 || frame.timeMs > 2200)
const gappedQuality = assessPoseQuality(gapped, 15)
ok('推理缺口被切段记录',
  gappedQuality.summary.gaps.length >= 1 && gappedQuality.summary.problems.some(problem => problem.includes('缺口')),
  JSON.stringify(gappedQuality.summary.gaps))

const triangleTimes = Array.from({ length: 20 }, (_, index) => index * 100)
const triangle = triangleTimes.map((_, index) => index % 3 === 1 ? 1 : 0)
ok('峰检测找出全部三角波峰', findPeaks(triangle, triangleTimes, { direction: 'max' }).length === 6,
  String(findPeaks(triangle, triangleTimes, { direction: 'max' }).length))
ok('峰位置落在波峰上', findPeaks(triangle, triangleTimes, { direction: 'max' }).every(peak => peak.value === 1))
const holedTriangle = triangle.map((value, index) => index >= 6 && index <= 8 ? null : value)
ok('缺口两侧不跨段比较', findPeaks(holedTriangle, triangleTimes, { direction: 'max' }).length === 5,
  String(findPeaks(holedTriangle, triangleTimes, { direction: 'max' }).length))
ok('显著度过滤掉小起伏',
  findPeaks(triangle.map((value, index) => value + (index % 2 ? 0.05 : -0.05)), triangleTimes,
    { direction: 'max', minProminence: 0.5 }).length === 6)

const rising = [1, 2, 3, 4, 5, 6, 7, 8]
ok('同步信号相关系数为 +1', pearson(rising, rising) === 1)
ok('反相信号相关系数为 -1', pearson(rising, rising.map(value => -value)) === -1)
ok('缺测样本被跳过而不是按 0 计算',
  pearson([1, null, 3, null, 5], [1, 100, 3, 100, 5]) === 1)
ok('交替相位滞后可检出', laggedAlternation(
  [0, 1, 0, -1, 0, 1, 0, -1, 0, 1, 0, -1],
  [0, -1, 0, 1, 0, -1, 0, 1, 0, -1, 0, 1]
).r !== null && laggedAlternation(
  [0, 1, 0, -1, 0, 1, 0, -1, 0, 1, 0, -1],
  [0, -1, 0, 1, 0, -1, 0, 1, 0, -1, 0, 1]
).r! < -0.9)

const idleFrame = (timeMs: number) => legFrame(timeMs, 172, 5, false)
const idleHead = Array.from({ length: 30 }, (_, index) => idleFrame(index * (1000 / 15)))
const motionBody = buildSquatSeries({ reps: 2 }).frames.map(frame => ({
  ...frame,
  timeMs: frame.timeMs + 2000
}))
const motionEnd = motionBody[motionBody.length - 1].timeMs
const idleTail = Array.from({ length: 30 }, (_, index) => idleFrame(motionEnd + (index + 1) * (1000 / 15)))
const windowedInput = [...idleHead, ...motionBody, ...idleTail]
const activeResult = detectActiveWindows(windowedInput, 15)
ok('活跃区间能切掉片头/片尾的静止段',
  activeResult.found && activeResult.windows[0].startMs <= 2100
  && activeResult.windows[activeResult.windows.length - 1].endMs >= motionEnd - 100,
  JSON.stringify({ windows: activeResult.windows, threshold: activeResult.threshold }))
const staticOnly = detectActiveWindows(idleHead.concat(idleTail), 15)
ok('整段静止不硬造活跃区间（静态保持走回退而不是判失败）', staticOnly.found === false)
const sliced = sliceFeatureSeries(m1Series, 1000, 3000)
ok('特征序列可按分析区间切片', sliced.frames.length > 0
  && sliced.frames.every(frame => frame.timeMs >= 1000 - 1e-6 && frame.timeMs <= 3000 + 1e-6)
  && sliced.durationSec > 0 && sliced.durationSec < m1Series.durationSec,
  JSON.stringify({ frames: sliced.frames.length, duration: sliced.durationSec, whole: m1Series.durationSec,
    first: sliced.frames[0]?.timeMs, last: sliced.frames[sliced.frames.length - 1]?.timeMs }))

console.log('\n58. Motion Engine V2 · M2 全片粗扫与活跃区间')
const m2Idle = (timeMs: number) => legFrame(timeMs, 172, 5, false)
const idleOnly = Array.from({ length: 60 }, (_, index) => m2Idle(index * (1000 / 15)))
const idlePlan = planAnalysisWindow(idleOnly, 15, idleOnly[idleOnly.length - 1].timeMs)
ok('整段静止时回退全片，不硬切区间', idlePlan.fallback === 'no-active-window'
  && idlePlan.range.source === 'whole-clip' && idlePlan.range.startMs === 0, JSON.stringify(idlePlan.range))

const m2Head = Array.from({ length: 23 }, (_, index) => m2Idle(index * (1000 / 15)))
const m2Motion = buildSquatSeries({ reps: 1 }).frames.map(frame => ({ ...frame, timeMs: frame.timeMs + 1500 }))
const m2MotionEnd = m2Motion[m2Motion.length - 1].timeMs
const m2Tail = Array.from({ length: 30 }, (_, index) => m2Idle(m2MotionEnd + (index + 1) * (1000 / 15)))
const m2WithMotion = [...m2Head, ...m2Motion, ...m2Tail]
const motionPlan = planAnalysisWindow(m2WithMotion, 15, m2WithMotion[m2WithMotion.length - 1].timeMs)
ok('粗扫能切掉片头片尾静止段', motionPlan.fallback === null
  && motionPlan.range.startMs >= 0 && motionPlan.range.startMs <= 1500
  && motionPlan.range.endMs >= m2MotionEnd - 100,
  JSON.stringify({ range: motionPlan.range, coverage: motionPlan.coverage, windows: motionPlan.windows }))

const slowRamp = Array.from({ length: 37 }, (_, index) =>
  legFrame(index * (1000 / 15), 172 - index * 0.75, 5, false))
const slowMotion = buildSquatSeries({ reps: 1 }).frames.map(frame => ({ ...frame, timeMs: frame.timeMs + 2500 }))
const slowEnd = slowMotion[slowMotion.length - 1].timeMs
const slowTail = Array.from({ length: 15 }, (_, index) => m2Idle(slowEnd + (index + 1) * (1000 / 15)))
const slowPlan = planAnalysisWindow([...slowRamp, ...slowMotion, ...slowTail], 15, slowEnd + 1000)
ok('活跃区间外的慢速姿势变化不被裁掉（回退到 0）', slowPlan.fallback === null && slowPlan.range.startMs === 0,
  JSON.stringify({ range: slowPlan.range, fallback: slowPlan.fallback, coverage: slowPlan.coverage }))

const shortBurstHead = Array.from({ length: 120 }, (_, index) => m2Idle(index * (1000 / 15)))
const shortBurst = buildSquatSeries({ reps: 1 }).frames.map(frame => ({ ...frame, timeMs: frame.timeMs + 8000 }))
const shortBurstEnd = shortBurst[shortBurst.length - 1].timeMs
const shortBurstTail = Array.from({ length: 60 }, (_, index) => m2Idle(shortBurstEnd + (index + 1) * (1000 / 15)))
const shortPlan = planAnalysisWindow([...shortBurstHead, ...shortBurst, ...shortBurstTail], 15, shortBurstEnd + 4000)
ok('活跃占比过低时回退全片（不拿局部代表整段）', shortPlan.fallback === 'low-coverage'
  && shortPlan.range.source === 'whole-clip', JSON.stringify({ coverage: shortPlan.coverage, fallback: shortPlan.fallback }))

const coarseGrid = coarseGridTimes(1000, 5)
const fineGrid = fineGridTimes(0, 1000, 15, coarseGrid)
ok('精扫网格覆盖粗扫点（粗扫帧可复用缓存）', coarseGrid.every(time => fineGrid.includes(time)),
  JSON.stringify({ coarse: coarseGrid, fine: fineGrid }))
ok('精扫网格不越界', fineGrid.every(time => time >= 0 && time <= 1000) && fineGrid.length >= 14)

const gaitOnStrength = precheckMotion({
  fps: 15,
  frames: goodSquat.frames,
  templateId: 'running',
  range: { startMs: 0, endMs: goodSquat.frames[goodSquat.frames.length - 1].timeMs, source: 'whole-clip' }
})
ok('步态周期不足只降级不拒诊', gaitOnStrength.verdict === 'degraded'
  && (gaitOnStrength.gaitCycles ?? 0) < 5,
  JSON.stringify({ verdict: gaitOnStrength.verdict, cycles: gaitOnStrength.gaitCycles }))
ok('预检结果带分析区间', gaitOnStrength.analyzedRange?.endMs === goodSquat.frames[goodSquat.frames.length - 1].timeMs
  && gaitOnStrength.analyzedRange?.source === 'whole-clip', JSON.stringify(gaitOnStrength.analyzedRange))
const rangedSquat = analyzeMotion({
  ...goodSquat,
  view: 'side',
  range: { startMs: 1000, endMs: 3000, source: 'active-window' }
})
ok('正式结果记录分析区间并出度量', !!rangedSquat.analyzedRange
  && rangedSquat.metrics.some(metric => metric.id === 'metric-analyzed-range'),
  JSON.stringify(rangedSquat.metrics.find(metric => metric.id === 'metric-analyzed-range')))

console.log('\n59. Motion Engine V2 · M3 多证据视角与斜侧准入')
/** 把合成帧的左右侧拉开不同宽度，用来模拟不同偏航角；宽高比按 16:9 显式带上 */
function spreadView(frames: MotionFrame[], offset: number): MotionFrame[] {
  return frames.map(frame => {
    const left = withOffset(frame, -offset)
    const right = withOffset(frame, offset)
    return {
      ...frame,
      aspect: 16 / 9,
      points: {
        ...frame.points,
        shoulder: { left: left.points.shoulder.left, right: right.points.shoulder.right },
        hip: { left: left.points.hip.left, right: right.points.hip.right },
        knee: { left: left.points.knee.left, right: right.points.knee.right },
        ankle: { left: left.points.ankle.left, right: right.points.ankle.right },
        heel: { left: null, right: null },
        toe: { left: null, right: null }
      }
    }
  })
}
const sideViewFrames = spreadView(goodSquat.frames, 0)
const frontViewFrames = spreadView(goodSquat.frames, 0.15)
const obliqueViewFrames = spreadView(goodSquat.frames, 0.05)
const sideEstimate = estimateView(sideViewFrames, 15)
const frontEstimate = estimateView(frontViewFrames, 15)
const obliqueEstimate = estimateView(obliqueViewFrames, 15)
ok('侧面：宽高比校正后投影比接近 0', sideEstimate.category === 'side' && sideEstimate.evidence.uprightFrames >= 6,
  JSON.stringify(sideEstimate.evidence))
ok('正面：宽高比校正后投影比大', frontEstimate.category === 'front' && (frontEstimate.evidence.medianSeparationRatio ?? 0) > 0.9,
  JSON.stringify(frontEstimate.evidence))
ok('斜侧：中间投影比归为 oblique', obliqueEstimate.category === 'oblique',
  JSON.stringify({ evidence: obliqueEstimate.evidence, yaw: obliqueEstimate.yawDeg }))
ok('视角可靠性/稳定性都输出 0–1 分数', sideEstimate.reliability >= 0 && sideEstimate.reliability <= 1
  && frontEstimate.temporalStability >= 0 && frontEstimate.temporalStability <= 1)
ok('可观测性矩阵：侧面能看矢状面、正面能看冠状面', sideEstimate.observability.sagittalAngles > 0.6
  && frontEstimate.observability.frontalAngles > 0.6
  && sideEstimate.observability.frontalAngles < 0.3)
const sparseUpright = goodSquat.frames.slice(0, 12).map(frame => ({
  ...frame,
  points: { ...frame.points, shoulder: { left: null, right: null }, hip: { left: null, right: null } }
}))
ok('证据不足返回 unknown，不硬判视角', estimateView(sparseUpright, 15).category === 'unknown')

// 远侧遮挡辅助证据：投影比落在正面下沿但远侧可见度差很大时，降为斜侧
const gappedFront = spreadView(goodSquat.frames, 0.085).map(frame => {
  const dim = (point: { x: number; y: number; visibility: number } | null) =>
    point ? { ...point, visibility: Math.min(point.visibility, 0.45) } : null
  return {
    ...frame,
    points: {
      ...frame.points,
      shoulder: { left: frame.points.shoulder.left, right: dim(frame.points.shoulder.right) },
      hip: { left: frame.points.hip.left, right: dim(frame.points.hip.right) },
      knee: { left: frame.points.knee.left, right: dim(frame.points.knee.right) }
    }
  }
})
const gappedFrontEstimate = estimateView(gappedFront, 15)
ok('远侧遮挡会把正面下沿降级为斜侧', gappedFrontEstimate.category === 'oblique',
  JSON.stringify(gappedFrontEstimate.evidence))

// 逐区间视角：前 3 秒侧面、后 3 秒正面
const mixedSegmentFrames = [
  ...sideViewFrames.slice(0, 45).map(frame => ({ ...frame, timeMs: frame.timeMs })),
  ...frontViewFrames.slice(0, 45).map(frame => ({ ...frame, timeMs: frame.timeMs + 3000 }))
]
const mixedEstimate = estimateView(mixedSegmentFrames, 15)
ok('逐区间视角能识别中途换机位', mixedEstimate.segments.some(segment => segment.category === 'side')
  && mixedEstimate.segments.some(segment => segment.category === 'front'),
  JSON.stringify(mixedEstimate.segments))

const obliquePrecheck = precheckMotion({ fps: 15, frames: obliqueViewFrames })
ok('斜侧是合法视角，不再被预检拒绝', obliquePrecheck.verdict !== 'rejected'
  && obliquePrecheck.view === 'oblique', JSON.stringify({ verdict: obliquePrecheck.verdict, view: obliquePrecheck.view }))
const obliqueSeries = buildSquatSeries({ reps: 1, bottomKnee: 60 })
ok('斜侧规则只出测量不出关注项',
  rulesFor('squat', 'oblique').every(rule => rule.output === 'metric')
  && analyzeMotion({ ...obliqueSeries, view: 'oblique' }).findings.length === 0)
ok('斜侧不跑组内一致性（矢状面证据不成立）', consistencyRulesFor('squat').length > 0
  && analyzeMotion({ ...obliqueSeries, view: 'oblique' }).metrics.some(metric => metric.id === 'metric-rep-count'))

console.log('\n60. Motion Engine V2 · M4 大类分流、软打分与未知拒识')
const squatRecognition = recognizeAction(goodSquat.frames, 15)
ok('深蹲：大类 strength + 动作 squat 置信', squatRecognition.family === 'strength'
  && squatRecognition.action === 'squat' && squatRecognition.confident,
  JSON.stringify({ family: squatRecognition.family, action: squatRecognition.action, candidates: squatRecognition.candidates }))
const deadliftRecognition = recognizeAction(deadliftSeries.frames, 15)
ok('硬拉：髋铰链特征胜出，不再因膝角/前倾同时命中而默认深蹲', deadliftRecognition.action === 'deadlift'
  && deadliftRecognition.confident, JSON.stringify(deadliftRecognition.candidates))
const noWristFrames = deadliftSeries.frames.map(frame => ({
  ...frame,
  points: { ...frame.points, wrist: { left: null, right: null } }
}))
const noWristRecognition = recognizeAction(noWristFrames, 15)
const squatScoreOf = (result: typeof deadliftRecognition) =>
  result.candidates.find(candidate => candidate.action === 'squat')?.score ?? 0
const goodSquatNoWrist = recognizeAction(goodSquat.frames.map(frame => ({
  ...frame,
  points: { ...frame.points, wrist: { left: null, right: null } }
})), 15)
ok('手腕点缺失不会给深蹲加分', squatScoreOf(goodSquatNoWrist) <= squatScoreOf(squatRecognition),
  `${squatScoreOf(squatRecognition)} -> ${squatScoreOf(goodSquatNoWrist)}`)
ok('手腕点缺失时力量动作不能仅凭缺失证据保持高置信',
  !(noWristRecognition.action === 'squat' && noWristRecognition.confident),
  JSON.stringify({ action: noWristRecognition.action, confident: noWristRecognition.confident, candidates: noWristRecognition.candidates }))

/** 读冻结夹具重建 MotionFrame；用于真实素材的遮挡回归，不依赖浏览器。 */
function fixtureFrames(clip: string): MotionFrame[] {
  const series = JSON.parse(readFileSync(
    resolve(process.cwd(), 'scripts/motion-eval/fixtures', `${clip}.series.json`), 'utf8'
  )) as { frames: Record<string, unknown>[]; aspect?: number }
  const readPoint = (landmarks: { x: number; y: number; v: number }[], index: number) => {
    const raw = landmarks[index]
    return raw ? { x: raw.x, y: raw.y, visibility: raw.v } : null
  }
  return series.frames.map(row => {
    const landmarks = row.landmarks as { x: number; y: number; v: number }[]
    const pair = (left: number, right: number) => ({ left: readPoint(landmarks, left), right: readPoint(landmarks, right) })
    return {
      timeMs: row.timeMs as number,
      ...(typeof series.aspect === 'number' ? { aspect: series.aspect } : {}),
      visibility: row.visibility as number,
      points: {
        shoulder: pair(11, 12), elbow: pair(13, 14), wrist: pair(15, 16),
        hip: pair(23, 24), knee: pair(25, 26), ankle: pair(27, 28),
        heel: pair(29, 30), toe: pair(31, 32)
      }
    }
  })
}
const homeFrames = fixtureFrames('deadlift-home')
const homeNoWrist = recognizeAction(homeFrames.map(frame => ({
  ...frame,
  points: { ...frame.points, wrist: { left: null, right: null } }
})), 15)
ok('deadlift-home 遮掉手腕后不得高置信判成深蹲',
  !(homeNoWrist.action === 'squat' && homeNoWrist.confident),
  JSON.stringify({ action: homeNoWrist.action, confident: homeNoWrist.confident, candidates: homeNoWrist.candidates }))
const hideWrist = (point: { x: number; y: number; visibility: number } | null | undefined) =>
  point ? { ...point, visibility: 0 } : null
const homeInvisibleWrist = recognizeAction(homeFrames.map(frame => ({
  ...frame,
  points: {
    ...frame.points,
    wrist: { left: hideWrist(frame.points.wrist?.left), right: hideWrist(frame.points.wrist?.right) }
  }
})), 15)
ok('deadlift-home 手腕坐标存在但可见度为 0 时不得当证据',
  !(homeInvisibleWrist.action === 'squat' && homeInvisibleWrist.confident)
  && homeInvisibleWrist.features.wristBelowKneeMax === null,
  JSON.stringify({ action: homeInvisibleWrist.action, confident: homeInvisibleWrist.confident,
    wristBelowKneeMax: homeInvisibleWrist.features.wristBelowKneeMax }))
const runRecognition = recognizeAction(runningFrames, 30)
ok('跑步：交替步态进 locomotion，不被力量候选截胡', runRecognition.family === 'locomotion'
  && runRecognition.action === 'running' && !runRecognition.confident, JSON.stringify(runRecognition.candidates))
ok('步态候选不会被判成力量动作（步频只影响跑/走细分）', runRecognition.family === 'locomotion'
  && ['running', 'walk'].includes(runRecognition.action))
const curlRecognition = recognizeAction(curlFrames, 15)
ok('弯举：肘主导动作保持 curl 置信', curlRecognition.action === 'curl' && curlRecognition.confident,
  JSON.stringify(curlRecognition.candidates))
const plankRecognition = recognizeAction(plankFrames, 15)
ok('平板：低幅度近水平归 isometric', plankRecognition.family === 'isometric'
  && plankRecognition.action === 'plank' && plankRecognition.confident,
  JSON.stringify({ family: plankRecognition.family, candidates: plankRecognition.candidates }))
const stillRecognition = recognizeAction(stillFrames.frames, 15)
ok('静止画面不硬套动作：unknown + confident=false', stillRecognition.action === 'unknown'
  && stillRecognition.confident === false, JSON.stringify({ family: stillRecognition.family, action: stillRecognition.action }))
const stillFeatures = extractRecognitionFeatures(stillFrames.frames, 15)
ok('大类决策输出分数与原因，便于排查', decideFamily(stillFeatures).reasons.length > 0)

// 椅子起坐模板：测量型、可见、允许久坐
const sitTemplate = templateFor('sit-to-stand')
ok('新增椅子起坐测量型模板', sitTemplate.id === 'sit-to-stand' && sitTemplate.visible
  && sitTemplate.findingsReady === false && sitTemplate.views.includes('oblique'))
const sitRule = repRuleForTemplate(sitTemplate)
ok('坐站分段允许 20 秒坐姿停留', sitRule?.maxStageMs === 20000, JSON.stringify(sitRule))
const chairFrames: MotionFrame[] = []
{
  let time = 1000 / 15
  const push = (kneeAngle: number, count: number) => {
    for (let i = 0; i < count; i++) {
      chairFrames.push(legFrame(time, kneeAngle, kneeAngle < 130 ? 25 : 5, kneeAngle < 130))
      time += 1000 / 15
    }
  }
  push(172, 20)
  for (let i = 1; i <= 12; i++) push(172 + (90 - 172) * i / 12, 1)
  push(90, 30) // 坐姿停留 2 秒：旧的 8 秒 maxStage 能过，但 20 秒口径要能覆盖更长停留
  for (let i = 1; i <= 12; i++) push(90 + (172 - 90) * i / 12, 1)
  push(172, 20)
}
const chairResult = analyzeMotion({ action: 'sit-to-stand', view: 'side', fps: 15, frames: chairFrames })
ok('椅子起坐模板能计完整起坐', chairResult.repCount === 1, JSON.stringify(chairResult.reps?.map(rep => rep.startMs)))
ok('椅子起坐只出测量不出关注项', chairResult.findings.length === 0)
const hingeResult = analyzeMotion({ ...deadliftSeries, action: 'deadlift', view: 'side' })
for (const { result, frames, fps, points } of [
  { result: hingeResult, frames: deadliftSeries.frames, fps: deadliftSeries.fps, points: 'shoulder,hip,knee' },
  { result: curlResult, frames: curlFrames, fps: 15, points: 'shoulder,elbow,wrist' },
  { result: chairResult, frames: chairFrames, fps: 15, points: 'hip,knee,ankle' }
]) {
  const rep = result.reps?.find(item => item.bottomPrimaryAngle != null && item.endPrimaryAngle != null)
  const range = rep && repetitionRange(rep)
  const bottom = rep && range && replayFrameAt(frames, fps, rep.bottomMs, range)
  const measurement: ReplayMeasurement | null = rep?.primaryJoint && range
    ? { kind: 'joint', joint: rep.primaryJoint, range } : null
  const reading = bottom && measurement ? measurementAt(bottom, measurement) : null
  ok(points + ' 回放按计次测量的主关节取实际角度',
    reading?.joints.join(',') === points && reading.angle === rep?.bottomPrimaryAngle)
}

// 步行：识别后给基础节律，不套跑姿规则
const walkTemplate = templateFor('walk')
ok('步行是隐藏模板：不新增可见入口', walkTemplate.id === 'walk' && walkTemplate.visible === false
  && walkTemplate.findingsReady === false)
const walkSeries = fixtureFrames('brisk-walk')
const fastWalk = recognizeAction(walkSeries.map(frame => ({ ...frame, timeMs: Math.round(frame.timeMs / 1.25) })), 37.5)
ok('快放步行可给出跑步建议，仍须用户确认',
  fastWalk.family === 'locomotion' && !fastWalk.confident, JSON.stringify(fastWalk.candidates))
const walkResult = analyzeMotion({ action: 'walk', view: 'front', fps: 30, frames: runningFrames })
ok('步行分析只给节律测量', walkResult.findings.length === 0
  && walkResult.gaitCycles !== null && walkResult.gaitCycles > 0
  && walkResult.metrics.some(metric =>
    metric.id === 'metric-cadence' && metric.unit === '步/秒' && metric.value === cadencePerSecond),
  JSON.stringify({ cycles: walkResult.gaitCycles, metrics: walkResult.metrics.map(metric => metric.id) }))
ok('步行不改跑姿模板的可见性', visibleTemplates().every(template => template.id !== 'walk'))

console.log('\n61. Motion Engine V2 · M5 自适应分段与计数')
// 1) 浅蹲：低于 V1 固定 bottom 阈值，但保持同样的完整行程，必须能计数
const shallowSeries = buildSquatSeries({ reps: 1, bottomKnee: 128 })
const shallowAdaptive = analyzeMotion({ ...shallowSeries, view: 'side' })
const shallowTemplate = templateFor('squat')
const shallowFixedRule = repRuleForTemplate(shallowTemplate)!
const shallowFixedMachine = createRepMachine(shallowFixedRule)
for (const frame of shallowSeries.frames) {
  const sample = measureJointAngle(frame, 'knee')
  shallowFixedMachine.feed(sample.angle, sample.visibility, frame.timeMs)
}
ok('固定阈值会漏掉 128° 的完整浅蹲', shallowFixedMachine.snapshot().count === 0,
  String(shallowFixedMachine.snapshot().count))
ok('自适应分段按本次幅度计数浅蹲', shallowAdaptive.repCount === 1,
  JSON.stringify({ count: shallowAdaptive.repCount, segmentation: shallowAdaptive.segmentation }))
ok('自适应结果自证主信号与上下基线', shallowAdaptive.segmentation?.signal === 'kneeAngle'
  && (shallowAdaptive.segmentation?.amplitude ?? 0) > 20)

// 2) 只有下放没有起身：完整次数 0，但要记录半程
const descentOnlyFrames: MotionFrame[] = []
{
  let time = 1000 / 15
  const push = (kneeAngle: number, lean: number, count: number) => {
    for (let i = 0; i < count; i++) { descentOnlyFrames.push(legFrame(time, kneeAngle, lean, kneeAngle < 130)); time += 1000 / 15 }
  }
  push(172, 5, 20)
  for (let i = 1; i <= 12; i++) push(172 + (90 - 172) * i / 12, 5 + 20 * i / 12, 1)
  push(90, 25, 40)
}
const descentResult = analyzeMotion({ action: 'sit-to-stand', view: 'side', fps: 15, frames: descentOnlyFrames })
ok('坐下未起身：完整次数为 0', descentResult.repCount === 0, String(descentResult.repCount))
ok('坐下未起身记录半程下降', descentResult.partialRepetitions?.[0]?.kind === 'descent-only',
  JSON.stringify(descentResult.partialRepetitions))

// 3) 从底部开始的硬拉：完整次数 0，记录只有起身
const ascentOnlyFrames: MotionFrame[] = []
{
  let time = 1000 / 15
  const push = (kneeAngle: number, lean: number, count: number) => {
    for (let i = 0; i < count; i++) { ascentOnlyFrames.push(legFrame(time, kneeAngle, lean, kneeAngle < 130)); time += 1000 / 15 }
  }
  push(100, 60, 15)
  for (let i = 1; i <= 12; i++) push(100 + (172 - 100) * i / 12, 60 - 55 * i / 12, 1)
  push(172, 5, 20)
}
const ascentResult = analyzeMotion({ action: 'deadlift', view: 'side', fps: 15, frames: ascentOnlyFrames })
ok('从底部开始的硬拉：完整次数为 0', ascentResult.repCount === 0, String(ascentResult.repCount))
ok('从底部开始的硬拉记录只有起身', ascentResult.partialRepetitions?.some(partial => partial.kind === 'ascent-only'),
  JSON.stringify(ascentResult.partialRepetitions))

// 4) 静止画面不产生幻影次数或半程
const stillAnalyzed = analyzeMotion({ action: 'squat', view: 'side', fps: 15, frames: stillFrames.frames })
ok('静止画面不产生幻影计数', stillAnalyzed.repCount === 0
  && (stillAnalyzed.partialRepetitions?.length ?? 0) === 0)
ok('完整深蹲仍按间隔切出两次', analyzeMotion({ ...goodSquat, view: 'side' }).repCount === 2)

console.log('\n62. Motion Engine V2 · M6 规则准入、不确定带与证据分级')
// 1) 158° 锁定落在 165°±10° 不确定带内：不生成关注项；150° 才触发
const dlLockRule = rulesFor('deadlift', 'side').find(rule => rule.id === 'DL-SE-03')!
const lockContext = (endHipAngle: number) => ({
  action: 'deadlift' as const, view: 'side' as const, fps: 15,
  reps: [baseRep({ endHipAngle })], viewConfidence: 0.9, poseReliability: 0.95
})
ok('158° 锁定在不确定带内不报警', (dlLockRule.evaluate(lockContext(158)) as MotionAnalysisFinding[]).length === 0)
const lockFinding = dlLockRule.evaluate(lockContext(150)) as MotionAnalysisFinding[]
ok('150° 锁定超出容差才生成关注项', lockFinding.length === 1
  && lockFinding[0].measured === 150 && lockFinding[0].tolerance === 10,
  JSON.stringify(lockFinding[0]))
ok('关注项带置信度（分级在结果组装层统一给出）', typeof lockFinding[0]?.confidence === 'number'
  && lockFinding[0]!.confidence! > 0.4)

// 2) 逐次复发门槛：4 次里只偏 1 次 → 降为测量值；偏 2 次 → 聚合为一条关注项
const fakeReps = [1, 2, 3, 4].map(index => baseRep({ index }))
const singleDeviation = [{
  ruleId: 'SQ-SE-02', title: '最低点膝角偏离参考区间', detail: '第 2 次最低点膝角 50°',
  timeMs: 2000, measured: 50, thresholdLabel: '60°–130°', sourceLabel: 'NSCA',
  confidence: 0.8, repIndex: 2, level: 'official' as const
}]
const singleMetrics: MotionAnalysisMetric[] = []
const singleAdmitted = applyRecurrenceGate([...singleDeviation] as MotionAnalysisFinding[], fakeReps, singleMetrics)
ok('单次偏离降为测量值不当作结论', singleAdmitted.length === 0
  && singleMetrics.some(metric => metric.id === 'metric-single-sq-se-02'),
  JSON.stringify({ admitted: singleAdmitted.length, metrics: singleMetrics.map(metric => metric.id) }))
const repeatedFindings = [2, 4].map(index => ({
  ruleId: 'SQ-SE-02', title: '最低点膝角偏离参考区间', detail: `第 ${index} 次最低点膝角 50°`,
  timeMs: index * 1000, measured: 50, thresholdLabel: '60°–130°', sourceLabel: 'NSCA',
  confidence: 0.8, repIndex: index, level: 'official' as const
}))
const repeatedAdmitted = applyRecurrenceGate([...repeatedFindings] as MotionAnalysisFinding[], fakeReps, [])
ok('≥2 次复发聚合成一条关注项', repeatedAdmitted.length === 1
  && repeatedAdmitted[0].detail.includes('第 2 次') && repeatedAdmitted[0].detail.includes('第 4 次'),
  JSON.stringify(repeatedAdmitted))

// 3) 规则准入：视角不符/可靠性不足直接跳过并给原因
const sideOnlyRule = { requires: { views: ['side'], minViewReliability: 0.7 } }
ok('视角不符的规则被跳过', (ruleRequirementFailure(sideOnlyRule as never, 'front', 0.9, 0.9) ?? '').includes('不支持'))
ok('视角可靠性不足的规则被跳过', (ruleRequirementFailure(sideOnlyRule as never, 'side', 0.5, 0.9) ?? '').includes('可靠性'))
ok('条件满足时规则放行', ruleRequirementFailure(sideOnlyRule as never, 'side', 0.9, 0.9) === null)
// 长时间低姿态（没有直立参考帧）时视角不可判，角度类规则全部跳过
const hingeHoldFrames = Array.from({ length: 90 }, (_, index) => legFrame((index + 1) * (1000 / 15), 100, 55, true))
const skippedResult = analyzeMotion({ action: 'squat', view: 'side', fps: 15, frames: hingeHoldFrames })
ok('低可靠视角下角度规则进 skippedRules', (skippedResult.skippedRules?.length ?? 0) > 0
  && skippedResult.skippedRules!.every(item => item.reason.includes('可靠性') || item.reason.includes('不支持')),
  JSON.stringify(skippedResult.skippedRules))
ok('跳过的规则不产出关注项', skippedResult.findings.length === 0)

// 4) 全部关注项都有置信度，且没有低于 0.45 的
const gradedResults = [shallowSquat, bentSquat, leaningSquat, overextendedResult, leaningResult]
ok('所有关注项都带 confidence 且 ≥0.45', gradedResults.every(result => result.findings.every(finding =>
  typeof finding.confidence === 'number' && finding.confidence >= 0.45)))
ok('证据偏弱的关注项标为参考观察', (leaningSquat.findings[0]?.level) === 'reference',
  JSON.stringify(leaningSquat.findings.map(finding => [finding.ruleId, finding.confidence, finding.level])))

console.log('\n动作关键点记录')
const traceFrames = fixtureFrames('sit-to-stand')
const traceDuration = traceFrames[traceFrames.length - 1].timeMs
const traceSequence = {
  fps: 15,
  range: { startMs: 0, endMs: traceDuration, source: 'whole-clip' },
  frames: traceFrames,
  sources: traceFrames.map(() => 'inference' as const)
}
const tracePrecheck = evaluatePrecheck(traceSequence, 'sit-to-stand').expected
const traceAnalysis = evaluateAnalysis(traceSequence, 'sit-to-stand', 'oblique').expected
const traceRecord: MotionTrace = {
  schemaVersion: 1,
  versions: motionTraceVersions,
  durationMs: traceDuration,
  coarse: traceSequence,
  precheck: { sequence: traceSequence, templateId: 'sit-to-stand', expected: tracePrecheck },
  analysis: { sequence: traceSequence, action: 'sit-to-stand', view: 'oblique', expected: traceAnalysis }
}
const decodedTrace = parseMotionTrace(JSON.parse(JSON.stringify(traceRecord)))
const replayedTrace = evaluateAnalysis(decodedTrace.analysis!.sequence, 'sit-to-stand', 'oblique').expected
ok('关键点 JSON 往返保留正式分析输出', JSON.stringify(replayedTrace) === JSON.stringify(traceAnalysis))
let invalidTraceRejected = false
try {
  parseMotionTrace({ ...decodedTrace, coarse: { ...decodedTrace.coarse, sources: [] } })
} catch {
  invalidTraceRejected = true
}
ok('拒绝采样来源数量和关键点帧数不一致的记录', invalidTraceRejected)

console.log('\n视频飞点与动作对比')
{
  const width = 349
  const height = 303
  const point = (x: number, y: number) => ({ x: x / width, y: y / height, z: 0, visibility: 0.95 })
  const landmarks = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }))
  for (const [index, x, y] of [[11, 191, 63], [12, 199, 64], [23, 195, 133], [24, 205, 135],
    [25, 238, 150], [27, 254, 167.5], [29, 257, 170], [31, 272, 167], [26, 215, 184], [28, 199, 224]]) {
    landmarks[index] = point(x, y)
  }
  const measurement: ReplayMeasurement = { kind: 'joint', joint: 'knee', range: { startMs: 1033, endMs: 1033 } }
  const raw = extractMotionFrame(landmarks, 1033, width / height)
  const filter = createPoseTrackFilter()
  const cleaned = filter(raw)
  const repeated = filter({ ...raw, timeMs: 1066 })
  ok('截图中的 154° 斜向飞点在首帧和持续飞点时都被剔除', measurementAt(raw, measurement)?.angle === 154
    && [cleaned, repeated].every(frame => frame.poseOutlier && frame.points.knee.left === null && frame.points.ankle.left === null
      && frame.points.heel.left === null && frame.points.toe.left === null && measurementAt(frame, measurement)?.side === 'right'))
  landmarks[27] = point(270, 172)
  const extended = extractMotionFrame(landmarks, 1033, width / height)
  ok('抬腿小腿投影仍合理时，保留原始姿态', createPoseTrackFilter()(extended) === extended)
}
{
  const point = (x: number, y: number, visibility = 0.95) => ({ x: x / 285, y: y / 276, visibility })
  const badLeg: MotionFrame = { timeMs: 1000, aspect: 285 / 276, visibility: 0.92, points: {
    shoulder: { left: point(150, 60), right: point(158, 65) },
    hip: { left: point(151, 128), right: point(154, 133) },
    knee: { left: point(195, 124), right: point(161, 183, 0.85) },
    ankle: { left: point(228, 125), right: point(141, 231, 0.85) },
    heel: { left: point(251, 118), right: point(136, 240) },
    toe: { left: point(240, 120), right: point(152, 240) }
  } }
  const measurement: ReplayMeasurement = { kind: 'joint', joint: 'knee', range: { startMs: 1000, endMs: 1033 } }
  const filtered = createPoseTrackFilter()(badLeg)
  ok('截图复现的 173° 飞点在首帧也会被拒绝，机器上的脚部连线一并去除',
    measurementAt(badLeg, measurement)?.angle === 173 && filtered.poseOutlier === true
      && filtered.points.knee.left === null && filtered.points.ankle.left === null && filtered.points.heel.left === null
      && measurementAt(filtered, measurement)?.side === 'right')
  const normal: MotionFrame = { ...badLeg, points: { ...badLeg.points,
    knee: { ...badLeg.points.knee, left: point(157, 182) }, ankle: { ...badLeg.points.ankle, left: point(139, 232) } } }
  const follow = createPoseTrackFilter()
  const translated: MotionFrame = { ...normal, timeMs: 1033, points: { ...normal.points,
    shoulder: { left: point(173, 60), right: point(181, 65) }, hip: { left: point(174, 128), right: point(177, 133) },
    knee: { left: point(180, 182), right: point(184, 183, 0.85) }, ankle: { left: point(162, 232), right: point(164, 231, 0.85) } } }
  ok('人体整体移动时保留人体相对轨迹连续的点', follow(normal) === normal && follow(translated) === translated)
  const ankleJump = follow({ ...translated, timeMs: 1067, points: { ...translated.points,
    ankle: { ...translated.points.ankle, left: point(240, 159) } } })
  ok('仅踝部跳走时保留同侧膝和另一条腿', ankleJump.poseOutlier === true && ankleJump.points.ankle.left === null
    && ankleJump.points.knee.left === translated.points.knee.left && ankleJump.points.ankle.right === translated.points.ankle.right)
}

function comparisonSequence(frames: MotionFrame[], fps: number) {
  return { frames, fps, sources: frames.map(() => 'inference' as const),
    range: { startMs: frames[0].timeMs, endMs: frames[frames.length - 1].timeMs, source: 'whole-clip' } }
}
const plankComparison = motionComparison('plank', comparisonSequence(plankFrames, 15), plankResult, false)
ok('支撑使用同一侧前后段真实画面', plankComparison.units.length === 2
  && plankComparison.units[0].frames.bottomMs.timeMs < plankComparison.units[1].frames.bottomMs.timeMs
  && plankComparison.units[0].frames.bottomMs.side === plankComparison.units[1].frames.bottomMs.side)
const runningComparison = motionComparison('running', comparisonSequence(runningFrames, 30), runningResult, false)
ok('步态对比将交替落地配成同脚周期', runningComparison.units.length >= 2 && runningComparison.units.every(unit =>
  unit.frames.bottomMs.side === runningComparison.units[0].frames.bottomMs.side
  && unit.frames.endMs?.side === unit.frames.bottomMs.side && unit.endMs > unit.startMs))

{
  const blockedFrameIndex = 50
  const sideRunning = runningFrames.map((frame, index): MotionFrame => {
    const { hip, shoulder, knee, ankle } = frame.points
    const farVisibility = index === blockedFrameIndex ? 0.95 : 0.2
    const swing = Math.sin(frame.timeMs * 2 * Math.PI / 600) * 0.04
    return { ...frame, visibility: 0.48, points: {
      ...frame.points,
      shoulder: { left: { ...shoulder.right!, x: shoulder.right!.x - 0.015, visibility: 0.12 }, right: shoulder.right },
      hip: { left: { ...hip.right!, x: hip.right!.x - 0.015, visibility: 0.12 }, right: hip.right },
      knee: { left: { ...knee.left!, visibility: farVisibility }, right: index === blockedFrameIndex ? null : knee.right },
      ankle: { left: { ...ankle.left!, visibility: farVisibility }, right: ankle.right },
      elbow: { left: null, right: pointAt(shoulder.right!.x + swing, shoulder.right!.y + 0.13) },
      wrist: { left: null, right: pointAt(shoulder.right!.x + swing + 0.06, shoulder.right!.y + 0.09) }
    } }
  })
  const precheck = precheckMotion({ fps: 30, frames: sideRunning })
  ok('单侧画面自动判出侧拍步态，并预检可见脚周期', precheck.view === 'side'
    && precheck.action === 'running' && (precheck.gaitCycles ?? 0) >= 4, JSON.stringify(precheck))
  const analysis = analyzeMotion({ action: 'running', view: 'side', fps: 30, frames: sideRunning })
  const locked = analysis.gaitReplay?.singleSide
  const sideComparison = motionComparison('running', comparisonSequence(sideRunning, 30), analysis, false)
  ok('一侧持续遮挡时，同一条腿输出同脚摆动周期和对比帧', locked?.side === 'right'
    && sideComparison.units.length >= 2 && sideComparison.phases[0].label === '同侧摆动高点'
    && sideComparison.units.every(unit => unit.frames.bottomMs.side === 'right' && unit.frames.endMs?.side === 'right')
    && analysis.gaitReplay?.strikes.every(strike => strike.side === 'right'))
  const legChart = analysis.kinematics?.joints.find(joint => joint.joint === 'knee')
  const blocked = sideRunning[blockedFrameIndex]
  const reading = measurementAt(blocked, { kind: 'joint', joint: 'knee', side: 'right', range: comparisonSequence(sideRunning, 30).range })
  ok('锁定侧暂时被挡时，原始读数、曲线和回放都留空，即使另一侧突然可见',
    analysis.angles[blockedFrameIndex].kneeAngle === null && analysis.angles[blockedFrameIndex + 1].kneeAngle !== null
    && legChart?.side === 'right' && legChart.samples[blockedFrameIndex].angle === null
    && reading?.side === 'right' && reading.angle === null && reading.missing.includes('knee'))
  const armed = analyzeRunningArms(sideRunning, [], locked)
  ok('单侧摆臂跟随同侧周期，另一只手臂与左右差值留空',
    armed.some(cycle => cycle.view === 'side' && cycle.right !== null && cycle.left === null && cycle.differenceDeg === null))
  const nonSide = analyzeMotion({ action: 'running', view: 'front', fps: 30, frames: sideRunning })
  ok('正面或双侧均清楚的跑姿保留原步态分析路径', !nonSide.gaitReplay?.singleSide && !runningResult.gaitReplay?.singleSide)
  const blockedPeak = locked?.cycles[0]?.startMs
  const hiddenPeak = sideRunning.map(frame => frame.timeMs === blockedPeak ? {
    ...frame, points: { ...frame.points, knee: { ...frame.points.knee, right: null } }
  } : frame)
  const incomplete = analyzeMotion({ action: 'running', view: 'side', fps: 30, frames: hiddenPeak })
  const remaining = motionComparison('running', comparisonSequence(hiddenPeak, 30), incomplete, false).units
  ok('摆动高点的膝看不清时，保留分段，跳过这张对比取帧', blockedPeak !== undefined
    && incomplete.gaitCycles === analysis.gaitCycles && remaining.length < sideComparison.units.length
    && remaining.every(unit => unit.startMs !== blockedPeak && unit.endMs !== blockedPeak))
  const interrupted = sideRunning.map((frame, index) => index < 40 || index > 56 ? frame : {
    ...frame, points: { ...frame.points, ankle: { ...frame.points.ankle, right: null } }
  })
  const split = analyzeMotion({ action: 'running', view: 'side', fps: 30, frames: interrupted }).gaitReplay?.singleSide
  ok('同脚周期不跨过较长的锁定侧遮挡', !!split?.cycles.length && split.cycles.every(cycle =>
    cycle.endMs < sideRunning[40].timeMs || cycle.startMs > sideRunning[56].timeMs))
}
const curlComparison = motionComparison('curl', comparisonSequence(curlFrames, 15), curlResult, false)
ok('弯举对比使用弯举的阶段与肘角', curlComparison.units.length >= 1 && curlComparison.phases[1].label === '屈肘最多'
  && curlComparison.units[0].frames.bottomMs.measurement.kind === 'joint'
  && curlComparison.units[0].frames.bottomMs.measurement.joint === 'elbow')

console.log('\n动作分析结论')
{
  const series = { ...buildSquatSeries({ reps: 6 }), view: 'side' as const }
  const result = analyzeMotion(series)
  const model = motionComparison('squat', comparisonSequence(series.frames, series.fps), result, false)
  const interpret = (values: number[], alternateSide = false) => {
    const units = model.units.slice(0, values.length).map((unit, index) => ({
      ...unit, frames: { bottomMs: { ...unit.frames.bottomMs, values: [values[index]],
        side: alternateSide && index % 2 ? 'right' as const : 'left' as const } }
    }))
    return interpretMotion({ action: 'squat', view: 'side', result: { ...result, findings: [] },
      comparison: { ...model, units }, actionConfirmed: true })
  }
  const [shift] = interpret([81, 82, 83, 104, 106, 107])
  ok('持续变化给出动作含义、前后代表帧和复核方向', shift?.title.includes('后几次最低点膝盖弯曲更少')
    && shift.evidence.includes('82°') && shift.evidence.includes('106°') && !!shift.nextStep
    && shift.targets[0]?.timeMs === model.units[1]?.frames.bottomMs.timeMs
    && shift.targets[1]?.timeMs === model.units[4]?.frames.bottomMs.timeMs)
  const [exception] = interpret([81, 82, 83, 81, 82, 107])
  ok('单次变化不会被写成后半组整体变化', exception?.title.startsWith('第 6 次')
    && exception.targets[1]?.timeMs === model.units[5]?.frames.bottomMs.timeMs)
  ok('只有左右各一帧时不混用两侧推断角度变化', interpret([81, 107], true).length === 0)
  const [stable] = interpret([81, 82, 83, 81, 82, 83])
  ok('差异接近时只描述所测维度', stable?.title === '最低点膝角在可比较的动作间接近' && stable.nextStep === undefined)
  const [variation] = interpret([73, 78, 86, 76, 82, 84])
  ok('可复核的波动如实显示范围和差值', variation?.title.includes('有差异') && variation.evidence.includes('相差约 13°'))
  const [gaitReading] = interpretMotion({ action: 'running', view: 'front', result: runningResult, comparison: runningComparison, actionConfirmed: false })
  ok('未确认跑或走也能核对同脚周期节奏', gaitReading?.title.includes('同脚') && gaitReading.targets.length === 2)
  const [holdReading] = interpretMotion({ action: 'plank', view: 'side', result: plankResult, comparison: plankComparison, actionConfirmed: true })
  ok('只有两张支撑取帧时结论限定在两帧', holdReading?.evidence.includes('两帧') && holdReading.targets.length === 2)
}

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`)
if (failed) process.exitCode = 1
