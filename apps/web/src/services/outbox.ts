import { readOutbox, writeOutbox } from '@/services/storage'
import { newId } from '@/utils/id'

export type OutboxKind =
  | 'profile.update'
  | 'privacy.update'
  | 'session.create'
  | 'session.feedback'
  | 'meal.create'
  | 'meal.update'
  | 'meal.delete'
  | 'weighIn.create'
  | 'weighIn.delete'
  | 'plan.create'
  | 'plan.adjustment'
  | 'adjustment.resolve'
  | 'analysis.create'
  | 'analysis.update'
  | 'analysis.delete'

export interface OutboxOp {
  id: string
  kind: OutboxKind
  clientId: string
  /** 这条操作属于哪个账号；登出后保留，换号后不会补传到另一个账号。旧数据可能没有。 */
  userId?: string
  payload: unknown
  createdAt: string
  attempts: number
  nextAt: string
  status: 'pending' | 'failed'
  error?: string
}

function read(): OutboxOp[] {
  return readOutbox<OutboxOp>().filter(op => op && typeof op.id === 'string' && typeof op.kind === 'string')
}

function write(ops: OutboxOp[]) {
  if (!writeOutbox(ops)) throw new Error('同步队列写入失败，请先导出数据并清理浏览器存储后重试')
}

const inFlight = new Set<string>()
export function setOpInFlight(id: string, active: boolean) {
  if (active) inFlight.add(id)
  else inFlight.delete(id)
}

function sameResource(op: OutboxOp, kind: OutboxKind, clientId: string): boolean {
  return op.kind === kind && op.clientId === clientId
}

export function listOutbox(): OutboxOp[] {
  return read().sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** 旧队列没有 userId 时，尽量从记录本体推断归属，避免换号后被带到别的账号。 */
export function opOwner(op: OutboxOp): string {
  if (op.userId) return op.userId
  const payload = op.payload as { userId?: unknown; id?: unknown; session?: { userId?: unknown } } | null
  if (typeof payload?.userId === 'string') return payload.userId
  // session.feedback 的归属在 payload.session 里；profile.update 的 id 就是账号 id。
  if (typeof payload?.session?.userId === 'string') return payload.session.userId
  if (op.kind === 'profile.update' && typeof payload?.id === 'string') return payload.id
  return ''
}

export function listOutboxFor(userId: string): OutboxOp[] {
  return listOutbox().filter(op => {
    const owner = opOwner(op)
    return !owner || owner === userId
  })
}

export function enqueue(kind: OutboxKind, clientId: string, payload: unknown, userId?: string): OutboxOp {
  const now = new Date().toISOString()
  const ops = read()
  let filtered = ops
  if (kind === 'session.feedback') {
    const create = ops.find(op => op.kind === 'session.create' && op.clientId === clientId && !inFlight.has(op.id))
    if (create) {
      const next = payload as { session?: unknown }
      if (next.session) create.payload = next.session
      create.createdAt = now
      create.status = 'pending'
      create.attempts = 0
      create.error = undefined
      create.nextAt = now
      write(ops)
      return create
    }
  }
  if (kind === 'meal.update') {
    const create = ops.find(op => op.kind === 'meal.create' && op.clientId === clientId && !inFlight.has(op.id))
    if (create) {
      create.payload = payload
      create.createdAt = now
      create.status = 'pending'
      create.attempts = 0
      create.error = undefined
      create.nextAt = now
      write(ops)
      return create
    }
  }
  if (kind === 'analysis.update') {
    const create = ops.find(op => op.kind === 'analysis.create' && op.clientId === clientId && !inFlight.has(op.id))
    if (create) {
      create.payload = payload
      create.createdAt = now
      create.status = 'pending'
      create.attempts = 0
      create.error = undefined
      create.nextAt = now
      write(ops)
      return create
    }
  }
  if (kind === 'profile.update' || kind === 'privacy.update') {
    filtered = ops.filter(op => op.kind !== kind)
  } else if (kind === 'session.feedback' || kind === 'meal.update' || kind === 'analysis.update') {
    filtered = ops.filter(op => !sameResource(op, kind, clientId))
  } else if (
    kind === 'session.create' ||
    kind === 'meal.create' ||
    kind === 'plan.create' ||
    kind === 'analysis.create'
  ) {
    filtered = ops.filter(op => !sameResource(op, kind, clientId))
  } else if (kind === 'meal.delete') {
    filtered = ops.filter(op => !(op.clientId === clientId && (op.kind === 'meal.create' || op.kind === 'meal.update')))
  } else if (kind === 'analysis.delete') {
    filtered = ops.filter(
      op => !(op.clientId === clientId && (op.kind === 'analysis.create' || op.kind === 'analysis.update'))
    )
  } else if (kind === 'adjustment.resolve') {
    // 同一条建议只保留最后一次选择；accepted/dismissed 互相覆盖，排队时也不重复
    filtered = ops.filter(op => !sameResource(op, kind, clientId))
  }
  const op: OutboxOp = {
    id: newId(),
    kind,
    clientId,
    ...(userId ? { userId } : {}),
    payload,
    createdAt: now,
    attempts: 0,
    nextAt: now,
    status: 'pending'
  }
  filtered.push(op)
  write(filtered)
  return op
}

export function removeOp(id: string) {
  write(read().filter(op => op.id !== id))
}

export function updateOp(id: string, patch: Partial<OutboxOp>) {
  write(read().map(op => (op.id === id ? { ...op, ...patch } : op)))
}

export function clearOutbox() {
  write([])
}

/** 只清掉某个账号（以及没有归属的旧操作）的队列，不动另一个账号还没送达的写入。 */
export function clearOutboxFor(userId: string) {
  write(
    read().filter(op => {
      const owner = opOwner(op)
      return owner && owner !== userId
    })
  )
}

export function pendingCount(userId?: string): number {
  const ops = userId ? listOutboxFor(userId) : read()
  return ops.filter(op => op.status === 'pending').length
}
