// 查询计划回归：这些语句在 /sync 的热路径上，退化成全表扫时行数一多直接拖垮首屏。
// 用 EXPLAIN QUERY PLAN 断言必须命中索引，而不是靠读代码猜。
import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from './db/index.mjs'

function plan(db, sql) {
  return db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all()
    .map(row => row.detail)
    .join(' | ')
}

test('子表按父 id 取条目命中索引', () => {
  const db = openDatabase(':memory:')
  try {
    assert.match(
      plan(db, 'SELECT * FROM meal_items WHERE meal_record_id = ? ORDER BY order_index ASC, id ASC'),
      /USING INDEX idx_meal_items_meal/
    )
    assert.match(
      plan(db, 'SELECT * FROM plan_items WHERE plan_id = ? ORDER BY order_index ASC, id ASC'),
      /USING INDEX idx_plan_items_plan/
    )
  } finally {
    db.close()
  }
})

test('增量同步按 updated_at 过滤命中范围索引', () => {
  const db = openDatabase(':memory:')
  try {
    const cases = [
      ['training_sessions', 'SELECT * FROM training_sessions WHERE user_id = ? AND updated_at > ? ORDER BY date ASC', 'idx_sessions_user_updated'],
      ['meal_records', 'SELECT * FROM meal_records WHERE user_id = ? AND updated_at > ? ORDER BY date ASC', 'idx_meals_user_updated'],
      ['motion_analyses', 'SELECT * FROM motion_analyses WHERE user_id = ? AND updated_at > ? ORDER BY date DESC', 'idx_motion_analyses_user_updated'],
      ['plans', 'SELECT * FROM plans WHERE user_id = ? AND deleted_at IS NULL AND updated_at > ? ORDER BY week_start ASC', 'idx_plans_user_updated'],
      ['adjustment_resolutions', 'SELECT * FROM adjustment_resolutions WHERE user_id = ? AND updated_at > ? ORDER BY updated_at ASC', 'idx_adjustment_resolutions_user']
    ]
    for (const [label, sql, index] of cases) {
      const detail = plan(db, sql)
      assert.ok(detail.includes(index), `${label} 应命中 ${index}，实际：${detail}`)
      assert.ok(detail.includes('updated_at>?'), `${label} 应按 updated_at 做范围扫描，实际：${detail}`)
    }
  } finally {
    db.close()
  }
})

test('索引在重建表之后仍然存在', () => {
  const db = openDatabase(':memory:')
  try {
    const names = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'")
        .all()
        .map(row => row.name)
    )
    for (const name of [
      'idx_meal_items_meal',
      'idx_plan_items_plan',
      'idx_sessions_user_updated',
      'idx_meals_user_updated',
      'idx_motion_analyses_user_updated',
      'idx_plans_user_updated'
    ]) {
      assert.ok(names.has(name), `缺索引 ${name}`)
    }
  } finally {
    db.close()
  }
})
