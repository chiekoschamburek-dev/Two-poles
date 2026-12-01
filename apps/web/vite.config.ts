import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'
import { motionGlmPlugin } from './server/motion-glm.mjs'

const foodProxy = {
  '/api/food': {
    target: 'http://127.0.0.1:' + (process.env.DEMO_FOOD_PORT ?? '8789'),
    // Leave room for the first DINOv2 inference on a CPU.
    proxyTimeout: 120_000
  }
}

export default defineConfig({
  plugins: [vue(), motionGlmPlugin(fileURLToPath(new URL('../..', import.meta.url)))],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { host: '127.0.0.1', port: 5173, proxy: foodProxy },
  preview: { host: '127.0.0.1', proxy: foodProxy },
  ...(process.env.EVAL === '1' ? {
    build: {
      rollupOptions: {
        input: {
          main: fileURLToPath(new URL('./index.html', import.meta.url)),
          motionEval: fileURLToPath(new URL('./eval/motion-eval.html', import.meta.url))
        }
      }
    }
  } : {})
})
