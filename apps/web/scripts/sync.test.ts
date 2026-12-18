import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { createMockApi } from '@/mocks/handlers'
import { useAppStore } from '@/stores/app'
import {
  addConflict,
  bootstrapSync,
  clearAllConflicts,
  configureSync,
  deviceLogin,
  enqueueSync,
  flushOutbox,
  logout,
  retryConflict,
  syncNow,
  syncState
} from '@/services/sync'
import { clearOutbox, enqueue, listOutbox, pendingCount, updateOp } from '@/services/outbox'
import { ApiError, clearAccessToken, request, setAccessToken } from '@/services/api/http'
import * as mealsApi from '@/services/api/meals'
import { saveStoredState } from '@/services/storage'
import type { Meal } from '@/types/domain'

const mem = new Map<string, string>()
globalThis.localStorage = {
  getItem: (key: string) => mem.get(key) ?? null,
  setItem: (key: string, value: string) => {
    mem.set(key, value)
  },
  removeItem: (key: string) => {
    mem.delete(key)
  }
} as Storage
globalThis.document = { documentElement: { dataset: {} } } as unknown as Document
const mock = createMockApi()
/** 读服务端档案时绕开 TS 对 `state.profile = null` 之后整个函数体的类型收窄。 */
const serverProfile = () => mock.state.profile
const server = setupServer(...mock.handlers)
server.listen({ onUnhandledRequest: 'bypass' })
after(async () => {
  await logout()
  server.close()
})
const meal = (id: string): Meal => ({
  id,
  clientId: id,
  userId: 'mock-user',
  date: '2026-11-03',
  time: '12:00',
  mealType: 'lunch',
  completeness: 'unknown',
  analyzed: false,
  createdAt: new Date().toISOString(),
  items: [
    { id: 'rice', mealId: id, foodName: '米饭', foodId: '', category: '谷薯类', confirmed: true, source: 'manual' }
  ]
})

test('MSW v1: authentication, idempotency and a single 401 refresh', async () => {
  await deviceLogin()
  const first = await mealsApi.create(meal('idem'))
  const second = await mealsApi.create(meal('idem'))
  assert.equal(first.id, second.id)
  assert.equal(mock.state.meals.length, 1)
  clearAccessToken()
  assert.equal((await mealsApi.list()).length, 1, '401 后自动刷新并重放一次')
  mock.state.refreshable = false
  clearAccessToken()
  await assert.rejects(
    () => request('/meals'),
    (error: unknown) => error instanceof ApiError && error.status === 401
  )
  mock.state.refreshable = true
  setAccessToken('mock-access')
})

test('sync preserves queued writes and retry attempts instead of recreating them', async () => {
  clearOutbox()
  const local = meal('retry')
  configureSync({
    getUploadBatch: () => ({ profile: null, privacy: null, sessions: [], meals: [local], plans: [] }),
    applyRemote: () => {},
    markProfileSynced: () => {},
    markPrivacySynced: () => {},
    markSessionSynced: () => {},
    markMealSynced: () => {},
    markPlanSynced: () => {},
    markConflict: () => {}
  })
  enqueue('meal.create', local.id, local)
  server.use(http.post('http://twopoles.test/api/v1/meals', () => HttpResponse.error()))
  await syncNow()
  assert.equal(listOutbox()[0].attempts, 1)
  const opId = listOutbox()[0].id
  for (let attempt = 2; attempt <= 5; attempt++) {
    updateOp(opId, { nextAt: new Date(0).toISOString() })
    await syncNow()
    assert.equal(listOutbox()[0].id, opId)
    assert.equal(listOutbox()[0].attempts, attempt)
  }
  assert.equal(listOutbox()[0].status, 'failed')
  await syncNow()
  assert.equal(listOutbox()[0].status, 'failed', '失败队列不得被后台重新入队重置')
  assert.ok(syncState.conflicts.length)
  server.resetHandlers()
  clearOutbox()
  clearAllConflicts()
})

