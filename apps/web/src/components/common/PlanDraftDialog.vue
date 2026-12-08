<template>
  <Teleport to="body">
    <div v-if="open" class="scrim" @click.self="close">
      <div ref="panelRef" class="dlg" role="dialog" aria-modal="true" aria-labelledby="draft-title" tabindex="-1">
        <header class="dlg-head">
          <div>
            <span class="micro">AI 排课 · {{ modelLabel }}</span>
            <h2 id="draft-title">{{ title }}</h2>
          </div>
          <button class="x" type="button" aria-label="关闭" @click="close">✕</button>
        </header>

        <!-- 生成中 -->
        <div v-if="state.status === 'loading'" class="state">
          <span class="spin" aria-hidden="true"></span>
          <p v-if="state.loadingStage === 'image'">正在读取图片中的训练内容…</p>
          <p v-else-if="state.loadingStage === 'feedback'">正在结合反馈和现有计划生成调整建议…</p>
          <p v-else-if="state.loadingStage === 'questions'">模型正在看档案，准备几个问题…</p>
          <p v-else-if="state.fromMaterials">正在根据提供的资料生成计划…</p>
          <p v-else>{{ state.questions.length ? '正在结合档案与你的回答生成计划…' : '正在根据个人档案生成计划…' }}</p>
          <small>通常 10–60 秒；模型慢的时候会更久，关闭窗口会放弃本次结果。</small>
        </div>

        <!-- 失败 -->
        <div v-else-if="state.status === 'error'" class="state err">
          <p>{{ state.error }}</p>
          <ul v-if="state.warnings.length" class="warns">
            <li v-for="w in state.warnings" :key="w">{{ w }}</li>
          </ul>
          <details v-if="state.imageTranscript" class="fine image-reading">
            <summary>查看图片识别结果</summary>
            <p>{{ state.imageTranscript }}</p>
          </details>
          <small v-if="state.loadingStage === 'feedback'">可重新生成，或关闭窗口修改反馈。</small>
          <small v-else-if="state.fromMaterials">可关闭窗口修改资料后重试。</small>
          <small v-else>可以在设置页检查 base_url / 模型名 / 密钥，或者换成手工计划。</small>
        </div>

        <!-- 先问再生成 -->
        <template v-else-if="state.status === 'questions'">
          <p class="reason">为了让计划更贴合你的实际情况，模型先确认几件事。回答会和档案一起用于生成计划。</p>
          <ul v-if="state.warnings.length" class="warns">
            <li v-for="w in state.warnings" :key="w">{{ w }}</li>
          </ul>
          <div class="questions">
            <section v-for="(q, qi) in state.questions" :key="q.id" class="question">
              <div class="q-head">
                <span class="q-no">{{ qi + 1 }}</span>
                <p>{{ q.question }}</p>
              </div>
              <small v-if="q.why" class="q-why">{{ q.why }}</small>
              <div v-if="q.options.length" class="q-options">
                <button
                  v-for="opt in q.options"
                  :key="opt"
                  type="button"
                  :class="{ on: answers[q.id] === opt }"
                  :aria-pressed="answers[q.id] === opt"
                  @click="answers[q.id] = opt"
                >
                  {{ opt }}
                </button>
              </div>
              <input
                v-model="answers[q.id]"
                type="text"
                class="q-input"
                :placeholder="q.options.length ? '也可以自己写，例如：每周 5 次' : '输入你的回答'"
                :aria-label="q.question"
              />
            </section>
          </div>
          <p class="fine">
            回答完所有问题后才能生成计划；也可以跳过，模型会按档案里的默认频次安排（每周 4–5 个训练日）。
          </p>
        </template>

        <template v-else-if="state.adjustment">
          <p class="reason">{{ state.adjustment.reason }}</p>
          <p class="fine">
            目标周 {{ weekIsoDates[0] }} 至 {{ weekIsoDates[6] }} · 当前版本 v{{ state.adjustment.baseVersion }}
          </p>
          <div v-if="state.adjustment.changes.length" class="days">
            <section v-for="(change, index) in state.adjustment.changes" :key="index" class="feedback-change">
              <b>{{ !change.before ? '新增项目' : !change.after ? '移除项目' : '修改项目' }}</b>
              <div class="feedback-pair">
                <div v-for="(item, side) in [change.before, change.after]" :key="side">
                  <span>{{ side === 0 ? '当前安排' : '调整后' }}</span>
                  <strong>{{ item ? `${item.date} · ${item.exerciseName}` : '—' }}</strong>
                  <small v-if="item">{{ feedbackSpec(item) }}</small>
                  <small v-if="item?.note">{{ item.note }}</small>
                </div>
              </div>
            </section>
          </div>
          <p v-if="state.adjustment.changes.length" class="fine">
            同意后才会启用新版本。已锁定、已完成及未列出的项目会保留，原计划可在版本历史中查看。
          </p>
        </template>

        <!-- 可审核、可修改的草稿 -->
        <template v-else-if="local">
          <div class="draft-bar">
            <span class="micro">草稿 · {{ local.days.length }} 天 / {{ totalItems }} 项</span>
            <button type="button" class="edit-toggle" :aria-pressed="editing" @click="editing = !editing">
              {{ editing ? '完成修改' : '修改计划' }}
            </button>
          </div>
          <p class="reason">{{ local.reason }}</p>
          <details v-if="state.imageTranscript" class="fine image-reading">
            <summary>查看图片识别结果</summary>
            <p>{{ state.imageTranscript }}</p>
          </details>
          <ul v-if="answerSummary.length" class="answers-summary">
            <li v-for="a in answerSummary" :key="a">{{ a }}</li>
          </ul>
          <ul v-if="state.warnings.length" class="warns">
            <li v-for="w in state.warnings" :key="w">{{ w }}</li>
          </ul>

          <div class="days">
            <section v-for="day in local.days" :key="day.date" class="day">
              <div class="day-head">
                <span class="date"
                  >{{ day.date }}<i>{{ weekday(day.date) }}</i></span
                >
                <span class="sum"
                  ><template v-if="!imageImport || minutesOf(day)"
                    >{{ imageImport ? '已注明 ' : '' }}{{ minutesOf(day) }} 分钟 · </template
                  >{{ day.items.length }} 项</span
                >
                <button v-if="editing && !local.dayDate" class="rm" type="button" @click="removeDay(day)">
                  移除这天
                </button>
              </div>
              <div class="item-head">
                <span>动作</span><span>类型</span><span>时长</span><span>组</span><span>次</span><span></span>
              </div>
              <div v-for="(it, i) in day.items" :key="i" class="item">
                <template v-if="editing">
                  <input
                    v-model="it.exerciseName"
                    list="plan-exercise-names"
                    class="name-input"
                    type="text"
                    placeholder="动作名"
                    aria-label="动作名"
                    @change="onNameChange(it)"
                  />
                  <select v-model="it.type" class="type-input" aria-label="动作类型">
                    <option v-for="t in TRAINING_TYPES" :key="t" :value="t">{{ t }}</option>
                  </select>
                  <input
                    v-model.number="it.plannedDuration"
                    class="n"
                    type="number"
                    min="1"
                    :max="imageImport ? undefined : 180"
                    aria-label="时长（分钟）"
                  />
                  <input
                    v-model.number="it.plannedSets"
                    class="n"
                    type="number"
                    min="1"
                    :max="imageImport ? undefined : 20"
                    aria-label="组数"
                  />
                  <input
                    v-model.number="it.plannedReps"
                    class="n"
                    type="number"
                    :min="imageImport ? 1 : 0"
                    :max="imageImport ? undefined : 200"
                    aria-label="次数"
                  />
                  <button class="rm" type="button" @click="removeItem(day, i)">删</button>
                  <div v-if="imageImport" class="image-specs">
                    <label
                      >秒
                      <input
                        v-model.number="it.plannedHoldSeconds"
                        class="n"
                        type="number"
                        min="1"
                        aria-label="单组秒数"
                    /></label>
                    <label
                      >米
                      <input
                        v-model.number="it.plannedDistance"
                        class="n"
                        type="number"
                        min="1"
                        aria-label="距离（米）"
                    /></label>
                    <input
                      v-model="it.note"
                      class="name-input"
                      type="text"
                      placeholder="原文备注"
                      aria-label="原文备注"
                    />
                  </div>
                </template>
                <template v-else>
                  <span class="name">
                    {{ it.exerciseName || '未命名动作' }}
                    <i v-if="it.notInLibrary" class="flag">动作库未收录</i>
                  </span>
                  <span class="type-cell">{{ it.type }}</span>
                  <span class="num-cell">{{ it.plannedDuration ? `${it.plannedDuration} 分钟` : '—' }}</span>
                  <span class="num-cell">{{ it.plannedSets !== undefined ? `${it.plannedSets} 组` : '—' }}</span>
                  <span class="num-cell">{{ it.plannedReps !== undefined ? `${it.plannedReps} 次` : '—' }}</span>
                  <span></span>
                  <small
                    v-if="imageImport && (it.plannedHoldSeconds || it.plannedDistance || it.note)"
                    class="image-specs"
                  >
                    <span v-if="it.plannedHoldSeconds">{{ it.plannedHoldSeconds }} 秒</span>
                    <span v-if="it.plannedDistance">{{ it.plannedDistance }} 米</span>
                    <span v-if="it.note">{{ it.note }}</span>
                  </small>
                </template>
              </div>
              <button v-if="editing" class="add-item" type="button" @click="addItem(day)">+ 加一项</button>
              <p v-if="!day.items.length" class="day-empty">这天已清空，确认后不会写入</p>
            </section>
          </div>

          <div v-if="editing && addableDates.length" class="add-day">
            <span class="add-label">补一个训练日</span>
            <select v-model="addDate" aria-label="选择要添加的训练日">
              <option v-for="d in addableDates" :key="d" :value="d">{{ d }} {{ weekday(d) }}</option>
            </select>
            <button type="button" @click="addDay">添加</button>
          </div>

          <p class="fine">
            <template v-if="imageImport">请对照图片核对动作、数量和日期。可通过「修改计划」修正识别结果。</template>
            <template v-else>模型只负责排课，不构成医疗或训练处方。可通过「修改计划」调整项目。</template>
            <template v-if="local.dayDate">确认后会把这些项目追加到 {{ local.dayDate }}，保留已有安排。</template>
            <template v-else
              >确认后会用这份草稿更新 {{ weekIsoDates[0] }} 至
              {{ weekIsoDates[6] }} 的整周安排，原计划保留在版本历史中。</template
            >
          </p>
          <datalist id="plan-exercise-names">
            <option v-for="n in exerciseNames" :key="n" :value="n" />
          </datalist>
        </template>

        <footer class="dlg-foot">
          <template v-if="state.status === 'questions'">
            <button class="btn ghost" type="button" @click="skipQuestions">跳过提问，直接生成</button>
            <span class="spacer"></span>
            <button class="btn ghost" type="button" @click="close">关闭</button>
            <button class="btn primary" type="button" :disabled="!allAnswered" @click="generateFromAnswers">
              根据回答生成计划
            </button>
          </template>
          <template v-else-if="state.adjustment">
            <button class="btn ghost" type="button" @click="regen">重新生成</button>
            <span class="spacer"></span>
            <button class="btn ghost" type="button" @click="close">暂不调整</button>
            <button
              v-if="state.adjustment.changes.length"
              class="btn primary"
              type="button"
              @click="store.acceptPlanFeedback()"
            >
              同意并启用新计划
            </button>
          </template>
          <template v-else-if="state.status === 'ready'">
            <button class="btn ghost" type="button" @click="regen">{{ imageImport ? '重新识别' : '重新生成' }}</button>
            <button v-if="state.questions.length" class="btn ghost" type="button" @click="reask">重新提问</button>
            <span class="spacer"></span>
            <button class="btn ghost" type="button" @click="close">先不录入</button>
            <button class="btn primary" type="button" :disabled="!totalItems" @click="confirm">确认并录入计划</button>
          </template>
          <template v-else-if="state.status === 'error'">
            <button class="btn ghost" type="button" @click="retry">重试</button>
            <span class="spacer"></span>
            <button class="btn ghost" type="button" @click="close">关闭</button>
          </template>
          <template v-else>
            <span class="spacer"></span>
            <button class="btn ghost" type="button" @click="close">关闭</button>
          </template>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useAppStore } from '@/stores/app'
