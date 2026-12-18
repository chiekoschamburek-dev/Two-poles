import { request } from './http'
import type { MotionAnalysis } from '@/types/domain'

export async function create(analysis: MotionAnalysis): Promise<MotionAnalysis> {
  const body = await request<{ analysis: MotionAnalysis }>('/analyses', {
    method: 'POST',
    body: analysis,
    idempotencyKey: analysis.clientId ?? analysis.id
  })
  return body.analysis
}

/** 只更新关联训练记录与 AI 动作分析字段，其余测量数据创建后不可改 */
export async function updateLink(analysis: MotionAnalysis): Promise<MotionAnalysis> {
  const id = analysis.serverId ?? analysis.clientId ?? analysis.id
  const body = await request<{ analysis: MotionAnalysis }>(`/analyses/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: { sessionId: analysis.sessionId ?? null, aiAnalysis: analysis.aiAnalysis ?? null }
  })
  return body.analysis
}

export async function remove(analysis: MotionAnalysis): Promise<void> {
  const id = analysis.serverId ?? analysis.clientId ?? analysis.id
  await request<void>(`/analyses/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
