<template>
  <div class="page-wrap">
    <PageHeader pole="nutrition" seal="食" title="饮食记录">
      <template #actions>
        <span class="chip" :class="recordedSlots === 3 ? 'ok' : recordedSlots ? 'part' : ''">
          <i class="dot"></i>{{ recordedSlots }} / 3 餐已记录
        </span>
      </template>
    </PageHeader>

    <div class="day-nav" role="group" aria-label="选择记录日期">
      <button type="button" class="nav-btn" aria-label="前一天" @click="shiftDay(-1)">
        <ChevronLeft :size="16" />
      </button>
      <input
        class="date-input"
        type="date"
        :value="date"
        :max="today"
        aria-label="查看某一天的饮食记录"
        @change="onDateInput"
      />
      <button type="button" class="nav-btn" aria-label="后一天" :disabled="isToday" @click="shiftDay(1)">
        <ChevronRight :size="16" />
      </button>
      <button v-if="!isToday" type="button" class="today-btn" @click="goToday">回到今天</button>
      <span class="day-hint">{{ isToday ? '正在查看今天' : '正在查看历史记录；新增会记录到这一天' }}</span>
      <!-- 双极互指：这一天计划里有训练，就在饮食页轻点一句，不催也不评判 -->
      <span v-if="trainingHint" class="day-cross"><i aria-hidden="true"></i>{{ trainingHint }}</span>
    </div>

    <div class="meal-top">
      <BaseCard tone="ink" class="capture-hero">
        <div class="hero-copy">
          <h2>{{ isToday ? '拍照记录' : '补记这一天的饮食' }}</h2>
          <div class="hero-meta">
            <span class="mode-chip" :class="{ ok: modelAvailable }"> <i class="dot"></i>{{ recognitionLabel }} </span>
            <span>照片是否本机保存可选 · 发送前会征得同意</span>
          </div>
          <p class="hero-fallback">识别失败或没有模型时，可以换一张、改用本机识别，或手动补录。</p>
        </div>
        <div class="hero-act">
          <BaseButton size="lg" :icon="Camera" tone="nutrition" @click="openCapture">{{
            isToday ? '记录饮食' : '记录到这一天'
          }}</BaseButton>
          <button type="button" class="manual-link" @click="openManual"><PenLine :size="14" /> 手动补录</button>
        </div>
      </BaseCard>

      <BaseCard class="coverage-band">
        <div class="cov-summary">
          <div class="cov-title">
            <span class="micro">今日结构</span>
            <h2>{{ isToday ? '今日' : '当天' }}食物类别</h2>
          </div>
          <RouterLink to="/report" class="cov-link">看记录报告 <ArrowRight :size="14" /></RouterLink>
        </div>
        <CategoryRing
          :counts="coverageCounts"
          :size="142"
          :description="`${isToday ? '今日' : '当天'}食物类别覆盖 ${summary.coverage.length}/8 类`"
        />
      </BaseCard>
    </div>

    <!-- 今日饮食反馈：只看今天，历史日期不给反馈 -->
    <DietFeedbackCard v-if="isToday" class="diet-feedback-slot" />

    <div class="day-grid">
      <BaseCard variant="flush" class="today-card">
        <div class="card-head">
          <div>
            <span class="micro">{{ isToday ? '今天' : '历史' }} · {{ records.length }} 条</span>
            <h2>{{ isToday ? '今日记录' : '当天记录' }} <em v-if="records.length">按时间排列</em></h2>
          </div>
          <div class="slot-chips" :aria-label="`${isToday ? '今日' : '当天'}各餐次记录情况`">
            <span v-for="slot in slotStatus" :key="slot.id" :class="{ on: slot.count > 0 }">
              {{ slot.label }}<i v-if="slot.count">{{ slot.count }}</i>
            </span>
          </div>
        </div>

        <div v-if="!records.length" class="empty-state">
          <div class="empty-mark" aria-hidden="true"><Camera :size="22" /></div>
          <p>{{ isToday ? '今天还没有饮食记录。' : '这一天还没有饮食记录。' }}</p>
          <small>{{
            isToday
              ? '点上面的「记录饮食」，拍一张就会自动识别食物并判断餐次。'
              : '可以换一天查看，或点上面的「记录到这一天」补录。'
          }}</small>
        </div>

        <ol v-else class="log-list">
          <li v-for="meal in records" :id="`meal-${meal.id}`" :key="meal.id" class="log">
            <span class="log-dot" aria-hidden="true"></span>
            <div class="log-main">
              <div class="log-head">
                <span class="log-time">{{ meal.time }}</span>
                <span class="type-tag">{{ mealTypeLabel(meal.mealType) }}</span>
                <span class="log-source">{{ mealSource(meal) }}</span>
                <span v-if="attentionCount(meal)" class="low-flag">{{ attentionCount(meal) }} 项待核对</span>
                <button v-if="attentionCount(meal)" type="button" class="confirm-all" @click="confirmAll(meal)">
                  全部确认
                </button>
                <span class="head-spacer"></span>
                <div class="log-actions">
                  <button type="button" :aria-expanded="expandedId === meal.id" @click="toggleDetail(meal.id)">
                    {{ expandedId === meal.id ? '收起' : '查看' }}
                  </button>
                  <button type="button" @click="startEdit(meal)">编辑</button>
                  <button type="button" class="danger" @click="remove(meal.id)">删除</button>
                </div>
              </div>

              <div class="log-body">
                <button
                  v-if="meal.photoThumb"
                  type="button"
                  class="meal-photo"
                  :aria-label="`查看${meal.items.map(i => i.foodName).join('、') || '这次记录'}的照片`"
                  @click="openPhotoViewer(meal)"
                >
                  <img :src="meal.photoThumb" alt="本次记录的食物照片缩略图" />
                  <span>本机照片 · 点开看原图</span>
                </button>
                <div class="food-block">
                  <div class="food-block-head">
                    <span class="detail-label">本次食物</span>
                    <span class="food-count">{{ meal.items.length }} 项</span>
                  </div>
                  <ul class="food-rows">
                    <li
                      v-for="(item, index) in meal.items"
                      :key="item.id || index"
                      :class="{ unsure: itemIsUncertain(item) }"
                    >
                      <span class="f-name">{{ item.foodName }}</span>
                      <span class="f-cat">{{ item.category }}</span>
                      <span class="f-portion">{{ portionOf(item) }}</span>
                      <span v-if="confidenceOf(item)" class="f-conf" :class="{ low: isLowPhotoConfidence(item) }">
                        {{ confidenceOf(item) }}
                      </span>
                      <span v-if="itemIsUncertain(item)" class="f-flag">待确认</span>
                      <button
                        v-if="itemIsUncertain(item)"
                        type="button"
                        class="f-confirm"
                        @click="confirmItem(meal, item)"
                      >
                        确认
                      </button>
                      <span v-else-if="wasUnsure(item)" class="f-ok">已确认</span>
                      <button
                        v-if="meal.items.length > 1"
                        type="button"
                        class="f-remove"
                        :aria-label="`删除识别错误的${item.foodName}`"
                        @click="removeItem(meal, item)"
                      >
                        删除
                      </button>
                    </li>
                  </ul>
                </div>
              </div>

              <div v-if="expandedId === meal.id" class="log-detail">
                <div class="detail-grid">
                  <div>
                    <span class="detail-label">本餐结构</span>
                    <p>{{ structureText(meal) }}</p>
                    <p v-if="meal.analysis?.unknownItems?.length" class="warn">
                      待确认：{{ meal.analysis.unknownItems.join('、') }}
                    </p>
                    <p v-if="meal.analysis?.missingCategories?.length" class="muted">
                      记完这餐后{{ isToday ? '今天' : '当天' }}仍缺：{{ meal.analysis.missingCategories.join('、') }}
                    </p>
                  </div>
                  <div>
                    <span class="detail-label">份量与营养</span>
                    <p v-if="localEnergyText(meal)" class="energy-line">{{ localEnergyText(meal) }}</p>
                    <p v-if="!localEnergyText(meal) && modelEnergyText(meal)" class="energy-line">
                      {{ modelEnergyText(meal) }}
                    </p>
                    <p v-if="!localEnergyText(meal) && !modelEnergyText(meal)" class="muted">
                      {{ showEstimate ? '没有可估的份量或营养数据。' : '热量粗估默认关闭，可在设置里开启。' }}
                    </p>
                    <p v-if="meal.completeness === 'partial'" class="muted">部分条目没有份量，这条记为「部分记录」。</p>
                  </div>
                  <div>
                    <span class="detail-label">餐次</span>
                    <div class="type-edit">
                      <select
                        :value="meal.mealType"
                        :aria-label="`修改 ${meal.time} 的餐次`"
                        @change="changeType(meal, $event)"
                      >
                        <option v-for="opt in MEAL_TYPE_OPTIONS" :key="opt.id" :value="opt.id">{{ opt.label }}</option>
                      </select>
                      <span>按时间自动判断：{{ inferredLabel(meal) }}</span>
                    </div>
                  </div>
                </div>

                <MealForm
                  v-if="editingId === meal.id"
                  :label="mealTypeLabel(meal.mealType)"
                  :initial-time="meal.time"
                  :initial-items="draftItems(meal)"
                  :show-estimate="showEstimate"
                  editing
                  @save="onEditSave(meal, $event)"
                  @cancel="editingId = null"
                />
              </div>
            </div>
          </li>
        </ol>
      </BaseCard>
    </div>

    <BaseCard v-if="timeline.length" class="timeline">
      <div class="card-head">
        <div>
          <h2>
            训练日用餐时间线 <em v-if="timeline.length">{{ timeline.length }} 个事件</em>
          </h2>
        </div>
      </div>
      <ul class="tl">
        <li v-for="e in timeline" :key="e.key" :class="e.kind">
          <span class="tl-time">{{ e.time }}</span>
          <span class="tl-dot" aria-hidden="true"></span>
          <span class="tl-body">
            <strong>{{ e.title }}</strong>
            <small>{{ e.detail }}</small>
          </span>
        </li>
      </ul>
    </BaseCard>

    <FoodCaptureDialog
      :open="captureOpen"
      :date="date"
      :initial-view="captureInitialView"
      @close="captureOpen = false"
      @saved="onSaved"
    />
    <MealPhotoViewer
      :open="!!photoViewer"
      :photo-id="photoViewer?.photoId"
      :fallback="photoViewer?.fallback"
      :label="photoViewer?.label || ''"
      @close="photoViewer = null"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ArrowRight, Camera, ChevronLeft, ChevronRight, PenLine } from 'lucide-vue-next'
