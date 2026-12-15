<template>
  <Teleport to="body">
    <!--
      悬浮助手：不再用原生 <dialog> 的模态顶层级。
      面板固定右下角，像 Tips 一样浮在页面上方；不锁 body 滚动，也不拦页面点击。
    -->
    <Transition name="assistant-pop">
      <section
        v-if="open"
        id="personal-assistant"
        ref="panelEl"
        class="assistant-float"
        role="dialog"
        aria-modal="false"
        aria-labelledby="assistant-title"
        tabindex="-1"
      >
        <header class="assistant-head">
          <div class="assistant-mark"><Bot :size="20" aria-hidden="true" /></div>
          <div class="assistant-title">
            <h2 id="assistant-title">两仪助手</h2>
            <p>{{ statusLine }}</p>
          </div>
          <button
            type="button"
            class="icon-button"
            title="新对话"
            aria-label="新对话"
            :disabled="!hasConversation"
            @click="resetConversation"
          >
            <SquarePen :size="18" aria-hidden="true" />
          </button>
          <button type="button" class="icon-button" title="收起助手" aria-label="收起助手" @click="close">
            <ChevronDown :size="20" aria-hidden="true" />
          </button>
        </header>

        <div ref="conversation" class="conversation" role="log" aria-label="助手对话" aria-live="polite">
          <div v-if="!timeline.length && !busy" class="intro">
            <h3>今天想聊什么？</h3>
            <p class="intro-copy">我会看你的计划、饮食和补剂记录；发现值得说的事，也会主动开口。</p>
            <div class="suggestions">
              <button v-for="idea in ideas" :key="idea" type="button" @click="useIdea(idea)">{{ idea }}</button>
            </div>
          </div>

          <div v-if="timeline.length > ASSISTANT_CHAT_FOLD_THRESHOLD" class="history-fold">
            <button type="button" class="history-fold-btn" :aria-expanded="historyExpanded" @click="toggleHistory">
              {{
                historyExpanded
                  ? `收起更早的对话（保留最近 ${ASSISTANT_CHAT_FOLD_THRESHOLD} 条）`
                  : `展开更早的 ${hiddenHistoryCount} 条对话`
              }}
            </button>
          </div>

          <article
            v-for="message in visibleTimeline"
            :key="message.key"
            class="message"
            :class="[message.role, { proactive: message.proactive }]"
            :aria-label="message.role === 'user' ? '你' : '两仪助手'"
          >
            <p v-if="message.proactive" class="message-label">
              <Sparkles :size="12" aria-hidden="true" />主动提醒 · {{ formatTime(message.at) }}
            </p>
            <p v-if="message.photoName" class="image-name">
              <Image :size="14" aria-hidden="true" />{{ message.photoName }}
            </p>
            <details v-if="message.steps?.length" class="steps-detail">
              <summary>执行过程 · {{ message.steps.length }} 步</summary>
              <AssistantSteps :steps="message.steps" />
            </details>
            <p class="message-text">{{ message.text }}</p>
            <div v-if="message.proactive && message.findings?.length" class="message-links">
              <button
                v-for="finding in uniqueLinks(message.findings)"
                :key="finding.id"
                type="button"
                @click="go(finding.route)"
              >
                {{ finding.actionLabel }}
              </button>
            </div>
            <div v-if="message.change" class="change">
              <strong>{{ message.change.label }}</strong>
              <ul v-if="message.applyItems?.length" class="change-items" aria-label="逐项结果">
                <li v-for="item in message.applyItems" :key="item.label" :data-ok="item.ok">
                  <span aria-hidden="true">{{ item.ok ? '✓' : '✗' }}</span>{{ item.label }}
                </li>
              </ul>
              <div v-if="message.changeState === 'pending'" class="change-actions">
                <BaseButton size="sm" :disabled="busy || applying" @click="applyChange(message)">{{
                  message.change.actionLabel ?? '应用修改'
                }}</BaseButton>
                <button type="button" class="text-button" @click="discardChange(message)">暂不修改</button>
              </div>
              <small
                v-else-if="message.changeState"
                :class="{ error: message.changeState === 'stale', warn: message.changeState === 'partial' }"
                >{{ changeStatus[message.changeState] }}</small
              >
            </div>
          </article>
          <div v-if="busy && liveSteps.length" class="live-steps" role="status">
            <AssistantSteps :steps="liveSteps" live />
          </div>
          <p v-else-if="busy" class="working" role="status">正在整理答复…</p>
        </div>

        <form class="composer" @submit.prevent="send">
          <details class="capabilities">
            <summary>我能做什么</summary>
            <div v-for="group in ASSISTANT_CAPABILITIES" :key="group.title" class="capability-group">
              <strong>{{ group.title }}</strong>
              <ul>
                <li v-for="item in group.items" :key="item">{{ item }}</li>
              </ul>
            </div>
          </details>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <p v-if="!modelReady" class="model-state" role="status">
            {{ checking ? '正在检查 AI 服务…' : 'AI 服务暂不可用。' }}
            <button v-if="!checking" type="button" class="text-button" @click="checkModel">重新检查</button>
            <RouterLink v-if="!checking" to="/settings" @click="close">模型设置</RouterLink>
          </p>
          <div v-if="photo" class="attachment">
            <img :src="photo.url" alt="" />
            <span>{{ photo.name }}</span>
            <button type="button" class="icon-button" aria-label="移除图片" @click="photo = null">
              <X :size="16" aria-hidden="true" />
            </button>
          </div>
          <div v-if="videoFile" class="attachment">
            <span class="attachment-video" aria-hidden="true"><Video :size="18" /></span>
            <span>{{ videoFile.name }}</span>
            <BaseButton type="button" size="sm" @click="openAnalysis">去分析</BaseButton>
            <button type="button" class="icon-button" aria-label="移除视频" @click="videoFile = null">
              <X :size="16" aria-hidden="true" />
            </button>
          </div>
          <textarea
            ref="inputEl"
            v-model="input"
            rows="2"
            maxlength="1500"
            aria-label="给助手发消息"
            enterkeyhint="send"
            placeholder="问训练、饮食，或告诉我想改什么"
            @keydown.enter="handleEnter"
            @focus="onInputFocus"
          />
          <div class="composer-actions">
            <input ref="fileEl" type="file" accept="image/*" hidden @change="attachPhoto" />
            <button
              type="button"
              class="icon-button"
              title="添加图片"
              aria-label="添加图片"
              :disabled="reading || busy"
              @click="fileEl?.click()"
            >
              <Paperclip :size="19" aria-hidden="true" />
            </button>
            <input
              ref="videoEl"
              type="file"
              accept="video/mp4,video/webm,video/quicktime,.mov"
              hidden
              @change="onVideoFile"
            />
            <button
              type="button"
              class="icon-button"
              title="分析视频"
              aria-label="分析视频"
              :disabled="busy"
              @click="pickVideo"
            >
              <Video :size="19" aria-hidden="true" />
            </button>
            <label><input v-model="includeData" type="checkbox" :disabled="busy" /> 参考我的记录</label>
            <BaseButton v-if="photo && !busy" type="button" variant="secondary" size="sm" @click="openCapture"
              >记这一餐</BaseButton
            >
            <BaseButton v-if="photo && !busy" type="button" variant="secondary" size="sm" @click="openPlanDraft"
              >按图排课</BaseButton
            >
            <BaseButton v-if="busy" type="button" variant="secondary" size="sm" @click="cancel">停止</BaseButton>
            <BaseButton v-else type="submit" size="sm" :icon="ArrowUp" :disabled="!canSend">发送</BaseButton>
          </div>
          <p class="sharing">发送会使用现有 AI 服务。勾选后会发送相关档案与记录，图片仅随本条消息发送。</p>
        </form>
      </section>
    </Transition>

    <!-- 主动提醒小卡片：默认不弹，只有规则引擎发现值得说的事才出现 -->
    <Transition name="assistant-bubble">
      <aside
        v-if="!open && !wellnessModalOpen && !captureOpen && bubble"
        class="assistant-bubble"
        role="region"
        aria-label="两仪助手主动提醒"
      >
        <button type="button" class="bubble-open" @click="emit('open')">
          <span class="bubble-mark"><Bot :size="16" aria-hidden="true" /></span>
          <span class="bubble-copy">
            <strong>两仪助手 · {{ formatTime(bubble.at) }}</strong>
            <span class="bubble-text">{{ bubble.text }}</span>
          </span>
        </button>
        <div class="bubble-actions">
          <button type="button" class="bubble-primary" @click="emit('open')">展开对话</button>
          <button type="button" @click="dismissBubble">先不用</button>
          <button type="button" class="bubble-x" aria-label="关闭这条提醒" @click="dismissBubble">
            <X :size="14" aria-hidden="true" />
          </button>
        </div>
      </aside>
    </Transition>

    <!-- 手机/平板没有左侧图标脊，用悬浮按钮进入助手 -->
    <button
      v-if="!open && !wellnessModalOpen && !captureOpen"
      id="assistant-fab"
      type="button"
      class="assistant-fab"
      title="两仪助手"
      aria-label="打开两仪助手"
      aria-haspopup="dialog"
      aria-controls="personal-assistant"
      @click="emit('open')"
    >
      <Bot :size="22" aria-hidden="true" />
      <span v-if="unread" class="fab-badge" aria-hidden="true">{{ unread > 9 ? '9+' : unread }}</span>
    </button>

    <FoodCaptureDialog
      :open="captureOpen"
      :date="captureDate"
      initial-view="capture"
      :initial-image="captureImage"
      @close="captureOpen = false"
      @saved="onMealSaved"
    />
  </Teleport>