import { TRAINING_TYPES, usingDefault } from '@/services/llm'
import type { PlanDraft, PlanDraftDay, PlanDraftItem } from '@/services/llm'
import type { FeedbackFields } from '@/services/planFeedback'
import { activeExercises, findExercise } from '@/services/exercises'
import { weekDates, weekStart } from '@/services/weekRules'
import { toISODate } from '@/utils/time'
import { useModalA11y } from '@/composables/useModalA11y'

const store = useAppStore()
const state = computed(() => store.planDraftState)
const open = computed(() => state.value.status !== 'idle')
const panelRef = ref<HTMLElement | null>(null)
useModalA11y({ open, panel: panelRef, onClose: () => close() })

/** 本地副本：用户改完再确认，取消不污染 store */
const local = ref<PlanDraft | null>(null)
const imageImport = computed(() => local.value?.source === 'image')
const editing = ref(false)
const answers = ref<Record<string, string>>({})

const exerciseNames = activeExercises().map(e => e.name)
const weekIsoDates = computed(() => state.value.weekDates ?? weekDates(weekStart(new Date())).map(toISODate))
const addDate = ref('')
const addableDates = computed(() =>
  local.value?.dayDate ? [] : weekIsoDates.value.filter(d => !local.value?.days.some(x => x.date === d))
)
watch(
  addableDates,
  dates => {
    if (!dates.includes(addDate.value)) addDate.value = dates[0] ?? ''
  },
  { immediate: true }
)

