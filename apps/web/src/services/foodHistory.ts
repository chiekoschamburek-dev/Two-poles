import { canvasToJpegDataUrl } from '@/utils/modelImage'

export interface FoodHistoryIngredient {
  name: string
  category: string
  confidence: number
}

export interface FoodHistoryEntry {
  id: string
  createdAt: number
  thumb: string
  ingredients: FoodHistoryIngredient[]
  unknown: boolean
}

export const FOOD_HISTORY_STORAGE_KEY = 'twopoles_demo_food_history_v1'
export const FOOD_HISTORY_LIMIT = 40
const THUMB_EDGE = 256

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== 'undefined'
  } catch {
    return false
  }
}

function isEntry(value: unknown): value is FoodHistoryEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<FoodHistoryEntry>
  return typeof entry.id === 'string'
    && typeof entry.createdAt === 'number'
    && typeof entry.thumb === 'string'
    && typeof entry.unknown === 'boolean'
    && Array.isArray(entry.ingredients)
}

export function loadFoodHistory(): FoodHistoryEntry[] {
  if (!storageAvailable()) return []
  try {
    const raw = localStorage.getItem(FOOD_HISTORY_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isEntry)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, FOOD_HISTORY_LIMIT)
  } catch {
    return []
  }
}

export function addFoodHistory(input: Omit<FoodHistoryEntry, 'id' | 'createdAt'> & {
  id?: string
  createdAt?: number
}): FoodHistoryEntry[] {
  const entries = loadFoodHistory()
  if (!storageAvailable()) return entries
  const next = [{
    ...input,
    id: input.id ?? makeId(),
    createdAt: input.createdAt ?? Date.now()
  }, ...entries].sort((a, b) => b.createdAt - a.createdAt).slice(0, FOOD_HISTORY_LIMIT)
  return persist(next, entries)
}

export function clearFoodHistory(): void {
  if (!storageAvailable()) return
  try {
    localStorage.removeItem(FOOD_HISTORY_STORAGE_KEY)
  } catch {
    // 本机存储不可用时清空失败不影响页面
  }
}

function persist(next: FoodHistoryEntry[], fallback: FoodHistoryEntry[]): FoodHistoryEntry[] {
  try {
    localStorage.setItem(FOOD_HISTORY_STORAGE_KEY, JSON.stringify(next))
    return next
  } catch {
    // 缩略图过多可能触发配额；保留最近一半再试一次。
    const trimmed = next.slice(0, Math.max(10, Math.floor(next.length / 2)))
    try {
      localStorage.setItem(FOOD_HISTORY_STORAGE_KEY, JSON.stringify(trimmed))
      return trimmed
    } catch {
      return fallback
    }
  }
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/** 只保留 256px 缩略图；原图不写入本机记录。 */
export async function makeFoodHistoryThumbnail(dataUrl: string): Promise<string> {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob())
  try {
    const scale = Math.min(1, THUMB_EDGE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('浏览器无法生成缩略图')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    return await canvasToJpegDataUrl(canvas, 0.7)
  } finally {
    bitmap.close()
  }
}