import BaseCard from '@/components/common/BaseCard.vue'
import BaseButton from '@/components/common/BaseButton.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import DietFeedbackCard from '@/components/meals/DietFeedbackCard.vue'
import CategoryRing from '@/components/charts/CategoryRing.vue'
import MealForm from '@/components/meals/MealForm.vue'
import FoodCaptureDialog from '@/components/meals/FoodCaptureDialog.vue'
import MealPhotoViewer from '@/components/meals/MealPhotoViewer.vue'
import { useAppStore } from '@/stores/app'
import type { Meal, MealDraft, MealItem, MealType, ModelEnergyEstimate } from '@/types/domain'
import {
  FOOD_CATEGORIES,
  MEAL_TYPE_OPTIONS,
  inferMealType,
  isMixed,
  mealTypeLabel,
  summarizeDay
} from '@/services/mealRules'
import { LOW_CONFIDENCE } from '@/services/foodRecognition'
import { canUseLlm, usingDefault } from '@/services/llm'
import { hydrateMealThumbs } from '@/services/mealThumbs'
import { toISODate } from '@/utils/time'

const store = useAppStore()

// 缩略图不随同步下发，展示前按需补齐（取到后写回本机记录）
watch(
  () => store.meals,
  list => {
    void hydrateMealThumbs(list, () => store.persistState())
  },
  { immediate: true }
)

