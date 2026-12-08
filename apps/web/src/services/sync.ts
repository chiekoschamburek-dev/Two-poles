import { reactive } from 'vue'
import type {
  AdjustmentResolutionStatus,
  Meal,
  MotionAnalysis,
  Plan,
  PlanChange,
  PrivacySettings,
  SessionFeedback,
  TrainingSession,
  UserProfile,
  WeighIn
} from '@/types/domain'
import { ApiError, apiEnabled, clearAccessToken, getDataVersion, setDataVersion } from './api/http'
import * as authApi from './api/auth'
import type { AuthUser } from './api/auth'
import * as profileApi from './api/profile'
import * as sessionsApi from './api/sessions'
import * as mealsApi from './api/meals'
import * as plansApi from './api/plans'
import * as analysesApi from './api/analyses'
import * as bodyMetricsApi from './api/bodyMetrics'
import * as adjustmentsApi from './api/adjustments'
import * as settingsApi from './api/settings'
import * as remoteSync from './api/sync'
import type { RemoteAdjustmentResolution } from './api/adjustments'
import type { RemoteSyncSnapshot } from './api/sync'
import {
  clearOutboxFor,
  enqueue,
  listOutbox,
  listOutboxFor,
  opOwner,
  pendingCount,
  removeOp,
  setOpInFlight,
  updateOp
} from './outbox'
import type { OutboxKind, OutboxOp } from './outbox'
import {
  clearSyncMeta,
  readDataVersion,
  readSyncConflicts,
  readSyncMeta,
  readSyncOwner,
  writeDataVersion,
  writeSyncConflicts,
  writeSyncMeta,
  writeSyncOwner
} from './storage'

export type SyncStatus = 'local' | 'idle' | 'syncing' | 'offline' | 'error' | 'unauthorized'

export interface SyncConflict {
  id: string
  kind: 'session' | 'meal' | 'analysis' | 'plan' | 'adjustment' | 'profile' | 'weighIn'
  clientId: string
  message: string
  at: string
  latestPlan?: Plan
}

export interface UploadBatch {
  profile: UserProfile | null
  privacy: PrivacySettings | null
  sessions: TrainingSession[]
  meals: Meal[]
  plans: Plan[]
  analyses?: MotionAnalysis[]
  weighIns?: WeighIn[]
  /** 待上报的「已处理调整建议」；缺省视为没有 */
  adjustmentResolutions?: { key: string; status: AdjustmentResolutionStatus; updatedAt: string }[]
}

export interface SyncHandlers {
  getUploadBatch: (firstSync: boolean) => UploadBatch
  applyRemote: (snapshot: RemoteSyncSnapshot) => void
  markProfileSynced: (profile: UserProfile, uploadedAt?: string) => void
  markPrivacySynced: (privacy: PrivacySettings, uploadedAt?: string) => void
  markSessionSynced: (clientId: string, session: TrainingSession, pending: boolean) => void
  markMealSynced: (clientId: string, meal: Meal, pending: boolean) => void
  markPlanSynced: (clientId: string, plan: Plan, pending: boolean) => void
  markAnalysisSynced?: (clientId: string, analysis: MotionAnalysis, pending: boolean) => void
  markWeighInSynced?: (clientId: string, entry: WeighIn, pending: boolean) => void
  /** 服务端回写了「已处理调整建议」的胜出结果，本机按它覆盖 */
  markAdjustmentResolved?: (resolution: RemoteAdjustmentResolution) => void
  /** 服务端数据纪元变大（其它设备清了账号数据）时，清掉本机当前账号的副本 */
  resetLocalData?: () => void
  markConflict: (kind: SyncConflict['kind'], clientId: string, message: string) => void
  /** 冲突里的记录重新排队（409 已经把 outbox 项删掉，光靠 retryConflict 找不到 op） */
  retryRecord?: (kind: 'session' | 'meal' | 'analysis' | 'weighIn', clientId: string) => boolean
}

