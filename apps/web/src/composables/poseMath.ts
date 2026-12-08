// 姿态几何与帧时序的纯函数：不碰 DOM，可在 selfcheck 里直接断言。
// 这里是实时跟练与离线分析唯一的几何接缝：关节索引、算角、可见度、选侧都在这一份实现里。
import type { NormalizedLandmark } from '@mediapipe/tasks-vision'

/** 只要求 x/y，NormalizedLandmark 与 motionAnalysis 的 MotionPoint 都能直接传进来 */
export interface GeometryPoint {
  x: number
  y: number
}

export type PoseMetrics = {
  kneeAngle: number | null
  hipAngle: number | null
  elbowAngle: number | null
  visibility: number
  kneeVisibility: number
  elbowVisibility: number
  hipVisibility: number
  kneeSide: 'left' | 'right' | null
  elbowSide: 'left' | 'right' | null
  hipSide: 'left' | 'right' | null
}

/** 12 关节并集：实时原本缺 heel/toe，离线原本缺 elbow/wrist */
export const LANDMARK_INDEX = {
  shoulder: { left: 11, right: 12 },
  elbow: { left: 13, right: 14 },
  wrist: { left: 15, right: 16 },
  hip: { left: 23, right: 24 },
  knee: { left: 25, right: 26 },
  ankle: { left: 27, right: 28 },
  heel: { left: 29, right: 30 },
  toe: { left: 31, right: 32 }
} as const

export const JOINT_POINTS = {
  knee: ['hip', 'knee', 'ankle'],
  elbow: ['shoulder', 'elbow', 'wrist'],
  hip: ['shoulder', 'hip', 'knee']
} as const

export type PoseJoint = keyof typeof JOINT_POINTS
export type PoseSide = 'left' | 'right'

/**
 * 帧级可见度口径：8 个双侧核心点均值，缺失按 0。
 * 缺失关键点不是「可见」的证据；此前实时侧取 6 个左侧点且缺失默认 1，
 * 同一个 0.5 门槛在两条路径上含义不同。统一到离线口径。
 * 注意：喂给状态机的是构成角的三点最小值（jointScore），不是这个帧级均值，
 * 所以本次统一不改变任何一侧的计数，只移动实时的置信度徽章与均值统计。
 */
export const CORE_VISIBILITY_INDICES = [11, 12, 23, 24, 25, 26, 27, 28]

export function clampVisibility(value: unknown): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value as number)) : 0
}

export function frameVisibility(landmarks: NormalizedLandmark[]): number {
  return (
    CORE_VISIBILITY_INDICES.reduce((sum, index) => sum + clampVisibility(landmarks[index]?.visibility), 0) /
    CORE_VISIBILITY_INDICES.length
  )
}

export const EMPTY_POSE_METRICS: PoseMetrics = {
  kneeAngle: null,
  hipAngle: null,
  elbowAngle: null,
  visibility: 0,
  kneeVisibility: 0,
  elbowVisibility: 0,
  hipVisibility: 0,
  kneeSide: null,
  elbowSide: null,
  hipSide: null
}

/**
 * 关键点 x 按画面宽、y 按画面高归一化；直接用 x/y 算角会把画幅当成正方形。
 * aspect = width / height，把 x 还原到与 y 同尺度的像素比例后再算角。
 * 不传 aspect 时保持旧行为（合成测试与没有画幅信息的旧序列）。
 */
function safeAspect(aspect?: number): number {
  return typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0 ? aspect : 1
}

/**
 * 未取整的关节角。运动学求导不能吃取整后的角度：15fps 下 1° 的量化误差
 * 一阶差分就是 15°/s，二阶会放大到 225°/s²，足以让曲线完全失真。
 */
export function angleAtExact(
  a: GeometryPoint,
  vertex: GeometryPoint,
  b: GeometryPoint,
  aspect?: number
): number | null {
  if (![a.x, a.y, vertex.x, vertex.y, b.x, b.y].every(Number.isFinite)) return null
  const scale = safeAspect(aspect)
  const v1x = (a.x - vertex.x) * scale
  const v1y = a.y - vertex.y
  const v2x = (b.x - vertex.x) * scale
  const v2y = b.y - vertex.y
  const magnitude = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y)
  if (!magnitude) return null
  const cos = Math.min(1, Math.max(-1, (v1x * v2x + v1y * v2y) / magnitude))
  return (Math.acos(cos) * 180) / Math.PI
}

