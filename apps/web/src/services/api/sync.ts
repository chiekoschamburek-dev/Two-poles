import { request } from './http'
import type { Meal, MotionAnalysis, Plan, PrivacySettings, TrainingSession, UserProfile, WeighIn } from '@/types/domain'
import type { RemoteAdjustmentResolution } from './adjustments'

export interface DeletedRecord {
  id: string
  clientId?: string
}

export interface SyncHasMore {
  sessions: boolean
  meals: boolean
  analyses: boolean
  plans: boolean
  weighIns: boolean
  adjustmentResolutions: boolean
}

export interface RemoteSyncSnapshot {
  serverTime: string
  /** 账号数据纪元；旧服务端不返回，视为未知 */
  dataVersion?: number
  profile: UserProfile | null
  privacy: PrivacySettings | null
  sessions: TrainingSession[]
  meals: Meal[]
  plans: Plan[]
  analyses: MotionAnalysis[]
  /** 体重记录；旧服务端不返回，视为空 */
  weighIns?: WeighIn[]
  /** 已处理的调整建议；缺省视为空，旧服务端不会返回这一项 */
  adjustmentResolutions?: RemoteAdjustmentResolution[]
  deleted: {
    sessions: DeletedRecord[]
    meals: DeletedRecord[]
    plans: DeletedRecord[]
    analyses: DeletedRecord[]
    weighIns?: DeletedRecord[]
  }
  /** 分页标记；旧服务端不返回，按“没有更多”处理 */
  hasMore?: Partial<SyncHasMore>
}

export async function pull(since?: string): Promise<RemoteSyncSnapshot> {
  const suffix = since ? `?since=${encodeURIComponent(since)}` : ''
  return request<RemoteSyncSnapshot>(`/sync${suffix}`, { timeoutMs: 30_000 })
}

/** 首次同步按页拉取：单次响应有上限，避免新设备一次下载账号全部历史。 */
export async function pullPage(offset: number, limit: number): Promise<RemoteSyncSnapshot> {
  return request<RemoteSyncSnapshot>(`/sync?limit=${limit}&offset=${offset}`, { timeoutMs: 30_000 })
}

const PAGE_SIZE = 200
const MAX_PAGES = 100

function keyOf(item: { id?: string; clientId?: string; key?: string }): string {
  return item.clientId ?? item.id ?? item.key ?? ''
}

function appendUnique<T extends { id?: string; clientId?: string; key?: string }>(
  target: T[],
  source: T[],
  seen: Set<string>
): void {
  for (const item of source) {
    const key = keyOf(item)
    if (key && seen.has(key)) continue
    if (key) seen.add(key)
    target.push(item)
  }
}

/**
 * 不带 since 时逐页拉全量，合并成一份快照。增量同步仍是一次请求。
 * 页面按同一个 offset 推进；各集合大小不同，某一集合先拉完时后续页返回空数组，直到全部 hasMore 为 false。
 */
export async function pullAll(since?: string): Promise<RemoteSyncSnapshot> {
  if (since) return pull(since)
  let merged: RemoteSyncSnapshot | null = null
  const seen = {
    sessions: new Set<string>(),
    meals: new Set<string>(),
    analyses: new Set<string>(),
    plans: new Set<string>(),
    weighIns: new Set<string>(),
    adjustmentResolutions: new Set<string>()
  }
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const chunk = await pullPage(page * PAGE_SIZE, PAGE_SIZE)
    if (!merged) {
      merged = {
        ...chunk,
        sessions: [],
        meals: [],
        analyses: [],
        plans: [],
        weighIns: [],
        adjustmentResolutions: []
      }
    }
    appendUnique(merged.sessions, chunk.sessions ?? [], seen.sessions)
    appendUnique(merged.meals, chunk.meals ?? [], seen.meals)
    appendUnique(merged.analyses, chunk.analyses ?? [], seen.analyses)
    appendUnique(merged.plans, chunk.plans ?? [], seen.plans)
    appendUnique(merged.weighIns!, chunk.weighIns ?? [], seen.weighIns)
    appendUnique(merged.adjustmentResolutions!, chunk.adjustmentResolutions ?? [], seen.adjustmentResolutions)
    merged.serverTime = chunk.serverTime
    merged.dataVersion = chunk.dataVersion ?? merged.dataVersion
    merged.profile = merged.profile ?? chunk.profile
    merged.privacy = merged.privacy ?? chunk.privacy
    // 首次同步服务端不返回墓碑；保留最后一次的 deleted 以防旧服务端实现返回。
    merged.deleted = chunk.deleted ?? merged.deleted
    if (!Object.values(chunk.hasMore ?? {}).some(Boolean)) break
  }
  return merged ?? pullPage(0, PAGE_SIZE)
}
