<template>
  <aside class="rail" :class="{ open }" aria-label="主导航">
    <RouterLink to="/" class="brand" aria-label="两仪·TwoPoles · 今日两仪" @click="emit('close')">
      <span class="brand-tile"><PoleMark :size="30" glow /></span>
      <span class="brand-name">两仪</span>
    </RouterLink>

    <nav>
      <!-- 首页是"两仪"本身；只有精确停在 / 时才高亮，避免进计划/跟练后首页也亮着 -->
      <RouterLink
        to="/"
        class="nav-item"
        title="今日两仪 · 运动与饮食"
        active-class="nav-parent"
        exact-active-class="router-link-active"
        @click="emit('close')"
      >
        <CircleDot :size="19" />
        <span class="short">今日</span>
        <span class="full">今日两仪 · 运动与饮食</span>
      </RouterLink>

      <span class="nav-sep" aria-hidden="true"></span>

      <div class="nav-group movement" role="group" aria-labelledby="nav-group-movement">
        <button
          id="nav-group-movement"
          type="button"
          class="group-head"
          :class="{ on: movementActive }"
          title="聚焦运动栏"
          @click="focusGroup('movement')"
        >
          <i aria-hidden="true"></i><span>运动</span>
        </button>
        <RouterLink
          v-for="item in movementItems"
          :key="item.to"
          :to="item.to"
          class="nav-item movement"
          :title="item.full"
          @click="emit('close')"
        >
          <component :is="item.icon" :size="19" />
          <span class="short">{{ item.label }}</span>
          <span class="full">{{ item.full }}</span>
        </RouterLink>
      </div>

      <div class="nav-group nutrition" role="group" aria-labelledby="nav-group-nutrition">
        <button
          id="nav-group-nutrition"
          type="button"
          class="group-head"
          :class="{ on: nutritionActive }"
          title="聚焦饮食栏"
          @click="focusGroup('nutrition')"
        >
          <i aria-hidden="true"></i><span>饮食</span>
        </button>
        <RouterLink
          v-for="item in nutritionItems"
          :key="item.to"
          :to="item.to"
          class="nav-item nutrition"
          :title="item.full"
          @click="emit('close')"
        >
          <component :is="item.icon" :size="19" />
          <span class="short">{{ item.label }}</span>
          <span class="full">{{ item.full }}</span>
        </RouterLink>
      </div>

      <span class="nav-sep" aria-hidden="true"></span>

      <RouterLink to="/report" class="nav-item" title="记录报告" @click="emit('close')">
        <ClipboardList :size="19" />
        <span class="short">报告</span>
        <span class="full">记录报告</span>
      </RouterLink>
    </nav>

    <div class="rail-bottom">
      <button
        id="rail-assistant"
        type="button"
        class="nav-item rail-assistant"
        :title="assistantUnread ? `两仪助手（${assistantUnread} 条主动提醒）` : '两仪助手'"
        aria-label="两仪助手"
        aria-haspopup="dialog"
        aria-controls="personal-assistant"
        :aria-expanded="assistantOpen"
        @click="emit('assistant')"
      >
        <Bot :size="19" aria-hidden="true" />
        <span class="short">助手</span>
        <span class="full">两仪助手</span>
        <i v-if="assistantUnread" class="assistant-dot" aria-hidden="true"></i>
      </button>
      <!-- 进站弹窗关掉后落到这里；点它把 Tips 小卡片浮到旁边 -->
      <Transition name="wk-rail">
        <button
          v-if="wellnessReady && !wellnessModalOpen"
          id="wellness-rail-trigger"
          type="button"
          class="rail-wellness"
          :class="{ on: wellnessCardOpen }"
          data-wellness-trigger
          aria-haspopup="dialog"
          :aria-expanded="wellnessCardOpen"
          :aria-controls="wellnessCardOpen ? 'wellness-float' : undefined"
          :title="`今日 Tips：${wellnessCard.title}`"
          @click="openWellness"
        >
          <span class="rw-icon" aria-hidden="true">
            <Leaf v-if="wellnessCard.category === '饮食'" :size="16" />
            <HeartPulse v-else :size="16" />
          </span>
          <span class="rw-text">
            <span class="short">Tips</span>
            <span class="full">今日 Tips</span>
            <span class="rw-sub">{{ wellnessCard.category }} · 点开小卡片</span>
          </span>
          <!-- 只有"今天的 Tips 还没看"时才点一颗小点，不常驻抢当前页的状态 -->
          <i v-if="showTipDot" class="tip-dot" aria-hidden="true"></i>
        </button>
      </Transition>

      <div class="rail-foot">
        <RouterLink to="/onboarding" class="nav-item" title="个人档案" @click="emit('close')">
          <UserRound :size="18" />
          <span class="short">档案</span>
          <span class="full">个人档案</span>
        </RouterLink>
        <RouterLink to="/settings" class="nav-item" title="个人设置" @click="emit('close')">
          <Settings :size="18" />
          <span class="short">设置</span>
          <span class="full">个人设置</span>
        </RouterLink>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Bot,
  CalendarDays,
  Dumbbell,
  Pill,
  Utensils,
  CircleDot,
  ClipboardList,
  HeartPulse,
  Leaf,
  Settings,
  UserRound,
  Video
} from 'lucide-vue-next'
import PoleMark from '@/components/poles/PoleMark.vue'
import { useWellnessDock } from '@/composables/useWellnessDock'
import { useAssistantProactive } from '@/composables/useAssistantProactive'

