<template>
  <div class="poles">
    <template v-if="isPhone">
      <MobilePolesHome v-if="!phonePole" @open-bridge="bridgeOpen = true" />
      <section v-else class="phone-pole" data-pole-swipe :aria-label="phonePole === 'movement' ? '运动页' : '饮食页'">
        <MovementPole
          v-if="phonePole === 'movement'"
          :nutrition="todayFacts"
          @focus-other="goPole('nutrition')"
          @open-bridge="bridgeOpen = true"
        />
        <NutritionPole
          v-else
          :movement="todayFacts"
          :movement-week-days="weekFacts.sessionDays"
          @focus-other="goPole('movement')"
          @open-bridge="bridgeOpen = true"
        />
      </section>
    </template>

    <template v-else>
      <header class="poles-cover">
        <div class="cover-copy">
          <div class="cover-eyebrow">
            <PoleMark pole="both" :size="22" />
            <span>今日 · {{ dateLabel }}</span>
            <i aria-hidden="true"></i>
            <span>第 {{ weekNo }} 周</span>
          </div>
          <h1>今日两仪</h1>
          <p class="cover-line">
            运动 <b>{{ weekFacts.sessionDays }}</b> 天 · 饮食 <b>{{ weekFacts.mealDays }}</b> 天 · 两边并记
            <b>{{ weekFacts.pairedDays }}</b> 天
            <span>两边并排记录，不合成一个分数。</span>
          </p>
          <RouterLink to="/report" class="report-link">记录报告 <ArrowRight :size="13" /></RouterLink>
        </div>

        <div class="cover-dial" aria-label="本周双极记录">
          <TwoPoleDial
            :training="weekFacts.movementRate"
            :meal="weekFacts.nutritionRate"
            :size="112"
            tone="paper"
            :show-ticks="false"
            :show-inner-ring="false"
            :aria-label="`本周运动 ${weekFacts.sessionDays} 天、饮食 ${weekFacts.mealDays} 天、并记 ${weekFacts.pairedDays} 天`"
          >
            <span class="dial-num">{{ weekFacts.pairedDays }}</span>
            <span class="dial-cap">天并记</span>
          </TwoPoleDial>
          <div class="dial-legend">
            <span class="move">运动 {{ weekFacts.sessionDays }}/7</span>
            <span class="nut">饮食 {{ weekFacts.mealDays }}/7</span>
          </div>
        </div>
      </header>

      <h1 class="deck-title">今日两仪</h1>

      <div class="deck" :class="{ 'deck-mobile': isDeck }">
        <section
          ref="movementSheet"
          class="sheet sheet-movement"
          :class="{ front: active === 'movement', back: active !== 'movement', linked: linked === 'movement' }"
          :inert="isDeck && active !== 'movement'"
          :aria-hidden="isDeck && active !== 'movement' ? 'true' : undefined"
          aria-label="运动"
          tabindex="-1"
        >
          <MovementPole
            :nutrition="todayFacts"
            @focus-other="focusPole('nutrition')"
            @open-bridge="bridgeOpen = true"
          />
        </section>

        <section
          ref="nutritionSheet"
          class="sheet sheet-nutrition"
          :class="{ front: active === 'nutrition', back: active !== 'nutrition', linked: linked === 'nutrition' }"
          :inert="isDeck && active !== 'nutrition'"
          :aria-hidden="isDeck && active !== 'nutrition' ? 'true' : undefined"
          aria-label="饮食"
          tabindex="-1"
        >
          <NutritionPole
            :movement="todayFacts"
            :movement-week-days="weekFacts.sessionDays"
            @focus-other="focusPole('movement')"
            @open-bridge="bridgeOpen = true"
          />
        </section>

        <button
          v-if="isDeck"
          type="button"
          class="peek"
          :aria-label="`切换到${otherTitle}：${peekLine}。${peekNote}`"
          @click="toggle"
        >
          <Transition name="peek-fade" mode="out-in">
            <span :key="otherPole" class="peek-inner">
              <PoleMark :pole="otherPole" :size="26" />
              <span class="peek-copy">
                <span class="micro">另一极 · {{ otherTitle }}</span>
                <strong>{{ peekLine }}</strong>
                <small>{{ peekNote }}</small>
              </span>
              <span class="peek-swap">
                <ChevronsUpDown :size="15" aria-hidden="true" />
                <span>切换</span>
              </span>
            </span>
          </Transition>
        </button>
      </div>

      <BridgeBand
        v-if="!isDeck"
        :day="todayFacts"
        :week="weekFacts"
        :signals="signals"
        @open="bridgeOpen = true"
        @action="onSignal"
      />
    </template>

    <BridgeDialog
      :open="bridgeOpen"
      :day="todayFacts"
      :week="weekFacts"
      :signals="signals"
      @close="bridgeOpen = false"
      @action="onSignal"
    />

    <p class="visually-hidden" aria-live="polite">{{ liveMessage }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowRight, ChevronsUpDown } from 'lucide-vue-next'
