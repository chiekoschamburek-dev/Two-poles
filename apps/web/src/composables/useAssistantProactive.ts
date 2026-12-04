// 助手的主动消息状态层：把规则引擎的结论变成一条可展示、可忽略、可追溯的消息。
//
// 设计约束：
// - 规则文案立即出现（不依赖模型），模型可用时再异步润色；失败保持原文；
// - 同一条 finding 每天只主动弹一次；用户点「先不用」后当天不再出现；
// - 消息历史按账号分开存在本机，打开对话能看到之前主动说过什么；
// - 面板打开时不再弹小卡片，消息直接进入对话并标记已读。
import { computed, ref, watch } from 'vue'
import { useAppStore } from '@/stores/app'
import { useSupplementReminders } from '@/composables/useSupplementReminders'
import {
  collectProactiveFindings,
  composeProactiveMessage,
  type ProactiveFinding,
  type ProactiveKind,
  type ProactiveRoute
} from '@/services/assistantProactive'
import { callLlmChat, canUseLlm, extractJson } from '@/services/llm'
import { syncState } from '@/services/sync'
import { ASSISTANT_PROACTIVE_KEY_PREFIX } from '@/services/storage'
import { toISODate } from '@/utils/time'

export interface ProactiveLink {
  id: string
  kind: ProactiveKind
  title: string
  actionLabel: string
  route: ProactiveRoute
}

export interface ProactiveMessage {
  id: string
  at: number
  date: string
  text: string
  findings: ProactiveLink[]
  read: boolean
  engine: 'rules' | 'llm'
}

interface ProactiveStore {
  owner: string
  date: string
  shown: string[]
  dismissed: string[]
  messages: ProactiveMessage[]
}

const STORAGE_PREFIX = ASSISTANT_PROACTIVE_KEY_PREFIX
const DIET_FIRED_KEY = 'twopoles.v1.dietFeedbackFired'
const DIET_SETTINGS_KEY = 'twopoles.v1.dietFeedback'
const MAX_MESSAGES = 40
const CHECK_INTERVAL_MS = 60_000
const DIET_DEBOUNCE_MS = 1_800
const DATA_DEBOUNCE_MS = 600
const PHRASE_TIMEOUT_MS = 12_000

const history = ref<ProactiveMessage[]>([])
const bubble = ref<ProactiveMessage | null>(null)
const activeFindings = ref<ProactiveFinding[]>([])
const panelOpen = ref(false)
const unread = computed(() => history.value.filter(message => !message.read).length)

let initialized = false
let store: ReturnType<typeof useAppStore> | null = null
let reminders: ReturnType<typeof useSupplementReminders>['reminders'] | null = null
let currentOwner = ''
let messageSeq = 0
let state: ProactiveStore = { owner: '', date: '', shown: [], dismissed: [], messages: [] }
let timer: number | undefined
let dietTimer: number | undefined
let checkTimer: number | undefined
let phraseAbort: AbortController | null = null
let stopWatches: Array<() => void> = []
let visibilityHandler: (() => void) | null = null

function storageKey(owner: string): string {
  return `${STORAGE_PREFIX}:${owner || 'local'}`
}

function emptyStore(owner: string, date: string): ProactiveStore {
  return { owner, date, shown: [], dismissed: [], messages: [] }
}

