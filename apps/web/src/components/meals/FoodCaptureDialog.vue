<template>
  <Teleport to="body">
    <div v-if="open" class="scrim" @click.self="requestClose">
      <div ref="dlgEl" class="dlg" role="dialog" aria-modal="true" aria-labelledby="food-log-title" tabindex="-1">
        <header class="dlg-head">
          <div>
            <span class="micro">{{ eyebrow }}</span>
            <h2 id="food-log-title">{{ heading }}</h2>
          </div>
          <button class="x" type="button" aria-label="关闭" @click="requestClose">✕</button>
        </header>

        <div class="dlg-body">
          <!-- 拍照 / 选图 -->
          <template v-if="view === 'capture'">
            <div v-if="!cameraActive" class="capture-stage" aria-hidden="true">
              <span class="stage-corner tl"></span>
              <span class="stage-corner br"></span>
              <span class="stage-aperture"><Camera :size="30" /></span>
              <span class="stage-copy">
                <b>一拍即记</b>
                <small>本机压缩 · 识别结果可逐项确认</small>
              </span>
            </div>

            <div v-if="mode && !statusLoading" class="privacy" :class="{ upload: mode === 'cloud' }">
              <ShieldCheck :size="18" />
              <div>
                <strong>{{ mode === 'cloud' ? '这张照片会发送到模型服务' : '照片只在本机识别' }}</strong>
                <p v-if="mode === 'cloud'">{{ cloudModelLabel }}。确认后可发送压缩照片进行识别。</p>
                <p v-else>支持 {{ LOCAL_CLASS_COUNT }} 种常见食物，照片不会上传。</p>
              </div>
            </div>

            <div v-if="statusLoading" class="state checking" role="status">
              <span class="spin" aria-hidden="true"></span>
              <p>正在检查 AI 识别服务…</p>
            </div>

            <template v-else>
              <div v-if="!cloudAvailable" class="fallback-row">
                <span role="status">{{ cloudStatusMessage }}</span>
                <button type="button" class="text-btn" @click="loadStatus">重新检查</button>
              </div>

              <div class="mode-tabs" role="group" aria-label="选择识别方式">
                <button
                  type="button"
                  :class="{ on: mode === 'cloud' }"
                  :aria-pressed="mode === 'cloud'"
                  :disabled="!cloudAvailable"
                  @click="setMode('cloud')"
                >
                  AI 识别
                </button>
                <button
                  type="button"
                  :class="{ on: mode === 'local' }"
                  :aria-pressed="mode === 'local'"
                  @click="setMode('local')"
                >
                  本机识别 · {{ LOCAL_CLASS_COUNT }} 种食物
                </button>
              </div>

              <label v-if="mode === 'cloud'" class="consent">
                <input v-model="consent" type="checkbox" />
                <span>我了解这张照片会发送到上述识别服务用于本次识别</span>
              </label>

              <div v-if="cameraActive" class="camera">
                <video ref="videoEl" autoplay playsinline muted aria-label="相机预览"></video>
                <div class="camera-actions">
                  <BaseButton :icon="Camera" @click="captureFrame">拍摄</BaseButton>
                  <BaseButton variant="secondary" @click="stopCamera">关闭相机</BaseButton>
                </div>
              </div>

              <div v-if="pendingImage" class="pending">
                <img :src="pendingImage" alt="待识别的食物照片" class="pending-img" />
                <div class="pending-actions">
                  <BaseButton size="lg" :disabled="blocked" @click="analyzePending">识别这张照片</BaseButton>
                  <button type="button" class="text-btn" @click="clearPending">换一张</button>
                </div>
              </div>

              <div v-else-if="mode" class="capture-actions">
                <BaseButton size="lg" :icon="Camera" tone="nutrition" :disabled="blocked" @click="startCamera"
                  >拍照</BaseButton
                >
                <BaseButton variant="secondary" size="lg" :icon="Image" :disabled="blocked" @click="pickFile"
                  >选择图片</BaseButton
                >
              </div>

              <p v-if="mode === 'cloud' && !consent" class="fine center">勾选上面的说明后才能识别。</p>

              <p v-if="cameraError" class="alert" role="alert">
                {{ cameraError }}
                <span>可以改为「选择图片」或「手动补录」。</span>
              </p>
            </template>

            <div class="fallback-row">
              <button type="button" class="text-btn" @click="startManual">手动补录</button>
            </div>

            <input ref="fileEl" type="file" accept="image/*" class="file-input" :disabled="blocked" @change="onFile" />
          </template>

          <!-- 处理中 -->
          <div v-else-if="view === 'analyzing'" class="state processing" aria-live="polite">
            <img v-if="prepared" :src="prepared" alt="正在识别的食物照片" class="processing-img" />
            <span class="spin" aria-hidden="true"></span>
            <p>
              {{
                processingStage === 'reading'
                  ? '正在读取并压缩照片…'
                  : mode === 'cloud'
                    ? '正在请求模型识别食物…'
                    : '正在本机识别食物…'
              }}
            </p>
            <small v-if="processingStage === 'reading'">正在本机压缩照片…</small>
            <small v-else-if="mode === 'cloud'">照片只用于本次识别，不保存；可随时取消。</small>
            <small v-else>首次需加载约 6.9 MB 模型，照片不会上传。</small>
            <button type="button" class="text-btn processing-cancel" @click="cancelProcessing">取消识别</button>
          </div>

          <!-- 失败 -->
          <div v-else-if="view === 'error'" class="state err" role="alert">
            <p>{{ analysisError }}</p>
            <ul v-if="warnings.length" class="warns">
              <li v-for="w in warnings" :key="w">{{ w }}</li>
            </ul>
            <div class="err-actions">
              <BaseButton
                v-if="prepared && (mode !== 'local' || analysisErrorCode !== 'empty')"
                size="sm"
                :icon="RotateCcw"
                @click="retry"
                >重试识别</BaseButton
              >
              <BaseButton v-if="mode === 'cloud' && prepared" variant="secondary" size="sm" @click="useLocal"
                >改用本机识别</BaseButton
              >
              <BaseButton variant="secondary" size="sm" @click="backToCapture">换一张</BaseButton>
              <BaseButton variant="ghost" size="sm" :icon="PenLine" @click="startManual">手动补录</BaseButton>
            </div>
            <small v-if="mode === 'cloud'"
              >如果设置页的模型不支持图片输入，请换一个支持图片的模型，或改用本机识别/手动补录。</small
            >
          </div>

          <!-- 结果 / 手动补录 -->
          <template v-else>
            <div class="result-top">
              <img v-if="!isManual && prepared" :src="prepared" alt="本次识别的照片（不保存）" class="thumb" />
              <div class="result-meta">
                <div class="type-row">
                  <span class="type-badge">{{ MEAL_TYPE_LABELS[mealType] }}</span>
                  <span class="type-note">{{ isManual ? '手动补录' : `按拍摄时间 ${mealTime} 自动判断` }}</span>
                  <button type="button" class="text-btn" @click="typeEditing = !typeEditing">
                    {{ typeEditing ? '收起' : '修改餐次' }}
                  </button>
                </div>
                <div v-if="typeEditing" class="type-pick" role="group" aria-label="修改餐次">
                  <button
                    v-for="opt in MEAL_TYPE_OPTIONS"
                    :key="opt.id"
                    type="button"
                    :class="{ on: mealType === opt.id }"
                    :aria-pressed="mealType === opt.id"
                    @click="mealType = opt.id"
                  >
                    {{ opt.label }}
                  </button>
                </div>
                <p class="fine">
                  {{
                    isManual
                      ? '只填名称也能保存；份量留空记为部分记录。'
                      : `识别来源：${recognizedModel}。低置信度项已标出，可展开修改。`
                  }}
                </p>
              </div>
            </div>

            <ul v-if="warnings.length" class="warns">
              <li v-for="w in warnings" :key="w">{{ w }}</li>
            </ul>

            <div class="items-head">
              <span>{{ isManual ? '食物' : '识别结果' }} · {{ filledItems.length }} 项</span>
              <button type="button" class="text-btn" @click="editorOpen = !editorOpen">
                {{ editorOpen ? '收起修改' : '修改' }}
              </button>
            </div>

            <ul v-if="!editorOpen" class="result-items">
              <li v-for="(item, index) in filledItems" :key="index" :class="{ unsure: item.uncertain }">
                <span class="nm">{{ item.foodName }}</span>
                <span class="cat">{{ item.category }}</span>
                <span class="portion">{{ portionText(item) }}</span>
                <span v-if="item.uncertain" class="flag">待确认</span>
                <button v-if="item.uncertain" type="button" class="text-btn confirm-item" @click="confirmItem(item)">
                  确认无误
                </button>
                <span v-else-if="wasUnsure(item)" class="flag ok">已确认</span>
                <span v-if="showEnergyEstimate && item.nutrition" class="energy">
                  模型粗估 {{ item.nutrition.low }}–{{ item.nutrition.high }} kcal
                </span>
                <button
                  v-if="items.length > 1"
                  type="button"
                  class="text-btn remove-item"
                  :aria-label="`删除识别错误的${item.foodName || '这一项'}`"
                  @click="removeResultItem(item)"
                >
                  删除
                </button>
              </li>
            </ul>

            <div v-else class="editor">
              <div v-for="(item, index) in items" :key="index" class="edit-row">
                <input
                  v-model="item.foodName"
                  type="text"
                  class="e-name"
                  :placeholder="index === 0 ? '例如：燕麦粥' : '食物名称'"
                  :aria-label="`第 ${index + 1} 项食物名称`"
                  @input="onName(item)"
                />
                <select
                  v-model="item.category"
                  class="e-cat"
                  :aria-label="`第 ${index + 1} 项类别`"
                  @change="onCategory(item)"
                >
                  <option v-for="c in FOOD_CATEGORIES" :key="c" :value="c">{{ c }}</option>
                </select>
                <input
                  v-model.number="item.portionSize"
                  type="number"
                  min="0"
                  step="any"
                  class="e-size"
                  placeholder="份量"
                  :aria-label="`第 ${index + 1} 项份量`"
                  @input="dropNutrition(item)"
                />
                <select v-model="item.portionUnit" class="e-unit" :aria-label="`第 ${index + 1} 项单位`">
                  <option v-for="u in UNIT_OPTIONS" :key="u" :value="u">{{ u }}</option>
                </select>
                <button
                  type="button"
                  class="e-del"
                  :disabled="items.length === 1"
                  :aria-label="`删除第 ${index + 1} 项`"
                  @click="removeRow(index)"
                >
                  <X :size="15" />
                </button>
                <span v-if="item.source === 'photo'" class="e-meta">
                  照片识别{{ item.uncertain ? ' · 待确认' : wasUnsure(item) ? ' · 已确认' : '' }}
                  <button
                    v-if="item.uncertain"
                    type="button"
                    class="text-btn inline-confirm"
                    @click="confirmItem(item)"
                  >
                    确认无误
                  </button>
                </span>
              </div>
              <button type="button" class="add-row" @click="addRow"><Plus :size="15" /> 再加一项</button>
            </div>

            <label v-if="!isManual && prepared" class="save-photo">
              <input v-model="saveThumb" type="checkbox" />
              <span>
                <b>在记录里显示这张照片</b>
                <small>仅存本机，并作为以后记录的默认。</small>
              </span>
            </label>

            <div class="summary">
              <p v-if="filledItems.length">
                <strong>本餐类别</strong>
                <span>{{ categoriesText }}</span>
              </p>
              <p v-if="uncertainNames.length">
                <strong>待确认</strong>
                <span>{{ uncertainNames.join('、') }}</span>
              </p>
              <p v-if="noPortionCount">
                <strong>份量</strong>
                <span>{{ noPortionCount }} 项没有估份量，保存后记为「部分记录」</span>
              </p>
              <p v-if="missingToday.length">
                <strong>{{ isTodayDate ? '今天' : '当天' }}仍缺</strong>
                <span>{{ missingToday.join('、') }}</span>
              </p>
              <p v-if="showEnergyEstimate && modelEnergyTotal">
                <strong>模型粗估</strong>
                <span>{{ modelEnergyTotal }}（仅供参考）</span>
              </p>
              <p v-else-if="!showEnergyEstimate && !isManual && hasAnyNutrition" class="summary-note">
                开启热量粗估后才会显示营养区间。
              </p>
            </div>

            <p v-if="formError" class="error" role="alert">{{ formError }}</p>
            <p class="fine">
              {{
                saveThumb && !isManual ? '保存后本机保留识别结果、缩略图和原图。' : '保存后只保留识别结果，不保存照片。'
              }}
            </p>
          </template>
        </div>

        <footer v-if="view === 'result' || view === 'manual'" class="dlg-foot">
          <BaseButton v-if="!isManual" variant="ghost" @click="backToCapture">重新拍</BaseButton>
          <span class="spacer"></span>
          <BaseButton variant="secondary" @click="requestClose">取消</BaseButton>
          <BaseButton :icon="Check" :disabled="saving || !filledItems.length" @click="save">
            {{ saving ? '保存中…' : '保存记录' }}
          </BaseButton>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Camera, Check, Image, PenLine, Plus, RotateCcw, ShieldCheck, X } from 'lucide-vue-next'
