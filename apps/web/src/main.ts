import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import App from './App.vue'
import { useAppStore } from './stores/app'
import { recordError } from './services/errorLog'
import { showCrashScreen } from './services/crashFallback'
import { setupServiceWorkerUpdate } from './services/swUpdate'

import './styles/tokens.css'
import './styles/globals.css'
import './styles/animations.css'
import './styles/gradients.css'

const app = createApp(App)
const pinia = createPinia()
const pageRetryParam = '__page_retry'
const routeLoadFailures = new WeakSet<Error>()

function currentRoute(): string {
  try {
    return router.currentRoute.value.fullPath
  } catch {
    return typeof window === 'undefined' ? '' : window.location.pathname
  }
}

function notify(title: string, message: string, kind = 'error') {
  try {
    useAppStore(pinia).showToast({ type: kind as 'error' | 'warning' | 'info', title, message, duration: 6000 })
  } catch {
    // store 还没建好（挂载前出错）时没有 Toast 可弹，错误已经进日志
  }
}

// 顶层兜底：任何事件处理器/生命周期里的异常都记一条，界面不因此白屏。
app.config.errorHandler = (error, _instance, info) => {
  console.error(error)
  recordError('vue', error, currentRoute())
  notify('页面出现了异常', '操作可能没有完成，已记录到本机日志（设置 → 错误记录）。')
  void info
}

if (typeof window !== 'undefined') {
  window.addEventListener('error', event => {
    const reason = event.error ?? event.message
    recordError('window', reason, currentRoute())
  })
  window.addEventListener('unhandledrejection', event => {
    recordError('promise', event.reason, currentRoute())
  })
}

window.addEventListener('vite:preloadError', event => {
  const cause = (event as Event & { payload: unknown }).payload
  if (cause instanceof Error) {
    routeLoadFailures.add(cause)
    recordError('chunk', cause, currentRoute())
  }
})

router.onError((error, to) => {
  console.error(error)
  if (error instanceof Error) recordError('route', error, to.fullPath)
  if (!(error instanceof Error) || !routeLoadFailures.delete(error)) return

  const destination = new URL(router.resolve(to.fullPath).href, window.location.href)
  if (navigator.onLine && !destination.searchParams.has(pageRetryParam)) {
    // 从目标地址重新获取当前部署的入口页面，避免旧会话重复请求已下线的页面代码。
    destination.searchParams.set(pageRetryParam, String(Date.now()))
    window.location.assign(destination.href)
    return
  }

  useAppStore(pinia).showToast({
    type: 'error',
    title: '页面暂时无法加载',
    message: navigator.onLine ? '请刷新页面后重试。' : '请联网后重试。'
  })
})

router.afterEach((to, _from, failure) => {
  if (failure || !(pageRetryParam in to.query)) return
  const query = { ...to.query }
  delete query[pageRetryParam]
  void router.replace({ path: to.path, query, hash: to.hash })
})

app.use(pinia)
app.use(router)

async function mount() {
  if (import.meta.env.DEV && import.meta.env.VITE_API_MOCK === 'true') {
    const { worker } = await import('./mocks/browser')
    await worker.start({ onUnhandledRequest: 'bypass' })
  }
  try {
    app.mount('#app')
  } catch (error) {
    // 挂载本身就失败时会留下空白页：换成不依赖 Vue 的兜底页，并留下日志
    recordError('mount', error, currentRoute())
    showCrashScreen(error instanceof Error ? error.message : undefined)
    return
  }
  // PWA：生产环境注册 Service Worker（离线缓存 + 补剂提醒通知）；dev 不注册，避免缓存干扰 Vite
  if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
    setupServiceWorkerUpdate({
      onUpdateReady: () => {
        useAppStore(pinia).showToast({
          type: 'info',
          title: '有新版本',
          message: '刷新后加载最新内容；当前页面不会自己中断。',
          duration: 12000,
          action: { label: '立即刷新', run: () => window.location.reload() }
        })
      }
    })
  }
}
void mount()
