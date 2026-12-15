// ===== Domain Type Definitions =====

export type SyncState = 'pending' | 'synced' | 'conflict'

export type MealCompleteness = 'complete' | 'partial' | 'unknown'

export type FoodCategory =
  '谷薯类' | '蔬菜类' | '水果类' | '蛋类' | '奶类' | '肉类' | '豆类' | '坚果类' | '油脂类' | '其他'

export type TrainingType = '跑步' | '动态热身' | '坐站训练' | '站姿弯举' | '舒缓整理' | '其他'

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
  | {
      status: 'measured'
      early: { startMs: number; endMs: number }
      late: { startMs: number; endMs: number }
      changePercent: number
    }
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
  gaitReplay?: Pick<
    import('@/services/motion-engine/temporal/gait').GaitEventEstimate,
    'strikes' | 'method' | 'singleSide'
  > & { periodSec?: number | null }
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

export type RepMeasurement =
  | 'bottomKneeAngle'
  | 'bottomHipAngle'
  | 'bottomTrunkAngle'
  | 'endKneeAngle'
  | 'endHipAngle'
  | 'endTrunkAngle'
  | 'depthOffset'
  | 'leftKneeAngle'
  | 'rightKneeAngle'
  | 'kneeAnkleRatio'
  | 'shoulderHeightDiff'
  | 'hipHeightDiff'
  | 'eccentricMs'
  | 'bottomHoldMs'
  | 'bottomPrimaryAngle'
  | 'endPrimaryAngle'
  | 'rangeOfMotion'
  | 'bodyAlignment'
  | 'leftPrimaryAngle'
  | 'rightPrimaryAngle'

export interface RepMeasurementQuality {
  /** 该次主关节满足测量要求的采样帧占比。 */
  primaryCoverage: number
  hasSampleGap: boolean
  timingObservable: boolean
  /** 有原始数值但证据不够的指标。缺失值仍以 null 表示。 */
  withheld: RepMeasurement[]
  /** 测量口径的补充说明，例如底部关键帧不可靠时改用了哪一帧。 */
  notes?: string[]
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

/** AI 动作分析的一条观察：结论 + 说明 + 参考依据 */
export interface MotionAiObservation {
  title: string
  detail: string
  basis: string
}

/** AI 动作分析的完整结果：由测量数据 + 关键帧截图生成，只展示文字结论，测量值仍留在记录里供复查 */
export interface MotionAiAnalysis {
  summary: string
  observations: MotionAiObservation[]
  suggestions: string[]
  limitations?: string
  model?: string
  createdAt: string
}

export interface MotionAnalysis {
  id: string
  userId: string
  date: string
  action: AnalysisAction
  exerciseName: string
  view: AnalysisView
  status: AnalysisStatus
  lowConfidenceReasons: string[]
  findings: MotionAnalysisFinding[]
  metrics: MotionAnalysisMetric[]
  repCount: number | null
  gaitCycles: number | null
  /** 可用帧占比：影响结果可信度，趋势里据此标注 */
  usableRatio?: number
  sessionId?: string
  ruleVersion: string
  /** V2：因视角/可靠性不足而未执行的规则；历史记录也要能解释"为什么没评估" */
  skippedRules?: { ruleId: string; reason: string }[]
  /** V2：本次结论覆盖的视频区间 */
  analyzedRange?: { startMs: number; endMs: number; source: string }
  /** V2：引擎版本口径；趋势按版本断线，不混合比较 */
  engineVersion?: string
  /** V2：六层证据 JSON 文本（服务端 evidence TEXT 列同口径） */
  evidence?: string
  /** AI 动作分析结果；旧记录或关闭 AI 分析时没有 */
  aiAnalysis?: MotionAiAnalysis
  createdAt: string
  clientId?: string
  serverId?: string
  updatedAt?: string
  _sync?: SyncState
}

// === User & Profile ===

/** 目标类型：比赛目标与周期目标二选一，但两边的已填内容都要留住 */
export type GoalType = 'competition' | 'cycle'

/** 一条 PB。成绩存用户输入的原文，比较时再解析成秒 / 米 */
export interface PersonalBest {
  id: string
  /** 项目名，可以是预设项也可以是自定义 */
  event: string
  /** 径赛按时间、田赛按距离 */
  track: boolean
  /** 原始输入：11.23 / 2:05.3 / 6.85 m */
  result: string
  date?: string
  notes?: string
}

/** 健身房极限数据。kind 区分"实测 1RM"与"训练中最高重量"，不互相反推 */
export interface GymRecord {
  id: string
  lift: string
  weight: number
  reps?: number
  kind: '1rm' | 'working'
  date?: string
}

export interface UserProfile {
  id: string

