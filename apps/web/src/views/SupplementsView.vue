<template>
  <div class="sup-page">
    <PageHeader
      pole="nutrition"
      seal="补"
      title="补剂提醒"
      kicker="补剂 · 按时提醒"
      subtitle="添加补剂和每日提醒时间；提醒只保存在本机。"
      flush
    >
      <template #actions>
        <span class="sup-chip" :class="permissionTone"><i aria-hidden="true"></i>{{ permissionLabel }}</span>
      </template>
      <template #lead>鱼油、肌酸，<em>到点提醒</em></template>
    </PageHeader>

    <div class="sup-grid">
      <section class="sup-card system-card">
        <div class="sup-card-head">
          <h2>系统通知</h2>
          <span>{{ permissionLabel }}</span>
        </div>
        <p class="sup-copy">请保持页面运行。浏览器暂停或关闭页面后，提醒可能无法送达。</p>
        <div class="sup-actions">
          <button
            v-if="permission !== 'granted' && permission !== 'unsupported'"
            type="button"
            class="sup-btn dark"
            @click="enableNotifications"
          >
            开启浏览器通知
          </button>
          <button type="button" class="sup-btn ghost" @click="testNotification">发送测试提醒</button>
        </div>
        <p v-if="permission === 'denied'" class="sup-hint warn">{{ permissionSettingsHint }}</p>
        <p v-else-if="permission === 'unsupported'" class="sup-hint">当前浏览器不支持系统通知，仍会使用页面内提示。</p>
      </section>

      <section class="sup-card">
        <div class="sup-card-head">
          <h2>我的补剂</h2>
          <div class="sup-head-right">
            <span class="sup-count">{{ reminders.length }} 项</span>
            <button type="button" class="sup-btn dark small" @click="openAdd"><Plus :size="13" />添加提醒</button>
          </div>
        </div>

        <div v-if="reminders.length" class="sup-list">
          <article
            v-for="reminder in reminders"
            :key="reminder.id"
            class="sup-item"
            :class="{ off: !reminder.enabled, focus: focusedId === reminder.id }"
            :data-reminder-id="reminder.id"
          >
            <div class="sup-item-top">
              <span class="sup-item-ic"><Pill :size="15" /></span>
              <div class="sup-item-id">
                <h3>{{ reminder.name }}</h3>
                <p>{{ reminder.dosage || '每日' }}</p>
              </div>
              <button
                type="button"
                class="sup-switch"
                role="switch"
                :aria-checked="reminder.enabled"
                :aria-label="`${reminder.name}提醒${reminder.enabled ? '已开启' : '已暂停'}`"
                @click="toggleReminder(reminder.id)"
              >
                <i></i>
              </button>
            </div>
            <div class="sup-item-times">
              <span v-for="time in reminder.times" :key="time">{{ time }}</span>
            </div>
            <div class="sup-item-foot">
              <span class="sup-next">{{ nextReminderLabel(reminder, new Date(nowTick)) }}</span>
              <div class="sup-item-actions">
                <button type="button" class="sup-text" @click="startEdit(reminder)">编辑</button>
                <template v-if="pendingDelete === reminder.id">
                  <button type="button" class="sup-text danger" @click="confirmDelete(reminder.id)">确认删除</button>
                  <button type="button" class="sup-text" @click="pendingDelete = null">取消</button>
                </template>
                <button v-else type="button" class="sup-text danger" @click="pendingDelete = reminder.id">删除</button>
              </div>
            </div>
          </article>
        </div>
        <div v-else class="sup-empty">
          <span class="sup-empty-ic"><Pill :size="24" /></span>
          <strong>还没有补剂提醒</strong>
          <p>把鱼油、肌酸或维生素放在这里，到点会用系统通知提醒你。</p>
          <button type="button" class="sup-btn dark small" @click="openAdd"><Plus :size="13" />添加第一条提醒</button>
        </div>
      </section>
    </div>

    <BaseDialog
      :open="formOpen"
      labelled-by="sup-form-title"
      max-width="min(560px, 100%)"
      max-height="min(90vh, 720px)"
      @close="closeForm"
    >
      <header class="sup-dlg-head">
        <div>
          <span class="micro nut">补剂 · 每日</span>
          <h2 id="sup-form-title">{{ editingId ? '编辑补剂提醒' : '添加补剂提醒' }}</h2>
        </div>
        <button class="sup-dlg-x" type="button" aria-label="关闭" @click="closeForm">✕</button>
      </header>
      <div class="sup-dlg-body">
        <label class="sup-field">
          <span class="sup-label">补剂名称</span>
          <input v-model="form.name" class="sup-input" type="text" maxlength="30" placeholder="例如 鱼油" />
        </label>
        <div class="sup-suggest" aria-label="常用补剂">
          <button
            v-for="name in suggestions"
            :key="name"
            type="button"
            class="sup-suggest-btn"
            @click="form.name = name"
          >
            {{ name }}
          </button>
        </div>
        <label class="sup-field">
          <span class="sup-label">剂量 / 备注（选填）</span>
          <input v-model="form.dosage" class="sup-input" type="text" maxlength="40" placeholder="例如 1 粒 / 5 g" />
        </label>
        <div class="sup-field">
          <span class="sup-label">提醒时间</span>
          <div class="sup-time-list">
            <span v-for="time in form.times" :key="time" class="sup-time-chip">
              {{ time }}
              <button type="button" :aria-label="`移除 ${time}`" @click="removeTime(time)"><X :size="12" /></button>
            </span>
            <span v-if="!form.times.length" class="sup-muted">还没有时间</span>
          </div>
          <div class="sup-suggest" aria-label="常用时间">
            <button
              v-for="preset in timePresets"
              :key="preset.time"
              type="button"
              class="sup-suggest-btn"
              :class="{ active: form.times.includes(preset.time) }"
              :aria-pressed="form.times.includes(preset.time)"
              @click="togglePreset(preset.time)"
            >
              {{ preset.label }} {{ preset.time }}
            </button>
          </div>
          <div class="sup-time-add">
            <input v-model="newTime" type="time" class="sup-time-input" aria-label="自定义提醒时间" />
            <button type="button" class="sup-btn ghost small" @click="addTime"><Plus :size="13" />自定义添加</button>
          </div>
        </div>
        <p v-if="error" class="sup-error" role="alert">{{ error }}</p>
        <div class="sup-form-actions">
          <button type="button" class="sup-btn dark" @click="save">
            {{ editingId ? '保存修改' : '添加提醒' }}
          </button>
          <button type="button" class="sup-btn ghost" @click="closeForm">取消</button>
        </div>
      </div>
    </BaseDialog>

    <p class="sup-note">补剂使用请遵循产品说明或专业人士建议。</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { Pill, Plus, X } from 'lucide-vue-next'
