// 帳號密碼、登入狀態與邀請連結
//
// 密碼怎麼存：
//   瀏覽器：key  = PBKDF2-SHA256(密碼, 帳號, 600,000 次)   ← 慢的運算在使用者裝置上
//   伺服器：hash = HMAC-SHA256(AUTH_SECRET, 隨機 salt + key) ← 存進資料庫的是這個
// Workers 免費方案每次請求只有 10ms CPU，不夠在伺服器做 600,000 次運算。
// 資料庫外洩時，沒有 AUTH_SECRET 就無法離線猜密碼；兩者都外洩時，每猜一次仍要付出 600,000 次運算。

import { Hono } from 'hono'
import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'

export type Env = { DB: D1Database; AUTH_SECRET?: string; SETUP_CODE?: string }
export type User = { id: string; teamId: string; account: string; name: string; isAdmin: boolean }
export type App = { Bindings: Env; Variables: { user: User; tokenHash: string } }
type Ctx = Context<App>

const COOKIE = '__Host-sid'
const MIN = 60_000, DAY = 86_400_000
const LOGIN_DAYS = 30, INVITE_DAYS = 7
const enc = new TextEncoder()

export class Fail extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 429 | 500, message: string) { super(message) }
}

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map(x => x.toString(16).padStart(2, '0')).join('')
const sha = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)))
const randomHex = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)))
const same = (a: string, b: string) => {
  let d = a.length ^ b.length
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1))
  return d === 0
}

function secret(env: Env) {
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) throw new Fail(500, '伺服器還沒設定 AUTH_SECRET，請依 README 完成部署。')
  return env.AUTH_SECRET
}
async function hashKey(env: Env, salt: string, key: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(salt + ':' + key)))
}

export const accountSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._@+-]{2,59}$/, '帳號要 3 到 60 個字，只能用英文、數字和 . _ - @ +')
const key = z.string().regex(/^[0-9a-f]{64}$/, '密碼格式不正確')
const token = z.string().regex(/^[0-9a-f]{64}$/, '連結不正確')
const text = (max: number, label: string) => z.string().trim().min(1, `請填寫${label}`).max(max, `${label}太長`)

export async function body<T extends z.ZodType>(c: Ctx, schema: T): Promise<z.output<T>> {
  const raw = await c.req.json().catch(() => { throw new Fail(400, '資料格式不正確') })
  const r = schema.safeParse(raw)
  if (!r.success) throw new Fail(400, r.error.issues[0]?.message || '資料格式不正確')
  return r.data
}

/* ---------- 登入狀態 ---------- */
async function startLogin(c: Ctx, userId: string) {
  const t = randomHex(), now = Date.now()
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO logins(token_hash, user_id, expires_at) VALUES(?, ?, ?)').bind(await sha(t), userId, now + LOGIN_DAYS * DAY),
    c.env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(now, userId),
    c.env.DB.prepare('DELETE FROM logins WHERE expires_at < ?').bind(now),
    c.env.DB.prepare('DELETE FROM login_failures WHERE at < ?').bind(now - DAY),
  ])
  putCookie(c, t)
}
// 正式網站一律 https，用 __Host- + Secure。只有本機 http://localhost 例外：Safari 不會存 http 下的 Secure cookie
const isLocalHttp = (c: Ctx) => { const u = new URL(c.req.url); return u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname) }
const cookieOf = (c: Ctx) => (isLocalHttp(c) ? { name: 'sid', secure: false } : { name: COOKIE, secure: true })
const putCookie = (c: Ctx, t: string) => { const k = cookieOf(c); setCookie(c, k.name, t, { path: '/', secure: k.secure, httpOnly: true, sameSite: 'Lax', maxAge: LOGIN_DAYS * 86400 }) }

