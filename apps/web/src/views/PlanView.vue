<template>
  <div class="page-wrap" :class="{ 'cycle-view': view === 'cycle' }">
    <PageHeader pole="movement" seal="练" title="训练计划" class="plan-header animate-slide-in-up">
      <template #actions>
        <div class="tabs" role="tablist">
          <button
            role="tab"
            :aria-selected="view === 'week'"
            :class="{ active: view === 'week' }"
            @click="view = 'week'"
          >
            本周
          </button>
          <button
            role="tab"
            :aria-selected="view === 'cycle'"
            :class="{ active: view === 'cycle' }"
            @click="view = 'cycle'"
          >
            四周周期
          </button>
        </div>
      </template>
    </PageHeader>

    <p v-if="showProfilePrompt && !store.hasProfile" class="gate-note" role="status">
      请先填写并保存个人档案。 <RouterLink to="/onboarding">填写档案</RouterLink>
    </p>
    <p v-if="notice.gateNote" class="gate-note" role="status">{{ notice.gateNote }}</p>
    <ul v-if="notice.conflicts.length" class="conflicts" role="status">
      <li v-for="c in notice.conflicts" :key="c">{{ c }}</li>
    </ul>

    <BaseCard v-if="suggestions.length" class="pending animate-slide-in-up">
      <div class="pending-head">
        <div>
          <h3>待确认调整 · {{ suggestions.length }} 条</h3>
        </div>
      </div>
      <ul class="pending-list">
        <li v-for="s in suggestions" :key="s.key" class="pending-row">
          <div class="pending-copy">
            <span class="source" :class="s.source">{{
              s.source === 'time-conflict' ? '时间冲突' : s.source === 'analysis' ? '动作分析' : '反馈调整'
            }}</span>
            <strong>{{ s.title }}</strong>
            <p v-if="!s.safetyOnly && !s.needsPlan && !s.blockedReason" class="pending-move">
              {{ s.from }}<ArrowRight :size="13" />{{ s.to }}
            </p>
            <small v-if="s.fromDetail || s.toDetail">{{ s.fromDetail }} → {{ s.toDetail }}</small>
            <small v-if="evidenceText(s)" class="pending-evidence">{{ evidenceText(s) }}</small>
            <small>{{ s.reason }}</small>
          </div>
          <div class="pending-actions">
            <BaseButton v-if="s.needsPlan" size="sm" @click="generatePlanForSuggestion(s)">
              {{ s.needsPlan === 'next-week' ? '生成下周计划' : '生成本周计划' }}
            </BaseButton>
            <BaseButton v-else-if="!s.safetyOnly" size="sm" @click="acceptSuggestion(s)">接受调整</BaseButton>
            <BaseButton v-if="s.safetyOnly && s.itemId" variant="secondary" size="sm" @click="focusSuggestionTarget(s)"
              >查看目标</BaseButton
            >
            <BaseButton variant="ghost" size="sm" @click="dismissSuggestion(s)">
              {{ s.safetyOnly || s.blockedReason ? '知道了' : s.needsPlan ? '暂不生成' : '暂不调整' }}
            </BaseButton>
          </div>
        </li>
      </ul>
    </BaseCard>
    <div v-if="view === 'week'" class="layout">
      <div class="plan-sidebar">
        <BaseCard class="calendar animate-slide-in-up">
          <div class="month">
            <button aria-label="上一月" @click="shiftMonth(-1)"><ChevronLeft :size="18" /></button>
            <strong>{{ monthLabel }}</strong>
            <button aria-label="下一月" :disabled="!canForward" @click="shiftMonth(1)">
              <ChevronRight :size="18" />
            </button>
          </div>
          <div class="weekdays">
            <span v-for="d in weekdays" :key="d">{{ d }}</span>
          </div>
          <div class="calendar-grid">
            <template v-for="(day, i) in cells" :key="i">
              <span v-if="day === null" class="blank"></span>
              <button
                v-else
                :class="{ today: isToday(day), selected: isSelected(day), planned: hasPlan(day), rest: !hasPlan(day) }"
                @click="select(day)"
              >
                <span>{{ day }}</span><i v-if="hasPlan(day)"></i>
              </button>
            </template>
          </div>
          <div class="legend">
            <span><i class="dot plan"></i>计划训练</span>
            <span><i class="dot rest-dot"></i>休息日</span>
          </div>
        </BaseCard>
      </div>

      <div class="plan-main">
        <BaseCard :key="selected" class="detail animate-slide-in-up">
          <div class="detail-head">
            <div>
              <span class="eyebrow">{{ eyebrow }}</span>
              <h2>{{ selectedDateLabel }}</h2>
            </div>
            <StatusBadge :variant="planForSelected.length ? (isPast ? 'neutral' : 'info') : 'neutral'">
              {{ planForSelected.length ? (isPast ? '已过去' : '待完成') : '休息日' }}
            </StatusBadge>
          </div>

          <div class="detail-hero">
            <div class="detail-icon"><Dumbbell :size="16" /></div>
            <h3>{{ planForSelected.length ? planTitle : '未安排训练' }}</h3>
          </div>

          <div
            v-for="item in planForSelected"
            :key="item.id"
            class="plan-item"
            :class="item.completed ? `done done-${store.planCompletionStyle}` : ''"
          >
            <div class="item-icon"><component :is="iconFor(item.type)" :size="17" /></div>
            <div class="item-info">
              <strong>{{ item.exerciseName }}</strong>
              <small>{{ item.note }}<span v-if="item.completed" class="visually-hidden"> · 已完成</span></small>
            </div>
            <span class="spec"
              >{{ planSpec(item)
              }}<template v-if="plan?.source !== 'image' && item.plannedDuration !== undefined">
                · {{ item.plannedDuration }} min</template
              ></span
            >
            <div class="item-actions">
              <button
                class="mini follow"
                type="button"
                :disabled="item.completed"
                :title="item.completed ? '这一项已完成；如需重练请到跟练页选择动作' : '只跟练这一个动作'"
                @click="startItem(item)"
              >
                跟练
              </button>
              <button class="mini" :aria-pressed="item.completed" :disabled="!plan" @click="toggleComplete(item)">
                {{ item.completed ? '撤销完成' : '标记完成' }}
              </button>
            </div>
          </div>

          <p v-if="!planForSelected.length" class="rest-note">
            <Moon :size="16" aria-hidden="true" />
            <RouterLink class="rest-cross" to="/meals"
              >记录饮食 <ArrowRight :size="12" aria-hidden="true"
            /></RouterLink>
          </p>

          <div v-if="replaceTargets.length" class="replace">
            <span class="replace-label">替换动作</span>
            <div v-for="row in replaceTargets" :key="row.item.id" class="replace-row">
              <strong>{{ row.item.exerciseName }}</strong>
              <button v-for="alt in row.alts" :key="alt.id" class="alt" @click="applyReplace(row.item, alt)">
                {{ alt.name }}<small>{{ alt.reason }}</small>
              </button>
            </div>
          </div>
          <p v-else-if="planForSelected.length" class="replace-none">暂无符合条件的替换动作</p>

          <div class="detail-actions">
            <BaseButton v-if="hasPendingItems" :icon="Play" title="按顺序跟练所选日期的未完成项目" @click="start"
              >开始跟练</BaseButton
            >
            <!-- 没有待练项时不摆一个点不动的灰按钮：直接给"去挑个自由动作" -->
            <RouterLink v-else class="free-action" to="/execution">
              <Play :size="13" aria-hidden="true" />挑个自由动作
            </RouterLink>
          </div>
        </BaseCard>

        <BaseCard class="plan-feedback">
          <h2 id="plan-feedback-title">训练反馈</h2>
          <form aria-labelledby="plan-feedback-title" @submit.prevent="submitPlanFeedback">
            <p v-if="plan">调整 {{ plan.weekStartDate }} 至 {{ plan.weekEndDate }} 的计划</p>
            <p v-else>所选周需要先有一份计划。</p>
            <label>
              <span>想调整什么？</span>
              <textarea
                v-model="store.planFeedbackText"
                rows="3"
                maxlength="1000"
                placeholder="例如：周四没时间，把轻松跑移到周五，时长缩短到 20 分钟。"
                required
              />
            </label>
            <p>反馈、所选周计划和相关档案条件会发送给当前模型。确认草稿后才会更新计划。</p>
            <p v-if="!store.planLlmReady">请先在 <RouterLink to="/settings">设置</RouterLink> 中启用可用模型。</p>
            <BaseButton
              type="submit"
              size="sm"
              :disabled="!plan || !store.planLlmReady || !store.planFeedbackText.trim()"
            >
              根据反馈调整计划
            </BaseButton>
          </form>
        </BaseCard>
      </div>
    </div>

    <div v-else class="cycle">
      <BaseCard
        v-for="phase in cyclePhases"
        :key="phase.name"
        class="phase animate-slide-in-up"
        :class="{ current: phase.current }"
      >
        <span class="phase-tag">{{ phase.current ? '当前' : phase.past ? '已过' : '计划中' }}</span>
        <h3>{{ phase.name }}</h3>
        <p>{{ phase.note }}</p>
        <div class="load-bar"><i :style="{ width: phase.load === null ? '0' : phase.load + '%' }"></i></div>
        <small
          >{{ phase.load === null ? '负荷未记录（缺 RPE 或本周没有训练）' : `相对四周峰值负荷 ${phase.load}%` }} ·
          {{ phase.weeks }}</small
        >
      </BaseCard>
      <p v-if="!cycleStart" class="cycle-note">在档案中设置周期开始日期后可查看各周负荷。</p>
    </div>

    <section ref="manualSection" class="manual-block" aria-label="手工录入计划">
      <div v-if="!manualOpen" class="manual-entry">
        <div class="manual-entry-copy">
          <strong>自己安排这一周</strong>
          <small>让模型先问几个问题再排，或者直接手动加项目；两种方式都会生成新版本。</small>
        </div>
        <div class="manual-entry-actions">
          <BaseButton
            variant="secondary"
            :disabled="!store.planLlmReady"
            :title="
              store.planLlmReady ? '先由模型询问关键信息，再生成可修改的计划' : '未配置可用模型，请先到设置页填写'
            "
            @click="openModelPlan"
            >用模型规划</BaseButton
          >
          <BaseButton :icon="Plus" variant="secondary" @click="manualOpen = true">手工录入</BaseButton>
        </div>
      </div>
      <div v-else class="manual animate-scale-in">
        <div class="tabs manual-mode" role="group" aria-label="录入方式">
          <button
            type="button"
            :class="{ active: manualMode === 'single' }"
            :aria-pressed="manualMode === 'single'"
            @click="manualMode = 'single'"
          >
            逐项填写
          </button>
          <button
            type="button"
            :class="{ active: manualMode === 'materials' }"
            :aria-pressed="manualMode === 'materials'"
            @click="manualMode = 'materials'"
          >
            文本或图片
          </button>
        </div>
        <form v-if="manualMode === 'single'" class="manual-form" @submit.prevent="saveManual">
          <label><span>日期</span><input v-model="manual.date" type="date" required /></label>
          <label
            ><span>名称</span
            ><input v-model="manual.name" type="text" maxlength="30" placeholder="例如：球场往返跑" required
          /></label>
          <label
            ><span>时长（分钟）</span><input v-model.number="manual.minutes" type="number" min="1" max="240" required
          /></label>
          <span class="manual-tip">手工录入的项目标注为“不参与自动推荐”，保存会生成新版本。</span>
          <div class="manual-actions">
            <BaseButton size="sm" :icon="Plus" type="submit">保存为新版本</BaseButton>
            <BaseButton variant="ghost" size="sm" type="button" @click="manualOpen = false">取消</BaseButton>
          </div>
          <p v-if="manualError" class="manual-error" role="alert">{{ manualError }}</p>
        </form>
        <form v-else class="manual-form" @submit.prevent="generateFromMaterials" @paste="pastePlanImage">
          <div class="manual-target">
            <div class="tabs" role="group" aria-label="录入范围">
              <button
                type="button"
                :class="{ active: materialScope === 'day' }"
                :aria-pressed="materialScope === 'day'"
                @click="materialScope = 'day'"
              >
                按天
              </button>
              <button
                type="button"
                :class="{ active: materialScope === 'week' }"
                :aria-pressed="materialScope === 'week'"
                @click="materialScope = 'week'"
              >
                按周
              </button>
            </div>
            <label>
              <span>{{ materialScope === 'day' ? '训练日期' : '目标周（选择周内任一天）' }}</span>
              <input v-model="materialDate" type="date" required />
            </label>
            <p v-if="materialTarget" class="manual-tip" role="status">
              {{
                materialScope === 'day'
                  ? `追加到 ${materialDate}。`
                  : `目标周为 ${materialWeek[0]} 至 ${materialWeek[6]}（周一至周日）。`
              }}
            </p>
          </div>
          <label>
            <span>{{ planImage ? '补充训练日期（可选）' : '训练安排或要求' }}</span>
            <textarea v-model="materialText" rows="4" maxlength="2000" :placeholder="materialPlaceholder" />
          </label>
          <label>
            <span>训练表截图或照片（可选，也可粘贴）</span>
            <input type="file" accept="image/*" @change="choosePlanImage" />
          </label>
          <p v-if="imageLoading" class="manual-tip" role="status">正在读取图片…</p>
          <div v-if="planImage || imageLoading || imageError" class="manual-preview">
            <img v-if="planImage" :src="planImage" alt="待用于生成计划的图片" />
            <BaseButton variant="secondary" size="sm" type="button" @click="clearPlanImage">移除图片</BaseButton>
          </div>
          <p v-if="imageError" class="manual-error" role="alert">{{ imageError }}</p>
          <p v-if="planImage" class="manual-tip">
            图片按原文导入。未标日期的项目会放在
            {{ materialTarget ? materialDate : '所选日期' }}。提交时会发送图片和日期补充给当前模型。
          </p>
          <p v-else class="manual-tip">
            点击生成会把填写的文本及已有档案发送给当前模型。导入图片需要模型支持图片输入。
          </p>
          <p v-if="!store.planLlmReady" class="manual-tip">
            请先在 <RouterLink to="/settings">设置</RouterLink> 中启用可用模型。
          </p>
          <div class="manual-actions">
            <BaseButton
              size="sm"
              type="submit"
              :disabled="
                !materialTarget ||
                !store.planLlmReady ||
                imageLoading ||
                !!imageError ||
                (!materialText.trim() && !planImage)
              "
              >{{ planImage ? '识别并导入草稿' : '生成计划草稿' }}</BaseButton
            >
            <BaseButton variant="ghost" size="sm" type="button" @click="manualOpen = false">取消</BaseButton>
          </div>
        </form>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import {
  Plus,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  Play,
  ArrowRight,
  Moon,
  Flame,
  Wind,
  PersonStanding,
  StretchHorizontal,
  Activity
} from 'lucide-vue-next'
import BaseCard from '@/components/common/BaseCard.vue'
import BaseButton from '@/components/common/BaseButton.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import StatusBadge from '@/components/common/StatusBadge.vue'
import { useAppStore } from '@/stores/app'
import type { AlternativeExercise, PlanItem, TrainingType } from '@/types/domain'
import { monthCells, shortDate, toISODate } from '@/utils/time'
import { prepareModelImage } from '@/utils/modelImage'
import { buildDayPlan, alternativesFor } from '@/services/planRules'
import { buildAdjustmentSuggestions } from '@/services/adjustmentRules'
import type { AdjustmentSuggestion } from '@/services/adjustmentRules'
import { findExercise } from '@/services/exercises'
import { demoExercises } from '@/services/demoCameraService'
import { weekDates, weekStart, buildWeeklyReport } from '@/services/weekRules'

