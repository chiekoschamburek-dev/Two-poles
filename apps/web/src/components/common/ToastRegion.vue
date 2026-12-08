<template>
  <div class="toasts" aria-live="polite" aria-atomic="true">
    <TransitionGroup name="toast"
      ><div v-for="toast in store.toasts" :key="toast.id" class="toast" :class="toast.type">
        <div class="toast-icon">
          <CheckCircle v-if="toast.type === 'success'" /><AlertTriangle v-else-if="toast.type === 'warning'" /><XCircle
            v-else-if="toast.type === 'error'"
          /><Info v-else />
        </div>
        <div>
          <strong>{{ toast.title }}</strong>
          <p v-if="toast.message">{{ toast.message }}</p>
          <button v-if="toast.action" type="button" class="toast-action" @click="runAction(toast)">
            {{ toast.action.label }}
          </button>
        </div>
        <button v-if="toast.dismissible" aria-label="关闭" @click="store.dismissToast(toast.id)">
          <X :size="16" />
        </button></div
    ></TransitionGroup>
  </div>
</template>
<script setup lang="ts">
import { CheckCircle, AlertTriangle, XCircle, Info, X } from 'lucide-vue-next'
import { useAppStore } from '@/stores/app'
import type { Toast } from '@/types/domain'
const store = useAppStore()

function runAction(toast: Toast) {
  toast.action?.run()
  store.dismissToast(toast.id)
}
</script>
<style scoped>
.toasts {
  position: fixed;
  right: 24px;
  top: 106px;
  z-index: var(--z-toast);
  display: grid;
  gap: 10px;
  width: min(360px, calc(100vw - 32px));
}
.toast {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 14px 15px;
  border-radius: var(--radius-xl);
  background: var(--surface-glass-strong);
  backdrop-filter: blur(14px) saturate(1.4);
  -webkit-backdrop-filter: blur(14px) saturate(1.4);
  box-shadow: var(--shadow-card-lg), var(--inner-light);
  border-left: 4px solid;
  animation: slideInRight var(--motion-base) var(--easing-ease-out);
}
.toast.success {
  border-color: var(--color-success);
}
.toast.warning {
  border-color: var(--color-caution);
}
.toast.error {
  border-color: var(--color-danger);
}
.toast.info {
  border-color: var(--color-accent);
}
.toast-icon {
  flex: none;
  animation: bounceIn var(--motion-slow) var(--easing-spring) both;
}
.success .toast-icon {
  color: var(--color-success);
}
.warning .toast-icon {
  color: var(--color-caution);
}
.error .toast-icon {
  color: var(--color-danger);
}
.info .toast-icon {
  color: var(--color-accent);
}
.toast div:nth-child(2) {
  flex: 1;
}
.toast strong {
  font-size: 14px;
}
.toast p {
  font-size: 12px;
  color: var(--color-text-secondary);
  margin: 4px 0 0;
}
.toast button {
  color: var(--color-text-muted);
}
.toast-action {
  margin-top: 8px;
  min-height: 32px;
  padding: 4px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-card);
  color: var(--color-ink) !important;
  font: inherit;
  font-size: 12px;
}
.toast-action:hover {
  border-color: var(--color-border-strong);
}
.toast-action:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.toast-enter-active,
.toast-leave-active {
  transition: all 0.25s;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(30px);
}
@media (max-width: 767px) {
  .toasts {
    top: 82px;
    right: 16px;
  }
}
</style>