import BaseButton from '@/components/common/BaseButton.vue'
import { useAppStore } from '@/stores/app'
import type { FoodCategory, Meal, MealType, ModelEnergyEstimate } from '@/types/domain'
import {
  FOOD_CATEGORIES,
  MEAL_TYPE_LABELS,
  MEAL_TYPE_OPTIONS,
  inferMealType,
  isMixed,
  suggestCategory
} from '@/services/mealRules'
import { UNIT_GRAMS } from '@/services/foodComposition'
import {
  FoodRecognitionError,
  LOCAL_CLASS_COUNT,
  LOCAL_MODEL_LABEL,
  LOW_CONFIDENCE,
  canvasToJpegDataUrl,
  dataUrlToBlob,
  makeFoodThumbnail,
  prepareFoodPhoto,
  recognizeFoodWithModel,
  recognizeLocally
} from '@/services/foodRecognition'
import type {
  FoodRecognitionResult,
  RecognitionErrorCode,
  RecognitionProvider,
  RecognizedFood
} from '@/services/foodRecognition'
import { canUseLlm, usingDefault } from '@/services/llm'
import { saveMealPhoto } from '@/services/mealPhotos'
import { lockBodyScroll, unlockBodyScroll } from '@/services/scrollLock'
import { toISODate } from '@/utils/time'
import { newId } from '@/utils/id'

