import { existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

export function chromePath() {
  return (
    [
      process.env.CHROME_PATH,
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    ].find(path => path && existsSync(path)) ?? null
  )
}

export async function waitForDebugger(port) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/json/version', { signal: AbortSignal.timeout(1000) })
      if (response.ok) return await response.json()
    } catch {
      /* Chrome 尚未就绪 */
    }
    await sleep(300)
  }
  throw new Error('Chrome 调试端口 ' + port + ' 未就绪')
}

export class Cdp {
  constructor(ws) {
    this.ws = ws
    this.seq = 0
    this.sessionId = undefined
    this.pending = new Map()
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      const done = this.pending.get(message.id)
      done?.(message.error ? new Error(JSON.stringify(message.error)) : null, message.result)
    })
    ws.addEventListener('close', () => {
      for (const done of this.pending.values()) done(new Error('Chrome 调试连接已关闭'))
    })
  }

  static async connect(url) {
    const ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', () => reject(new Error('无法连接 Chrome 调试端口')), { once: true })
    })
    return new Cdp(ws)
  }

  send(method, params = {}, sessionId = this.sessionId) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(new Error(method + ' 超时')), 300_000)
      timer.unref()
      const done = (error, value) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (error) reject(error)
        else resolve(value)
      }
      this.pending.set(id, done)
      try {
        this.ws.send(JSON.stringify({ id, method, params, sessionId }))
      } catch (error) {
        done(error)
      }
    })
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? '页面求值失败')
    return result.result.value
  }

  async openPage(url = 'about:blank') {
    const { targetId } = await this.send('Target.createTarget', { url })
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true })
    this.sessionId = sessionId
  }

  close() {
    this.ws.close()
  }
}
