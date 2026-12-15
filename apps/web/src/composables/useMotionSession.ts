// 实时模式外壳：与离线分析共用同一套几何、状态机、专项规则与 rep 摘要。
// 因果性：只使用过去与当前帧。rep 结束时该次已完成，其所有帧都是过去/当前，
// 因此这里跑与离线相同的 analyzeRep，得到逐位相同的摘要——不需要另写因果近似。
//
// 口径统一（2026-12）：
// - 构造 MotionFrame 必须带画幅比例 aspect，否则横竖屏算出的关节角不同；
// - fps 用真实帧间隔的中位有效采样率，不再假设 15FPS；
// - 弯举等肘部动作按本次 rep 选侧（与离线 selectElbowSide 同源）；
// - 实时机位由滚动窗口 estimateView 估计，规则只在可靠且支持的机位下评估；
// - 髋部/躯干尺度突变检测为主体切换：暂停本次行程而不是继续算到别人身上。
import { ref, shallowRef, computed } from 'vue'
import type { NormalizedLandmark } from '@mediapipe/tasks-vision'
import { useRepCounter } from '@/composables/useRepCounter'
import { useMotionFeedback } from '@/composables/useMotionFeedback'
import {
  extractMotionFrame,
  analyzeRep,
  ruleRequirementFailure,
  MIN_FRAME_VISIBILITY,
  type MotionFrame,
  type RepAnalysis
} from '@/services/motionAnalysis'
import {
  createFrameBuffer,
  eventsFromSnapshot,
  thresholdsFor,
  jointSample,
  effectiveFps,
  type MotionEvent
} from '@/services/motionEvents'
import { repRuleFor, type MotionExerciseConfig } from '@/services/motionConfig'
import { rulesFor } from '@/services/motionRules'
import { consistencyRulesFor } from '@/services/motionConsistency'
import { selectElbowSide } from '@/services/motion-engine/features/elbow'
import {
  createRealtimeViewTracker,
  initialRealtimeViewState,
  type RealtimeViewState
} from '@/services/motion-engine/view/realtime'
import { createSubjectGuard } from '@/services/motion-engine/pose/subject'
import type { AnalysisAction, MotionAnalysisFinding } from '@/types/domain'

export interface MotionSessionOptions {
  config: MotionExerciseConfig
  /** 名义采样率兜底；实际分析用真实帧间隔算出的有效采样率 */
  fps?: number
}

const SUBJECT_SWITCH_TEXT = '检测到画面主体切换，已暂停本次动作，请回到起始姿势后继续'

function viewKey(state: RealtimeViewState): string {
  return `${state.view ?? 'none'}|${state.category}|${Math.round(state.reliability * 10)}`
}

