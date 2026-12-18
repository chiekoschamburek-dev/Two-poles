<template>
  <!-- 分段切换条：一个轨道里的互斥选项。比并排的实心按钮安静，也不抢同段主按钮的焦点 -->
  <div class="seg" role="group" :aria-label="label || undefined">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      class="seg-btn"
      :class="{ on: option.value === modelValue }"
      :aria-pressed="option.value === modelValue"
      :disabled="option.disabled"
      @click="select(option)"
    >
      {{ option.label }}
    </button>
  </div>
</template>

<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    modelValue: string
    options: { value: string; label: string; disabled?: boolean }[]
    label?: string
  }>(),
  {
    label: ''
  }
)
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>()

function select(option: { value: string; disabled?: boolean }) {
  if (option.disabled || option.value === props.modelValue) return
  emit('update:modelValue', option.value)
}
</script>

<style scoped>
.seg {
  display: inline-flex;
  gap: 4px;
  max-width: 100%;
  padding: 4px;
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--color-neutral-soft) 78%, transparent);
  box-shadow: inset 0 0 0 1px var(--color-border);
  overflow-x: auto;
  scrollbar-width: none;
}
.seg::-webkit-scrollbar {
  display: none;
}
.seg-btn {
  min-height: 36px;
  padding: 0 15px;
  border-radius: var(--radius-md);
  font-family: var(--font-family);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--color-text-muted);
  background: transparent;
  white-space: nowrap;
  transition:
    background var(--motion-fast),
    color var(--motion-fast),
    box-shadow var(--motion-fast),
    transform var(--motion-fast);
}
.seg-btn:hover:enabled {
  color: var(--color-ink);
}
.seg-btn.on {
  color: var(--color-ink);
  background: var(--color-card);
  box-shadow:
    var(--shadow-soft),
    inset 0 0 0 1px var(--color-border);
}
.seg-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
@media (pointer: coarse) {
  .seg-btn {
    min-height: var(--target-size);
  }
}
</style>
