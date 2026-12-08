import { nextTick, onBeforeUnmount, watch, type Ref } from 'vue'
import { lockBodyScroll, unlockBodyScroll } from '@/services/scrollLock'

const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'

let openModalCount = 0
function setAppInert(inert: boolean) {
  const app = document.getElementById('app')
  if (!app) return
  if (inert) {
    openModalCount += 1
    app.setAttribute('inert', '')
    return
  }
  openModalCount = Math.max(0, openModalCount - 1)
  if (!openModalCount) app.removeAttribute('inert')
}

/**
 * 给现有的自绘弹层补上真正的模态行为：Esc 关闭、Tab 焦点陷阱、背景 inert、
 * 滚动锁、关闭后把焦点还给触发元素。模板只需要给面板加 ref + tabindex="-1"。
 */
export function useModalA11y(options: { open: Ref<boolean>; panel: Ref<HTMLElement | null>; onClose: () => void }) {
  let previousFocus: HTMLElement | null = null
  let scrollLock: symbol | null = null
  let active = false

  function focusables(): HTMLElement[] {
    const root = options.panel.value
    if (!root) return []
    return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      element => !element.hasAttribute('disabled') && element.getAttribute('aria-hidden') !== 'true'
    )
  }

  function onKeydown(event: KeyboardEvent) {
    if (!active) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      options.onClose()
      return
    }
    if (event.key !== 'Tab') return
    const items = focusables()
    if (!items.length) {
      event.preventDefault()
      options.panel.value?.focus()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const current = document.activeElement
    if (event.shiftKey && (current === first || current === options.panel.value)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && current === last) {
      event.preventDefault()
      first.focus()
    }
  }

  function activate() {
    if (active) return
    active = true
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    scrollLock = lockBodyScroll()
    setAppInert(true)
    document.addEventListener('keydown', onKeydown, true)
    void nextTick(() => {
      const target = focusables()[0] ?? options.panel.value
      target?.focus()
    })
  }

  function deactivate() {
    if (!active) return
    active = false
    document.removeEventListener('keydown', onKeydown, true)
    unlockBodyScroll(scrollLock)
    scrollLock = null
    setAppInert(false)
    const restore = previousFocus
    previousFocus = null
    if (restore && document.contains(restore)) restore.focus()
  }

  watch(options.open, value => (value ? activate() : deactivate()), { immediate: true })
  onBeforeUnmount(deactivate)
}
