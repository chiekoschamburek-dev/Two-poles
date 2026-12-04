<template>
  <article class="card" :class="[variant, { interactive }]"><slot /></article>
</template>

<script setup lang="ts">
/**
 * 全站只有两种表面：
 *   default / flush —— 纸面：白底 + 1px 发丝线 + 顶亮内描边，不再靠投影"浮"起来
 *   ink             —— 仪表面：深墨 + 细网格，只给承载数据仪表的那一块
 * flush 用于自带表头/行分隔的面板（首页时间轴、周报账本），避免两层 padding 打架。
 *
 * 已删除的参数：
 *   glass —— 零调用。它带着 backdrop-filter 与一段 reduced-transparency 分支，
 *            留着只会让人以为"玻璃面"还是可选表面。
 *   ink   —— 零调用。深色仪表面唯一的消费者是 TwoPoleDial，而它自己就有 tone="ink"，
 *            走的是组件内样式，不经过 BaseCard。要恢复时连同 .card.ink 一起加回。
 */
withDefaults(
  defineProps<{
    interactive?: boolean
    variant?: 'default' | 'flush'
  }>(),
  { interactive: false, variant: 'default' }
)
</script>

<style scoped>
.card {
  position: relative;
  background: var(--color-card);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  /* 内距走变量，调用方要改直接给 --card-pad，不必和组件抢选择器优先级 */
  padding: var(--card-pad, var(--space-6));
  box-shadow: var(--inner-light);
  transition:
    border-color var(--motion-base) var(--easing-ease-out),
    background var(--motion-base);
}

/* 悬停只交换边框颜色，不做位移——"浮起来"是 2.x 的手感，别带回来 */
.card.interactive:hover {
  border-color: var(--hair-strong);
}

.card.flush {
  --card-pad: 0;
  overflow: hidden;
}
</style>