defineProps<{ open: boolean; assistantOpen: boolean }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'assistant'): void }>()

const route = useRoute()
const router = useRouter()
const movementActive = computed(
  () => route.path.startsWith('/plan') || route.path.startsWith('/execution') || route.path.startsWith('/analysis')
)
const nutritionActive = computed(() => route.path.startsWith('/meals') || route.path.startsWith('/supplements'))

function focusGroup(pole: 'movement' | 'nutrition') {
  emit('close')
  router.push({ path: '/', query: { focus: pole } })
}

const { unread: assistantUnread } = useAssistantProactive()

const {
  ready: wellnessReady,
  modalOpen: wellnessModalOpen,
  cardOpen: wellnessCardOpen,
  card: wellnessCard,
  dismissedToday: wellnessDismissed,
  toggleCard: toggleWellnessCard
} = useWellnessDock()

/** 今天的 Tips 还没看过（进站弹窗被关掉、小卡片也没开）时才提示未读 */
const showTipDot = computed(
  () => wellnessReady.value && !wellnessModalOpen.value && !wellnessCardOpen.value && !wellnessDismissed.value
)

function openWellness() {
  toggleWellnessCard()
  // 手机端从抽屉里点开：先把抽屉收掉，否则抽屉会盖住浮卡片
  emit('close')
}

/** 脊上放短标签（86px 装不下全称），title 与移动端抽屉里给全称 */
const movementItems = [
  { to: '/plan', label: '计划', full: '训练计划', icon: CalendarDays },
  { to: '/execution', label: '跟练', full: '摄像头跟练', icon: Dumbbell },
  { to: '/analysis', label: '分析', full: '动作分析', icon: Video }
]
const nutritionItems = [
  // 分组标题已经叫"饮食"，条目用"记录"避免"饮食 / 饮食"重复
  { to: '/meals', label: '记录', full: '饮食记录', icon: Utensils },
  { to: '/supplements', label: '补剂', full: '补剂提醒', icon: Pill }
]
</script>

<style scoped>
/* 图标脊：把 230px 的文字列表压成 86px。省下的宽度全给内容，左侧也多了一条明确的边界 */
.rail {
  position: fixed;
  left: 0;
  top: 0;
  bottom: 0;
  width: var(--sidebar-width);
  z-index: var(--z-sticky);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 18px 0 16px;
  background: color-mix(in srgb, var(--surface-glass) 96%, transparent);
  backdrop-filter: blur(16px) saturate(1.15);
  -webkit-backdrop-filter: blur(16px) saturate(1.15);
  border-right: 1px solid var(--color-border);
  overflow-y: auto;
  scrollbar-width: none;
}
.rail::after {
  content: '';
  position: absolute;
  top: 0;
  right: -1px;
  width: 1px;
  height: 100%;
  background: var(--gradient-dual-hair);
  opacity: 0.32;
  pointer-events: none;
}
.rail::-webkit-scrollbar {
  display: none;
}

.brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 74px;
  margin-bottom: 16px;
  padding: 7px 0 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  flex: none;
  text-decoration: none;
  transition:
    background var(--motion-fast),
    border-color var(--motion-fast);
}
.brand-tile {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: radial-gradient(120% 120% at 20% 0%, var(--color-wash-solar), transparent 70%), var(--color-card);
  box-shadow: var(--inner-light);
}
.brand-name {
  font-family: var(--font-display);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
  color: var(--color-text-secondary);
  line-height: 1;
}
.brand:hover {
  background: var(--color-wash-solar);
  border-color: var(--color-border);
}

