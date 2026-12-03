export type ExercisePhase = 'idle' | 'ready' | 'down' | 'up' | 'occluded' | 'complete'

// === Motion Analysis ===

/**
 * 分析动作 id。权威列表在 services/motionTemplates.ts（MOTION_TEMPLATES）；
 * 这里用 string 是为了让同步回来的新动作/历史记录不因旧客户端的联合类型而崩，
 * 界面展示一律走 templateFor()，对未登记 id 有明确兜底。
 */
export type AnalysisAction = string
/**
 * 拍摄视角。oblique = 斜侧（约 30°–60°）：可以计数/看节律/做相对一致性，
 * 但不能套用矢状面或冠状面的绝对角度结论（V2 视角-规则能力矩阵会拦住）。
 */
export type AnalysisView = 'side' | 'front' | 'oblique'
export type AnalysisStatus = 'completed' | 'low-confidence'

export interface MotionAnalysisFinding {
  id?: string
  ruleId: string
  title: string
  detail: string
  timeMs: number | null
  measured: number | null
  unit?: string
  thresholdLabel: string
  sourceLabel: string
  sourceUrl?: string
  /** 本机 IndexedDB 引用；同步到其他设备后取不到图 */
  keyframeRef?: string
  /** 0–1，由关键点质量×视角置信×越界幅度×基线强度推出；findings 是无模式 JSON，服务端原样透传 */
  confidence?: number
  /** 这条关注项来自第几次重复；一致性/步态类没有该字段 */
  repIndex?: number
  /** 规则自带的测量不确定带（单位同 measured）：实测值落在阈值±带内不生成关注项 */
  tolerance?: number
  /** official = 正式关注项；reference = 参考观察（0.45–0.7），不计入问题数 */
  level?: 'official' | 'reference'
}

export interface MotionAnalysisMetric {
  id: string
  label: string
  value: number | string
  unit?: string
}

/** 计数区间校验明细：固定机原计数、保留数、被丢弃区间及原因；用于解释 live/回放计数 */
export interface RepIntervalValidation {
  fixed: number
  kept: number
  dropped: { startMs: number; endMs: number; reason: string }[]
}

export interface RunningPaceInterval {
  startMs: number
  endMs: number
  sampleTimeMs: number
  stepCount: number
  /** 每个连续片段的第一个区间为 100。 */
  speedIndex: number
}

export type RunningPace = (
  | { status: 'unavailable'; reason: 'view' | 'steps' }
  | { status: 'measured'; early: { startMs: number; endMs: number }; late: { startMs: number; endMs: number }; changePercent: number }
) & {
  /** 不跨视角变化、方向变化或落地证据中断比较。旧记录没有该字段。 */
  intervalGroups?: RunningPaceInterval[][]
}

export interface MotionAnalysisResult {
  findings: MotionAnalysisFinding[]
  metrics: MotionAnalysisMetric[]
  repCount: number | null
  gaitCycles: number | null
  /** 可测侧拍区间的分段速度，以及最长连续区间内的前后变化。 */
  runningPace?: RunningPace
  /** 静态保持型动作的分析区间秒数；计次/步态动作为 null */
  holdSeconds?: number | null
  /** 原片回放所用的步态事件及保持区间。 */
  gaitReplay?: Pick<import('@/services/motion-engine/temporal/gait').GaitEventEstimate, 'strikes' | 'method' | 'singleSide'> & { periodSec?: number | null }
  holdRange?: { startMs: number; sampleTimeMs: number; endMs: number }
  usableRatio: number
  /** 本次分析的实际采样帧率；曲线断线判定与缺口阈值都依赖它 */
  fps: number
  /** 逐次摘要；此前算完即丢，现在留给一致性规则、曲线与留存用 */
  reps?: RepAnalysisRecord[]
  /** 站姿弯举全片计数及肘角数据使用的手臂。 */
  elbowMeasurementSide?: 'left' | 'right'
  /** 逐帧角度序列；曲线与关键帧定位用 */
  angles?: MotionAngleSample[]
  /** 由逐帧角度/髋部位置派生的运动学序列；只在本机会话与可选留存里使用 */
  kinematics?: MotionKinematics
  /** V2 自适应分段的自证参数：主信号、上下基线、幅度与噪声；旧记录没有该字段 */
  segmentation?: {
    signal: string
    neutral: number
    bottom: number
    amplitude: number
    noise: number
  }
  /** 首尾不完整的单程动作：只有起身/只有下放/遮挡中断，不混入完整次数 */
  partialRepetitions?: { startMs: number; endMs: number; kind: string; signal: string }[]
  /** V2 计数校验明细：哪些区间被丢弃、为什么（旧记录/非重复动作没有该字段） */
  repValidation?: RepIntervalValidation
  /** 本次结论覆盖的视频时间区间；旧记录没有该字段，按全片处理 */
  analyzedRange?: { startMs: number; endMs: number; source: string }
  /** 因视角/姿态可靠性不足而没有执行的规则；界面必须明示"未评估项" */
  skippedRules?: { ruleId: string; reason: string }[]
  /** 本次分析所属引擎/规则版本口径；趋势按版本断线，不混合比较 */
  engineVersion?: string
  /** 六层证据 JSON：动作/视角/事件/指标/关注项/分析区间 */
  evidence?: MotionEvidenceJson
  /** V2 多证据视角估计；旧记录没有该字段 */
  viewEstimate?: {
    category: string
    yawDeg: number | null
    reliability: number
    temporalStability: number
    observability: Record<string, number>
  }
}

