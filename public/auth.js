// 與伺服器溝通，以及登入、第一次啟用、設定密碼三個畫面

export async function api(method, path, data) {
  let r
  try {
    r = await fetch('/api' + path, { method, headers: { 'X-App': '1', ...(data ? { 'Content-Type': 'application/json' } : {}) }, body: data ? JSON.stringify(data) : undefined })
  } catch { throw { status: 0, message: '連不上網路，沒有完成。請檢查連線後再試一次。' } }
  const d = await r.json().catch(() => null)
  if (!r.ok) throw { status: r.status, message: d?.error || '伺服器沒有回應，請稍後再試。' }
  return d
}

// 密碼本身不會離開瀏覽器：先做 600,000 次運算，只送出結果（說明見 src/auth.ts）
export async function derive(account, password) {
  const e = new TextEncoder(), k = await crypto.subtle.importKey('raw', e.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits'])
  const b = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: e.encode('soccer-class|v1|' + account.trim().toLowerCase()), iterations: 600000 }, k, 256)
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')
}

export function badPassword(p, again, account) {
  if (p.length < 10) return '密碼至少要 10 個字。'
  if (/^(.)\1+$/.test(p) || '01234567890123456789'.includes(p) || '98765432109876543210'.includes(p) || /^(password|qwertyuiop|abcdefghij)/i.test(p)) return '這個密碼太容易猜到，請換一個。'
  if (account && p.toLowerCase().includes(account.toLowerCase())) return '密碼不能包含帳號。'
  if (p !== again) return '兩次輸入的密碼不一樣。'
  return ''
}

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const field = (id, label, type, ac, hint = '', value = '') => `<div><label for="g-${id}">${label}</label><input id="g-${id}" name="${id}" type="${type}" autocomplete="${ac}" value="${esc(value)}" autocapitalize="none" spellcheck="false">${hint ? `<small>${hint}</small>` : ''}</div>`
const show = '<label class="show"><input type="checkbox" id="g-show"> 顯示密碼</label>'
const pair = field('password', '設定密碼', 'password', 'new-password', '至少 10 個字，可以用一句好記的話') + field('again', '再輸入一次', 'password', 'new-password')

const VIEW = {
  login: () => ({ t: '教練登入', b: '登入', alt: ['註冊', 'setup'], h: field('account', '帳號', 'text', 'username') + field('password', '密碼', 'password', 'current-password') + show, f: '忘記密碼時，請管理員給你新的設定連結。',
    async send(v) { if (!v.account || !v.password) throw { message: '請輸入帳號和密碼。' }; await api('POST', '/login', { account: v.account, key: await derive(v.account, v.password) }) } }),
  setup: () => ({ t: '註冊管理員', b: '建立管理員帳號', alt: ['返回登入', 'login'], p: '第一次使用時，用部署時設定的啟用碼建立管理員帳號，之後就能新增教練。教練請向管理員索取設定連結，不用在這裡註冊。',
    h: field('code', '啟用碼', 'password', 'off', '部署時設定的 SETUP_CODE') + field('name', '你的姓名', 'text', 'name') + field('team', '球隊名稱', 'text', 'off') + field('account', '帳號', 'text', 'username', '可以用 Email，或英文加數字') + pair + show,
    async send(v) { const m = badPassword(v.password, v.again, v.account); if (!v.code || !v.name || !v.team || !v.account) throw { message: '每一欄都要填寫。' }; if (m) throw { message: m }
      await api('POST', '/setup', { code: v.code, name: v.name, team: v.team, account: v.account, key: await derive(v.account, v.password) }) } }),
  join: i => ({ t: i.reset ? '重設密碼' : `${i.name}，歡迎`, b: i.reset ? '更新密碼並登入' : '設定密碼並登入', p: `球隊：${i.team}。${i.reset ? '設定新密碼後，其他裝置會自動登出。' : '設定好密碼就能開始使用。'}`,
    h: field('account', '你的帳號', 'text', 'username', '', i.account) + pair + show, lock: 'account',
    async send(v) { const m = badPassword(v.password, v.again, i.account); if (m) throw { message: m }; await api('POST', '/invite/accept', { token: i.token, key: await derive(i.account, v.password) }) } }),
  dead: i => ({ t: '連結不能用了', b: '前往登入', p: i.message, h: '', async send() {} }),
  off: i => ({ t: '連不上系統', b: '再試一次', p: i.message, h: '', async send() {} }),
}

// 顯示其中一個畫面，完成後 resolve。右上角的按鈕可以在登入與註冊之間切換
export function gate(mode, info = {}, message = '') {
  return new Promise(done => draw(mode, info, message, done))
}
function draw(mode, info, message, done) {
  const v = VIEW[mode](info), f = document.getElementById('gateF'), alt = document.getElementById('gateAlt')
  document.getElementById('gate').hidden = false; document.getElementById('app').hidden = true
  alt.hidden = !v.alt
  if (v.alt) { alt.textContent = v.alt[0]; alt.onclick = () => draw(v.alt[1], info, '', done) }
  f.innerHTML = `<h1>${esc(v.t)}</h1>${v.p ? `<p>${esc(v.p)}</p>` : ''}${v.h}<p class="err" role="alert"${message ? '' : ' hidden'}>${esc(message)}</p><button class="pri">${v.b}</button>${v.f ? `<small>${v.f}</small>` : ''}`
  if (v.lock) f.elements[v.lock].readOnly = true
  f.querySelector('input:not([readonly])')?.focus()
  const sh = document.getElementById('g-show')
  if (sh) sh.onchange = () => f.querySelectorAll('#g-password,#g-again').forEach(x => { x.type = sh.checked ? 'text' : 'password' })
  f.onsubmit = async e => {
    e.preventDefault()
    const b = f.querySelector('button'), err = f.querySelector('.err'); if (b.disabled) return
    const d = Object.fromEntries([...f.elements].filter(x => x.name).map(x => [x.name, x.name === 'password' || x.name === 'again' ? x.value : x.value.trim()]))
    b.disabled = true; b.textContent = '請稍候'; err.hidden = true; alt.disabled = true
    try { await v.send(d); f.innerHTML = ''; alt.hidden = true; done() } catch (x) { err.hidden = false; err.textContent = x.message || '沒有完成，請再試一次。'; b.disabled = false; b.textContent = v.b }
    alt.disabled = false
  }
}