test('editing during an in-flight create preserves a separate update and pending state', async () => {
  let release!: () => void
  let entered!: () => void
  const waiting = new Promise<void>(resolve => {
    entered = resolve
  })
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  server.use(
    http.post('http://twopoles.test/api/v1/meals', async ({ request }) => {
      const body = (await request.json()) as Meal
      entered()
      await gate
      const remote = { ...body, id: 'server-inflight', serverId: 'server-inflight' }
      mock.state.meals.push(remote)
      return HttpResponse.json({ meal: remote }, { status: 201 })
    })
  )
  let pending = false
  configureSync({
    getUploadBatch: () => ({ profile: null, privacy: null, sessions: [], meals: [], plans: [] }),
    applyRemote: () => {},
    markProfileSynced: () => {},
    markPrivacySynced: () => {},
    markSessionSynced: () => {},
    markMealSynced: (_id, _remote, nextPending) => {
      pending = nextPending
    },
    markPlanSynced: () => {},
    markConflict: () => {}
  })
  const local = meal('inflight')
  enqueue('meal.create', local.id, local)
  const flushing = flushOutbox()
  await waiting
  enqueue('meal.update', local.id, { ...local, time: '13:00' })
  release()
  await flushing
  assert.equal(pending, true)
  assert.equal(listOutbox().length, 1)
  assert.equal(listOutbox()[0].kind, 'meal.update')
  server.resetHandlers()
  await flushOutbox()
  assert.equal(mock.state.meals.find(item => item.clientId === local.id)?.time, '13:00')
  assert.equal(listOutbox().length, 0)
})

test('store: offline creation, reconnect and delete survive synchronization', async () => {
  setActivePinia(createPinia())
  const store = useAppStore()
  store.init()
  await bootstrapSync()
  const input = {
    date: '2026-11-03',
    mealType: 'lunch' as const,
    time: '12:00',
    items: [{ foodName: '米饭', category: '谷薯类' as const, source: 'manual' as const }]
  }
  server.use(http.post('http://twopoles.test/api/v1/meals', () => HttpResponse.error()))
  const local = store.addMeal(input)
  await syncNow()
  assert.equal(local._sync, 'pending')
  const queued = listOutbox().find(op => op.clientId === local.clientId)!
  server.resetHandlers()
  updateOp(queued.id, { nextAt: new Date(0).toISOString() })
  await syncNow()
  assert.equal(local._sync, 'synced')
  assert.equal(mock.state.meals.filter(item => item.clientId === local.clientId).length, 1)
  const originalSetItem = localStorage.setItem
  localStorage.setItem = (key, value) => {
    if (key.endsWith('.outbox')) throw new DOMException('Quota exceeded', 'QuotaExceededError')
    originalSetItem(key, value)
  }
  store.removeMeal(local.id)
  assert.ok(
    store.meals.some(item => item.clientId === local.clientId),
    '删除无法入队时保留原记录'
  )
  assert.ok(syncState.error.includes('队列写入失败'))
  localStorage.setItem = originalSetItem
  store.removeMeal(local.id)
  await syncNow()
  assert.ok(!store.meals.some(item => item.clientId === local.clientId), '拉取不得复活待删除记录')
  assert.ok(!mock.state.meals.some(item => item.clientId === local.clientId))
})

test('离线删除后登出，重新登录会继续补传删除而不是复活餐食', async () => {
  await deviceLogin()
  const store = useAppStore()
  const input = {
    date: '2026-11-03',
    mealType: 'lunch' as const,
    time: '12:00',
    items: [{ foodName: '米饭', category: '谷薯类' as const, source: 'manual' as const }]
  }
  const meal = store.addMeal(input)
  await syncNow()
  assert.ok(
    mock.state.meals.some(item => item.clientId === meal.clientId),
    '服务端先有这条餐食'
  )

  // 删除请求失败（模拟离线），删除只留在队列里
  server.use(http.delete('http://twopoles.test/api/v1/meals/*', () => HttpResponse.error()))
  store.removeMeal(meal.id)
  assert.equal(listOutbox().filter(op => op.kind === 'meal.delete').length, 1, '删除已入队')
  await logout()
  assert.equal(listOutbox().filter(op => op.kind === 'meal.delete').length, 1, '登出保留删除队列')

  server.resetHandlers()
  await deviceLogin()
  await syncNow() // 先拉回服务端副本，再补传删除
  await syncNow() // 再拉一次，应用删除墓碑
  assert.equal(
    store.meals.some(item => item.clientId === meal.clientId),
    false,
    '本机不再显示'
  )
  assert.equal(
    mock.state.meals.some(item => item.clientId === meal.clientId),
    false,
    '服务端已删除'
  )
})