export const syncState = reactive({
  apiEnabled,
  status: (apiEnabled ? 'idle' : 'local') as SyncStatus,
  user: null as AuthUser | null,
  /** 这次登录可以接管本机既有记录（首次登录）；换账号时为 false，绝不把上一个账号的数据补传过去 */
  adoptingLocalData: true,
  lastSyncAt: '',
  lastRemoteProfileAt: '',
  lastRemotePrivacyAt: '',
  error: '',
  conflicts: [] as SyncConflict[],
  pending: 0
})

let handlers: SyncHandlers | null = null
let syncPromise: Promise<void> | null = null
let scheduled: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryAttempt = 0
let listenersBound = false
let maintenance = false

function cancelScheduledSync() {
  if (scheduled) clearTimeout(scheduled)
  scheduled = null
  resetRetry()
}

function persistConflicts() {
  writeSyncConflicts(syncState.conflicts)
}

function loadConflicts() {
  syncState.conflicts = readSyncConflicts<SyncConflict>().filter(item => item && typeof item.id === 'string')
}

export function addConflict(kind: SyncConflict['kind'], clientId: string, message: string, latestPlan?: Plan) {
  const at = new Date().toISOString()
  const id = `${kind}:${clientId}`
  syncState.conflicts = [
    { id, kind, clientId, message, at, latestPlan },
    ...syncState.conflicts.filter(item => item.id !== id)
  ].slice(0, 50)
  persistConflicts()
  handlers?.markConflict(kind, clientId, message)
}

export function clearConflict(id: string) {
  syncState.conflicts = syncState.conflicts.filter(item => item.id !== id)
  persistConflicts()
}

export function retryConflict(conflict: SyncConflict) {
  let requeued = 0
  for (const op of listOutbox()) {
    if (op.clientId === conflict.clientId && op.status === 'failed') {
      updateOp(op.id, {
        status: 'pending',
        attempts: 0,
        nextAt: new Date().toISOString(),
        error: undefined
      })
      requeued += 1
    }
  }
  // 409 冲突会把 outbox 项删掉，只清列表会让记录永远停在 _sync='conflict'。
  // 没有旧 op 可重排时，让 store 把记录重新标成 pending 并入队。
  if (
    !requeued &&
    (conflict.kind === 'session' ||
      conflict.kind === 'meal' ||
      conflict.kind === 'analysis' ||
      conflict.kind === 'weighIn')
  ) {
    if (!handlers?.retryRecord?.(conflict.kind, conflict.clientId)) return
  }
  clearConflict(conflict.id)
  resetRetry()
  scheduleSync(0)
}

export function clearAllConflicts() {
  syncState.conflicts = []
  persistConflicts()
}

function bindNetworkListeners() {
  if (listenersBound || typeof window === 'undefined') return
  listenersBound = true
  window.addEventListener('online', () => {
    if (syncState.user) void syncNow()
  })
  window.addEventListener('offline', () => {
    if (syncState.user) syncState.status = 'offline'
  })
}

export function configureSync(next: SyncHandlers) {
  handlers = next
}

let bootstrapPromise: Promise<void> | null = null

export function bootstrapSync(): Promise<void> {
  if (!apiEnabled) {
    syncState.status = 'local'
    return Promise.resolve()
  }
  // 单飞：应用启动与「重新挂载」可能各触发一次，重复 refresh 会让账号归属判断看到两个 owner
  if (bootstrapPromise) return bootstrapPromise
  bootstrapPromise = (async () => {
    bindNetworkListeners()
    loadConflicts()
    syncState.pending = 0
    const meta = readSyncMeta()
    const restored = await authApi.refresh()
    if (!restored) {
      syncState.status = 'idle'
      return
    }
    syncState.user = restored.user
    // 同一个账号回来可以继续接管本机记录；换账号时只拉取，不把本机旧数据补传过去。
    // 只有设备还没有任何账号归属时才写入 owner；换号后必须保留原 owner，否则下次启动
    // 会把“换号”误判成“首次登录”，重新接管上一个账号的记录。
    const owner = readSyncOwner()
    syncState.adoptingLocalData = !owner || owner === restored.user.id
    if (!owner) writeSyncOwner(restored.user.id)
    setDataVersion(readDataVersion(restored.user.id))
    syncState.pending = pendingCount(restored.user.id)
    syncState.lastSyncAt = meta && meta.userId === restored.user.id ? meta.lastSyncAt : ''
    syncState.status = 'idle'
    await syncNow()
  })().finally(() => {
    bootstrapPromise = null
  })
  return bootstrapPromise
}