type View = 'capture' | 'analyzing' | 'result' | 'error' | 'manual'

interface EditableItem {
  foodName: string
  category: FoodCategory
  portionSize: number | ''
  portionUnit: string
  source: 'photo' | 'manual'
  confidence?: number
  uncertain: boolean
  userConfirmed: boolean
  nutrition?: ModelEnergyEstimate
  catAuto: boolean
}

const props = defineProps<{
  open: boolean
  /** 页面当前展示的日期；保存时写进同一天，保证马上出现在今日列表 */
  date: string
  initialView: 'capture' | 'manual'
  /** 从"早餐 / 午餐 / 晚餐"某一格点进来时指定餐次；不传则按当前时间推断 */
  initialMealType?: MealType | null
  /** 外部已经准备好的一张图（例如助手附件）：打开后先展示，确认同意后直接识别 */
  initialImage?: { dataUrl: string } | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'saved', meal: Meal): void
}>()

const store = useAppStore()
const UNIT_OPTIONS = Object.keys(UNIT_GRAMS)

const view = ref<View>('capture')
const statusLoading = ref(false)
const mode = ref<RecognitionProvider | null>(null)
const consent = ref(false)
/** 外部传入、等待确认后识别的图片（助手附件）；为空时走拍照/选图 */
const pendingImage = ref('')
const cameraActive = ref(false)
const cameraError = ref('')
const analysisError = ref('')
const analysisErrorCode = ref<RecognitionErrorCode | null>(null)
const warnings = ref<string[]>([])
const prepared = ref('')
const items = ref<EditableItem[]>([])
const mealType = ref<MealType>('snack')
const mealTime = ref('')
const typeEditing = ref(false)
const editorOpen = ref(false)
const formError = ref('')
const saving = ref(false)
const processingStage = ref<'reading' | 'model'>('model')
const recognized = ref<FoodRecognitionResult | null>(null)
/** 上传文件保留原 File；相机拍摄保留原始 data URL。仅在本机存 IndexedDB，不上传。 */
const originalPhoto = ref<Blob | string | null>(null)
let activeRequest: AbortController | null = null
const isManual = computed(() => view.value === 'manual')
/** 绑定到隐私偏好：结果页勾选/取消也会成为以后记录的默认 */
const saveThumb = computed({
  get: () => store.privacy.saveFoodPhotoLocally,
  set: (value: boolean) => store.updatePrivacy({ saveFoodPhotoLocally: value })
})

const videoEl = ref<HTMLVideoElement | null>(null)
const fileEl = ref<HTMLInputElement | null>(null)
const dlgEl = ref<HTMLElement | null>(null)
let stream: MediaStream | null = null
let runId = 0
let scrollLock: symbol | null = null