import MovementPole from '@/components/poles/MovementPole.vue'
import NutritionPole from '@/components/poles/NutritionPole.vue'
import BridgeBand from '@/components/poles/BridgeBand.vue'
import BridgeDialog from '@/components/poles/BridgeDialog.vue'
import MobilePolesHome from '@/components/poles/MobilePolesHome.vue'
import PoleMark from '@/components/poles/PoleMark.vue'
import TwoPoleDial from '@/components/common/TwoPoleDial.vue'
import { useWellnessDock } from '@/composables/useWellnessDock'
import { usePoleSwipe } from '@/composables/usePoleSwipe'
import { useAppStore } from '@/stores/app'
import {
  buildBridgeSignals,
  buildWeekFacts,
  peekLine as formatPeekLine,
  readDayFacts,
  type BridgeTarget
} from '@/services/bridgeRules'
import { shortDate, toISODate } from '@/utils/time'

type Pole = 'movement' | 'nutrition'

const store = useAppStore()
const route = useRoute()
const router = useRouter()
const now = new Date()
const today = toISODate(now)
const dateLabel = shortDate(now)

const todayFacts = computed(() => readDayFacts(store.sessions, store.meals, today))
const weekFacts = computed(() => buildWeekFacts(store.sessions, store.meals, now))
const signals = computed(() => buildBridgeSignals(todayFacts.value, weekFacts.value))

const active = ref<Pole>('movement')
const linked = ref<Pole | null>(null)
const bridgeOpen = ref(false)

const isPhone = ref(typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches)
const isDeck = ref(typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches)
const movementSheet = ref<HTMLElement | null>(null)
const nutritionSheet = ref<HTMLElement | null>(null)
let mediaQuery: MediaQueryList | null = null
let phoneQuery: MediaQueryList | null = null
let linkTimer: number | undefined

const phonePole = computed<Pole | null>(() => {
  if (!isPhone.value) return null
  const pole = route.meta.pole
  return pole === 'movement' || pole === 'nutrition' ? pole : null
})

const otherPole = computed<Pole>(() => (active.value === 'movement' ? 'nutrition' : 'movement'))
const otherTitle = computed(() => (otherPole.value === 'movement' ? '运动' : '饮食'))
const activeTitle = computed(() => (active.value === 'movement' ? '运动' : '饮食'))
const liveMessage = computed(() => `${activeTitle.value}界面在前。`)

const peekLine = computed(() => formatPeekLine(otherPole.value, todayFacts.value))
const peekNote = computed(() => {
  if (otherPole.value === 'movement') {
    return `本周 ${weekFacts.value.sessionDays} 天有训练记录`
  }
  const missing = todayFacts.value.missing
  if (!todayFacts.value.recordedSlots) {
    return `本周 ${weekFacts.value.mealDays} 天有餐食记录`
  }
  return missing.length
    ? `覆盖 ${todayFacts.value.coverage.length}/8 类 · 还缺 ${missing.slice(0, 2).join('、')}`
    : `覆盖 ${todayFacts.value.coverage.length}/8 类 · 八类齐`
})

const weekNo = computed(() => {
  const t = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  return Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
})

function flash(pole: Pole) {
  linked.value = pole
  if (linkTimer) window.clearTimeout(linkTimer)
  linkTimer = window.setTimeout(() => {
    linked.value = null
  }, 1400)
}

/** 两栏之间的"联动"：桌面只高亮另一栏；手机端交换前后两张卡片 */
function focusPole(pole: Pole) {
  if (isDeck.value) {
    active.value = pole
    nextTick(() => {
      const sheet = pole === 'movement' ? movementSheet.value : nutritionSheet.value
      sheet?.focus({ preventScroll: true })
      sheet?.querySelector<HTMLElement>('.pole-body')?.scrollTo({ top: 0 })
    })
  }
  flash(pole)
}

