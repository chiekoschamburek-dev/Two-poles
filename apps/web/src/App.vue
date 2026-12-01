<template>
  <div class="demo-shell" :class="{ 'demo-shell-home': $route.name === 'home' }">
    <header class="demo-header">
      <div class="brand">
        <PoleMark :size="44" />
        <div><strong>两仪</strong> <span lang="en">TwoPoles</span></div>
      </div>
      <RouterLink v-if="$route.name !== 'home'" :to="{ name: 'home' }" class="home-link">
        <ArrowLeft :size="17" aria-hidden="true" />
        返回首页
      </RouterLink>
    </header>

    <main id="main-content" class="demo-content">
      <RouterView />
    </main>
  </div>
</template>

<script setup lang="ts">
import { ArrowLeft } from 'lucide-vue-next'
import PoleMark from '@/components/poles/PoleMark.vue'
</script>

<style scoped>
.demo-shell {
  max-inline-size: 1080px;
  margin-inline: auto;
  padding-block: calc(var(--gutter) + var(--safe-top)) max(var(--gutter), var(--safe-bottom));
  padding-inline: max(var(--gutter), env(safe-area-inset-left))
    max(var(--gutter), env(safe-area-inset-right));
}

.demo-shell-home {
  display: grid;
  grid-template-rows: auto 1fr;
  max-inline-size: var(--content-max-width);
  min-block-size: 100vh;
  min-block-size: 100dvh;
}

.demo-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-block-end: clamp(12px, 2vw, 24px);
}

.brand {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--color-ink);
  line-height: 1.2;
}

.brand strong { font-size: 1.3rem; }
.brand span { font: .875rem var(--font-num); color: var(--color-text-secondary); }

.home-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-block-size: 44px;
  padding-inline: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  color: var(--color-text-secondary);
  font-size: .875rem;
}

.home-link:hover { background: var(--color-card); color: var(--color-ink); }
.demo-content { min-inline-size: 0; }
.demo-shell-home .demo-content { display: grid; }
</style>
