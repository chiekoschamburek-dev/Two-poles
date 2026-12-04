<template>
  <Teleport to="body">
    <dialog ref="dialog" id="personal-assistant" class="assistant" aria-labelledby="assistant-title" @close="onClose" @click.self="close">
      <div class="assistant-panel">
        <header class="assistant-head">
          <div class="assistant-mark"><Bot :size="22" aria-hidden="true" /></div>
          <h2 id="assistant-title">两仪助手</h2>
          <button type="button" class="icon-button" title="新对话" aria-label="新对话" :disabled="!messages.length && !input && !photo" @click="resetConversation">
            <SquarePen :size="18" aria-hidden="true" />
          </button>
          <button type="button" class="icon-button" aria-label="关闭助手" @click="close"><X :size="20" aria-hidden="true" /></button>
        </header>

        <div ref="conversation" class="conversation" role="log" aria-label="助手对话" aria-live="polite">
          <div v-if="!messages.length" class="intro">
            <h3>今天想聊什么？</h3>
            <div class="suggestions">
              <button v-for="idea in ideas" :key="idea" type="button" @click="useIdea(idea)">{{ idea }}</button>
            </div>
          </div>
          <article v-for="message in messages" :key="message.id" class="message" :class="message.role" :aria-label="message.role === 'user' ? '你' : '两仪助手'">
            <p v-if="message.photoName" class="image-name"><Image :size="14" aria-hidden="true" />{{ message.photoName }}</p>
            <p>{{ message.text }}</p>
            <div v-if="message.change" class="change">
              <strong>{{ message.change.label }}</strong>
              <div v-if="message.changeState === 'pending'" class="change-actions">
                <BaseButton size="sm" :disabled="busy" @click="applyChange(message)">应用修改</BaseButton>
                <button type="button" class="text-button" @click="message.changeState = 'discarded'">暂不修改</button>
              </div>
              <small v-else-if="message.changeState" :class="{ error: message.changeState === 'stale' }">{{ changeStatus[message.changeState] }}</small>
            </div>
          </article>
          <p v-if="busy" class="working" role="status">正在整理答复…</p>
        </div>

        <form class="composer" @submit.prevent="send">
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <p v-if="!modelReady" class="model-state" role="status">
            {{ checking ? '正在检查 AI 服务…' : 'AI 服务暂不可用。' }}
            <button v-if="!checking" type="button" class="text-button" @click="checkModel">重新检查</button>
            <RouterLink v-if="!checking" to="/settings" @click="close">模型设置</RouterLink>
          </p>
          <div v-if="photo" class="attachment">
            <img :src="photo.url" alt="" />
            <span>{{ photo.name }}</span>
            <button type="button" class="icon-button" aria-label="移除图片" @click="photo = null"><X :size="16" aria-hidden="true" /></button>
          </div>
          <textarea ref="inputEl" v-model="input" autofocus rows="2" maxlength="1500" aria-label="给助手发消息"
            placeholder="问训练、饮食，或告诉我想改什么" @keydown.enter="handleEnter" />
          <div class="composer-actions">
            <input ref="fileEl" type="file" accept="image/*" hidden @change="attachPhoto" />
            <button type="button" class="icon-button" title="添加图片" aria-label="添加图片" :disabled="reading || busy" @click="fileEl?.click()">
              <Paperclip :size="19" aria-hidden="true" />
            </button>
            <label><input v-model="includeData" type="checkbox" :disabled="busy" /> 参考我的记录</label>
            <BaseButton v-if="busy" type="button" variant="secondary" size="sm" @click="cancel">停止</BaseButton>
            <BaseButton v-else type="submit" size="sm" :icon="ArrowUp" :disabled="!canSend">发送</BaseButton>
          </div>
          <p class="sharing">发送会使用现有 AI 服务。勾选后会发送相关档案与记录，图片仅随本条消息发送。</p>
        </form>
      </div>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { ArrowUp, Bot, Image, Paperclip, SquarePen, X } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import BaseButton from '@/components/common/BaseButton.vue'