async function afterAuth(result: authApi.AuthResult) {
  const owner = readSyncOwner()
  syncState.adoptingLocalData = !owner || owner === result.user.id
  syncState.user = result.user
  // 同上：已有 owner 时不要覆盖。换号后 owner 仍指向上一个账号，重启才不会误判为首次登录。
  if (!owner) writeSyncOwner(result.user.id)
  setDataVersion(readDataVersion(result.user.id))
  syncState.pending = pendingCount(result.user.id)
  syncState.error = ''
  syncState.status = 'idle'
  syncState.lastSyncAt = ''
  syncState.lastRemoteProfileAt = ''
  syncState.lastRemotePrivacyAt = ''
  syncState.conflicts = []
  persistConflicts()
  clearSyncMeta()
  resetRetry()
  await syncNow()
}

export async function register(identifier: string, password: string): Promise<{ existing: boolean }> {
  await syncPromise
  const result = await authApi.register(identifier, password)
  await afterAuth(result)
  return { existing: !!result.existing }
}

export async function login(identifier: string, password: string) {
  await syncPromise
  await afterAuth(await authApi.login(identifier, password))
}

export async function deviceLogin() {
  await syncPromise
  await afterAuth(await authApi.device())
}

export async function bindAccount(identifier: string, password: string) {
  const user = await authApi.bind(identifier, password)
  syncState.user = user
  // 绑定后立刻补传本机记录：否则用户会以为「绑定没生效」，要等下一次主动操作才同步
  await syncNow()
  return user
}

export async function logout() {
  await syncPromise
  cancelScheduledSync()
  await authApi.logout()
  resetRetry()
  syncState.user = null
  syncState.lastSyncAt = ''
  syncState.lastRemoteProfileAt = ''
  syncState.lastRemotePrivacyAt = ''
  syncState.status = apiEnabled ? 'idle' : 'local'
  syncState.error = ''
  syncState.conflicts = []
  syncState.pending = 0
  clearSyncMeta()
  // 登出不清 outbox：离线删除/修改要按账号保留，等同一账号下次登录后继续补传。
  // 队列里的操作都带 userId，换号后不会被 flushOutbox 送到另一个账号。
  persistConflicts()
}

/**
 * 一条记录能不能上传到当前账号：
 * - 属于当前账号的，照常上传；
 * - 未归属（空/demo-user）或属于上一个账号的，只在「首次登录接管本机数据」时上传，
 *   换账号时一律留在本机，绝不把 A 的数据写进 B。
 */
export function canUploadRecord(owner?: string): boolean {
  if (!syncState.user) return false
  if (owner && owner === syncState.user.id) return true
  // 有明确归属且不是当前账号：即使处于“首次登录接管”也不能上传。
  // 只有空归属/演示数据才走 adoptingLocalData 的接管逻辑。
  if (owner && owner !== 'demo-user') return false
  return syncState.adoptingLocalData
}

function ownedByCurrentAccount(payload: unknown): boolean {
  const owner = (payload as { userId?: unknown } | null)?.userId
  return canUploadRecord(typeof owner === 'string' ? owner : undefined)
}

export function enqueueSync(kind: OutboxKind, clientId: string, payload: unknown): boolean {
  if (!apiEnabled || !syncState.user) return false
  if (!ownedByCurrentAccount(payload)) return false
  try {
    enqueue(kind, clientId, payload, syncState.user.id)
  } catch (error) {
    syncState.status = 'error'
    syncState.error = error instanceof Error ? error.message : '同步队列写入失败'
    return false
  }
  syncState.pending = pendingCount(syncState.user.id)
  scheduleSync()
  return true
}

export function scheduleSync(delay = 800) {
  if (!apiEnabled || !syncState.user || maintenance) return
  if (scheduled) clearTimeout(scheduled)
  scheduled = setTimeout(() => {
    scheduled = null
    void syncNow()
  }, delay)
}

