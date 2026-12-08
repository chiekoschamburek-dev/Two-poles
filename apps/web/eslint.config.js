import pluginVue from 'eslint-plugin-vue'
import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript'
import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'

/**
 * 平面配置（ESLint 10）。三段组成：
 *   1. eslint-plugin-vue 的 flat/recommended —— 模板与 SFC 结构规则
 *   2. vueTsConfigs.recommended —— TS 规则（不做类型检查，typecheck 已由 vue-tsc 单独把关）
 *   3. skip-formatting —— 关掉与 Prettier 冲突的排版规则
 *
 * 刻意不开 type-aware 规则：项目已有 `npm run typecheck`（vue-tsc），重复一遍只会让 lint 慢 10 倍。
 */
export default defineConfigWithVueTs(
  {
    name: 'twopoles/ignores',
    ignores: [
      'dist/**',
      'dist-lite/**',
      'node_modules/**',
      'public/**',
      'android/**',
      // esbuild 打包产物（由 selfcheck / eval 脚本生成，体积大且非源码）
      '.selfcheck.mjs',
      '.eval-*.mjs',
      '.eval-ui-chrome/**',
      '.eval-chrome/**',
      '.sync-test.mjs',
      'eval/**',
      'scripts/motion-eval/fixtures/**',
      // Capacitor 与图标脚本直接操作产物，不走应用代码规范
      'scripts/prepare-capacitor-dist.mjs',
      'scripts/generate-icons.mjs',
      'scripts/write-apk-version.mjs'
    ]
  },
  pluginVue.configs['flat/recommended'],
  vueTsConfigs.recommended,
  skipFormatting,
  {
    name: 'twopoles/rules',
    rules: {
      // 组件名统一 PascalCase（views/components 下都是多词）
      'vue/multi-word-component-names': 'off',
      // 模板里 v-for 与 v-if 同层的写法在本站有多处（列表为空时直接不渲染），保留
      'vue/no-v-for-v-if-on-same-element': 'off',
      // 未使用变量：下划线前缀放行（解构占位、回调签名需要）
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_'
        }
      ],
      // any 在识别结果/远端快照处无法避免（服务端 JSON 无 schema），降为警告
      '@typescript-eslint/no-explicit-any': 'warn'
    }
  }
)