import PageHeader from '@/components/common/PageHeader.vue'
import BaseDialog from '@/components/common/BaseDialog.vue'
import { useAppStore } from '@/stores/app'
import { lockBodyScroll, unlockBodyScroll } from '@/services/scrollLock'
import { useSupplementReminders, type SupplementReminder } from '@/composables/useSupplementReminders'

const suggestions = ['鱼油', '肌酸', '维生素D', '蛋白粉', '钙片']
// 常用服药/补剂时间点：一键选中或取消，避免在手机上跟系统的双转盘时间选择器较劲；
// 精确时间仍可用下方自定义输入（原生 time 控件）
const timePresets = [
  { label: '晨起', time: '07:00' },
  { label: '早餐后', time: '08:00' },
  { label: '午餐后', time: '12:30' },
  { label: '晚餐后', time: '18:30' },
  { label: '睡前', time: '22:00' }
]
const store = useAppStore()
const route = useRoute()
const {
  reminders,
  permission,
  addReminder,
  updateReminder,
  toggleReminder,
  removeReminder,
  requestSupplementPermission,
  sendSupplementNotification,
  nextReminderLabel
} = useSupplementReminders()

const form = reactive({
  name: '',
  dosage: '',
  times: ['08:00'] as string[]
})
const editingId = ref<string | null>(null)
const newTime = ref('20:00')
const error = ref('')
const pendingDelete = ref<string | null>(null)
const formOpen = ref(false)
let formScrollLock: symbol | null = null
const nowTick = ref(Date.now())
/** 从通知点进来时要高亮的那条提醒；非空期间加一圈提示框 */
const focusedId = ref<string | null>(null)
let clockTimer: number | undefined
let focusTimer: number | undefined

