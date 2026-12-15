<template>
  <span class="lockup" :class="[size, { compact }]">
    <PoleMark :size="markSize" :glow="glow" class="mark" />
    <span v-if="!compact" class="copy">
      <b>两仪</b>
      <span class="latin">TwoPoles</span>
    </span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import PoleMark from '@/components/poles/PoleMark.vue'

const props = withDefaults(
  defineProps<{
    size?: 'sm' | 'md' | 'lg'
    compact?: boolean
    glow?: boolean
  }>(),
  { size: 'md', compact: false, glow: false }
)

const markSize = computed(() => (props.size === 'lg' ? 38 : props.size === 'sm' ? 22 : 28))
</script>

<style scoped>
.lockup {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.mark {
  flex: none;
}
.copy {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
  white-space: nowrap;
}
.copy b {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: var(--tracking-tight);
  color: var(--color-ink);
}
.latin {
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: var(--tracking-micro);
  text-transform: uppercase;
  color: var(--color-text-muted);
}
.lg .copy b {
  font-size: 26px;
}
.sm .copy b {
  font-size: 18px;
}
.compact {
  gap: 0;
}
</style>