</template>

<script setup lang="ts">
import { ArrowUp, Bot, ChevronDown, Image, Paperclip, Sparkles, SquarePen, Video, X } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BaseButton from '@/components/common/BaseButton.vue'
import FoodCaptureDialog from '@/components/meals/FoodCaptureDialog.vue'
import AssistantSteps from './AssistantSteps.vue'
import { useSupplementReminders } from '@/composables/useSupplementReminders'
import { useAssistantProactive, type ProactiveLink } from '@/composables/useAssistantProactive'
import { useWellnessDock } from '@/composables/useWellnessDock'
import { askAssistant, ASSISTANT_CAPABILITIES, type AssistantContext } from '@/services/assistant'
import type { AssistantApplyItem, AssistantStep, AssistantStepState } from '@/services/assistantSteps'
import {
  ASSISTANT_CHAT_FOLD_THRESHOLD,
  clearAssistantChat,
  foldChatHistory,
  loadAssistantChat,
  saveAssistantChat,
  type StoredAssistantMessage
} from '@/services/assistantChat'
import { handOffAnalysisVideo } from '@/services/analysisIntake'
import { makeFoodThumbnail } from '@/services/foodRecognition'
import { canUseLlm, usingDefault, type LlmMessage } from '@/services/llm'
import { syncState } from '@/services/sync'
import { useAppStore } from '@/stores/app'
import type { Meal } from '@/types/domain'
import { prepareModelImage } from '@/utils/modelImage'
import { toISODate } from '@/utils/time'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'open'): void }>()

