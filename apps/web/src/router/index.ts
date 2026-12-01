import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/', name: 'home', component: () => import('@/views/DemoHomeView.vue'), meta: { title: '首页' } },
    { path: '/execution', name: 'follow-along', component: () => import('@/views/DemoFollowAlongView.vue'), meta: { title: '跟练' } },
    { path: '/analysis', name: 'analysis', component: () => import('@/views/AnalysisView.vue'), meta: { title: '动作分析' } },
    { path: '/food', name: 'food', component: () => import('@/views/DemoFoodView.vue'), meta: { title: '拍照识别' } },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ],
  scrollBehavior: () => ({ top: 0 })
})

router.afterEach(to => {
  document.title = to.meta.title + ' · 两仪'
})

export default router