function isRetryable(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 0 || error.status === 429 || error.status >= 500
  return (
    error instanceof TypeError || (error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name))
  )
}

function scheduleRetry() {
  if (!apiEnabled || !syncState.user || retryAttempt >= 5) return
  if (retryTimer) clearTimeout(retryTimer)
  const delay = Math.min(60_000, 2_000 * Math.pow(2, retryAttempt))
  retryAttempt += 1
  retryTimer = setTimeout(() => {
    retryTimer = null
    void syncNow()
  }, delay)
}

function resetRetry() {
  retryAttempt = 0
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
}

function retryDelay(attempts: number): string {
  const seconds = Math.min(60, Math.pow(2, Math.max(0, attempts)) * 1)
  return new Date(Date.now() + seconds * 1000).toISOString()
}

/** 服务端还没部署这个接口：保留 op 稍后重试，不算失败、不进冲突列表 */
class DeferredSyncError extends Error {}

function conflictKind(op: OutboxOp): SyncConflict['kind'] {
  if (op.kind.startsWith('session')) return 'session'
  if (op.kind.startsWith('meal')) return 'meal'
  if (op.kind.startsWith('weighIn')) return 'weighIn'
  if (op.kind.startsWith('analysis')) return 'analysis'
  if (op.kind.startsWith('plan')) return 'plan'
  if (op.kind.startsWith('adjustment')) return 'adjustment'
  return 'profile'
}

async function executeOp(op: OutboxOp): Promise<void> {
  const hasNewer = () =>
    listOutbox().some(
      item => item.id !== op.id && item.clientId === op.clientId && item.kind.split('.')[0] === op.kind.split('.')[0]
    )
  switch (op.kind) {
    case 'profile.update': {
      const remote = await profileApi.putProfile(op.payload as UserProfile)
      handlers?.markProfileSynced(remote, (op.payload as UserProfile).updatedAt)
      return
    }
    case 'privacy.update': {
      const remote = await settingsApi.putPrivacy(op.payload as Partial<PrivacySettings>)
      handlers?.markPrivacySynced(remote, (op.payload as PrivacySettings).updatedAt)
      return
    }
    case 'session.create': {
      const remote = await sessionsApi.create(op.payload as TrainingSession)
      handlers?.markSessionSynced(op.clientId, remote, hasNewer())
      return
    }
    case 'session.feedback': {
      const payload = op.payload as { session: TrainingSession; feedback: SessionFeedback }
      const remote = await sessionsApi.feedback(payload.session, payload.feedback)
      handlers?.markSessionSynced(op.clientId, remote, hasNewer())
      return
    }
    case 'meal.create': {
      const remote = await mealsApi.create(op.payload as Meal)
      handlers?.markMealSynced(op.clientId, remote, hasNewer())
      return
    }
    case 'meal.update': {
      const remote = await mealsApi.update(op.payload as Meal)
      handlers?.markMealSynced(op.clientId, remote, hasNewer())
      return
    }
    case 'meal.delete': {
      try {
        await mealsApi.remove(op.payload as Meal)
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error
      }
      return
    }
    case 'analysis.create': {
      const remote = await analysesApi.create(op.payload as MotionAnalysis)
      handlers?.markAnalysisSynced?.(op.clientId, remote, hasNewer())
      return
    }
    case 'analysis.update': {
      const remote = await analysesApi.updateLink(op.payload as MotionAnalysis)
      handlers?.markAnalysisSynced?.(op.clientId, remote, hasNewer())
      return
    }
    case 'analysis.delete': {
      try {
        await analysesApi.remove(op.payload as MotionAnalysis)
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error
      }
      return
    }
    case 'weighIn.create': {
      const remote = await bodyMetricsApi.save(op.payload as WeighIn)
      handlers?.markWeighInSynced?.(op.clientId, remote, hasNewer())
      return
    }
    case 'weighIn.delete': {
      try {
        await bodyMetricsApi.remove(op.payload as WeighIn)
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error
      }
      return
    }
    case 'plan.create': {
      const plan = op.payload as Plan
      const remote = await plansApi.create(plan)
      handlers?.markPlanSynced(op.clientId, remote, hasNewer())
      return
    }
    case 'plan.adjustment': {
      const payload = op.payload as { plan: Plan; baseVersion: number; changes: PlanChange[]; reason: string }
      const adjustment = await plansApi.createAdjustment(
        payload.plan,
        payload.baseVersion,
        payload.changes,
        payload.reason,
        op.id
      )
      const accepted = await plansApi.acceptAdjustment(adjustment.id, payload.baseVersion)
      handlers?.markPlanSynced(op.clientId, accepted.plan, hasNewer())
      return
    }
    case 'adjustment.resolve': {
      const payload = op.payload as { key: string; status: AdjustmentResolutionStatus; updatedAt: string }
      try {
        // 服务端按 updatedAt 做 LWW：回来的是胜出的那条，写回本机而不是盲目相信上传值
        const remote = await adjustmentsApi.resolve(payload)
        handlers?.markAdjustmentResolved?.(remote)
      } catch (error) {
        // 404 = 服务端还是旧版本，没这个接口。保留这条 op 等下次再试，
        // 既不丢本机选择，也不把「服务端没升级」变成一条用户可见的冲突。
        if (error instanceof ApiError && error.status === 404)
          throw new DeferredSyncError('服务端暂未支持建议处理记录同步')
        throw error
      }
      return
    }
  }
}