const cloudAvailable = computed(() => canUseLlm(store.llmConfig, store.llmDefault))
const cloudModelLabel = computed(() => {
  if (usingDefault(store.llmConfig)) {
    return store.llmDefault.model ? `${store.llmDefault.model}（服务端默认）` : '服务端默认模型'
  }
  const name = store.llmConfig.model || '设置页模型'
  let host = ''
  try {
    host = new URL(store.llmConfig.baseUrl).host
  } catch {
    /* 没填完整时只显示模型名 */
  }
  return host ? `${name}（${host}）` : name
})
const blocked = computed(() => statusLoading.value || !mode.value || (mode.value === 'cloud' && !consent.value))
const cloudStatusMessage = computed(() => {
  if (store.llmDefault.route === 'ok') return '尚未配置 AI 识别服务。'
  if (store.llmDefault.route === 'spa-fallback') return '当前站点未接通 AI 识别服务。'
  return '暂时连不上 AI 识别服务。'
})
const isTodayDate = computed(() => props.date === toISODate(new Date()))
const showEnergyEstimate = computed(() => store.privacy.showEnergyEstimate)
const recognizedModel = computed(() => {
  if (!recognized.value) return ''
  return recognized.value.provider === 'cloud' ? `模型识别 · ${recognized.value.model}` : LOCAL_MODEL_LABEL
})

const heading = computed(() => {
  if (view.value === 'capture') return '记录饮食'
  if (view.value === 'analyzing') return '正在识别'
  if (view.value === 'error') return '这次没有识别成功'
  if (view.value === 'manual') return '手动补录'
  return '确认这一餐'
})
const eyebrow = computed(() => {
  if (view.value === 'manual') return '手动记录'
  if (view.value === 'error') return '识别失败'
  return '拍照记录'
})

const filledItems = computed(() => items.value.filter(i => i.foodName.trim()))
const categories = computed(() => {
  const present = new Set(filledItems.value.map(i => i.category))
  return FOOD_CATEGORIES.filter(c => present.has(c))
})
const categoriesText = computed(() => categories.value.join('、') || '未识别')
const uncertainNames = computed(() =>
  filledItems.value
    .filter(i => !i.userConfirmed && (i.uncertain || i.category === '其他' || isMixed(i.foodName)))
    .map(i => i.foodName.trim())
)
const noPortionCount = computed(() => filledItems.value.filter(i => i.portionSize === '').length)
const hasAnyNutrition = computed(() => filledItems.value.some(i => !!i.nutrition))
const modelEnergyTotal = computed(() => {
  const list = filledItems.value.map(i => i.nutrition).filter((n): n is ModelEnergyEstimate => !!n)
  if (!list.length) return ''
  const low = list.reduce((s, n) => s + n.low, 0)
  const high = list.reduce((s, n) => s + n.high, 0)
  return `${low}–${high} kcal`
})
const missingToday = computed(() => {
  if (!filledItems.value.length) return []
  const dayCategories = new Set(
    store.meals.filter(m => m.date === props.date).flatMap(m => m.items.map(i => i.category))
  )
  for (const c of categories.value) dayCategories.add(c)
  return FOOD_CATEGORIES.slice(0, 8).filter(c => !dayCategories.has(c))
})

watch(
  () => props.open,
  open => {
    if (open) reset()
    else cleanup()
  }
)

onBeforeUnmount(cleanup)

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') requestClose()
}

function cleanup() {
  runId++
  activeRequest?.abort()
  activeRequest = null
  stopCamera()
  // 关闭即释放这次识别的照片与结果，不在内存里继续留着
  prepared.value = ''
  pendingImage.value = ''
  originalPhoto.value = null
  items.value = []
  recognized.value = null
  warnings.value = []
  processingStage.value = 'model'
  window.removeEventListener('keydown', onKeydown)
  unlockBodyScroll(scrollLock)
  scrollLock = null
}

function reset() {
  cleanup()
  scrollLock = lockBodyScroll()
  window.addEventListener('keydown', onKeydown)
  view.value = props.initialView === 'manual' ? 'manual' : 'capture'
  statusLoading.value = false
  mode.value = null
  consent.value = false
  cameraError.value = ''
  analysisError.value = ''
  warnings.value = []
  prepared.value = ''
  items.value = []
  typeEditing.value = false
  editorOpen.value = false
  formError.value = ''
  saving.value = false
  recognized.value = null
  pendingImage.value = props.initialView === 'manual' ? '' : (props.initialImage?.dataUrl ?? '')
  const at = new Date()
  mealTime.value = clockTime(at)
  mealType.value = props.initialMealType ?? inferMealType(at)
  if (props.initialView === 'manual') {
    editorOpen.value = true
    items.value = [blankItem()]
  } else {
    void loadStatus()
  }
  nextTick(() => dlgEl.value?.focus())
}

async function loadStatus() {
  const session = ++runId
  stopCamera()
  statusLoading.value = true
  if (usingDefault(store.llmConfig) && !store.llmDefault.available) {
    await store.refreshLlmStatus()
  }
  if (!props.open || session !== runId) return
  if (!mode.value && cloudAvailable.value) mode.value = 'cloud'
  statusLoading.value = false
}

function setMode(next: RecognitionProvider) {
  if (next === 'cloud' && !cloudAvailable.value) return
  if (mode.value === next) return
  runId++
  stopCamera()
  cameraError.value = ''
  consent.value = false
  mode.value = next
}

function startManual() {
  runId++
  statusLoading.value = false
  stopCamera()
  originalPhoto.value = null
  view.value = 'manual'
  editorOpen.value = true
  typeEditing.value = false
  warnings.value = []
  analysisError.value = ''
  formError.value = ''
  prepared.value = ''
  recognized.value = null
  const at = new Date()
  mealTime.value = clockTime(at)
  mealType.value = props.initialMealType ?? inferMealType(at)
  if (!items.value.length) items.value = [blankItem()]
}

