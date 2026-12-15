<template>
  <section class="strip" :class="tone" :style="{ '--cols': items.length }">
    <div v-for="it in items" :key="it.label" class="cell" :class="it.tone || 'default'">
      <span class="micro lab">{{ it.label }}</span>
      <div class="val">
        <b>{{ it.value }}</b><em v-if="it.unit">{{ it.unit }}</em>
      </div>
      <p v-if="it.hint" class="hint">{{ it.hint }}</p>
    </div>
  </section>
</template>

<script lang="ts">
/** 指标条的一格。类型放在普通 script 块里，调用方才能 import 到。 */
export interface StatItem {
  label: string
  value: string | number
  unit?: string
  hint?: string
  tone?: 'default' | 'accent' | 'caution'
}
</script>

<script setup lang="ts">
/**
 * 指标条：一条双极横线打头、发丝线收尾，中间只有竖线分隔。
 * 替掉“四张等宽卡”——卡会把注意力平分，条只负责把量摆出来。
 * 数字用等宽字（Bahnschrift），竖着比也不跳。
 */
withDefaults(defineProps<{ items: StatItem[]; tone?: 'paper' | 'ink' }>(), { tone: 'paper' })
</script>

<style scoped>
.strip {
  position: relative;
  display: grid;
  grid-template-columns: repeat(var(--cols, 4), minmax(0, 1fr));
  border-top: 1px solid var(--color-border-strong);
  border-bottom: 1px solid var(--color-border);
  background: transparent;
}
.strip::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: -1px;
  height: 2px;
  background: var(--gradient-dual-rule);
  opacity: 0.85;
}

.cell {
  padding: 16px 20px 18px;
  min-width: 0;
}
.cell + .cell {
  border-left: 1px solid var(--color-border);
}

.lab {
  display: block;
  color: var(--color-text-muted);
}

.val {
  display: flex;
  align-items: baseline;
  gap: 5px;
  margin-top: 10px;
  min-width: 0;
}
.val b {
  font-family: var(--font-num);
  font-size: 44px;
  font-weight: 600;
  line-height: 0.95;
  letter-spacing: var(--tracking-display);
  font-variant-numeric: tabular-nums;
  color: var(--color-ink);
}
.val em {
  font-style: normal;
  font-family: var(--font-num);
  font-size: 14px;
  font-weight: 500;
  letter-spacing: 0;
  color: var(--color-text-muted);
}

.hint {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--color-text-muted);
}

.accent .val b {
  color: var(--color-accent);
}
.caution .val b {
  color: var(--color-caution);
}

/* 墨面读数：报告页 vitals 用 */
.strip.ink {
  border-top-color: var(--ink-panel-line);
  border-bottom-color: var(--ink-panel-line);
}
.strip.ink::before {
  opacity: 1;
}
.strip.ink .cell + .cell {
  border-left-color: var(--ink-panel-line);
}
.strip.ink .lab,
.strip.ink .hint,
.strip.ink .val em {
  color: var(--ink-panel-muted);
}
.strip.ink .val b {
  color: var(--ink-panel-fg);
  font-size: 72px;
}
.strip.ink .accent .val b {
  color: var(--pole-nutrition);
}
.strip.ink .caution .val b {
  color: var(--color-solar);
}

@media (max-width: 1099px) {
  .strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .cell:nth-child(3) {
    border-top: 1px solid var(--color-border);
    border-left: none;
  }
  .cell:nth-child(4) {
    border-top: 1px solid var(--color-border);
  }
  .strip.ink .cell:nth-child(3),
  .strip.ink .cell:nth-child(4) {
    border-top-color: var(--ink-panel-line);
  }
  .val b {
    font-size: 34px;
  }
  .strip.ink .val b {
    font-size: 44px;
  }
  .cell {
    padding: 14px 16px 16px;
  }
}
</style>
