// Service Worker 更新：构建产物换了 buildId，旧页面不该一直用旧缓存。
// 这里只负责“发现了新版本 → 通知界面”，刷新由用户点，避免打断正在进行的跟练/分析。
export interface SwUpdateOptions {
  /** 发现等待中的新版本时调用一次 */
  onUpdateReady: () => void
  /** 注册失败时调用；默认只记控制台 */
  onError?: (error: unknown) => void
}

let notified = false

export function setupServiceWorkerUpdate(options: SwUpdateOptions): void {
  const register = async () => {
    try {
      const registration = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
      const notify = () => {
        if (notified) return
        notified = true
        options.onUpdateReady()
      }
      // 页面打开时就已经有一个新版本在等待
      if (registration.waiting && navigator.serviceWorker.controller) notify()
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing
        if (!installing) return
        installing.addEventListener('statechange', () => {
          // 有 controller 说明是「更新」而不是首次安装；首次安装不该弹刷新提示
          if (installing.state === 'installed' && navigator.serviceWorker.controller) notify()
        })
      })
      // 回到前台时主动查一次，长时间挂着的 PWA 不会自己发现新版本
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return
        void registration.update().catch(() => {
          /* 离线或网络抖动时查不到很正常 */
        })
      })
    } catch (error) {
      options.onError?.(error)
      console.warn('[sw] 注册失败', error)
    }
  }
  void register()
}
