// 驱动真实 /analysis 页面跑完整 UI 流程，验证曲线/置信度/解读/趋势确实渲染出来。
// 在仓库根目录使用 npm --prefix apps/web run eval:ui -- --series。
// 自带素材可指定 --clip，并用 --action 跑姿 --view 正面处理需要确认的预检。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Cdp, chromePath, waitForDebugger } from './cdp.mjs'

const UI_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
const REPO_ROOT = resolve(UI_ROOT, '../..')
const PORT = 9351
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const clipPath = resolve(REPO_ROOT, flag('clip', 'apps/web/public/demo-videos/dumbbell-curl.mp4'))
const baseUrl = flag('url', 'http://127.0.0.1:5173')
const knownAction = flag('action', null)
const knownView = flag('view', null)

const sleep = ms => new Promise(r => setTimeout(r, ms))

let failed = 0
function ok(name, cond, extra = '') {
  if (cond) console.log(`  ok  ${name}`)
  else {
    failed++
    console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`)
  }
}

async function uploadForResult(cdp) {
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: '.analysis-page input[type=file]'
  })
  if (!nodeId) return { step: 'missing-input' }
  await cdp.send('DOM.setFileInputFiles', { files: [clipPath], nodeId })
  return cdp.evaluate(`(async () => {
    const page = document.querySelector('.analysis-page');
    const until = Date.now() + 120000;
    const knownAction = ${JSON.stringify(knownAction)};
    const knownView = ${JSON.stringify(knownView)};
    let sawProgress = false;
    let selectedAction = false;
    while (Date.now() < until) {
      const step = page?.dataset.analysisStep;
      if (page?.querySelector('progress[aria-label]')) sawProgress = true;
      if (['result', 'rejected', 'error'].includes(step) || page?.querySelector('.error-line')) break;
      if (step === 'prechecked' || step === 'view-pick') {
        const choice = !selectedAction && knownAction && page.dataset.actionConfident !== 'true'
          ? [...page.querySelectorAll('[aria-label="切换动作"] button')].find(button => button.innerText.startsWith(knownAction))
          : null;
        if (choice) {
          selectedAction = true;
          choice.click();
        } else {
          const startLabel = step === 'prechecked' ? '开始分析' : knownView && '按' + knownView + '分析';
          const start = startLabel && [...page.querySelectorAll('button')]
            .find(button => button.innerText.trim() === startLabel && !button.disabled);
          if (!start || page.dataset.actionConfident !== 'true') break;
          start.click();
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return { step: page?.dataset.analysisStep, prepared: page?.dataset.videoPrepared === 'true', sawProgress,
      message: page?.querySelector('.error-line, .error-list')?.innerText };
  })()`)
}

async function main() {
  if (!existsSync(clipPath)) {
    console.error(`素材不存在：${clipPath}`)
    process.exitCode = 1
    return
  }
  const binary = chromePath()
  if (!binary) {
    console.error('找不到 Chrome')
    process.exitCode = 1
    return
  }
  const chrome = spawn(
    binary,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      '--no-first-run',
      '--enable-unsafe-swiftshader',
      '--autoplay-policy=no-user-gesture-required',
      '--user-data-dir=' + resolve(UI_ROOT, '.eval-ui-chrome'),
      'about:blank'
    ],
    { stdio: 'ignore' }
  )

  const version = await waitForDebugger(PORT)
  const cdp = await Cdp.connect(version.webSocketDebuggerUrl)
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  cdp.sessionId = sessionId
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('DOM.enable')
  // 每次从干净存储开始：Chrome profile 会跨运行保留开关与记录，否则「默认关闭」测的是上一次的残留
  await cdp.send('Page.navigate', { url: `${baseUrl}/analysis` })
  await sleep(2500)
  await cdp.evaluate(`(async () => {
    localStorage.clear();
    // 首屏引导会挡住 /analysis；验证只关心分析页，直接把引导标成已完成
    localStorage.setItem('twopoles.v1.meta', JSON.stringify({ onboardingCompleted: true }));
    const wipe = name => new Promise(res => { const r = indexedDB.deleteDatabase(name); r.onsuccess = r.onerror = r.onblocked = () => res(); });
    await wipe('twopoles_motion_series'); await wipe('twopoles_analysis_keyframes');
    return true;
  })()`)
  await cdp.send('Page.navigate', { url: `${baseUrl}/analysis` })
  await sleep(3500)

  console.log('\nU1. 真实 /analysis 页面：选视频 → 预检 → 分析 → 结果')
  const upload = await uploadForResult(cdp)
  ok('上传后显示可访问的分析进度', upload.sawProgress)
  ok('视频可解码并生成结果', upload.prepared && upload.step === 'result', JSON.stringify(upload))
  if (upload.step !== 'result') {
    cdp.close()
    chrome.kill()
    process.exitCode = 1
    return
  }

  const result = await cdp.evaluate(`(async () => {
    const main = document.querySelector('main');
    return {
      action: document.querySelector('.analysis-page')?.dataset.detectedAction,
      actionConfirmed: document.querySelector('.analysis-page')?.dataset.actionConfident === 'true',
      text: main?.innerText ?? '',
      curveCards: document.querySelectorAll('.curve-block').length,
      polylines: document.querySelectorAll('.curve-block polyline').length,
      explainPanel: document.querySelector('.explain-head h2')?.innerText === 'AI 动作解读',
      engineTags: [...document.querySelectorAll('.engine-tag')].map(e => e.innerText),
      hasHipSwitch: [...document.querySelectorAll('.switch-group[aria-label="选择关节"] .switch-chip')]
        .some(button => button.innerText === '髋关节'),
      seriesNote: document.querySelector('.curve-note')?.innerText ?? ''
    };
  })()`)

  console.log('\nU2. 结果页：角度曲线与证据链')
  if (['squat', 'deadlift', 'running'].includes(result.action)) {
    ok('渲染角度曲线卡片', result.curveCards >= 1, String(result.curveCards))
    ok('曲线有折线段', result.polylines >= 1, String(result.polylines))
    ok('支持时标示序列仅在本次会话中查看', result.seriesNote.includes('仅在本次会话中查看'), result.seriesNote)
  }
  const replay = await cdp.evaluate(`(async () => {
    const button = document.querySelector('.rep-phase-actions button:not(:disabled)');
    if (!button) return null;
    const details = button.closest('details');
    if (details) details.open = true;
    button.click();
    const until = Date.now() + 5000;
    do {
      const video = document.querySelector('#motion-review video');
      if (video?.readyState >= 2 && !video.seeking) return { source: video.currentSrc, time: video.currentTime };
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < until);
    return null;
  })()`)
  if (['squat', 'deadlift', 'curl', 'sit-to-stand'].includes(result.action)) {
    ok(
      '点动作阶段可定位本机原片',
      replay?.source.startsWith('blob:') && Number.isFinite(replay.time),
      JSON.stringify(replay)
    )
  }

  console.log('\nU3. 结果页：置信度与解读')
  ok('只有动作已确认时才显示 AI 解读', result.explainPanel === result.actionConfirmed)
  ok(
    '解读默认标注规则原文',
    result.engineTags.length === 0 || result.engineTags.every(t => t === '规则原文'),
    JSON.stringify(result.engineTags)
  )
  // 「不评分」是产品口号本身，不能当成评分证据；只查真正的分数表达
  ok('结果页不给分数', !/得分|总分|\d{1,3}\s*分(?!钟|\/)/.test(result.text.replace(/不评分/g, '')))

  if (result.hasHipSwitch) {
    console.log('\nU4. 切到髋角曲线')
    const hipSwitch = await cdp.evaluate(`(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const btn = [...document.querySelectorAll('.switch-group[aria-label="选择关节"] .switch-chip')].find(b => b.innerText === '髋关节');
      if (!btn) return { clicked: false };
      btn.click(); await sleep(300);
      return { clicked: true, title: document.querySelector('.curve-block h3')?.innerText ?? '', polylines: document.querySelectorAll('.curve-block polyline').length };
    })()`)
    ok('可切换到髋角', hipSwitch.clicked && hipSwitch.title.includes('髋'), JSON.stringify(hipSwitch))
  }

  console.log('\nU5. 历史与趋势')
  const hist = await cdp.evaluate(`(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const btn = [...document.querySelectorAll('button')].find(b => b.innerText.includes('换一个视频'));
    if (btn) btn.click();
    await sleep(600);
    const main = document.querySelector('main');
    return { text: main?.innerText ?? '', trendCards: document.querySelectorAll('.trend-card').length, historyItems: document.querySelectorAll('.an-history li').length };
  })()`)
  ok('分析记录进入历史列表', hist.historyItems >= 1, String(hist.historyItems))
  const supportsTrend = ['squat', 'deadlift', 'running'].includes(result.action)
  ok('长期趋势按动作模板显示', hist.trendCards > 0 === supportsTrend, String(hist.trendCards))
  if (supportsTrend) ok('样本不足时如实标注', hist.text.includes('样本不足'))

  console.log('\nU6. 设置页：新开关默认关闭')
  await cdp.send('Page.navigate', { url: `${baseUrl}/settings` })
  await sleep(3000)
  const settings = await cdp.evaluate(`(() => {
    const labels = [...document.querySelectorAll('label.toggle')];
    const find = name => labels.find(l => l.innerText.includes(name));
    const series = find('保存动作数据');
    return {
      hasSeriesToggle: Boolean(series),
      seriesChecked: series ? series.querySelector('input')?.checked : null,
      privacyCopy: document.body.innerText.includes('画面与视频本身始终不保存')
    };
  })()`)
  ok('设置页有「保存动作数据」开关', settings.hasSeriesToggle)
  ok('该开关默认关闭', settings.seriesChecked === false, String(settings.seriesChecked))
  ok('隐私文案说明画面始终不保存', settings.privacyCopy)

  if (args.includes('--series')) {
    console.log('\nU7. 开启留存后落盘，删除记录时级联清理')
    await cdp.evaluate(`(() => {
      const label = [...document.querySelectorAll('label.toggle')].find(l => l.innerText.includes('保存动作数据'));
      const input = label?.querySelector('input');
      if (input && !input.checked) input.click();
      return input?.checked;
    })()`)
    await sleep(500)
    await cdp.send('Page.navigate', { url: `${baseUrl}/analysis` })
    await sleep(3000)
    const withSeries = await uploadForResult(cdp)
    ok('开启留存后分析仍能生成结果', withSeries.step === 'result', JSON.stringify(withSeries))
    const saved = await cdp.evaluate(`(async () => {
      const open = () => new Promise((res, rej) => { const r = indexedDB.open('twopoles_motion_series', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('series')) r.result.createObjectStore('series') }; });
      const db = await open();
      const keys = await new Promise((res, rej) => { const tx = db.transaction('series', 'readonly'); const q = tx.objectStore('series').getAllKeys(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const rec = await new Promise((res, rej) => { const tx = db.transaction('series', 'readonly'); const q = tx.objectStore('series').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      db.close();
      return { count: keys.length, angles: rec[0]?.angles?.length ?? 0, landmarkJoints: rec[0]?.landmarks?.[0]?.points?.length ?? 0, note: document.querySelector('.curve-note')?.innerText ?? '' };
    })()`)
    ok('开启后序列落进本机 IndexedDB', saved.count >= 1, JSON.stringify(saved))
    if (result.curveCards) ok('落盘记录含逐帧角度', saved.angles > 0, String(saved.angles))
    ok('落盘关键点为 16 关节并集', saved.landmarkJoints === 16, String(saved.landmarkJoints))
    if (saved.note) ok('曲线标注已保存在本机', saved.note.includes('已保存在本机'), saved.note)

    const cascade = await cdp.evaluate(`(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      window.confirm = () => true;
      // U7 结束时停在结果页，先回选视频页才有历史列表
      const back = [...document.querySelectorAll('button')].find(b => b.innerText.includes('换一个视频'));
      if (back) { back.click(); await sleep(900); }
      const link = document.querySelector('.an-history-link');
      if (link) { link.click(); await sleep(1500); }
      // 只断言「被删这条」的引用消失：本次运行可能已产生多条记录，别的记录的关键帧应当保留
      const targetRefs = (() => {
        try {
          const raw = JSON.parse(localStorage.getItem('twopoles.v1.analyses') ?? '[]');
          const newest = [...raw].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
          return (newest?.findings ?? []).map(f => f.keyframeRef).filter(Boolean);
        } catch { return []; }
      })();
      const del = [...document.querySelectorAll('button')].find(b => b.innerText.includes('删除这条记录'));
      if (del) { del.click(); await sleep(1500); }
      const open = () => new Promise((res, rej) => { const r = indexedDB.open('twopoles_motion_series', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const db = await open();
      const keys = await new Promise((res, rej) => { const tx = db.transaction('series', 'readonly'); const q = tx.objectStore('series').getAllKeys(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      const frames = await new Promise((res, rej) => { const r = indexedDB.open('twopoles_analysis_keyframes', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('keyframes')) r.result.createObjectStore('keyframes') }; });
      const kf = await new Promise((res, rej) => { const tx = frames.transaction('keyframes', 'readonly'); const q = tx.objectStore('keyframes').getAllKeys(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      db.close(); frames.close();
      return { remaining: keys.length, keyframesRemaining: kf.length, targetRefs, orphaned: targetRefs.filter(r => kf.includes(r)), hadDeleteButton: Boolean(del) };
    })()`)
    ok('找到详情页删除入口', cascade.hadDeleteButton)
    if (cascade.hadDeleteButton) {
      ok('删除分析记录后动作序列被级联清理', cascade.remaining === 0, JSON.stringify(cascade))
      ok('被删记录的关键帧全部清理', cascade.orphaned.length === 0, JSON.stringify(cascade.orphaned))
    }
  }

  console.log(`\nUI 验证：失败 ${failed} 项`)
  cdp.close()
  chrome.kill()
  process.exitCode = failed ? 1 : 0
}

main().catch(e => {
  console.error(e)
  process.exitCode = 1
})