const router = useRouter()
const store = useAppStore()

const now = new Date()
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const view = ref<'week' | 'cycle'>('week')
const cursor = ref({ year: now.getFullYear(), month: now.getMonth() })
const selected = ref(toISODate(now))
const manualOpen = ref(false)
/** 手工录入排在页面底部；展开时把视线带过去，避免点了没反应 */
const manualSection = ref<HTMLElement | null>(null)
watch(manualOpen, open => {
  if (!open) return
  void nextTick(() => manualSection.value?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
})
const manual = ref({ date: toISODate(now), name: '', minutes: 20 })
const manualError = ref('')
const showProfilePrompt = ref(false)
const manualMode = ref<'single' | 'materials'>('single')
const materialScope = ref<'day' | 'week'>('week')
const materialDate = ref(selected.value)
const materialText = ref('')
const planImage = ref('')
const imageLoading = ref(false)
const imageError = ref('')
let imageReadId = 0

const icons: Partial<Record<TrainingType, typeof Wind>> = {
  动态热身: Wind,
  坐站训练: PersonStanding,
  站姿弯举: Flame,
  舒缓整理: StretchHorizontal,
  跑步: Activity,
  其他: Dumbbell
}

const selectedDate = computed(() => new Date(`${selected.value}T00:00:00`))
const materialTarget = computed(() => {
  const date = new Date(`${materialDate.value}T00:00:00`)
  return /^\d{4}-\d{2}-\d{2}$/.test(materialDate.value) && toISODate(date) === materialDate.value ? date : null
})
const materialWeek = computed(() =>
  materialTarget.value ? weekDates(weekStart(materialTarget.value)).map(toISODate) : []
)
const materialPlaceholder = computed(() => {
  if (planImage.value)
    return materialScope.value === 'day' ? '例如：图片标注的是周三。' : '例如：第一段是周三，第二段是周五。'
  return materialScope.value === 'day'
    ? '例如：轻松跑 20 分钟，再做 3 组弹力带弯举。'
    : '例如：周一跑步 20 分钟，周三练弹力带弯举 3 组，每组 12 次。'
})
const plan = computed(() => store.weekPlan(selectedDate.value))
const nextPlan = computed(() => {
  const d = new Date(`${selected.value}T00:00:00`)
  d.setDate(d.getDate() + 7)
  return store.weekPlan(d)
})
/** 反馈建议只属于“当前周”；翻看历史周时只保留选中周自己的时间冲突建议 */
const viewingCurrentWeek = computed(() => toISODate(weekStart(selectedDate.value)) === toISODate(weekStart(new Date())))
/** 时间冲突 + 反馈调整；已处理证据会被过滤掉 */
const suggestions = computed<AdjustmentSuggestion[]>(() => {
  const all = buildAdjustmentSuggestions({
    plan: plan.value,
    nextPlan: nextPlan.value,
    profile: store.userProfile,
    selectedDate: selected.value,
    resolutions: store.adjustmentResolutions,
    sessions: store.sessions,
    analyses: store.analyses,
    now: new Date()
  })
  return viewingCurrentWeek.value ? all : all.filter(s => s.source === 'time-conflict')
})
const notice = computed(() => store.dayPlanNotice(selectedDate.value))

/** 已存的周计划优先（含锁定与完成状态）；该周还没有计划时只做实时预览，不落盘 */
function itemsOn(d: Date): PlanItem[] {
  const p = store.weekPlan(d)
  if (p) return p.items.filter(i => i.date === toISODate(d))
  return buildDayPlan(d, store.userProfile).items
}

const cells = computed(() => monthCells(cursor.value.year, cursor.value.month))
const monthLabel = computed(() => `${cursor.value.year} 年 ${cursor.value.month + 1} 月`)
const dateOf = (day: number) => new Date(cursor.value.year, cursor.value.month, day)
const isoOf = (day: number) => toISODate(dateOf(day))
const hasPlan = (day: number) => itemsOn(dateOf(day)).length > 0
const isToday = (day: number) => isoOf(day) === toISODate(now)
const isSelected = (day: number) => isoOf(day) === selected.value
const canForward = computed(() => {
  const next = new Date(cursor.value.year, cursor.value.month + 1, 1)
  return next <= new Date(now.getFullYear(), now.getMonth() + 3, 1)
})

const planForSelected = computed(() => itemsOn(selectedDate.value))
const selectedDateLabel = computed(() =>
  isTodayValue(selected.value) ? '今天的训练' : `${shortDate(selectedDate.value)} 的训练`
)
const eyebrow = computed(() => shortDate(selectedDate.value))
const isPast = computed(() => selected.value < toISODate(now))
const planTitle = computed(() =>
  planForSelected.value.some(i => i.type === '坐站训练') ? '无器械基础体能' : '今日安排'
)
const hasPendingItems = computed(() => planForSelected.value.some(item => !item.completed))

/** 计划条目的组数/次数/保持/目标分钟；旧计划缺字段时回退动作库与 demo 默认 */
function planSpec(item: PlanItem): string {
  if (plan.value?.source === 'image') {
    return [
      item.plannedSets && `${item.plannedSets} 组`,
      item.plannedReps && `${item.plannedReps} 次`,
      item.plannedHoldSeconds && `${item.plannedHoldSeconds} 秒`,
      item.plannedDistance && `${item.plannedDistance} 米`,
      item.plannedDuration && `${item.plannedDuration} 分钟`
    ]
      .filter(Boolean)
      .join(' · ')
  }
  const ex = findExercise(item.exerciseName)
  const demo = demoExercises.find(d => d.name === item.exerciseName)
  if (item.plannedHoldSeconds !== undefined || demo?.mode === 'time' || ex?.holdSeconds !== undefined) {
    const sets = item.plannedSets ?? demo?.sets ?? ex?.sets ?? 1
    const hold = item.plannedHoldSeconds ?? demo?.holdSeconds ?? ex?.holdSeconds ?? 30
    return `${sets}×${hold}秒`
  }
  if (item.plannedTargetMinutes !== undefined || demo?.mode === 'steps' || ex?.type === '跑步') {
    const minutes = item.plannedTargetMinutes ?? demo?.targetMinutes ?? ex?.minutes ?? 20
    return `${minutes}分钟`
  }
  const sets = item.plannedSets ?? demo?.sets ?? ex?.sets ?? 1
  const reps = item.plannedReps ?? demo?.repsPerSet ?? ex?.reps ?? 0
  return reps ? `${sets}×${reps}` : `${item.plannedDuration ?? ex?.minutes ?? 0} min`
}

/** F04：候选来自动作库，按器材、场地、时长与"需要避开的"过滤，并带可解释原因 */
const replaceTargets = computed(() =>
  planForSelected.value
    .map(i => {
      const origin = findExercise(i.exerciseName)
      if (!origin) return null
      const alts = alternativesFor(origin, store.userProfile).slice(0, 2)
      return alts.length ? { item: i, alts } : null
    })
    .filter((r): r is { item: PlanItem; alts: AlternativeExercise[] } => r !== null)
)

const cycleStart = computed(() => store.userProfile?.cycleStartDate ?? '')
const cyclePhases = computed(() => {
  const labels = ['基础准备', '强度建立', '量化提升', '减量与测试']
  const notes = ['打稳节奏，动作质量优先', '加入一段节奏训练', '接近专项强度', '恢复为主，安排一次测试']
  const start = cycleStart.value ? new Date(`${cycleStart.value}T00:00:00`) : null
  const loads = labels.map((_, i) => {
    if (!start) return null
    const ref = new Date(start)
    ref.setDate(start.getDate() + i * 7)
    return buildWeeklyReport(store.sessions, store.meals, ref).totalLoad
  })
  const peak = Math.max(0, ...loads.filter((l): l is number => l !== null))
  const activeIndex = start ? Math.floor(Math.max(0, now.getTime() - start.getTime()) / 604800000) : -1
  return labels.map((name, i) => {
    const load = loads[i]
    const weekRef = start ? new Date(start.getTime() + i * 604800000) : null
    const first = weekRef ? weekDates(weekStart(weekRef))[0] : null
    return {
      name,
      note: notes[i],
      load: load === null || !peak ? null : Math.round((load / peak) * 100),
      weeks: first ? `${first.getMonth() + 1}月${first.getDate()} 日起 7 天` : `第 ${i * 7 + 1}–${(i + 1) * 7} 天`,
      current: start ? i === activeIndex && activeIndex <= 3 : false,
      past: start ? i < activeIndex : false
    }
  })
})

function isTodayValue(iso: string) {
  return iso === toISODate(now)
}

function iconFor(type: TrainingType) {
  return icons[type] || Dumbbell
}

function shiftMonth(step: number) {
  const d = new Date(cursor.value.year, cursor.value.month + step, 1)
  cursor.value = { year: d.getFullYear(), month: d.getMonth() }
}

function select(day: number) {
  selected.value = isoOf(day)
}

function startItem(item?: PlanItem) {
  if (item ? item.completed : !hasPendingItems.value) return
  const query = { planDate: selected.value, planItemId: item?.id }
  router.push({ path: '/execution', query })
}

function start() {
  startItem()
}

function applyReplace(item: PlanItem, alt: AlternativeExercise) {
  if (!plan.value) return
  store.acceptAdjustment(
    plan.value.id,
    [
      {
        itemId: item.id,
        type: 'changed',
        oldValue: { exerciseName: item.exerciseName, note: item.note },
        newValue: {
          exerciseName: alt.name,
          note: `替换自「${item.exerciseName}」：${alt.reason}`,
          plannedReps: alt.reps ?? item.plannedReps
        }
      }
    ],
    `替换「${item.exerciseName}」为「${alt.name}」`
  )
}

function toggleComplete(item: PlanItem) {
  if (!plan.value) return
  store.markItemCompleted(plan.value.id, item.id, !item.completed)
}

function acceptSuggestion(s: AdjustmentSuggestion) {
  if (s.safetyOnly || s.needsPlan || !s.planId) return
  const sourcePlan = store.plans.find(p => p.id === s.planId) ?? plan.value
  if (!sourcePlan) return
  const updated = store.acceptAdjustment(sourcePlan.id, s.changes, s.reason)
  if (!updated) return
  store.resolveAdjustment(s.key, 'accepted')
  focusSuggestionTarget(s)
  store.showToast({
    type: 'success',
    title: '计划已调整',
    message: `已生成 v${updated.version}；旧版本留在本机历史里`,
    duration: 3200
  })
}

function generatePlanForSuggestion(s: AdjustmentSuggestion) {
  if (!s.needsPlan) return
  const base = new Date(`${selected.value}T00:00:00`)
  if (s.needsPlan === 'next-week') base.setDate(base.getDate() + 7)
  const created = store.ensureWeekPlan(base)
  store.showToast({
    type: 'success',
    title: '计划已生成',
    message: `已生成 ${created.weekStartDate} 起的计划，正在重新计算调整建议`,
    duration: 2800
  })
}

function dismissSuggestion(s: AdjustmentSuggestion) {
  const sourcePlan = store.plans.find(p => p.id === s.planId)
  if (sourcePlan) store.rejectAdjustment(sourcePlan.id)
  store.resolveAdjustment(s.key, 'dismissed')
}

function focusSuggestionTarget(s: AdjustmentSuggestion) {
  if (!s.date) return
  const date = new Date(`${s.date}T00:00:00`)
  if (Number.isNaN(date.getTime())) return
  selected.value = s.date
  cursor.value = { year: date.getFullYear(), month: date.getMonth() }
  view.value = 'week'
}

function evidenceText(s: AdjustmentSuggestion): string {
  if (!s.evidence?.length) return ''
  return s.evidence
    .map(e => {
      const parts = [`${e.date.slice(5)} RPE ${e.rpe ?? '未记录'}`]
      if (e.completionStatus !== 'completed') parts.push(e.completionStatus === 'partial' ? '部分完成' : '跳过')
      if (e.discomfort) parts.push('有不适')
      if (e.completionReason?.trim()) parts.push(`原因：${e.completionReason.trim()}`)
      return parts.join(' · ')
    })
    .join(' / ')
}

function saveManual() {
  manualError.value = ''
  if (!manual.value.name.trim()) {
    manualError.value = '请填写名称。'
    return
  }
  if (!Number.isFinite(manual.value.minutes) || manual.value.minutes < 1 || manual.value.minutes > 240) {
    manualError.value = '时长要在 1–240 分钟之间。'
    return
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(manual.value.date)) {
    manualError.value = '请选择日期。'
    return
  }
  const p = store.ensureWeekPlan(new Date(`${manual.value.date}T00:00:00`))
  store.addManualItem(p.id, {
    date: manual.value.date,
    exerciseName: manual.value.name.trim(),
    minutes: Math.round(manual.value.minutes)
  })
  manual.value = { date: manual.value.date, name: '', minutes: 20 }
  manualOpen.value = false
}

function clearPlanImage() {
  imageReadId++
  planImage.value = ''
  imageLoading.value = false
  imageError.value = ''
}

watch(manualOpen, open => {
  if (open) {
    materialDate.value = selected.value
    manual.value.date = selected.value
    return
  }
  clearPlanImage()
  materialText.value = ''
})

async function readPlanImage(file: File) {
  clearPlanImage()
  const requestId = imageReadId
  imageLoading.value = true
  try {
    const image = await prepareModelImage(file, 1600)
    if (requestId === imageReadId) planImage.value = image
  } catch (error) {
    if (requestId === imageReadId) imageError.value = error instanceof Error ? error.message : '无法读取图片。'
  } finally {
    if (requestId === imageReadId) imageLoading.value = false
  }
}

function choosePlanImage(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) void readPlanImage(file)
  input.value = ''
}

