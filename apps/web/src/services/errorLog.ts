// 本机错误日志：白屏、渲染异常、lazy chunk 加载失败都记一条，用户可以在设置页看到并导出。
// 只保留最近 20 条，写不进去（隐私模式/配额满）就静默跳过——日志不能反过来把应用弄挂。
const KEY = 'twopoles.v1.errorLog'
const LIMIT = 20

export interface ErrorEntry {
  at: string
  /** 简短分类：render / window / promise / route / sw */
  kind: string
  message: string
  /** 出错时的路由；拿不到时为空 */
  route?: string
  /** 顶部堆栈行，够定位即可，不存整段 */
  detail?: string
}

function storageArea(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function clip(value: unknown, max: number): string {
  const text = typeof value === 'string' ? value : String(value ?? '')
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function listErrors(): ErrorEntry[] {
  const store = storageArea()
  if (!store) return []
  try {
    const raw = store.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is ErrorEntry => !!item && typeof item.at === 'string')
  } catch {
    return []
  }
}

export function recordError(kind: string, error: unknown, route?: string): ErrorEntry | null {
  const store = storageArea()
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : clip(String(error ?? ''), 200)
  if (!message) return null
  const detail =
    error instanceof Error && error.stack ? clip(error.stack.split('\n').slice(0, 4).join('\n'), 800) : undefined
  const entry: ErrorEntry = {
    at: new Date().toISOString(),
    kind,
    message: clip(message, 300),
    route: route ? clip(route, 200) : undefined,
    detail
  }
  if (!store) return entry
  try {
    const next = [entry, ...listErrors()].slice(0, LIMIT)
    store.setItem(KEY, JSON.stringify(next))
  } catch {
    /* 写不进去就只返回，不影响调用方 */
  }
  return entry
}

export function clearErrors(): void {
  const store = storageArea()
  if (!store) return
  try {
    store.removeItem(KEY)
  } catch {
    /* 同上 */
  }
}

/** 崩溃兜底页要显示的那句提示；只给可执行动作，不猜原因。 */
export const CRASH_HINT = '页面出错后数据仍在浏览器里。可以先刷新重试，必要时到设置页导出备份。'