const store = useAppStore()
const route = useRoute()
const router = useRouter()
const { reminders, toggleReminder, addReminder, updateReminder, removeReminder } = useSupplementReminders()
const { history: proactiveHistory, bubble, unread, setPanelOpen, dismissBubble } = useAssistantProactive()
const { modalOpen: wellnessModalOpen } = useWellnessDock()
const owner = computed(() => syncState.user?.id || store.userProfile?.id || 'demo-user')

const panelEl = ref<HTMLElement>()
const conversation = ref<HTMLElement>()
const inputEl = ref<HTMLTextAreaElement>()
const fileEl = ref<HTMLInputElement>()
const videoEl = ref<HTMLInputElement>()
const input = ref('')
const photo = ref<{ name: string; url: string; file: File; thumb?: string } | null>(null)
/**
 * 上一轮带图后模型如果追问（例如“这餐是几点吃的？”），下一轮用户只回复文字时
 * 仍把这张图带上，否则模型已经看不到图片内容，无法生成补记餐食的 action。
 */
const photoContext = ref<{ name: string; url: string; file: File; thumb?: string } | null>(null)
/** 已选、还没确认去分析的视频；用户点「去分析」才交接 */
const videoFile = ref<File | null>(null)
const includeData = ref(true)
const reading = ref(false)
const busy = ref(false)
const applying = ref(false)
const checking = ref(false)
const error = ref('')
/** 发送中收到的真实步骤事件；按 key 原地更新，答复落地后随消息持久化 */
const liveSteps = ref<AssistantStep[]>([])
const modelReady = computed(() => canUseLlm(store.llmConfig, store.llmDefault))
const canSend = computed(
  () => !reading.value && !busy.value && modelReady.value && !!(input.value.trim() || photo.value)
)
const ideas = ['看看这周的训练安排', '回顾最近的饮食', '把主题改为深色']
const changeStatus = {
  applied: '已应用',
  partial: '部分应用；未生效的项请重新发出指令。',
  discarded: '未应用',
  stale: '相关记录已变化，请重新发出指令。',
  expired: '对话已恢复，之前的修改预览已失效；需要的话请重新发出指令。'
}
const statusLine = computed(() => {
  if (!modelReady.value) return checking.value ? '正在检查 AI 服务…' : 'AI 服务暂不可用'
  if (busy.value) {
    const current = liveSteps.value[liveSteps.value.length - 1]
    return current?.state === 'running' ? `正在${current.label}…` : '正在整理答复…'
  }
  return unread.value ? `${unread.value} 条主动提醒` : '会看计划、饮食和补剂'
})

interface ChatMessage {
  id: number
  role: 'user' | 'assistant'
  text: string
  at: number
  photoName?: string
  change?: NonNullable<Awaited<ReturnType<typeof askAssistant>>['change']>
  changeState?: 'pending' | keyof typeof changeStatus
  owner?: string
  usedData?: boolean
  /** 本轮真实执行步骤；应用行（key=apply）随确认/过期事件继续更新 */
  steps?: AssistantStep[]
  /** 跨类型批量应用后的逐项真实结果 */
  applyItems?: AssistantApplyItem[]
}

interface TimelineMessage extends ChatMessage {
  key: string
  proactive?: boolean
  findings?: ProactiveLink[]
  /** 本地消息的原始响应式对象：修改状态要写回它，时间线副本只负责展示 */
  source?: ChatMessage
}

const messages = ref<ChatMessage[]>([])
/** 点「新对话」后只隐藏此前的主动提醒，不删除历史；新提醒仍会进来 */
const conversationStart = ref(0)
let messageId = 0
let selection = 0
let request: AbortController | null = null
let openAnnounced = false

function storedToChat(message: StoredAssistantMessage): ChatMessage {
  return {
    id: message.id,
    role: message.role,
    text: message.text,
    at: message.at,
    photoName: message.photoName,
    owner: message.owner,
    usedData: message.usedData,
    changeState: message.change?.state,
    applyItems: message.change?.items,
    steps: message.steps,
    change: message.change
      ? {
          label: message.change.label,
          actionLabel: message.change.actionLabel,
          apply: () => false
        }
      : undefined
  }
}