function pastePlanImage(event: ClipboardEvent) {
  const file = Array.from(event.clipboardData?.files ?? []).find(item => item.type.startsWith('image/'))
  if (!file) return
  event.preventDefault()
  void readPlanImage(file)
}

function generateFromMaterials() {
  const text = materialText.value.trim()
  const target = materialTarget.value
  if (!target || !store.planLlmReady || imageLoading.value || imageError.value || (!text && !planImage.value)) return
  void store.generatePlanDraft(
    target,
    {},
    {
      text,
      imageDataUrl: planImage.value || undefined,
      scope: materialScope.value
    }
  )
}

function openModelPlan() {
  if (!store.hasProfile) {
    showProfilePrompt.value = true
    return
  }
  showProfilePrompt.value = false
  void store.generatePlanQuestions(selectedDate.value)
}

function submitPlanFeedback() {
  if (!plan.value || !store.planLlmReady || !store.planFeedbackText.trim()) return
  void store.generatePlanFeedback(selectedDate.value, store.planFeedbackText)
}

onUnmounted(() => {
  store.planFeedbackText = ''
})

// 停在某一周时确保该周有计划版本（只在本机落盘）// 停在某一周时确保该周有计划版本（只在本机落盘）
watch(
  () => toISODate(weekStart(selectedDate.value)),
  () => {
    if (!store.weekPlan(selectedDate.value)) store.ensureWeekPlan(selectedDate.value)
  },
  { immediate: true }
)
</script>