const now = new Date()
const today = toISODate(now)
const refDate = ref(new Date(now.getFullYear(), now.getMonth(), now.getDate()))
const date = computed(() => toISODate(refDate.value))
const isToday = computed(() => date.value === today)
/** 这一天计划里有没有训练：有就在日期栏点一句，让两极在子页面里互相认得 */
const trainingHint = computed(() => {
  const items = store.weekPlan(refDate.value)?.items.filter(item => item.date === date.value) ?? []
  if (!items.length) return ''
  return isToday.value ? '今日有训练，前后可各留一餐' : '当天有训练，前后可各留一餐'
})
const summary = computed(() => summarizeDay(store.meals, date.value))
const showEstimate = computed(() => store.privacy.showEnergyEstimate)

const records = computed(() =>
  store.meals
    .filter(m => m.date === date.value)
    .slice()
    .sort((a, b) => a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt))
)

const recordedSlots = computed(
  () => new Set(records.value.filter(m => m.mealType !== 'snack').map(m => m.mealType)).size
)

const slotStatus = computed(() => {
  const types: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack']
  return types.map(type => ({
    id: type,
    label: mealTypeLabel(type),
    count: records.value.filter(m => m.mealType === type).length
  }))
})

const coverageCounts = computed(() => {
  const counts = Object.fromEntries(FOOD_CATEGORIES.map(name => [name, 0])) as Record<MealItem['category'], number>
  for (const meal of records.value) {
    for (const item of meal.items) counts[item.category] += 1
  }
  return counts
})

const modelAvailable = computed(() => canUseLlm(store.llmConfig, store.llmDefault))
onMounted(() => {
  if (usingDefault(store.llmConfig) && !store.llmDefault.available) void store.refreshLlmStatus()
})
const recognitionLabel = computed(() => {
  if (!modelAvailable.value) {
    if (store.llmDefault.route === 'unknown') return '正在检查 AI 识别服务'
    if (store.llmDefault.route === 'ok') return '未配置 AI 识别服务'
    return 'AI 识别暂不可用'
  }
  const model = usingDefault(store.llmConfig) ? store.llmDefault.model : store.llmConfig.model
  return `AI 识别 · ${model || '已配置'}`
})