  // Common fields
  nickname?: string
  avatarDataUrl?: string
  age: number
  goal: string
  experience: string
  availableTimes: string[]
  equipment: string[]
  /** 常训练的场地，供 F04 过滤；旧档案可能没有这个字段 */
  availableVenues?: string[]
  restrictions: string[]

  // 身体数据（选填）
  /** 身高 cm */
  height?: number
  /** 体重 kg；旧档案里已有这个字段，继续沿用 */
  weight?: number

  // 专项与周期字段（选填，所有用户都可填写）
  /** 专项 / 主项，可多选；空数组与没填同义。旧档案的 discipline 由 profileRules.disciplinesOf() 迁入 */
  disciplines?: string[]
  /** 旧档案的单选专项。只用于读取历史数据，保存时不再写这个字段 */
  discipline?: string
  cyclePhase?: string
  cycleStartDate?: string
  cycleEndDate?: string
  targetEvent?: string
  /** 目标类型，只决定档案页先展开哪一块 */
  goalType?: GoalType
  /** 比赛目标：日期与目标成绩 */
  targetEventDate?: string
  targetResult?: string
  /** 周期目标：这一阶段的重点 */
  cycleFocus?: string
  /** PB 与健身房极限都是追加式历史，不覆盖 */
  personalBests?: PersonalBest[]
  gymRecords?: GymRecord[]
  /** 最近一次本地修改时间；用于与同步层做 last-write-wins */
  updatedAt?: string
}

// === Plan & Versioning ===

export interface Plan {
  id: string
  userId: string
  version: number
  createdAt: string
  /** 给用户看的一句话说明；技术版本号放在 ruleVersion，不拼进这里 */
  reason: string
  /** 生成/调整该计划所用的规则版本；只在数据层使用，界面不展示代号 */
  ruleVersion?: string
  weekStartDate: string
  weekEndDate: string
  items: PlanItem[]
  source?: 'rules' | 'llm' | 'image'
  clientId?: string
  serverId?: string
  updatedAt?: string
  _sync?: SyncState
}

export interface PlanItem {
  id: string
  serverId?: string
  planId: string
  date: string
  exerciseId?: string
  exerciseName: string
  type: TrainingType
  plannedDuration?: number // minutes
  plannedDistance?: number // meters
  plannedSets?: number
  plannedReps?: number
  /** time 模式每组保持秒数；旧计划没有这个字段时回退动作库默认 */
  plannedHoldSeconds?: number
  /** steps 模式目标分钟；旧计划没有这个字段时回退动作库默认 */
  plannedTargetMinutes?: number
  note?: string
  completed: boolean
  alternatives?: AlternativeExercise[]
}

export interface AlternativeExercise {
  id: string
  name: string
  reason: string
  duration?: number
  sets?: number
  reps?: number
}

export interface PlanChange {
  itemId: string
  type: 'unchanged' | 'changed'
  oldValue?: Partial<PlanItem>
  newValue?: Partial<PlanItem>
}

export type AdjustmentResolutionStatus = 'accepted' | 'dismissed'

/**
 * 一条已处理的调整建议。带 updatedAt 是为了跨设备合并：
 * 同一条建议在两台设备上都点过时，按时间取较新的那次，而不是谁后同步谁赢。
 */
export interface AdjustmentResolutionEntry {
  status: AdjustmentResolutionStatus
  /** ISO 时间；旧版本记录没有该字段时为 '' */
  updatedAt: string
}

/**
 * 已处理的调整建议 key → 用户当时的选择。
 * key 里的场次用 clientId（跨设备稳定），计划项用 item.id（服务端按 client_item_id 回传，同样稳定），
 * 因此同一批证据在不同设备上算出的 key 一致，可以安全同步。
 */
export type AdjustmentResolutions = Record<string, AdjustmentResolutionEntry>

/** 补剂提醒：本机先写，按账号归属；不进云同步，随 JSON 备份一起导出 */
export interface SupplementReminder {
  id: string
  userId?: string
  name: string
  /** 剂量或备注，例如「1 粒」「5 g」 */
  dosage: string
  /** 每日提醒时间，HH:mm，已排序去重 */
  times: string[]
  enabled: boolean
  createdAt: string
  updatedAt: string
  _sync?: SyncState
}

// === Body metrics ===

/**
 * 一次体重/体成分记录。日期是主键语义（同一天只保留一条，再次录入即覆盖），
 * 档案里的 weight 只是“当前体重”镜像，历史以这里为准。
 */
export interface WeighIn {
  id: string
  userId: string
  /** 测量日期，YYYY-MM-DD */
  date: string
  weightKg: number
  /** 体脂率 %，选填 */
  bodyFatPct?: number
  note?: string
  createdAt: string
  clientId?: string
  serverId?: string
  updatedAt?: string
  _sync?: SyncState
}

// === Training & Sessions ===

export interface TrainingSession {
  id: string
  userId: string
  planItemId?: string
  date: string
  exerciseName: string
  type: TrainingType