onMounted(() => {
  clockTimer = window.setInterval(() => {
    nowTick.value = Date.now()
  }, 1_000)
  const target = typeof route.query.focus === 'string' ? route.query.focus : ''
  if (target) {
    focusedId.value = target
    window.setTimeout(() => {
      document
        .querySelector(`[data-reminder-id="${CSS.escape(target)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 150)
    focusTimer = window.setTimeout(() => {
      focusedId.value = null
    }, 5_000)
  }
})
onBeforeUnmount(() => {
  if (clockTimer !== undefined) window.clearInterval(clockTimer)
  if (focusTimer !== undefined) window.clearTimeout(focusTimer)
})

const permissionLabel = computed(() => {
  if (permission.value === 'granted') return '通知已开启'
  if (permission.value === 'denied') return '通知被拒绝'
  if (permission.value === 'unsupported') return '浏览器不支持'
  return '通知未开启'
})
const permissionTone = computed(() => {
  if (permission.value === 'granted') return 'ok'
  if (permission.value === 'denied') return 'warn'
  return ''
})
const permissionSettingsHint = '请在浏览器站点设置里重新允许通知。'
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

function addTime() {
  const value = newTime.value.trim().slice(0, 5)
  if (!TIME_RE.test(value)) {
    error.value = '请选择一个有效的时间。'
    return
  }
  if (form.times.includes(value)) {
    error.value = '这个时间已经添加过了。'
    return
  }
  form.times = [...form.times, value].sort()
  newTime.value = ''
  error.value = ''
}

function removeTime(time: string) {
  form.times = form.times.filter(item => item !== time)
  error.value = ''
}

function togglePreset(time: string) {
  error.value = ''
  if (form.times.includes(time)) {
    form.times = form.times.filter(item => item !== time)
  } else {
    form.times = [...form.times, time].sort()
  }
}

function resetForm() {
  editingId.value = null
  form.name = ''
  form.dosage = ''
  form.times = ['08:00']
  newTime.value = '20:00'
  error.value = ''
  pendingDelete.value = null
}

function openForm() {
  formOpen.value = true
  formScrollLock = lockBodyScroll()
}

function openAdd() {
  resetForm()
  openForm()
}

function closeForm() {
  formOpen.value = false
  unlockBodyScroll(formScrollLock)
  formScrollLock = null
  resetForm()
}

// 弹窗关闭（X / 取消 / 蒙层）以外的意外卸载也要释放滚动锁
watch(formOpen, open => {
  if (!open && formScrollLock) {
    unlockBodyScroll(formScrollLock)
    formScrollLock = null
  }
})

function startEdit(reminder: SupplementReminder) {
  editingId.value = reminder.id
  form.name = reminder.name
  form.dosage = reminder.dosage
  form.times = [...reminder.times]
  newTime.value = ''
  error.value = ''
  pendingDelete.value = null
  openForm()
}

function save() {
  error.value = ''
  if (!form.name.trim()) {
    error.value = '填写补剂名称。'
    return
  }
  if (!form.times.length) {
    error.value = '至少添加一个提醒时间。'
    return
  }
  const payload = { name: form.name, dosage: form.dosage, times: [...form.times] }
  const previousId = editingId.value
  const saved = previousId ? updateReminder(previousId, payload) : addReminder(payload)
  if (!saved) {
    error.value = '保存失败，请检查名称和时间。'
    return
  }
  store.showToast({
    type: 'success',
    title: previousId ? '补剂提醒已更新' : '补剂提醒已添加',
    message: `${saved.times.join(' / ')} 每日提醒${saved.dosage ? ` · ${saved.dosage}` : ''}`,
    duration: 3000
  })
  closeForm()
}

function confirmDelete(id: string) {
  removeReminder(id)
  pendingDelete.value = null
  store.showToast({ type: 'info', title: '已删除补剂提醒', duration: 2500 })
}

async function enableNotifications() {
  const result = await requestSupplementPermission()
  if (result === 'granted') {
    store.showToast({
      type: 'success',
      title: '通知已开启',
      duration: 3500
    })
  } else if (result === 'denied') {
    store.showToast({
      type: 'warning',
      title: '通知权限被拒绝',
      message: permissionSettingsHint,
      duration: 4500
    })
  } else if (result === 'unsupported') {
    store.showToast({
      type: 'warning',
      title: '浏览器不支持系统通知',
      message: '提醒仍会使用页面内提示。',
      duration: 4000
    })
  }
}

async function testNotification() {
  let state = permission.value
  if (state === 'default') state = await requestSupplementPermission()
  if (state === 'unsupported') {
    store.showToast({
      type: 'warning',
      title: '浏览器不支持系统通知',
      message: '当前环境只能使用页面内提醒。',
      duration: 4000
    })
    return
  }
  if (state === 'denied') {
    store.showToast({
      type: 'warning',
      title: '通知权限被拒绝',
      message: permissionSettingsHint,
      duration: 4000
    })
    return
  }
  if (state !== 'granted') {
    store.showToast({
      type: 'warning',
      title: '需要先开启通知',
      message: '允许通知后才能测试后台提醒。',
      duration: 4000
    })
    return
  }
  const title = '补剂通知测试'
  const message = '浏览器通知已成功送达。'
  const sent = await sendSupplementNotification(title, message, 'supplement-test')
  store.showToast({
    type: sent ? 'success' : 'warning',
    title: sent ? '测试通知已发送' : '未能发送系统通知',
    duration: 4000
  })
}
</script>

<style scoped>
.sup-page {
  max-width: var(--page-max-width);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.sup-grid {
  display: grid;
  grid-template-columns: 1.05fr 1fr;
  gap: 14px;
  align-items: start;
}

/* 页头由 PageHeader 统一负责；这里只留本页的权限小标 */
.sup-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  flex: none;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-card);
  font-family: var(--font-family);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary);
  white-space: nowrap;
}
.sup-chip i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}
.sup-chip.ok {
  background: var(--pole-nutrition-soft);
  border-color: var(--pole-nutrition-line);
  color: var(--pole-nutrition-strong);
}
.sup-chip.warn {
  background: var(--color-caution-soft);
  border-color: var(--color-solar-line);
  color: var(--color-caution-strong);
}
/* 卡片内的小标（页头那层已交给 PageHeader） */
.micro {
  display: block;
  font-family: var(--font-family);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
}
.micro.nut {
  color: var(--pole-nutrition-strong);
}

.sup-card {
  padding: 20px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xl);
  background: var(--color-card);
  box-shadow: var(--shadow-soft);
}
.system-card {
  box-shadow:
    inset 0 2px 0 var(--color-solar),
    var(--shadow-soft);
}
.sup-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--color-divider);
  margin-bottom: 12px;
}
.sup-card-head h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
}
.sup-card-head > span {
  font-family: var(--font-num);
  font-size: 9px;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
  white-space: nowrap;
}
.sup-copy {
  margin: 0;
  font-size: 11px;
  line-height: 1.65;
  color: var(--color-text-muted);
}
.sup-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.sup-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 31px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: var(--radius-base);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.sup-btn.dark {
  background: var(--color-ink);
  color: var(--color-on-accent);
}
.sup-btn.ghost {
  background: var(--color-card);
  border-color: var(--hair-strong);
  color: var(--color-text-secondary);
}
.sup-btn.ghost:hover {
  color: var(--color-ink);
  border-color: var(--color-ink);
}
.sup-btn.small {
  height: 29px;
  padding: 0 9px;
  font-size: 11px;
}
.sup-hint {
  margin: 9px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-muted);
}
.sup-hint.warn {
  color: var(--color-caution);
}

.sup-field {
  display: block;
  margin-top: 10px;
}
.sup-label {
  display: block;
  margin-bottom: 6px;
  font-size: 9px;
  color: var(--color-text-muted);
}
.sup-input,
.sup-time-input {
  width: 100%;
  height: 38px;
  padding: 0 11px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-base);
  background: var(--surface-field);
  color: var(--color-ink);
  font-family: inherit;
  font-size: 12px;
}
.sup-input:focus,
.sup-time-input:focus {
  outline: none;
  border-color: var(--pole-nutrition);
  box-shadow: 0 0 0 3px var(--pole-nutrition-soft);
}
.sup-suggest {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 7px;
}
.sup-suggest-btn {
  height: 25px;
  padding: 0 9px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-card);
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: 9px;
  cursor: pointer;
}
.sup-suggest-btn:hover {
  border-color: var(--pole-nutrition-line);
  color: var(--pole-nutrition-strong);
  background: var(--pole-nutrition-soft);
}
.sup-suggest-btn.active,
.sup-suggest-btn.active:hover {
  border-color: var(--pole-nutrition);
  background: var(--pole-nutrition-soft);
  color: var(--pole-nutrition-strong);
  font-weight: 600;
}
.sup-time-list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-height: 26px;
}
.sup-time-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 25px;
  padding: 0 8px;
  border: 1px solid var(--pole-nutrition-line);
  border-radius: var(--radius-pill);
  background: var(--pole-nutrition-soft);
  color: var(--pole-nutrition-strong);
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 600;
}
.sup-time-chip button {
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  cursor: pointer;
}
.sup-time-add {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 7px;
}
.sup-time-input {
  width: 128px;
  flex: none;
}
.sup-head-right {
  display: flex;
  align-items: center;
  gap: 9px;
}
.sup-count {
  font-size: 11px;
  color: var(--color-text-muted);
}
.sup-dlg-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 18px 12px;
  border-bottom: 1px solid var(--color-divider);
}
.sup-dlg-head h2 {
  font-size: 18px;
  margin: 5px 0 0;
  letter-spacing: var(--tracking-tight);
}
.sup-dlg-x {
  width: 30px;
  height: 30px;
  border-radius: var(--radius-md);
  flex: none;
  color: var(--color-text-muted);
  font-size: 13px;
}
.sup-dlg-x:hover {
  background: var(--color-neutral-soft);
  color: var(--color-ink);
}
.sup-dlg-body {
  overflow-y: auto;
  padding: 14px 18px 18px;
  flex: 1;
  min-height: 0;
  display: grid;
  gap: 12px;
  align-content: start;
}
.sup-muted {
  font-size: 9px;
  color: var(--color-text-muted);
}
.sup-error {
  margin: 9px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-danger);
}
.sup-form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 11px;
}

.sup-list {
  display: flex;
  flex-direction: column;
}
.sup-item {
  padding: 9px 0;
  border-bottom: 1px solid var(--hair-soft);
}
.sup-item:first-child {
  padding-top: 1px;
}
.sup-item:last-child {
  border-bottom: 0;
  padding-bottom: 2px;
}
.sup-item.off {
  opacity: 0.62;
}
/* 从通知点进来时，圈出对应的那一条，几秒后自动褪去 */
.sup-item.focus {
  background: var(--pole-nutrition-soft);
  box-shadow: inset 3px 0 0 var(--pole-nutrition);
  padding-left: 9px;
  border-radius: var(--radius-sm);
}
.sup-item-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sup-item-ic {
  width: 28px;
  height: 28px;
  flex: none;
  display: grid;
  place-items: center;
  border: 1px solid var(--pole-nutrition-line);
  border-radius: var(--radius-base);
  background: var(--pole-nutrition-soft);
  color: var(--pole-nutrition-strong);
}
.sup-item-id {
  flex: 1;
  min-width: 0;
}
.sup-item-id h3 {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
}
.sup-item-id p {
  margin: 2px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 9px;
  color: var(--color-text-muted);
}
.sup-switch {
  position: relative;
  width: 36px;
  height: 20px;
  flex: none;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-neutral-soft);
  cursor: pointer;
}
.sup-switch i {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--color-text-muted);
  transition:
    left var(--motion-fast),
    background var(--motion-fast);
}
.sup-switch[aria-checked='true'] {
  border-color: var(--pole-nutrition);
  background: var(--pole-nutrition);
}
.sup-switch[aria-checked='true'] i {
  left: 18px;
  background: var(--color-on-accent);
}
.sup-item-times {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 7px;
}
.sup-item-times span {
  height: 21px;
  display: inline-flex;
  align-items: center;
  padding: 0 7px;
  border: 1px solid var(--pole-nutrition-line);
  border-radius: var(--radius-pill);
  background: var(--pole-nutrition-soft);
  font-family: var(--font-num);
  font-size: 9px;
  font-weight: 600;
  color: var(--pole-nutrition-strong);
}
.sup-item-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 7px;
}
.sup-next {
  font-family: var(--font-num);
  font-size: 9px;
  color: var(--color-text-muted);
}
.sup-item-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sup-text {
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-text-muted);
  font-family: inherit;
  font-size: 9px;
  cursor: pointer;
}
.sup-text:hover {
  color: var(--color-ink);
}
.sup-text.danger {
  color: var(--color-danger);
}
.sup-empty {
  display: grid;
  justify-items: start;
  gap: 8px;
  padding: 18px;
  border: 1px dashed var(--pole-nutrition-line);
  border-radius: var(--radius-lg);
  background: radial-gradient(110% 110% at 0% 0%, var(--color-wash-nutrition), transparent 66%), var(--color-card);
}
.sup-empty-ic {
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  border-radius: var(--radius-pill);
  background: var(--pole-nutrition-soft);
  color: var(--pole-nutrition-strong);
}
.sup-empty strong {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  color: var(--color-ink);
}
.sup-empty p {
  max-width: 34ch;
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--color-text-muted);
}
.sup-note {
  margin: 1px 2px 0;
  font-size: 9px;
  line-height: 1.7;
  color: var(--color-text-muted);
}

@media (max-width: 1099px) {
  .sup-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 767px) {
  .sup-page {
    gap: 10px;
  }
  .sup-card {
    padding: 16px 14px;
  }
  .sup-time-add {
    flex-wrap: wrap;
  }
}
</style>