type UserRow = { id: string; team_id: string; account: string; name: string; is_admin: number; expires_at: number }
async function currentUser(c: Ctx): Promise<User | null> {
  const t = getCookie(c, cookieOf(c).name)
  if (!t || !/^[0-9a-f]{64}$/.test(t)) return null
  const h = await sha(t), now = Date.now()
  const u = await c.env.DB.prepare(
    'SELECT u.id, u.team_id, u.account, u.name, u.is_admin, l.expires_at FROM logins l JOIN users u ON u.id = l.user_id WHERE l.token_hash = ? AND l.expires_at > ? AND u.active = 1',
  ).bind(h, now).first<UserRow>()
  if (!u) return null
  if (u.expires_at - now < (LOGIN_DAYS / 2) * DAY) { // 常用的人不用一直重新登入
    await c.env.DB.prepare('UPDATE logins SET expires_at = ? WHERE token_hash = ?').bind(now + LOGIN_DAYS * DAY, h).run()
    putCookie(c, t)
  }
  c.set('tokenHash', h)
  return { id: u.id, teamId: u.team_id, account: u.account, name: u.name, isAdmin: !!u.is_admin }
}

export const needLogin = createMiddleware<App>(async (c, next) => {
  const u = await currentUser(c)
  if (!u) throw new Fail(401, '請先登入')
  c.set('user', u)
  await next()
})
const needAdmin = createMiddleware<App>(async (c, next) => {
  if (!c.get('user').isAdmin) throw new Fail(403, '只有管理員可以使用')
  await next()
})

