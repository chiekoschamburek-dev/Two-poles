<template>
  <div class="food-page">
    <PageHeader pole="nutrition" title="拍照识别" flush />
    <BaseCard class="food-card">
      <div class="photo-picker">
        <div class="food-preview">
          <img v-if="preview" :src="preview" alt="待识别的食物照片" />
          <Camera v-else :size="42" aria-hidden="true" />
        </div>
        <div class="pick-actions">
          <div class="photo-options">
            <BaseButton :icon="Camera" @click="cameraInput?.click()">拍摄照片</BaseButton>
            <BaseButton variant="secondary" @click="fileInput?.click()">选择图片</BaseButton>
            <input ref="cameraInput" type="file" hidden accept="image/*" capture="environment" aria-label="拍摄食物照片" @change="selectPhoto" />
            <input ref="fileInput" type="file" hidden accept="image/*" aria-label="从相册选择食物图片" @change="selectPhoto" />
          </div>
          <p class="note">JPEG、PNG 或 WebP，最大 12 MB。</p>
          <p v-if="busy" role="status">正在识别食材……</p>
          <p v-if="error" class="food-error" role="alert">{{ error }}</p>
          <BaseButton v-if="error && pendingPhoto" size="sm" variant="secondary" @click="recognize(pendingPhoto)">重试当前图片</BaseButton>
        </div>
      </div>
    </BaseCard>

    <BaseCard v-if="result" class="food-card" aria-live="polite">
      <h2>识别结果</h2>
      <p v-if="result.unknown && !result.ingredients.length">模型没有找到可靠的食材候选。可以裁掉背景，保留餐盘后重试。</p>
      <p v-else-if="!result.ingredients.length">这张照片中没有达到识别阈值的食材。</p>
      <p v-else-if="result.unknown" class="note">模型对这张照片的把握较低，以下食材仅供参考；可以裁掉背景后重试。</p>
      <ul v-if="result.ingredients.length" class="ingredient-list">
        <li v-for="item in result.ingredients" :key="item.source_class">
          <strong>{{ item.name }}</strong>
          <span>{{ item.category }}</span>
          <span>{{ Math.round(item.confidence * 100) }}%</span>
        </li>
      </ul>
      <p class="note">识别模型 · DINOv2 自训食材分类头</p>
    </BaseCard>

    <BaseCard class="food-card history-card" aria-live="polite">
      <div class="history-head">
        <div>
          <h2>识别记录</h2>
          <p class="note">只保存在本机，最多保留 40 条。</p>
        </div>
        <button v-if="history.length" type="button" class="history-clear" @click="clearHistory">清空</button>
      </div>
      <p v-if="!history.length" class="history-empty">还没有识别记录。上传一张食物照片后会记录在这里。</p>
      <div v-else class="history-days">
        <section v-for="group in historyGroups" :key="group.label" class="history-day">
          <h3>{{ group.label }}</h3>
          <ul class="history-grid">
            <li v-for="entry in group.items" :key="entry.id" class="history-item">
              <div class="history-thumb">
                <img :src="entry.thumb" :alt="historyAlt(entry)" loading="lazy" />
              </div>
              <div class="history-meta">
                <time :datetime="new Date(entry.createdAt).toISOString()">{{ timeLabel(entry.createdAt) }}</time>
                <span v-if="entry.unknown" class="history-flag">低置信</span>
              </div>
              <p class="history-summary">{{ historySummary(entry) }}</p>
            </li>
          </ul>
        </section>
      </div>
    </BaseCard>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Camera } from 'lucide-vue-next'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import {
  addFoodHistory,
  clearFoodHistory,
  loadFoodHistory,
  makeFoodHistoryThumbnail
} from '@/services/foodHistory'
import type { FoodHistoryEntry } from '@/services/foodHistory'
import { prepareModelImage } from '@/utils/modelImage'

interface Ingredient {
  name: string
  source_class: string
  category: string
  confidence: number
}

interface FoodRecognition {
  ingredients: Ingredient[]
  unknown: boolean
}

const originalImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
const fileInput = ref<HTMLInputElement | null>(null)
const cameraInput = ref<HTMLInputElement | null>(null)
const pendingPhoto = ref<File | null>(null)
const preview = ref('')
const result = ref<FoodRecognition | null>(null)
const history = ref<FoodHistoryEntry[]>([])
const error = ref('')
const busy = ref(false)
let request: AbortController | null = null

onMounted(() => {
  history.value = loadFoodHistory()
})

const historyGroups = computed(() => {
  const groups: { label: string; items: FoodHistoryEntry[] }[] = []
  for (const entry of history.value) {
    const label = dayLabel(entry.createdAt)
    const last = groups[groups.length - 1]
    if (last?.label === label) last.items.push(entry)
    else groups.push({ label, items: [entry] })
  }
  return groups
})

function startOfDay(value: Date): number {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
}