function chatToStored(message: ChatMessage): StoredAssistantMessage {
  return {
    id: message.id,
    role: message.role,
    text: message.text,
    at: message.at,
    photoName: message.photoName,
    owner: message.owner,
    usedData: message.usedData,
    // 入库前降级：running 步骤是瞬态直接丢弃；waiting 与未决预览同口径转 expired
    steps: message.steps?.length
      ? message.steps
          .filter(step => step.state !== 'running')
          .map(step => (step.state === 'waiting' ? { ...step, state: 'expired' as const } : step))
      : undefined,
    change: message.change
      ? {
          label: message.change.label,
          actionLabel: message.change.actionLabel,
          items: message.applyItems,
          // 未决预览在持久化时降级为 expired：重开页面后无法再调用 apply()
          state:
            message.changeState === 'pending'
              ? 'expired'
              : message.changeState === 'applied' ||
                  message.changeState === 'discarded' ||
                  message.changeState === 'stale' ||
                  message.changeState === 'expired' ||
                  message.changeState === 'partial'
                ? message.changeState
                : undefined
        }
      : undefined
  }
}

/** 当前对话归属的账号；与 owner 计算属性分开保存，切号时先把旧账号的对话落盘 */
let chatOwner = owner.value

function applyChatState(nextOwner: string) {
  const state = loadAssistantChat(nextOwner)
  messages.value = state.messages.map(storedToChat)
  conversationStart.value = state.conversationStart
  messageId = messages.value.reduce((max, message) => Math.max(max, message.id), 0)
  chatOwner = nextOwner
}

function persistChat() {
  saveAssistantChat(chatOwner, {
    conversationStart: conversationStart.value,
    messages: messages.value.map(chatToStored)
  })
}

applyChatState(owner.value)

/** 主动消息与本次对话按时间合并；主动消息只读，修改动作只存在于本地消息 */
const timeline = computed<TimelineMessage[]>(() => {
  const local: TimelineMessage[] = messages.value.map(message => ({
    ...message,
    key: `m-${message.id}`,
    source: message
  }))
  const proactive: TimelineMessage[] = proactiveHistory.value
    .filter(message => message.at > conversationStart.value)
    .map(message => ({
      id: -1,
      key: `p-${message.id}`,
      role: 'assistant',
      text: message.text,
      at: message.at,
      proactive: true,
      findings: message.findings,
      usedData: true
    }))
  return [...proactive, ...local].sort((a, b) => a.at - b.at)
})
/** 超过 100 条时默认只显示最近 100 条，更早的在顶部折叠 */
const historyExpanded = ref(false)
const foldedHistory = computed(() => foldChatHistory(timeline.value, historyExpanded.value))
const visibleTimeline = computed<TimelineMessage[]>(() => [...foldedHistory.value.visible])
const hiddenHistoryCount = computed(() => foldedHistory.value.hidden)
const hasConversation = computed(
  () => !!messages.value.length || !!input.value || !!photo.value || timeline.value.length > 0
)

watch(
  () => props.open,
  async open => {
    if (!open) {
      setPanelOpen(false)
      openAnnounced = false
      return
    }
    setPanelOpen(true)
    if (usingDefault(store.llmConfig) && !modelReady.value) void checkModel()
    await nextTick()
    panelEl.value?.focus({ preventScroll: true })
    // 手机上不要一打开就弹键盘：先让人读主动消息；桌面端直接进入输入状态
    if (!openAnnounced) {
      openAnnounced = true
      if (!window.matchMedia('(max-width: 767px)').matches) inputEl.value?.focus({ preventScroll: true })
    }
    scrollToLatest(true)
  }
)

watch(
  () => proactiveHistory.value.length,
  () => {
    if (props.open) scrollToLatest()
  }
)

watch(
  [() => syncState.user?.id, owner],
  () => {
    // 换账号：旧账号的对话已按归属落盘，这里只切换到新账号自己的对话历史
    if (owner.value !== chatOwner) {
      persistChat()
      applyChatState(owner.value)
    }
    cancel()
    input.value = ''
    error.value = ''
    photo.value = null
    photoContext.value = null
    close()
  },
  { flush: 'sync' }
)

// 清除全部数据后引导完成标记会回到 false：内存里的对话也要立刻丢掉
watch(
  () => store.hasCompletedOnboarding,
  completed => {
    if (completed !== false) return
    cancel()
    messages.value = []
    input.value = ''
    error.value = ''
    photo.value = null
    photoContext.value = null
    conversationStart.value = Date.now()
    messageId = 0
    chatOwner = owner.value
    clearAssistantChat(chatOwner)
  }
)

// 换页时收起浮层：它只是主界面之上的一层，不跟着路由一起搬走
watch(
  () => route.fullPath,
  () => {
    if (props.open) close()
  }
)

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  persistChat()
  cancel()
  selection++
  setPanelOpen(false)
})

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !props.open) return
  event.preventDefault()
  close()
}

async function checkModel() {
  if (checking.value) return
  checking.value = true
  try {
    await store.refreshLlmStatus()
  } finally {
    checking.value = false
  }
}

function close() {
  emit('close')
}

function cancel() {
  request?.abort()
  request = null
  busy.value = false
}

function resetConversation() {
  cancel()
  selection++
  reading.value = false
  messages.value = []
  liveSteps.value = []
  input.value = ''
  error.value = ''
  photo.value = null
  photoContext.value = null
  historyExpanded.value = false
  conversationStart.value = Date.now()
  persistChat()
}

/** 步骤事件按 key 原地更新：同一轮的「生成答复」从 running 推进到 done，不新增行 */
function putStep(step: AssistantStep) {
  const index = liveSteps.value.findIndex(row => row.key === step.key)
  if (index >= 0) liveSteps.value[index] = step
  else liveSteps.value.push(step)
}

