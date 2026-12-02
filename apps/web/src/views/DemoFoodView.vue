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
  </div>
</template>

<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { Camera } from 'lucide-vue-next'
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import PageHeader from '@/components/common/PageHeader.vue'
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
const error = ref('')
const busy = ref(false)
let request: AbortController | null = null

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
    if (!current.signal.aborted) result.value = data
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
@media (max-width: 590px) { .photo-picker { grid-template-columns: 1fr; } }
</style>