<style scoped>
.page-wrap {
  max-width: var(--page-max-width);
  margin: auto;
}
/* 小标签统一成 .micro 的样子：短横线 + 10px 大字距，不再用那枚旋转 45° 的小方块 */
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-num);
  font-size: 11px;
  letter-spacing: var(--tracking-micro);
  text-transform: uppercase;
  color: var(--color-text-muted);
  font-weight: 600;
}
.eyebrow::before {
  content: '';
  width: 14px;
  height: 1px;
  background: var(--pole-movement);
  margin-right: 0;
}
.tabs {
  display: flex;
  gap: 2px;
  padding: 3px;
  background: var(--color-neutral-soft);
  border-radius: var(--radius-sm);
}
.tabs button {
  padding: 7px 16px;
  border-radius: var(--radius-sm);
  color: var(--color-text-muted);
  font-size: 13px;
  font-weight: 500;
  transition:
    background var(--motion-fast),
    color var(--motion-fast);
}
.tabs button.active {
  background: var(--color-card);
  color: var(--color-ink);
  font-weight: 600;
  box-shadow: var(--shadow-sm);
}
.version {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-num);
  font-size: 12px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.version strong {
  color: var(--color-ink);
  font-weight: 600;
}
.regen {
  font-size: 12px;
  font-weight: 600;
  color: var(--pole-movement-strong);
  background: var(--pole-movement-soft);
  padding: 5px 10px;
  border-radius: var(--radius-sm);
  min-height: 28px;
  border: 1px solid var(--pole-movement-line);
  transition: border-color var(--motion-fast);
}
.regen:hover {
  border-color: var(--pole-movement);
}
.regen.ai {
  background: var(--color-card);
}
.regen:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.gate-note {
  font-size: 13px;
  color: var(--color-caution);
  background: var(--color-caution-soft);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  margin: 0 0 10px;
  line-height: 1.65;
  box-shadow: inset 3px 0 0 var(--color-caution);
}
.gate-note a {
  font-weight: 700;
  text-decoration: underline;
}
.conflicts {
  margin: 0 0 14px;
  padding: 10px 12px 10px 28px;
  border-radius: var(--radius-sm);
  background: var(--color-neutral-soft);
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.7;
}
.conflicts li {
  margin: 2px 0;
}
.manual {
  display: grid;
  gap: 12px;
  padding: 16px;
  border-radius: var(--radius-lg);
  background: var(--color-card);
  border: 1px solid var(--color-border);
  box-shadow: var(--inner-light);
}
.manual-mode {
  justify-self: start;
}
/* 手工录入排到内容之后：入口是一张低调的清单行，展开后才变成表单 */
.manual-block {
  margin-bottom: 14px;
}
.manual-entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 13px 16px;
  border: 1px dashed var(--hair-strong);
  border-radius: var(--radius-lg);
  background: var(--surface-field);
}
.manual-entry-copy {
  min-width: 0;
  flex: 1;
}
.manual-entry-copy strong {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-ink);
}
.manual-entry-copy small {
  display: block;
  margin-top: 3px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-muted);
}
.manual-entry-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.manual-form {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.manual-target {
  display: grid;
  gap: 8px;
}
.manual-target .tabs {
  justify-self: start;
}
.manual label {
  display: grid;
  gap: 5px;
  font-size: 11px;
  color: var(--color-text-muted);
}
.manual input,
.manual textarea {
  min-width: 0;
  padding: 9px 11px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-family: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
}
.manual textarea {
  resize: vertical;
}
.manual-preview {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
}
.manual-preview img {
  display: block;
  max-width: min(100%, 320px);
  max-height: 160px;
  object-fit: contain;
  border-radius: var(--radius-sm);
}
.manual-tip {
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.6;
}
.manual-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.manual-error {
  font-size: 13px;
  color: var(--color-danger);
  background: var(--color-danger-soft);
  border-radius: var(--radius-sm);
  padding: 9px 12px;
  margin: 0;
}
.layout {
  display: grid;
  grid-template-columns: 1.05fr 1fr;
  gap: 14px;
  align-items: start;
}
.plan-sidebar {
  display: grid;
  gap: 14px;
  min-width: 0;
}
/* 右列：今日训练 + 训练反馈。反馈跟着日期详情走，两列底边不再一长一短 */
.plan-main {
  display: grid;
  gap: 14px;
  min-width: 0;
  align-content: start;
}
.plan-feedback h2 {
  font-size: 16px;
  margin: 0 0 9px;
}
.plan-feedback form {
  display: grid;
  gap: 10px;
}
.plan-feedback p,
.plan-feedback label {
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text-secondary);
  margin: 0;
}
.plan-feedback label {
  display: grid;
  gap: 5px;
}
.plan-feedback textarea {
  width: 100%;
  resize: vertical;
  padding: 9px 11px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
}
.plan-feedback form :deep(button) {
  justify-self: start;
}
/* 日历：月份头、7 列网格、图例三段；格子只在选中/今天才上色，其余留白 */
.calendar {
  --card-pad: 0 0 14px;
}
.month {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 15px 18px 12px;
  border-bottom: 1px solid var(--hair-soft);
  margin-bottom: 12px;
}
.month strong {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  color: var(--color-ink);
  letter-spacing: var(--tracking-tight);
}
.month button {
  width: 30px;
  height: 30px;
  border-radius: var(--radius-pill);
  color: var(--color-text-secondary);
  display: grid;
  place-items: center;
  border: 1px solid var(--color-border);
  background: var(--color-card);
  transition:
    border-color var(--motion-fast),
    color var(--motion-fast),
    background var(--motion-fast);
}
.month button:hover:enabled {
  border-color: var(--color-ink);
  color: var(--color-ink);
}
.month button:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.weekdays,
.calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 4px;
  text-align: center;
}
.weekdays {
  padding: 0 14px;
  font-family: var(--font-family);
  font-size: 11px;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
  margin-bottom: 6px;
}
.calendar-grid {
  padding: 0 14px;
}
.calendar-grid button {
  height: 48px;
  border-radius: var(--radius-md);
  position: relative;
  color: var(--color-text-secondary);
  font-family: var(--font-num);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  border: 1px solid transparent;
  transition:
    background var(--motion-fast),
    color var(--motion-fast),
    border-color var(--motion-fast);
}
.calendar-grid .blank {
  height: 48px;
}
.calendar-grid button.planned {
  background: var(--color-wash-movement);
  border-color: var(--pole-movement-line);
  color: var(--pole-movement-strong);
}
.calendar-grid button:hover:enabled {
  background: var(--color-neutral-soft);
  color: var(--color-ink);
}
.calendar-grid button.today {
  background: var(--gradient-ember);
  color: var(--color-on-accent);
  font-weight: 700;
  border-color: transparent;
  box-shadow: var(--shadow-glow-movement);
}
.calendar-grid button.selected:not(.today) {
  background: var(--pole-movement-soft);
  color: var(--pole-movement-strong);
  font-weight: 700;
  box-shadow: inset 0 0 0 1px var(--pole-movement-line);
}
.calendar-grid button.rest:not(.today) {
  color: var(--color-text-muted);
}
.calendar-grid i {
  position: absolute;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--pole-movement);
  bottom: 7px;
  left: 50%;
  transform: translateX(-50%);
}
.calendar-grid .today i {
  background: var(--color-on-accent);
}
.legend {
  display: flex;
  gap: 16px;
  margin: 12px 18px 0;
  padding-top: 10px;
  border-top: 1px solid var(--hair-soft);
  font-size: 11px;
  color: var(--color-text-muted);
}
.legend span {
  display: flex;
  align-items: center;
  gap: 5px;
}
.dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.dot.plan {
  background: var(--pole-movement);
}
.dot.rest-dot {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--hair-strong);
}
.detail {
  --card-pad: 0 0 18px;
}
.detail-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  padding: 13px 20px 11px;
  border-bottom: 1px solid var(--hair-soft);
  margin-bottom: 0;
}
.detail-head h2 {
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
  margin-top: 5px;
}
/* 当日摘要：一条发丝线 + 一个小方块图标，不再是整块浅绿 */
.detail-hero {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 20px;
  border-bottom: 1px dashed var(--color-divider);
}
.detail-icon {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  color: var(--pole-movement-strong);
  background: var(--pole-movement-soft);
  display: grid;
  place-items: center;
  flex: none;
}
.detail-hero h3 {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
}