import { useSupplementReminders } from '@/composables/useSupplementReminders'
import { askAssistant, type AssistantContext } from '@/services/assistant'
import { canUseLlm, usingDefault, type LlmMessage } from '@/services/llm'
import { lockBodyScroll, unlockBodyScroll } from '@/services/scrollLock'
import { syncState } from '@/services/sync'
import { useAppStore } from '@/stores/app'
import { prepareModelImage } from '@/utils/modelImage'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
const store = useAppStore()
const { reminders, toggleReminder } = useSupplementReminders()
const owner = computed(() => syncState.user?.id || store.userProfile?.id || 'demo-user')
const dialog = ref<HTMLDialogElement>()
const conversation = ref<HTMLElement>()
const inputEl = ref<HTMLTextAreaElement>()
const fileEl = ref<HTMLInputElement>()
const input = ref('')
const photo = ref<{ name: string; url: string } | null>(null)
const includeData = ref(true)
const reading = ref(false)
const busy = ref(false)
const checking = ref(false)
const error = ref('')
const modelReady = computed(() => canUseLlm(store.llmConfig, store.llmDefault))
const canSend = computed(() => !reading.value && !busy.value && modelReady.value && !!(input.value.trim() || photo.value))
const ideas = ['看看这周的训练安排', '回顾最近的饮食', '把主题改为深色']
const changeStatus = { applied: '已应用', discarded: '未应用', stale: '相关记录已变化，请重新发出指令。' }

interface ChatMessage {
  id: number
  role: 'user' | 'assistant'
  text: string
  photoName?: string
  change?: NonNullable<Awaited<ReturnType<typeof askAssistant>>['change']>
  changeState?: 'pending' | keyof typeof changeStatus
  owner?: string
  usedData?: boolean
}

const messages = ref<ChatMessage[]>([])
let messageId = 0
let selection = 0
let request: AbortController | null = null
let scrollLock: symbol | null = null

async function checkModel() {
  if (checking.value) return
  checking.value = true
  try { await store.refreshLlmStatus() }
  finally { checking.value = false }
}

watch(() => props.open, async open => {
  if (!open) { close(); return }
  await nextTick()
  if (!props.open || !dialog.value || dialog.value.open) return
  dialog.value.showModal()
  scrollLock = lockBodyScroll()
  if (usingDefault(store.llmConfig) && !modelReady.value) void checkModel()
  scrollToLatest()
})

watch([() => syncState.user?.id, owner], () => {
  resetConversation()
  close()
}, { flush: 'sync' })

function close() {
  dialog.value?.close()
}

function onClose() {
  cancel()
  selection++
  reading.value = false
  photo.value = null
  unlockBodyScroll(scrollLock)
  scrollLock = null
  emit('close')
}

onBeforeUnmount(() => {
  cancel()
  selection++
  unlockBodyScroll(scrollLock)
})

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
  input.value = ''
  error.value = ''
  photo.value = null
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
    if (attempt === selection) photo.value = { url, name: file.name }
  } catch (cause) {
    if (attempt === selection) error.value = cause instanceof Error ? cause.message : '无法读取图片。'
  } finally {
    if (attempt === selection) reading.value = false
  }
}

function scrollToLatest() {
  void nextTick(() => {
    if (conversation.value) conversation.value.scrollTop = conversation.value.scrollHeight
  })
}

async function send() {
  if (!canSend.value || !dialog.value?.open) return
  const attached = photo.value
  const question = input.value.trim() || '看看这张图片。'
  const withRecords = includeData.value
  const history: LlmMessage[] = messages.value.filter(message => withRecords || !message.usedData).slice(-8).map(message => ({
    role: message.role,
    content: message.text + (message.changeState === 'applied' ? `\n用户已应用：${message.change?.label}` : '')
  }))
  const controller = new AbortController()
  const currentOwner = owner.value
  const context: AssistantContext = {
    store, owner: currentOwner,
    get reminders() { return reminders.value },
    setReminder: (id, enabled) => {
      if (reminders.value.some(row => row.id === id && row.enabled !== enabled)) toggleReminder(id)
    }
  }
  request = controller
  busy.value = true
  error.value = ''
  messages.value.push({ id: ++messageId, role: 'user', text: question, photoName: attached?.name, usedData: withRecords })
  input.value = ''
  photo.value = null
  scrollToLatest()
  const timeout = setTimeout(() => controller.abort(), 120_000)
  try {
    const result = await askAssistant({ config: store.llmConfig, context, includeData: withRecords,
      history, question, photo: attached?.url, signal: controller.signal })
    if (request !== controller || owner.value !== currentOwner) return
    messages.value.push({ id: ++messageId, role: 'assistant', text: result.message + (result.invalidChange ? '\n这项修改无法应用，请核对目标后重试。' : ''),
      change: result.change ?? undefined, changeState: result.change ? 'pending' : undefined, owner: currentOwner, usedData: withRecords })
  } catch (cause) {
    if (request !== controller) return
    error.value = controller.signal.aborted ? 'AI 回复超时，请重试。' : cause instanceof Error ? cause.message : '无法获取 AI 回复。'
    input.value ||= question
    photo.value = attached
    messages.value.pop()
  } finally {
    clearTimeout(timeout)
    if (request === controller) {
      cancel()
      scrollToLatest()
    }
  }
}

