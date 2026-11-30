import { createRequire } from 'node:module'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const [source, target, vite = 'http://127.0.0.1:5177'] = process.argv.slice(2)
if (!source || !target) throw new Error('用法：node tools/prepare_food_acceptance_inputs.mjs <原图目录> <JPEG 目录> [Vite 网址]')
const origin = new URL(vite)
if (origin.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
  throw new Error('请使用本机 Vite 服务')
}
const inputRoot = resolve(source)
const outputRoot = resolve(target)
const relativeOutput = relative(inputRoot, outputRoot)
if (!isAbsolute(relativeOutput) && relativeOutput !== '..' && !relativeOutput.startsWith('..' + sep)) {
  throw new Error('JPEG 目录需要在原图目录之外')
}
const mime = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp']
])
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.DEMO_PLAYWRIGHT_PATH || 'playwright')
const browser = await chromium.launch({ headless: true, executablePath: process.env.DEMO_CHROME_PATH })
let prepared = 0
try {
  const page = await browser.newPage()
  await page.goto(new URL('/food', origin).href)
  const files = await readdir(inputRoot, { recursive: true, withFileTypes: true })
  for (const file of files) {
    const contentType = mime.get(file.name.split('.').at(-1).toLowerCase())
    if (!file.isFile() || !contentType) continue
    const input = join(file.parentPath, file.name)
    const jpeg = await page.evaluate(async ({ bytes, name, contentType }) => {
      const { prepareModelImage } = await import('/src/utils/modelImage.ts')
      const binary = Uint8Array.from(atob(bytes), char => char.charCodeAt(0))
      const image = new File([binary], name, { type: contentType })
      const encoded = await prepareModelImage(image)
      if (!encoded.startsWith('data:image/jpeg;base64,')) throw new Error('没有得到 JPEG 输出')
      return encoded.slice('data:image/jpeg;base64,'.length)
    }, { bytes: (await readFile(input)).toString('base64'), name: file.name, contentType })
    const output = join(outputRoot, relative(inputRoot, input) + '.jpg')
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, Buffer.from(jpeg, 'base64'))
    prepared++
  }
} finally {
  await browser.close()
}
console.log('浏览器预处理完成', prepared, '张')