/* 计划项：账本行，hover 只改底色，不做位移和图标旋转 */
.plan-item {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 11px 20px;
  border-bottom: 1px solid var(--hair-soft);
  transition:
    background var(--motion-fast),
    box-shadow var(--motion-fast),
    opacity var(--motion-fast);
  flex-wrap: wrap;
}
.plan-item:hover {
  background: var(--color-neutral-soft);
}
.plan-item.done-highlight {
  background: var(--pole-movement-soft);
  box-shadow: inset 3px 0 0 var(--pole-movement);
}
.plan-item.done-highlight:hover {
  background: var(--pole-movement-soft);
}
.plan-item.done-highlight .item-icon {
  background: var(--pole-movement);
  color: var(--color-on-accent);
}
.plan-item.done-highlight .item-info strong {
  color: var(--pole-movement-strong);
}
.plan-item.done-strike .item-icon {
  opacity: 0.45;
}
.plan-item.done-strike .item-info strong,
.plan-item.done-strike .item-info small,
.plan-item.done-strike > span.spec {
  color: var(--color-text-muted);
  text-decoration: line-through;
  text-decoration-thickness: 1px;
}
.plan-item.done-strike .item-info strong {
  font-weight: 500;
}
.item-icon {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  background: var(--color-neutral-soft);
  color: var(--color-text-secondary);
  display: grid;
  place-items: center;
  flex: none;
}
.item-info {
  flex: 1;
  min-width: 150px;
}
.item-info strong,
.item-info small {
  display: block;
}
.item-info strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-ink);
}
.item-info small {
  font-size: 12px;
  color: var(--color-text-muted);
  margin-top: 2px;
  line-height: 1.5;
}
.item-info em {
  font-style: normal;
  color: var(--pole-movement-strong);
}
.plan-item > span {
  font-family: var(--font-num);
  font-size: 12px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.plan-item > span.spec {
  color: var(--pole-movement-strong);
  font-weight: 600;
}
.item-actions {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.mini {
  font-size: 11px;
  padding: 4px 9px;
  min-height: 26px;
  border-radius: var(--radius-sm);
  background: transparent;
  border: 1px solid var(--hair-strong);
  color: var(--color-text-muted);
  transition:
    border-color var(--motion-fast),
    color var(--motion-fast),
    background var(--motion-fast);
}
.mini:hover:enabled {
  border-color: var(--color-ink);
  color: var(--color-ink);
}
.mini[aria-pressed='true'] {
  background: var(--pole-movement);
  border-color: var(--pole-movement);
  color: var(--color-on-accent);
}
.mini:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.rest-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--color-text-muted);
  padding: 14px 20px;
}
.rest-note > svg {
  margin-top: 2px;
  flex: none;
}
.rest-cross {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  color: var(--pole-movement-strong);
  text-decoration: none;
}
.rest-cross:hover {
  text-decoration: underline;
}
.free-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 44px;
  padding: 0 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--hair-strong);
  background: var(--color-card);
  color: var(--color-text-secondary);
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  transition:
    color var(--motion-fast),
    border-color var(--motion-fast);
}
.free-action:hover {
  color: var(--pole-movement);
  border-color: var(--pole-movement-line);
}
.replace {
  margin: 2px 20px 0;
  padding-top: 12px;
  border-top: 1px solid var(--hair-soft);
  display: grid;
  gap: 9px;
}
.replace-label {
  font-family: var(--font-num);
  font-size: 11px;
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
  color: var(--color-text-muted);
}
.replace-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.replace-row strong {
  font-size: 13px;
  color: var(--color-ink);
  font-weight: 600;
  margin-right: 2px;
}
.alt {
  display: grid;
  gap: 2px;
  text-align: left;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  background: var(--color-card);
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  min-height: 40px;
  border: 1px solid var(--hair-strong);
  transition:
    border-color var(--motion-fast),
    color var(--motion-fast);
}
.alt small {
  font-size: 11px;
  font-weight: 400;
  color: var(--color-text-muted);
}
.alt:hover {
  border-color: var(--pole-movement);
  color: var(--pole-movement-strong);
}
.replace-none {
  font-size: 12px;
  color: var(--color-text-muted);
  margin: 10px 20px 0;
  line-height: 1.6;
}
.detail-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin: 16px 20px 0;
  padding-top: 14px;
  border-top: 1px solid var(--hair-soft);
}
.cycle {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 14px;
}
.phase {
  position: relative;
  --card-pad: 16px 16px 15px;
}
.phase.current {
  box-shadow:
    inset 0 0 0 1px var(--pole-movement-line),
    var(--inner-light);
}
.phase-tag {
  position: absolute;
  top: 14px;
  right: 14px;
  font-family: var(--font-num);
  font-size: 9px;
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
  color: var(--color-text-muted);
  font-weight: 600;
}
.phase.current .phase-tag {
  color: var(--pole-movement-strong);
}
.phase h3 {
  font-size: 16px;
  margin-bottom: 5px;
}
.phase p {
  font-size: 12px;
  color: var(--color-text-muted);
  margin: 0 0 12px;
  line-height: 1.6;
}
.load-bar {
  height: 4px;
  background: var(--color-divider);
  border-radius: var(--radius-sm);
  overflow: hidden;
}
.load-bar i {
  display: block;
  height: 100%;
  background: var(--pole-movement);
  border-radius: var(--radius-sm);
}
.phase small {
  display: block;
  margin-top: 8px;
  font-size: 11px;
  color: var(--color-text-muted);
  line-height: 1.5;
}
.cycle-note {
  grid-column: 1/-1;
  font-size: 12px;
  color: var(--color-text-secondary);
  background: var(--color-neutral-soft);
  border-radius: var(--radius-sm);
  padding: 11px 13px;
  margin: 0;
  line-height: 1.65;
}
.pending {
  position: relative;
  margin-bottom: 14px;
  overflow: hidden;
  background: radial-gradient(110% 120% at 50% 0%, var(--color-wash-solar), transparent 62%), var(--color-card);
}
.pending::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  background: linear-gradient(90deg, var(--color-solar), var(--pole-movement));
}
.pending-head {
  padding: 6px 0 12px;
  border-bottom: 1px solid var(--hair-soft);
}
.pending-head h3 {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  margin: 5px 0 0;
  letter-spacing: var(--tracking-tight);
}
.pending-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
}
.pending-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 0;
  border-bottom: 1px dashed var(--color-divider);
  flex-wrap: wrap;
}
.pending-row:last-child {
  border-bottom: 0;
  padding-bottom: 2px;
}
.pending-copy {
  min-width: 0;
  flex: 1;
}
.pending-copy .source {
  display: inline-block;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  color: var(--color-caution-strong);
  background: var(--color-caution-soft);
  border: 1px solid var(--color-solar-line);
  margin-bottom: 5px;
}
.pending-copy .source.feedback {
  color: var(--color-accent);
  background: var(--color-accent-soft);
  border-color: var(--color-accent-line);
}
.pending-copy .source.analysis {
  color: var(--color-caution);
  background: var(--color-caution-soft);
}
.pending-copy strong {
  display: block;
  font-size: 14px;
  color: var(--color-ink);
  line-height: 1.5;
}
.pending-move {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  margin: 5px 0 0;
  font-family: var(--font-num);
  font-size: 12px;
  color: var(--pole-movement-strong);
  font-weight: 600;
}
.pending-copy small {
  display: block;
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-muted);
}
.pending-copy small.pending-evidence {
  color: var(--color-text-secondary);
}
.pending-actions {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  flex: none;
  align-self: center;
}
.pending-actions :deep(button) {
  width: auto;
}
/* 计划页属于运动侧：info 徽标与按钮焦点收到陶土色；success / caution / danger 继续承担状态语义 */
.detail :deep(.badge.info) {
  color: var(--pole-movement-strong);
  background: var(--pole-movement-soft);
  box-shadow: inset 0 0 0 1px var(--pole-movement-line);
}
.detail :deep(.badge.info .dot) {
  background: transparent;
  box-shadow: inset 0 0 0 1.5px currentColor;
}
.page-wrap :deep(.base-button:focus-visible) {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--pole-movement) 32%, transparent);
}
.page-wrap button:focus-visible,
.page-wrap a:focus-visible,
.page-wrap input:focus-visible,
.page-wrap select:focus-visible,
.page-wrap textarea:focus-visible {
  outline-color: var(--pole-movement);
}
@media (max-width: 900px) {
  .layout {
    grid-template-columns: 1fr;
  }
  .cycle {
    grid-template-columns: repeat(2, 1fr);
  }
}
@media (max-width: 767px) {
  .version {
    margin-left: auto;
  }
  .calendar-grid button,
  .calendar-grid .blank {
    height: 42px;
  }
  .legend {
    gap: 10px;
    font-size: 11px;
    margin: 10px 14px 0;
  }
  .pending-row {
    flex-direction: column;
    align-items: stretch;
  }
  .pending-actions :deep(button) {
    width: 100%;
  }
  .cycle {
    grid-template-columns: 1fr;
  }
}
/* 单列布局（手机与窄平板）：今日训练 → 反馈/待确认 → 手工录入 → 日期表 */
@media (max-width: 900px) {
  .page-wrap {
    display: flex;
    flex-direction: column;
  }
  .layout,
  .plan-sidebar,
  .plan-main {
    display: contents;
  }
  .plan-header {
    order: 1;
  }
  .gate-note,
  .conflicts {
    order: 2;
  }
  .detail {
    order: 4;
  }
  .plan-feedback {
    order: 5;
  }
  .pending {
    order: 6;
  }
  .manual-block {
    order: 7;
  }
  .calendar {
    order: 8;
  }
  .cycle {
    order: 4;
  }
  .page-wrap.cycle-view .pending {
    order: 3;
  }
  .detail,
  .pending,
  .plan-feedback,
  .manual-block,
  .calendar,
  .cycle {
    margin-bottom: 14px;
  }
}
</style>