function toggle() {
  focusPole(otherPole.value)
}

function goPole(pole: Pole) {
  router.push(pole === 'movement' ? '/movement' : '/nutrition')
}

function onSignal(target: BridgeTarget) {
  bridgeOpen.value = false
  if (target === 'movement' || target === 'nutrition') {
    if (isPhone.value) goPole(target)
    else focusPole(target)
    return
  }
  const path =
    target === 'plan' ? '/plan' : target === 'meals' ? '/meals' : target === 'execution' ? '/execution' : '/report'
  router.push(path)
}

const { modalOpen: wellnessModalOpen, cardOpen: wellnessCardOpen } = useWellnessDock()
let swipeLocked = false

usePoleSwipe({
  enabled: () =>
    isPhone.value && !!phonePole.value && !bridgeOpen.value && !wellnessModalOpen.value && !wellnessCardOpen.value,
  onSwipe: () => {
    if (!phonePole.value || swipeLocked) return
    swipeLocked = true
    goPole(phonePole.value === 'movement' ? 'nutrition' : 'movement')
    window.setTimeout(() => {
      swipeLocked = false
    }, 360)
  }
})

/** 桌面/平板从侧栏「运动 / 饮食」组头进入：聚焦对应一栏 */
function handleFocusQuery() {
  const focus = route.query.focus
  if (focus !== 'movement' && focus !== 'nutrition') return
  if (isPhone.value) {
    router.replace(`/${focus}`)
    return
  }
  nextTick(() => focusPole(focus))
  router.replace({ path: '/', query: {} })
}

watch(() => route.query.focus, handleFocusQuery, { immediate: true })

function syncView() {
  isDeck.value = mediaQuery?.matches ?? false
  isPhone.value = phoneQuery?.matches ?? false
}

onMounted(() => {
  mediaQuery = window.matchMedia('(max-width: 1023px)')
  phoneQuery = window.matchMedia('(max-width: 767px)')
  syncView()
  mediaQuery.addEventListener('change', syncView)
  phoneQuery.addEventListener('change', syncView)
})

onBeforeUnmount(() => {
  mediaQuery?.removeEventListener('change', syncView)
  phoneQuery?.removeEventListener('change', syncView)
  if (linkTimer) window.clearTimeout(linkTimer)
})
</script>

<style scoped>
.poles {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.poles-cover {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 6px 4px 8px;
}
.cover-copy {
  min-width: 0;
  flex: 1;
}
.cover-eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-family);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-muted);
  white-space: nowrap;
}
.cover-eyebrow i {
  width: 16px;
  height: 1px;
  background: var(--gradient-dual-rule);
  display: block;
}
.cover-copy h1 {
  margin: 6px 0 0;
  font-family: var(--font-display);
  font-size: 44px;
  font-weight: 700;
  line-height: 1.02;
  letter-spacing: var(--tracking-display);
}
.cover-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px;
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--color-text-secondary);
}
.cover-line b {
  font-family: var(--font-num);
  font-size: 18px;
  font-weight: 600;
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
}
.cover-line span {
  margin-left: 8px;
  font-size: 11px;
  color: var(--color-text-muted);
}
.report-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 30px;
  margin-top: 10px;
  padding: 0 11px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-strong);
  color: var(--color-text-secondary);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  transition:
    border-color var(--motion-fast),
    color var(--motion-fast),
    background var(--motion-fast);
}
.report-link:hover {
  border-color: var(--color-ink);
  color: var(--color-ink);
  background: var(--color-card);
}