watch(
  () => state.value.draft,
  d => {
    local.value = d ? JSON.parse(JSON.stringify(d)) : null
    editing.value = false
  },
  { immediate: true }
)

watch(
  [() => state.value.status, () => state.value.questions],
  ([status]) => {
    if (status !== 'questions') return
    const next: Record<string, string> = {}
    for (const q of state.value.questions) next[q.id] = state.value.answers[q.id] ?? ''
    answers.value = next
  },
  { immediate: true }
)

const modelLabel = computed(() => {
  if (usingDefault(store.llmConfig)) {
    return store.llmDefault.model ? `${store.llmDefault.model}（服务端默认）` : '未配置模型'
  }
  return store.llmConfig.model || '未配置模型'
})

const title = computed(() => {
  if (state.value.status === 'loading') {
    if (state.value.loadingStage === 'image') return '正在识别图片…'
    if (state.value.loadingStage === 'feedback') return '正在生成调整建议…'
    return state.value.loadingStage === 'questions' ? '正在准备问题…' : '正在生成计划…'
  }
  if (state.value.status === 'error') return '这次没生成成功'
  if (state.value.status === 'questions') return '先确认几件事'
  if (state.value.adjustment) return state.value.adjustment.changes.length ? '审核计划调整' : '当前计划无需调整'
  return '这份计划要录入吗？'
})