nav {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  width: 100%;
}

.nav-item {
  position: relative;
  width: 70px;
  padding: 9px 0 7px;
  border-radius: var(--radius-lg);
  border: 1px solid transparent;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  color: var(--color-text-muted);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: var(--tracking-normal);
  line-height: 1.2;
  text-decoration: none;
  transition:
    color var(--motion-fast) var(--easing-ease-out),
    background var(--motion-fast),
    border-color var(--motion-fast),
    transform var(--motion-fast) var(--easing-ease-out);
}
.nav-item :deep(svg) {
  stroke-width: 1.7;
}
.nav-item:hover {
  color: var(--color-text-secondary);
  background: var(--color-neutral-soft);
  border-color: var(--color-border);
}

/* 激活态：纸面胶囊 + 左侧 2px 竖条 + 极色微光 */
.nav-item.router-link-active {
  color: var(--color-ink);
  background: var(--color-card);
  border-color: var(--color-border);
  box-shadow:
    inset 2px 0 0 var(--color-accent),
    var(--shadow-soft);
  font-weight: 600;
}
/* 当前项的文字与图标也吃本极的强色 */
.nav-item.movement.router-link-active {
  box-shadow:
    inset 2px 0 0 var(--pole-movement),
    var(--shadow-soft);
  color: var(--pole-movement-strong);
}
.nav-item.nutrition.router-link-active {
  box-shadow:
    inset 2px 0 0 var(--pole-nutrition),
    var(--shadow-soft);
  color: var(--pole-nutrition-strong);
}

.nav-item .full {
  display: none;
}

/* 分组：一级是「运动 / 饮食」，组内才是计划、跟练、记录 */
.nav-group {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  margin-top: 5px;
}
.nav-group.movement {
  --pole-color: var(--pole-movement);
  --pole-strong: var(--pole-movement-strong);
}
.nav-group.nutrition {
  --pole-color: var(--pole-nutrition);
  --pole-strong: var(--pole-nutrition-strong);
}

.group-head {
  width: 70px;
  min-height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 3px 0 4px;
  border: 0;
  background: transparent;
  font-family: var(--font-family);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
  cursor: pointer;
  transition: color var(--motion-fast);
}
.group-head:hover {
  color: var(--pole-strong, var(--color-text-secondary));
}
.group-head i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--pole-color);
  opacity: 0.5;
  flex: none;
}
.group-head.on {
  color: var(--pole-strong);
}
.group-head.on i {
  opacity: 1;
}

.nav-sep {
  width: 42px;
  height: 1px;
  margin: 9px 0 5px;
  background: var(--gradient-dual-hair);
  opacity: 0.55;
  flex: none;
}

/* 底部整体：Tips 小卡片 + 档案/设置。margin-top:auto 把这一组压到图标脊下方 */
.rail-bottom {
  margin-top: auto;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  flex: none;
}
.rail-foot {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding-top: 10px;
  width: 100%;
}
.rail-assistant {
  position: relative;
}
.rail-assistant[aria-expanded='true'] {
  color: var(--color-accent);
  background: var(--color-neutral-soft);
}
.assistant-dot {
  position: absolute;
  top: 6px;
  right: 12px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-danger);
  box-shadow: 0 0 0 2px var(--surface-glass-strong);
}
.rail-foot .nav-item {
  font-size: 11px;
  padding: 8px 0 7px;
}

