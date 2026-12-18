// 兜底页：挂载失败或顶层渲染抛错时，直接把 #app 换成一段纯 DOM。
// 不用 Vue 渲染兜底页——出错的可能正是 Vue 本身，那时任何组件都不会再更新。
import { CRASH_HINT } from './errorLog'

const STYLE = {
  wrap: 'min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:32px;text-align:center;font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f2f1ec;color:#15181b;',
  title: 'margin:0;font-size:18px;font-weight:600;',
  text: 'margin:0;max-width:32em;font-size:13px;line-height:1.7;color:#5a6470;',
  row: 'display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:6px;',
  button:
    'min-height:44px;padding:0 18px;border-radius:10px;border:1px solid #d9d6cf;background:#fff;color:#15181b;font:inherit;font-size:13px;cursor:pointer;',
  detail: 'margin-top:10px;max-width:42em;font-size:11px;line-height:1.6;color:#8a9099;word-break:break-all;'
} as const

let shown = false

/** 幂等：重复调用只替换内容，不会叠加多份兜底页。 */
export function showCrashScreen(message?: string): void {
  if (typeof document === 'undefined') return
  const host = document.getElementById('app') ?? document.body
  if (!host) return
  shown = true
  const wrap = document.createElement('div')
  wrap.setAttribute('role', 'alert')
  wrap.setAttribute('data-crash', 'true')
  wrap.style.cssText = STYLE.wrap

  const title = document.createElement('h1')
  title.textContent = '页面遇到了问题'
  title.style.cssText = STYLE.title

  const text = document.createElement('p')
  text.textContent = CRASH_HINT
  text.style.cssText = STYLE.text

  const row = document.createElement('div')
  row.style.cssText = STYLE.row

  const reload = document.createElement('button')
  reload.type = 'button'
  reload.textContent = '重新加载'
  reload.style.cssText = STYLE.button
  reload.addEventListener('click', () => window.location.reload())
  row.append(reload)

  const settings = document.createElement('button')
  settings.type = 'button'
  settings.textContent = '打开设置导出备份'
  settings.style.cssText = STYLE.button
  settings.addEventListener('click', () => window.location.assign('/settings'))
  row.append(settings)

  wrap.append(title, text, row)

  if (message) {
    const detail = document.createElement('p')
    // 只做文本节点，不拼 HTML：错误信息来自运行时，可能含尖括号
    detail.textContent = message
    detail.style.cssText = STYLE.detail
    wrap.append(detail)
  }

  host.replaceChildren(wrap)
}

export function isCrashScreenShown(): boolean {
  return shown
}