function toggleHistory() {
  historyExpanded.value = !historyExpanded.value
  if (historyExpanded.value) {
    // 展开更早的对话后回到顶部，方便从上往下看
    void nextTick(() => {
      if (conversation.value) conversation.value.scrollTop = 0
    })
  } else {
    scrollToLatest(true)
  }
}

function useIdea(idea: string) {
  input.value = idea
  inputEl.value?.focus()
}

function handleEnter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.shiftKey) return
  event.preventDefault()
  void send()
}

function onInputFocus() {
  // 手机键盘弹出后，保证输入区留在可视区域
  window.setTimeout(() => inputEl.value?.scrollIntoView({ block: 'nearest' }), 260)
}

async function attachPhoto(event: Event) {
  const picker = event.target as HTMLInputElement
  const file = picker.files?.[0]
  picker.value = ''
  if (!file) return
  const attempt = ++selection
  reading.value = true
  error.value = ''
  try {
    const url = await prepareModelImage(file)
    let thumb: string | undefined
    try {
      const candidate = await makeFoodThumbnail(url)
      if (candidate.length <= 120_000) thumb = candidate
    } catch {
      /* 缩略图生成失败时仍可发送原图，只是记录不带照片 */
    }
    if (attempt === selection) photo.value = { url, name: file.name, file, thumb }
  } catch (cause) {
    if (attempt === selection) error.value = cause instanceof Error ? cause.message : '无法读取图片。'
  } finally {
    if (attempt === selection) reading.value = false
  }
}

function pickVideo() {
  videoEl.value?.click()
}

function onVideoFile(event: Event) {
  const picker = event.target as HTMLInputElement
  const file = picker.files?.[0]
  picker.value = ''
  if (!file) return
  // 先挂成附件，等用户点「去分析」再交接；「移除」即取消
  videoFile.value = file
}

function openAnalysis() {
  if (!videoFile.value) return
  handOffAnalysisVideo(videoFile.value)
  videoFile.value = null
  emit('close')
  void router.push('/analysis')
}

function scrollToLatest(force = false) {
  void nextTick(() => {
    const el = conversation.value
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140
    if (force || nearBottom) el.scrollTop = el.scrollHeight
  })
}

const captureOpen = ref(false)
const captureDate = ref('')
const captureImage = computed(() => (photo.value ? { dataUrl: photo.value.url } : null))

/** 把附件交给饮食识别弹窗：同意、候选、确认、落库都复用现成流程 */
function openCapture() {
  if (!photo.value) return
  captureDate.value = toISODate(new Date())
  captureOpen.value = true
  // 助手面板的 z-index 高于弹窗 backdrop，先收起，避免盖住识别界面
  emit('close')
}

/** 把附件交给计划图片读取：复用计划页的 readPlanImage → 全局草稿弹窗 */
async function openPlanDraft() {
  const attached = photo.value
  if (!attached || busy.value) return
  try {
    // 计划截图里的字更小：按计划页的口径重压到 1600，而不是聊天用的 1024
    const imageDataUrl = await prepareModelImage(attached.file, 1600)
    photo.value = null
    photoContext.value = null
    emit('close')
    void store.generatePlanDraft(new Date(), {}, { text: '', imageDataUrl, scope: 'week' })
    void router.push('/plan')
  } catch (cause) {
    store.showToast({
      type: 'error',
      title: '无法读取这张图片',
      message: cause instanceof Error ? cause.message : '请换一张更清晰的计划截图。',
      duration: 5000
    })
  }
}

function onMealSaved(meal: Meal) {
  captureOpen.value = false
  photo.value = null
  photoContext.value = null
  messages.value.push({
    id: ++messageId,
    role: 'assistant',
    text: `已记入 ${meal.time} 的饮食记录（${meal.items.length} 项），可在「饮食」页继续修改。`,
    at: Date.now(),
    owner: owner.value
  })
  scrollToLatest(true)
}

/** 同一目的地只留一个按钮：三条饮食结论不必出现三个「看饮食」 */
function uniqueLinks(findings: ProactiveLink[] | undefined): ProactiveLink[] {
  if (!findings?.length) return []
  const seen = new Set<string>()
  return findings.filter(finding => {
    if (seen.has(finding.route)) return false
    seen.add(finding.route)
    return true
  })
}

function formatTime(at: number): string {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return ''
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const today = new Date()
  return date.toDateString() === today.toDateString() ? time : `${date.getMonth() + 1}-${date.getDate()} ${time}`
}

function go(route: ProactiveLink['route']) {
  close()
  void router.push(route)
}

