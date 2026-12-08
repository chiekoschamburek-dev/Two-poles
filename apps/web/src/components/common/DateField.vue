<template>
  <label class="df">
    <span v-if="label" class="df-label">{{ label }}</span>
    <input
      class="df-input"
      type="date"
      :value="modelValue"
      :min="min"
      :max="max"
      :disabled="disabled"
      :aria-label="label ? undefined : ariaLabel"
      @input="onInput"
    />
  </label>
</template>

<script setup lang="ts">
/** 统一的日期输入：ISO 字符串进出，带最小/最大约束与一致的外观。 */
withDefaults(
  defineProps<{
    modelValue: string
    label?: string
    /** 无可见标签时的无障碍名称 */
    ariaLabel?: string
    min?: string
    max?: string
    disabled?: boolean
  }>(),
  { label: undefined, ariaLabel: '日期', min: undefined, max: undefined, disabled: false }
)
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>()

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}
</script>

<style scoped>
.df {
  display: grid;
  gap: 6px;
}
.df-label {
  font-size: 11px;
  color: var(--color-text-muted);
}
.df-input {
  min-height: var(--target-size);
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-card);
  color: var(--color-ink);
  font: inherit;
  font-size: 13px;
}
.df-input:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.df-input:disabled {
  opacity: 0.6;
}
</style>
