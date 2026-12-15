// 实时机位识别与引导：复用离线同一套多证据视角估计（estimateView），
// 在滚动的近期帧窗口上周期重判，按实际机位启用对应规则并给出拍摄引导。
// 纯函数接缝：不碰 DOM、不依赖 Vue，selfcheck 可直接断言。
import type { AnalysisAction, AnalysisView } from '@/types/domain'
import type { MotionFrame } from '@/services/motionAnalysis'
import { estimateView, viewToAnalysisView } from '@/services/motion-engine/view/estimate'
import type { EngineView, ViewEstimate } from '@/services/motion-engine/core/types'
import { templateFor } from '@/services/motionTemplates'
import { effectiveFps } from '@/services/motionEvents'

export const REALTIME_VIEW = {
  /** 滚动窗口：只拿最近这么久的帧估机位，人转身/换位置能跟上 */
  windowMs: 4000,
  /** 窗口内至少这么多帧才尝试估计 */
  minFrames: 10,
  /** 每隔这么多帧重估一次，控制开销（15FPS 下约 0.8s） */
  reestimateEvery: 12,
  /** 与离线规则准入同口径：可靠性低于它不启用规则 */
  minReliability: 0.6
} as const

export interface RealtimeViewState {
  /** 可靠且被动作模板支持时给出 side/front/oblique；否则 null（此时不评估规则） */
  view: AnalysisView | null
  category: EngineView
  yawDeg: number | null
  reliability: number
  guidance: string
}

const VIEW_LABEL: Record<EngineView, string> = {
  side: '侧面',
  front: '正面',
  oblique: '斜侧',
  unknown: '未知'
}

export function viewCategoryLabel(category: EngineView): string {
  return VIEW_LABEL[category]
}

/** 按动作给出机位引导：说明当前机位能看什么、想看的指标需要什么机位。 */
export function viewGuidance(action: AnalysisAction | undefined, category: EngineView): string {
  if (category === 'unknown') return '正在判断拍摄机位：请保持全身入镜、自然站直片刻'
  if (category === 'side') {
    if (action === 'squat') return '已检测到侧面机位：可评估下蹲深度与躯干前倾'
    if (action === 'deadlift') return '已检测到侧面机位：可评估锁定伸髋与躯干角度'
    if (action === 'curl') return '已检测到侧面机位：可评估肘角幅度与节奏'
    return '已检测到侧面机位'
  }
  if (category === 'front') {
    if (action === 'squat') return '已检测到正面机位：可评估左右对称与膝内扣；如需评估下蹲深度，请转至侧面'
    if (action === 'deadlift') return '已检测到正面机位：可观察左右对称；如需评估锁定伸髋，请转至侧面'
    if (action === 'curl') return '已检测到正面机位：可观察左右肘角差异；如需评估肘角幅度，请转至侧面'
    return '已检测到正面机位'
  }
  return '检测到斜侧机位：只做计数与节律观察，深度/对称类结论暂停；建议正对或侧对镜头'
}

export function initialRealtimeViewState(action: AnalysisAction | undefined): RealtimeViewState {
  return {
    view: null,
    category: 'unknown',
    yawDeg: null,
    reliability: 0,
    guidance: viewGuidance(action, 'unknown')
  }
}

/** 把一次视角估计转成实时状态：不可靠或模板不支持的机位一律不给 view（规则自动停用）。 */
export function summarizeRealtimeView(action: AnalysisAction | undefined, estimate: ViewEstimate): RealtimeViewState {
  const category = estimate.category
  const mapped = viewToAnalysisView(category)
  const reliable = mapped !== null && estimate.reliability >= REALTIME_VIEW.minReliability
  const supported = mapped === null || !action || templateFor(action).views.includes(mapped)
  const view = reliable && supported ? mapped : null
  // 机位判出来但可靠性不够时不能宣称「已检测到…可评估…」，规则此时是关闭的
  const guidance =
    mapped !== null && !reliable
      ? '机位判断尚不稳定：请保持全身入镜、自然站直片刻'
      : reliable && !supported
        ? `当前动作不支持${viewCategoryLabel(category)}机位，请调整拍摄方向`
        : viewGuidance(action, category)
  return {
    view,
    category,
    yawDeg: estimate.yawDeg,
    reliability: estimate.reliability,
    guidance
  }
}

export interface RealtimeViewTracker {
  push(frame: MotionFrame): RealtimeViewState
  reset(): void
  state(): RealtimeViewState
}

/**
 * 滚动窗口视角跟踪器：只在最近 windowMs 的帧上估计，机位中途变化也能重判。
 * 窗口清空/不足时保留上一次结论（机位不会因短暂出镜而失效），直到有新证据覆盖。
 */
export function createRealtimeViewTracker(
  action: AnalysisAction | undefined,
  options: Partial<typeof REALTIME_VIEW> = {}
): RealtimeViewTracker {
  const windowMs = options.windowMs ?? REALTIME_VIEW.windowMs
  const minFrames = options.minFrames ?? REALTIME_VIEW.minFrames
  const reestimateEvery = options.reestimateEvery ?? REALTIME_VIEW.reestimateEvery
  const frames: MotionFrame[] = []
  let sinceEstimate = 0
  let state = initialRealtimeViewState(action)

  return {
    push(frame) {
      frames.push(frame)
      const latest = frame.timeMs
      while (frames.length && frames[0].timeMs < latest - windowMs) frames.shift()
      sinceEstimate++
      if (frames.length >= minFrames && sinceEstimate >= reestimateEvery) {
        sinceEstimate = 0
        const estimate = estimateView(frames, effectiveFps(frames), { aspect: frame.aspect })
        state = summarizeRealtimeView(action, estimate)
      }
      return state
    },
    reset() {
      frames.length = 0
      sinceEstimate = 0
      state = initialRealtimeViewState(action)
    },
    state: () => state
  }
}
