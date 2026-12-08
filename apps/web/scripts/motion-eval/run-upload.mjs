// Upload actual files through the production /analysis screen and read its exported trace.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'
import { Cdp, chromePath, waitForDebugger } from './cdp.mjs'
import { describeGateFailures, evaluateGate } from './gate.mjs'
import { scoreUpload } from './upload-score.mjs'

const uiRoot = fileURLToPath(new URL('../../', import.meta.url))
const repoRoot = resolve(uiRoot, '../..')
const demoDir = resolve(uiRoot, 'public/demo-videos')
const fixtureNames = ['dumbbell-curl.mp4', 'sit-to-stand.mp4']
const truthDir = fileURLToPath(new URL('./truth/', import.meta.url))
const vp8Fixture = fileURLToPath(new URL('./upload-fixtures/vp8-no-duration.webm', import.meta.url))
const reportPath = resolve(repoRoot, '.scratch/motion-upload-eval.json')

const args = process.argv.slice(2)
const gated = args.includes('--gate')
const extraFiles = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--gate') continue
  if (args[i] === '--clip' && args[i + 1] && !args[i + 1].startsWith('--')) {
    extraFiles.push(resolve(repoRoot, args[++i]))
  } else {
    throw new Error('用法 npm run eval:upload -- [--gate] [--clip <原始视频>]（可重复 --clip）')
  }
}

async function waitFor(check, label, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const value = await check()
    if (value) return value
    await sleep(200)
  }
  throw new Error(label + '超时')
}

function truthFor(path) {
  const truthPath = resolve(truthDir, basename(path, extname(path)) + '.json')
  return existsSync(truthPath) ? JSON.parse(readFileSync(truthPath, 'utf8')) : undefined
}

function pageState() {
  const page = document.querySelector('.analysis-page')
  if (!page) return null
  const step = page.dataset.analysisStep
  const message =
    page.querySelector('.error-line')?.textContent?.trim() ??
    page.querySelector('.error-list')?.textContent?.trim() ??
    null
  const terminal = ['result', 'error', 'rejected', 'view-pick', 'prechecked'].includes(step) || message
  if (!terminal) return null
  return {
    step,
    message,
    prepared: page.dataset.videoPrepared === 'true',
    action: page.dataset.detectedAction ?? null,
    actionConfident: page.dataset.actionConfident === 'true'
  }
}

async function exportedResult() {
  const button = [...document.querySelectorAll('.analysis-page button')].find(
    item => item.textContent.trim() === '导出关键点记录'
  )
  if (!button) return null
  // Capture only the trace's normal Blob download in this test tab.
  const nativeClick = HTMLAnchorElement.prototype.click
  let download
  try {
    HTMLAnchorElement.prototype.click = function () {
      if (this.download === 'twopoles-motion-trace.json' && this.href.startsWith('blob:')) {
        download = fetch(this.href).then(response => response.json())
      } else {
        nativeClick.call(this)
      }
    }
    button.click()
  } finally {
    HTMLAnchorElement.prototype.click = nativeClick
  }
  const trace = await download
  const analysis = trace?.analysis
  if (!analysis) return null
  const hipCenters = (analysis.expected.reps ?? []).map(rep => {
    const frame = analysis.sequence.frames.reduce(
      (nearest, sample) =>
        Math.abs(sample.timeMs - rep.bottomMs) < Math.abs((nearest?.timeMs ?? Infinity) - rep.bottomMs)
          ? sample
          : nearest,
      null
    )
    const xs = [frame?.points.hip.left, frame?.points.hip.right]
      .filter(
        point =>
          Number.isFinite(point?.x) &&
          point.visibility >= 0.5 &&
          point.x >= 0 &&
          point.x <= 1 &&
          point.y >= 0 &&
          point.y <= 1
      )
      .map(point => point.x)
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
  })
  return { action: analysis.action, expected: analysis.expected, hipCenters, versions: trace.versions }
}

async function hasInitialDuration(base64) {
  const bytes = Uint8Array.from(atob(base64), value => value.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }))
  const video = document.createElement('video')
  video.preload = 'metadata'
  let timer
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('读取测试 WebM 的元数据超时')), 8_000)
      video.onloadedmetadata = () => resolve(Number.isFinite(video.duration))
      video.onerror = () => reject(new Error('元数据读取失败，媒体错误码 ' + (video.error?.code ?? '未知')))
      video.src = url
    })
  } finally {
    clearTimeout(timer)
    video.onloadedmetadata = null
    video.onerror = null
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

async function upload(cdp, pageUrl, test) {
  await cdp.send('Page.navigate', { url: pageUrl })
  await waitFor(
    () => cdp.evaluate('!!document.querySelector(".analysis-page input[type=file]")').catch(() => false),
    '打开动作分析页面'
  )
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: '.analysis-page input[type=file]'
  })
  const started = Date.now()
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [test.path] })
  const observation = await waitFor(() => cdp.evaluate('(' + pageState + ')()'), '等待上传分析结束', 120_000)
  observation.elapsedMs = Date.now() - started
  if (observation.step === 'result') observation.trace = await cdp.evaluate('(' + exportedResult + ')()')
  return observation
}