export function useMotionSession(options: MotionSessionOptions) {
  const rule = repRuleFor(options.config, 'realtime')
  const counter = useRepCounter(rule)
  const feedback = useMotionFeedback()
  const buffer = createFrameBuffer()
  const events = shallowRef<MotionEvent[]>([])
  const reps = ref<RepAnalysis[]>([])
  const findings = ref<MotionAnalysisFinding[]>([])
  const lastEvent = shallowRef<MotionEvent | null>(null)
  /** 实时机位状态：view 为 null 时不对任何动作规则出结论 */
  const viewState = shallowRef<RealtimeViewState>(initialRealtimeViewState(options.config.analysisAction))
  /** 近 30 帧真实帧间隔推出来的有效采样率，用于 analyzeRep 的时序质量判断 */
  const effectiveRate = ref(options.fps ?? 15)
  let previousZone: 'start' | 'between' | 'end' | null = null
  let lastViewKey = viewKey(viewState.value)
  const fallbackFps = options.fps ?? 15
  /** 只有显式映射到分析模板的动作才评估规则；其余动作仍按主关节做摘要 */
  const action: AnalysisAction | undefined = options.config.analysisAction
  const summaryAction: AnalysisAction =
    action ?? (options.config.joint === 'elbow' ? 'curl' : options.config.joint === 'hip' ? 'deadlift' : 'squat')

  const viewTracker = createRealtimeViewTracker(action)
  const subjectGuard = createSubjectGuard()

  const thresholds = computed(() => thresholdsFor(rule, counter.calibratedNeutral.value))

  function pushEvents(next: MotionEvent[]) {
    if (!next.length) return
    events.value = [...events.value, ...next].slice(-500)
    lastEvent.value = next[next.length - 1]
  }

  function recentUsableRatio(): number {
    const recent = buffer.all().slice(-30)
    if (!recent.length) return 0
    return recent.filter(frame => frame.visibility >= MIN_FRAME_VISIBILITY).length / recent.length
  }

  function updateViewState(next: RealtimeViewState) {
    const key = viewKey(next)
    if (key === lastViewKey) return
    lastViewKey = key
    viewState.value = next
    // 机位中途变化：用当前已完成的 rep 按新机位重评，避免旧机位的结论留在界面上
    if (reps.value.length) evaluateRules()
  }

  /**
   * 每个新推理帧调用一次。landmarks 为 null/空表示这一帧没有可用关键点。
   * aspect = 画面宽 / 高；帧必须带它，否则实时与离线/摄像头计数的角度口径不一致。
   * 返回本次是否完成了一次重复，供上层做计数播报。
   */
  function ingest(
    landmarks: NormalizedLandmark[] | null,
    timestamp: number,
    frameOptions?: { aspect?: number }
  ): boolean {
    if (!landmarks || !landmarks.length) return false
    const frame: MotionFrame = extractMotionFrame(landmarks, timestamp, frameOptions?.aspect)

    // 主体切换：暂停本次行程，不把新主体的姿态喂给旧动作的状态机
    const subject = subjectGuard.push(frame)
    if (subject.switched) {
      counter.interrupt(SUBJECT_SWITCH_TEXT)
      buffer.clear()
      previousZone = null
      findings.value = []
      feedback.syncActive([])
      pushEvents([{ type: 'subject-change', ts: timestamp, reason: subject.reason ?? 'position' }])
      return false
    }

    buffer.push(frame)
    const recentFrames = buffer.all().slice(-30)
    const rate = effectiveFps(recentFrames, fallbackFps)
    if (Math.abs(rate - effectiveRate.value) >= 0.05) effectiveRate.value = rate

    updateViewState(viewTracker.push(frame))

    const joint = options.config.joint
    // 与离线同一套：带 aspect 算角、顶点可见度选侧、三点最小值为可见度
    const sample = jointSample(frame, joint)
    const angle = sample.angle
    const visibility = sample.visibility

    const before = counterSnapshot(false)
    const result = counter.feed(angle, visibility, timestamp)
    const after = counterSnapshot(result.counted)

    let summary: RepAnalysis | null = null
    if (result.counted && after.lastRep) {
      const repFrames = buffer.since(after.lastRep.startMs).filter(f => f.timeMs <= after.lastRep!.endMs)
      const repFps = effectiveFps(repFrames, effectiveRate.value)
      const elbowSide = summaryAction === 'curl' ? selectElbowSide(repFrames) : undefined
      summary = analyzeRep(repFrames, after.lastRep, reps.value.length + 1, repFps, summaryAction, undefined, elbowSide)
      reps.value = [...reps.value, summary]
      evaluateRules()
    }

    pushEvents(
      eventsFromSnapshot(
        before,
        after,
        {
          ts: timestamp,
          joint,
          angle,
          smoothed: angle,
          visibility,
          mode: 'realtime',
          thresholds: thresholds.value,
          summary
        },
        previousZone
      )
    )
    if (angle !== null) {
      const t = thresholds.value
      previousZone = t.increasing
        ? angle >= t.low
          ? 'end'
          : angle <= t.high
            ? 'start'
            : 'between'
        : angle <= t.low
          ? 'end'
          : angle >= t.high
            ? 'start'
            : 'between'
    }
    if (result.counted) feedback.noteCount(timestamp)
    // 纠错让位于计数：只在没有刚计数时尝试播报最新一条高置信结论。
    // 同一 rep 会逐帧重复提交，门控内部对同 rep 序号幂等，不会把连续证据链重置。
    if (!result.counted && findings.value.length) {
      const newest = findings.value[findings.value.length - 1]
      feedback.offer(newest, timestamp, visibility, newest.repIndex ?? reps.value.length)
    }
    return result.counted
  }

  function counterSnapshot(counted: boolean) {
    return {
      count: counter.count.value,
      phase: counter.phase.value,
      gate: counter.gate.value,
      lastRepMs: counter.lastRepMs.value,
      lastRep: counter.lastRep.value,
      calibratedNeutral: counter.calibratedNeutral.value,
      counted,
      thresholds: counter.thresholds.value
    }
  }

  /** 与离线同一套规则；实时只在已完成 rep 上评估，并按真实机位做准入 */
  function evaluateRules() {
    const view = viewState.value.view
    const viewConfidence = viewState.value.reliability
    if (!action || !view || viewConfidence < 0.6) {
      findings.value = []
      feedback.syncActive([])
      return
    }
    const poseReliability = recentUsableRatio()
    const context = {
      action,
      view,
      reps: reps.value,
      fps: effectiveRate.value,
      viewConfidence,
      poseReliability
    }
    const out: MotionAnalysisFinding[] = []
    const active = new Set<string>()
    // 斜侧只做计数/节律，不出矢状面/冠状面结论（与离线一致）
    const rules = [...rulesFor(action, view), ...(view === 'oblique' ? [] : consistencyRulesFor(action))]
    for (const candidate of rules) {
      if (candidate.output !== 'finding') continue
      if (ruleRequirementFailure(candidate, view, viewConfidence, poseReliability)) continue
      const produced = candidate.evaluate(context) as MotionAnalysisFinding[]
      for (const finding of produced) {
        out.push(finding)
        active.add(finding.ruleId)
      }
    }
    findings.value = out
    // 不再命中的规则清掉累积证据，避免上一组/上一次动作的结论继续参与语音触发
    feedback.syncActive(active)
  }

  function clearPerSet() {
    buffer.clear()
    reps.value = []
    findings.value = []
    lastEvent.value = null
    previousZone = null
    feedback.reset()
  }

  function reset() {
    counter.reset('新一组开始：请回到起始姿势')
    events.value = []
    clearPerSet()
    subjectGuard.reset()
    viewTracker.reset()
    viewState.value = initialRealtimeViewState(action)
    lastViewKey = viewKey(viewState.value)
    effectiveRate.value = fallbackFps
  }

  /**
   * 换组：只清空本组的 rep 摘要、关注项与语音证据，不把上一组的结论带进下一组判断。
   * 机位估计保留（摄像头没动，不需要每组重新等直立帧）。
   */
  function nextSet() {
    counter.reset('新一组开始：请回到起始姿势')
    clearPerSet()
    subjectGuard.reset()
  }

  return {
    counter,
    feedback,
    events,
    lastEvent,
    reps,
    findings,
    thresholds,
    viewState,
    effectiveRate,
    ingest,
    reset,
    nextSet,
    capturedFrames: () => buffer.all()
  }
}