export async function flushOutbox() {
  if (!apiEnabled || !syncState.user) return
  const userId = syncState.user.id
  const now = Date.now()
  for (const op of listOutboxFor(userId)) {
    if (op.status === 'failed') continue
    if (Date.parse(op.nextAt) > now) continue
    try {
      // 队列是跨账号保留的：只处理当前账号（或没有归属的旧操作）。
      if (opOwner(op) && opOwner(op) !== userId) continue
      // 循环快照中的操作可能已被用户的新输入合并替换。
      if (!listOutboxFor(userId).some(item => item.id === op.id)) continue
      setOpInFlight(op.id, true)
      await executeOp(op)
      removeOp(op.id)
      syncState.error = ''
    } catch (error) {
      if (error instanceof DeferredSyncError) {
        // 半小时后再试：服务端升级后这些记录会自动补上，不需要用户手动重试
        updateOp(op.id, { attempts: 0, nextAt: new Date(Date.now() + 30 * 60_000).toISOString(), error: undefined })
        continue
      }
      if (error instanceof ApiError && error.status === 401) {
        syncState.status = 'unauthorized'
        syncState.error = '登录已过期，请重新登录后再同步'
        break
      }
      if (error instanceof ApiError && error.code === 'conflict') {
        addConflict(
          conflictKind(op),
          op.clientId,
          error.message,
          (error.detail as { latest?: Plan } | undefined)?.latest
        )
        removeOp(op.id)
        continue
      }
      if (error instanceof ApiError && error.code === 'data_stale') {
        // 兜底：服务端拒绝清除前排队的写入。清本机副本、丢旧队列，下一轮全量拉取。
        const nextVersion = Number((error.detail as { dataVersion?: unknown } | undefined)?.dataVersion)
        if (Number.isFinite(nextVersion) && nextVersion > 0) {
          setDataVersion(nextVersion)
          writeDataVersion(userId, nextVersion)
        }
        // 与 syncNow 里的纪元分支同序：先清旧冲突，再重置生成本轮的新冲突。
        clearAllConflicts()
        handlers?.resetLocalData?.()
        clearOutboxFor(userId)
        syncState.lastSyncAt = ''
        syncState.lastRemoteProfileAt = ''
        syncState.lastRemotePrivacyAt = ''
        syncState.status = 'idle'
        scheduleSync(0)
        break
      }
      if (isRetryable(error)) {
        const attempts = op.attempts + 1
        const message = error instanceof Error ? error.message : '网络请求失败'
        if (attempts >= 5) {
          updateOp(op.id, { status: 'failed', attempts, error: message, nextAt: retryDelay(attempts) })
          addConflict(conflictKind(op), op.clientId, `同步失败：${message}`)
        } else {
          updateOp(op.id, { attempts, error: message, nextAt: retryDelay(attempts) })
          syncState.status = 'offline'
          syncState.error = message
          scheduleRetry()
        }
        break
      }
      const message = error instanceof Error ? error.message : '同步被服务器拒绝'
      updateOp(op.id, {
        status: 'failed',
        attempts: op.attempts + 1,
        error: message,
        nextAt: retryDelay(op.attempts + 1)
      })
      addConflict(conflictKind(op), op.clientId, message)
    } finally {
      setOpInFlight(op.id, false)
    }
  }
  syncState.pending = pendingCount(userId)
}

