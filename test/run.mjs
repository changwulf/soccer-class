// npm test：在本機啟動真正的 Workers 執行環境與全新的 D1，測完就刪掉
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const dir = mkdtempSync(join(tmpdir(), 'soccer-')), PORT = 8791, BASE = `http://localhost:${PORT}`
const envFile = join(dir, 'vars'), CODE = 'test-setup-code-123456'
writeFileSync(envFile, `AUTH_SECRET=${'s'.repeat(40)}\nSETUP_CODE=${CODE}\n`)
const wr = a => ['node_modules/wrangler/bin/wrangler.js', ...a, '--persist-to', dir]
const sql = q => JSON.parse(spawnSync(process.execPath, wr(['d1', 'execute', 'DB', '--local', '--json', '--command', q]), { encoding: 'utf8' }).stdout.replace(/^[^[]*/, ''))[0].results
const m = spawnSync(process.execPath, wr(['d1', 'migrations', 'apply', 'DB', '--local']), { encoding: 'utf8', env: { ...process.env, CI: '1' } })
if (m.status) { console.error(m.stdout, m.stderr); process.exit(1) }
const srv = spawn(process.execPath, wr(['dev', '--port', String(PORT), '--env-file', envFile]), { stdio: 'pipe', env: { ...process.env, CI: '1' } })
let log = ''; srv.stdout.on('data', d => { log += d }); srv.stderr.on('data', d => { log += d })

const pw = s => createHash('sha256').update(s).digest('hex') // 測試只需要固定格式的 key
function client(ip) {
  let cookie = ''
  const f = async (method, path, data, headers = {}) => {
    const r = await fetch(BASE + '/api' + path, { method, headers: { 'x-app': '1', 'content-type': 'application/json', cookie, ...headers }, body: data === undefined ? undefined : JSON.stringify(data) })
    for (const c of r.headers.getSetCookie()) { f.raw = c; cookie = c.split(';')[0] }
    return { status: r.status, d: await r.json().catch(() => null) }
  }
  f.cookie = () => cookie; f.use = c => { cookie = c }
  return f
}
let pass = 0, bad = 0
const ok = (name, v, info) => { if (v) pass++; else { bad++; console.log('  ✗', name, info === undefined ? '' : JSON.stringify(info)) } }
const is = (name, r, status) => ok(`${name}（應為 ${status}）`, r.status === status, r)

try {
  for (let i = 0; ; i++) { try { await fetch(BASE + '/api/me'); break } catch { if (i > 80) throw new Error('啟動失敗\n' + log); await new Promise(r => setTimeout(r, 500)) } }
  const A = client(), B = client(), C = client(), X = client()

  // 第一次啟用
  ok('沒有帳號時進入啟用畫面', (await A('GET', '/me')).d.setup === true)
  is('未登入不能讀資料', await X('GET', '/data'), 401)
  is('啟用碼錯誤', await A('POST', '/setup', { code: 'wrong', account: 'wulf', name: 'W', team: '狼隊', key: pw('a') }), 403)
  is('啟用', await A('POST', '/setup', { code: CODE, account: 'Wulf', name: 'Wulf', team: '狼隊', key: pw('a') }), 200)
  // 測試跑在 http://localhost，拿到的是本機版 cookie；正式網站（https）是 __Host-sid 加 Secure，見 src/auth.ts 的 cookieOf
  ok('Cookie 有 HttpOnly、SameSite（本機版不帶 Secure）', /^sid=.*HttpOnly/i.test(A.raw) && !/Secure/i.test(A.raw) && /SameSite=Lax/i.test(A.raw), A.raw)
  is('不能啟用第二次', await X('POST', '/setup', { code: CODE, account: 'evil', name: 'E', team: 'E', key: pw('e') }), 409)
  ok('第二次啟用沒有留下資料', sql('SELECT (SELECT COUNT(*) FROM teams) t, (SELECT COUNT(*) FROM users) u')[0].t === 1)

  // 教練帳號與設定密碼
  const mk = (account, teamId = '', teamName = '') => A('POST', '/admin/users', { account, name: account, teamId, teamName })
  const inv = (await mk('coach.b', '', '獅隊')).d
  is('帳號不能重複', await mk('COACH.B', '', '另一隊'), 409)
  is('帳號格式', await mk('有中文', '', 'x'), 400)
  is('設定密碼前不能登入', await B('POST', '/login', { account: 'coach.b', key: pw('b') }), 401)
  ok('連結顯示帳號與球隊', (await B('POST', '/invite/check', { token: inv.token })).d.team === '獅隊')
  const race = await Promise.all([B('POST', '/invite/accept', { token: inv.token, key: pw('b') }), X('POST', '/invite/accept', { token: inv.token, key: pw('x') })])
  ok('連結同時使用只有一個成功', race.filter(r => r.status === 200).length === 1, race)
  if (race[0].status !== 200) { const n = (await A('POST', `/admin/users/${sql("SELECT id FROM users WHERE account='coach.b'")[0].id}/invite`, {})).d; await B('POST', '/invite/accept', { token: n.token, key: pw('b') }) }
  is('連結不能再用', await X('POST', '/invite/check', { token: inv.token }), 404)
  X.use('')
  is('教練不能進管理功能', await B('GET', '/admin/users'), 403)
  const row = sql("SELECT password_hash, salt FROM users WHERE account='coach.b'")[0]
  ok('資料庫沒有存可直接登入的 key', row.password_hash !== pw('b') && row.salt.length === 32)
  ok('資料庫沒有存登入憑證原文', !sql('SELECT token_hash h FROM logins').some(r => A.cookie().includes(r.h)))

  // 課務與計算
  const day = '2026-12-29', put = (c, p, d) => c('PUT', p, d)
  is('新增課程', await put(A, '/courses/c1', { name: '週二班', weekday: 2, start: '18:30', end: '20:00' }), 200)
  is('新增方案', await put(A, '/plans/p1', { name: '10 堂', lessons: 10, price: 4500 }), 200)
  is('新增學員', await put(A, '/students/s1', { name: "小明'); DROP TABLE students;--", parentName: '王媽媽', parentPhone: '0900' }), 200)
  let D = (await A('GET', '/data')).d
  const parentId = D.students[0].parentId
  ok('特殊字元照原樣儲存', D.students[0].name.includes('DROP TABLE'))
  is('弟弟共用家長', await put(A, '/students/s2', { name: '小華', parentId, parentName: '王媽媽', parentPhone: '0911' }), 200)
  D = (await A('GET', '/data')).d
  ok('家長資料一起更新', D.students.every(s => s.parentPhone === '0911' && s.parentId === parentId), D.students)
  is('繳費', await put(A, '/payments/y1', { studentId: 's1', kind: 'pay', planId: 'p1', planName: '10 堂', lessons: 10, amount: 4500, date: day, method: '現金' }), 200)
  is('繳費堂數不能是負數', await put(A, '/payments/y9', { studentId: 's1', kind: 'pay', lessons: -3, amount: 0, date: day }), 400)
  is('日期要存在', await put(A, '/payments/y9', { studentId: 's1', kind: 'pay', lessons: 3, amount: 0, date: '2026-02-30' }), 400)
  const big = await put(A, '/payments/y9', { studentId: 's1', kind: 'adjust', lessons: 99999, date: day })
  ok('堂數太大時說明上限（QA BUG-12）', big.status === 400 && big.d.error.includes('1000'), big)
  is('結束時間不能早於開始時間（QA BUG-09）', await put(A, '/courses/c9', { name: 'x', weekday: 2, start: '18:00', end: '17:00' }), 400)
  is('Email 格式（QA BUG-10）', await put(A, '/students/s9', { name: 'x', parentEmail: 'notmail' }), 400)
  is('電話格式（QA BUG-10）', await put(A, '/students/s9', { name: 'x', parentPhone: 'abc' }), 400)
  is('生日不能在未來（QA BUG-10）', await put(A, '/students/s9', { name: 'x', birth: '2999-01-01' }), 400)
  is('正常的電話與 Email', await put(A, '/students/s9', { name: 'x', parentPhone: '(02) 2345-6789 #12', parentEmail: 'a@b.tw', birth: '2015-05-05' }), 200)
  await A('DELETE', '/students/s9')
  const sid = `c1_${day}`
  is('點名', await put(A, `/sessions/${sid}`, { courseId: 'c1', date: day, studentIds: ['s1', 's2', 's1'] }), 200)
  const bal = () => Object.fromEntries(sql("SELECT student_id, lessons_left FROM student_balance WHERE student_id IN ('s1','s2')").map(r => [r.student_id, r.lessons_left]))
  ok('扣堂：10-1=9、0-1=-1，重複勾選只扣一次', JSON.stringify(bal()) === '{"s1":9,"s2":-1}', bal())
  is('名單有不存在的學員時整筆取消', await put(A, `/sessions/${sid}`, { courseId: 'c1', date: day, studentIds: ['s1', 'ghost'] }), 409)
  ok('取消後原名單不變', JSON.stringify(bal()) === '{"s1":9,"s2":-1}', bal())
  is('修改點名', await put(A, `/sessions/${sid}`, { courseId: 'c1', date: day, studentIds: ['s1'] }), 200)
  ok('改名單後堂數加回', bal().s2 === 0)
  is('別的畫面改過名單時擋下（QA BUG-01）', await put(A, `/sessions/${sid}`, { courseId: 'c1', date: day, studentIds: ['s1', 's2'], expect: ['s1', 's2'] }), 409)
  ok('擋下後名單不變', bal().s2 === 0)
  is('名單沒被改過時可以更新', await put(A, `/sessions/${sid}`, { courseId: 'c1', date: day, studentIds: ['s1'], expect: ['s1'] }), 200)
  is('刪除時名單不同也會擋下', await A('DELETE', `/sessions/${sid}?expect=s2`), 409)
  is('有紀錄的學員不能刪', await A('DELETE', '/students/s1'), 409)
  is('有上課紀錄的課程不能刪', await A('DELETE', '/courses/c1'), 409)
  is('標記通知', await put(A, '/students/s1/notice', { date: day, paid: 10, left: 9 }), 200)
  ok('讀得到通知', JSON.parse((await A('GET', '/data')).d.students.find(s => s.id === 's1').notice).left === 9)
  is('刪除上課', await A('DELETE', `/sessions/${sid}`), 200)
  ok('刪除後堂數加回', bal().s1 === 10)
  await put(A, `/sessions/${sid}`, { courseId: 'c1', date: day, studentIds: ['s1'] })

  // 跨隊隔離
  const b0 = (await B('GET', '/data')).d
  ok('B 隊看不到 A 隊任何資料', ['courses', 'plans', 'students', 'payments', 'sessions'].every(k => b0[k].length === 0) && b0.settings.team === '獅隊', b0)
  is('B 不能幫 A 的學員記繳費', await put(B, '/payments/z1', { studentId: 's1', kind: 'pay', lessons: 5, amount: 1, date: day }), 409)
  is('B 不能點名 A 的課', await put(B, `/sessions/${sid}`, { courseId: 'c1', date: day, studentIds: ['s1'] }), 409)
  await B('DELETE', '/payments/y1'); await B('DELETE', `/sessions/${sid}`); await B('DELETE', '/plans/p1')
  await put(B, '/students/s1', { name: 'B 的學員', parentId, parentName: '入侵', test: false }); await put(B, '/settings/main', { team: '獅隊2', low: 2, tpl: 'x' })
  D = (await A('GET', '/data')).d
  ok('B 的刪除與改寫不影響 A', D.payments.length === 1 && D.sessions.length === 1 && D.plans.length === 1 && D.students.every(s => s.parentName === '王媽媽') && D.settings.team === '狼隊', D)
  ok('B 有自己的同編號學員', (await B('GET', '/data')).d.students[0].name === 'B 的學員')

  // 同隊的助教共用資料
  const team = sql("SELECT team_id t FROM users WHERE account='wulf'")[0].t, c1 = (await mk('helper', team)).d
  await C('POST', '/invite/accept', { token: c1.token, key: pw('c') })
  ok('助教看得到同隊資料', (await C('GET', '/data')).d.students.length === 2)

  // 匯入與清除測試資料
  is('已有學員時不能匯入', await A('POST', '/import', { courses: {}, plans: {}, students: {}, payments: {}, sessions: {} }), 409)
  await put(A, '/students/t1', { name: '測試', test: true }); await put(A, `/sessions/${sid}`, { courseId: 'c1', date: day, studentIds: ['s1', 't1'] })
  is('清除測試資料', await A('POST', '/clear-test', {}), 200)
  D = (await A('GET', '/data')).d
  ok('只清掉測試學員', D.students.length === 2 && D.sessions[0].studentIds === 's1' && D.payments.length === 1, D)

  // 密碼、重設、停用
  const B2 = client(); is('第二台裝置登入', await B2('POST', '/login', { account: ' Coach.B ', key: pw('b') }), 200)
  is('舊密碼錯誤不能改', await B('POST', '/password', { current: pw('no'), next: pw('b2') }), 403)
  is('教練自己改密碼', await B('POST', '/password', { current: pw('b'), next: pw('b2') }), 200)
  is('自己這台仍登入', await B('GET', '/data'), 200); is('其他裝置登出', await B2('GET', '/data'), 401)
  is('舊密碼失效', await X('POST', '/login', { account: 'coach.b', key: pw('b') }), 401)
  const bid = sql("SELECT id FROM users WHERE account='coach.b'")[0].id, aid = sql("SELECT id FROM users WHERE account='wulf'")[0].id
  const r1 = (await A('POST', `/admin/users/${bid}/invite`, {})).d, r2 = (await A('POST', `/admin/users/${bid}/invite`, {})).d
  is('重新產生後舊連結失效', await X('POST', '/invite/check', { token: r1.token }), 404)
  is('用重設連結設新密碼', await X('POST', '/invite/accept', { token: r2.token, key: pw('b3') }), 200); is('重設後其他裝置登出', await B('GET', '/data'), 401)
  sql("SELECT 1"); const r3 = (await A('POST', `/admin/users/${bid}/invite`, {})).d; sql('UPDATE invites SET expires_at = 1')
  is('過期連結', await B('POST', '/invite/check', { token: r3.token }), 404)
  is('停用', await A('POST', `/admin/users/${bid}/active`, { active: false }), 200); is('停用後立即登出', await X('GET', '/data'), 401)
  is('停用後不能登入', await B('POST', '/login', { account: 'coach.b', key: pw('b3') }), 401)
  is('不能停用自己', await A('POST', `/admin/users/${aid}/active`, { active: false }), 409)
  is('登出', await C('POST', '/logout', {}), 200)

  // 防護
  is('沒有自訂標頭會被擋', await A('POST', '/clear-test', {}, { 'x-app': '' }), 403)
  is('其他網站送出會被擋', await A('POST', '/clear-test', {}, { origin: 'https://evil.example' }), 403)
  let last; for (let i = 0; i < 7; i++) last = await C('POST', '/login', { account: 'helper', key: pw('guess' + i) })
  is('連續猜錯會鎖住', last, 429); is('鎖住時正確密碼也要等', await C('POST', '/login', { account: 'helper', key: pw('c') }), 429)
  const h = (await fetch(BASE + '/')).headers; ok('網頁有安全標頭', /script-src 'self'/.test(h.get('content-security-policy') || ''), [...h])
} catch (e) { bad++; console.error(e) } finally {
  srv.kill(); await new Promise(r => setTimeout(r, 500)); rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
console.log(bad ? `失敗 ${bad} 項，通過 ${pass} 項` : `全部通過，共 ${pass} 項`)
process.exit(bad ? 1 : 0)