function applyChange(message: ChatMessage) {
  if (message.changeState !== 'pending' || !message.change || message.owner !== owner.value) return
  message.changeState = message.change.apply() ? 'applied' : 'stale'
}
</script>

<style scoped>
.assistant{--assistant-width:460px;position:fixed;inset-block:0;inset-inline-start:var(--sidebar-width);inset-inline-end:auto;margin:0;padding:0;width:min(var(--assistant-width),calc(100vw - var(--sidebar-width)));max-width:none;height:100%;max-height:none;border:0;border-inline-end:1px solid var(--color-border);background:var(--color-card);color:var(--color-text-primary);box-shadow:var(--shadow-card)}
.assistant::backdrop{background:rgb(20 26 29 / .28)}
.assistant-panel{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr) auto;padding-top:var(--safe-top,0px)}
.assistant-head{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--color-divider)}
.assistant-head h2{flex:1;margin:0;font-size:18px;font-weight:650;color:var(--color-ink)}
.assistant-mark,.icon-button{display:grid;place-items:center;width:36px;height:36px;border-radius:10px;flex:none;color:var(--color-text-secondary)}
.assistant-mark{background:var(--color-neutral-soft);color:var(--color-accent)}
.icon-button:hover,.suggestions button:hover{background:var(--color-neutral-soft);color:var(--color-ink)}
.icon-button:disabled{opacity:.45}
.conversation{overflow-y:auto;overscroll-behavior:contain;padding:20px 18px;display:flex;flex-direction:column;gap:14px}
.intro{margin:auto 0;color:var(--color-ink)}
.intro h3{font-size:22px;margin:0 0 16px}
.suggestions{display:grid;gap:8px}
.suggestions button{text-align:left;border:1px solid var(--color-border);border-radius:10px;padding:9px 12px;color:var(--color-text-secondary)}
.message{max-width:94%;align-self:flex-start;padding:10px 12px;border-radius:12px;background:var(--color-neutral-soft);font-size:14px;line-height:1.65;overflow-wrap:anywhere}
.message.user{align-self:flex-end;background:var(--color-accent-soft,var(--color-neutral-soft));border:1px solid var(--color-border)}
.message p{margin:0;white-space:pre-wrap}
.message .image-name{display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:11px;color:var(--color-text-muted)}
.change{display:grid;gap:8px;margin-top:10px;padding:10px;border:1px solid var(--color-border);border-radius:8px;background:var(--color-card)}
.change-actions,.composer-actions{display:flex;align-items:center;gap:10px}
.text-button,.model-state a{color:var(--color-accent);font-size:12px;text-decoration:underline}
.working,.model-state,.sharing{margin:0;color:var(--color-text-muted);font-size:12px}
.composer{display:grid;gap:8px;padding:12px 18px calc(14px + var(--safe-bottom,0px));border-top:1px solid var(--color-divider)}
.composer textarea{width:100%;resize:vertical;max-height:28vh;padding:10px 12px;border:1px solid var(--color-border);border-radius:10px;background:var(--color-bg);color:var(--color-ink);font:inherit;font-size:14px}
.composer-actions label{flex:1;display:flex;align-items:center;gap:5px;color:var(--color-text-secondary);font-size:12px}
.model-state{display:flex;flex-wrap:wrap;gap:9px}
.attachment{display:flex;gap:8px;align-items:center;padding:4px 6px;background:var(--color-neutral-soft);border-radius:8px;font-size:12px}
.attachment img{width:34px;height:34px;border-radius:6px;object-fit:cover}
.attachment span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.error{margin:0;color:var(--color-danger);font-size:12px;overflow-wrap:anywhere}
@media(max-width:1099px){.assistant{inset-inline-start:0;width:min(var(--assistant-width),100%);border-inline-end:0}}
</style>
