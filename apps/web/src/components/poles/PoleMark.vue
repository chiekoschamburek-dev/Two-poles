<template>
  <svg
    class="pole-mark"
    :class="{ glow }"
    :width="size"
    :height="size"
    viewBox="0 0 64 64"
    aria-hidden="true"
    focusable="false"
  >
    <circle class="ring" cx="32" cy="32" r="21.5" />
    <path v-if="pole !== 'nutrition'" class="arc movement" d="M16.3 16.3A22.2 22.2 0 0 1 47.7 16.3" />
    <path v-if="pole !== 'movement'" class="arc nutrition" d="M47.7 47.7A22.2 22.2 0 0 1 16.3 47.7" />
    <circle v-if="pole !== 'nutrition'" class="dot movement" cx="10.5" cy="32" r="3.1" />
    <circle v-if="pole !== 'movement'" class="dot nutrition" cx="53.5" cy="32" r="3.1" />
  </svg>
</template>

<script setup lang="ts">
/**
 * 两仪标记：上半弧 = 运动（左极），下半弧 = 饮食（右极），
 * both 时两弧合成一个完整的圆——桥接区与双极预览都用它。
 * 中心透镜是这次品牌升级新增的“瞳孔”，让标记更像一台正在读数的仪器。
 */
withDefaults(
  defineProps<{
    pole?: 'movement' | 'nutrition' | 'both'
    size?: number
    glow?: boolean
  }>(),
  { pole: 'both', size: 28, glow: false }
)
</script>

<style scoped>
.pole-mark {
  display: block;
  flex: none;
  overflow: visible;
}
.pole-mark.glow {
  filter: drop-shadow(0 0 7px var(--color-wash-solar));
}
.ring {
  fill: none;
  stroke: var(--color-border-strong);
  stroke-width: 3.6;
  opacity: 0.72;
}
.arc {
  fill: none;
  stroke-width: 5.6;
  stroke-linecap: round;
}
.dot {
  stroke: none;
}
.arc.movement {
  stroke: var(--pole-movement);
}
.arc.nutrition {
  stroke: var(--pole-nutrition);
}
.dot.movement {
  fill: var(--pole-movement);
}
.dot.nutrition {
  fill: var(--pole-nutrition);
}
</style>