/* 每日 Tips：不是导航项，是一张可以随时点开的小卡片；默认降权，别抢当前页 */
.rail-wellness {
  position: relative;
  width: 70px;
  min-height: 62px;
  margin-bottom: 8px;
  padding: 8px 0 7px;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: transparent;
  color: var(--color-text-muted);
  text-align: center;
  transition:
    border-color var(--motion-fast),
    background var(--motion-fast),
    color var(--motion-fast);
}
.rail-wellness:hover {
  border-color: var(--color-border);
  background: var(--color-card);
  color: var(--color-text-secondary);
}
.rail-wellness.on {
  border-color: var(--color-accent-line);
  background: var(--color-accent-soft);
  color: var(--color-accent-strong);
  box-shadow: var(--shadow-card);
}
.rw-icon {
  width: 30px;
  height: 30px;
  border-radius: var(--radius-base);
  display: grid;
  place-items: center;
  background: var(--color-neutral-soft);
  color: var(--color-text-secondary);
  flex: none;
}
.rail-wellness:hover .rw-icon {
  color: var(--color-ink);
}
.rail-wellness.on .rw-icon {
  background: var(--color-card);
  color: var(--color-accent);
}
.tip-dot {
  position: absolute;
  top: 7px;
  right: 9px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--color-accent);
  box-shadow: 0 0 0 2px var(--color-bg);
  flex: none;
}
.rw-text {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 0;
}
.rail-wellness .full {
  display: none;
}
.rail-wellness .short {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: var(--tracking-normal);
  line-height: 1.2;
}
.rw-sub {
  display: none;
}

.wk-rail-enter-active,
.wk-rail-leave-active {
  transition:
    opacity var(--motion-base) var(--easing-ease-out),
    transform var(--motion-base) var(--easing-ease-out);
}
.wk-rail-enter-from,
.wk-rail-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.97);
}

@media (max-width: 1099px) {
  .rail {
    width: 244px;
    align-items: stretch;
    gap: 4px;
    padding: 16px 12px;
    transform: translateX(-100%);
    transition: transform var(--motion-base) var(--easing-ease-out);
    background: var(--surface-glass-strong);
    box-shadow: var(--shadow-lg);
    z-index: calc(var(--z-sticky) + 3);
  }
  .rail.open {
    transform: translateX(0);
  }
  .brand {
    flex-direction: row;
    align-self: flex-start;
    width: auto;
    gap: 10px;
    padding: 4px 6px;
    margin: 0 0 12px 2px;
  }
  .brand-tile {
    width: 40px;
    height: 40px;
  }
  .brand-name {
    font-size: 18px;
  }
  nav,
  .rail-foot {
    align-items: stretch;
    gap: 2px;
  }
  .nav-item {
    width: 100%;
    flex-direction: row;
    justify-content: flex-start;
    gap: 12px;
    padding: 10px 12px;
    font-size: 14px;
    letter-spacing: 0;
  }
  .nav-item.router-link-active {
    box-shadow: inset 2px 0 0 var(--color-accent);
  }
  .nav-item.movement.router-link-active {
    box-shadow: inset 2px 0 0 var(--pole-movement);
  }
  .nav-item.nutrition.router-link-active {
    box-shadow: inset 2px 0 0 var(--pole-nutrition);
  }
  .nav-item.router-link-active::after {
    display: none;
  }
  .nav-item .short {
    display: none;
  }
  .nav-item .full {
    display: inline;
  }

  .nav-group {
    align-items: stretch;
    margin-top: 7px;
  }
  .group-head {
    width: 100%;
    justify-content: flex-start;
    padding: 4px 12px 3px;
    font-size: 11px;
    letter-spacing: var(--tracking-normal);
  }
  .group-head i {
    width: 6px;
    height: 6px;
  }
  .nav-sep {
    width: calc(100% - 24px);
    margin: 9px 12px 5px;
  }

  .rail-bottom {
    align-items: stretch;
  }
  .rail-wellness {
    width: 100%;
    min-height: 52px;
    margin-bottom: 8px;
    padding: 8px 12px;
    flex-direction: row;
    justify-content: flex-start;
    gap: 10px;
    text-align: left;
    /* 抽屉里是整行卡片，回到有底色的常态；桌面图标脊才需要降权 */
    border-color: var(--color-border);
    background: var(--color-card);
  }
  .rail-wellness .rw-text {
    align-items: flex-start;
  }
  .rail-wellness .short {
    display: none;
  }
  .rail-wellness .full {
    display: block;
    font-size: 13px;
    font-weight: 600;
  }
  .rw-sub {
    display: block;
    margin-top: 1px;
    font-size: 11px;
    font-weight: 500;
    color: var(--color-text-muted);
  }
  .tip-dot {
    top: 8px;
    right: 12px;
  }

  .rail-foot {
    padding-top: 10px;
    border-top: 1px solid var(--color-divider);
  }
  .rail-foot .nav-item {
    font-size: 14px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .wk-rail-enter-active,
  .wk-rail-leave-active {
    transition: none;
  }
}

@media (prefers-reduced-transparency: reduce) {
  .rail {
    background: var(--color-card);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
}
</style>
