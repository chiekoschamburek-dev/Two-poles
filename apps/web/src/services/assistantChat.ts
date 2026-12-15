// 两仪助手的对话历史：按账号存本机，刷新/重开后可继续上一段对话；
// 不随备份导出、不参与服务端同步；清除全部数据时由 clearStoredState() 一并删除。
import { ASSISTANT_CHAT_KEY_PREFIX } from './storage'

export type StoredChangeState = 'applied' | 'discarded' | 'stale' | 'expired'

export interface StoredAssistantChange {
  label: string
  actionLabel?: string
  state?: StoredChangeState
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
    rawState === 'applied' || rawState === 'discarded' || rawState === 'stale' || rawState === 'expired'
      ? rawState
      : rawState === 'pending'
        ? 'expired'
        : undefined
  return {
    label: row.label.trim().slice(0, 300),
    actionLabel: typeof row.actionLabel === 'string' ? row.actionLabel.trim().slice(0, 30) || undefined : undefined,
    state
  }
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
      usedData: typeof row.usedData === 'boolean' ? row.usedData : undefined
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