function dayLabel(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  if (days === 0) return '今天'
  if (days === 1) return '昨天'
  return date.getFullYear() === now.getFullYear()
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

function timeLabel(timestamp: number): string {
  const date = new Date(timestamp)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function historySummary(entry: FoodHistoryEntry): string {
  if (entry.ingredients.length) {
    const names = entry.ingredients.slice(0, 3).map(item => item.name).join('、')
    return entry.ingredients.length > 3 ? `${names} 等 ${entry.ingredients.length} 项` : names
  }
  return entry.unknown ? '未识别出可靠食材' : '无达到阈值的食材'
}

function historyAlt(entry: FoodHistoryEntry): string {
  return `识别记录：${historySummary(entry)}`
}

function clearHistory() {
  if (!window.confirm('清空本机识别记录？')) return
  clearFoodHistory()
  history.value = []
}

async function remember(image: string, data: FoodRecognition) {
  try {
    const thumb = await makeFoodHistoryThumbnail(image)
    history.value = addFoodHistory({
      thumb,
      unknown: data.unknown,
      ingredients: data.ingredients.map(({ name, category, confidence }) => ({
        name,
        category,
        confidence
      }))
    })
  } catch {
    // 缩略图生成失败不阻塞识别结果展示。
  }
}

function selectPhoto(event: Event) {
  const input = event.target as HTMLInputElement
  const photo = input.files?.[0]
  input.value = ''
  if (photo) void recognize(photo)
}

async function submitImage(image: Blob, signal: AbortSignal): Promise<FoodRecognition> {
  const response = await fetch('/api/food/recognize', {
    method: 'POST',
    headers: { 'Content-Type': image.type },
    body: image,
    signal
  })
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('食物模型服务未响应，请确认本机服务已启动。')
  }
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '食物识别失败，请重试。')
  return data
}

async function recognize(photo: File) {
  request?.abort()
  const current = new AbortController()
  request = current
  preview.value = ''
  result.value = null
  error.value = ''
  busy.value = true
  pendingPhoto.value = null
  try {
    const image = await prepareModelImage(photo)
    if (current.signal.aborted) return
    preview.value = image
    pendingPhoto.value = photo
    const jpeg = await (await fetch(image, { signal: current.signal })).blob()
    let data = await submitImage(jpeg, current.signal)
    if (data.unknown && originalImageTypes.has(photo.type) && !current.signal.aborted) {
      try {
        const original = await submitImage(photo, current.signal)
        if (!original.unknown && original.ingredients.length) data = original
      } catch {
        // Keep the first result if the optional retry fails, for example when the original exceeds the pixel limit.
      }
    }
    if (!current.signal.aborted) {
      result.value = data
      void remember(image, data)
    }
  } catch (cause) {
    if (!current.signal.aborted) {
      error.value = cause instanceof TypeError
        ? '无法连接食物模型服务，请确认本机服务已启动。'
        : cause instanceof Error ? cause.message : '食物识别失败，请重试。'
    }
  } finally {
    if (request === current) {
      request = null
      busy.value = false
    }
  }
}

onUnmounted(() => request?.abort())
</script>

<style scoped>
.food-page { display: grid; gap: 12px; max-width: var(--page-max-width); margin-inline: auto; }
.food-card { display: grid; gap: 10px; }
.food-card h2 { font-size: 1.15rem; }
.food-card p { margin: 0; }
.photo-picker { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 18px; align-items: center; }
.food-preview { display: grid; place-items: center; aspect-ratio: 4/3; border-radius: var(--radius-lg); overflow: hidden; background: var(--pole-nutrition-soft); color: var(--pole-nutrition-strong); }
.food-preview img { width: 100%; height: 100%; min-height: 0; object-fit: contain; }
.pick-actions { display: grid; gap: 10px; }
.photo-options { display: flex; gap: 8px; flex-wrap: wrap; }
.note { color: var(--color-text-secondary); font-size: .85rem; }
.food-error { color: var(--color-danger); }
.ingredient-list { padding: 0; margin: 0; list-style: none; }
.ingredient-list li { display: grid; grid-template-columns: 1fr auto minmax(3rem, auto); gap: 10px; align-items: center; padding: 8px 0; }
.ingredient-list li + li { border-top: 1px solid var(--color-divider); }
.ingredient-list li span { color: var(--color-text-secondary); }
.ingredient-list li span:last-child { text-align: right; font-variant-numeric: tabular-nums; }
.history-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.history-head .note { margin-top: 4px; }
.history-clear { padding: 4px 0; border: 0; background: none; color: var(--color-text-secondary); font: inherit; font-size: .85rem; cursor: pointer; }
.history-clear:hover { color: var(--color-danger); }
.history-empty { color: var(--color-text-secondary); font-size: .9rem; }
.history-days { display: grid; gap: 16px; }
.history-day h3 { margin: 0 0 8px; color: var(--color-text-muted); font-size: .78rem; font-weight: 600; letter-spacing: .04em; }
.history-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 12px; margin: 0; padding: 0; list-style: none; }
.history-item { display: grid; gap: 6px; min-width: 0; padding: 8px; border: 1px solid var(--color-divider); border-radius: var(--radius-md); background: var(--color-card); }
.history-thumb { aspect-ratio: 4/3; overflow: hidden; border-radius: var(--radius-sm); background: var(--color-neutral-soft); }
.history-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
.history-meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; color: var(--color-text-secondary); font-size: .78rem; font-variant-numeric: tabular-nums; }
.history-flag { padding: 1px 6px; border-radius: var(--radius-pill); background: var(--color-caution-soft); color: var(--color-caution); font-size: .7rem; }
.history-summary { display: -webkit-box; overflow: hidden; margin: 0; color: var(--color-text-primary); font-size: .82rem; line-height: 1.35; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
@media (max-width: 590px) { .photo-picker { grid-template-columns: 1fr; } .history-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; } }
</style>
