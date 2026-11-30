import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const web = join(root, 'apps', 'web')
const training = join(root, 'food-trainning')
const windows = process.platform === 'win32'
const localPython = windows
  ? join(training, '.venv', 'Scripts', 'python.exe')
  : join(training, '.venv', 'bin', 'python')
const python = process.env.DEMO_PYTHON
  ? resolve(root, process.env.DEMO_PYTHON)
  : existsSync(localPython) ? localPython : windows ? 'py' : 'python3'
const foodEnv = { ...process.env }
if (foodEnv.DEMO_FOOD_CHECKPOINT) {
  foodEnv.DEMO_FOOD_CHECKPOINT = resolve(root, foodEnv.DEMO_FOOD_CHECKPOINT)
}

const children = [
  spawn(python, ['-m', 'foodkit.demo_server'], { cwd: training, env: foodEnv, stdio: 'inherit' })
]
if (!process.argv.includes('--food-only')) {
  const args = process.argv.slice(2).filter(arg => arg !== '--preview')
  const viteArgs = process.argv.includes('--preview') ? ['preview', ...args] : args
  children.push(spawn(process.execPath, [join(web, 'node_modules', 'vite', 'bin', 'vite.js'), ...viteArgs], {
    cwd: web,
    stdio: 'inherit'
  }))
}

let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const child of children) child.kill()
}

for (const child of children) {
  child.once('error', error => {
    console.error(error.message)
    stop(1)
  })
  child.once('exit', (code, signal) => stop(code ?? (signal ? 1 : 0)))
}

process.once('SIGINT', () => stop(0))
process.once('SIGTERM', () => stop(0))
