// 源视频帧率估计。浏览器对暂停/seek 的 <video> 不暴露帧率，只能短暂播放，
// 用 requestVideoFrameCallback 的 mediaTime 采样相邻帧间隔，再取中位数。
// 纯函数单独放这里，selfcheck 可在没有 DOM 的环境里断言。
export const COMMON_FRAME_RATES = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60] as const

/** 把估计值吸附到最接近的常见帧率；都不接近（>4%）时保留两位小数。 */
export function snapFrameRate(raw: number): number | null {
  if (!Number.isFinite(raw) || raw < 10 || raw > 100) return null
  let best: number | null = null
  let bestError = Number.POSITIVE_INFINITY
  for (const rate of COMMON_FRAME_RATES) {
    const error = Math.abs(raw - rate) / rate
    if (error < bestError) {
      best = rate
      bestError = error
    }
  }
  if (best !== null && bestError <= 0.04) return best
  return Math.round(raw * 100) / 100
}

/** 从若干帧的 mediaTime（秒）估计帧率；样本不足或间隔异常时返回 null。 */
export function estimateFrameRate(mediaTimes: readonly number[]): number | null {
  const unique = [...new Set(mediaTimes.filter(value => Number.isFinite(value)))].sort((a, b) => a - b)
  if (unique.length < 5) return null
  const deltas: number[] = []
  for (let index = 1; index < unique.length; index += 1) {
    const delta = unique[index] - unique[index - 1]
    if (delta > 0) deltas.push(delta)
  }
  if (deltas.length < 4) return null
  deltas.sort((a, b) => a - b)
  const median = deltas[Math.floor(deltas.length / 2)]
  if (!(median > 0)) return null
  return snapFrameRate(1 / median)
}

/**
 * 采样率不能高于源帧率：高于它只会把同一帧重复送进推理，
 * 视觉上没变化，却让按名义 fps 求出的角速度/步频系统性偏小。
 */
export function capFpsToSource(nominal: number, source: number | null | undefined): number {
  return source && source > 0 ? Math.min(nominal, source) : nominal
}
