import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { SCHEMA, INDEXES } from './schema.mjs'
import {
  migrateRemoveMode, migrateProfileDisciplines, backfillDisciplines,
  migrateMotionActionCheck, migrateMotionViewCheck, dropUnusedTablesOnce
} from './migrations.mjs'

export function openDatabase(path = ':memory:') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec(SCHEMA)
  const hasAvatarColumn = () => db.prepare('PRAGMA table_info(profiles)').all().some(column => column.name === 'avatar_data_url')
  if (!hasAvatarColumn()) {
    transaction(db, () => {
      if (!hasAvatarColumn()) db.exec('ALTER TABLE profiles ADD COLUMN avatar_data_url TEXT')
    })
  }
  // 幂等 probe-and-ALTER：老库补 usable_ratio（可用帧占比），新库由 SCHEMA 直接建出
  const hasUsableRatio = () => db.prepare('PRAGMA table_info(motion_analyses)').all().some(column => column.name === 'usable_ratio')
  if (!hasUsableRatio()) {
    transaction(db, () => {
      if (!hasUsableRatio()) db.exec('ALTER TABLE motion_analyses ADD COLUMN usable_ratio REAL')
    })
  }
  // 六层证据 JSON（V2）：老库补列，新库由 SCHEMA 直接建出
  const hasEvidence = () => db.prepare('PRAGMA table_info(motion_analyses)').all().some(column => column.name === 'evidence')
  if (!hasEvidence()) {
    transaction(db, () => {
      if (!hasEvidence()) db.exec('ALTER TABLE motion_analyses ADD COLUMN evidence TEXT')
    })
  }
  const hasColumn = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some(item => item.name === column)
  const ensureColumn = (table, column, ddl) => {
    if (hasColumn(table, column)) return
    transaction(db, () => {
      if (!hasColumn(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
    })
  }
  migrateRemoveMode(db)
  migrateProfileDisciplines(db)
  backfillDisciplines(db)
  // 放在重建类迁移之后：重建用的是 PROFILES_COLUMNS，新列已经包含在里面；
  // 这里只负责给没有重建过的旧库补列，避免重建时把刚补的列丢掉。
  ensureColumn('profiles', 'client_updated_at', 'client_updated_at TEXT')
  ensureColumn('privacy_settings', 'client_updated_at', 'client_updated_at TEXT')
  // AI 动作分析结果（JSON 文本）：老库补列，新库由 SCHEMA 直接建出
  ensureColumn('motion_analyses', 'ai_analysis', 'ai_analysis TEXT')
  migrateMotionActionCheck(db)
  migrateMotionViewCheck(db)
  dropUnusedTablesOnce(db)
  // 重建表的迁移会连索引一起 DROP：迁移之后再补一遍，旧库也能拿到新索引。
  db.exec(INDEXES)
  return db
}

import { transaction, nowIso, jsonParse } from './tx.mjs'

export { transaction, nowIso, jsonParse }
