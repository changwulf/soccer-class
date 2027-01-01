// 管理員忘記密碼時使用：npm run reset-link -- 帳號
// 透過你的 Cloudflare 登入，直接在資料庫建立一個一次性的設定密碼連結
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'

const args = process.argv.slice(2), local = args.includes('--local')
const account = (args.find(a => !a.startsWith('--')) || '').trim().toLowerCase()
if (!/^[a-z0-9][a-z0-9._@+-]{2,59}$/.test(account)) { console.error('用法：npm run reset-link -- 帳號'); process.exit(1) }

const token = randomBytes(32).toString('hex'), hash = createHash('sha256').update(token).digest('hex'), until = Date.now() + 3600_000
const sql = `INSERT INTO invites(token_hash, user_id, expires_at) SELECT '${hash}', id, ${until} FROM users WHERE account = '${account}' AND active = 1
  ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at RETURNING user_id`.replace(/\s+/g, ' ')
const extra = args.filter(a => a.startsWith('--persist-to'))
const r = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'DB', local ? '--local' : '--remote', '--json', '--yes', '--command', sql, ...extra], { encoding: 'utf8' })
if (r.status) { console.error(r.stderr || r.stdout); process.exit(1) }
if (!r.stdout.includes('user_id')) { console.error(`找不到使用中的帳號：${account}`); process.exit(1) }
console.log(`請在 1 小時內開啟（只能用一次）：\n\n  https://你的網址/#join-${token}\n`)