/** 六层证据 JSON：服务端 evidence TEXT 列原样透传，字段可缺省（旧记录没有） */
export interface MotionEvidenceJson {
  versions?: Record<string, string>
  pose?: { usableRatio?: number; meanReliability?: number | null; gaps?: number }
  action?: {
    action?: string
    family?: string | null
    score?: number | null
    margin?: number | null
    confident?: boolean | null
    source?: string
  }
  view?: {
    category?: string
    yawDeg?: number | null
    reliability?: number
    stability?: number
    observability?: Record<string, number>
  } | null
  event?: {
    count?: number
    partialCount?: number
    signal?: string | null
    neutral?: number | null
    bottom?: number | null
    amplitude?: number | null
    holdSeconds?: number | null
  }
  finding?: {
    produced?: number
    official?: number
    reference?: number
    skippedRules?: { ruleId: string; reason: string }[]
  }
  metrics?: { count?: number }
  analyzedRange?: { startMs: number; endMs: number; source: string } | null
  [key: string]: unknown
}

export type RepMeasurement = 'bottomKneeAngle' | 'bottomHipAngle' | 'bottomTrunkAngle'
  | 'endKneeAngle' | 'endHipAngle' | 'endTrunkAngle' | 'depthOffset'
  | 'leftKneeAngle' | 'rightKneeAngle' | 'kneeAnkleRatio' | 'shoulderHeightDiff' | 'hipHeightDiff'
  | 'eccentricMs' | 'bottomHoldMs' | 'bottomPrimaryAngle' | 'endPrimaryAngle'
  | 'rangeOfMotion' | 'bodyAlignment' | 'leftPrimaryAngle' | 'rightPrimaryAngle'

export interface RepMeasurementQuality {
  /** 该次主关节满足测量要求的采样帧占比。 */
  primaryCoverage: number
  hasSampleGap: boolean
  timingObservable: boolean
  /** 有原始数值但证据不够的指标。缺失值仍以 null 表示。 */
  withheld: RepMeasurement[]
}

export interface SquatRepPhases {
  side: 'left' | 'right' | null
  startMs: number | null
  bottomMs: number | null
  endMs: number | null
}

export interface RepAnalysisRecord {
  index: number
  startMs: number
  endMs: number
  bottomMs: number
  bottomKneeAngle: number | null
  bottomHipAngle: number | null
  bottomTrunkAngle: number | null
  endKneeAngle: number | null
  endHipAngle: number | null
  endTrunkAngle: number | null
  depthOffset: number | null
  leftKneeAngle: number | null
  rightKneeAngle: number | null
  kneeAnkleRatio: number | null
  shoulderHeightDiff: number | null
  hipHeightDiff: number | null
  eccentricMs: number | null
  bottomHoldMs: number | null
  visibilityMean: number | null
  /** 通用分段口径：本次实际用的主关节与底部/结束角度；旧记录没有这些字段 */
  primaryJoint?: 'knee' | 'hip' | 'elbow'
  /** 弯举逐次计数、测量与回放使用的同一只手臂。 */
  measurementSide?: 'left' | 'right'
  bottomPrimaryAngle?: number | null
  endPrimaryAngle?: number | null
  rangeOfMotion?: number | null
  bodyAlignment?: number | null
  leftPrimaryAngle?: number | null
  rightPrimaryAngle?: number | null
  /** 深蹲测量使用的关键帧。起止与计数区间各自独立。 */
  phases?: SquatRepPhases
  /** 旧记录可省略。质量字段仅约束测量，完整重复计数独立确定。 */
  quality?: RepMeasurementQuality
}

