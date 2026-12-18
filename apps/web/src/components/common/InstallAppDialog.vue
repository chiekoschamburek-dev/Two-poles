<template>
  <BaseDialog
    :open="open"
    labelled-by="install-title"
    max-width="min(480px, 100%)"
    max-height="min(90vh, 760px)"
    @close="close"
  >
    <header class="dlg-head">
      <div>
        <h2 id="install-title">安装 App</h2>
      </div>
      <button class="x" type="button" aria-label="关闭" @click="close">✕</button>
    </header>

    <div class="dlg-body">
      <p class="intro">用浏览器把两仪安装成独立窗口，继续使用当前浏览器中的本机记录。</p>

      <section class="plat">
        <div class="plat-head"><Monitor :size="16" /> 电脑</div>
        <p>
          电脑上可以用浏览器的"安装应用"把本站装成独立窗口。Chrome / Edge 在地址栏点安装图标，或在菜单里选「安装应用」。
        </p>
        <p class="fine">请保持本机服务运行，并使用相同的浏览器和网址访问。</p>
      </section>

      <!-- 浏览器给了安装事件时，才出现这个系统安装弹窗入口 -->
      <section v-if="deferredPrompt" class="plat pwa">
        <div class="plat-head"><Download :size="16" /> 浏览器一键安装</div>
        <p>
          你的浏览器支持把本站安装成独立应用。点下面的按钮会弹出<strong>浏览器/系统的安装确认框</strong>——那是浏览器弹的，不是网页页面弹窗。
        </p>
        <div class="actions">
          <BaseButton size="sm" @click="installPwa">一键安装到设备</BaseButton>
        </div>
      </section>
    </div>
  </BaseDialog>
</template>
<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { Download, Monitor } from 'lucide-vue-next'
import BaseButton from './BaseButton.vue'
import BaseDialog from './BaseDialog.vue'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}
const deferredPrompt = ref<BeforeInstallPromptEvent | null>(null)
function captureInstallPrompt(e: Event) {
  e.preventDefault() // 拦下浏览器的默认安装提示，等用户点我们自己的按钮再触发
  deferredPrompt.value = e as BeforeInstallPromptEvent
}

async function installPwa() {
  if (!deferredPrompt.value) return
  await deferredPrompt.value.prompt()
  await deferredPrompt.value.userChoice
  deferredPrompt.value = null
  close()
}

function onKeydown(e: KeyboardEvent) {
  if (props.open && e.key === 'Escape') close()
}

function close() {
  emit('close')
}

onMounted(() => {
  window.addEventListener('beforeinstallprompt', captureInstallPrompt)
  window.addEventListener('keydown', onKeydown)
})
onUnmounted(() => {
  window.removeEventListener('beforeinstallprompt', captureInstallPrompt)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<style scoped>
.micro {
  font-size: 11px;
  letter-spacing: var(--tracking-eyebrow);
  color: var(--color-accent);
  font-weight: 700;
}
.dlg-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 22px 14px;
  border-bottom: 1px solid var(--color-divider);
}
.dlg-head h2 {
  font-size: 22px;
  margin: 6px 0 0;
  letter-spacing: var(--tracking-tight);
}
.x {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  font-size: 14px;
  flex: none;
}
.x:hover {
  background: var(--color-neutral-soft);
  color: var(--color-ink);
}
.dlg-body {
  padding: 18px 22px 22px;
  overflow-y: auto;
  /* 整屏面板下让正文吃掉剩余高度并自己滚动；否则内容高的机型会顶到面板外。 */
  flex: 1;
  min-height: 0;
}
.intro {
  font-size: 13px;
  color: var(--color-text-secondary);
  line-height: 1.7;
  margin: 0 0 16px;
}
.plat {
  padding: 14px 0;
  border-top: 1px solid var(--color-divider);
}
.plat-head {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 700;
  color: var(--color-ink);
  margin-bottom: 8px;
}
.plat p {
  font-size: 13px;
  line-height: 1.75;
  color: var(--color-text-secondary);
  margin: 0 0 10px;
}
.plat p strong {
  color: var(--color-ink);
}
.plat .fine {
  font-size: 11px;
  color: var(--color-text-muted);
  margin: 10px 0 0;
}
.actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.actions :deep(button) {
  width: auto;
  padding: 0 20px;
}
.pwa {
  background: var(--color-neutral-soft);
  border-radius: var(--radius-sm);
  padding: 14px;
  border-top: 0;
}
@media (max-width: 767px) {
  .actions :deep(button) {
    width: 100%;
  }
}
</style>