async function send() {
  if (!canSend.value || !props.open) return
  const fresh = photo.value
  const attached = fresh ?? photoContext.value
  const question = input.value.trim() || '看看这张图片。'
  const withRecords = includeData.value
  const history: LlmMessage[] = timeline.value
    .filter(message => withRecords || !message.proactive)
    .filter(message => withRecords || !message.usedData)
    .slice(-8)
    .map(message => ({
      role: message.role,
      content: message.text + (message.changeState === 'applied' ? `\n用户已应用：${message.change?.label}` : '')
    }))
  const controller = new AbortController()
  const currentOwner = owner.value
  const context: AssistantContext = {
    store,
    owner: currentOwner,
    get reminders() {
      return reminders.value
    },
    setReminder: (id, enabled) => {
      if (reminders.value.some(row => row.id === id && row.enabled !== enabled)) toggleReminder(id)
    },
    addReminder: input => addReminder(input),
    updateReminder: (id, input) => updateReminder(id, input),
    removeReminder: id => removeReminder(id),
    navigate: path => {
      close()
      void router.push(path)
    },
    attachedPhoto: attached ? { dataUrl: attached.url, thumb: attached.thumb } : undefined
  }
  request = controller
  busy.value = true
  error.value = ''
  liveSteps.value = []
  messages.value.push({
    id: ++messageId,
    role: 'user',
    text: question,
    at: Date.now(),
    photoName: fresh?.name,
    owner: currentOwner,
    usedData: withRecords
  })
  persistChat()
  input.value = ''
  photo.value = null
  scrollToLatest(true)
  // 单次代理请求最长 100 秒；保留一轮补读余量，整体上限 150 秒
  const timeout = setTimeout(() => controller.abort(), 150_000)
  try {
    const result = await askAssistant({
      config: store.llmConfig,
      context,
      includeData: withRecords,
      history,
      question,
      persona: store.assistantPersona,
      photo: attached?.url,
      signal: controller.signal,
      onStep: putStep
    })
    if (request !== controller || owner.value !== currentOwner) return
    // 步骤清单随答复归档：末尾追加「应用修改」等待行，之后随真实确认事件更新
    const steps: AssistantStep[] = [...liveSteps.value]
    if (result.change) {
      steps.push({ key: 'apply', label: result.change.actionLabel ?? '应用修改', state: 'waiting' })
    }
    messages.value.push({
      id: ++messageId,
      role: 'assistant',
      text: result.message + (result.invalidChange ? '\n这项修改无法应用，请核对目标后重试。' : ''),
      at: Date.now(),
      change: result.change ?? undefined,
      changeState: result.change ? 'pending' : undefined,
      steps: steps.length ? steps : undefined,
      owner: currentOwner,
      usedData: withRecords
    })
    if (result.change) photoContext.value = null
    else if (fresh) photoContext.value = fresh
    persistChat()
  } catch (cause) {
    if (request !== controller) return
    error.value = controller.signal.aborted
      ? 'AI 回复超时。模型服务响应较慢，请稍后重试，或在设置中换用更快的模型。'
      : cause instanceof Error
        ? cause.message
        : '无法获取 AI 回复。'
    input.value ||= question
    photo.value = attached
    photoContext.value = null
    messages.value.pop()
    persistChat()
  } finally {
    clearTimeout(timeout)
    if (request === controller) {
      cancel()
      scrollToLatest()
    }
  }
}

/** 步骤清单末尾的应用行与预览卡片保持同一状态：不说两套话 */
function syncApplyStep(target: ChatMessage) {
  const step = target.steps?.find(row => row.key === 'apply')
  if (step && target.changeState && target.changeState !== 'pending') {
    step.state = target.changeState as AssistantStepState
  }
}

async function applyChange(message: TimelineMessage) {
  const target = message.source ?? message
  if (target.changeState !== 'pending' || !target.change || target.owner !== owner.value) return
  if (applying.value) return
  applying.value = true
  try {
    // 单项返回布尔；跨类型批量返回逐项真实结果：单项失败不中断其余项
    const outcome = await target.change.apply()
    const ok = typeof outcome === 'boolean' ? outcome : outcome.ok
    const items = typeof outcome === 'boolean' ? undefined : outcome.items
    target.applyItems = items
    target.changeState = ok ? 'applied' : items?.some(item => item.ok) ? 'partial' : 'stale'
    syncApplyStep(target)
  } catch {
    target.changeState = 'stale'
    syncApplyStep(target)
  } finally {
    applying.value = false
    persistChat()
  }
}

function discardChange(message: TimelineMessage) {
  const target = message.source ?? message
  if (target.changeState !== 'pending' || target.owner !== owner.value) return
  target.changeState = 'discarded'
  syncApplyStep(target)
  persistChat()
}
</script>

<style scoped>
/* ——— 悬浮聊天面板 ——— */
.assistant-float {
  position: fixed;
  right: 20px;
  bottom: 20px;
  /* 比页面模态低一档：弹窗打开时让位，但仍在普通内容和遮罩之上 */
  z-index: calc(var(--z-modal) - 10);
  width: min(480px, calc(100vw - 40px));
  height: min(760px, calc(100dvh - 40px));
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  overflow: hidden;
  background: var(--surface-glass-strong);
  backdrop-filter: blur(20px) saturate(1.35);
  -webkit-backdrop-filter: blur(20px) saturate(1.35);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xl);
  box-shadow:
    0 32px 80px -32px rgba(11, 16, 20, 0.66),
    0 2px 10px rgba(11, 16, 20, 0.16),
    var(--inner-light);
  outline: none;
  transform-origin: bottom right;
}

.assistant-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--color-divider);
}
.assistant-mark {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: var(--radius-lg);
  flex: none;
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.assistant-title {
  flex: 1;
  min-width: 0;
}
.assistant-title h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
  color: var(--color-ink);
  line-height: 1.2;
}
.assistant-title p {
  margin: 2px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--color-text-muted);
}
.icon-button {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-md);
  flex: none;
  color: var(--color-text-secondary);
}
.icon-button:hover {
  background: var(--color-neutral-soft);
  color: var(--color-ink);
}
.icon-button:disabled {
  opacity: 0.45;
}

