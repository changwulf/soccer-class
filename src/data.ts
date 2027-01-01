// 課務資料。team_id 一律取自登入身分，從不接受瀏覽器傳來的值。

import { Hono } from 'hono'
import { z } from 'zod'
import { body, Fail, needLogin } from './auth'
import type { App } from './auth'

/* ---------- 輸入檢查 ---------- */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/, '編號格式不正確')
const str = (max = 200) => z.string().trim().max(max, '內容太長').default('')
const name = z.string().trim().min(1, '請填寫名稱').max(60, '名稱太長')
const date = z.string().refine(s => /^\d{4}-\d\d-\d\d$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s), '日期不正確')
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '時間不正確').or(z.literal('')).default('')
const flag = z.boolean().default(false).transform(Number)
const on = z.boolean().default(true).transform(Number)
const money = z.int('金額要是整數').min(0, '金額不能是負數').max(10_000_000, '金額太大')

const course = z.object({ name, weekday: z.int().min(0).max(6), start: time, end: time, place: str(), note: str(500), active: on, test: flag })
  .refine(c => !c.start || !c.end || c.end > c.start, '結束時間要晚於開始時間')
const plan = z.object({ name, lessons: z.int('堂數要是整數').min(1, '堂數至少 1 堂').max(1000, '堂數最多 1000 堂'), price: money, test: flag })
// 生日不能在未來（多留一天，伺服器用 UTC，台灣已經是隔天）
const birth = date.refine(s => s >= '1900-01-01' && s <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), '生日不正確')
const phone = z.string().trim().max(40, '電話太長').regex(/^(?=.*\d)[\d\s()+#-]*$|^$/, '電話只能有數字、空格和 - + ( ) #').default('')
const email = z.string().trim().max(120, 'Email 太長').regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$|^$/, 'Email 格式不正確').default('')
const student = z.object({
  name, birth: birth.or(z.literal('')).default(''), school: str(), note: str(500), active: on, test: flag,
  parentId: id.or(z.literal('')).default(''), parentName: str(60), parentRel: str(20), parentPhone: phone, parentLine: str(60), parentEmail: email,
})
const payment = z.object({
  studentId: id, kind: z.enum(['pay', 'adjust']), planId: str(80), planName: str(60),
  lessons: z.int('堂數要是整數').min(-1000, '堂數最少 -1000 堂').max(1000, '堂數最多 1000 堂').refine(n => n !== 0, '堂數不能是 0'), amount: money.default(0), date, method: str(20), note: str(500), test: flag,
}).refine(p => p.kind === 'adjust' || p.lessons > 0, '購買堂數至少 1 堂')
// expect：畫面上原本的名單。和資料庫不同代表別的畫面已經改過，擋下以免蓋掉
const session = z.object({ courseId: id, date, studentIds: z.array(id).min(1, '至少要選一位學員').max(500), expect: z.array(id).max(500).optional(), test: flag })
const settings = z.object({ team: z.string().trim().min(1, '請填寫球隊名稱').max(40), low: z.int().min(1).max(99), tpl: z.string().trim().min(1, '請填寫通知訊息').max(1000) })

/* ---------- 寫入 ---------- */
type Row = (string | number | null)[]
const COLS = {
  courses: ['id', 'name', 'weekday', 'start_time', 'end_time', 'place', 'note', 'active', 'is_test'],
  plans: ['id', 'name', 'lessons', 'price', 'is_test'],
  parents: ['id', 'name', 'phone', 'line', 'email'],
  students: ['id', 'name', 'birth', 'school', 'note', 'active', 'parent_id', 'parent_rel', 'is_test'],
  payments: ['id', 'student_id', 'kind', 'plan_id', 'plan_name', 'lessons', 'amount', 'paid_on', 'method', 'note', 'is_test'],
  sessions: ['id', 'course_id', 'held_on', 'is_test'],
} as const
// 一筆或多筆都用同一句 SQL：資料當成一個 JSON 參數傳入，不會碰到參數數量上限
function upsert(db: D1Database, team: string, table: keyof typeof COLS, rows: Row[]) {
  const cols: readonly string[] = COLS[table]
  return db.prepare(`INSERT INTO ${table}(team_id, ${cols.join(', ')}) SELECT ?1, ${cols.map((_, i) => `json_extract(value, '$[${i}]')`).join(', ')} FROM json_each(?2) WHERE true
    ON CONFLICT(team_id, id) DO UPDATE SET ${cols.slice(1).map(x => `${x} = excluded.${x}`).join(', ')}`).bind(team, JSON.stringify(rows))
}
const addAttendance = (db: D1Database, team: string, pairs: [string, string][]) =>
  db.prepare(`INSERT INTO attendance(team_id, session_id, student_id) SELECT DISTINCT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2)`).bind(team, JSON.stringify(pairs))
const dropOrphanParents = (db: D1Database, team: string) =>
  db.prepare('DELETE FROM parents WHERE team_id = ?1 AND id NOT IN (SELECT parent_id FROM students WHERE team_id = ?1 AND parent_id IS NOT NULL)').bind(team)

const courseRow = (i: string, d: z.output<typeof course>): Row => [i, d.name, d.weekday, d.start, d.end, d.place, d.note, d.active, d.test]
const planRow = (i: string, d: z.output<typeof plan>): Row => [i, d.name, d.lessons, d.price, d.test]
const paymentRow = (i: string, d: z.output<typeof payment>): Row => [i, d.studentId, d.kind, d.planId, d.planName, d.lessons, d.kind === 'pay' ? d.amount : 0, d.date, d.method, d.note, d.test]
const sessionRow = (i: string, d: z.output<typeof session>): Row => [i, d.courseId, d.date, d.test]
function studentRows(i: string, d: z.output<typeof student>) {
  const has = d.parentId || d.parentName || d.parentPhone || d.parentLine || d.parentEmail
  const pid = has ? d.parentId || crypto.randomUUID() : null
  return { parent: pid ? [pid, d.parentName, d.parentPhone, d.parentLine, d.parentEmail] as Row : null, student: [i, d.name, d.birth, d.school, d.note, d.active, pid, d.parentRel, d.test] as Row }
}

export const data = new Hono<App>()
data.use(needLogin)

/* ---------- 讀取：一次給整隊資料，畫面上的統計都由這些紀錄算出 ---------- */
data.get('/data', async c => {
  const DB = c.env.DB, t = c.get('user').teamId, q = (sql: string) => DB.prepare(sql).bind(t)
  const r = await DB.batch([
    q('SELECT id, name, weekday, start_time AS start, end_time AS "end", place, note, active, is_test AS test FROM courses WHERE team_id = ?1'),
    q('SELECT id, name, lessons, price, is_test AS test FROM plans WHERE team_id = ?1'),
    q(`SELECT s.id, s.name, s.birth, s.school, s.note, s.active, s.is_test AS test, s.parent_rel AS parentRel, COALESCE(s.parent_id, '') AS parentId,
         COALESCE(p.name, '') AS parentName, COALESCE(p.phone, '') AS parentPhone, COALESCE(p.line, '') AS parentLine, COALESCE(p.email, '') AS parentEmail,
         (SELECT json_object('date', n.sent_on, 'paid', n.paid, 'left', n.lessons_left, 'cancelled', n.cancelled) FROM notices n
            WHERE n.team_id = s.team_id AND n.student_id = s.id ORDER BY n.id DESC LIMIT 1) AS notice
       FROM students s LEFT JOIN parents p ON p.team_id = s.team_id AND p.id = s.parent_id WHERE s.team_id = ?1`),
    q('SELECT id, student_id AS studentId, kind, plan_id AS planId, plan_name AS planName, lessons, amount, paid_on AS date, method, note, is_test AS test FROM payments WHERE team_id = ?1'),
    q(`SELECT s.id, s.course_id AS courseId, s.held_on AS date, s.is_test AS test,
         (SELECT group_concat(a.student_id) FROM attendance a WHERE a.team_id = s.team_id AND a.session_id = s.id) AS studentIds FROM sessions s WHERE s.team_id = ?1`),
    q('SELECT name AS team, low, message AS tpl FROM teams WHERE id = ?1'),
  ])
  const [courses, plans, students, payments, sessions, team] = r.map(x => x.results)
  return c.json({ courses, plans, students, payments, sessions, settings: team![0] })
})

/* ---------- 單筆新增或修改 ---------- */
const pid = (v: string) => { const r = id.safeParse(v); if (!r.success) throw new Fail(400, '編號格式不正確'); return r.data }
async function sameRoster(DB: D1Database, team: string, session: string, expect?: string[]) {
  if (!expect) return
  const r = await DB.prepare('SELECT student_id FROM attendance WHERE team_id = ? AND session_id = ?').bind(team, session).all<{ student_id: string }>()
  const key = (a: string[]) => [...new Set(a)].sort().join(',')
  if (key(r.results.map(x => x.student_id)) !== key(expect)) throw new Fail(409, '這堂課的名單已經被其他畫面更新過了，已重新載入最新名單，請確認後再儲存。')
}

data.put('/courses/:id', async c => { await upsert(c.env.DB, c.get('user').teamId, 'courses', [courseRow(pid(c.req.param('id')), await body(c, course))]).run(); return c.json({ ok: true }) })
data.put('/plans/:id', async c => { await upsert(c.env.DB, c.get('user').teamId, 'plans', [planRow(pid(c.req.param('id')), await body(c, plan))]).run(); return c.json({ ok: true }) })
data.put('/payments/:id', async c => { await upsert(c.env.DB, c.get('user').teamId, 'payments', [paymentRow(pid(c.req.param('id')), await body(c, payment))]).run(); return c.json({ ok: true }) })
data.put('/students/:id', async c => {
  const DB = c.env.DB, t = c.get('user').teamId, r = studentRows(pid(c.req.param('id')), await body(c, student))
  await DB.batch([...(r.parent ? [upsert(DB, t, 'parents', [r.parent])] : []), upsert(DB, t, 'students', [r.student]), dropOrphanParents(DB, t)])
  return c.json({ ok: true })
})
// 點名：整份名單在同一個交易裡換掉，不會只扣到一半的人
data.put('/sessions/:id', async c => {
  const DB = c.env.DB, t = c.get('user').teamId, i = pid(c.req.param('id')), d = await body(c, session)
  if (i !== `${d.courseId}_${d.date}`) throw new Fail(400, '課程與日期對不上')
  await sameRoster(DB, t, i, d.expect)
  await DB.batch([
    upsert(DB, t, 'sessions', [sessionRow(i, d)]),
    DB.prepare('DELETE FROM attendance WHERE team_id = ? AND session_id = ?').bind(t, i),
    addAttendance(DB, t, d.studentIds.map(s => [i, s])),
  ])
  return c.json({ ok: true })
})
data.put('/settings/main', async c => {
  const d = await body(c, settings)
  await c.env.DB.prepare('UPDATE teams SET name = ?, low = ?, message = ? WHERE id = ?').bind(d.team, d.low, d.tpl, c.get('user').teamId).run()
  return c.json({ ok: true })
})
data.put('/students/:id/notice', async c => {
  const d = await body(c, z.object({ date, paid: z.int(), left: z.int() }))
  await c.env.DB.prepare('INSERT INTO notices(team_id, student_id, sent_on, paid, lessons_left) VALUES(?, ?, ?, ?, ?)').bind(c.get('user').teamId, pid(c.req.param('id')), d.date, d.paid, d.left).run()
  return c.json({ ok: true })
})
data.delete('/students/:id/notice', async c => {
  await c.env.DB.prepare('UPDATE notices SET cancelled = 1 WHERE team_id = ?1 AND student_id = ?2').bind(c.get('user').teamId, pid(c.req.param('id'))).run()
  return c.json({ ok: true })
})

/* ---------- 刪除：已有紀錄的學員與課程會被外鍵擋下 ---------- */
for (const table of ['courses', 'plans', 'students', 'payments', 'sessions'] as const) {
  data.delete(`/${table}/:id`, async c => {
    const DB = c.env.DB, t = c.get('user').teamId, i = pid(c.req.param('id')), expect = c.req.query('expect')
    if (table === 'sessions' && expect !== undefined) await sameRoster(DB, t, i, expect ? expect.split(',') : [])
    const s = DB.prepare(`DELETE FROM ${table} WHERE team_id = ? AND id = ?`).bind(t, i)
    await DB.batch(table === 'students' ? [s, dropOrphanParents(DB, t)] : [s])
    return c.json({ ok: true })
  })
}

/* ---------- 匯入（測試資料，或從舊系統搬家）：只接受空的球隊 ---------- */
const many = <T extends z.ZodType>(s: T, max = 5000) => z.record(id, s).refine(o => Object.keys(o).length <= max, '資料太多')
data.post('/import', async c => {
  const d = await body(c, z.object({ courses: many(course), plans: many(plan), students: many(student), payments: many(payment), sessions: many(session) }))
  const DB = c.env.DB, t = c.get('user').teamId
  if (await DB.prepare('SELECT 1 FROM students WHERE team_id = ?1 UNION ALL SELECT 1 FROM sessions WHERE team_id = ?1 LIMIT 1').bind(t).first()) throw new Fail(409, '已經有學員資料了，不能再匯入。')
  const st = Object.entries(d.students).map(([i, s]) => studentRows(i, s))
  for (const [i, s] of Object.entries(d.sessions)) if (i !== `${s.courseId}_${s.date}`) throw new Fail(400, '課程與日期對不上')
  await DB.batch([
    upsert(DB, t, 'courses', Object.entries(d.courses).map(([i, x]) => courseRow(i, x))),
    upsert(DB, t, 'plans', Object.entries(d.plans).map(([i, x]) => planRow(i, x))),
    upsert(DB, t, 'parents', st.flatMap(x => (x.parent ? [x.parent] : []))),
    upsert(DB, t, 'students', st.map(x => x.student)),
    upsert(DB, t, 'payments', Object.entries(d.payments).map(([i, x]) => paymentRow(i, x))),
    upsert(DB, t, 'sessions', Object.entries(d.sessions).map(([i, x]) => sessionRow(i, x))),
    addAttendance(DB, t, Object.entries(d.sessions).flatMap(([i, x]) => x.studentIds.map(s => [i, s] as [string, string]))),
  ])
  return c.json({ ok: true })
})

// 清除測試資料：自己新增的學員、繳費和上課紀錄都留著
data.post('/clear-test', async c => {
  const DB = c.env.DB, t = c.get('user').teamId, q = (s: string) => DB.prepare(s).bind(t), T = 'SELECT id FROM students WHERE team_id = ?1 AND is_test = 1'
  await DB.batch([
    q(`DELETE FROM attendance WHERE team_id = ?1 AND student_id IN (${T})`),
    q(`DELETE FROM payments WHERE team_id = ?1 AND (is_test = 1 OR student_id IN (${T}))`),
    q('DELETE FROM sessions WHERE team_id = ?1 AND id NOT IN (SELECT session_id FROM attendance WHERE team_id = ?1)'),
    q('DELETE FROM students WHERE team_id = ?1 AND is_test = 1'),
    q('DELETE FROM courses WHERE team_id = ?1 AND is_test = 1 AND id NOT IN (SELECT course_id FROM sessions WHERE team_id = ?1)'),
    q('DELETE FROM plans WHERE team_id = ?1 AND is_test = 1'),
    q('UPDATE sessions SET is_test = 0 WHERE team_id = ?1'), q('UPDATE courses SET is_test = 0 WHERE team_id = ?1'),
    dropOrphanParents(DB, t),
  ])
  return c.json({ ok: true })
})