  // Execution data
  actualDuration?: number // minutes
  actualDistance?: number // meters
  actualSets?: number
  actualReps?: number

  // Feedback
  completionStatus: 'completed' | 'partial' | 'skipped'
  completionReason?: string
  rpe: number | null // 0-10, null if not recorded
  discomfort: boolean
  notes?: string

  // Camera demo metadata
  cameraUsed: boolean
  /** 摄像头实际确认的次数；actualReps 保留用户修正后的记录值。 */
  countedReps?: number
  manualCorrections: number
  confidence?: number
  /** 实时跟练按个人起始姿势校准后的中立位；离线分析不带（固定文献阈值），趋势据此区分口径 */
  calibratedNeutral?: number

  createdAt: string
  clientId?: string
  serverId?: string
  updatedAt?: string
  _sync?: SyncState
}

export interface SessionFeedback {
  sessionId: string
  duration?: number
  distance?: number
  rpe: number | null
  discomfort: boolean
  reason?: string
  notes?: string
}

// === Meals & Nutrition ===

export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack'

export interface Meal {
  id: string
  userId: string
  date: string
  mealType: MealType
  time: string
  completeness: MealCompleteness
  items: MealItem[]
  analyzed: boolean
  analysis?: MealAnalysis
  createdAt: string
  /** 本机压缩缩略图（data URL）；旧记录没有这个字段 */
  photoThumb?: string
  /** 本机原图在 IndexedDB 里的 key；旧记录没有这个字段 */
  photoId?: string
  clientId?: string
  serverId?: string
  updatedAt?: string
  _sync?: SyncState
}

/** 照片识别模型给出的粗估热量；不是权威成分表数值，只作可选展示 */
export interface ModelEnergyEstimate {
  low: number
  high: number
  note?: string
}

export interface MealItem {
  id: string
  serverId?: string
  mealId: string
  foodId: string
  foodName: string
  category: FoodCategory
  portionSize?: number
  portionUnit?: string
  confirmed: boolean
  /** 条目来源：手动填写或照片识别后由用户确认 */
  source?: 'manual' | 'photo'
  /** 照片识别时的最高置信度 */
  photoConfidence?: number
  /** 识别模型明确标记不确定，或类别只能落到"其他" */
  uncertain?: boolean
  /** 用户已逐项确认过；覆盖低置信度与"其他"类别的待确认标记 */
  userConfirmed?: boolean
  /** 识别模型给出的粗略热量区间，旧记录没有这个字段 */
  modelEnergy?: ModelEnergyEstimate
}

/** 表单里的一行草稿：类别有默认值，份量允许留空（留空即"部分记录"） */
export interface MealDraft {
  foodName: string
  category: FoodCategory
  portionSize: number | ''
  portionUnit: string
  source?: 'manual' | 'photo'
  photoConfidence?: number
  uncertain?: boolean
  /** 用户已明确确认这一项（识别结果或手动录入） */
  userConfirmed?: boolean
  modelEnergy?: ModelEnergyEstimate
}

export interface EnergyEstimateRef {
  foodName: string
  low: number
  high: number
  grams: number
  /** 数值口径，例："熟重 · 116 kcal/100 g · 1 碗=250 g（本机口径）" */
  basis: string
  source: string
  /** 记录当时的"1 单位=几克"；改造前的历史记录没有这几个字段 */
  gramsPerUnit?: number
  unitOwn?: boolean
  unit?: string
}

export interface MealAnalysis {
  id: string
  mealId: string
  categoryCoverage: FoodCategory[]
  missingCategories: FoodCategory[]
  unknownItems: string[]
  hasNutritionEstimate: boolean
  /** 仅当用户在设置里打开热量粗估时才有值；一律以区间呈现 */
  estimateRefs?: EnergyEstimateRef[]
  ruleVersion: string
  limitations: string[]
  createdAt: string
}

// === Reports ===

export interface WeeklyReport {
  userId: string
  weekStartDate: string
  weekEndDate: string