/* ---------- 防止暴力嘗試：15 分鐘內計算失敗次數 ---------- */
const ipOf = (c: Ctx) => c.req.header('cf-connecting-ip') || 'local'
async function guard(c: Ctx, account: string) {
  const ip = ipOf(c)
  const n = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(account = ?1 AND ip = ?2), 0) AS both_, COALESCE(SUM(ip = ?2), 0) AS ip_, COALESCE(SUM(account = ?1), 0) AS account_
     FROM login_failures WHERE at > ?3 AND (account = ?1 OR ip = ?2)`,
  ).bind(account, ip, Date.now() - 15 * MIN).first<{ both_: number; ip_: number; account_: number }>()
  if (n && (n.both_ >= 5 || n.ip_ >= 30 || n.account_ >= 50)) throw new Fail(429, '嘗試太多次了，請 15 分鐘後再試。')
}
const failed = (c: Ctx, account: string) =>
  c.env.DB.prepare('INSERT INTO login_failures(account, ip, at) VALUES(?, ?, ?)').bind(account, ipOf(c), Date.now()).run()
const clearFailures = (c: Ctx, account: string) =>
  c.env.DB.prepare('DELETE FROM login_failures WHERE account = ? AND ip = ?').bind(account, ipOf(c)).run()

async function setPassword(env: Env, userId: string, k: string) {
  const salt = randomHex(16)
  return env.DB.prepare('UPDATE users SET salt = ?, password_hash = ? WHERE id = ?').bind(salt, await hashKey(env, salt, k), userId)
}
async function newInvite(env: Env, userId: string) {
  const t = randomHex(), expires = Date.now() + INVITE_DAYS * DAY
  const stmt = env.DB.prepare('INSERT INTO invites(token_hash, user_id, expires_at) VALUES(?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET token_hash = ?1, expires_at = ?3')
    .bind(await sha(t), userId, expires)
  return { stmt, token: t, expires }
}

/* ---------- 不用登入的路由 ---------- */
export const auth = new Hono<App>()

auth.get('/me', async c => {
  secret(c.env)
  const user = await currentUser(c)
  if (user) return c.json({ user })
  const any = await c.env.DB.prepare('SELECT 1 FROM users LIMIT 1').first()
  return c.json({ user: null, setup: !any })
})

// 第一次使用：建立管理員。需要部署時設定的 SETUP_CODE，而且只在沒有任何帳號時有效
auth.post('/setup', async c => {
  const d = await body(c, z.object({ code: z.string().max(200), account: accountSchema, name: text(40, '姓名'), team: text(40, '球隊名稱'), key }))
  await guard(c, '#setup')
  if (!c.env.SETUP_CODE || c.env.SETUP_CODE.length < 16) throw new Fail(500, '伺服器還沒設定 SETUP_CODE，請依 README 完成部署。')
  if (!same(await sha(d.code.trim()), await sha(c.env.SETUP_CODE))) { await failed(c, '#setup'); throw new Fail(403, '啟用碼不正確') }
  const id = crypto.randomUUID(), team = crypto.randomUUID(), salt = randomHex(16), now = Date.now(), DB = c.env.DB
  const r = await DB.batch([
    DB.prepare('INSERT INTO teams(id, name, created_at) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)').bind(team, d.team, now),
    DB.prepare('INSERT INTO users(id, team_id, account, name, is_admin, salt, password_hash, created_at) SELECT ?, ?, ?, ?, 1, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)')
      .bind(id, team, d.account, d.name, salt, await hashKey(c.env, salt, d.key), now),
  ])
  if (!r[1]!.meta.changes) throw new Fail(409, '管理員已經建立過了，請直接登入。')
  await startLogin(c, id)
  return c.json({ ok: true })
})

auth.post('/login', async c => {
  const d = await body(c, z.object({ account: z.string().trim().toLowerCase().max(60), key }))
  await guard(c, d.account)
  const u = await c.env.DB.prepare('SELECT id, salt, password_hash, active FROM users WHERE account = ?').bind(d.account)
    .first<{ id: string; salt: string | null; password_hash: string | null; active: number }>()
  const h = await hashKey(c.env, u?.salt || 'none', d.key) // 帳號不存在也照算，回應時間才不會洩漏帳號是否存在
  if (!u?.password_hash || !u.active || !same(h, u.password_hash)) { await failed(c, d.account); throw new Fail(401, '帳號或密碼不正確') }
  await clearFailures(c, d.account)
  await startLogin(c, u.id)
  return c.json({ ok: true })
})

auth.post('/logout', async c => {
  const k = cookieOf(c), t = getCookie(c, k.name)
  if (t) await c.env.DB.prepare('DELETE FROM logins WHERE token_hash = ?').bind(await sha(t)).run()
  deleteCookie(c, k.name, { path: '/', secure: k.secure })
  return c.json({ ok: true })
})

const findInvite = async (c: Ctx, t: string) => {
  const r = await c.env.DB.prepare(
    `SELECT u.id, u.account, u.name, u.password_hash IS NOT NULL AS reset, t.name AS team FROM invites i
     JOIN users u ON u.id = i.user_id JOIN teams t ON t.id = u.team_id WHERE i.token_hash = ? AND i.expires_at > ? AND u.active = 1`,
  ).bind(await sha(t), Date.now()).first<{ id: string; account: string; name: string; reset: number; team: string }>()
  if (!r) throw new Fail(404, '這個連結已經用過或過期了，請向管理員要新的連結。')
  return r
}
auth.post('/invite/check', async c => {
  const { id: _, reset, ...u } = await findInvite(c, (await body(c, z.object({ token }))).token)
  return c.json({ ...u, reset: !!reset })
})
auth.post('/invite/accept', async c => {
  const d = await body(c, z.object({ token, key })), u = await findInvite(c, d.token), DB = c.env.DB
  const used = await DB.prepare('DELETE FROM invites WHERE token_hash = ?').bind(await sha(d.token)).run()
  if (!used.meta.changes) throw new Fail(404, '這個連結已經用過了。') // 兩個人同時送出時只有一個成功
  await DB.batch([await setPassword(c.env, u.id, d.key), DB.prepare('DELETE FROM logins WHERE user_id = ?').bind(u.id), DB.prepare('DELETE FROM login_failures WHERE account = ?').bind(u.account)])
  await startLogin(c, u.id)
  return c.json({ ok: true })
})

/* ---------- 登入後：自己的密碼 ---------- */
auth.post('/password', needLogin, async c => {
  const d = await body(c, z.object({ current: key, next: key })), me = c.get('user'), DB = c.env.DB
  await guard(c, me.account)
  const u = await DB.prepare('SELECT salt, password_hash FROM users WHERE id = ?').bind(me.id).first<{ salt: string; password_hash: string }>()
  if (!u || !same(await hashKey(c.env, u.salt, d.current), u.password_hash)) { await failed(c, me.account); throw new Fail(403, '目前的密碼不正確') }
  await DB.batch([
    await setPassword(c.env, me.id, d.next),
    DB.prepare('DELETE FROM logins WHERE user_id = ? AND token_hash <> ?').bind(me.id, c.get('tokenHash')), // 其他裝置全部登出
    DB.prepare('DELETE FROM invites WHERE user_id = ?').bind(me.id),
  ])
  return c.json({ ok: true })
})

/* ---------- 管理員：教練帳號（看不到各隊的學員資料） ---------- */
export const admin = new Hono<App>()
admin.use(needLogin, needAdmin)

admin.get('/users', async c => {
  const [users, teams] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT u.id, u.account, u.name, u.team_id AS teamId, t.name AS team, u.is_admin AS isAdmin, u.active, u.password_hash IS NOT NULL AS ready,
      u.last_login_at AS lastLogin, i.expires_at AS inviteUntil FROM users u JOIN teams t ON t.id = u.team_id LEFT JOIN invites i ON i.user_id = u.id ORDER BY u.created_at`),
    c.env.DB.prepare('SELECT id, name FROM teams ORDER BY created_at'),
  ])
  return c.json({ users: users!.results, teams: teams!.results })
})
admin.post('/users', async c => {
  const d = await body(c, z.object({ account: accountSchema, name: text(40, '教練姓名'), teamId: z.string().max(60), teamName: z.string().trim().max(40, '球隊名稱太長') }))
  if (!d.teamId && !d.teamName) throw new Fail(400, '請填寫球隊名稱')
  const DB = c.env.DB, id = crypto.randomUUID(), team = d.teamId || crypto.randomUUID(), now = Date.now()
  if (await DB.prepare('SELECT 1 FROM users WHERE account = ?').bind(d.account).first()) throw new Fail(409, '這個帳號已經有人使用')
  if (d.teamId && !(await DB.prepare('SELECT 1 FROM teams WHERE id = ?').bind(team).first())) throw new Fail(404, '找不到這個球隊')
  const inv = await newInvite(c.env, id)
  await DB.batch([
    ...(d.teamId ? [] : [DB.prepare('INSERT INTO teams(id, name, created_at) VALUES(?, ?, ?)').bind(team, d.teamName, now)]),
    DB.prepare('INSERT INTO users(id, team_id, account, name, created_at) VALUES(?, ?, ?, ?, ?)').bind(id, team, d.account, d.name, now),
    inv.stmt,
  ])
  return c.json({ token: inv.token, expires: inv.expires })
})
admin.post('/users/:id/invite', async c => {
  const u = await c.env.DB.prepare('SELECT active FROM users WHERE id = ?').bind(c.req.param('id')).first<{ active: number }>()
  if (!u) throw new Fail(404, '找不到這個帳號')
  if (!u.active) throw new Fail(409, '請先重新啟用這個帳號')
  const inv = await newInvite(c.env, c.req.param('id'))
  await inv.stmt.run()
  return c.json({ token: inv.token, expires: inv.expires })
})
admin.post('/users/:id/active', async c => {
  const { active } = await body(c, z.object({ active: z.boolean() })), id = c.req.param('id'), DB = c.env.DB
  if (id === c.get('user').id) throw new Fail(409, '不能停用自己的帳號')
  const r = await DB.batch([
    DB.prepare('UPDATE users SET active = ? WHERE id = ?').bind(active ? 1 : 0, id),
    ...(active ? [] : [DB.prepare('DELETE FROM logins WHERE user_id = ?').bind(id), DB.prepare('DELETE FROM invites WHERE user_id = ?').bind(id)]),
  ])
  if (!r[0]!.meta.changes) throw new Fail(404, '找不到這個帳號')
  return c.json({ ok: true })
})
