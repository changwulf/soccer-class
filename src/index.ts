import { Hono } from 'hono'
import { admin, auth, Fail } from './auth'
import type { App } from './auth'
import { data } from './data'

const app = new Hono<App>().basePath('/api')

app.use(async (c, next) => {
  // 擋下其他網站代替使用者送出的請求：自訂標頭無法跨站送出，Origin 也要相同
  if (c.req.method !== 'GET') {
    const origin = c.req.header('origin')
    if (c.req.header('x-app') !== '1' || (origin && origin !== new URL(c.req.url).origin)) throw new Fail(403, '請從網站內操作')
  }
  await next()
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
})
app.route('/admin', admin)
app.route('/', auth)
app.route('/', data)
app.notFound(c => c.json({ error: '找不到這個功能' }, 404))
app.onError((e, c) => {
  if (e instanceof Fail) return c.json({ error: e.message }, e.status)
  const m = String(e?.message)
  if (m.includes('FOREIGN KEY')) return c.json({ error: c.req.method === 'DELETE' ? '已有相關紀錄，不能刪除，請改成停課或停開。' : '對應的學員或課程不存在，請重新整理後再試。' }, 409)
  if (m.includes('UNIQUE')) return c.json({ error: '這筆資料已經存在' }, 409)
  if (m.includes('no such table')) return c.json({ error: '資料表還沒建立，請依 README 執行 npm run db:migrate。' }, 500)
  console.error(c.req.method, c.req.path, m)
  return c.json({ error: '伺服器發生錯誤，請稍後再試。' }, 500)
})

export default app