function blankItem(): EditableItem {
  return {
    foodName: '',
    category: '其他',
    portionSize: '',
    portionUnit: '份',
    source: 'manual',
    uncertain: false,
    userConfirmed: true,
    catAuto: true
  }
}

function onName(item: EditableItem) {
  // 用户改了名称，模型给的营养与置信度就不再对应当前这一项
  if (item.source === 'photo') {
    item.nutrition = undefined
    item.confidence = undefined
    item.uncertain = false
    item.userConfirmed = true
  }
  if (!item.catAuto) return
  item.category = suggestCategory(item.foodName) ?? '其他'
}

function onCategory(item: EditableItem) {
  item.catAuto = false
  if (item.category !== '其他') item.uncertain = false
  item.userConfirmed = true
}

/** 低置信度 / 类别只能落"其他"的条目，允许用户看一眼后直接确认 */
function confirmItem(item: EditableItem) {
  item.userConfirmed = true
  item.uncertain = false
}

/** 模型认错的条目直接删掉；至少保留一行，避免结果页变成空列表 */
function removeResultItem(item: EditableItem) {
  if (items.value.length <= 1) return
  const index = items.value.indexOf(item)
  if (index !== -1) items.value.splice(index, 1)
}

/** 确认过的条目仍显示"已确认"，让低置信度不再看起来像没处理 */
function wasUnsure(item: EditableItem): boolean {
  return (
    item.userConfirmed &&
    item.source === 'photo' &&
    (item.category === '其他' ||
      isMixed(item.foodName) ||
      (item.confidence !== undefined && item.confidence < LOW_CONFIDENCE))
  )
}

function dropNutrition(item: EditableItem) {
  item.nutrition = undefined
}

function addRow() {
  items.value.push(blankItem())
}

function removeRow(index: number) {
  if (items.value.length > 1) items.value.splice(index, 1)
}

function itemFromRecognized(food: RecognizedFood): EditableItem {
  return {
    foodName: food.foodName,
    category: food.category,
    portionSize: food.portionSize ?? '',
    portionUnit: food.portionUnit ?? '份',
    source: 'photo',
    confidence: food.confidence,
    uncertain: food.uncertain,
    userConfirmed: false,
    nutrition: food.nutrition,
    catAuto: false
  }
}

function portionText(item: EditableItem): string {
  return item.portionSize === '' ? '份量未估' : `${item.portionSize}${item.portionUnit}`
}

function clockTime(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function pickFile() {
  if (blocked.value) return
  fileEl.value?.click()
}

/** 识别外部带进来的那张图（已由助手压缩成 data URL） */
function analyzePending() {
  if (blocked.value || !pendingImage.value) return
  void analyze(pendingImage.value)
}

function clearPending() {
  pendingImage.value = ''
}

async function onFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || blocked.value) return
  const session = ++runId
  originalPhoto.value = file
  prepared.value = ''
  pendingImage.value = ''
  analysisError.value = ''
  warnings.value = []
  recognized.value = null
  items.value = []
  formError.value = ''
  processingStage.value = 'reading'
  view.value = 'analyzing'
  // 先让“正在读取”画出来，再开始解码大图
  await nextTick()
  try {
    const dataUrl = await withTimeout(prepareFoodPhoto(file), 20_000, '读取这张照片超时，请换一张或先压缩图片再试。')
    if (!props.open || session !== runId) return
    await analyze(dataUrl)
  } catch (err) {
    if (!props.open || session !== runId) return
    fail(err)
  }
}

function withTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new FoodRecognitionError(message, 'image')), ms)
    task.then(
      value => {
        window.clearTimeout(timer)
        resolve(value)
      },
      error => {
        window.clearTimeout(timer)
        reject(error)
      }
    )
  })
}

async function startCamera() {
  if (blocked.value) return
  cameraError.value = ''
  analysisError.value = ''
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraError.value = '这个浏览器或页面环境不支持直接调用相机（需要 HTTPS 或 localhost）。'
    return
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 1280 } },
      audio: false
    })
    if (!props.open) {
      stopCamera()
      return
    }
    cameraActive.value = true
    await nextTick()
    if (videoEl.value) {
      videoEl.value.srcObject = stream
      await videoEl.value.play()
    }
  } catch (err) {
    stopCamera()
    const name = (err as DOMException)?.name || ''
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      cameraError.value = '相机权限被拒绝，无法拍照。'
    } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      cameraError.value = '没有找到可用的相机。'
    } else if (name === 'NotReadableError') {
      cameraError.value = '相机被其他应用占用，暂时打不开。'
    } else {
      cameraError.value = `无法打开相机${name ? `（${name}）` : ''}。`
    }
  }
}

function stopCamera() {
  stream?.getTracks().forEach(t => t.stop())
  stream = null
  cameraActive.value = false
  if (videoEl.value) videoEl.value.srcObject = null
}

async function captureFrame() {
  if (blocked.value) return
  const video = videoEl.value
  if (!video || !video.videoWidth || !video.videoHeight) {
    cameraError.value = '相机画面还没准备好，请稍等一秒再拍。'
    return
  }
  const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    cameraError.value = '浏览器无法生成这张照片，请改用「选择图片」。'
    return
  }
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
  const session = ++runId
  stopCamera()
  try {
    // toDataURL 是同步编码，手机上会卡住整页；改用异步 toBlob
    const dataUrl = await withTimeout(
      canvasToJpegDataUrl(canvas, 0.85),
      10_000,
      '照片编码超时，请重试或改用「选择图片」。'
    )
    if (!props.open || session !== runId) return
    originalPhoto.value = dataUrl
    void analyze(dataUrl)
  } catch (err) {
    if (!props.open || session !== runId) return
    cameraError.value =
      err instanceof FoodRecognitionError ? err.message : '浏览器无法生成这张照片，请改用「选择图片」。'
  }
}

