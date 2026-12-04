// 把当前 baseline/*.series.json 冻结成评测夹具（fixtures/），并写 manifest 记录哈希。
//
// 为什么需要它：eval:motion 每次都会重采样逐帧序列，同一条素材换姿态后端/换一次运行就可能
// 采到不同 landmarks，replay 门禁会随之漂移。replay 只读 fixtures/，要刷新必须显式运行本脚本
// （或 eval:motion --recapture 后重跑本脚本），这样"改动算法"和"改动评测数据"永远是两次可审计的动作。
//
// 冻结夹具入仓库（当前 3 条约 2.6MB），干净签出的 CI 才能真跑 replay 门禁；manifest.json 记录
// sha256 用来校验夹具没有被篡改。baseline/ 仍是本机可再生产物，不入库。
// 注意：重采必须用 `--target preview`（worker/GPU）。dev 模式强制主线程 CPU，
// 采到的 landmarks 会让 easy-run 这类片子被判成 deadlift（2026-11-27 实测）。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const UI_ROOT = resolve(import.meta.dirname, '../..')
const BASELINE = resolve(UI_ROOT, 'scripts/motion-eval/baseline')
const FIXTURES = resolve(UI_ROOT, 'scripts/motion-eval/fixtures')
const MANIFEST = resolve(FIXTURES, 'manifest.json')

const clips = existsSync(BASELINE)
  ? readdirSync(BASELINE)
      .filter(file => file.endsWith('.series.json'))
      .sort()
  : []
if (!clips.length) {
  console.error('baseline/ 下没有 .series.json，先跑 npm run eval:motion -- --recapture 采样')
  process.exit(1)
}

mkdirSync(FIXTURES, { recursive: true })
const entries = clips.map(file => {
  const source = resolve(BASELINE, file)
  const bytes = readFileSync(source)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  writeFileSync(resolve(FIXTURES, file), bytes)
  const parsed = JSON.parse(bytes.toString('utf8'))
  return {
    clip: file.replace(/\.series\.json$/, ''),
    file,
    sha256,
    bytes: bytes.length,
    fps: parsed.fps ?? null,
    capturedAt: parsed.capturedAt ?? null,
    frameCount: Array.isArray(parsed.frames) ? parsed.frames.length : null
  }
})
writeFileSync(
  MANIFEST,
  JSON.stringify(
    {
      schemaVersion: 1,
      frozenAt: new Date().toISOString(),
      note: 'replay 只读 fixtures/；刷新夹具必须显式重跑 freeze-fixtures，保证评测数据变更可审计',
      clips: entries
    },
    null,
    2
  )
)
console.log(`已冻结 ${entries.length} 条夹具 -> ${FIXTURES}`)
for (const entry of entries)
  console.log(`  ${entry.clip.padEnd(20)} ${entry.sha256.slice(0, 12)} ${entry.frameCount ?? '?'} 帧`)