const timeline = computed(() => {
  const completenessText = (c: Meal['completeness']) =>
    c === 'complete' ? '完整记录' : c === 'partial' ? '部分记录' : '未记完整'
  const rows = [
    ...records.value.map(m => ({
      key: `meal-${m.id}`,
      kind: 'meal' as const,
      time: m.time,
      title: mealTypeLabel(m.mealType),
      detail: `${m.items.map(i => i.foodName).join('、') || '没有条目'} · ${completenessText(m.completeness)}`
    })),
    ...store.sessions
      .filter(s => s.date === date.value)
      .map(s => ({
        key: `train-${s.id}`,
        kind: 'train' as const,
        time: s.createdAt.slice(11, 16),
        title: `${s.exerciseName}（训练记录）`,
        detail: [
          `${s.actualDuration ?? '—'} min`,
          s.actualDistance ? `${(s.actualDistance / 1000).toFixed(1)} km` : '',
          s.rpe === null ? 'RPE 未记录' : `RPE ${s.rpe}`,
          s.cameraUsed ? '摄像头计数' : '手工记录'
        ]
          .filter(Boolean)
          .join(' · ')
      }))
  ]
  return rows.sort((a, b) => a.time.localeCompare(b.time))
})

// ——— 拍照入口 ———
const captureOpen = ref(false)
const captureInitialView = ref<'capture' | 'manual'>('capture')

function openCapture() {
  captureInitialView.value = 'capture'
  captureOpen.value = true
}

function openManual() {
  captureInitialView.value = 'manual'
  captureOpen.value = true
}

