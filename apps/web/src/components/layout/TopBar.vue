<template>
  <header class="topbar">
    <div class="left">
      <button
        class="menu-btn"
        :aria-label="menuOpen ? '关闭菜单' : '打开菜单'"
        :aria-expanded="menuOpen"
        @click="$emit('toggle-menu')"
      >
        <Menu :size="20" />
      </button>

      <RouterLink to="/" class="brand-link" aria-label="返回今日两仪">
        <BrandLockup size="sm" />
      </RouterLink>

      <span v-if="route.meta.title" class="crumb">
        <em>两仪</em><i aria-hidden="true">/</i>{{ route.meta.title }}
      </span>
    </div>

    <div class="right">
      <span v-if="cycleWeek" class="cycle-chip" :aria-label="`周期第 ${cycleWeek} 周`">
        <i class="dot"></i>
        <b>第 {{ cycleWeek }} 周</b>
      </span>

      <span class="date">{{ dateLabel }}</span>
      <button class="avatar" aria-label="个人设置" @click="router.push('/settings')">
        <img v-if="store.userProfile?.avatarDataUrl" :src="store.userProfile.avatarDataUrl" alt="" />
        <template v-else>{{ initial }}</template>
      </button>
      <button
        class="gear-btn"
        :class="{ on: route.path === '/settings' }"
        aria-label="个人设置"
        :aria-current="route.path === '/settings' ? 'page' : undefined"
        @click="router.push('/settings')"
      >
        <Settings :size="16" />
      </button>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Menu, Settings } from 'lucide-vue-next'
import { useRoute, useRouter } from 'vue-router'
import BrandLockup from '@/components/common/BrandLockup.vue'
import { useAppStore } from '@/stores/app'
import { shortDate } from '@/utils/time'
import { useToday } from '@/composables/useToday'

withDefaults(defineProps<{ menuOpen?: boolean }>(), { menuOpen: false })
defineEmits<{ (e: 'toggle-menu'): void }>()

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { now } = useToday()
const dateLabel = computed(() => shortDate(now.value))
const initial = computed(() => store.userProfile?.nickname?.trim()?.charAt(0) || '我')

/** 档案填了周期开始日期时，把“周期第几周”标出来 */
const cycleWeek = computed(() => {
  const start = store.userProfile?.cycleStartDate
  if (!start) return null
  const t = new Date(`${start}T00:00:00`).getTime()
  if (Number.isNaN(t)) return null
  const days = Math.floor((now.value.getTime() - t) / 86400000)
  if (days < 0) return null
  return Math.floor(days / 7) + 1
})
</script>

<style scoped>
.topbar {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky);
  height: calc(var(--topbar-height) + var(--safe-top));
  padding-top: var(--safe-top);
  margin-left: var(--sidebar-width);
  padding-left: var(--space-7);
  padding-right: var(--gutter);
  display: flex;
  align-items: center;
  gap: 14px;
  background: linear-gradient(180deg, var(--color-bg) 30%, color-mix(in srgb, var(--color-bg) 74%, transparent));
  backdrop-filter: blur(12px) saturate(1.15);
  -webkit-backdrop-filter: blur(12px) saturate(1.15);
  border-bottom: 1px solid var(--color-divider);
}
.topbar::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 1px;
  background: var(--gradient-dual-hair);
  opacity: 0.22;
}

.left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.brand-link {
  display: none;
  color: inherit;
  text-decoration: none;
}
.crumb {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-family: var(--font-family);
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-muted);
  white-space: nowrap;
}
.crumb em {
  font-style: normal;
  color: var(--color-text-secondary);
}
.crumb i {
  font-style: normal;
  color: var(--color-border-strong);
}
.brand-link:hover {
  opacity: 0.82;
}

.right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
}

.date {
  font-family: var(--font-family);
  font-size: 12px;
  font-weight: 500;
  letter-spacing: var(--tracking-normal);
  color: var(--color-text-muted);
  white-space: nowrap;
}

/* 周期徽章：纸面细边，强调色只出现在那个点与数字上 */
.cycle-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 11px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-card);
  box-shadow: var(--inner-light);
}
.cycle-chip .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-solar);
  flex: none;
}
.cycle-chip b {
  font-family: var(--font-num);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary);
  letter-spacing: var(--tracking-normal);
  font-variant-numeric: tabular-nums;
}

.avatar {
  width: 32px;
  height: 32px;
  min-width: var(--target-size);
  min-height: var(--target-size);
  overflow: hidden;
  border-radius: 50%;
  border: 1px solid var(--color-border-strong);
  background: var(--color-ink);
  color: var(--color-bg);
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 13px;
  display: grid;
  place-items: center;
  transition:
    transform var(--motion-fast) var(--easing-spring),
    border-color var(--motion-fast);
  flex: none;
}
.avatar img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.avatar:hover {
  transform: scale(1.04);
  border-color: var(--color-solar);
}

.menu-btn {
  display: none;
  color: var(--color-ink);
  min-width: var(--target-size);
  min-height: var(--target-size);
  place-items: center;
}

.gear-btn {
  display: none;
  width: 32px;
  height: 32px;
  min-width: var(--target-size);
  min-height: var(--target-size);
  place-items: center;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-card);
  color: var(--color-text-secondary);
  flex: none;
  transition:
    color var(--motion-fast),
    border-color var(--motion-fast),
    background var(--motion-fast);
}
.gear-btn:hover {
  color: var(--color-ink);
  border-color: var(--color-ink);
}
.gear-btn.on {
  color: var(--color-accent-strong);
  background: var(--color-accent-soft);
  border-color: var(--color-accent-line);
}

@media (max-width: 1099px) {
  .topbar {
    margin-left: 0;
    padding: 0 var(--space-6);
  }
  .brand-link {
    display: inline-flex;
  }
  .crumb {
    display: none;
  }
  .menu-btn {
    display: grid;
    width: 32px;
    height: 32px;
    margin-left: -8px;
  }
}

@media (max-width: 767px) {
  .topbar {
    padding: 0 var(--space-4);
    gap: 10px;
  }
  .menu-btn {
    display: none;
  }
  .date {
    display: none;
  }
  .avatar {
    display: none;
  }
  .gear-btn {
    display: grid;
    /* 手机顶栏是浅色底：齿轮不要再画一块白色方框，只留图标和 44px 点击区。 */
    border-color: transparent;
    background: transparent;
  }
  .gear-btn:hover {
    background: var(--color-neutral-soft);
    border-color: var(--color-border);
  }
  .cycle-chip {
    height: 28px;
    padding: 0 9px;
  }
}
</style>