const totalItems = computed(
  () =>
    local.value?.days.reduce(
      (n, d) =>
        n + d.items.filter(i => i.exerciseName.trim() && (imageImport.value || Number(i.plannedDuration) > 0)).length,
      0
    ) ?? 0
)
const allAnswered = computed(
  () =>
    state.value.questions.length > 0 && state.value.questions.every(q => (answers.value[q.id] ?? '').trim().length > 0)
)
const answerSummary = computed(() =>
  state.value.questions
    .map(q => ({ q: q.question, a: state.value.answers[q.id]?.trim() ?? '' }))
    .filter(x => x.a)
    .map(x => `${x.q}：${x.a}`)
)

const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六']
function weekday(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return `周${WEEKDAY[new Date(y, (m ?? 1) - 1, d ?? 1).getDay()] ?? '?'}`
}
function minutesOf(day: PlanDraftDay): number {
  return day.items.reduce((n, i) => n + (Number(i.plannedDuration) || 0), 0)
}

function feedbackSpec(item: FeedbackFields): string {
  return [
    item.type,
    item.plannedDuration && `${item.plannedDuration} 分钟`,
    item.plannedSets && `${item.plannedSets} 组`,
    item.plannedReps && `每组 ${item.plannedReps} 次`,
    item.plannedHoldSeconds && `每组 ${item.plannedHoldSeconds} 秒`,
    item.plannedDistance && `${item.plannedDistance} 米`,
    item.plannedTargetMinutes &&
      item.plannedTargetMinutes !== item.plannedDuration &&
      `目标 ${item.plannedTargetMinutes} 分钟`
  ]
    .filter(Boolean)
    .join(' · ')
}

function blankItem(): PlanDraftItem {
  if (imageImport.value) return { exerciseName: '', type: '其他', notInLibrary: true }
  return {
    exerciseName: '',
    type: '其他',
    plannedDuration: 20,
    plannedSets: 1,
    plannedReps: 10,
    notInLibrary: true
  }
}

