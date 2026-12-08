<template>
  <!--
    二级页统一页头：页印 + 极性身份 + 展示字标题 + 可选主副标 + 右侧操作。
    只负责版式与视觉语义，不读 store/路由；容器宽度由各页的 page-wrap 负责。
  -->
  <header class="ph" :class="[`pole-${pole}`, { 'ph-flush': flush }]">
    <div class="ph-id">
      <span v-if="seal" class="ph-seal" aria-hidden="true">{{ seal }}</span>
      <PoleMark v-else-if="pole !== 'neutral'" :pole="pole" :size="30" class="ph-mark" />
      <div class="ph-copy">
        <span v-if="labelText" class="ph-label">{{ labelText }}</span>
        <h1 class="ph-title">{{ title }}</h1>
      </div>
    </div>

    <div v-if="$slots.actions" class="ph-actions">
      <slot name="actions" />
    </div>

    <p v-if="kicker" class="ph-kicker">{{ kicker }}</p>
    <p v-if="$slots.lead" class="ph-lead">
      <slot name="lead" />
    </p>
    <p v-if="subtitle" class="ph-sub">{{ subtitle }}</p>
    <div v-if="$slots.below" class="ph-below">
      <slot name="below" />
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import PoleMark from '@/components/poles/PoleMark.vue'

/**
 * pole="movement" / "nutrition" 时左侧显示两仪标记与「左极 · 运动」身份；
 * pole="neutral" 时用页印（seal）或留空，不新造“中性”字样。
 * seal：一个汉字的页印，如 今 / 练 / 析 / 食 / 报 / 藏 / 补 / 设 / 案。
 * flush：页面容器自带 gap 时不要再叠页头下边距。
 */
const props = withDefaults(
  defineProps<{
    title: string
    subtitle?: string
    pole?: 'movement' | 'nutrition' | 'neutral'
    /** 覆盖顶部小标签；中性页传归属名，如 设置 / 档案 / 报告 / 动作库 */
    label?: string
    /** 页印单字；不传时运动/饮食页显示极标记 */
    seal?: string
    /** 标题与主副标之间的一行小标 */
    kicker?: string
    flush?: boolean
  }>(),
  {
    subtitle: '',
    pole: 'neutral',
    label: '',
    seal: '',
    kicker: '',
    flush: false
  }
)

const labelText = computed(
  () => props.label || (props.pole === 'movement' ? '左极 · 运动' : props.pole === 'nutrition' ? '右极 · 饮食' : '')
)
</script>

<style scoped>
.ph {
  --ph-accent: var(--color-accent);
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  column-gap: 18px;
  padding: 4px 2px 12px;
  margin: 0 0 16px;
}
.ph::after {
  content: '';
  position: absolute;
  left: 2px;
  right: 2px;
  bottom: 0;
  height: 1px;
  background: var(--gradient-dual-hair);
  opacity: 0.42;
}
.ph.ph-flush {
  margin-bottom: 0;
}
.ph.pole-movement {
  --ph-accent: var(--pole-movement);
}
.ph.pole-nutrition {
  --ph-accent: var(--pole-nutrition);
}

.ph-id {
  grid-column: 1;
  grid-row: 1;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.ph-seal {
  width: 38px;
  height: 38px;
  flex: none;
  display: grid;
  place-items: center;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-sm);
  background: radial-gradient(120% 120% at 20% 0%, var(--color-wash-solar), transparent 68%), var(--color-card);
  color: var(--color-solar-strong);
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  box-shadow: var(--inner-light);
}
.pole-movement .ph-seal {
  color: var(--pole-movement-strong);
  background: radial-gradient(120% 120% at 20% 0%, var(--color-wash-movement), transparent 68%), var(--color-card);
}
.pole-nutrition .ph-seal {
  color: var(--pole-nutrition-strong);
  background: radial-gradient(120% 120% at 20% 0%, var(--color-wash-nutrition), transparent 68%), var(--color-card);
}

.ph-mark {
  width: 32px;
  height: 32px;
  flex: none;
}
.ph-copy {
  min-width: 0;
}

.ph-label {
  display: inline-flex;
  align-items: center;
  font-family: var(--font-family);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
  white-space: nowrap;
}
.pole-movement .ph-label {
  color: var(--pole-movement-strong);
}
.pole-nutrition .ph-label {
  color: var(--pole-nutrition-strong);
}

.ph-title {
  margin: 3px 0 0;
  font-family: var(--font-display);
  font-size: 44px;
  font-weight: 700;
  line-height: 1.08;
  letter-spacing: var(--tracking-display);
  color: var(--color-ink);
  text-wrap: balance;
}

.ph-actions {
  grid-column: 2;
  grid-row: 1;
  align-self: center;
  justify-self: end;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.ph-kicker {
  grid-column: 1 / -1;
  margin: 12px 0 0;
  font-family: var(--font-family);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
}

/* 主副标：与标题同号，靠极色与字重分层；尾巴那截小一号、降成说明色 */
.ph-lead {
  grid-column: 1 / -1;
  margin: 8px 0 0;
  font-family: var(--font-display);
  font-size: 26px;
  line-height: 1.18;
  letter-spacing: var(--tracking-tight);
  font-weight: 600;
  color: var(--color-ink);
}
.ph-lead :deep(em) {
  font-style: normal;
  color: var(--ph-accent);
  letter-spacing: var(--tracking-tight);
}
.ph-lead :deep(span) {
  font-family: var(--font-family);
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0;
  color: var(--color-text-muted);
}
.ph-sub {
  grid-column: 1 / -1;
  margin: 8px 0 0;
  max-width: 860px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--color-text-secondary);
}
.ph-lead + .ph-sub {
  font-size: 12px;
}
.ph-below {
  grid-column: 1 / -1;
  margin-top: 10px;
}

@media (max-width: 767px) {
  .ph {
    grid-template-columns: minmax(0, 1fr);
    padding: 2px 0 10px;
    margin-bottom: 12px;
  }
  .ph-title {
    font-size: 34px;
  }
  .ph-seal {
    width: 34px;
    height: 34px;
    font-size: 18px;
  }
  .ph-mark {
    width: 28px;
    height: 28px;
  }
  .ph-actions {
    grid-column: 1;
    grid-row: auto;
    order: 9;
    justify-self: start;
    justify-content: flex-start;
    margin-top: 12px;
  }
  .ph-kicker {
    margin-top: 10px;
  }
  .ph-lead {
    font-size: 22px;
  }
  .ph-lead :deep(span) {
    font-size: 12px;
  }
  .ph-sub {
    font-size: 12px;
    max-width: none;
  }
  .ph-lead + .ph-sub {
    font-size: 11px;
  }
}
</style>