test('服务端数据纪元变大时清掉本机当前账号副本并全量重拉', async () => {
  await deviceLogin()
  const store = useAppStore()
  const meal = store.addMeal({
    date: '2026-11-03',
    mealType: 'dinner' as const,
    time: '18:00',
    items: [{ foodName: '米饭', category: '谷薯类' as const, source: 'manual' as const }]
  })
  await syncNow()
  assert.ok(store.meals.some(item => item.clientId === meal.clientId))

  // 另一台设备清除账号数据：服务端数据消失，纪元 +1
  mock.state.meals = []
  mock.state.sessions = []
  mock.state.dataVersion += 1

  await syncNow()
  assert.equal(
    store.meals.some(item => item.clientId === meal.clientId),
    false,
    '本机旧副本被清掉'
  )
  assert.equal(store.sessions.length, 0)
  assert.equal(mock.state.dataVersion, 1)
})

test('存储写入中途失败时回滚到上一版，不留下半套数据', () => {
  mem.clear()
  const oldSessions = [{ id: 'old-session', date: '2026-11-01' }]
  mem.set('twopoles.v1.sessions', JSON.stringify(oldSessions))
  const originalSetItem = globalThis.localStorage.setItem
  let writes = 0
  globalThis.localStorage.setItem = (key: string, value: string) => {
    writes += 1
    // meta/profile/sessions 之后让第 5 次写入失败，模拟配额在写了一半时触顶
    if (writes === 5) throw new Error('QuotaExceededError')
    originalSetItem.call(globalThis.localStorage, key, value)
  }
  try {
    const failed = saveStoredState({ sessions: [] })
    assert.ok(failed.length > 0, '失败必须报给调用方')
    assert.deepEqual(JSON.parse(mem.get('twopoles.v1.sessions') ?? 'null'), oldSessions, '已经写入的新值要回滚成上一版')
  } finally {
    globalThis.localStorage.setItem = originalSetItem
  }
})

test('数据纪元变大时未上传的记录转为冲突而不是删除', async () => {
  await deviceLogin()
  const store = useAppStore()
  const draft = store.addMeal({
    date: '2026-11-04',
    mealType: 'lunch' as const,
    time: '12:00',
    items: [{ foodName: '米饭', category: '谷薯类' as const, source: 'manual' as const }]
  })
  // 不先同步：这条记录只在本机，服务端没有副本
  mock.state.dataVersion += 1
  await syncNow()

  const kept = store.meals.find(item => item.clientId === draft.clientId)
  assert.ok(kept, '未上传的餐食不能被纪元重置删掉')
  assert.equal(kept!._sync, 'conflict')
  assert.ok(syncState.conflicts.some(item => item.clientId === draft.clientId))

  const backup = JSON.parse(mem.get('twopoles.v1.resetBackup') ?? 'null') as { meals: Meal[] } | null
  assert.ok(
    backup?.meals.some(item => item.clientId === draft.clientId),
    '重置前要留一份本机备份'
  )
  clearAllConflicts()
})