function onSaved(meal: Meal) {
  expandedId.value = meal.id
  editingId.value = null
  nextTick(() => {
    window.setTimeout(() => {
      document.getElementById(`meal-${meal.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 80)
  })
}

// ——— 今日记录 ———
const expandedId = ref<string | null>(null)
const editingId = ref<string | null>(null)
const photoViewer = ref<{ photoId?: string; fallback?: string; label: string } | null>(null)

function shiftDay(step: number) {
  const next = new Date(refDate.value)
  next.setDate(next.getDate() + step)
  if (toISODate(next) > today) return
  refDate.value = next
  expandedId.value = null
  editingId.value = null
}

function goToday() {
  refDate.value = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  expandedId.value = null
  editingId.value = null
}

function onDateInput(event: Event) {
  const value = (event.target as HTMLInputElement).value
  if (!value || value > today) return
  const next = new Date(`${value}T00:00:00`)
  if (Number.isNaN(next.getTime())) return
  refDate.value = next
  expandedId.value = null
  editingId.value = null
}

function openPhotoViewer(meal: Meal) {
  photoViewer.value = {
    photoId: meal.photoId,
    fallback: meal.photoThumb,
    label: meal.items.map(i => i.foodName).join('、') || '这次记录'
  }
}

function toggleDetail(mealId: string) {
  if (expandedId.value === mealId) {
    expandedId.value = null
    if (editingId.value === mealId) editingId.value = null
  } else {
    expandedId.value = mealId
  }
}

function startEdit(meal: Meal) {
  expandedId.value = meal.id
  editingId.value = meal.id
  nextTick(() => {
    document.getElementById(`meal-${meal.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  })
}

function remove(mealId: string) {
  if (editingId.value === mealId) editingId.value = null
  if (expandedId.value === mealId) expandedId.value = null
  store.removeMeal(mealId)
}

function mealSource(meal: Meal): string {
  return meal.items.some(i => i.source === 'photo') ? '照片识别' : '手动记录'
}

function itemIsUncertain(item: MealItem): boolean {
  if (item.userConfirmed) return false
  return (
    item.uncertain === true ||
    item.category === '其他' ||
    isMixed(item.foodName) ||
    (item.source === 'photo' && (item.photoConfidence ?? 1) < LOW_CONFIDENCE)
  )
}

function attentionCount(meal: Meal): number {
  return meal.items.filter(itemIsUncertain).length
}

function confidenceOf(item: MealItem): string {
  return item.source === 'photo' && item.photoConfidence !== undefined
    ? `${Math.round(item.photoConfidence * 100)}%`
    : ''
}

function isLowPhotoConfidence(item: MealItem): boolean {
  return !item.userConfirmed && item.source === 'photo' && (item.photoConfidence ?? 1) < LOW_CONFIDENCE
}

/** 确认过的条目补一个轻量标记，避免低置信度数字看起来仍像没处理 */
function wasUnsure(item: MealItem): boolean {
  return (
    item.userConfirmed === true &&
    item.source === 'photo' &&
    (item.category === '其他' || isMixed(item.foodName) || (item.photoConfidence ?? 1) < LOW_CONFIDENCE)
  )
}

function confirmItem(meal: Meal, item: MealItem) {
  if (!store.confirmMealItem(meal.id, item.id)) return
  store.showToast({
    type: 'success',
    title: `已确认「${item.foodName}」`,
    message: '只清掉待核对标记，类别、份量与热量没有改动',
    duration: 2200
  })
}

function confirmAll(meal: Meal) {
  const pending = attentionCount(meal)
  if (!pending) return
  if (!store.confirmMeal(meal.id)) return
  store.showToast({
    type: 'success',
    title: `已确认 ${pending} 项`,
    message: '只清掉待核对标记，没有改动记录内容',
    duration: 2600
  })
}

function removeItem(meal: Meal, item: MealItem) {
  if (meal.items.length <= 1) {
    store.showToast({
      type: 'warning',
      title: '最后一项不能单独删除',
      message: '如果整条记录都错了，请用记录右上角的「删除」',
      duration: 3000
    })
    return
  }
  if (!store.removeMealItem(meal.id, item.id)) return
  store.showToast({
    type: 'info',
    title: `已删除「${item.foodName}」`,
    message: '这一餐的完整度与结构已重新计算；整条记录仍在',
    duration: 2600
  })
}

function portionOf(item: MealItem): string {
  return item.portionSize ? `${item.portionSize}${item.portionUnit || ''}` : '份量未估'
}

function structureText(meal: Meal): string {
  const fromAnalysis = meal.analysis?.categoryCoverage ?? []
  const present = fromAnalysis.length
    ? fromAnalysis
    : FOOD_CATEGORIES.filter(c => meal.items.some(i => i.category === c))
  return present.length ? present.join('、') : '仅"其他/油脂"，未落入 8 类'
}

function localEnergyText(meal: Meal): string {
  if (!showEstimate.value) return ''
  const refs = meal.analysis?.estimateRefs ?? []
  if (!refs.length) return ''
  const low = refs.reduce((s, r) => s + r.low, 0)
  const high = refs.reduce((s, r) => s + r.high, 0)
  const rest = meal.items.length - refs.length
  return `${low}–${high} kcal（${refs.length}/${meal.items.length} 项可估${rest > 0 ? '，其余是混合菜或缺份量' : ''}）· 依据 ${refs[0].basis} · ${refs[0].source}`
}

function modelEnergyText(meal: Meal): string {
  if (!showEstimate.value) return ''
  const list = meal.items.map(i => i.modelEnergy).filter((e): e is ModelEnergyEstimate => !!e)
  if (!list.length) return ''
  const low = list.reduce((s, e) => s + e.low, 0)
  const high = list.reduce((s, e) => s + e.high, 0)
  return `${low}–${high} kcal · 识别模型粗估（${list.length}/${meal.items.length} 项，未与成分表核对）`
}

function inferredLabel(meal: Meal): string {
  return mealTypeLabel(inferMealType(meal.time))
}

function changeType(meal: Meal, event: Event) {
  const next = (event.target as HTMLSelectElement).value as MealType
  if (!MEAL_TYPE_OPTIONS.some(o => o.id === next)) return
  if (store.updateMealType(meal.id, next)) {
    store.showToast({
      type: 'info',
      title: `已改为${mealTypeLabel(next)}`,
      message: '只改餐次标签，条目与类别结构没有变化',
      duration: 2200
    })
  }
}

function draftItems(meal: Meal): MealDraft[] {
  return meal.items.map(i => ({
    foodName: i.foodName,
    category: i.category,
    portionSize: i.portionSize ?? '',
    portionUnit: i.portionUnit ?? '碗',
    source: i.source,
    photoConfidence: i.photoConfidence,
    uncertain: i.uncertain,
    userConfirmed: i.userConfirmed,
    modelEnergy: i.modelEnergy
  }))
}

function onEditSave(meal: Meal, value: { time: string; items: MealDraft[] }) {
  const saved = store.updateMeal(meal.id, {
    time: value.time,
    items: value.items.map(i => ({
      foodName: i.foodName,
      category: i.category,
      portionSize: i.portionSize === '' ? undefined : Number(i.portionSize),
      portionUnit: i.portionUnit || undefined,
      source: i.source ?? 'manual',
      photoConfidence: i.photoConfidence,
      uncertain: i.uncertain,
      userConfirmed: i.userConfirmed,
      modelEnergy: i.modelEnergy
    }))
  })
  editingId.value = null
  if (saved) expandedId.value = saved.id
}
</script>

<style scoped>
.page-wrap {
  max-width: var(--page-max-width);
  margin: auto;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-card);
  font-family: var(--font-num);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.chip .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--color-text-muted);
}
.chip.ok {
  color: var(--color-accent);
  border-color: var(--color-accent-line);
  background: var(--color-accent-soft);
}
.chip.ok .dot {
  background: var(--color-accent);
}
.chip.part {
  color: var(--color-caution);
  border-color: rgba(138, 90, 0, 0.26);
  background: var(--color-caution-soft);
}
.chip.part .dot {
  background: var(--color-caution);
}
.day-nav {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 0 0 14px;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--color-card);
  box-shadow: inset 0 0 0 1px var(--color-border);
}
.nav-btn {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: var(--radius-sm);
  border: 1px solid var(--hair-strong);
  color: var(--color-text-secondary);
  background: var(--color-card);
  transition:
    border-color var(--motion-fast),
    color var(--motion-fast);
}
.nav-btn:hover:enabled {
  border-color: var(--color-ink);
  color: var(--color-ink);
}
.nav-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.date-input {
  height: 32px;
  padding: 0 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--hair-strong);
  background: var(--color-card);
  font-family: var(--font-num);
  font-size: 12px;
  color: var(--color-ink);
}
.today-btn {
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-accent);
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-accent-soft);
  box-shadow: inset 0 0 0 1px var(--color-accent-line);
  transition:
    background var(--motion-fast),
    color var(--motion-fast);
}
.today-btn:hover {
  background: var(--color-accent);
  color: var(--color-on-accent);
}
.day-hint {
  font-size: 11px;
  color: var(--color-text-muted);
  line-height: 1.6;
}
.day-cross {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.6;
}
.day-cross i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--pole-movement);
  flex: none;
}