export interface MotionAngleSample {
  timeMs: number
  visibility: number
  kneeAngle: number | null
  hipAngle: number | null
  trunkAngle: number | null
  /** 弯举等上肢动作的肘角；下肢动作通常为 null */
  elbowAngle?: number | null
}

// === Motion Kinematics ===
// 只存派生序列，不存视频/画面。角量单位 °/s、°/s²；线量按躯干长归一化，
// 单位「躯干长/秒」，不是 m/s——单目世界坐标以髋为原点，给不出对地速度。

export interface MotionKinematicsSample {
  timeMs: number
  /** 平滑后的角度，度 */
  angle: number | null
  /** 角速度，度/秒；正=角度增大（伸展），负=角度减小（屈曲） */
  angularVelocity: number | null
  /** 角加速度，度/秒² */
  angularAcceleration: number | null
}

export interface MotionKinematicsJoint {
  joint: 'knee' | 'hip' | 'trunk'
  side: 'left' | 'right' | null
  samples: MotionKinematicsSample[]
  /** 有效角速度样本 / 总帧数 */
  validRatio: number
}

export interface MotionKinematicsLinearSample {
  timeMs: number
  /** 向上为正，单位：躯干长/秒 */
  velocity: number | null
  acceleration: number | null
}

export interface MotionKinematicsLinear {
  unit: '躯干长/秒'
  /** 线速度来自 2D 图像坐标，未做镜头运动补偿：要求固定机位 */
  assumption?: 'fixed-camera'
  /** 归一化用的躯干长度（2D 归一化单位），仅供诊断 */
  scaleLength: number
  samples: MotionKinematicsLinearSample[]
  validRatio: number
}

export interface MotionKinematicsRep {
  index: number
  startMs: number
  bottomMs: number
  endMs: number
  /** 离心段（角度减小）峰值速度，正值 */
  peakFlexionVelocity: number | null
  /** 向心段（角度增大）峰值速度，正值 */
  peakExtensionVelocity: number | null
  peakAngularAcceleration: number | null
  peakAccelerationTimeMs: number | null
}

export interface MotionKinematics {
  version: string
  primaryJoint: 'knee' | 'hip'
  joints: MotionKinematicsJoint[]
  linear: MotionKinematicsLinear | null
  reps: MotionKinematicsRep[]
  quality: {
    smoothing: 'savitzky-golay'
    windowSec: number
    order: number
    validRatio: number
  }
}

export interface MotionPrecheckResult {
  /** view-unclear：人体与动作都识别到了，只是机位判不准，交给用户点一下视角 */
  verdict: 'ok' | 'degraded' | 'view-unclear' | 'rejected'
  reasons: string[]
  view: AnalysisView | null
  /** 视角判不准时按分离度给出的就近建议，只用于界面预选，不直接当结论 */
  suggestedView?: AnalysisView | null
  repCount: number | null
  /** 计数校验明细（仅重复型动作有）：固定机原计数、保留数、被丢弃区间原因 */
  repValidation?: RepIntervalValidation
  gaitCycles: number | null
  /** 静态保持型动作在预检区间内检测到的秒数；其他类型为 null/缺省 */
  holdSeconds?: number | null
  /** 自动识别的动作；连人体都没过时为 null */
  action: AnalysisAction | null
  /** false = 自动识别特征不明确，需要用户确认或改选动作 */
  actionConfident: boolean
  /** 本次预检实际覆盖的视频时间区间（V2：活跃区间精扫，不再是固定的前 10 秒） */
  analyzedRange?: { startMs: number; endMs: number; source: string }
  /** 采样与粗扫判别信息：解释为什么走 15fps 或 30fps 分支（旧调用/旧记录没有） */
  sampling?: {
    coarseFps: number
    fineFps: number
    gaitCandidate: boolean
    rangeSource: string
    coarseGait: {
      cycles: number
      cadence: number | null
      periodSec: number | null
      method: string
      periodicityR: number | null
    }
    coarseRecognition: {
      family: string
      action: string
      confident: boolean
      kneeSync: number | null
      ankleLiftAmp: number | null
    }
  }
  /** 动作识别明细（候选分数 + 关键特征）：排查边界误判用，界面不展示 */
  classificationDebug?: {
    action: string
    confident: boolean
    candidates: { action: string; family?: string; score: number; margin: number | null }[]
    recognitionFeatures?: Record<string, number | boolean | null>
  }
  /** V2 多证据视角估计摘要；旧调用/旧记录没有该字段 */
  viewEstimate?: {
    category: string
    yawDeg: number | null
    reliability: number
    temporalStability: number
    observability: Record<string, number>
  }
}
