<template>
  <span class="badge" :class="variant"><span class="dot" aria-hidden="true"></span><slot /></span>
</template>
<script setup lang="ts">
withDefaults(defineProps<{ variant?: 'success' | 'warning' | 'danger' | 'info' | 'neutral' }>(), { variant: 'neutral' })
</script>
<style scoped>
/* 语义色只描述状态；圆点形状做非颜色冗余：实心=已达成/需注意/错误，空心=进行中或未开始 */
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}
.success {
  color: var(--color-success);
  background: var(--color-success-soft);
  border-color: var(--color-accent-line);
}
.warning {
  color: var(--color-caution-strong);
  background: var(--color-caution-soft);
  border-color: var(--color-solar-line);
}
.danger {
  color: var(--color-danger);
  background: var(--color-danger-soft);
  border-color: rgba(167, 43, 29, 0.22);
}
.neutral {
  color: var(--color-neutral);
  background: var(--color-neutral-soft);
  border-color: var(--color-border);
}
.info {
  color: var(--color-accent);
  background: var(--color-card);
  border-color: var(--color-accent-line);
}
.info .dot {
  background: transparent;
  box-shadow: inset 0 0 0 1.5px currentColor;
}
</style>