function onNameChange(item: PlanDraftItem) {
  const hit = findExercise(item.exerciseName.trim())
  item.notInLibrary = !hit
  if (hit) item.type = hit.type
}

function addItem(day: PlanDraftDay) {
  day.items.push(blankItem())
  editing.value = true
}

function addDay() {
  if (!local.value || !addDate.value) return
  if (local.value.days.some(d => d.date === addDate.value)) return
  local.value.days.push({ date: addDate.value, items: [blankItem()] })
  local.value.days.sort((a, b) => a.date.localeCompare(b.date))
  editing.value = true
}

function removeItem(day: PlanDraftDay, index: number) {
  day.items.splice(index, 1)
}

function removeDay(day: PlanDraftDay) {
  if (!local.value) return
  local.value.days = local.value.days.filter(d => d !== day)
}

function generateFromAnswers() {
  if (!allAnswered.value) return
  void store.generatePlanDraft(new Date(), { ...answers.value })
}

function skipQuestions() {
  void store.generatePlanDraft(new Date(), {})
}

function reask() {
  void store.generatePlanQuestions()
}

function regen() {
  void store.retryPlanDraft()
}

function retry() {
  if (state.value.loadingStage === 'questions') void store.generatePlanQuestions()
  else void store.retryPlanDraft()
}

function close() {
  store.resetPlanDraft()
}

function cleanItem(item: PlanDraftItem): PlanDraftItem | null {
  const exerciseName = item.exerciseName.trim()
  if (!exerciseName) return null
  if (imageImport.value) {
    const positive = (value: number | undefined) =>
      value && Number.isSafeInteger(value) && value > 0 ? value : undefined
    return {
      ...item,
      exerciseName,
      plannedDuration: positive(item.plannedDuration),
      plannedSets: positive(item.plannedSets),
      plannedReps: positive(item.plannedReps),
      plannedHoldSeconds: positive(item.plannedHoldSeconds),
      plannedDistance: positive(item.plannedDistance),
      note: item.note?.trim() || undefined
    }
  }
  const duration = Number(item.plannedDuration)
  if (!Number.isFinite(duration) || duration <= 0) return null
  const sets = item.plannedSets === undefined ? undefined : Number(item.plannedSets)
  const reps = item.plannedReps === undefined ? undefined : Number(item.plannedReps)
  return {
    ...item,
    exerciseName,
    plannedDuration: Math.min(180, Math.max(1, Math.round(duration))),
    plannedSets: sets !== undefined && Number.isFinite(sets) ? Math.min(20, Math.max(1, Math.round(sets))) : undefined,
    plannedReps: reps !== undefined && Number.isFinite(reps) ? Math.min(200, Math.max(0, Math.round(reps))) : undefined
  }
}

function confirm() {
  if (!local.value || !totalItems.value) return
  const cleaned: PlanDraft = {
    ...local.value,
    days: local.value.days
      .map(d => ({
        ...d,
        items: d.items.map(cleanItem).filter((i): i is PlanDraftItem => i !== null)
      }))
      .filter(d => d.items.length)
  }
  store.acceptPlanDraft(cleaned, new Date(`${weekIsoDates.value[0]}T00:00:00`))
}
</script>

<style scoped>
.scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal-backdrop);
  background: rgba(17, 22, 26, 0.46);
  backdrop-filter: blur(3px);
  display: grid;
  place-items: center;
  padding: 24px;
}
.dlg {
  width: min(840px, 100%);
  max-height: min(90vh, 950px);
  display: flex;
  flex-direction: column;
  background: var(--color-card);
  border-radius: var(--radius-xl);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-modal);
  overflow: hidden;
}
.dlg-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 22px 14px;
  border-bottom: 1px solid var(--color-divider);
}
.dlg-head h2 {
  font-size: 22px;
  margin: 6px 0 0;
  letter-spacing: var(--tracking-tight);
}
.x {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  font-size: 14px;
  flex: none;
}
.x:hover {
  background: var(--color-neutral-soft);
  color: var(--color-ink);
}

