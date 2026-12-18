<template>
  <article class="card" :class="[variant, tone, { interactive }]"><slot /></article>
</template>

<script setup lang="ts">
/**
 * 全站两类表面：
 *   paper / flush —— 暖纸面：暖白底 + 1px 暖边 + 顶部高光，不再靠投影“浮”起来
 *   ink           —— 深色仪表面：深松渐变 + 细网格，只给承载数据仪表的那一块
 *   wash-*        —— 极色渐晕：栏头、入口牌、提示卡，用来给两极加温度
 *   glass         —— 只给确实压在内容上的浮层
 *
 * flush 用于自带表头/行分隔的面板（首页时间轴、周报账本），避免两层 padding 打架。
 */
withDefaults(
  defineProps<{
    interactive?: boolean
    variant?: 'default' | 'flush'
    tone?: 'paper' | 'wash-movement' | 'wash-nutrition' | 'wash-solar' | 'ink' | 'glass'
  }>(),
  { interactive: false, variant: 'default', tone: 'paper' }
)
</script>

<style scoped>
.card {
  position: relative;
  background: var(--color-card);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xl);
  /* 内距走变量，调用方要改直接给 --card-pad，不必和组件抢选择器优先级 */
  padding: var(--card-pad, var(--space-6));
  box-shadow: var(--shadow-soft);
  transition:
    border-color var(--motion-base) var(--easing-ease-out),
    transform var(--motion-base) var(--easing-ease-out),
    box-shadow var(--motion-base) var(--easing-ease-out),
    background var(--motion-base);
}

.card.interactive:hover {
  transform: translateY(-2px);
  border-color: var(--color-border-strong);
  box-shadow: var(--shadow-lift);
}

.card.flush {
  --card-pad: 0;
  overflow: hidden;
}

.card.wash-movement {
  background: radial-gradient(130% 120% at 0% 0%, var(--color-wash-movement), transparent 62%), var(--color-card);
}

.card.wash-nutrition {
  background: radial-gradient(130% 120% at 100% 0%, var(--color-wash-nutrition), transparent 62%), var(--color-card);
}

.card.wash-solar {
  background: radial-gradient(130% 120% at 50% 0%, var(--color-wash-solar), transparent 64%), var(--color-card);
}

.card.glass {
  background: var(--surface-glass-strong);
  backdrop-filter: blur(16px) saturate(1.15);
  -webkit-backdrop-filter: blur(16px) saturate(1.15);
  box-shadow: var(--shadow-float);
}

/* 墨面：变量在卡片内覆盖，子组件自动变浅色 */
.card.ink {
  background:
    linear-gradient(var(--ink-panel-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--ink-panel-line) 1px, transparent 1px), var(--gradient-ink-panel);
  background-size:
    40px 40px,
    40px 40px,
    auto;
  border-color: var(--ink-panel-line);
  box-shadow: var(--shadow-card-lg);
  color: var(--ink-panel-fg);
  --color-bg: var(--ink-panel-bottom);
  --color-text-primary: var(--ink-panel-fg);
  --color-text-secondary: rgba(244, 239, 230, 0.78);
  --color-text-muted: var(--ink-panel-muted);
  --color-ink: var(--ink-panel-fg);
  --color-card: rgba(255, 255, 255, 0.055);
  --color-card-raised: rgba(255, 255, 255, 0.08);
  --color-border: var(--ink-panel-line);
  --color-border-strong: rgba(244, 239, 230, 0.24);
  --color-divider: rgba(244, 239, 230, 0.08);
  --hair: rgba(244, 239, 230, 0.12);
  --hair-soft: rgba(244, 239, 230, 0.07);
  --hair-strong: rgba(244, 239, 230, 0.22);
  --surface-field: rgba(255, 255, 255, 0.06);
  --color-accent-soft: rgba(79, 224, 193, 0.12);
  --color-caution-soft: rgba(243, 196, 103, 0.12);
  --color-danger-soft: rgba(255, 122, 106, 0.12);
  --color-neutral-soft: rgba(255, 255, 255, 0.06);
}

.card.ink.interactive:hover {
  border-color: rgba(244, 239, 230, 0.26);
}
</style>
