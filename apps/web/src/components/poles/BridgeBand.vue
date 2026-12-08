<template>
  <section class="bridge" aria-label="运动与饮食的同期对照">
    <span class="b-mark" aria-hidden="true"><i class="move"></i><span></span><i class="nut"></i></span>

    <div class="b-copy">
      <span class="micro">运动与饮食记录</span>
      <p class="b-line">
        今天已记录运动 <b>{{ day.sessionMinutes }}</b> 分钟、饮食 <b>{{ day.recordedSlots }}/3</b> 餐。本周有运动记录
        <b>{{ week.sessionDays }}</b> 天、饮食记录 <b>{{ week.mealDays }}</b> 天。
      </p>
    </div>

    <div class="b-signals">
      <button
        v-for="signal in topSignals"
        :key="signal.id"
        type="button"
        class="signal"
        :class="signal.tone"
        @click="emit('action', signal.action.target)"
      >
        <span class="sig-dot" aria-hidden="true"></span>
        <span class="sig-text">{{ signal.title }}</span>
        <ArrowRight :size="12" aria-hidden="true" />
      </button>
    </div>

    <BaseButton variant="secondary" size="sm" @click="emit('open')">查看对照</BaseButton>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight } from 'lucide-vue-next'
import BaseButton from '@/components/common/BaseButton.vue'
import type { BridgeSignal, BridgeTarget, DayFacts, WeekFacts } from '@/services/bridgeRules'

const props = defineProps<{
  day: DayFacts
  week: WeekFacts
  signals: BridgeSignal[]
}>()

const emit = defineEmits<{
  (e: 'open'): void
  (e: 'action', target: BridgeTarget): void
}>()

const topSignals = computed(() => props.signals.slice(0, 2))
</script>

<style scoped>
.bridge {
  position: relative;
  flex: none;
  display: grid;
  grid-template-columns: auto minmax(0, 1.15fr) minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
  padding: 11px 16px 11px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-xl);
  background:
    radial-gradient(90% 160% at 0% 0%, var(--color-wash-movement), transparent 48%),
    radial-gradient(90% 160% at 100% 0%, var(--color-wash-nutrition), transparent 48%), var(--color-card);
  box-shadow: var(--shadow-soft);
  overflow: hidden;
}
.bridge::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 1px;
  background: var(--gradient-dual-rule);
  opacity: 0.7;
}

.b-mark {
  display: flex;
  align-items: center;
  gap: 0;
  width: 52px;
  flex: none;
}
.b-mark i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1.5px solid currentColor;
  flex: none;
}
.b-mark .move {
  color: var(--pole-movement);
}
.b-mark .nut {
  color: var(--pole-nutrition);
}
.b-mark span {
  flex: 1;
  height: 1px;
  background: var(--gradient-dual-rule);
  position: relative;
}
.b-mark span::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  width: 5px;
  height: 5px;
  transform: translate(-50%, -50%) rotate(45deg);
  background: var(--color-solar);
  border-radius: 0;
}

.b-copy {
  min-width: 0;
}
.b-copy .micro {
  color: var(--color-text-muted);
}
.b-line {
  margin: 4px 0 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--color-text-secondary);
}
.b-line b {
  font-family: var(--font-num);
  font-weight: 600;
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
}

.b-signals {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.signal {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
  padding: 5px 8px;
  border-radius: var(--radius-base);
  border: 1px solid transparent;
  text-align: left;
  color: var(--color-text-secondary);
  transition:
    background var(--motion-fast),
    border-color var(--motion-fast);
}
.signal:hover {
  background: var(--color-card);
  border-color: var(--color-border);
}
.sig-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-text-muted);
}
.signal.movement .sig-dot {
  background: var(--pole-movement);
}
.signal.nutrition .sig-dot {
  background: var(--pole-nutrition);
}
.signal.caution .sig-dot {
  background: var(--color-caution);
}
.sig-text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.45;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.signal :deep(svg) {
  flex: none;
  color: var(--color-text-muted);
}

@media (max-width: 1279px) {
  .bridge {
    gap: 12px;
    padding: 10px 13px;
  }
  .b-line {
    font-size: 12px;
  }
  .signal {
    padding-left: 4px;
    padding-right: 4px;
  }
}

@media (max-width: 767px) {
  .bridge {
    grid-template-columns: auto minmax(0, 1fr);
    gap: 10px 12px;
    padding: 12px;
  }
  .b-signals {
    grid-column: 1 / -1;
  }
  .bridge > :last-child {
    grid-column: 1 / -1;
    justify-self: start;
  }
}
</style>
