# 足球課管理

教練用的課程、學員、點名扣堂與繳費系統，跑在 Cloudflare Workers + D1。

**操作教學影片：**[查看教學影片](https://drive.google.com/file/d/1i7DRDXYro2ig8unOducNCseG14tUzaah/view?usp=sharing)

## 第一次部署（約 7 個指令）

需要：Cloudflare 帳號（免費方案即可）、[Node.js 22 以上](https://nodejs.org)。在這個資料夾開啟終端機：

```bash
npm install
npx wrangler login
npx wrangler d1 create soccer-class --location apac
```

> `npm install` 後可能提示 3 個 high 漏洞，來自本機開發工具 wrangler 用到的 `ws` 套件，不會部署到網站上。請**不要**執行 `npm audit fix --force`，它會把 wrangler 降回不相容的舊版。

第三個指令會印出 `database_id`。打開 `wrangler.jsonc`，把 `PASTE_DATABASE_ID_HERE` 換成它。如果它問要不要自動加進設定檔，選 **No**。

```bash
npm run db:migrate
npm run deploy
```

部署完會顯示網址，例如 `https://soccer-class.你的名稱.workers.dev`。接著產生兩組亂數，分別設定成密鑰：

```bash
npm run -s secret
npx wrangler secret put AUTH_SECRET
npm run -s secret
npx wrangler secret put SETUP_CODE
```

每次 `secret put` 會請你貼上值，就貼前一個指令印出的那串。

- **AUTH_SECRET 請另外存進密碼管理工具，之後不要更換。** 換掉後所有人的密碼都會失效，需要重新設定。
- **SETUP_CODE** 是啟用碼，只在建立第一個帳號時用一次。

最後打開網址，輸入 SETUP_CODE 並建立你的管理員帳號。**部署完請馬上做這一步。**

## 新增教練

1. 右上角「帳號」→「新增教練」，填姓名和帳號，選「建立新球隊」或現有球隊。
2. 把系統產生的訊息傳給教練。連結 7 天有效，只能用一次。
3. 教練打開連結，設定自己的密碼後就能使用。

| 情況 | 做法 |
|---|---|
| 教練忘記密碼 | 「帳號」→ 該教練 →「重設密碼」，傳新連結給他 |
| 教練離開 | 「停用」，會立即登出，資料仍保留 |
| 管理員自己忘記密碼 | `npm run reset-link -- 你的帳號` |

## 日常維護

| 工作 | 指令 |
|---|---|
| 在自己電腦試跑 | 把 `.dev.vars.example` 複製成 `.dev.vars`，再 `npm run dev` |
| 自動測試 | `npm test` |
| 更新網站 | `npm run deploy`（資料表有異動時先 `npm run db:migrate`） |
| 備份資料庫 | `npm run db:backup`，會產生 `backup.sql`，內含個資，請妥善保管 |
| 查全部學員剩餘堂數 | `npx wrangler d1 execute DB --remote --command "SELECT * FROM student_balance"` |

## 程式結構

```
public/       畫面：index.html、app.css、app.js（課務）、auth.js（登入與密碼）
src/index.ts  API 入口、錯誤處理、跨站請求防護
src/auth.ts   帳號、密碼、登入狀態、邀請連結、教練帳號管理
src/data.ts   課程、學員、點名、繳費
migrations/   資料表；之後要改表就新增 0002_xxx.sql，不要改舊檔
scripts/      管理員救援連結
test/         自動測試
```

## 設計重點

- **剩餘堂數不另外儲存**，一律由「繳費與調整」減「出席」算出，改點名或刪紀錄後數字不會對不上。
- **各隊資料隔開**：每張表的主鍵與外鍵都帶 `team_id`，且只取自登入身分。
- **密碼**：瀏覽器先做 600,000 次 PBKDF2，伺服器再用 AUTH_SECRET 做一次雜湊才儲存，密碼原文不會送出。這樣安排是因為 Workers 免費方案每次請求只有 10ms CPU。
- **登入**：Cookie 為 HttpOnly、Secure、SameSite；資料庫只存雜湊。同一帳號在同一網路 15 分鐘內錯 5 次會暫時鎖住。
- 管理員畫面看不到別隊的學員資料，但擁有 Cloudflare 帳號的人可以直接讀取資料庫，請跟教練說明清楚。