.conversation {
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 18px 16px 10px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  scrollbar-gutter: stable;
}
.intro {
  margin: auto 0;
  padding: 8px 2px;
  color: var(--color-ink);
}
.intro h3 {
  font-size: 22px;
  margin: 0 0 8px;
}
.intro-copy {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--color-text-muted);
}
.suggestions {
  display: grid;
  gap: 8px;
}
.suggestions button {
  text-align: left;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: 10px 12px;
  background: var(--color-card);
  color: var(--color-text-secondary);
  font-size: 13px;
  transition:
    border-color var(--motion-fast),
    color var(--motion-fast);
}
.suggestions button:hover {
  border-color: var(--color-ink);
  color: var(--color-ink);
}

.history-fold {
  display: flex;
  justify-content: center;
  padding: 2px 0 4px;
}
.history-fold-btn {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-card);
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.4;
  padding: 5px 12px;
  cursor: pointer;
}
.history-fold-btn:hover {
  border-color: var(--color-ink);
  color: var(--color-ink);
}
.message {
  max-width: 92%;
  align-self: flex-start;
  padding: 10px 12px;
  border-radius: var(--radius-xl);
  background: var(--color-neutral-soft);
  color: var(--color-text-primary);
  font-size: 14px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.message.user {
  align-self: flex-end;
  background: var(--color-accent-soft);
  border: 1px solid var(--color-accent-line);
}
.message.proactive {
  max-width: 100%;
  background: linear-gradient(135deg, var(--color-accent-soft) 0%, var(--color-card) 72%);
  border: 1px solid var(--color-accent-line);
}
.message .message-text {
  margin: 0;
  white-space: pre-wrap;
}
.message-label {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  color: var(--color-accent-strong);
}
.message .image-name {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 4px;
  font-size: 11px;
  color: var(--color-text-muted);
}
.message-links {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 9px;
}
.message-links button {
  padding: 5px 9px;
  border: 1px solid var(--color-accent-line);
  border-radius: var(--radius-pill);
  background: var(--color-card);
  color: var(--color-accent-strong);
  font-size: 12px;
  font-weight: 600;
}
.message-links button:hover {
  border-color: var(--color-accent);
}

.change {
  display: grid;
  gap: 8px;
  margin-top: 10px;
  padding: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-base);
  background: var(--color-card);
}
.change-actions,
.composer-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.change small.warn {
  color: var(--color-caution);
}
.change-items {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: var(--color-text-secondary);
}
.change-items li {
  display: flex;
  align-items: baseline;
  gap: 6px;
  overflow-wrap: anywhere;
}
.change-items li span {
  flex: none;
  color: var(--color-success);
}
.change-items li[data-ok='false'] span {
  color: var(--color-danger);
}

.steps-detail {
  margin: 0 0 6px;
  font-size: 11px;
}
.steps-detail summary {
  cursor: pointer;
  color: var(--color-text-muted);
  user-select: none;
}
.steps-detail summary:hover {
  color: var(--color-ink);
}
.steps-detail summary:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.live-steps {
  align-self: flex-start;
  max-width: 92%;
  padding: 9px 12px;
  border-radius: var(--radius-xl);
  background: var(--color-neutral-soft);
  color: var(--color-text-secondary);
}
.text-button,
.model-state a {
  color: var(--color-accent);
  font-size: 12px;
  text-decoration: underline;
}
.working,
.model-state,
.sharing {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 12px;
}
.working {
  padding-left: 2px;
}

.composer {
  display: grid;
  gap: 8px;
  padding: 10px 14px calc(12px + var(--safe-bottom, 0px));
  border-top: 1px solid var(--color-divider);
  background: color-mix(in srgb, var(--color-card) 78%, transparent);
}
.capabilities {
  font-size: 11px;
  color: var(--color-text-secondary);
}
.capabilities summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--color-text-muted);
  user-select: none;
}
.capabilities summary:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}
.capability-group {
  margin-top: 8px;
}
.capability-group strong {
  display: block;
  color: var(--color-ink);
  font-size: 12px;
  margin-bottom: 2px;
}
.capability-group ul {
  margin: 0;
  padding-left: 16px;
  line-height: 1.6;
}
.composer textarea {
  width: 100%;
  min-height: 54px;
  max-height: 26vh;
  resize: none;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-bg);
  color: var(--color-ink);
  font: inherit;
  font-size: 14px;
  line-height: 1.55;
}
.composer textarea::placeholder {
  color: var(--color-text-muted);
}
.composer-actions label {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--color-text-secondary);
  font-size: 12px;
}
.model-state {
  display: flex;
  flex-wrap: wrap;
  gap: 9px;
}
.attachment {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 4px 6px;
  background: var(--color-neutral-soft);
  border-radius: var(--radius-base);
  font-size: 12px;
}
.attachment img {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-sm);
  object-fit: cover;
}
.attachment .attachment-video {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: var(--radius-sm);
  background: var(--surface-field);
  color: var(--color-text-secondary);
}
.attachment span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.error {
  margin: 0;
  color: var(--color-danger);
  font-size: 12px;
  overflow-wrap: anywhere;
}