function printCase(row) {
  if (row.error) {
    console.log('  ' + row.clip + '｜执行失败 ' + row.error)
    return
  }
  const media = row.media.prepared ? '可解码并定位' : '媒体准备失败'
  const action =
    row.action.expected === null
      ? ''
      : '｜动作 ' +
        (row.action.detected ?? '无') +
        '/' +
        row.action.expected +
        (row.action.confirmed ? '' : '（未确认）')
  const count =
    row.count.expected === null ? '' : '｜次数 ' + (row.count.measured ?? '未完成') + '/' + row.count.expected
  const half = row.repetitions?.partials ?? []
  const partials = half.length ? '｜半程误计 ' + half.filter(item => item.falseComplete).length + '/' + half.length : ''
  console.log('  ' + row.clip + '｜' + media + action + count + partials + '｜' + row.step)
  if (row.message) console.log('    ' + row.message)
}

async function main() {
  const binary = chromePath()
  if (!binary) throw new Error('没有找到 Chrome。可通过 CHROME_PATH 指定浏览器路径。')
  const files = [...new Set([...fixtureNames.map(name => resolve(demoDir, name)), ...extraFiles])]
  const profile = mkdtempSync(resolve(tmpdir(), 'twopoles-upload-'))
  let server, chrome, cdp
  try {
    server = await preview({
      root: uiRoot,
      configFile: resolve(uiRoot, 'vite.config.ts'),
      preview: { host: '127.0.0.1', port: 0, open: false }
    })
    const pageUrl = 'http://127.0.0.1:' + server.httpServer.address().port + '/analysis'
    chrome = spawn(
      binary,
      [
        '--headless=new',
        '--no-sandbox',
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu-sandbox',
        '--use-gl=angle',
        '--enable-unsafe-swiftshader',
        '--user-data-dir=' + profile,
        'about:blank'
      ],
      { stdio: 'ignore', windowsHide: true }
    )
    const portFile = resolve(profile, 'DevToolsActivePort')
    const port = await waitFor(
      () => existsSync(portFile) && Number(readFileSync(portFile, 'utf8').split('\n')[0]),
      '启动 Chrome'
    )
    const version = await waitForDebugger(port)
    const initialPage = await waitFor(async () => {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1000) })
      return (await response.json()).find(page => page.type === 'page' && page.url === 'about:blank')
    }, '等待 Chrome 测试页面')
    cdp = await Cdp.connect(initialPage.webSocketDebuggerUrl)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true
    })
    await cdp.send('Page.navigate', { url: pageUrl })
    await waitFor(
      () =>
        cdp
          .evaluate(
            `(() => {
      if (location.origin !== ${JSON.stringify(new URL(pageUrl).origin)}) return false
      localStorage.setItem('twopoles.v1.meta', JSON.stringify({ onboardingCompleted: true }))
      return true
    })()`
          )
          .catch(() => false),
      '初始化测试账户'
    )
    const results = []
    console.log('浏览器上传回归 · ' + version.Browser)
    let initialDurationKnown = null
    let metadataProbeError = null
    try {
      const base64 = readFileSync(vp8Fixture).toString('base64')
      initialDurationKnown = await cdp.evaluate('(' + hasInitialDuration + ')(' + JSON.stringify(base64) + ')')
    } catch (error) {
      metadataProbeError = error.message
      console.warn('WebM 时长探测未完成，继续实际上传。' + metadataProbeError)
    }
    const invalidPath = resolve(profile, 'invalid-webm.webm')
    writeFileSync(invalidPath, Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
    const cases = [
      { path: vp8Fixture, expectedStep: 'rejected', prepared: true },
      { path: invalidPath, expectedStep: 'error', prepared: false },
      ...files.map(path => ({ path, truth: truthFor(path) }))
    ]
    for (const item of cases) {
      const clip = basename(item.path)
      try {
        if (!existsSync(item.path)) throw new Error('缺少原始视频')
        results.push(scoreUpload(clip, await upload(cdp, pageUrl, item), item))
      } catch (error) {
        results.push({ clip, error: error.message })
      }
      printCase(results.at(-1))
    }
    const verdict = evaluateGate(results)
    mkdirSync(dirname(reportPath), { recursive: true })
    writeFileSync(
      reportPath,
      JSON.stringify(
        {
          browser: version.Browser,
          syntheticWebMMetadataHadDuration: initialDurationKnown,
          ...(metadataProbeError ? { syntheticWebMMetadataProbeError: metadataProbeError } : {}),
          reportScope: '本批样例回归，动作和阶段来自初标或已有复核标注',
          results,
          passed: verdict.passed
        },
        null,
        2
      )
    )
    console.log('逐片明细 ' + reportPath)
    if (initialDurationKnown === false) console.log('VP8 WebM 固定样本在初次读取元数据时没有有限时长')
    if (initialDurationKnown === true) console.log('当前浏览器直接读出了 VP8 WebM 的时长')
    if (!verdict.passed) {
      console.error('存在未通过的项目\n' + describeGateFailures(verdict).join('\n'))
      if (gated) process.exitCode = 1
    } else {
      console.log('本批上传回归通过，共 ' + results.length + ' 个用例')
    }
  } finally {
    if (cdp) {
      await Promise.race([cdp.send('Browser.close').catch(() => {}), sleep(1500)])
      cdp.close()
    }
    if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
      await Promise.race([once(chrome, 'exit'), sleep(1500)])
      if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill()
    }
    await server?.close()
    if (dirname(profile) === resolve(tmpdir())) {
      try {
        rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
      } catch {
        console.warn('Chrome 临时目录暂被占用 ' + profile)
      }
    }
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
