import { request } from './http'
import type { WeighIn } from '@/types/domain'

export async function list(): Promise<WeighIn[]> {
  const body = await request<{ weighIns: WeighIn[] }>('/body-metrics')
  return body.weighIns
}

/**
 * 一天一条：服务端按 date upsert，同一天再次提交是修正。
 * 因此这里既承担“新建”也承担“改值”，不需要单独的 PATCH。
 */
export async function save(entry: WeighIn): Promise<WeighIn> {
  const body = await request<{ weighIn: WeighIn }>('/body-metrics', {
    method: 'POST',
    body: entry,
    idempotencyKey: `weighIn:${entry.clientId ?? entry.id}:${entry.date}`
  })
  return body.weighIn
}

export async function remove(entry: WeighIn): Promise<void> {
  const id = entry.serverId ?? entry.clientId ?? entry.id
  await request<void>(`/body-metrics/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