async function analyze(dataUrl: string) {
  if (blocked.value) return
  activeRequest?.abort()
  const controller = new AbortController()
  activeRequest = controller
  prepared.value = dataUrl
  analysisError.value = ''
  warnings.value = []
  formError.value = ''
  recognized.value = null
  processingStage.value = 'model'
  const at = new Date()
  mealTime.value = clockTime(at)
  mealType.value = inferMealType(at)
  typeEditing.value = false
  editorOpen.value = false
  view.value = 'analyzing'
  const id = ++runId
  try {
    const result =
      mode.value === 'cloud'
        ? await recognizeFoodWithModel(dataUrl, store.llmConfig, controller.signal)
        : await recognizeLocally(dataUrl, controller.signal)
    if (id !== runId) return
    recognized.value = result
    items.value = result.items.map(itemFromRecognized)
    warnings.value = result.warnings
    view.value = 'result'
  } catch (err) {
    if (id !== runId) return
    fail(err)
  } finally {
    if (activeRequest === controller) activeRequest = null
  }
}

function cancelProcessing() {
  runId++
  activeRequest?.abort()
  activeRequest = null
  stopCamera()
  prepared.value = ''
  originalPhoto.value = null
  analysisError.value = ''
  warnings.value = []
  recognized.value = null
  items.value = []
  formError.value = ''
  processingStage.value = 'model'
  view.value = 'capture'
}

function fail(err: unknown) {
  analysisErrorCode.value = err instanceof FoodRecognitionError ? err.code : null
  if (err instanceof FoodRecognitionError) {
    analysisError.value = err.message
    warnings.value = err.warnings
  } else {
    analysisError.value = `识别失败：${(err as Error)?.message || '未知错误'}`
    warnings.value = []
  }
  view.value = 'error'
}

function retry() {
  if (!prepared.value) return
  void analyze(prepared.value)
}

function useLocal() {
  mode.value = 'local'
  if (!prepared.value) {
    backToCapture()
    return
  }
  void analyze(prepared.value)
}

function backToCapture() {
  stopCamera()
  activeRequest?.abort()
  activeRequest = null
  runId++
  processingStage.value = 'model'
  view.value = 'capture'
  cameraError.value = ''
  analysisError.value = ''
  warnings.value = []
  prepared.value = ''
  originalPhoto.value = null
  recognized.value = null
  items.value = []
  formError.value = ''
  typeEditing.value = false
  editorOpen.value = false
  if (mode.value === 'cloud' && !cloudAvailable.value) mode.value = null
  if (!mode.value) void loadStatus()
}

function requestClose() {
  stopCamera()
  activeRequest?.abort()
  activeRequest = null
  originalPhoto.value = null
  runId++
  emit('close')
}

