import { shallowRef } from 'vue'

/**
 * 助手 → 动作分析页的视频交接。
 * File 对象不能走 URL 参数或路由 state，用一个模块级引用在同一次页面会话里传递：
 * 助手放入，分析页在挂载时（或已经挂载时通过 watch）取走并开始预检。
 */
export const pendingAnalysisVideo = shallowRef<File | null>(null)

export function handOffAnalysisVideo(file: File): void {
  pendingAnalysisVideo.value = file
}

export function takeAnalysisVideo(): File | null {
  const file = pendingAnalysisVideo.value
  pendingAnalysisVideo.value = null
  return file
}