  // Training summary
  /** 计划场次：计划条目所在的天数 */
  plannedSessions: number
  /** 有记录场次：本周有训练记录的天数，含非计划日 */
  completedSessions: number
  /** 计划日中有记录的天数：completionRate 的分子，单独给出来才能被复算 */
  recordedPlannedSessions?: number
  /** 有记录但不在计划日的天数 */
  offPlanSessions?: number
  totalDuration: number
  totalDistance: number

  // Load summary
  totalLoad: number | null
  loadByDay: (number | null)[]
  missingSessions: string[]

  // Meal summary
  totalMeals: number
  recordedMeals: number
  completeMeals: number
  categoryCoverage: Record<FoodCategory, number>

  // Meta
  dataQuality: string[]
  ruleVersion: string
}

// === Camera Demo ===

export interface DemoEvent {
  time: number // milliseconds from start
  state: ExercisePhase
  confidence: number
  count?: number
  message?: string
}

// === Settings & Privacy ===

export interface PrivacySettings {
  cameraEnabled: boolean
  exportFormat: 'json' | 'csv'
  /** 热量粗估默认关闭：单张照片估不出分量，只在用户主动打开时才显示区间 */
  showEnergyEstimate: boolean
  /** 饮食记录里保存压缩缩略图（仅本机，用于回看这次拍的照片） */
  saveFoodPhotoLocally: boolean
  /**
   * 默认关闭：开启后跟练与动作分析的关节角度/关键点坐标会存进本机 IndexedDB 供回看曲线。
   * 画面与视频本身始终不落盘；派生几何数据仍属运动生物特征邻近数据，故需显式同意。
   */
  saveMotionSeriesLocally: boolean
  /** 最近一次本地修改时间；用于与同步层做 last-write-wins */
  updatedAt?: string
}

/** F19 语音节奏播报：默认关闭，避免与读屏的 aria-live 提示双声道同时发声 */
export interface SpeechSettings {
  enabled: boolean
  /** 本机中文音色的 voiceURI；空串 = 用枚举到的第一个中文音色 */
  voiceURI: string
}

/** 三态而不是开关：调研指出"半适配深色"和"强制深色"都是高频差评，默认跟随系统 */
export type ThemePreference = 'system' | 'light' | 'dark'

/** 计划项标记完成后的整行显示方式 */
export type PlanCompletionStyle = 'highlight' | 'strike'

// === Toast Notifications ===

export interface Toast {
  id: string
  type: 'success' | 'error' | 'warning' | 'info'
  title: string
  message?: string
  duration?: number
  dismissible: boolean
  /** 可选的操作按钮，例如“有新版本 → 立即刷新” */
  action?: { label: string; run: () => void }
}
