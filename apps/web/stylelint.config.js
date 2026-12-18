import standard from 'stylelint-config-standard'
import strictValue from 'stylelint-declaration-strict-value'

/**
 * 设计令牌守卫。
 *
 * 目标不是"风格统一"，是让尺度不能再悄悄漂移：颜色、圆角、字距、z-index 必须走
 * tokens.css 的变量，字号只允许落在下方白名单里。新增字面量会直接让 lint 变红，
 * 而不是等半年后有人发现全站有 12 个断点、12 档字号。
 *
 * 刻意不启用 scale-unlimited/*：现状是 4300+ 处 px 字面量，一次性全红会让门禁
 * 失去意义。先守住"新增不许再乱"，存量由第 2 步分批收敛。
 */
const FONT_SIZES = new Set([
  '9px', // 图表轴标签与极小徽标
  '11px', // 中文小标签的下限
  '12px',
  '13px',
  '14px',
  '16px',
  '18px',
  '22px',
  '26px',
  '34px',
  '44px',
  '72px', // 组间休息倒计时
  '88px' // 计时/计步面板的大数字
])

export default {
  extends: [standard],
  customSyntax: 'postcss-html',
  plugins: [strictValue],
  overrides: [
    {
      files: ['**/*.vue'],
      customSyntax: 'postcss-html'
    }
  ],
  ignoreFiles: [
    'dist/**',
    'dist-lite/**',
    'node_modules/**',
    'public/**',
    'android/**',
    'eval/**',
    // tokens.css 本身就是字面量的定义处，不能要求它引用自己
    'src/styles/tokens.css'
  ],
  rules: {
    // ===== 令牌强制 =====
    // ignoreVariables: true —— 插件只接受 boolean 或 {属性: boolean}，不接受变量名列表。
    // 语义是"任何 var() 都放行"，正好符合需求：字面量必须换成变量，变量本身不校验
    // （变量是否已定义由第 0 步的引用审计负责，不在这里重复）。
    'scale-unlimited/declaration-strict-value': [
      ['/color/', 'border-radius', 'z-index', 'letter-spacing'],
      {
        ignoreVariables: true,
        ignoreValues: {
          // 语义化关键字与零值
          '/color/': ['transparent', 'currentColor', 'inherit', 'initial', 'unset', 'none'],
          'border-radius': ['0', '50%', 'inherit'],
          'z-index': ['auto', '-1', '0'],
          'letter-spacing': ['normal', '0']
        },
        disableFix: true,
        // 不设 severity：一旦变红必须处理，不允许"先记着"
        // 用插件的占位符把属性名和值带上，否则报错信息里看不出是哪一条
        message: '"${value}" 不是令牌：${property} 必须用 tokens.css 变量或白名单值'
      }
    ],

    // ===== 字号白名单 =====
    'declaration-property-value-allowed-list': [
      {
        'font-size': [...FONT_SIZES]
      },
      {
        message: `font-size 只允许：${[...FONT_SIZES].join(' / ')}。新增档位请先在 tokens.css 里加变量`
      }
    ],

    // ===== 关掉与本项目现状冲突的规则 =====
    // 组件里大量单行紧凑 CSS（ToastRegion/BaseButton 等），强制换行会制造无意义 diff
    'declaration-empty-line-before': null,
    'rule-empty-line-before': null,
    'comment-empty-line-before': null,
    'custom-property-empty-line-before': null,
    'at-rule-empty-line-before': null,
    'selector-class-pattern': null,
    'no-descending-specificity': null,
    // 短十六进制（#fff）与长十六进制混用：第 2 步统一，此处不阻塞
    'color-hex-length': null,
    // rgb()/rgba() 与现代语法混用，存量多
    'color-function-notation': null,
    'alpha-value-notation': null,
    'color-function-alias-notation': null,
    // 媒体查询里的 px 是断点值，不是设计令牌（CSS 变量无法用在 @media 中）
    'media-feature-range-notation': null,
    'custom-property-pattern': null,
    'value-keyword-case': null,
    'shorthand-property-no-redundant-values': null,
    'declaration-block-no-redundant-longhand-properties': null,
    // Vue SFC 语法：:deep() / :slotted() / :global() 与 v-bind() 都是合法写法
    'selector-pseudo-class-no-unknown': [
      true,
      {
        ignorePseudoClasses: ['deep', 'slotted', 'global', 'export']
      }
    ],
    // Safari 仍需 -webkit-backdrop-filter / -webkit-mask-image；appearance 的 -moz/-webkit
    // 前缀是 Firefox/旧 Safari 的必需回退。这些不能删，只能登记为已知必需。
    // 注意：ignoreProperties 匹配的是带前缀的完整属性名，不是不带前缀的写法。
    'property-no-vendor-prefix': [
      true,
      {
        ignoreProperties: ['-webkit-backdrop-filter', '-webkit-mask-image', '-moz-appearance', '-webkit-appearance']
      }
    ],
    // keyframes 名用 camelCase（shimmerSweep / slideInUp），标准配置要求 kebab-case
    'keyframes-name-pattern': null
  }
}