test('store: plan completion, adjustments and regeneration persist as distinct versions', async () => {
  const store = useAppStore()
  store.updateProfile({
    age: 30,
    goal: '保持活力',
    experience: '偶尔运动',
    availableTimes: ['20 分钟'],
    equipment: ['无器材', '椅子'],
    availableVenues: ['宿舍或家'],
    restrictions: []
  })
  const plan = store.ensureWeekPlan(new Date(2026, 10, 3))
  await syncNow()
  assert.equal(plan._sync, 'synced')
  const item = plan.items[0]
  store.markItemCompleted(plan.id, item.id, true)
  await syncNow()
  assert.equal(plan.version, 2)
  assert.equal(mock.state.plans[1].items.find(row => row.id === item.id)?.completed, true)
  store.markItemCompleted(plan.id, item.id, false)
  await syncNow()
  store.acceptAdjustment(plan.id, [{ itemId: item.id, type: 'changed', newValue: { plannedDuration: 8 } }], '调整时长')
  await syncNow()
  assert.equal(plan._sync, 'synced')
  assert.equal(mock.state.plans[mock.state.plans.length - 1].version, 4)
  assert.equal(mock.state.plans[mock.state.plans.length - 1].items.find(row => row.id === item.id)?.plannedDuration, 8)
  const fresh = store.regenerateWeekPlan(new Date(2026, 10, 3))!
  await syncNow()
  assert.equal(fresh.version, 5)
  assert.equal(fresh._sync, 'synced')
  assert.equal(mock.state.plans.length, 5)
  assert.equal(mock.state.plans[0].version, 1, '旧版本不覆盖')
})

test('store: 调整建议的处理记录会推到服务端，并能在另一台设备上拉回', async () => {
  const store = useAppStore()
  await deviceLogin()
  const key = 'feedback|站姿弯举|c1|c2|item-x'

  store.resolveAdjustment(key, 'accepted')
  await syncNow()
  const pushed = mock.state.resolutions.find(row => row.key === key)
  assert.equal(pushed?.status, 'accepted', '登录状态下接受调整要立刻入队并上行')

  // 另一端：本机没有这条记录，拉一次同步后应当被拦住
  store.adjustmentResolutions = {}
  await syncNow()
  assert.equal(store.adjustmentResolutions[key]?.status, 'accepted', '拉取后合并回本机')

  // 更旧的选择不能覆盖服务端更新的记录
  mock.state.resolutions = [{ key, status: 'accepted', updatedAt: '2026-11-20T00:00:00.000Z' }]
  store.adjustmentResolutions = { [key]: { status: 'dismissed', updatedAt: '2026-11-01T00:00:00.000Z' } }
  await syncNow()
  assert.equal(store.adjustmentResolutions[key]?.status, 'accepted', '按 updatedAt 判胜，旧的不覆盖新的')
})

test('store: clearing optional profile fields clears their saved account values', async () => {
  const store = useAppStore()
  store.updateProfile({ age: 30, nickname: '测试档案', height: 172, targetEvent: '测试比赛' })
  await syncNow()
  assert.equal(mock.state.profile?.nickname, '测试档案')
  assert.equal(mock.state.profile?.height, 172)
  assert.equal(mock.state.profile?.targetEvent, '测试比赛')

  store.updateProfile({ nickname: undefined, height: undefined, targetEvent: undefined })
  await syncNow()
  assert.equal(mock.state.profile?.nickname, null)
  assert.equal(mock.state.profile?.height, null)
  assert.equal(mock.state.profile?.targetEvent, null)
  assert.equal(mock.state.profile?.age, 30)
})

test('换账号后不再把上一个账号的记录入队', async () => {
  clearOutbox()
  const me = syncState.user!.id
  // 模拟换号：这台设备上次登录的是另一个账号
  syncState.adoptingLocalData = false
  const foreign = { ...meal('foreign-meal'), userId: 'other-account' }
  assert.equal(enqueueSync('meal.create', foreign.clientId!, foreign), false)
  assert.equal(
    listOutbox().some(op => op.clientId === 'foreign-meal'),
    false
  )
  assert.equal(
    enqueueSync('session.create', 'foreign-session', { clientId: 'foreign-session', userId: 'other-account' }),
    false
  )
  const own = { ...meal('own-meal'), userId: me }
  assert.equal(enqueueSync('meal.create', own.clientId!, own), true, '当前账号自己的记录照常上传')
  clearOutbox()
  syncState.adoptingLocalData = true
})

