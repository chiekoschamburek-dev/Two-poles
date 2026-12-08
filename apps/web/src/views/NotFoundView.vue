<template>
  <div class="page">
    <PageHeader pole="neutral" label="404" title="页面不存在" subtitle="地址可能拼错了，或者这个页面已经不在了。" />
    <BaseCard class="not-found">
      <p>可以回到今日两仪，或直接打开报告和计划。</p>
      <div class="links">
        <RouterLink class="link" to="/">今日两仪</RouterLink>
        <RouterLink class="link" to="/report">记录报告</RouterLink>
        <RouterLink class="link" to="/plan">训练计划</RouterLink>
      </div>
    </BaseCard>
  </div>
</template>

<script setup lang="ts">
import BaseCard from '@/components/common/BaseCard.vue'
import PageHeader from '@/components/common/PageHeader.vue'
</script>

<style scoped>
.page {
  max-width: var(--page-max-width);
  margin: 0 auto;
}
.not-found {
  display: grid;
  gap: var(--space-3);
}
.not-found p {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: 13px;
}
.links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}
.link {
  min-height: var(--target-size);
  display: inline-flex;
  align-items: center;
  padding: 6px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-card);
  color: var(--color-ink);
  font-size: 13px;
  text-decoration: none;
}
.link:hover {
  border-color: var(--color-border-strong);
}
.link:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
</style>
