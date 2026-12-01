<template>
  <div class="demo-home">
    <h1 class="visually-hidden">两仪首页</h1>
    <nav class="pole-deck" aria-label="演示功能">
      <section class="pole movement">
        <h2 class="pole-title"><PoleMark pole="movement" :size="32" />运动</h2>
        <ul class="movement-entries">
          <li>
            <RouterLink
              :to="{ name: 'follow-along' }"
              class="entry"
              aria-labelledby="follow-title"
              aria-describedby="follow-detail"
            >
              <Activity class="entry-icon" aria-hidden="true" />
              <span class="entry-copy">
                <strong id="follow-title">跟练</strong>
                <span id="follow-detail">打开摄像头，实时识别与计次</span>
              </span>
              <ArrowRight class="entry-arrow" aria-hidden="true" />
            </RouterLink>
          </li>
          <li>
            <RouterLink
              :to="{ name: 'analysis' }"
              class="entry"
              aria-labelledby="analysis-title"
              aria-describedby="analysis-detail"
            >
              <Video class="entry-icon" aria-hidden="true" />
              <span class="entry-copy">
                <strong id="analysis-title">动作分析</strong>
                <span id="analysis-detail">选择视频，查看动作与关键帧</span>
              </span>
              <ArrowRight class="entry-arrow" aria-hidden="true" />
            </RouterLink>
          </li>
        </ul>
      </section>

      <RouterLink
        :to="{ name: 'food' }"
        class="pole nutrition"
        aria-labelledby="food-title"
        aria-describedby="food-detail"
      >
        <h2 class="pole-title"><PoleMark pole="nutrition" :size="32" />饮食</h2>
        <div class="entry nutrition-entry">
          <Camera class="entry-icon" aria-hidden="true" />
          <span class="entry-copy">
            <strong id="food-title">拍照识别</strong>
            <span id="food-detail">拍照或选择图片，识别其中的食材</span>
          </span>
          <ArrowRight class="entry-arrow" aria-hidden="true" />
        </div>
      </RouterLink>
    </nav>
  </div>
</template>

<script setup lang="ts">
import { Activity, ArrowRight, Camera, Video } from 'lucide-vue-next'
import PoleMark from '@/components/poles/PoleMark.vue'
</script>

<style scoped>
.demo-home { display: grid; }

.pole-deck {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: clamp(10px, 1.6vw, 24px);
}

.pole {
  --pole-color: var(--pole-movement);
  --pole-strong: var(--pole-movement-strong);
  --pole-soft: var(--pole-movement-soft);
  --pole-line: var(--pole-movement-line);
  --pole-padding: clamp(10px, 2vw, 28px);
  display: grid;
  grid-template-rows: auto 1fr;
  gap: clamp(10px, 1.6vw, 20px);
  min-inline-size: 0;
  padding: var(--pole-padding);
  border: 1px solid var(--pole-line);
  border-block-start: 4px solid var(--pole-color);
  border-radius: var(--radius-xl);
  background: var(--color-card);
  background: linear-gradient(180deg, var(--pole-soft), var(--color-card) 190px);
  color: var(--color-ink);
}

.nutrition {
  --pole-color: var(--pole-nutrition);
  --pole-strong: var(--pole-nutrition-strong);
  --pole-soft: var(--pole-nutrition-soft);
  --pole-line: var(--pole-nutrition-line);
}

.pole-title {
  display: flex;
  align-items: center;
  gap: clamp(4px, .8vw, 10px);
  font-size: clamp(1.125rem, .95rem + 1vw, 1.75rem);
}

.movement-entries {
  display: grid;
  grid-template-rows: repeat(2, 1fr);
  gap: clamp(8px, 1.2vw, 16px);
}

.movement-entries > li { display: grid; min-inline-size: 0; }

.entry {
  position: relative;
  display: grid;
  align-content: center;
  justify-items: start;
  gap: clamp(10px, 1.5vw, 20px);
  min-block-size: 10rem;
  padding: clamp(10px, 2.4vw, 34px);
  padding-block-end: clamp(32px, 4vw, 52px);
  border: 1px solid var(--pole-line);
  border-radius: var(--radius-lg);
  background: var(--color-card);
  color: var(--color-ink);
  transition: background-color var(--motion-fast), border-color var(--motion-fast);
}

.nutrition-entry {
  justify-items: center;
  min-block-size: 100%;
  background: var(--pole-soft);
  text-align: center;
}

.entry:is(:hover, :focus-visible),
.nutrition:is(:hover, :focus-visible) .entry {
  border-color: var(--pole-color);
  background: var(--pole-soft);
  color: var(--color-ink);
}

a.entry:focus-visible, .nutrition:focus-visible {
  outline: 2px solid var(--pole-strong);
  outline-offset: 3px;
}

.entry-icon, .entry-arrow {
  color: var(--pole-strong);
  inline-size: clamp(22px, 3vw, 42px);
  block-size: auto;
  stroke-width: 1.65;
}

.nutrition-entry .entry-icon { inline-size: clamp(36px, 6vw, 84px); }

.entry-copy { display: grid; gap: 5px; min-inline-size: 0; }
.entry-copy strong {
  font: 700 clamp(1.125rem, .875rem + 1.9vw, 2.6875rem) / 1.2 var(--font-display);
  letter-spacing: var(--tracking-display);
}
.entry-copy > span {
  color: var(--color-text-secondary);
  font-size: clamp(.8125rem, .75rem + .4vw, 1rem);
  overflow-wrap: anywhere;
}

.entry-arrow {
  position: absolute;
  inset-inline-end: clamp(10px, 2vw, 24px);
  inset-block-end: clamp(9px, 2vw, 24px);
  inline-size: clamp(16px, 2vw, 24px);
}
</style>