export function angleAt(a: GeometryPoint, vertex: GeometryPoint, b: GeometryPoint, aspect?: number): number | null {
  const exact = angleAtExact(a, vertex, b, aspect)
  return exact === null ? null : Math.round(exact)
}

/** 躯干与竖直方向的夹角，未取整；肩在髋下时按 90° 处理，与既有口径一致。 */
export function trunkAngleAt(
  shoulder: GeometryPoint | null,
  hip: GeometryPoint | null,
  aspect?: number
): number | null {
  if (!shoulder || !hip) return null
  if (![shoulder.x, shoulder.y, hip.x, hip.y].every(Number.isFinite)) return null
  const dx = (shoulder.x - hip.x) * safeAspect(aspect)
  const dy = hip.y - shoulder.y
  if (dx === 0 && dy === 0) return null
  return (Math.atan2(Math.abs(dx), Math.max(0, dy)) * 180) / Math.PI
}

/** 构成角的 3 点可见度最小值：喂状态机的可见度口径 */
export function jointVisibility(points: (GeometryPoint & { visibility?: number })[]): number {
  if (points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return 0
  return Math.min(...points.map(point => clampVisibility(point.visibility)))
}

/**
 * 选侧口径：用**顶点关节**自身的可见度（膝角看膝、髋角看髋），与离线原实现一致。
 * 曾试过用「三点最小值」选侧，实测会让 sit-to-stand、peso-muerto-sumo、test_squat
 * 的计数从 1/2/4 掉到 0 —— 椅子/杠铃遮挡使三点最小值在左右两侧剧烈翻转。
 * 统一是统一到既有离线语义，不是统一到新语义，这样才能保证真实素材计数不变。
 */
export function jointScore(vertex: GeometryPoint & { visibility?: number }): number {
  if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y)) return 0
  return clampVisibility(vertex.visibility)
}

export function pointInFrame(point: GeometryPoint): boolean {
  return point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
}

export function jointReadings(landmarks: NormalizedLandmark[], joint: PoseJoint, aspect?: number) {
  function read(side: PoseSide) {
    const points = JOINT_POINTS[joint].map(point => landmarks[LANDMARK_INDEX[point][side]])
    const angle = points.every(Boolean) ? angleAt(points[0], points[1], points[2], aspect) : null
    return {
      side,
      angle,
      visibility: angle === null ? 0 : jointVisibility(points),
      vertexScore: angle === null ? 0 : jointScore(points[1]),
      inFrame: angle !== null && points.every(pointInFrame)
    }
  }
  return { left: read('left'), right: read('right') }
}

export function computeMetrics(landmarks: NormalizedLandmark[], aspect?: number): PoseMetrics {
  if (landmarks.length < 28) {
    return { ...EMPTY_POSE_METRICS }
  }
  const visibility = frameVisibility(landmarks)
  const byVertex = (joint: PoseJoint) => {
    const { left, right } = jointReadings(landmarks, joint, aspect)
    return right.vertexScore > left.vertexScore ? right : left
  }
  const knee = byVertex('knee')
  const elbow = byVertex('elbow')
  const hip = byVertex('hip')
  return {
    visibility,
    kneeAngle: knee.angle,
    hipAngle: hip.angle,
    elbowAngle: elbow.angle,
    kneeVisibility: knee.visibility,
    elbowVisibility: elbow.visibility,
    hipVisibility: hip.visibility,
    kneeSide: knee.angle === null ? null : knee.side,
    elbowSide: elbow.angle === null ? null : elbow.side,
    hipSide: hip.angle === null ? null : hip.side
  }
}

/**
 * detectForVideo 要求时间戳严格递增。这里用媒体时间（帧自己的时间戳）而不是墙钟：
 * rAF 抖动、后台标签页与掉帧都不会再污染相邻两帧的间隔。
 * 返回 null 表示这一帧没有更新（重复帧或时钟倒退），应当跳过而不是硬塞一个相等的时间戳。
 */
export function nextTimestamp(mediaTimeMs: number, lastTs: number): number | null {
  if (!Number.isFinite(mediaTimeMs) || mediaTimeMs <= 0) return null
  // MediaPipe 会把毫秒转换成整数微秒；浮点数虽递增，转换后仍可能是同一个时间戳。
  // 视频帧不需要亚毫秒精度，统一到整数毫秒，重复帧直接跳过。
  const timestamp = Math.floor(mediaTimeMs)
  return timestamp > lastTs ? timestamp : null
}