test('换账号后隐藏其它账号的记录，并可显式并入当前账号', async () => {
  // 直接写存储构造一条“上一个账号”的本机记录，再重新初始化 store
  const foreignSession = {
    id: 'foreign-session-1',
    clientId: 'foreign-session-1',
    userId: 'other-account',
    date: '2026-11-03',
    exerciseName: '深蹲',
    type: '其他' as const,
    completionStatus: 'completed' as const,
    createdAt: new Date().toISOString(),
    _sync: 'pending' as const
  }
  mem.set('twopoles.v1.sessions', JSON.stringify([foreignSession]))
  setActivePinia(createPinia())
  const store = useAppStore()
  store.init()
  await bootstrapSync()
  syncState.adoptingLocalData = false

  assert.equal(
    store.sessions.some(item => item.userId === 'other-account'),
    false,
    '换账号后不展示上一个账号的记录'
  )
  assert.equal(store.foreignRecordCount, 1)
  assert.equal(store.adoptForeignRecords(), 1)
  assert.equal(store.foreignRecordCount, 0)
  assert.ok(store.sessions.every(item => item.userId === syncState.user!.id))
  syncState.adoptingLocalData = true
})

test('换号后重启：上一个账号的 pending 记录不会补传到当前账号', async () => {
  await deviceLogin()
  mem.clear()
  mem.set('twopoles.v1.syncOwner', JSON.stringify('other-account'))
  mem.set(
    'twopoles.v1.sessions',
    JSON.stringify([
      {
        id: 'foreign-pending',
        clientId: 'foreign-pending',
        userId: 'other-account',
        date: '2026-11-03',
        exerciseName: '深蹲',
        type: '其他',
        completionStatus: 'completed',
        createdAt: new Date().toISOString(),
        _sync: 'pending'
      }
    ])
  )
  syncState.lastSyncAt = ''
  mock.state.sessions = []

  setActivePinia(createPinia())
  const store = useAppStore()
  store.init()
  await bootstrapSync()
  await syncNow()

  assert.equal(syncState.adoptingLocalData, false, 'owner 仍是上一个账号，不能当成首次登录接管')
  assert.equal(
    store.sessions.some(item => item.userId === 'other-account'),
    false,
    '上一个账号的记录不展示'
  )
  assert.equal(mock.state.sessions.length, 0, '上一个账号的 pending 记录不能上传到当前账号')
})

test('登出保留未送达的删除队列，同一账号重新登录后继续补传', async () => {
  await deviceLogin()
  clearOutbox()
  const userId = syncState.user!.id
  enqueue(
    'meal.delete',
    'logout-pending-meal',
    {
      id: 'logout-pending-meal',
      clientId: 'logout-pending-meal',
      userId
    },
    userId
  )
  assert.equal(pendingCount(userId), 1)

  await logout()
  assert.equal(listOutbox().length, 1, '登出不清空未送达的删除')
  assert.equal(pendingCount(userId), 1, '队列仍按原账号保留')

  await deviceLogin()
  await flushOutbox()
  assert.equal(listOutbox().length, 0, '同一账号重新登录后继续补传并清空')
})

test('换账号不会把上一个账号的档案写进当前账号', async () => {
  // A 的档案更新时间比 B 更晚，确保不是靠时间戳比较“碰巧”挡住的
  const later = new Date(Date.now() + 60_000).toISOString()
  mem.set(
    'twopoles.v1.profile',
    JSON.stringify({
      id: 'other-account',
      age: 41,
      nickname: 'A 的档案',
      goal: '增肌',
      experience: '规律训练',
      availableTimes: [],
      equipment: [],
      restrictions: [],
      updatedAt: later
    })
  )
  mem.set('twopoles.v1.syncOwner', JSON.stringify('other-account'))
  mem.delete('twopoles.v1.syncMeta')
  mock.state.profile = null
  setActivePinia(createPinia())
  const store = useAppStore()
  store.init()
  await bootstrapSync()

  // 用布尔比较而不是 assert.equal(x, null)：后者的断言签名会把 store.userProfile 收窄成 null。
  assert.equal(store.userProfile === null, true, '换账号后不展示上一个账号的档案')
  await syncNow()
  assert.equal(mock.state.profile, null, '不能把上一个账号的档案上传到当前账号')

  store.updateProfile({ age: 30, nickname: 'B 的档案' })
  await syncNow()
  assert.equal(serverProfile()?.nickname, 'B 的档案', 'B 自己的档案照常同步')
  assert.equal(store.userProfile?.id, syncState.user!.id)
})