function loadStore(owner: string, date: string): ProactiveStore {
  try {
    const raw = localStorage.getItem(storageKey(owner))
    if (!raw) return emptyStore(owner, date)
    const data = JSON.parse(raw) as Partial<ProactiveStore>
    const messages = Array.isArray(data.messages)
      ? data.messages
          .filter(
            (message): message is ProactiveMessage =>
              !!message &&
              typeof message.id === 'string' &&
              typeof message.at === 'number' &&
              typeof message.text === 'string' &&
              Array.isArray(message.findings)
          )
          .map(message => ({
            ...message,
            findings: message.findings.filter(
              finding =>
                !!finding &&
                typeof finding.id === 'string' &&
                typeof finding.title === 'string' &&
                typeof finding.actionLabel === 'string' &&
                typeof finding.route === 'string'
            )
          }))
      : []
    const sameDay = data.date === date
    return {
      owner,
      date,
      shown:
        sameDay && Array.isArray(data.shown) ? data.shown.filter((id): id is string => typeof id === 'string') : [],
      dismissed:
        sameDay && Array.isArray(data.dismissed)
          ? data.dismissed.filter((id): id is string => typeof id === 'string')
          : [],
      // 跨天后把旧消息标记已读：它们已经过期，不该在角标上继续催
      messages: messages.slice(-MAX_MESSAGES).map(message => (sameDay ? message : { ...message, read: true }))
    }
  } catch {
    return emptyStore(owner, date)
  }
}

function persist() {
  if (!currentOwner) return
  state.owner = currentOwner
  // history 是响应式数组；落盘前同步一次，避免新消息只进了内存
  state.messages = history.value.map(message => ({ ...message, findings: [...message.findings] }))
  try {
    localStorage.setItem(storageKey(currentOwner), JSON.stringify(state))
  } catch {
    // 存储失败只影响下次打开能否看到历史，不阻塞当前会话
  }
}