.state {
  padding: 34px 22px;
  text-align: center;
}
.state p {
  font-size: 14px;
  color: var(--color-ink);
  margin: 0 0 8px;
}
.state small {
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.7;
  display: block;
}
.state.err p {
  color: var(--color-danger);
}
.spin {
  display: inline-block;
  width: 22px;
  height: 22px;
  margin-bottom: 14px;
  border-radius: 50%;
  border: 2px solid var(--pole-movement-soft);
  border-top-color: var(--pole-movement);
  animation: spin 900ms linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.reason {
  font-size: 14px;
  line-height: 1.7;
  color: var(--color-text-secondary);
  margin: 14px 22px 0;
}
.warns {
  margin: 10px 22px 0;
  padding-left: 18px;
  font-size: 12px;
  color: var(--color-caution);
  line-height: 1.7;
}
.answers-summary {
  list-style: none;
  margin: 10px 22px 0;
  padding: 0;
  display: grid;
  gap: 5px;
}
.answers-summary li {
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text-secondary);
  padding: 6px 9px;
  border-radius: var(--radius-base);
  background: var(--color-neutral-soft);
}
.draft-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 22px 0;
}
.edit-toggle {
  padding: 6px 11px;
  border-radius: var(--radius-base);
  font-size: 12px;
  font-weight: 600;
  color: var(--pole-movement-strong);
  background: var(--pole-movement-soft);
  box-shadow: inset 0 0 0 1px var(--pole-movement-line);
}
.edit-toggle:hover {
  background: var(--pole-movement-line);
}

.questions {
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  padding: 8px 22px 4px;
  display: grid;
  gap: 12px;
}
.question {
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
  box-shadow: inset 0 0 0 1px var(--color-border);
}
.q-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.q-no {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  flex: none;
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 700;
  color: var(--pole-movement-strong);
  background: var(--pole-movement-soft);
}
.q-head p {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-ink);
  line-height: 1.6;
}
.q-why {
  display: block;
  margin: 4px 0 0 28px;
  font-size: 11px;
  color: var(--color-text-muted);
  line-height: 1.6;
}
.q-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 9px 0 0 28px;
}
.q-options button {
  padding: 6px 10px;
  border-radius: var(--radius-base);
  font-size: 12px;
  color: var(--color-text-secondary);
  background: var(--color-card);
  box-shadow: inset 0 0 0 1px var(--color-border);
}
.q-options button.on {
  color: var(--pole-movement-strong);
  background: var(--pole-movement-soft);
  box-shadow: inset 0 0 0 1px var(--pole-movement-line);
  font-weight: 600;
}
.q-input {
  width: calc(100% - 28px);
  margin: 8px 0 0 28px;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-base);
  font-size: 13px;
  font-family: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
}