test('计划冲突可以合并本机的完成状态', async () => {
  const store = useAppStore()
  const plan = store.ensureWeekPlan(new Date(2027, 5, 7))
  const [first, second] = plan.items
  store.markItemCompleted(plan.id, first.id, true)
  const clientId = plan.clientId!
  // 服务端最新版本：完成的是另一项，本机这一项在它上面还是未完成
  const serverVersion = {
    ...plan,
    clientId: 'server-version',
    items: plan.items.map(item => ({ ...item, completed: item.id === second.id }))
  }
  addConflict('plan', clientId, '计划版本冲突', serverVersion)
  assert.equal(store.mergeConflictPlan(clientId), true)
  const merged = store.plans.find(item => item.id === plan.id)!
  assert.equal(merged.version, serverVersion.version + 1)
  assert.equal(merged.items.find(item => item.id === first.id)?.completed, true, '本机完成的项保留')
  assert.equal(merged.items.find(item => item.id === second.id)?.completed, true, '服务端完成的项也保留')
  assert.equal(
    syncState.conflicts.some(item => item.id === `plan:${clientId}`),
    false
  )
  clearOutbox()
})

test('冲突记录可以另存为新记录重新上传', async () => {
  const store = useAppStore()
  const local = store.addSession({
    date: '2026-11-03',
    exerciseName: '硬拉',
    type: '其他',
    completionStatus: 'completed',
    actualDuration: 10,
    rpe: null,
    discomfort: false,
    cameraUsed: false,
    manualCorrections: 0
  })
  const oldClientId = local.clientId!
  addConflict('session', oldClientId, '测试冲突')
  assert.equal(local._sync, 'conflict')
  assert.equal(store.resaveConflictRecord('session', oldClientId), true)
  assert.notEqual(local.clientId, oldClientId)
  assert.equal(local._sync, 'pending')
  assert.equal(
    syncState.conflicts.some(item => item.id === `session:${oldClientId}`),
    false
  )
  clearOutbox()
})

test('体重记录会入队并在同步后标记为已同步', async () => {
  await deviceLogin()
  const store = useAppStore()
  const saved = store.addWeighIn({ date: '2026-11-06', weightKg: 68.4 })
  assert.ok(saved, '体重应写入本机')
  assert.ok(
    listOutbox().some(op => op.clientId === saved!.clientId),
    '体重应进入 outbox'
  )
  await syncNow()
  const local = store.weighIns.find(item => item.date === '2026-11-06')
  assert.ok(local?.serverId, '同步后应带上 serverId')
  assert.equal(local?._sync, 'synced')

  // 同一天再记一次：服务端按 date upsert，本机也只保留一条
  store.addWeighIn({ date: '2026-11-06', weightKg: 67.9 })
  await syncNow()
  assert.equal(store.weighIns.filter(item => item.date === '2026-11-06').length, 1)
  assert.equal(store.weighIns.find(item => item.date === '2026-11-06')?.weightKg, 67.9)

  // 删除后增量同步带回墓碑
  const target = store.weighIns.find(item => item.date === '2026-11-06')!
  store.removeWeighIn(target.id)
  await syncNow()
  assert.equal(
    store.weighIns.some(item => item.date === '2026-11-06'),
    false
  )
  clearOutbox()
})

test('冲突记录点重试会重新入队，不会停在 conflict', () => {
  const store = useAppStore()
  const local = store.addMeal({
    date: '2026-11-05',
    mealType: 'dinner' as const,
    time: '18:30',
    items: [{ foodName: '米饭', category: '谷薯类' as const, source: 'manual' as const }]
  })
  // 模拟 409：冲突项在列表里，但 outbox 的旧操作已经被删掉
  clearOutbox()
  addConflict('meal', local.clientId!, '服务端已删除')
  assert.equal(local._sync, 'conflict')
  const conflict = syncState.conflicts.find(item => item.clientId === local.clientId)!
  retryConflict(conflict)
  assert.equal(local._sync, 'pending', '重试必须把记录标回 pending')
  assert.ok(
    listOutbox().some(op => op.clientId === local.clientId),
    '重试必须把记录重新入队'
  )
  clearAllConflicts()
  clearOutbox()
})
