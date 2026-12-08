import { computed, onBeforeUnmount, ref } from 'vue'
import { toISODate } from '@/utils/time'

/**
 * 可响应的“今天”。PWA 常驻跨午夜后，setup 里只取一次的 new Date() 会一直停在昨天：
 * 首页仍显示昨天、WEEK 报告仍把昨天当今天。这里每 60 秒对一次日期，切回前台时立刻再对一次。
 */
export function useToday() {
  const now = ref(new Date())
  const today = computed(() => toISODate(now.value))

  const sync = () => {
    const next = new Date()
    if (toISODate(next) !== today.value) now.value = next
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') sync()
  }

  const timer = window.setInterval(sync, 60_000)
  document.addEventListener('visibilitychange', onVisibilityChange)
  onBeforeUnmount(() => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  })

  return { now, today }
}
