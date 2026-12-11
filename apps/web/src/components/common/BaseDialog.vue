<template>
  <Teleport to="body">
    <div v-if="open" class="bd-scrim" @click.self="emit('close')">
      <div
        ref="panel"
        class="bd-panel"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="labelledBy"
        tabindex="-1"
        :style="{ width: maxWidth, maxHeight }"
      >
        <slot />
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useModalA11y } from '@/composables/useModalA11y'

/**
 * 统一弹窗外壳：遮罩、面板、Esc、焦点陷阱、背景 inert、滚动锁、关闭后归还焦点。
 * 只负责外壳；标题栏/内容/页脚由调用方用默认插槽放，样式仍归调用方。
 */
const props = withDefaults(
  defineProps<{
    open: boolean
    /** 标题元素 id，供 aria-labelledby 指向 */
    labelledBy?: string
    maxWidth?: string
    maxHeight?: string
  }>(),
  {
    labelledBy: undefined,
    maxWidth: 'min(840px, 100%)',
    maxHeight: 'min(90vh, 950px)'
  }
)
const emit = defineEmits<{ (e: 'close'): void }>()

const panel = ref<HTMLElement | null>(null)
useModalA11y({ open: computed(() => props.open), panel, onClose: () => emit('close') })
</script>

<style scoped>
.bd-scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal-backdrop);
  background: rgba(17, 22, 26, 0.46);
  backdrop-filter: blur(3px);
  display: grid;
  place-items: center;
  padding: 24px;
}
.bd-panel {
  display: flex;
  flex-direction: column;
  background: var(--color-card);
  border-radius: var(--radius-xl);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-modal);
  overflow: hidden;
}
@media (max-width: 640px) {
  .bd-scrim {
    padding: 0;
  }
  .bd-panel {
    width: 100% !important;
    /* 手机弹窗是整屏 sheet：只设 max-height 时内容短的面板会居中留边，达不到“铺满屏幕”。 */
    height: 100dvh;
    max-height: 100dvh !important;
    border-radius: 0;
    border: 0;
  }
}
</style>