function pushLocal(firstSync: boolean) {
  const userId = syncState.user?.id
  if (!userId) return
  const batch = handlers?.getUploadBatch(firstSync)
  if (!batch) return
  const queued = listOutboxFor(userId)
  const has = (prefix: string, clientId: string) =>
    queued.some(op => op.kind.startsWith(prefix) && op.clientId === clientId)
  if (batch.profile && !has('profile.', batch.profile.id))
    enqueue('profile.update', batch.profile.id, batch.profile, userId)
  if (batch.privacy && !has('privacy.', 'privacy')) enqueue('privacy.update', 'privacy', batch.privacy, userId)
  for (const session of batch.sessions) {
    const id = session.clientId ?? session.id
    if (has('session.', id)) continue
    if (!session.serverId) enqueue('session.create', id, session, userId)
    else
      enqueue(
        'session.feedback',
        id,
        {
          session,
          feedback: {
            sessionId: session.id,
            duration: session.actualDuration,
            distance: session.actualDistance,
            rpe: session.rpe,
            discomfort: session.discomfort,
            reason: session.completionReason,
            notes: session.notes
          }
        },
        userId
      )
  }
  for (const meal of batch.meals) {
    const id = meal.clientId ?? meal.id
    if (!has('meal.', id)) enqueue(meal.serverId ? 'meal.update' : 'meal.create', id, meal, userId)
  }
  for (const plan of batch.plans) {
    const id = plan.clientId ?? plan.id
    if (!has('plan.', id)) enqueue('plan.create', id, plan, userId)
  }
  for (const analysis of batch.analyses ?? []) {
    const id = analysis.clientId ?? analysis.id
    if (has('analysis.', id)) continue
    enqueue(analysis.serverId ? 'analysis.update' : 'analysis.create', id, analysis, userId)
  }
  for (const weighIn of batch.weighIns ?? []) {
    const id = weighIn.clientId ?? weighIn.id
    // 服务端按 date upsert，不区分新建/更新
    if (!has('weighIn.', id)) enqueue('weighIn.create', id, weighIn, userId)
  }
  for (const resolution of batch.adjustmentResolutions ?? []) {
    if (has('adjustment.', resolution.key)) continue
    enqueue('adjustment.resolve', resolution.key, resolution, userId)
  }
  syncState.pending = pendingCount(userId)
}