async function save() {
  if (saving.value) return
  formError.value = ''
  const list = filledItems.value
  if (!list.length) {
    formError.value = '至少保留一项食物名称，才能保存记录。'
    return
  }
  const normalized = list.map(i => {
    const size = i.portionSize === '' ? undefined : Number(i.portionSize)
    const validSize = size !== undefined && Number.isFinite(size) && size > 0 ? size : undefined
    return {
      foodName: i.foodName.trim(),
      category: i.category,
      portionSize: validSize,
      portionUnit: validSize !== undefined ? i.portionUnit : undefined,
      source: i.source,
      photoConfidence: i.confidence,
      uncertain: i.uncertain,
      userConfirmed: i.userConfirmed,
      modelEnergy: i.nutrition
    }
  })
  saving.value = true
  let photoThumb: string | undefined
  let thumbFailed = false
  if (!isManual.value && prepared.value && saveThumb.value) {
    try {
      const thumb = await withTimeout(makeFoodThumbnail(prepared.value), 5_000, '缩略图生成超时')
      // 256px JPEG 正常只有几 KB；异常大时不往 localStorage 里塞
      if (thumb.length <= 120_000) photoThumb = thumb
      else thumbFailed = true
    } catch {
      thumbFailed = true
    }
  }
  if (!props.open) {
    saving.value = false
    return
  }
  const photoId = photoThumb && originalPhoto.value ? newId() : undefined
  let meal: Meal
  try {
    meal = store.addMeal({
      date: props.date,
      mealType: mealType.value,
      time: mealTime.value,
      items: normalized,
      photoThumb,
      photoId
    })
  } catch (err) {
    saving.value = false
    formError.value = `保存失败：${(err as Error)?.message || '未知错误'}`
    return
  }
  let originalFailed = false
  if (photoId && originalPhoto.value) {
    try {
      const source = originalPhoto.value
      const blob = typeof source === 'string' ? dataUrlToBlob(source) : source
      await withTimeout(saveMealPhoto(photoId, blob), 10_000, '原图保存超时')
    } catch {
      originalFailed = true
    }
  }
  saving.value = false
  if (thumbFailed) {
    store.showToast({
      type: 'warning',
      title: '缩略图没有保存成功',
      message: '本次只保存了识别结果，可以稍后在设置里关闭或重试照片缩略图',
      duration: 4000
    })
  } else if (originalFailed) {
    store.showToast({
      type: 'warning',
      title: '原图没有保存成功',
      message: '记录仍然保存了，点缩略图时只能先看缩略图',
      duration: 4000
    })
  }
  emit('saved', meal)
  emit('close')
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
  width: min(760px, 100%);
  max-height: min(88vh, 940px);
  display: flex;
  flex-direction: column;
  background: var(--color-card);
  border-radius: var(--radius-2xl);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-modal);
  overflow: hidden;
  outline: none;
}
.dlg-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 22px 24px 14px;
  border-bottom: 1px solid var(--color-divider);
}
.dlg-head h2 {
  font-family: var(--font-display);
  font-size: 34px;
  font-weight: 700;
  line-height: 1.05;
  margin: 6px 0 0;
  letter-spacing: var(--tracking-display);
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
.dlg-body {
  overflow-y: auto;
  padding: 18px 24px 22px;
  flex: 1;
  min-height: 0;
  display: grid;
  gap: 14px;
  align-content: start;
}

/* 取景器提示条：让“拍照记录”在打开相机前就已经有相机感 */
.capture-stage {
  position: relative;
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 112px;
  padding: 18px;
  border: 1px solid var(--ink-panel-line);
  border-radius: var(--radius-lg);
  background:
    radial-gradient(100% 120% at 0% 0%, color-mix(in srgb, var(--pole-movement) 20%, transparent), transparent 62%),
    var(--gradient-ink-panel);
  color: var(--ink-panel-fg);
  overflow: hidden;
}
.stage-corner {
  position: absolute;
  width: 18px;
  height: 18px;
  border-color: var(--brand-pole-b-dark);
  border-style: solid;
  opacity: 0.7;
}
.stage-corner.tl {
  top: 10px;
  left: 10px;
  border-width: 1px 0 0 1px;
}
.stage-corner.br {
  right: 10px;
  bottom: 10px;
  border-width: 0 1px 1px 0;
}
.stage-aperture {
  width: 54px;
  height: 54px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1px solid var(--ink-panel-line);
  background: rgba(255, 255, 255, 0.06);
  color: var(--brand-pole-b-dark);
}
.stage-copy {
  display: grid;
  gap: 4px;
}
.stage-copy b {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
}
.stage-copy small {
  font-size: 11px;
  color: var(--ink-panel-muted);
}

.privacy {
  display: flex;
  gap: 11px;
  align-items: flex-start;
  padding: 13px 14px;
  border-radius: var(--radius-md);
  background: var(--color-accent-soft);
  color: var(--color-ink);
  box-shadow: inset 0 0 0 1px var(--color-accent-line);
}
.privacy.upload {
  background: var(--color-caution-soft);
  box-shadow: inset 0 0 0 1px var(--color-solar-line);
  color: var(--color-ink);
}
.privacy > svg {
  flex: none;
  margin-top: 2px;
  color: var(--color-accent);
}
.privacy.upload > svg {
  color: var(--color-caution);
}
.privacy strong {
  display: block;
  font-size: 13px;
}
.privacy p {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--color-text-secondary);
}
.mode-tabs {
  display: inline-flex;
  align-self: start;
  padding: 4px;
  border-radius: var(--radius-lg);
  background: var(--color-neutral-soft);
  box-shadow: inset 0 0 0 1px var(--color-border);
}
.mode-tabs button {
  padding: 8px 14px;
  border-radius: var(--radius-md);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
}
.mode-tabs button:disabled {
  opacity: 0.5;
  cursor: default;
}
.mode-tabs button.on {
  background: var(--color-card);
  color: var(--color-ink);
  box-shadow:
    var(--shadow-soft),
    inset 0 0 0 1px var(--color-border);
}
.consent {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text-secondary);
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-neutral-soft);
}
.consent input {
  margin-top: 2px;
  width: 15px;
  height: 15px;
  accent-color: var(--color-accent);
  flex: none;
}
.save-photo {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-neutral-soft);
  box-shadow: inset 0 0 0 1px var(--color-border);
  color: var(--color-text-secondary);
  line-height: 1.6;
}
.save-photo input {
  margin-top: 2px;
  width: 15px;
  height: 15px;
  accent-color: var(--color-accent);
  flex: none;
}
.save-photo b {
  display: block;
  font-size: 12px;
  color: var(--color-ink);
}
.save-photo small {
  display: block;
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-muted);
  margin-top: 2px;
}
.capture-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.capture-actions :deep(button) {
  flex: 1;
  min-width: 160px;
}
.pending {
  display: grid;
  gap: 10px;
}
.pending-img {
  width: 100%;
  max-height: 240px;
  object-fit: contain;
  border-radius: var(--radius-lg);
  background: var(--surface-field);
}
.pending-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}
.camera {
  display: grid;
  gap: 10px;
}
.camera video {
  width: 100%;
  max-height: 46vh;
  border-radius: var(--radius-xl);
  background: var(--stage-bg);
  object-fit: cover;
}
.camera-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.camera-actions :deep(button) {
  flex: 1;
}
.state {
  display: grid;
  gap: 8px;
  justify-items: center;
  text-align: center;
  padding: 30px 16px;
}
.state p {
  margin: 0;
  font-size: 14px;
  color: var(--color-ink);
}
.state small {
  font-size: 12px;
  line-height: 1.7;
  color: var(--color-text-muted);
  display: block;
  max-width: 440px;
}
.state.checking {
  padding: 18px;
}
.processing-img {
  width: 132px;
  height: 132px;
  object-fit: cover;
  border-radius: var(--radius-xl);
  margin-bottom: 4px;
  box-shadow: 0 8px 24px -14px rgba(21, 24, 27, 0.5);
}
.processing-cancel {
  margin-top: 2px;
}
.spin {
  display: inline-block;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid var(--color-accent-soft);
  border-top-color: var(--color-accent);
  animation: spin 900ms linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.alert {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-caution-soft);
  color: var(--color-caution);
  font-size: 12px;
  line-height: 1.7;
}
.alert span {
  display: block;
  color: var(--color-text-secondary);
  margin-top: 2px;
}
.fallback-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 2px;
}
.fallback-row span {
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.6;
}
.text-btn {
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-accent);
  padding: 3px 2px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