function readDietNotified(today: string): string[] {
  try {
    const raw = localStorage.getItem(DIET_FIRED_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as { date?: unknown; keys?: unknown }
    if (parsed.date !== today || !Array.isArray(parsed.keys)) return []
    return parsed.keys.filter((key): key is string => typeof key === 'string' && key !== 'summary')
  } catch {
    return []
  }
}

function ownerId(): string {
  return syncState.user?.id || store?.userProfile?.id || 'demo-user'
}

function mealSignature(): string {
  if (!store) return ''
  return store.meals
    .map(meal =>
      [
        meal.id,
        meal.date,
        meal.mealType,
        meal.items.length,
        meal.items.map(item => `${item.foodName}:${item.category}`).join(',')
      ].join('|')
    )
    .join('\n')
}

function planSignature(): string {
  if (!store) return ''
  return store.plans
    .map(plan =>
      [
        plan.id,
        plan.version,
        plan.weekStartDate,
        plan.weekEndDate,
        plan.items.map(item => `${item.id}:${item.date}:${item.completed ? 1 : 0}`).join(',')
      ].join('|')
    )
    .join('\n')
}

function reminderSignature(): string {
  if (!reminders) return ''
  return reminders.value.map(item => `${item.id}:${item.enabled ? 1 : 0}:${item.times.join(',')}`).join('|')
}

/** 用户在「今日饮食反馈」里关掉饮食建议时，助手也不在饮食上主动开口 */
function dietFeedbackEnabled(): boolean {
  try {
    const raw = localStorage.getItem(DIET_SETTINGS_KEY)
    if (!raw) return true
    const parsed = JSON.parse(raw) as { enabled?: unknown }
    return parsed.enabled !== false
  } catch {
    return true
  }
}

function collect(now: Date): ProactiveFinding[] {
  if (!store || !reminders) return []
  const findings = collectProactiveFindings({
    now,
    profile: store.userProfile,
    plans: store.plans,
    sessions: store.sessions,
    meals: store.meals,
    reminders: reminders.value,
    dietNotified: readDietNotified(toISODate(now)),
    dismissed: state.dismissed
  })
  return dietFeedbackEnabled() ? findings : findings.filter(finding => finding.kind !== 'diet')
}

/** 保留全部 finding（忽略时按 id 生效）；展示层再按路由去重成快捷按钮 */
function messageLinks(findings: readonly ProactiveFinding[]): ProactiveLink[] {
  return findings.map(finding => ({
    id: finding.id,
    kind: finding.kind,
    title: finding.title,
    actionLabel: finding.actionLabel,
    route: finding.route
  }))
}

function phraseMessages(findings: readonly ProactiveFinding[], now: Date) {
  if (!store || !canUseLlm(store.llmConfig, store.llmDefault)) return null
  const facts = findings.map(finding => ({
    kind: finding.kind,
    title: finding.title,
    line: finding.line,
    basis: finding.basis
  }))
  return [
    {
      role: 'system' as const,
      content: [
        '你是两仪 App 的个人运动与饮食助手。请根据给定事实，写一条主动提醒。',
        '用自然、简短的中文（不超过 90 字），像在跟熟人说话；只陈述事实，不编造，不夸大。',
        '不要做医学诊断、伤病处方或补剂剂量指导，不要声称已经替用户执行了操作。',
        '只返回 JSON 对象：{"message":"给用户看的提醒"}。'
      ].join('\n')
    },
    {
      role: 'user' as const,
      content: JSON.stringify({
        now: `${toISODate(now)} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
        profile: store.userProfile
          ? {
              nickname: store.userProfile.nickname ?? '',
              goal: store.userProfile.goal ?? ''
            }
          : null,
        findings: facts
      })
    }
  ]
}

async function refine(message: ProactiveMessage, findings: readonly ProactiveFinding[], now: Date) {
  if (!store || phraseAbort) return
  const messages = phraseMessages(findings, now)
  if (!messages) return
  const controller = new AbortController()
  phraseAbort = controller
  const timeout = setTimeout(() => controller.abort(), PHRASE_TIMEOUT_MS)
  try {
    const result = await callLlmChat(store.llmConfig, messages, { signal: controller.signal, temperature: 0.3 })
    if (result.error) return
    const parsed = extractJson(result.text)
    const text =
      parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).message === 'string'
        ? ((parsed as Record<string, unknown>).message as string).trim()
        : ''
    // 模型只负责润色：过长、过短或含换行轰炸都不替换规则文案
    if (text.length < 8 || text.length > 180 || text.split('\n').length > 4) return
    const stored = history.value.find(item => item.id === message.id)
    if (!stored) return
    stored.text = text
    stored.engine = 'llm'
    if (bubble.value?.id === stored.id) bubble.value = stored
    persist()
  } catch {
    // 超时/断网都保留规则文案，不打扰用户
  } finally {
    clearTimeout(timeout)
    if (phraseAbort === controller) phraseAbort = null
  }
}

function check(now = new Date()) {
  if (!store || !store.initialized) return
  const today = toISODate(now)
  if (state.date !== today) {
    state.date = today
    state.shown = []
    state.dismissed = []
    bubble.value = null
    // 跨天后旧消息不再催；同步标记内存里的历史（state.messages 只是落盘副本）
    for (const message of history.value) message.read = true
    persist()
  }
  const all = collect(now)
  activeFindings.value = all
  const fresh = all.filter(finding => !state.shown.includes(finding.id))
  if (!fresh.length) return
  for (const finding of fresh) state.shown.push(finding.id)

  const message: ProactiveMessage = {
    id: `proactive-${today}-${now.getTime()}-${++messageSeq}`,
    at: now.getTime(),
    date: today,
    text: composeProactiveMessage(fresh, { now, profile: store.userProfile }),
    findings: messageLinks(fresh),
    read: false,
    engine: 'rules'
  }
  history.value.push(message)
  if (history.value.length > MAX_MESSAGES) history.value = history.value.slice(-MAX_MESSAGES)
  // 面板开着时消息直接进入对话；关着才弹小卡片
  if (panelOpen.value) {
    message.read = true
  } else if (!bubble.value) {
    bubble.value = history.value[history.value.length - 1]
  }
  persist()
  void refine(message, fresh, now)
}

function scheduleCheck(delay: number) {
  if (checkTimer !== undefined) window.clearTimeout(checkTimer)
  checkTimer = window.setTimeout(() => {
    checkTimer = undefined
    check()
  }, delay)
}

function setPanelOpen(open: boolean) {
  panelOpen.value = open
  if (open) {
    bubble.value = null
    let changed = false
    for (const message of history.value) {
      if (!message.read) {
        message.read = true
        changed = true
      }
    }
    if (changed) persist()
    scheduleCheck(0)
  }
}

function dismissBubble() {
  const current = bubble.value
  if (!current) return
  for (const finding of current.findings) {
    if (!state.dismissed.includes(finding.id)) state.dismissed.push(finding.id)
  }
  current.read = true
  bubble.value = null
  persist()
}

/** 清数据/删除账号后，本机 key 已被清掉；内存里的历史和气泡也必须一起消失 */
function clearInMemory() {
  phraseAbort?.abort()
  phraseAbort = null
  history.value = []
  bubble.value = null
  activeFindings.value = []
  panelOpen.value = false
  state = emptyStore(currentOwner, toISODate(new Date()))
  if (!currentOwner) return
  try {
    localStorage.removeItem(storageKey(currentOwner))
  } catch {
    // 存储不可用时内存已清空，不阻塞
  }
}

function switchOwner(next: string) {
  if (next === currentOwner) return
  persist()
  phraseAbort?.abort()
  phraseAbort = null
  currentOwner = next
  state = loadStore(next, toISODate(new Date()))
  history.value = state.messages
  bubble.value = null
  activeFindings.value = []
  scheduleCheck(400)
}

/** 由 AppShell 在 store.init() 之后调用；只初始化一次 */
export function initAssistantProactive() {
  if (initialized) return
  initialized = true
  store = useAppStore()
  reminders = useSupplementReminders().reminders
  currentOwner = ownerId()
  state = loadStore(currentOwner, toISODate(new Date()))
  history.value = state.messages

  stopWatches = [
    watch(
      () => ownerId(),
      next => switchOwner(next)
    ),
    watch(mealSignature, () => {
      if (dietTimer !== undefined) window.clearTimeout(dietTimer)
      dietTimer = window.setTimeout(() => {
        dietTimer = undefined
        check()
      }, DIET_DEBOUNCE_MS)
    }),
    watch(planSignature, () => scheduleCheck(DATA_DEBOUNCE_MS)),
    watch(reminderSignature, () => scheduleCheck(DATA_DEBOUNCE_MS)),
    watch(
      () => store?.userProfile?.availableTimes?.join(','),
      () => scheduleCheck(DATA_DEBOUNCE_MS)
    ),
    watch(
      () => store?.hasCompletedOnboarding,
      completed => {
        if (completed === false) clearInMemory()
      }
    )
  ]

  visibilityHandler = () => {
    if (document.visibilityState === 'visible') check()
  }
  document.addEventListener('visibilitychange', visibilityHandler)
  timer = window.setInterval(() => check(), CHECK_INTERVAL_MS)
  // 首轮稍等：让饮食反馈先初始化，同一条饮食结论不会同时走 Toast 和小卡片
  scheduleCheck(900)
}

export function stopAssistantProactive() {
  if (!initialized) return
  phraseAbort?.abort()
  phraseAbort = null
  for (const stop of stopWatches) stop()
  stopWatches = []
  if (timer !== undefined) window.clearInterval(timer)
  timer = undefined
  for (const id of [dietTimer, checkTimer]) {
    if (id !== undefined) window.clearTimeout(id)
  }
  dietTimer = undefined
  checkTimer = undefined
  if (visibilityHandler) document.removeEventListener('visibilitychange', visibilityHandler)
  visibilityHandler = null
  persist()
  initialized = false
  store = null
  reminders = null
  panelOpen.value = false
}

export function useAssistantProactive() {
  return {
    history,
    bubble,
    activeFindings,
    unread,
    panelOpen,
    setPanelOpen,
    dismissBubble
  }
}
