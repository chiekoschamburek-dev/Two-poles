<template>
  <div class="demo-shell">
    <header class="brand">
      <PoleMark :size="44" />
      <div>
        <strong>两仪 <span>TwoPoles</span></strong>
        <span class="brand-sub">运动 · 饮食</span>
      </div>
    </header>

    <nav class="poles" aria-label="演示功能">
      <section class="pole movement" aria-labelledby="movement-title">
        <h2 id="movement-title"><PoleMark pole="movement" />运动</h2>
        <RouterLink to="/" class="entry">
          <Activity :size="19" aria-hidden="true" />
          <span><strong>跟练</strong><small>摄像头实时识别与计次</small></span>
          <ChevronRight :size="17" aria-hidden="true" />
        </RouterLink>
        <RouterLink to="/analysis" class="entry">
          <Video :size="19" aria-hidden="true" />
          <span><strong>动作分析</strong><small>选择视频，复盘动作与关键帧</small></span>
          <ChevronRight :size="17" aria-hidden="true" />
        </RouterLink>
      </section>

      <section class="pole nutrition" aria-labelledby="nutrition-title">
        <h2 id="nutrition-title"><PoleMark pole="nutrition" />饮食</h2>
        <RouterLink to="/food" class="entry">
          <Camera :size="19" aria-hidden="true" />
          <span><strong>拍照识别</strong><small>用自训模型识别照片中的食材</small></span>
          <ChevronRight :size="17" aria-hidden="true" />
        </RouterLink>
      </section>
    </nav>

    <main id="main-content" class="demo-content">
      <RouterView />
    </main>
  </div>
</template>

<script setup lang="ts">
import { Activity, Camera, ChevronRight, Video } from 'lucide-vue-next'
import PoleMark from '@/components/poles/PoleMark.vue'
</script>

<style scoped>
.demo-shell {
  max-width: 1080px;
  margin: 0 auto;
  padding: calc(24px + var(--safe-top)) max(24px, env(safe-area-inset-left))
    max(48px, var(--safe-bottom)) max(24px, env(safe-area-inset-right));
}
.brand { display: flex; align-items: center; gap: 8px; margin-bottom: 18px; }
.brand strong { display: block; color: var(--color-ink); font-size: 1.3rem; }
.brand strong span, .brand-sub { font-size: .85rem; color: var(--color-text-secondary); }
.brand-sub { display: block; }
.poles { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 24px; }
.pole {
  padding: 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xl);
  background: var(--color-surface);
}
.movement { --pole-color: var(--pole-movement-strong); --pole-fill: var(--pole-movement-soft); }
.nutrition { --pole-color: var(--pole-nutrition-strong); --pole-fill: var(--pole-nutrition-soft); }
.pole h2 { display: flex; gap: 5px; align-items: center; margin: 0 0 5px; font-size: .95rem; }
.entry {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-inline-start: 3px solid transparent;
  color: var(--color-text-primary);
  border-radius: var(--radius-md);
  text-decoration: none;
}
.entry + .entry { margin-top: 3px; }
.entry:hover, .entry[aria-current='page'] {
  background: var(--pole-fill, var(--color-bg));
  color: var(--pole-color);
}
.entry strong, .entry small { display: block; }
.entry small { color: var(--color-text-secondary); font-size: .78rem; }
.demo-content { min-width: 0; }
.entry[aria-current='page'] { border-inline-start-color: var(--pole-color); }
@media (max-width: 560px) {
  .demo-shell { padding-inline: max(12px, env(safe-area-inset-left), env(safe-area-inset-right)); }
  .poles { gap: 8px; }
  .pole { padding: 7px; }
  .entry { padding-inline: 5px; gap: 5px; }
  .entry > svg:last-child { display: none; }
}
</style>