export async function syncNow(): Promise<void> {
  if (!apiEnabled || !syncState.user || maintenance) return
  if (syncPromise) return syncPromise
  syncState.status = 'syncing'
  syncState.error = ''
  syncPromise = (async () => {
    try {
      const userId = syncState.user!.id
      let firstSync = !syncState.lastSyncAt
      // 必须在 pull 之前取本地纪元：request() 会把响应头 X-Data-Version 写回同一变量，
      // pull 之后再读就永远等于远端值，下面这条保护会变成死代码。
      const localVersion = getDataVersion()
      let snapshot = await remoteSync.pullAll(syncState.lastSyncAt || undefined)
      const remoteVersion = typeof snapshot.dataVersion === 'number' ? snapshot.dataVersion : null
      if (remoteVersion !== null && remoteVersion > localVersion) {
        // 服务端数据纪元变大：账号数据在其它设备被清除了。
        // 先清掉当前账号的本机副本和清除前排队的旧写入，再用全量快照重建。
        // 先清掉旧冲突，再重置：重置会把本机未上传记录转成新冲突，
        // 顺序反了会把这些刚保留的记录一起清掉。
        clearAllConflicts()
        handlers?.resetLocalData?.()
        clearOutboxFor(userId)
        setDataVersion(remoteVersion)
        writeDataVersion(userId, remoteVersion)
        syncState.lastSyncAt = ''
        syncState.lastRemoteProfileAt = ''
        syncState.lastRemotePrivacyAt = ''
        firstSync = true
        snapshot = await remoteSync.pullAll()
      }
      if (snapshot.profile) syncState.lastRemoteProfileAt = snapshot.profile.updatedAt ?? ''
      if (snapshot.privacy) syncState.lastRemotePrivacyAt = snapshot.privacy.updatedAt ?? ''
      handlers?.applyRemote(snapshot)
      pushLocal(firstSync)
      syncState.lastSyncAt = snapshot.serverTime
      if (typeof snapshot.dataVersion === 'number') {
        setDataVersion(snapshot.dataVersion)
        writeDataVersion(userId, snapshot.dataVersion)
      }
      writeSyncMeta({ lastSyncAt: snapshot.serverTime, userId })
      await flushOutbox()
      if (syncState.status === 'syncing') {
        syncState.status = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'idle'
      }
      if (syncState.status === 'idle') {
        if (syncState.pending > 0) scheduleRetry()
        else resetRetry()
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        syncState.status = 'unauthorized'
        syncState.error = '登录已过期，请重新登录后再同步'
      } else {
        syncState.status = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error'
        syncState.error = error instanceof Error ? error.message : '同步失败'
        if (isRetryable(error)) scheduleRetry()
      }
    } finally {
      syncState.pending = syncState.user ? pendingCount(syncState.user.id) : 0
      syncPromise = null
    }
  })()
  return syncPromise
}

export async function exportRemote(format: 'json' | 'csv'): Promise<{ blob: Blob; filename: string }> {
  let job = await settingsApi.createExport(format)
  // 服务端单个作业最多跑 60 秒（超时会标 failed）；客户端要等得比它久，否则大账号永远拿不到文件
  const deadline = Date.now() + 75_000
  while (job.status === 'pending' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500))
    job = await settingsApi.getExport(job.jobId)
  }
  if (job.status !== 'completed') throw new Error(job.error || '导出任务未完成')
  const blob = await settingsApi.downloadExport(job.jobId)
  const stamp = new Date().toISOString().slice(0, 10)
  return { blob, filename: `twopoles-${stamp}.${format}` }
}

export async function wipeRemote(): Promise<void> {
  maintenance = true
  cancelScheduledSync()
  try {
    await syncPromise
    const userId = syncState.user?.id
    const confirmation = await settingsApi.requestWipe()
    await settingsApi.confirmWipe(confirmation.confirmToken)
    if (userId) {
      clearOutboxFor(userId)
      // confirmWipe 的响应头带了新纪元；记到本机，避免重登时误判成“别的设备清了数据”。
      const version = getDataVersion()
      if (version > 0) writeDataVersion(userId, version)
    }
    syncState.pending = 0
    clearSyncMeta()
    syncState.lastSyncAt = ''
    syncState.lastRemoteProfileAt = ''
    syncState.lastRemotePrivacyAt = ''
  } finally {
    maintenance = false
  }
}

export async function deleteRemoteAccount(): Promise<void> {
  maintenance = true
  cancelScheduledSync()
  try {
    await syncPromise
    const userId = syncState.user?.id
    const confirmation = await settingsApi.requestDeleteAccount()
    await settingsApi.confirmDeleteAccount(confirmation.confirmToken)
    if (userId) clearOutboxFor(userId)
    clearAccessToken()
    syncState.user = null
    syncState.lastSyncAt = ''
    syncState.lastRemoteProfileAt = ''
    syncState.lastRemotePrivacyAt = ''
    syncState.status = apiEnabled ? 'idle' : 'local'
    syncState.pending = 0
    syncState.conflicts = []
    resetRetry()
    clearSyncMeta()
    persistConflicts()
  } finally {
    maintenance = false
  }
}

export function refreshPending() {
  syncState.pending = syncState.user ? pendingCount(syncState.user.id) : 0
}
