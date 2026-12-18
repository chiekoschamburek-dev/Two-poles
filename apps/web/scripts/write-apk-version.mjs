// 把 APK 与其版本号落成一份清单，供 App 自检是否有新版。
// 清单是构建产物：写到 dist/apk/version.json，不再提交进源码树，
// 否则每次 npm run build 都会把工作区弄脏，“有没有真的打包”也看不出来。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'

const args = process.argv.slice(2)
const argOf = name => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

const root = resolve(process.cwd())
const gradlePath = join(root, 'android/app/build.gradle')
const apkPath = resolve(argOf('--apk') ?? join(root, 'public/apk/twopoles-debug.apk'))
const outPath = resolve(argOf('--out') ?? join(root, 'dist/apk/version.json'))

if (!existsSync(apkPath)) {
  console.error(
    `[apk-version] 没有找到 APK：${apkPath}\n` +
      '  先构建 APK，或用 --apk 指定路径。网页构建不能静默跳过版本清单，' +
      '否则 App 会以为永远没有新版。'
  )
  process.exit(1)
}

const gradle = readFileSync(gradlePath, 'utf8')
const versionCode = Number(/versionCode\s+(\d+)/.exec(gradle)?.[1] ?? 0)
const versionName = /versionName\s+"([^"]+)"/.exec(gradle)?.[1] ?? ''

if (!versionCode) {
  console.error('[apk-version] 无法从 android/app/build.gradle 读取 versionCode')
  process.exit(1)
}

const bytes = readFileSync(apkPath)
const sha256 = createHash('sha256').update(bytes).digest('hex').toUpperCase()

if (/debug/i.test(apkPath)) {
  console.warn(
    '[apk-version] 注意：正在发布 debuggable APK，只适合内部测试。' +
      '正式发布请用 release 签名包，并用 --apk/--url 指向它。'
  )
}

const manifest = {
  versionCode,
  versionName,
  size: bytes.length,
  sha256,
  url: argOf('--url') ?? '/apk/twopoles-debug.apk'
}

mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
console.log(
  `[apk-version] ${versionName} (${versionCode}) · ${(bytes.length / 1024 / 1024).toFixed(2)}MB · ${sha256.slice(0, 12)}… -> ${outPath}`
)
