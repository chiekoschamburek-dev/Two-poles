<template>
  <button
    class="base-button"
    :class="[variant, size, `tone-${tone}`]"
    :disabled="disabled"
    @click="$emit('click', $event)"
  >
    <component :is="icon" v-if="icon" :size="size === 'sm' ? 15 : 17" /><span><slot /></span>
  </button>
</template>
<script setup lang="ts">
import type { Component } from 'vue'
withDefaults(
  defineProps<{
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
    size?: 'sm' | 'md' | 'lg'
    /** 极色 CTA：运动页用 movement，饮食页用 nutrition，协同/警示用 solar */
    tone?: 'ink' | 'movement' | 'nutrition' | 'solar'
    disabled?: boolean
    icon?: Component
  }>(),
  { variant: 'primary', size: 'md', tone: 'ink', disabled: false, icon: undefined }
)
defineEmits<{ (e: 'click', event: MouseEvent): void }>()
</script>
<style scoped>
.base-button {
  --btn-bg: var(--color-ink);
  --btn-fg: var(--color-bg);
  --btn-border: transparent;
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  white-space: nowrap;
  border: 1px solid var(--btn-border);
  border-radius: var(--radius-md);
  font-family: var(--font-family);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  color: var(--btn-fg);
  background: var(--btn-bg);
  min-height: 44px;
  padding: 0 18px;
  transition:
    transform var(--motion-fast) var(--easing-ease-out),
    filter var(--motion-fast),
    border-color var(--motion-fast),
    background var(--motion-fast),
    box-shadow var(--motion-fast);
}
.base-button > span,
.base-button > :first-child {
  position: relative;
  z-index: var(--z-local-base);
}
.base-button:hover:not(:disabled) {
  filter: brightness(1.06);
  transform: translateY(-1px);
}
.base-button:active:not(:disabled) {
  transform: translateY(1px);
  filter: brightness(0.98);
}
.base-button:focus-visible {
  outline: none;
  box-shadow:
    0 0 0 2px var(--color-bg),
    0 0 0 4px var(--color-solar);
}

.primary {
  --btn-bg: var(--color-ink);
  --btn-fg: var(--color-bg);
  box-shadow: var(--shadow-soft);
}
.primary.tone-movement {
  --btn-bg: var(--gradient-ember);
  --btn-fg: var(--color-on-accent);
  box-shadow: var(--shadow-glow-movement);
}
.primary.tone-nutrition {
  --btn-bg: var(--gradient-jade);
  --btn-fg: var(--color-on-accent);
  box-shadow: var(--shadow-glow-nutrition);
}
.primary.tone-solar {
  --btn-bg: var(--gradient-solar);
  --btn-fg: var(--color-on-caution);
  box-shadow: var(--shadow-glow-solar);
}

.secondary {
  --btn-bg: var(--color-card);
  --btn-fg: var(--color-ink);
  --btn-border: var(--color-border-strong);
  box-shadow: var(--inner-light);
}
.secondary:hover:not(:disabled) {
  --btn-border: var(--color-ink);
}

.ghost {
  --btn-bg: var(--color-neutral-soft);
  --btn-fg: var(--color-text-secondary);
  --btn-border: transparent;
}
.ghost:hover:not(:disabled) {
  --btn-bg: var(--color-card);
  --btn-fg: var(--color-ink);
  --btn-border: var(--color-border);
}

.danger {
  --btn-bg: var(--color-danger);
  --btn-fg: var(--color-on-danger);
}
.danger:hover:not(:disabled) {
  --btn-bg: var(--color-danger-strong);
}
.danger:focus-visible {
  box-shadow:
    0 0 0 2px var(--color-bg),
    0 0 0 4px var(--color-danger);
}

.sm {
  min-height: 36px;
  padding: 0 13px;
  font-size: 13px;
  border-radius: var(--radius-base);
}
.lg {
  min-height: 50px;
  padding: 0 24px;
  font-size: 16px;
  border-radius: var(--radius-lg);
}

@media (pointer: coarse) {
  .sm {
    min-height: var(--target-size);
  }
}

@media (prefers-reduced-motion: reduce) {
  .base-button:hover:not(:disabled),
  .base-button:active:not(:disabled) {
    transform: none;
  }
}
</style>
