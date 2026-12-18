import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { transaction } from './db/tx.mjs'

const scryptAsync = promisify(scrypt)

export const ACCESS_TTL_SECONDS = 15 * 60
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60
export const REFRESH_COOKIE = 'twopoles_refresh'
/**
 * 同一个 refresh token 在这么短时间内被再次使用，视为“两个标签页同时刷新”，
 * 放行并重新发一个 token；超过这个窗口才按重放处理（401）。
 * 没有这条，一次并发刷新就会把用户踢下线。
 */
export const ROTATE_GRACE_MS = 10_000

/** scrypt 参数随哈希一起存，将来调高成本时旧密码仍可验证。 */
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 }

const b64url = (value) => Buffer.from(value).toString('base64url')

function sign(payload, secret) {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

export function hashIdentifier(identifier, secret) {
  return createHmac('sha256', secret).update(identifier).digest('hex')
}

export function normalizeIdentifier(raw) {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (!value || value.length > 120) return null
  if (value.includes('@')) {
    const email = value.toLowerCase()
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
  }
  const phone = value.replace(/[\s-]/g, '')
  return /^\+?\d{6,15}$/.test(phone) ? phone : null
}

/**
 * 用异步 scrypt：同步版会占住事件循环几十毫秒，登录/注册/绑定并发时整台机器都会卡。
 * 哈希串带参数：scrypt$N$r$p$salt$hash；旧的 scrypt$salt$hash 仍可校验。
 */
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  const { N, r, p, keylen, maxmem } = SCRYPT
  const hash = (await scryptAsync(password, salt, keylen, { N, r, p, maxmem })).toString('hex')
  return `scrypt$${N}$${r}$${p}$${salt}$${hash}`
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false
  const parts = stored.split('$')
  let params
  let salt
  let hash
  if (parts.length === 3) {
    // 旧格式：Node 默认参数（N=16384, r=8, p=1），与当年 scryptSync 一致
    params = { N: 16384, r: 8, p: 1 }
    ;[, salt, hash] = parts
  } else if (parts.length === 6) {
    params = { N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]) }
    salt = parts[4]
    hash = parts[5]
  } else {
    return false
  }
  if (parts[0] !== 'scrypt' || !salt || !hash) return false
  if (![params.N, params.r, params.p].every(value => Number.isInteger(value) && value > 0)) return false
  if (params.N > 1 << 20) return false
  let actual
  try {
    actual = await scryptAsync(password, salt, SCRYPT.keylen, { ...params, maxmem: SCRYPT.maxmem })
  } catch {
    return false
  }
  const expected = Buffer.from(hash, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function signAccessToken(userId, secret, ttl = ACCESS_TTL_SECONDS) {
  const payload = b64url(JSON.stringify({
    sub: userId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttl
  }))
  return `${payload}.${sign(payload, secret)}`
}

export function verifyAccessToken(token, secret) {
  if (typeof token !== 'string') return null
  const [payload, signature] = token.split('.')
  if (!payload || !signature) return null
  const expected = sign(payload, secret)
  if (signature.length !== expected.length) return null
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (typeof data.sub !== 'string') return null
    if (typeof data.exp !== 'number' || data.exp * 1000 <= Date.now()) return null
    return data.sub
  } catch {
    return null
  }
}

export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

export function createRefreshToken(db, userId) {
  const token = randomBytes(32).toString('hex')
  const now = new Date()
  const expires = new Date(now.getTime() + REFRESH_TTL_SECONDS * 1000)
  db.prepare(`
    INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(randomUUID(), userId, hashToken(token), expires.toISOString(), now.toISOString())
  return token
}

/**
 * 轮换 refresh token。撤销旧 token 与写入新 token 必须在同一个事务里：
 * 中途失败会留下“旧 token 已废、新 token 没写”的状态，用户被迫重新登录。
 *
 * 并发刷新（两个标签页同时 401）在 ROTATE_GRACE_MS 内按“再次刷新”处理，
 * 重新发一个 token，而不是把先到的那次之外的请求判成 401。
 */
export function rotateRefreshToken(db, rawToken) {
  if (typeof rawToken !== 'string' || !rawToken) return null
  const tokenHash = hashToken(rawToken)
  return transaction(db, () => {
    const now = new Date().toISOString()
    const row = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(tokenHash)
    if (!row) return null
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(row.user_id)
    if (!user) return null
    if (row.revoked_at) {
      const revokedAt = Date.parse(row.revoked_at)
      const withinGrace = Number.isFinite(revokedAt) && Date.now() - revokedAt <= ROTATE_GRACE_MS
      if (!withinGrace || row.expires_at <= now) return null
      return { user, refreshToken: createRefreshToken(db, user.id) }
    }
    if (row.expires_at <= now) return null
    // 条件更新：并发的第二个请求看到 revoked_at 非空时不会再撤销一次
    const revoked = db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(now, row.id)
    if (!revoked.changes) {
      const retry = db.prepare('SELECT revoked_at FROM refresh_tokens WHERE id = ?').get(row.id)
      const revokedAt = Date.parse(retry?.revoked_at ?? '')
      if (!Number.isFinite(revokedAt) || Date.now() - revokedAt > ROTATE_GRACE_MS) return null
    }
    return { user, refreshToken: createRefreshToken(db, user.id) }
  })
}

export function revokeRefreshToken(db, rawToken) {
  if (typeof rawToken !== 'string' || !rawToken) return
  db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
    .run(new Date().toISOString(), hashToken(rawToken))
}

export function parseCookies(req) {
  const header = req.headers.cookie
  if (!header) return {}
  const out = {}
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    // 畸形百分号编码不该把整个请求打到 500：按原样保留，后面按无效 token 处理（401）
    if (key) {
      try {
        out[key] = decodeURIComponent(value)
      } catch {
        out[key] = value
      }
    }
  }
  return out
}

export function refreshCookie(token, secure) {
  const parts = [
    `${REFRESH_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/api/v1/auth',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${REFRESH_TTL_SECONDS}`
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function clearRefreshCookie(secure) {
  const parts = [
    `${REFRESH_COOKIE}=`,
    'Path=/api/v1/auth',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function accessTokenFromRequest(req) {
  const header = req.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null
  return header.slice(7).trim()
}

export function userFromRequest(req, db, secret) {
  const token = accessTokenFromRequest(req)
  if (!token) return null
  const userId = verifyAccessToken(token, secret)
  if (!userId) return null
  return db.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(userId) ?? null
}

export function userJson(row) {
  return { id: row.id, type: row.type, createdAt: row.created_at }
}
