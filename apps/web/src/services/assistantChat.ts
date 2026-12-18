// 两仪助手的对话历史：按账号存本机，刷新/重开后可继续上一段对话；
// 不随备份导出、不参与服务端同步；清除全部数据时由 clearStoredState() 一并删除。
import { ASSISTANT_CHAT_KEY_PREFIX } from './storage'
import type { AssistantApplyItem, AssistantStep, AssistantStepState } from './assistantSteps'

export type StoredChangeState = 'applied' | 'discarded' | 'stale' | 'expired' | 'partial'

export interface StoredAssistantChange {
  label: string
  actionLabel?: string
  state?: StoredChangeState
  /** 跨类型批量应用后的逐项真实结果；单项修改没有 items */
  items?: AssistantApplyItem[]
}

export interface StoredAssistantMessage {
  id: number
  role: 'user' | 'assistant'
  text: string
  at: number
  photoName?: string
  change?: StoredAssistantChange
  owner?: string
  usedData?: boolean
  /** 本轮真实执行步骤；中间态在入库前降级（running 丢弃、waiting 转 expired） */
  steps?: AssistantStep[]
}

export interface AssistantChatState {
  version: 1
  owner: string
  updatedAt: number
  /** 上一次点「新对话」的时间；早于它的主动提醒不再显示在本次对话里 */
  conversationStart: number
  messages: StoredAssistantMessage[]
}

export const ASSISTANT_CHAT_VERSION = 1 as const
/** 本机最多保留的消息条数；更早的裁剪掉，避免 localStorage 无限增长 */
export const MAX_ASSISTANT_CHAT_MESSAGES = 300
/** 对话超过这个条数时，界面只显示最近的消息，更早的在顶部折叠 */
export const ASSISTANT_CHAT_FOLD_THRESHOLD = 100

const MAX_TEXT = 4000

export function chatStorageKey(owner: string): string {
  return `${ASSISTANT_CHAT_KEY_PREFIX}:${owner || 'local'}`
}

function emptyState(owner: string): AssistantChatState {
  return {
    version: ASSISTANT_CHAT_VERSION,
    owner,
    updatedAt: 0,
    conversationStart: 0,
    messages: []
  }
}