.days {
  overflow-y: auto;
  padding: 8px 22px 4px;
  flex: 1;
  min-height: 0;
}
.day {
  padding: 12px 0;
  border-top: 1px solid var(--color-divider);
}
.day:first-child {
  border-top: 0;
}
.feedback-change {
  padding: 12px 0;
  border-top: 1px solid var(--color-divider);
  font-size: 13px;
}
.feedback-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 8px;
}
.feedback-pair > div {
  display: grid;
  align-content: start;
  gap: 4px;
  background: var(--color-neutral-soft);
  border-radius: var(--radius-base);
  padding: 8px;
  overflow-wrap: anywhere;
}
.feedback-pair span,
.feedback-pair small {
  font-size: 12px;
  color: var(--color-text-secondary);
}
.day-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
}
.date {
  font-family: var(--font-num);
  font-size: 13px;
  font-weight: 600;
  color: var(--color-ink);
  letter-spacing: var(--tracking-normal);
}
.date i {
  font-style: normal;
  font-size: 11px;
  color: var(--color-text-muted);
  margin-left: 6px;
}
.sum {
  font-size: 12px;
  color: var(--color-text-muted);
  margin-left: auto;
}
.item,
.item-head {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) 92px 66px 52px 52px 32px;
  gap: 8px;
  align-items: center;
  justify-content: start;
  padding: 5px 0;
}
.item-head {
  padding-bottom: 2px;
}
.item-head span {
  font-size: 11px;
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
  color: var(--color-text-muted);
}
.item-head span:not(:first-child) {
  text-align: center;
}
.name {
  font-size: 13px;
  color: var(--color-ink);
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.name .flag {
  font-style: normal;
  font-size: 11px;
  color: var(--color-caution);
  background: var(--color-caution-soft);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
.type-cell {
  font-size: 12px;
  color: var(--color-text-secondary);
  white-space: nowrap;
}
.num-cell {
  font-family: var(--font-num);
  font-size: 12px;
  color: var(--color-text-secondary);
  white-space: nowrap;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.image-specs {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  color: var(--color-text-secondary);
  font-size: 12px;
}
.image-specs label {
  display: flex;
  align-items: center;
  gap: 4px;
}
.image-specs .n {
  width: 66px;
}
.image-specs .name-input {
  flex: 1 1 160px;
}
.n {
  width: 100%;
  padding: 6px 4px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-base);
  text-align: center;
  font-size: 13px;
  font-family: var(--font-num);
  color: var(--color-ink);
  background: var(--surface-field);
}
.name-input,
.type-input {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-base);
  font-size: 13px;
  font-family: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
  min-width: 0;
}
.rm {
  font-size: 11px;
  color: var(--color-text-muted);
  padding: 4px 6px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
.rm:hover {
  color: var(--color-danger);
  background: var(--color-danger-soft);
}
.add-item {
  margin-top: 5px;
  padding: 5px 9px;
  border-radius: var(--radius-base);
  font-size: 11px;
  font-weight: 600;
  color: var(--pole-movement-strong);
  background: var(--pole-movement-soft);
}
.add-day {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 4px 22px 0;
  padding: 9px 11px;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
}
.add-label {
  font-size: 12px;
  color: var(--color-text-secondary);
}
.add-day select {
  padding: 6px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-base);
  font-size: 12px;
  font-family: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
}
.add-day button {
  padding: 6px 10px;
  border-radius: var(--radius-base);
  font-size: 12px;
  font-weight: 600;
  color: var(--pole-movement-strong);
  background: var(--pole-movement-soft);
}
button:focus-visible,
input:focus-visible,
textarea:focus-visible {
  outline-color: var(--pole-movement);
}
.day-empty {
  font-size: 12px;
  color: var(--color-text-muted);
  margin: 2px 0 6px;
}
.fine {
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.7;
  margin: 10px 22px 14px;
}
.image-reading summary {
  cursor: pointer;
  color: var(--color-text-secondary);
}
.image-reading p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 12rem;
  overflow: auto;
  margin: 6px 0 0;
}

.dlg-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 22px;
  border-top: 1px solid var(--color-divider);
  background: var(--color-neutral-soft);
  flex-wrap: wrap;
}
.spacer {
  flex: 1;
}
.btn {
  min-height: 42px;
  padding: 0 18px;
  border-radius: var(--radius-md);
  font-size: 14px;
  font-weight: 600;
}
.btn.ghost {
  color: var(--color-ink);
  border: 1px solid var(--color-border);
  background: var(--color-card);
}
.btn.primary {
  background: var(--color-ink);
  color: var(--color-card);
}
.btn.primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

@media (max-width: 720px) {
  .scrim {
    padding: 0;
  }
  .dlg {
    width: 100%;
    max-height: 94vh;
    border-radius: var(--radius-xl) var(--radius-xl) 0 0;
    align-self: end;
  }
  .dlg-head {
    padding: 16px 16px 12px;
  }
  .reason {
    margin: 12px 16px 0;
  }
  .warns {
    margin: 8px 16px 0;
  }
  .answers-summary {
    margin: 8px 16px 0;
  }
  .draft-bar {
    padding: 12px 16px 0;
  }
  .questions {
    padding: 8px 16px 4px;
  }
  .q-input {
    width: calc(100% - 28px);
  }
  .days {
    padding: 6px 16px 4px;
  }
  .item-head {
    display: none;
  }
  .item {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 8px 0;
  }
  .image-specs {
    flex: 1 1 100%;
  }
  .name-input,
  .name {
    flex: 1 1 100%;
  }
  .type-input,
  .type-cell {
    flex: 1 1 110px;
  }
  .n {
    width: 64px;
    flex: none;
  }
  .rm {
    margin-left: auto;
  }
  .add-day {
    margin: 4px 16px 0;
  }
  .fine {
    margin: 10px 16px 12px;
  }
  .dlg-foot {
    padding: 12px 16px;
  }
  .dlg-foot .btn {
    flex: 1 1 auto;
    padding: 0 12px;
  }
}
</style>