.text-btn:hover {
  text-decoration: underline;
}
.text-btn.confirm-item {
  font-size: 11px;
  padding: 2px 7px;
  background: var(--color-accent-soft);
  border: 1px solid var(--color-accent-line);
}
.text-btn.confirm-item:hover {
  color: var(--color-on-accent);
  background: var(--color-accent);
  text-decoration: none;
}
.text-btn.inline-confirm {
  font-size: 11px;
  margin-left: 6px;
  padding: 0;
}
.text-btn.remove-item {
  font-size: 11px;
  padding: 2px 7px;
  color: var(--color-danger);
  background: var(--color-danger-soft);
  border: 1px solid transparent;
  margin-left: auto;
}
.text-btn.remove-item:hover {
  text-decoration: none;
  border-color: var(--color-danger);
}
.fine {
  font-size: 12px;
  color: var(--color-text-muted);
  line-height: 1.7;
  margin: 0;
}
.fine.center {
  text-align: center;
}
.file-input {
  display: none;
}
.err {
  color: var(--color-danger);
}
.err p {
  color: var(--color-danger);
  font-weight: 600;
}
.warns {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 4px;
}
.warns li {
  font-size: 12px;
  line-height: 1.65;
  color: var(--color-caution);
  padding-left: 14px;
  position: relative;
}
.warns li::before {
  content: '·';
  position: absolute;
  left: 2px;
  top: -1px;
  font-weight: 700;
}
.err-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}
.err-actions :deep(button) {
  width: auto;
}
.result-top {
  display: flex;
  gap: 14px;
  align-items: flex-start;
  flex-wrap: wrap;
}
.thumb {
  width: 116px;
  height: 116px;
  object-fit: cover;
  border-radius: var(--radius-lg);
  flex: none;
  background: var(--color-divider);
  box-shadow: inset 0 0 0 1px rgba(21, 24, 27, 0.06);
}
.result-meta {
  flex: 1;
  min-width: 210px;
  display: grid;
  gap: 8px;
}
.type-row {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
.type-badge {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 11px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: 13px;
  font-weight: 700;
  box-shadow: inset 0 0 0 1px var(--color-accent-line);
}
.type-note {
  font-size: 12px;
  color: var(--color-text-muted);
}
.type-pick {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.type-pick button {
  padding: 6px 11px;
  border-radius: var(--radius-pill);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  background: var(--color-card);
  box-shadow: inset 0 0 0 1px var(--color-border);
}
.type-pick button.on {
  color: var(--color-accent);
  background: var(--color-accent-soft);
  box-shadow: inset 0 0 0 1px var(--color-accent-line);
}
.items-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 7px;
  border-bottom: 1px solid var(--color-border);
}
.items-head span {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
  color: var(--color-text-muted);
}
.result-items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
}
.result-items li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 0;
  border-bottom: 1px dashed var(--color-divider);
  font-size: 13px;
}
.result-items li:last-child {
  border-bottom: 0;
}
.result-items li.unsure {
  background: linear-gradient(90deg, var(--color-caution-soft), transparent 72%);
  margin: 0 -8px;
  padding-left: 8px;
  padding-right: 8px;
  border-radius: var(--radius-base);
}
.nm {
  font-weight: 600;
  color: var(--color-ink);
  overflow-wrap: anywhere;
}
.cat {
  font-size: 11px;
  color: var(--color-text-muted);
  white-space: nowrap;
}
.portion {
  font-family: var(--font-num);
  font-size: 12px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.flag {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-caution);
  border: 1px solid rgba(138, 90, 0, 0.28);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
.flag.ok {
  color: var(--color-success);
  border-color: var(--color-accent-line);
  background: var(--color-success-soft);
}
.energy {
  font-family: var(--font-num);
  font-size: 11px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.editor {
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px dashed var(--color-accent-line);
  border-radius: var(--radius-lg);
  background: var(--color-neutral-soft);
}
.edit-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 96px 70px 64px 30px;
  gap: 6px;
  align-items: center;
}
.edit-row input,
.edit-row select {
  padding: 9px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  font-size: 13px;
  font-family: inherit;
  color: var(--color-ink);
  background: var(--surface-field);
  min-width: 0;
}
.e-meta {
  grid-column: 1/-1;
  font-size: 11px;
  color: var(--color-text-muted);
  margin: -1px 0 2px 2px;
}
.e-del {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border-radius: var(--radius-base);
  color: var(--color-text-muted);
}
.e-del:hover:not(:disabled) {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}
.e-del:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.add-row {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  justify-self: start;
  padding: 6px 10px;
  border-radius: var(--radius-base);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-accent);
  background: var(--color-accent-soft);
}
.summary {
  display: grid;
  gap: 6px;
  padding: 12px 13px;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
  box-shadow: inset 0 0 0 1px var(--color-border);
}
.summary p {
  margin: 0;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  line-height: 1.65;
  color: var(--color-text-secondary);
}
.summary strong {
  flex: none;
  color: var(--color-ink);
}
.summary-note {
  color: var(--color-text-muted) !important;
  font-size: 11px !important;
}
.error {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: 13px;
  line-height: 1.6;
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
.dlg-foot :deep(button) {
  width: auto;
}
@media (max-width: 640px) {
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
  .dlg-body {
    padding: 14px 16px;
  }
  .dlg-foot {
    padding: 12px 16px;
    justify-content: stretch;
    flex-wrap: nowrap;
    gap: 8px;
  }
  .dlg-foot .spacer {
    display: none;
  }
  .dlg-foot :deep(button) {
    flex: 1 1 0;
    min-width: 0;
    padding: 0 8px;
    font-size: 13px;
  }
  .capture-actions {
    flex-direction: column;
  }
  .capture-actions :deep(button) {
    width: 100%;
    min-width: 0;
  }
  .thumb {
    width: 88px;
    height: 88px;
  }
  .result-meta {
    min-width: 0;
  }
  .edit-row {
    grid-template-columns: minmax(0, 1fr) 84px 30px;
    grid-template-areas: 'name name del' 'cat size unit';
  }
  .e-name {
    grid-area: name;
  }
  .e-cat {
    grid-area: cat;
  }
  .e-size {
    grid-area: size;
  }
  .e-unit {
    grid-area: unit;
  }
  .e-del {
    grid-area: del;
    justify-self: end;
  }
  .e-meta {
    grid-column: 1/-1;
  }
}
</style>