/* ——— 拍照主入口：墨面相机通行证 ——— */
.meal-top {
  display: grid;
  grid-template-columns: 1.3fr 1fr;
  gap: 14px;
  align-items: stretch;
  margin-bottom: 14px;
}
.capture-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 22px;
  border-color: var(--ink-panel-line);
  background:
    radial-gradient(110% 120% at 0% 0%, color-mix(in srgb, var(--pole-movement) 20%, transparent), transparent 64%),
    radial-gradient(90% 110% at 100% 0%, color-mix(in srgb, var(--pole-nutrition) 16%, transparent), transparent 60%),
    var(--gradient-ink-panel);
}
.diet-feedback-slot {
  margin-top: 14px;
}
.hero-copy {
  min-width: 0;
}
.hero-copy h2 {
  margin: 6px 0 0;
  font-family: var(--font-display);
  font-size: 34px;
  font-weight: 700;
  line-height: 1.08;
  letter-spacing: var(--tracking-tight);
}
.hero-copy p {
  margin: 8px 0 0;
  max-width: 560px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ink-panel-muted);
}
.hero-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 12px;
  font-size: 11px;
  color: var(--ink-panel-muted);
}
.hero-copy .hero-fallback {
  font-size: 11px;
  color: var(--ink-panel-muted);
  margin-top: 8px;
}
.mode-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--ink-panel-line);
  background: rgba(255, 255, 255, 0.06);
  font-family: var(--font-family);
  font-size: 11px;
  color: var(--ink-panel-muted);
  font-variant-numeric: tabular-nums;
}
.mode-chip .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ink-panel-muted);
}
.mode-chip.ok {
  color: var(--brand-pole-b-dark);
  border-color: var(--pole-nutrition-line);
  background: color-mix(in srgb, var(--pole-nutrition) 14%, transparent);
}
.mode-chip.ok .dot {
  background: var(--brand-pole-b-dark);
}
.hero-act {
  display: grid;
  gap: 8px;
  flex: none;
  min-width: 200px;
}
.hero-act :deep(button) {
  width: 100%;
}
.manual-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  border-radius: var(--radius-md);
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-panel-muted);
  transition:
    color var(--motion-fast),
    background var(--motion-fast);
}
.manual-link:hover {
  color: var(--brand-pole-b-dark);
  background: rgba(255, 255, 255, 0.06);
}

/* ——— 类别覆盖：今日餐盘 ——— */
.coverage-band {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
  align-content: start;
}
.cov-summary {
  min-width: 0;
}
.cov-title {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  margin-top: 5px;
}
.cov-title h2 {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
  margin: 0;
}
.cov-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 9px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-accent);
}
.cov-link:hover {
  text-decoration: underline;
}
.cov-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px 14px;
}
.cov-list li {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--color-text-muted);
  min-width: 0;
}
.cov-list li i {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-sm);
  box-shadow: inset 0 0 0 1px var(--hair-strong);
  flex: none;
}
.cov-list li.on {
  color: var(--color-text-secondary);
}
.cov-list li.on i {
  background: var(--color-accent);
  box-shadow: none;
}