.cover-dial {
  flex: none;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 4px 6px 4px 0;
}
.dial-num {
  display: block;
  font-family: var(--font-display);
  font-size: 34px;
  font-weight: 700;
  line-height: 1;
  color: var(--color-ink);
}
.dial-cap {
  display: block;
  margin-top: 2px;
  font-family: var(--font-family);
  font-size: 11px;
  color: var(--color-text-muted);
  white-space: nowrap;
}
.dial-legend {
  display: grid;
  gap: 6px;
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dial-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.dial-legend span::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.dial-legend .move {
  color: var(--pole-movement-strong);
}
.dial-legend .nut {
  color: var(--pole-nutrition-strong);
}

.deck-title {
  display: none;
  flex: none;
  margin: 0 2px 4px;
  font-family: var(--font-display);
  font-size: 34px;
  font-weight: 700;
  line-height: 1.05;
  letter-spacing: var(--tracking-display);
}

@media (max-width: 1279px) {
  .deck-title {
    display: block;
  }
}

.deck {
  position: relative;
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 14px;
  --peek: 88px;
  --overlap: 18px;
}
.deck::before {
  content: '';
  position: absolute;
  top: 24px;
  bottom: 24px;
  left: 50%;
  width: 1px;
  transform: translateX(-0.5px);
  background: var(--gradient-dual-hair);
  opacity: 0.45;
  pointer-events: none;
  z-index: var(--z-local-raised);
}
.deck::after {
  content: '';
  position: absolute;
  top: 18px;
  left: 50%;
  width: 7px;
  height: 7px;
  transform: translateX(-50%) rotate(45deg);
  border: 1px solid var(--color-solar);
  background: var(--color-card);
  pointer-events: none;
  z-index: var(--z-local-float);
}

@media (max-width: 1279px) {
  .poles-cover {
    display: none;
  }
  .cover-dial {
    display: none;
  }
}

.sheet {
  min-height: 0;
  height: 100%;
  border-radius: var(--radius-xl);
  outline: none;
  transition: box-shadow var(--motion-base) var(--easing-ease-out);
}
.sheet-movement {
  --pole-color: var(--pole-movement);
}
.sheet-nutrition {
  --pole-color: var(--pole-nutrition);
}
.sheet.linked {
  box-shadow:
    0 0 0 2px var(--pole-color),
    var(--shadow-lg);
}
/* 用内描边而不是外描边：手机端前后卡片贴在一起，外描边会被裁切 */
.sheet:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--pole-color);
}

.peek {
  display: none;
}

/* 手机 / 平板：两张卡片上下叠放，下面那张只露出身份与摘要；点它换位 */
@media (max-width: 1023px) {
  .poles {
    gap: 0;
  }
  .poles-cover {
    display: none;
  }
  .deck {
    display: block;
    overflow: hidden;
  }
  .deck::before,
  .deck::after {
    display: none;
  }
  .sheet {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: calc(100% - var(--peek) - 6px);
    overflow: hidden;
    transition:
      transform var(--motion-slow) var(--easing-ease-out),
      box-shadow var(--motion-base);
    will-change: transform;
  }
  .sheet.front {
    z-index: var(--z-local-raised);
    transform: translateY(0);
  }
  .sheet.back {
    z-index: var(--z-local-base);
    transform: translateY(calc(100% - var(--overlap)));
  }
  /* 手机端"另一极"的摘要由下方 peek 卡片承担，卡片里不再重复一条脚注 */
  .sheet :deep(.pole-foot) {
    display: none;
  }
  .peek {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: var(--z-local-float);
    display: flex;
    height: var(--peek);
    align-items: center;
    padding: 0 12px;
    text-align: left;
    background: var(--color-card);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-xl);
    box-shadow: var(--shadow-float-up), var(--inner-light);
    overflow: hidden;
  }
  .peek-inner {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-width: 0;
  }
  .peek-copy {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 1px;
  }
  .peek-copy .micro {
    color: var(--color-text-muted);
  }
  .peek-copy strong {
    font-size: 14px;
    line-height: 1.25;
    color: var(--color-ink);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .peek-copy small {
    font-size: 11px;
    line-height: 1.35;
    color: var(--color-text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .peek-swap {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    min-height: 30px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--hair-strong);
    color: var(--color-text-secondary);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
  }
}

@media (max-width: 767px) {
  .poles {
    gap: 0;
  }
  .phone-pole {
    flex: 1;
    min-height: 0;
    display: flex;
    /* 横向手势交给 usePoleSwipe，纵向滚动仍由浏览器负责 */
    touch-action: pan-y;
    overscroll-behavior-x: contain;
  }
  .phone-pole > * {
    flex: 1;
    min-height: 0;
  }
  .peek {
    border-radius: var(--radius-lg);
  }
}

.peek-fade-enter-active,
.peek-fade-leave-active {
  transition:
    opacity var(--motion-fast) var(--easing-ease-out),
    transform var(--motion-fast) var(--easing-ease-out);
}
.peek-fade-enter-from {
  opacity: 0;
  transform: translateY(5px);
}
.peek-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

@media (prefers-reduced-motion: reduce) {
  .sheet {
    transition: none;
  }
}
</style>
