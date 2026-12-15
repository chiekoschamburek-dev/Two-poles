<template>
  <span class="glyph" :class="variant" aria-hidden="true">
    <svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
      <circle class="orbit" cx="50" cy="50" r="38" />
      <template v-if="variant === 'run'">
        <circle cx="54" cy="23" r="7" />
        <path d="M53 31 49 50l10 8" />
        <path d="M49 50 36 63l-8 18" />
        <path d="M49 50 64 60l9 20" />
        <path d="M54 35 70 40" />
        <path d="M54 36 39 43" />
        <path class="motion" d="M18 78h18M72 20h12" />
      </template>
      <template v-else-if="variant === 'squat'">
        <circle cx="48" cy="22" r="7" />
        <path d="M48 30v24l-10 12" />
        <path d="M38 66l-9 20" />
        <path d="M38 66h20l8 20" />
        <path d="M48 38l16 6" />
        <path class="motion" d="M22 82h56" />
      </template>
      <template v-else-if="variant === 'hinge'">
        <circle cx="62" cy="28" r="7" />
        <path d="M58 35 42 52l4 22" />
        <path d="M42 52 28 72" />
        <path d="M46 74l-6 16" />
        <path d="M58 38l-18 4" />
        <path class="motion" d="M24 84h52" />
      </template>
      <template v-else-if="variant === 'push'">
        <circle cx="56" cy="24" r="7" />
        <path d="M54 31 44 50l8 17" />
        <path d="M44 50 30 66" />
        <path d="M52 67l-8 19" />
        <path d="M54 35 70 50l-4 18" />
        <path class="motion" d="M18 84h64" />
      </template>
      <template v-else-if="variant === 'pull'">
        <circle cx="46" cy="22" r="7" />
        <path d="M46 30v22l-6 18" />
        <path d="M46 35 30 44l-2 14" />
        <path d="M46 35 62 44l2 14" />
        <path d="M40 70l-4 18" />
        <path class="motion" d="M22 84h56" />
      </template>
      <template v-else-if="variant === 'mobility'">
        <circle cx="50" cy="24" r="7" />
        <path d="M50 31v22" />
        <path d="M50 38 32 52" />
        <path d="M50 38l18 14" />
        <path d="M50 53 36 78" />
        <path d="M50 53l14 25" />
        <path class="motion" d="M20 84h60" />
      </template>
      <template v-else-if="variant === 'core'">
        <circle cx="32" cy="34" r="6" />
        <path d="M37 38 54 52l20-2" />
        <path d="M54 52 64 72" />
        <path d="M54 52 40 70" />
        <path d="M30 50h18" />
        <path class="motion" d="M20 84h60" />
      </template>
      <template v-else>
        <circle cx="50" cy="22" r="6" />
        <path d="M50 28v26" />
        <path d="M50 36 34 48" />
        <path d="M50 36l16 12" />
        <path d="M50 54v24" />
        <path class="motion" d="M20 82h60" />
      </template>
    </svg>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ name: string; type?: string }>()

/** 用动作名/类型映射到 8 组抽象体态线稿；不伪造真人照片，也不假装标准姿势 */
const variant = computed(() => {
  const text = `${props.name} ${props.type ?? ''}`
  if (/跑|走|抬腿|开合跳|跳/.test(text)) return 'run'
  if (/深蹲|坐站|台阶|弓步|侧向行走|提踵/.test(text)) return 'squat'
  if (/硬拉|髋|臀桥|猫式|鸟狗|滚颈/.test(text)) return 'hinge'
  if (/俯卧撑|推|肩环绕/.test(text)) return 'push'
  if (/弯举|划船|拉伸/.test(text)) return 'pull'
  if (/热身|转体|摆动|呼吸/.test(text)) return 'mobility'
  if (/死虫|支撑|平板|侧支撑/.test(text)) return 'core'
  return 'hold'
})
</script>

<style scoped>
.glyph {
  display: grid;
  place-items: center;
  color: var(--pole-movement);
}
.glyph svg {
  width: 100%;
  height: 100%;
  overflow: visible;
}
.orbit {
  stroke: var(--color-border);
  stroke-width: 1;
  stroke-dasharray: 2 5;
}
.glyph circle,
.glyph path {
  stroke-width: 2.4;
}
.glyph .motion {
  stroke: var(--color-solar);
  stroke-width: 1.6;
  opacity: 0.72;
}
.glyph.run {
  color: var(--pole-nutrition);
}
.glyph.squat {
  color: var(--pole-movement);
}
.glyph.hinge {
  color: var(--pole-movement-strong);
}
.glyph.push {
  color: var(--color-solar);
}
.glyph.pull {
  color: var(--pole-movement);
}
.glyph.mobility {
  color: var(--color-solar-strong);
}
.glyph.core {
  color: var(--pole-nutrition-strong);
}
</style>