/* ——— 今日记录 ——— */
.day-grid {
  margin-top: 14px;
}
.today-card {
  min-width: 0;
}
.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 16px 18px 0;
}
.card-head h2 {
  font-size: 18px;
  font-weight: 600;
  letter-spacing: var(--tracking-tight);
  margin: 5px 0 0;
}
.card-head h2 em {
  font-style: normal;
  font-size: 12px;
  font-weight: 400;
  color: var(--color-text-muted);
  margin-left: 6px;
}
.slot-chips {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  padding-top: 2px;
}
.slot-chips span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  font-size: 11px;
  color: var(--color-text-muted);
  background: var(--color-card);
}
.slot-chips span.on {
  color: var(--color-accent);
  border-color: var(--color-accent-line);
  background: var(--color-accent-soft);
}
.slot-chips i {
  font-style: normal;
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 700;
}
.empty-state {
  padding: 32px 20px 28px;
  text-align: center;
}
.empty-mark {
  width: 46px;
  height: 46px;
  margin: 0 auto 12px;
  border-radius: var(--radius-xl);
  display: grid;
  place-items: center;
  background: var(--color-accent-soft);
  color: var(--color-accent);
  box-shadow: inset 0 0 0 1px var(--color-accent-line);
}
.empty-state p {
  font-size: 14px;
  color: var(--color-ink);
  margin: 0 0 5px;
  font-weight: 600;
}
.empty-state small {
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.7;
}
.log-list {
  list-style: none;
  margin: 0;
  padding: 8px 18px 14px;
  display: grid;
}
.log {
  display: flex;
  gap: 10px;
  border-top: 1px dashed var(--color-divider);
  min-width: 0;
}
.log:first-child {
  border-top: 0;
}
.log-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-accent);
  flex: none;
  margin-top: 21px;
}
.log-main {
  flex: 1;
  min-width: 0;
  padding: 13px 0;
}
.log-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.log-time {
  font-family: var(--font-num);
  font-size: 13px;
  font-weight: 600;
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
}
.type-tag {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: 11px;
  font-weight: 700;
  box-shadow: inset 0 0 0 1px var(--color-accent-line);
}
.log-source {
  font-size: 11px;
  color: var(--color-text-muted);
}
.low-flag {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-caution);
  background: var(--color-caution-soft);
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
.confirm-all {
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-accent);
  background: var(--color-accent-soft);
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  box-shadow: inset 0 0 0 1px var(--color-accent-line);
  transition:
    background var(--motion-fast),
    color var(--motion-fast);
}
.confirm-all:hover {
  background: var(--color-accent);
  color: var(--color-on-accent);
}
.head-spacer {
  flex: 1;
  min-width: 8px;
}
.log-actions {
  display: flex;
  gap: 2px;
  flex-wrap: wrap;
}
.log-actions button {
  font-family: inherit;
  font-size: 12px;
  color: var(--color-text-secondary);
  padding: 4px 7px;
  border-radius: var(--radius-sm);
  transition:
    color var(--motion-fast),
    background var(--motion-fast);
}
.log-actions button:hover {
  background: var(--color-neutral-soft);
  color: var(--color-ink);
}
.log-actions button.danger:hover {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}
.log-body {
  display: flex;
  gap: 11px;
  align-items: flex-start;
  margin-top: 9px;
  min-width: 0;
}
.meal-photo {
  flex: none;
  width: 88px;
  display: grid;
  gap: 3px;
  padding: 0;
  border: 0;
  background: transparent;
  font-family: inherit;
  cursor: zoom-in;
  text-align: center;
  border-radius: var(--radius-lg);
}
.meal-photo img {
  width: 88px;
  height: 88px;
  object-fit: cover;
  border-radius: var(--radius-md);
  background: var(--color-divider);
  box-shadow: inset 0 0 0 1px rgba(21, 24, 27, 0.06);
  transition: box-shadow var(--motion-fast);
}
.meal-photo span {
  font-size: 9px;
  line-height: 1.4;
  color: var(--color-text-muted);
}
.meal-photo:hover img,
.meal-photo:focus-visible img {
  box-shadow:
    inset 0 0 0 1px var(--color-accent-line),
    0 0 0 3px rgba(15, 118, 110, 0.18);
}
.meal-photo:focus-visible {
  outline: none;
}
.food-block {
  flex: 1;
  min-width: 0;
  margin-top: 0;
}
.food-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 3px;
}
.food-block-head .detail-label {
  margin-bottom: 0;
}
.food-count {
  font-family: var(--font-num);
  font-size: 11px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.food-rows {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
}
.food-rows li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 0;
  border-top: 1px dashed var(--color-divider);
  font-size: 13px;
  line-height: 1.5;
}
.food-rows li:first-child {
  border-top: 0;
}
.f-name {
  font-weight: 600;
  color: var(--color-ink);
  overflow-wrap: anywhere;
  min-width: 0;
}
.f-cat {
  font-size: 11px;
  color: var(--color-text-muted);
  white-space: nowrap;
}
.f-portion {
  font-family: var(--font-num);
  font-size: 11px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.f-conf {
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-accent);
  background: var(--color-accent-soft);
  padding: 2px 6px;
  border-radius: var(--radius-pill);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.f-conf.low {
  color: var(--color-caution);
  background: var(--color-caution-soft);
  box-shadow: inset 0 0 0 1px rgba(138, 90, 0, 0.18);
}
.f-flag {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-caution);
  border: 1px solid rgba(138, 90, 0, 0.28);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
.f-confirm {
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-accent);
  background: var(--color-accent-soft);
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  box-shadow: inset 0 0 0 1px var(--color-accent-line);
  transition:
    background var(--motion-fast),
    color var(--motion-fast);
}
.f-confirm:hover {
  background: var(--color-accent);
  color: var(--color-on-accent);
}
.f-ok {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-success);
  background: var(--color-success-soft);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