/* ——— 主动提醒小卡片 ——— */
.assistant-bubble {
  position: fixed;
  right: 20px;
  bottom: 20px;
  /* 低于模态遮罩：任何页面弹窗打开时，提醒卡片不会压在弹窗上面 */
  z-index: calc(var(--z-modal-backdrop) - 1);
  width: min(370px, calc(100vw - 32px));
  display: grid;
  gap: 8px;
  padding: 10px;
  background: var(--surface-glass-strong);
  backdrop-filter: blur(16px) saturate(1.3);
  -webkit-backdrop-filter: blur(16px) saturate(1.3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xl);
  box-shadow:
    0 26px 60px -28px rgba(11, 16, 20, 0.62),
    0 2px 8px rgba(11, 16, 20, 0.14),
    var(--inner-light);
  transform-origin: bottom right;
}
.bubble-open {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  text-align: left;
  border-radius: var(--radius-md);
}
.bubble-open:hover {
  background: var(--color-neutral-soft);
}
.bubble-mark {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  margin: 2px 0 0 2px;
  border-radius: var(--radius-md);
  flex: none;
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.bubble-copy {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.bubble-copy strong {
  font-size: 11px;
  font-weight: 650;
  letter-spacing: var(--tracking-normal);
  color: var(--color-accent-strong);
}
.bubble-text {
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.55;
  color: var(--color-text-primary);
  white-space: pre-wrap;
}
.bubble-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 42px;
}
.bubble-actions button {
  padding: 5px 9px;
  border-radius: var(--radius-pill);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-muted);
}
.bubble-actions button:hover {
  background: var(--color-neutral-soft);
  color: var(--color-ink);
}
.bubble-actions .bubble-primary {
  border: 1px solid var(--color-accent-line);
  background: var(--color-card);
  color: var(--color-accent-strong);
}
.bubble-actions .bubble-x {
  margin-left: auto;
  width: 26px;
  height: 26px;
  padding: 0;
  display: grid;
  place-items: center;
}

/* ——— 手机/平板入口 ——— */
.assistant-fab {
  display: none;
  place-items: center;
  position: fixed;
  right: 14px;
  bottom: 18px;
  z-index: calc(var(--z-modal-backdrop) - 1);
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--ink-panel-line);
  background: var(--gradient-ink-panel);
  backdrop-filter: blur(16px) saturate(1.2);
  -webkit-backdrop-filter: blur(16px) saturate(1.2);
  color: var(--brand-pole-b-dark);
  box-shadow:
    0 18px 38px -20px rgba(11, 16, 20, 0.55),
    0 2px 8px rgba(11, 16, 20, 0.14),
    var(--inner-light);
}
.assistant-fab:hover {
  color: var(--ink-panel-fg);
}
.fab-badge {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  display: grid;
  place-items: center;
  border-radius: var(--radius-pill);
  border: 2px solid var(--color-bg);
  background: var(--color-danger);
  color: var(--color-on-danger);
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}

/* 进场动画都从右下角长出来，和 Tips 小卡片同一套手感 */
.assistant-pop-enter-active,
.assistant-pop-leave-active,
.assistant-bubble-enter-active,
.assistant-bubble-leave-active {
  transition:
    opacity var(--motion-base) var(--easing-ease-out),
    transform var(--motion-base) var(--easing-ease-out);
}
.assistant-pop-enter-from,
.assistant-pop-leave-to {
  opacity: 0;
  transform: translateY(10px) scale(0.98);
}
.assistant-bubble-enter-from,
.assistant-bubble-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.98);
}

@media (max-width: 1099px) {
  .assistant-float {
    right: 16px;
    bottom: 16px;
    width: min(460px, calc(100vw - 32px));
    height: min(720px, calc(100dvh - 32px));
  }
  .assistant-bubble {
    right: 16px;
    bottom: 82px;
    width: min(370px, calc(100vw - 32px));
  }
}

@media (max-width: 767px) {
  .assistant-fab {
    display: grid;
    right: 14px;
    bottom: calc(var(--mobile-nav-height) + var(--safe-bottom) + 14px);
  }
  .assistant-float {
    left: 8px;
    right: 8px;
    bottom: calc(var(--mobile-nav-height) + var(--safe-bottom) + 8px);
    width: auto;
    height: min(72dvh, 640px);
    max-height: calc(100dvh - var(--mobile-nav-height) - var(--safe-bottom) - 24px);
    border-radius: var(--radius-xl);
    transform-origin: bottom center;
  }
  .assistant-bubble {
    left: 10px;
    right: 10px;
    bottom: calc(var(--mobile-nav-height) + var(--safe-bottom) + 72px);
    width: auto;
  }
  .assistant-head {
    padding: 10px 12px;
  }
  .assistant-title h2 {
    font-size: 16px;
  }
  .conversation {
    padding: 14px 12px 8px;
  }
  .composer {
    padding: 9px 12px calc(10px + var(--safe-bottom, 0px));
  }
  /* 16px 避免 iOS 聚焦时自动放大页面 */
  .composer textarea {
    font-size: 16px;
  }
  .sharing {
    font-size: 11px;
  }
}

@media (prefers-reduced-transparency: reduce) {
  .assistant-float,
  .assistant-bubble,
  .assistant-fab {
    background: var(--color-card);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .assistant-pop-enter-active,
  .assistant-pop-leave-active,
  .assistant-bubble-enter-active,
  .assistant-bubble-leave-active {
    transition: none;
  }
}
</style>