function cleanChange(value: unknown): StoredAssistantChange | undefined {
  if (!value || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  if (typeof row.label !== 'string' || !row.label.trim()) return undefined
  const rawState = row.state
  // 旧会话里未决的预览在本次会话重开后无法再 apply，统一降级为 expired
  const state: StoredChangeState | undefined =
    rawState === 'applied' ||
    rawState === 'discarded' ||
    rawState === 'stale' ||
    rawState === 'expired' ||
    rawState === 'partial'
      ? rawState
      : rawState === 'pending'
        ? 'expired'
        : undefined
  return {
    label: row.label.trim().slice(0, 300),
    actionLabel: typeof row.actionLabel === 'string' ? row.actionLabel.trim().slice(0, 30) || undefined : undefined,
    state,
    items: cleanApplyItems(row.items)
  }
}

/** 逐项结果只保留有 label 且 ok 为布尔的行；上限即一轮批量的 5 项 */
function cleanApplyItems(value: unknown): AssistantApplyItem[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined
  const items: AssistantApplyItem[] = []
  for (const raw of value.slice(0, 5)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const row = raw as Record<string, unknown>
    if (typeof row.label !== 'string' || !row.label.trim() || typeof row.ok !== 'boolean') continue
    items.push({ label: row.label.trim().slice(0, 300), ok: row.ok })
  }
  return items.length ? items : undefined
}

/** 入库前的步骤清洗：running 等中间态丢弃，waiting 与预览的 pending 同口径降级为 expired */
function cleanSteps(value: unknown): AssistantStep[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined
  const steps: AssistantStep[] = []
  for (const raw of value.slice(0, 16)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const row = raw as Record<string, unknown>
    const key = typeof row.key === 'string' ? row.key.trim().slice(0, 60) : ''
    const label = typeof row.label === 'string' ? row.label.trim().slice(0, 80) : ''
    const rawState = row.state
    if (!key || !label) continue
    let state: AssistantStepState | null = null
    if (
      rawState === 'done' ||
      rawState === 'failed' ||
      rawState === 'applied' ||
      rawState === 'partial' ||
      rawState === 'stale' ||
      rawState === 'discarded' ||
      rawState === 'expired' ||
      rawState === 'missed'
    ) {
      state = rawState
    } else if (rawState === 'waiting') {
      state = 'expired'
    }
    if (!state) continue
    const detail = typeof row.detail === 'string' && row.detail.trim() ? row.detail.trim().slice(0, 120) : undefined
    steps.push({ key, label, state, detail })
  }
  return steps.length ? steps : undefined
}

/** 解析并清洗本机对话记录；坏条目丢弃，不因为一条脏数据丢掉整段对话 */
export function normalizeAssistantChat(raw: unknown, owner: string): AssistantChatState {
  const base = emptyState(owner)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const data = raw as Record<string, unknown>
  const list = Array.isArray(data.messages) ? data.messages : []
  const seen = new Set<number>()
  let nextId = 1
  const messages: StoredAssistantMessage[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    if (row.role !== 'user' && row.role !== 'assistant') continue
    if (typeof row.text !== 'string' || !row.text.trim()) continue
    if (typeof row.at !== 'number' || !Number.isFinite(row.at)) continue
    let id = typeof row.id === 'number' && Number.isFinite(row.id) ? Math.max(1, Math.round(row.id)) : nextId
    if (seen.has(id)) id = Math.max(nextId, ...seen, 0) + 1
    seen.add(id)
    nextId = Math.max(nextId, id + 1)
    messages.push({
      id,
      role: row.role,
      text: row.text.slice(0, MAX_TEXT),
      at: row.at,
      photoName: typeof row.photoName === 'string' ? row.photoName.slice(0, 160) : undefined,
      change: cleanChange(row.change),
      owner: typeof row.owner === 'string' ? row.owner.slice(0, 80) : undefined,
      usedData: typeof row.usedData === 'boolean' ? row.usedData : undefined,
      steps: cleanSteps(row.steps)
    })
  }
  messages.sort((a, b) => a.at - b.at || a.id - b.id)
  const conversationStart =
    typeof data.conversationStart === 'number' && Number.isFinite(data.conversationStart) && data.conversationStart > 0
      ? data.conversationStart
      : 0
  const updatedAt =
    typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt) && data.updatedAt > 0 ? data.updatedAt : 0
  return {
    version: ASSISTANT_CHAT_VERSION,
    owner,
    updatedAt,
    conversationStart,
    messages: messages.slice(-MAX_ASSISTANT_CHAT_MESSAGES)
  }
}

export function loadAssistantChat(owner: string): AssistantChatState {
  try {
    if (typeof localStorage === 'undefined') return emptyState(owner)
    const raw = localStorage.getItem(chatStorageKey(owner))
    if (!raw) return emptyState(owner)
    return normalizeAssistantChat(JSON.parse(raw), owner)
  } catch {
    return emptyState(owner)
  }
}

export function saveAssistantChat(
  owner: string,
  input: { conversationStart: number; messages: StoredAssistantMessage[] }
): boolean {
  const state: AssistantChatState = normalizeAssistantChat(
    {
      conversationStart: input.conversationStart,
      messages: input.messages,
      updatedAt: Date.now()
    },
    owner
  )
  state.updatedAt = Date.now()
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(chatStorageKey(owner), JSON.stringify(state))
    return true
  } catch {
    // 隐私模式或配额不足时静默降级为仅内存
    return false
  }
}

export function clearAssistantChat(owner: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(chatStorageKey(owner))
  } catch {
    // 忽略
  }
}

/** 对话超过阈值时默认只保留最近 threshold 条，更早的通过折叠区展开 */
export function foldChatHistory<T>(
  items: readonly T[],
  expanded: boolean,
  threshold = ASSISTANT_CHAT_FOLD_THRESHOLD
): { visible: readonly T[]; hidden: number } {
  if (expanded || items.length <= threshold) return { visible: items, hidden: 0 }
  return { visible: items.slice(-threshold), hidden: items.length - threshold }
}