.f-remove {
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-danger);
  background: var(--color-danger-soft);
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  margin-left: auto;
  transition:
    background var(--motion-fast),
    color var(--motion-fast);
}
.f-remove:hover {
  background: var(--color-danger);
  color: var(--color-on-accent);
}
.food-rows li.unsure {
  background: linear-gradient(90deg, var(--color-caution-soft), transparent 72%);
  margin: 0 -6px;
  padding-left: 6px;
  padding-right: 6px;
  border-radius: var(--radius-sm);
}
.log-detail {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--color-divider);
  display: grid;
  gap: 12px;
}
.detail-grid {
  display: grid;
  grid-template-columns: 1.2fr 1.1fr 0.8fr;
  gap: 16px;
}
.detail-label {
  display: block;
  font-family: var(--font-num);
  font-size: 11px;
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
  color: var(--color-text-muted);
  margin-bottom: 5px;
}
.detail-grid p {
  font-size: 12px;
  line-height: 1.65;
  color: var(--color-text-secondary);
  margin: 0 0 5px;
}
.detail-grid p:last-child {
  margin-bottom: 0;
}
.detail-grid .warn {
  color: var(--color-caution);
}
.detail-grid .muted,
.muted {
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.7;
}
.energy-line {
  font-variant-numeric: tabular-nums;
}
.type-edit {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.type-edit select {
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  font-size: 13px;
  font-family: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
}
.type-edit span {
  font-size: 11px;
  color: var(--color-text-muted);
}
/* ——— 时间线与说明 ——— */
.timeline {
  margin-top: 14px;
}
.tl {
  list-style: none;
  margin: 12px 0 0;
  padding: 0 18px 16px;
  display: grid;
  gap: 2px;
}
.tl li {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px dashed var(--color-divider);
}
.tl li:last-child {
  border-bottom: 0;
}
.tl-time {
  font-family: var(--font-num);
  font-size: 12px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  min-width: 44px;
}
.tl-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  margin-top: 5px;
  flex: none;
}
.tl li.meal .tl-dot {
  background: var(--color-accent);
}
.tl li.train .tl-dot {
  background: transparent;
  box-shadow: inset 0 0 0 2px var(--color-accent-strong);
}
.tl-body {
  flex: 1;
}
.tl-body strong,
.tl-body small {
  display: block;
}
.tl-body strong {
  font-size: 14px;
  color: var(--color-ink);
}
.tl-body small {
  font-size: 12px;
  color: var(--color-text-muted);
  margin-top: 3px;
  line-height: 1.6;
}

@media (max-width: 1099px) {
  .coverage-band {
    grid-template-columns: 1fr;
    gap: 14px;
  }
  .detail-grid {
    grid-template-columns: 1fr 1fr;
  }
}
@media (max-width: 767px) {
  .day-nav {
    gap: 6px;
    padding: 8px 10px;
  }
  .date-input {
    flex: 1;
    min-width: 0;
  }
  .day-hint {
    flex-basis: 100%;
    font-size: 11px;
  }
  .day-cross {
    margin-left: 0;
    flex-basis: 100%;
    font-size: 11px;
  }
  .capture-hero {
    flex-direction: column;
    align-items: stretch;
    gap: 16px;
    padding: 18px;
  }
  .hero-act {
    min-width: 0;
  }
  .card-head {
    padding: 14px 14px 0;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .log-list {
    padding: 6px 14px 12px;
  }
  .log {
    gap: 8px;
  }
  .head-spacer {
    display: none;
  }
  .log-actions {
    width: 100%;
    margin-left: 0;
    justify-content: flex-start;
    border-top: 1px dashed var(--color-divider);
    padding-top: 4px;
    margin-top: 2px;
  }
  .meal-photo {
    width: 72px;
  }
  .meal-photo img {
    width: 72px;
    height: 72px;
  }
  .detail-grid {
    grid-template-columns: 1fr;
    gap: 12px;
  }
  .coverage-band {
    padding: 16px 14px;
  }
  .cov-title b {
    font-size: 34px;
  }
  .cov-list {
    grid-template-columns: 1fr 1fr;
    gap: 7px 12px;
  }
  .tl {
    padding: 10px 14px 14px;
  }
  .meal-top {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 1099px) {
  .meal-top {
    grid-template-columns: 1fr;
  }
}
</style>
