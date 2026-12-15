# Sheet Machine 改善計畫

> 2026-07 健檢後的改善路線圖。npm 套件已於 2026-07-07 全面升級完成（Vite 8 / Vue 3.5 / Element Plus 2.14，漏洞 7→0，部署 @149）。
>
> **執行狀態（2026-07-07 確認開工）**：Phase 1 → Phase 2 依序執行；Phase 3 待暑假時段。
>
> **✅ Phase 1、Phase 2 已於 2026-07-07 完成並部署為 @150**。
>
> **✅ Phase 3 已於 2026-07-07 完成（未部署）**：ESLint+Prettier（flat config，含 `vue/no-undef-properties`
> 模板綁定檢查）、Vitest 48 個測試、App.vue 拆分為 `<script setup>` + composables + FormField 元件、
> 孤兒檔移入 `tools/`。與計畫的差異：測試 chunk 切割時順手把 Code.js 的切塊邏輯抽成 `chunkPayload_`；
> 另統一了重複邏輯（`findPrimaryKey`/`findGmailPrimary`/`buildQueuePayload`/`plainClone`）。
> 待辦：實機驗證完整填答流程後再部署。
>
> Phase 1、2 實作與計畫的差異：
> 1. showdown 有無修復版的 ReDoS 漏洞（GHSA-rmmh-p597-ppvv），改用 `marked`（App.vue 原本就有註解掉的 marked 呼叫），連結開新分頁改由 DOMPurify hook 處理
> 2. 檔案上傳欄位**有**納入線上暫存——檔案在選取時就已上傳 Drive，暫存的只是連結參照（與匯入暫存檔的行為一致）
> 3. 待管理者設定：ScriptProperties 新增 `draftSheetID`（暫存專用試算表的 ID，部署帳號需有編輯權），未設定前功能自動隱藏

---

## Phase 1：安全修補（半天，低風險）

### 1-1. v-html XSS 防護 + showdown 納入 bundle

**問題**：
- `HTMLConverter()`（App.vue:1113）用 showdown 轉出的 HTML 未經消毒，直接餵給 4 處 `v-html`（App.vue:20、66、309、313）
- showdown 從 unpkg CDN 裸載入（index.html:10），未鎖版本、無 SRI，upstream 改版或被污染會直接影響表單

**做法**：
1. `npm install showdown dompurify`
2. index.html 移除 unpkg 的 showdown `<script>`
3. App.vue import showdown 與 DOMPurify，`HTMLConverter` 改為 `DOMPurify.sanitize(converter.makeHtml(msg))`
4. PapaParse 維持 CDN（已鎖版本 + SRI），或順手一起打進 bundle

### 1-2. 匯出加密改用隨機 salt（保留向下相容）

**問題**：PBKDF2 salt 硬編碼 `'sheet-machine-salt'`（App.vue:737），全體使用者共用。

**做法**：
1. 加密時：`crypto.getRandomValues` 產生 16-byte salt，格式改為 `[版本旗標(1B)][salt(16B)][IV(12B)][密文]`
2. 解密時：先讀版本旗標判斷新舊格式，舊格式 fallback 到固定 salt → **舊匯出檔仍可匯入**
3. 順手修 `btoa(String.fromCharCode.apply(null, combined))`（App.vue:761）大資料堆疊風險，改為分段轉換

### 1-3. Code.js 基礎強化

- `queryPC()`（Code.js:220）對使用者輸入做 `encodeURIComponent` 再拼 URL
- 主要進入點（doGet、getQList、readRecord、writeRecord、saveFile）加 try/catch + `console.error` 記錄（Stackdriver 已啟用）
- 清掉殘留 7 處 `var`（Code.js:5、6、9、119、142、650、651）

---

## Phase 2：新功能「線上暫存」

### 需求（2026-07-07 已確認）

讓使用者把目前填寫進度存到雲端，換裝置/換瀏覽器可以還原。設計決策：

| 決策 | 選擇 |
|------|------|
| 存放位置 | **獨立的 Google Sheet**（與回答試算表分開） |
| 觸發方式 | **手動按鈕**（localStorage 自動暫存維持現狀當雙保險） |
| 加密 | **明文**（管理者本來就看得到正式回答，邏輯一致） |

### 後端（src/Code.js）

**設定**：ScriptProperties 新增 `draftSheetID`，指向管理者建立的獨立試算表。未設定時功能自動隱藏（`getQList` 回傳 `draftEnabled` 旗標）。

**暫存分頁結構**（一個問卷一個分頁，分頁名 = 問卷 ID，比照現有慣例）：

| 主鍵 | 更新時間 | chunk_1 | chunk_2 | ... |
|------|----------|---------|---------|-----|

- 暫存內容為 JSON 字串（沿用 localStorage 暫存的 queue 格式：`[{id, val}, ...]`）
- **簽名天生不在暫存範圍**：簽名不是欄位，是問卷層級設定（清單分頁 G 欄，Code.js:33），存在獨立的 `signatures` 陣列、不進 columnDB；暫存只序列化 columnDB，所以還原後使用者本來就必須**重簽**，無需額外排除邏輯（2026-07-07 確認此為期望行為）
- 檔案上傳欄位（F-F）不納入暫存 — 檔案本體只在正式送出時上傳 Drive
- payload 通常只有幾 KB 文字，但多行文字欄位（X 類型）理論上可能撐大 → 保留簡單的 45,000 字元切塊機制當保險（Google Sheet 單一儲存格上限 50,000 字元）

**新增三個 RPC 函數**：

1. `saveDraft(userInfo, payload)` — **先跑與 `authRecord()`（Code.js:299）相同的驗證**（主鍵 + 驗證欄位），通過才 upsert（同主鍵覆寫舊列）。用 `LockService.getScriptLock()` 防止並寫。
2. `loadDraft(userInfo)` — 同樣先驗證；回傳 `{updatedAt, payload}` 或 `null`。⚠️ web app 是 ANYONE_ANONYMOUS，**沒有這層驗證的話，任何知道別人學號的人都能撈到他的暫存**，這是本功能最重要的安全邊界。
3. `deleteDraft(userInfo)` — 正式送出成功（`writeRecord` 完成）後由前端呼叫，清掉暫存列。

### 前端（src/App.vue）

1. 登入成功後呼叫 `loadDraft`：
   - 有線上暫存 → 與 localStorage 暫存比較 `updatedAt`，用 ElMessageBox 詢問要還原哪一份（顯示兩者的時間）
   - 還原邏輯**重用現有的 localStorage 還原路徑**（同一個 queue 格式，餵進同一個還原函數）
2. 新增「線上暫存」按鈕（登入後、`draftEnabled` 為真才顯示），呼叫 `saveDraft`，成功/失敗用 ElMessage 回饋，儲存中顯示 loading 防連點
3. 送出成功後呼叫 `deleteDraft`（失敗不阻斷流程，只 console 記錄）

### 管理者設定步驟（寫進 README/struct.md）

1. 建立一個新的空白 Google Sheet（暫存專用）
2. 把試算表 ID 填入 Apps Script 的 ScriptProperties：`draftSheetID`
3. 部署帳號（USER_DEPLOYING）需對該試算表有編輯權限

### 驗證方式

- 裝置 A 填一半 → 按線上暫存 → 裝置 B（無痕視窗）登入同主鍵 → 應詢問還原 → 內容一致（含簽名）
- 用錯誤的驗證欄位呼叫 `loadDraft` → 必須拿不到資料
- 簽名板畫滿讓 payload 超過 50k 字元 → 存取都正常（chunk 機制）
- 正式送出後 → 暫存分頁該列已刪除
- 未設定 `draftSheetID` 的部署 → 按鈕不出現、其他功能不受影響

---

## Phase 3：工程體質（長期，找沒人用系統的時段）

1. **ESLint + Prettier**：先上 lint 擋低級錯誤
2. **Vitest 單元測試**：從純函數開始（formatDetector、暫存判斷邏輯、加密 encode/decode、chunk 切割）
3. **App.vue 拆分**：2503 行 Options API → `<script setup>` + composables（useCrypto、useDraft、useGasRpc、欄位元件）。拆分不影響執行架構——vite-plugin-singlefile 照樣打成單一 index.html，仍是 SPA，**不會**變成多頁、不會增加 GAS 往返
4. **清理孤兒檔**：根目錄 `export.js`（property 名稱已與 Code.js 分岔）、`fileOutput.js`（無關的更名工具）、冗餘的根目錄 `appsscript.json` — 搬進 `tools/` 標明用途或淘汰

---

## Phase 4：遠端多方簽名邀請機制（todo.md 第 3 點；2026-07-08 設計定案）

> **✅ 已於 2026-07-08 實作完成（未部署）**：9 個步驟全數完成，含 Phase 5 整合小節
> （受邀者 session JWT 化，`inviteeLogin` 直接簽發 session token、`submitInviteSignature`
> 收 session JWT）。lint／181 測試／build 全綠；競態防線與 writeRecord 混合裁決有
> 單元測試（tests/invites.test.js 純函數 73 例、tests/inviteRpc.test.js RPC 層 35 例、
> tests/columnPrep.test.js 10 例）。
> 與計畫的差異：1) `authByToken_` 增加「拒絕帶 invite claim 的 session token」防線——
> 受邀者 session 的 pkey/refer 都合法，不擋會讓受邀者能冒充填寫者打 writeRecord/暫存/邀請
> 2) `buildReadonlyHeaders_` 的草稿值疊進 `lastInput`（不只 value）——read-only FormField
> 顯示走 savedContent/lastInput，只疊 value 受邀者會看到舊資料 3) writeRecord 簽名段改成
> 「先整批檢查再建檔」，避免部分格被 pending 擋下時留下孤兒簽名檔（測試抓到）
> 4) `renewToken` 入口從 authByToken_ 改為 verifyJwt_ + refer 比對（兩種 token 共用）。
> 待辦：實機驗證（見下方端對端驗證清單）後再部署。

### 需求與決策（2026-07-08 已確認）

現況簽名假設所有簽名者同地輪流用同一台裝置、簽名只在 `writeRecord` 送出瞬間持久化；簽名者分散兩地時無法處理。本階段讓填寫者對任一簽名格發 email 邀請，受邀者以 token 連結進入 read-only 問卷、只簽自己那格，簽名即時存 Drive；填寫者回來檢查後才能正式送出。

| 決策 | 選擇 |
|------|------|
| token 與簽名格狀態存放 | `draftSheetID` 暫存試算表新增分頁；**邀請功能與線上暫存綁定**（未設定 `draftSheetID` 則整個隱藏） |
| 受邀者進入方式 | 邀請信附 `?token=xxx` 連結直接進簽名模式 + 登入首屏保留「我有簽名的驗證碼」手動貼上入口 |
| token 效期 | `min(發出後 7 天, 問卷 dueDate)` |
| 權限分流 | 受邀者只能看 read-only 問卷 + 簽自己那格；只有填寫者能送出 |
| 前置技術修復 | 簽名圖 base64 內嵌顯示，包含在本階段（步驟 1） |

### 架構決策

- **單一全域分頁 `_invites`**（非一問卷一分頁）：受邀者只帶 token，須能以 token 全域查列；`_invites` 不會與 referSSID（Drive ID）撞名
- **一格一列（active row）模型**：upsert key =（referSSID, 主鍵值, 簽名格名稱）。重發/換 email = 同列覆寫新 token（舊 token 自動失效，不需 revocation list）；撤回 = 刪列；未邀請 = 無列
- **writeRecord 信任模型**：前端只傳本地簽名 blob、不傳任何 fileID；後端對每格自行裁決來源（invites 列 signed → 用列上 fileID；pending → 整筆拒寫；無列 → 要求本地 blob）。`writeRecord` RPC 簽章不變，前端無從偽造
- 邀請 RPC 一律先 `draftEnabled_()`；填寫者側 RPC 再過 `authRecord()`，主鍵解析沿用 `draftKey_`（含 Gmail 主鍵路徑）

### `_invites` 分頁 schema

| 欄 | 名稱 | 內容 |
|---|---|---|
| A | token | 64 字元 hex（兩個 `Utilities.getUuid()` 去 dash 串接） |
| B | referSSID | 問卷結構表 ID |
| C | recordSSID | 紀錄表 ID |
| D | primaryValue | 填寫者主鍵值 |
| E | signName | 簽名格名稱（清單 G 欄之一） |
| F | email | 受邀者 email |
| G | expireAt | ms；`min(now + 7天, dueDate)` |
| H | status | `pending` / `signed`（`expired` 為讀取時衍生，不落地） |
| I | fileID | 簽名圖 Drive fileID（signed 才有） |
| J | createdAt | ms |
| K | updatedAt | ms |

### 後端（src/Code.js）

**(a) doGet token 注入**（Code.js:4-17）：`template.evaluate().getContent()` 取字串，token 過 `inviteTokenValid_`（`/^[a-f0-9]{64}$/`）才以 `content.replace('<head>', '<head><script>window.__SM_INVITE_TOKEN__=' + JSON.stringify(token) + ';</script>')` 注入，再 `HtmlService.createHtmlOutput(content)` 走原本 setTitle/addMetaTag。regex 白名單 + JSON.stringify 雙保險防注入。

**(b) 常數與純函數**（放暫存區塊後，供測試 stub 抽取）：
- `INVITE_SHEET_NAME = '_invites'`、`INVITE_TTL_DAYS = 7`、`INVITE_MAX_SIGNATURE_BYTES = 2*1024*1024`
- `inviteTokenValid_(token)`、`inviteExpireAt_(nowMs, dueDateMs, ttlDays)`、`inviteRowOf_(invite)` / `parseInviteRow_(row)`（物件⇄11 欄陣列）、`inviteStatusFor_(invite, nowMs)`、`inviteTransition_(currentStatus, action)`（狀態機矩陣）
- `resolveSignatureSources_(requiredNames, localSignatures, inviteRows, nowMs)` → `[{name, source:'local'|'invite'|'missing'|'pending', fileID?, blob?}]` — writeRecord 混合裁決 + race 防線核心，必須純函數可單測

**(c) 分頁存取**（沿用 draft 的 LockService + clear-then-set 模式，Code.js:124-166）：`newInviteToken_`、`inviteSheet_`、`inviteRowIndexByToken_`、`inviteRowIndexByCell_`、`invitesForUser_`、`signatureDataUrl_(fileID)`（`'data:image/png;base64,' + Utilities.base64Encode(getBlob().getBytes())`；私有函數，**絕不做成收 fileID 的 RPC**）

**(d) 從 loadDraft 抽 `draftPayloadByKey_(referSSID, key)`**（loadDraft 行為不變；inviteeLogin 以 token 查出的 primaryValue 呼叫）

**(e) 新 RPC**（皆 `logged_()` 包裝 + `xxx_` 私有實作）：

填寫者側（`draftEnabled_()` + `authRecord()`）：
1. `sendInvite(referSSID, recordSSID, auth, signName, email)` — 發=重發=換email 同一支（upsert 新 token）。檢查 signName ∈ 清單 G 欄、email regex（沿用 writeRecord 的 pattern）、writeAllowed、dueDate、`MailApp.getRemainingDailyQuota() > 0`、既有列 signed 則拒絕。Lock 內 upsert；信含 `getScriptURL()+'?token='+token` 連結 + 純文字 token + 到期時間；appendRow 到 emailLog
2. `revokeInvite(referSSID, recordSSID, auth, signName, force)` — Lock 內重讀列：無列 → `{success:true, status:'none'}`；signed 且 !force → `{success:false, status:'signed', invite:{…含內嵌圖}}`（不刪，讓前端刷新再二段確認）；signed 且 force → 刪列 + 簽名檔 `setTrashed(true)`；pending → 刪列
3. `listInvites(referSSID, recordSSID, auth)` — 回 `[{signName, email, expireAt, status(含衍生 expired), image?}]`，signed 格附 `signatureDataUrl_`

受邀者側（token 即憑證，不走 authRecord）：
4. `inviteeLogin(token)` — 驗 token 格式→查列→驗 expireAt/dueDate/writeAllowed。回 `false` 或 `{sheetName, comment, dueDate, signName, expireAt, maskedPkey, alreadySigned, myImage?, headers: buildReadonlyHeaders_(referSSID, primaryValue)}`；`buildReadonlyHeaders_` = getHeaders + getUserRow（合成 auth）疊 savedContent + `draftPayloadByKey_` 的 queue 疊 value/lastInput（草稿優先）
5. `submitInviteSignature(token, blobDataURL)` — **Lock 內以 token 重查列**（race 防線 #1）：無列（已撤回/重發）→ 明確錯誤；過期/非 pending/問卷關閉 → 對應錯誤。驗 `^data:image/png;base64,` + 解碼 ≤ 2MB。createFile 到 universalStorageID（檔名沿用 writeRecord 模式），列更新 signed+fileID+updatedAt

**(f) 前置修復**（Code.js:255-260）：readRecord_ 的 `signatures.push(file.getUrl())` → `signatures.push(signatureDataUrl_(signs[i]))`

**(g) writeRecord_ 簽名段改造**（Code.js:794-817）：以 `resolveSignatureSources_` 裁決——pending/missing → proceedWrite=false + errorLog；invite → 直接用列上 fileID（不建新檔；csvOutput 用 getUrl 供回條）；local → 沿用現有 base64Decode + createFile。appendRow 成功後 Lock 內刪該（referSSID, primaryValue）全部 invites 列（token 用畢即焚）。

### 前端

**修改 `src/App.vue`**：
1. 受邀者 bootstrap：`inviteToken = ref(window.__SM_INVITE_TOKEN__ || '')`；`onMounted` 有 token → 不開 sheetsDialog，直接 `inviteeDialogRef.value.open(token)`
2. sheetsDialog（登入首屏）加「我有簽名的驗證碼（我只是簽名者之一）」el-input + 按鈕 → 同上 open()
3. savedSignatures 內嵌（App.vue:139-146）：el-link 換 `<img :src="sign" style="max-width:200px">`
4. signatureDialog 混合模式（App.vue:124-172）：進簽名步驟前（`authMod`，draftEnabled 且有簽名格）先 `await refreshInvites()`。每格依狀態分流：`none` → carousel 本地 canvas；`pending/expired` → 狀態卡（email、到期、重發/換Email（ElMessageBox.prompt）/撤回並本機簽/重新整理）；`signed` → `<img>` 預覽卡 + 撤回重簽。**不動 useSignatures 內部**：開對話框前 `resetSignatures(); addSignatures(localNames)`（只含 none 格），canvas 數量與 signatures.length 恆等，iPadOS 13 時機處理不碰；邀請狀態變化後重跑 reset+add+initSignaturePads
5. `endSignature()` 增加：有 pending/expired 格 → 擋下提示；localNames 空且全 signed → 直接放行
6. `sendMod` RPC 參數不變（collectSignatures 本來就只含本地格）

**新增 `src/composables/useInvites.js`**：`useInvites({ currentSheet, authDB, saveDraftForInvite })` → `{ inviteStates, inviteBusy, refreshInvites, sendInvite, revokeInvite }`。sendInvite 先 `await saveDraftForInvite()`（受邀者才看得到答案）；revokeInvite 收到 `status:'signed'` 時更新卡片並二段 confirm 才 force。

**新增 `src/components/InviteeSignDialog.vue`**：慣例 `defineExpose({open})` + 自行 gasRun + 內部自建一份 `useSignatures()` 實例（受邀模式主畫面對話框全關，canvas selector 不撞）。open(token) → inviteeLogin；頂部 el-alert「如對問卷填答內容有異議，請使用帳號密碼登入後修改」+ maskedPkey + 格名 + 到期；read-only 問卷 = headers 過濾 `/F|C|G/` + 補 tid + `prepareColumnsForDisplay` 後 `<FormField :enable-modify="false">`；單格簽名 `addSignatures([signName])` → initSignaturePads → collectSignatures → submitInviteSignature；成功/已簽 → 「你的簽名已完成，請提醒填寫者回來檢查後送出」。

**新增 `src/utils/columnPrep.js`**：把 loginView 內欄位 massage 迴圈（group 解析、U 選項過濾、L/X content 陣列化、檔案欄 queue 還原）抽成 `prepareColumnsForDisplay(columns, currentAnsQueue)`，App.vue 與 InviteeSignDialog 共用（受邀者傳空 queue）。純搬移不改邏輯。

**修改 `src/composables/useDraft.js`**：新增 `saveDraftForInvite()`——以 `buildTempQueue(columnDB.value)` 現值直接組 payload 上傳（繞過 `hasFilledData` 的空 queue 拒存），回 success 布林。

### 實作步驟順序與驗證

| # | 步驟 | 驗證 |
|---|---|---|
| 1 | 前置修復：`signatureDataUrl_` + readRecord_ 內嵌 + App.vue `<img>` | lint、build；部署後看到內嵌圖 |
| 2 | Code.js 邀請純函數 + 分頁 helpers + `draftPayloadByKey_` 抽取 | 先寫 tests/invites.test.js 再實作，`npm test` 全綠 |
| 3 | 後端 5 支 RPC | npm test（transition/expireAt/roundtrip）；GAS 端由步驟 8 實機驗證 |
| 4 | doGet token 注入 + regex 閘門 | stub HtmlService 測試：合法有注入、非法無注入且轉義 |
| 5 | columnPrep.js 抽取 + loginView 改用 | lint（no-undef-properties 抓搬移遺漏）、test、build；手動走一般填寫流程無退步 |
| 6 | InviteeSignDialog + onMounted 分流 + 首屏 token 入口 | lint/build；dev 模式手動塞 `window.__SM_INVITE_TOKEN__` 驗證分流 |
| 7 | 填寫者混合簽名 UI（useInvites + signatureDialog 改版 + endSignature 閘門） | lint/build；手動驗證發邀請後 canvas 換卡片、撤回後 canvas 重建 |
| 8 | writeRecord_ 整合 + 送出後清 invites 列 | npm test（resolver 全矩陣）；部署後兩台裝置實測完整狀態機 |
| 9 | 文件：todo.md 勾選、struct.md/CLAUDE.md 補 `_invites` 與新 RPC | lint && test && build 全綠；**不部署** |

### 風險與對策

1. **race：撤回 vs 受邀者送出**（todo.md 風險 #1）：兩支 RPC 寫入路徑都在 ScriptLock 內重讀列後才動作。撤回先到 → submit 鎖內查無列回明確失敗；送出先到 → revoke 鎖內看到 signed 不刪、回真實狀態
2. **race：誤撤剛簽好的**（todo.md 風險 #2）：revokeInvite 預設 force=false 永不信前端認知；伺服器見 signed 拒絕並回含內嵌圖的最新狀態，前端二段 confirm 才 force=true（force 路徑仍鎖內重讀）
3. **race：填寫者送出 vs 受邀者同時簽**：writeRecord_ 送出當下重讀 invites — pending 擋下、剛轉 signed 直接採用 fileID
4. **偽造 fileID**：前端沒有傳 fileID 的通道，resolver 只認 `_invites` 列
5. **doGet XSS**：regex 白名單 + JSON.stringify
6. **useSignatures 時機炸彈**：不改內部，signatures 陣列只含本地格使 canvas 數量恆等
7. **base64 payload 大小**：PNG 約 50–200KB/張，google.script.run 承載充裕；listInvites 只對 signed 附圖

### 測試清單

- `tests/invites.test.js`（draftChunks.test.js 的 `new Function` stub 模式，額外注入 `Utilities` fake）：`inviteExpireAt_`（dueDate 早/晚/邊界）、row 物件⇄陣列 roundtrip、`inviteTokenValid_`（合法/過短/大寫/注入字串）、`inviteStatusFor_`（pending 過期→expired、signed 過期仍 signed）、`inviteTransition_` 全狀態×全動作矩陣、`resolveSignatureSources_`（全本地/全遠端/混合/pending 阻擋/invite 優先/missing/過期 pending 阻擋）、doGet 注入閘門
- `tests/columnPrep.test.js`：L/X 陣列化、U 選項過濾、group 解析、檔案欄 queue 還原
- 測試資料一律虛構（`user@example.com`、「簽名人甲」、假 40 字元 ID）

### 管理者設定

無新設定：沿用 `draftSheetID`（已設定線上暫存者自動獲得此功能）；`_invites` 分頁自動建立。寄件者為部署帳號，受 MailApp 每日配額限制。

### 端對端驗證（實機）

- 裝置 A 填一半 → 對「家長」格發邀請（輸入 `user@example.com`）→ 收到信、連結進入 → read-only 問卷內容與 A 一致、只能簽「家長」格 → 簽完顯示提醒文案
- 裝置 A 簽名步驟刷新 → 「家長」格變成已簽名 `<img>` 預覽 → 本地簽完其餘格 → 送出成功 → 紀錄列簽名 fileID 完整、`_invites` 該使用者列已清空
- 撤回 race：受邀者簽完瞬間填寫者按撤回 → 伺服器回 signed 狀態、前端刷新卡片二段確認
- token 失效：重發後舊連結進入 → 明確錯誤；過期 token → 明確錯誤；亂造 token → `inviteeLogin` 回 false
- 未設定 `draftSheetID` 的部署 → 邀請 UI 完全不出現、既有流程不受影響

### 與 Phase 5（JWT）的整合——純簽名模式 session 化（2026-07-08 追加）

Phase 5 完成後，受邀者（純簽名模式）也改用 JWT session + 倒數條，邀請 token 只當「入場券」用一次：

1. **`inviteeLogin(token)` 改為簽發 session JWT**：驗證邀請 token（流程不變）通過後，回傳值加上 `sessionToken`，payload = `{ pkey: primaryValue, refer: referSSID, signName, invite: 邀請token, iat, exp }`，**exp = min(now + 1hr, 邀請 expireAt, 問卷 dueDate)**。多出的 `signName`/`invite` claims 讓後端不用回傳信任前端的格名
2. **`submitInviteSignature(sessionToken, blobDataURL)`**：改收 session JWT，`verifyJwt_` 通過後從 claims 取 `invite` token → **Lock 內重查 `_invites` 列的 race 防線完全不變**（撤回/重發後列不在或 token 不符 → 明確錯誤）。前端不再持有裸的邀請 token 打 RPC
3. **`renewToken` 受邀者路徑**：claims 含 `invite` → 續約前重讀 `_invites` 列確認仍 pending 且未過 expireAt，新 exp 同樣被邀請 expireAt/dueDate 封頂（邀請快到期時續約的延長幅度自然縮小）
4. **InviteeSignDialog 掛同一個 `JwtCountdownBar`**：`useJwtSession` 以 inviteeLogin 回傳的 sessionToken 驅動，倒數、<50% 點擊續約、過期導回「請重新用邀請連結進入」提示，行為與填寫者側一致
5. 實作順序：此小節依賴 Phase 5 的 JWT 基礎（`signJwt_`/`verifyJwt_`/`renewToken`/`JwtCountdownBar`）。**若 Phase 4 先實作，維持原設計（裸邀請 token 直接當 RPC 憑證），Phase 5 實作時一併遷移本小節**；若 Phase 5 先完成，Phase 4 直接照本小節實作

追加驗證（實機）：受邀者進入 → 倒數條出現、exp 不超過邀請到期時間；續約成功/邀請已被撤回時續約失敗；session 過期 → 提示重新用連結進入；舊裸 token 打 `submitInviteSignature` → 被拒

---

## Phase 5：登入 JWT 化（2026-07-08 設計定案）

> **✅ 已於 2026-07-08 實作完成（未部署）**：後端 JWT（signJwt_/verifyJwt_/authByToken_/renewToken）、
> writeRecord/saveFile/暫存三支改收 token、前端 utils/jwt.js + useJwtSession + JwtCountdownBar、
> 33 個新測試（jwt.test.js / jwtFrontend.test.js），lint/test/build 全綠。
> 與計畫的差異：1) `saveFile` 原本**沒有任何身分驗證**（匿名可上傳 Drive），順手補上 token 驗證
> 2) 修掉既有漏洞：Gmail 模式下 `readRecord_` 用前端傳來的 pkey 撈紀錄，名冊內使用者可竄改讀別人的資料，
> 現改由伺服器端（`draftKey_`/Session）判定 3) 前端 atob 解碼補 UTF-8 處理（中文 pkey 會亂碼，測試抓到）
> 4) 登入成功後保留主鍵欄位值（localStorage 暫存的 key 需要它），只清空其餘認證欄位值。
> 待辦：實機驗證（含倒數條/續約/過期重登劇本）後再部署；Phase 4 實作時依整合小節接上受邀者 session。

### 問題與需求（2026-07-08 已確認）

現況「登入一次」的機制 = 使用者輸入的認證欄位值明文存在 `authDB` ref（App.vue:378）常駐記憶體整個 session，且**每次特權 RPC 整包重傳**——`readRecord`（App.vue:836）、`writeRecord`（App.vue:994）、`useDraft.js` 的 save/load/delete（:46、:66、:119）。本系統沒有帳號密碼——A 型欄位是名冊個資（學號、身分證字號等），所以 XSS 的最壞情況是**個資本體外洩**。

改為：登入驗證（`authRecord()`）通過後由後端簽發 HS256 JWT，之後所有 RPC 只帶 token。個資只在登入那一刻傳輸一次；token 被竊的最壞情況降為「1 小時內可冒填單一問卷」。

| 決策 | 選擇 |
|------|------|
| token 存放 | **記憶體（Vue ref）**——app 是 SPA，換頁/切步驟不重載，體驗同現狀（重新整理需重登）。cookie 在 GAS 沙盒 iframe（`*.googleusercontent.com`）是第三方 cookie 會被擋；exp 僅 1 小時，localStorage 落地效益低 |
| 有效期 | **1 小時** |
| payload | `{ pkey: 主鍵值, refer: referSSID, iat, exp }`——綁定單一問卷，A 問卷 token 不能打 B 問卷；`iat` 供前端算剩餘百分比與續約限制 |
| secret | Script Properties `jwtSecret`，隨機 256-bit，首次使用時自動生成寫回 |
| session 儲存 | **無狀態**（不用 CacheService，繞開 6hr 上限與驅逐）；代價是無法主動撤銷，1 小時 exp 下可接受 |
| Gmail 路徑（P+G） | 不動——本來就是 `Session.getActiveUser()` 伺服器端身分，無個資傳輸 |
| Sheet 端雜湊化 | **不做**——A 欄位是管理者自建名冊的個資、非密碼，雜湊化套錯威脅模型 |
| 舊版相容 | 一刀切（前後端綁定部署，無舊前端並存期） |
| 倒數 UI（2026-07-08 追加） | 移植 scoringSystem-cf 的 JWT 計時器機制（`packages/frontend/src/utils/jwt.ts` + `TopBarUserControls.vue` + `MainLayout.vue` 的續約守衛），**圓形改直線倒數條**：`position: fixed` 於視窗頂端、z-index 高於 Element Plus 彈窗，疊在登入填寫的 dialog/drawer 之上，登入後全程可見 |
| 續約 | **手動點擊續約、不做自動續約**——剩餘 <50% 時倒數條進入警告態（脈動、可點擊），點擊呼叫 `renewToken` 換發新 token（重設為 100%）；每個 token 限手動續約一次（以 `iat` 追蹤，續約後新 token 有新 iat，掉回 <50% 可再續）。續約時後端重驗 writeAllowed/dueDate |
| 純簽名模式 | **同一套機制**——受邀者 `inviteeLogin` 通過後也發 session JWT（exp 另受邀請 expireAt/dueDate 封頂），倒數條同樣顯示、同樣可續約（詳見 Phase 4 的整合小節） |

### 後端（src/Code.js）

1. **JWT 純函數**（供測試 stub 抽取，約 30 行）：`signJwt_(payload, secret)` / `verifyJwt_(token, secret)`——`Utilities.computeHmacSha256Signature` + `Utilities.base64EncodeWebSafe`（web-safe、去 padding，比照 JWT 標準）。`verifyJwt_` 驗：格式三段、簽章相符（重算比對）、`exp` 未過、回傳 payload 或 `false`
2. `getJwtSecret_()`：讀 ScriptProperties `jwtSecret`，不存在則生成（兩個 `Utilities.getUuid()` 去 dash 串接）寫回——零管理者設定
3. `readRecord`（登入入口）：`authRecord()` 通過後，回傳值附上 `token`（payload 的 pkey 取自 auth 中的主鍵值、refer = referSSID、iat = now、exp = now + 1hr）
4. 其餘特權入口改收 token 取代 auth 陣列：`writeRecord`、`saveDraft`、`loadDraft`、`deleteDraft`，以及 Phase 4 填寫者側的 `sendInvite`/`revokeInvite`/`listInvites`（若 Phase 4 先完成）。統一入口 `authByToken_(referSSID, token)`：`verifyJwt_` 通過 + claims.refer === referSSID → 回 pkey；**不再每次 `getUserRow` 掃 Sheet 比對**（順帶省一次 Sheet 讀取，RPC 變快）
5. 驗證失敗回傳可辨識的錯誤標記（如 `{tokenExpired: true}`），供前端導回登入
6. **新增 `renewToken(referSSID, token)` RPC**（比照 scoringSystem-cf 的 refresh-token：驗舊發新）：`verifyJwt_` 通過（**必須仍有效**，過期不能續）+ refer 相符 + 重驗 writeAllowed/dueDate → 以相同 claims 換發新 token（新 iat/exp）。受邀者 token（見 Phase 4 整合小節）額外在 Lock 外重讀 `_invites` 列確認仍 pending 且未過 expireAt，exp = min(now+1hr, 邀請 expireAt, dueDate)

### 前端

1. **App.vue**：新增 `authToken` ref；`loginView` 成功後存入後端回傳的 token，並**清空 `authDB` 各欄位的 `.value`**（識別資料不再駐留）。`tempStorage` 的 localStorage key 與 UI 需要的主鍵值，在清空前先存進既有的 primaryKey 流程（或由登入回傳附帶）
2. 所有特權 `gasRun` 呼叫處（App.vue 的 writeRecord、`useDraft.js` 三支、Phase 4 的 `useInvites`）：`plainClone(authDB.value)` → `authToken.value`
3. **token 過期處理**：收到 `tokenExpired` → 清 token、導回登入步驟（沿用 `loginfailTip` / 步驟條 error 機制），提示重新驗證；已填內容不動（columnDB 與 localStorage 暫存都在，重登後繼續）
4. 重新整理 → token 隨記憶體消失 → 重登，行為與現狀一致

### 前端倒數條（移植 scoringSystem-cf，圓形改直線；2026-07-08 追加）

1. **新增 `src/utils/jwt.js`**（純函數，從 scoringSystem-cf `packages/frontend/src/utils/jwt.ts` 移植並去 TS 化）：`decodeJwtPayload(token)`（base64url 解碼、**不驗簽、僅供 UI 顯示**——授權判斷永遠在後端）、`getTokenRemainingTime(token)`、`getSessionPercentage(token)`（用 iat/exp 算 0–100）、`isTokenExpired(token)`、`formatRemainingTime(ms)`（`59m 30s` 式）
2. **新增 `src/composables/useJwtSession.js`**：`useJwtSession({ token, onRenew, onExpired })` → `{ remainingTime, sessionPercentage, renewing, handleRenewClick }`。內含 1 秒 interval tick（元件卸載清除）；移植 MainLayout.vue 的續約守衛——`isRenewing` 防連點 + `lastManualRenewIat` 每 token 限手動續一次（`本次登入已續約過`提示）；tick 偵測過期 → 呼叫 `onExpired`（App.vue 導回登入，與 RPC 收到 `tokenExpired` 同一條路）
3. **新增 `src/components/JwtCountdownBar.vue`**：直線倒數條，`position: fixed; top: 0; left: 0; right: 0`，z-index 高於 Element Plus 彈窗層（fullscreen dialog / drawer 之上，Element Plus popup 從 2000 起跳，設 3000+ 並實測 teleport 層級）。視覺：整條寬度 = `sessionPercentage`，條內顯示剩餘時間文字；>50% 正常色、<50% 警告色 + 脈動動畫 + 可點擊（cursor/pointer + tooltip「點擊延長登入時間」）、<5 分鐘轉危險色。配色走 `src/theme/colors.config.js`（不硬編碼色票）。`v-if="authToken !== ''"` 登入後全程顯示（columnDialog 填寫、confirmDialog 送出、簽名對話框都在其下）
4. 點擊續約流程：`handleRenewClick` → `gasRun('renewToken', refer, authToken.value)` → 成功換上新 token（條重設 100%、ElMessage 成功提示）；失敗（已續過/後端拒絕）→ ElMessage 提示；token 已過期 → 走 `onExpired` 重登
5. 手機版（本專案主要使用情境）：條高度縮到不擋內容（~6–8px，點擊熱區可放大），文字改只在警告態浮出

### 測試

**tests/jwt.test.js**（後端；沿用 draftChunks.test.js 的 `new Function` stub 模式，注入 fake `Utilities`——HMAC 用 node:crypto 實作、base64EncodeWebSafe 對應）：
- sign → verify roundtrip（payload 原樣取回）
- 竄改 payload / 簽章 → verify 回 false
- exp 過期 → false；邊界（剛好到期）
- refer 不符 → `authByToken_` 拒絕
- 格式錯誤 token（兩段、空字串、非 base64）→ false 不 throw
- `renewToken`：有效 token 換發（新 exp > 舊 exp、pkey/refer 不變）、過期 token 拒續、refer 不符拒續

**tests/jwtFrontend.test.js**（前端 `src/utils/jwt.js` 純函數，一般 import 即可）：
- `decodeJwtPayload` 合法/格式錯誤/base64url 特殊字元
- `getSessionPercentage` 全新 100 / 過半 / 過期 0 / 缺 iat 的防禦
- `getTokenRemainingTime` 邊界、`formatRemainingTime` 各級距（h/m/s）

### 端對端驗證（實機）

- 登入 → 填答 → 線上暫存 → 送出全流程正常；DevTools 確認登入後的 RPC payload 只含 token、不含識別欄位值
- 竄改 token / 等過期（可暫調 exp 為 1 分鐘）→ 特權操作被拒、導回登入、重登後暫存內容仍在
- Gmail 問卷（P+G）流程不受影響
- 重新整理 → 需重登（維持現狀行為）
- **倒數條**（可暫調 exp 為 3 分鐘加速驗證）：登入後出現、蓋在填寫 dialog 與送出 drawer 之上不被遮擋；>50% 不可點；<50% 脈動可點、點擊後條回滿、DevTools 確認換發了新 token；同一 token 點第二次 → 「已續約過」提示；<5 分鐘轉危險色；放到過期 → 自動導回登入、重登後填寫內容仍在
- 手機（iPad/手機直式）：倒數條不擋標題與步驟條、點擊熱區可按

---

## Phase 6：問卷深連結 `?sheet=`（2026-07-09 設計定案）

### 動機與需求

管理者通知使用者填某份問卷時，只能給 web app 首頁網址，使用者得自己在列表裡找。仿照
邀請連結 `?token=xxx` 的既有模式，提供 `…/exec?sheet=<referSSID>` 直達指定問卷的登入畫面。

背景：曾討論過「拆成多張獨立網頁」，結論是 GAS 部署模型（每次換頁 = 完整 doGet 重載
1.7MB singlefile bundle + 冷啟）下不划算，維持 SPA；深連結是該討論中唯一值得做的拆頁——
它本來就有 `?token=` 前例，工程量小。

### 設計決策（2026-07-09 已確認）

| 決策 | 選擇 |
|------|------|
| URL 參數識別碼 | **refer（問卷題目試算表 ID）**——它是全系統的問卷正字標記（JWT claims.refer、暫存分頁名），且 `getQList` 本來就整包送前端，URL 曝露不增加新攻擊面（知道 ID 不代表能開試算表，Sheet 未公開分享）。列表的 `row.id` 是每次載入隨機生成的 uuid **不能用**；問卷名稱可變動又要編碼，也不用 |
| doGet 驗證 | **只做格式白名單、不查清單**——避免每次帶參數的頁面載入多花一次 `openById`；存在性/開放狀態由前端載完列表後比對。注入照抄邀請 token 的雙保險：regex 白名單 + `JSON.stringify` |
| 白名單 regex | `/^[A-Za-z0-9_-]{20,100}$/`（Drive 檔案 ID 格式，實際約 44 字元，範圍放寬防未來變動） |
| 與 `?token=` 並存 | invite 優先（沿用 onMounted 既有優先序：有邀請 token 就不載列表）；深連結為一次性旗標，受邀流程關閉補載列表時才會被消費 |
| 找不到 / 已下架 / viewDate 已過 | ElMessage 警告「找不到連結指定的問卷」+ 停在列表（getQList 只回 visible 的問卷，下架與過期在前端一律表現為「不在列表」） |
| writeAllowed = false | ElMessage 警告「問卷目前關閉中」+ 停在列表（列表本來就會顯示關閉狀態，與點按鈕 disabled 的行為一致） |

### 後端（src/Code.js）

1. `sheetParamValid_(id)`：`typeof id === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(id)`，
   比照 `inviteTokenValid_` 放在 doGet 注入的第一道閘門
2. `doGet`：`e.parameter.sheet` 通過白名單才注入
   `window.__SM_SHEET_REFER__ = JSON.stringify(...)`，不合法一律當作沒帶

### 前端（src/App.vue）

1. onMounted 讀 `window.__SM_SHEET_REFER__` 存進一次性變數（不進 reactive state）
2. `loadSheet()` 載完列表後消費：以 refer 比對列表——命中且 writeAllowed →
   `openSheet(match.id)` 直達登入畫面；命中但關閉中／未命中 → ElMessage 警告留在列表；
   無論結果都清掉旗標（一次性）

### 測試

- `tests/sheetParam.test.js`（沿用 jwt.test.js 的 `new Function` stub 模式）：
  合法 44 字元 ID 通過；太短／太長／含非法字元（含 `"};alert(1);//` 注入嘗試）／
  非字串／undefined 一律拒絕
- `npm run lint`（App.vue 模板有動）＋ `npm test` ＋ `npm run build`

### 端對端驗證（實機）

- `?sheet=<合法refer>` → 直達該問卷登入畫面，步驟條、後續填答流程正常
- 亂打 ID／已下架問卷的 refer → 警告提示 + 問卷列表
- writeAllowed=否 的問卷 → 「關閉中」提示 + 問卷列表
- `?token=` 邀請連結流程不受影響；`?token=` + `?sheet=` 同時帶 → 先走受邀簽名，關閉後回列表才消費深連結
- 管理者取得連結：清單分頁 B 欄（refer）串上 exec 網址（已寫進 struct.md）

---

## Phase 7：配色語意重整 + 全站 drawer 化（2026-07-10 設計定案）

**動機**：Phase「主題系統」上線後配色語意混亂——蜜桃橘同時當按鈕色和 alert 色、
頁面奶油米底被全螢幕彈窗遮住毫無作用、el-dialog 與 el-drawer 兩種彈窗語言並存。
本 Phase 重整為單一語意分層，並統一全站彈窗為 el-drawer。

### 配色語意分層（定案）

| 色 | 角色 |
|---|---|
| 深藍（primary）＋糖果漸層 | **結構**：所有 drawer header、el-steps 底線（維持現狀） |
| 棕系（蜜桃橘/奶油米/深棕） | **提示**：el-alert 專用底色＋深棕文字，不再當按鈕色 |
| 綠（success）、灰（info） | **按鈕操作**：綠=正向（匯出/下載）、灰=次要（查看/重發/換email） |
| 珊瑚紅（danger）＋糖果漸層 | **送出/危險**：維持現狀 |

**明確不動**：el-steps、`getTagPalette`（問卷列表 tag 五色循環）、FieldTimeline 三色點、
糖果漸層（header／danger 按鈕／steps 底線）、ElMessage toast。

### 工作項目

1. **頁面底色改白**：移除 `SURFACE_COLORS.page` 奶油米（body 反正被 drawer 遮住）；
   `_theme.scss` 的 `body { background-color }` 一併清掉
2. **el-alert 棕化**：
   - type=info / warning 的 alert：底色改棕系（奶油米底或蜜桃橘底擇一，實作時比對視覺），
     文字用更深 HUE 的深棕（現有 `#4a2b12`，或再深；WCAG AA ≥ 4.5:1 實測後寫回
     colors.config.js 的 contrast 欄位）
   - type=success / error 的 alert（儲存成功/失敗、scriptError）：**保留綠/紅語意色**，
     成功失敗的顏色直覺不犧牲
3. **warning 按鈕退場**：現有 `type="warning"` 的 el-button 逐顆改語意——
   次要操作（重發授權信、換 email、匯入暫存、邀請遠端簽名、簽名有問題重發）改 `type="info"`
   灰；改完後全站按鈕只剩 藍/綠/灰/紅 四色。`.el-button--warning` 的深棕字覆寫可留
   （防未來誤用）或移除
4. **JWT 倒數條**（JwtCountdownBar.vue）：
   - label「登入時間剩…」改**純白字、拿掉 text-shadow glow**、拿掉動態 labelColor 邏輯
   - 白字的前提：**軌道底色改深色**（石墨灰 `#5b5b5d` 系），填充色全用深色版——
     success 綠 `#008000`（白字 5.1:1 ✅）、warning 改深化棕 `#a05a20`（白字對比要實測，
     不足就再加深）、danger 紅 `#c0392b`（5.4:1 ✅）；蜜桃橘淺色填充廢除
   - fill 的 pulse 透明度動畫、手機縮細條行為維持
5. **全站 el-dialog → el-drawer（兩級制）**：
   - **主流程 → `direction="btt"` `size="100%"`**（同 TempTransferDrawers 模式）：
     sheetsDialog（問卷列表）、loginDialog（登入）、columnDialog（填寫）、
     signatureDialog（簽名）、InviteeSignDialog（受邀簽名）
   - **輔助面板 → `direction="ttb"` `size="60%"` 不滿頁**（同 confirmDialog「你確定資料
     無誤」模式）：StatDialog、LatestDialog
   - 遷移注意：`fullscreen` prop 與 `.fullscreen` reactive 欄位移除；`show-close` 對應
     drawer 的同名 prop；header 樣式 `_theme.scss` 已同時涵蓋 drawer 不用改
   - **⚠️ signatureDialog 是深坑**：簽名板 canvas 的初始化時機（iPadOS 13 修過的 DOM
     時機問題）與 dialog 開啟綁定，換成 drawer 後 `nextTick`/`initSignaturePads` 的時序
     要實機重驗（含 iPad）；FieldTimeline / JwtCountdownBar 的 fixed 定位與 z-index
     （5000）在 drawer 疊層下要重確認
6. **ElMessageBox 5 處 → drawer 化**：新建 `src/components/ConfirmDrawer.vue`（單例掛
   App.vue）＋ `src/composables/useConfirmDrawer.js`，**Promise API 模擬 ElMessageBox
   介面**（`confirm(message, title, options)` / `prompt(...)`，取消時 reject）——
   useDraft / useInvites 裡的 `await ElMessageBox.confirm(...)` 幾乎原樣換 import：
   - `useDraft.js` checkOnlineDraft：載入雲端暫存確認
   - `useInvites.js` ×2：force 重發已簽名格、撤回撞簽完競態（二段確認）
   - `App.vue` ×2（prompt 型，要支援 input + `inputPattern` email 驗證）：
     inviteSlot 輸入受邀 email、changeSlotEmail 輸入新 email
   - drawer 規格：`ttb` 不滿頁（約 40%），confirm/cancel 按鈕列，型式同輔助面板

### 驗證

- `npm run lint`（模板大改，`vue/no-undef-properties` 必跑）＋ `npm test` ＋ `npm run build`
- 人工驗收：完整填答流程（列表→登入→填寫→簽名→送出確認→成功）全程無 el-dialog；
  邀請流程的 prompt/二段確認走新 ConfirmDrawer；JWT 條三態（>50%／警告／5 分鐘內）白字
  可讀；alert 四型配色；**iPad 實機簽名板**
- 所有新配色組合的 WCAG 對比度實測寫回 colors.config.js

---

## Phase 8：8-bit Loading Game（2026-07-10 設計定案，demo 已驗證）

**動機**：RPC 等待期間 user 不能看著空白畫面。用老式捲軸遊戲當 loading 畫面：
兩個林口高中制服小人在 8-bit 校園裡跑步跨欄，藏 Chrome 小恐龍式的操控彩蛋。

**已驗證的 demo**：`loading-game-demo.html`（repo 根目錄，純單檔零依賴）——使用者已玩過
定案，實作時 sprite 資料、背景段落、遊戲參數**直接從 demo 搬**，不要重新發明。
三張參考圖（maxresdefault.jpg／1711004607605902505.jpg／854112699.jpg）僅供對照，
不進 build；demo 檔整合完成後可刪。

### 技術基線（定案，不要改）

- **原生 canvas，禁用任何遊戲框架**（Phaser 等）——dist 是 vite-singlefile 單檔進 GAS，
  不能拉 CDN、不值得為 loading 動畫灌 1MB+ bundle
- 低解析度 buffer 240×80 繪製 → drawImage 放大 3 倍（720×240）→
  `imageSmoothingEnabled=false` + CSS `image-rendering: pixelated` 保像素感
- 響應式：卡片 `width: min(92vw, 560px)`、canvas `width:100%; aspect-ratio:3/1`，
  內部解析度不變，縮放交給 CSS；`touch-action: none` 防手勢捲動頁面
- 卡片浮在畫面腰部正中央（`left:50%; top:32%; translate(-50%,-50%)`），深色圓角卡＋
  「資料傳輸中…」動態點點；z-index 要壓過 el-drawer 疊層但低於 JwtCountdownBar（5000）

### 視覺規格（顏色一律對映 colors.config.js）

- 小人 12×15 側臉朝右、兩幀跑步：**男**（奶油米襯衫＋深藍領帶 primary＋石墨灰長褲 info）、
  **女**（鮑伯頭＋奶油米襯衫＋石墨灰百褶裙＋黑絲襪）；鞋 = alert 深棕 #4A2B12
- 校舍紅磚 = danger #C0392B（陰影 #8E2418）、橫帶 = 奶油米
- 遠景六段循環（總長 586px）：行政大樓（「林口高中」招牌＋門口大石）→ 樹帶 →
  教學樓（屋頂太陽能板）→ 籃球場（圍網＋籃架）→ 教學樓（圓形花圃）→ 短樹帶
- 視差四層：雲/校舍 0.35x、中景樹叢 0.8x、藍色 PU 跑道地面 1.6x

### 遊戲規格

- **隨機角色**：每次頁面載入 50/50 分配，user 的角色跑前（x=92）、電腦跑後（x=48）
- **障礙三種**：跨欄（白紅橫板，跳）45%、小黑狗（白鼻子，跳）30%、台灣藍鵲
  （黑頭紅嘴藍身長尾，飛頭部高度 GROUND_Y-17，**蹲**著鑽過）25%
- **彩蛋操控**（player）：WASD/方向鍵/空白鍵；觸控＝拖曳移動、上滑跳、下拉蹲
- **電腦 AI**：每個障礙生成時擲骰 18% 決定失誤；地面障礙每幀 15% 機率起跳、
  藍鵲提前趴下；閒時 0.2% 機率亂跳
- **判定**：地面障礙要 y<-6（跳起）、藍鵲要蹲下；成功 +1、失敗閃爍 20 幀**不罰分**
  （loading 不給挫折）
- **HUD 計分板**：右上角半透明黑板「你女 3　電腦男 2」；user 未操作前顯示「**？**」
  ——被電腦海放的分數就是發現彩蛋的鉤子，不寫操作說明

### 整合工作（新對話實作）

- [x] `src/components/LoadingGame.vue`：demo 的遊戲程式碼元件化；
      `v-if` 掛載/卸載時要正確啟停 requestAnimationFrame 與鍵盤監聽（防洩漏）
- [x] `src/composables/useLoadingGame.js`：單例狀態＋計數器式 `beginLoading(label)`
      回傳冪等收尾函數（多個 RPC 重疊等待時不閃爍，有單元測試）；label 顯示在
      「資料傳輸中」位置（如「確認身分中」）
- [x] **遊戲狀態跨顯示保留**（module 層持有）：分數與角色分配在同一次頁面 session 內延續，
      斷斷續續的 loading 拼起來像同一場比賽（卸載時分數寫回 module）
- [x] 掛載等待點（2026-07-10 迭代 2 定案五個、迭代 3 追加 sendInvite 與
      compareSheets 成**七個**）：初始 `getQList`、登入 `readRecord`（loginStatus）、
      送出 `writeRecord`（uploadStatus）、檔案上傳 `saveFile`（FileUploadDrawer；**2026-10-12 退役**：
      檔案欄改就地上傳、進度條在題目下方，不再叫遊戲卡，見 plan/issue.md「檔案欄就地上傳」）、
      進簽名 drawer 前 authMod 的 `refreshInvites`（submitChecking）、
      發送簽名邀請 `sendInvite`（useInvites，內含上雲暫存＋寄信兩支 RPC；
      已簽名格的二段確認 drawer 期間先收遊戲卡，確認後 force 重發再重開）、
      填答率統計 `compareSheets`（StatDialog，原「載入統計列表中」toast 移除）；
      ~~inviteeLogin~~ 迭代 2 移除
- [x] 原有的文字型 loading alert（「確認身分中」「上傳中」）保留與否實作時裁決——
      **裁決：全數保留並存**（alert 在 drawer 內、遊戲卡浮在上）
- [ ] 手機實測觸控手勢；確認遊戲卡不擋 JwtCountdownBar（待人工驗收）
- [ ] 完成後刪 demo 檔與參考圖——demo 以 `demoloading.html` 續存
      （原 `loading-game-demo.html`），迭代 2 已全部同步進 LoadingGame.vue，
      使用者確認實機 OK 後可刪 demo 與參考圖（library/science/teacharea/shoot/da3e8d9c）

### 迭代 2（2026-07-10 定案並已實作，demo 與 LoadingGame.vue 同步）

**視覺新增**：
- 兩棟教學樓改照 teacharea.jpg：紅瓦出簷屋頂＋柱廊開口＋白欄杆＋角樓紅字 C/D 棟、
  D 棟花圃加玻璃金字塔尖；新增圖書館（library.jpg：高塔＋紅字招牌＋門口雨遮）與
  隔壁科學館（science.jpg：弧形樓身＋柱廊＋石砌門面，頂樓補天文台圓頂＋觀測縫）；
  遠景循環六段 586px → 八段 830px

**加分物件**（隨機落地或飄在跳躍高度，誰先碰到誰拿走）：
- 書包（da3e8d9c...jpg：黑色後背包）與射擊隊外套（shoot.jpg：紅底白拉鍊）撿到會
  **穿在身上**（書包背在背側、外套把制服換紅）；競賽氣手槍（shoot.jpg）與
  天文望遠鏡（自繪，呼應天文台）純加分
- 電腦 AI：前方有空中物件時 10%/幀跳起來搶，落地物件跑過去自然吃掉

**血條式計分與遊戲結束**：
- 兩人各 100 分起跳；撞到跨欄/小黑狗/藍鵲扣隨機 10+x（x=0..9）、撿到加隨機 10+x；
  過欄不再 +1；有人歸零遊戲結束凍結，出記分板（贏家＋雙方分數＋
  「再玩一次？點畫面或按空白鍵」），任一操作重開（分數回 100、穿戴脫掉、角色分配不變）
- **事件看板**：「資料傳輸中」文字列兼即時看板，撞到（亮紅）/撿到（亮綠）訊息
  顯示約 1 秒後變回 loading 文案；訊息期間動態點點暫停

**App 整合行為（useLoadingGame 狀態機）**：
- RPC 全部結束後**強制凍結遊戲並給 2 秒看分數**（settling，記分板顯示
  「載入完成！分數保留，下次載入繼續」）再關卡片；結算中來新 RPC 則取消結算繼續玩
- 遊戲卡下方兩個 el-switch，**存 localStorage**：
  - 「載入完成也不結束遊戲」（預設關）：開啟時 loading 結束進加班模式（overtime），
    玩到自己按「關閉遊戲」鈕或把開關關掉
  - 「我不要再看到遊戲了」：遊戲卡換成極簡文字卡（label＋點點＋
    「重新顯示 loading 小遊戲」反悔連結），loading 結束直接關
- 比賽狀態（分數/穿戴/角色分配/是否操作過）存 module 層跨顯示延續；
  上一場已分出勝負則下次掛載自動開新一場

**迭代 3（2026-07-10~11）**：掛載點追加發送簽名邀請 `sendInvite` 與
填答率統計 `compareSheets`（見上方掛載等待點）；UI 文案「loading 完成/結束」
統一改口語「載入完成」；移除卡底「loading 期間陪你跑一段林口高中」提示列
（操控彩蛋維持不明示）

### 驗證

- lint/test/build 照舊（迭代 2 後 194 測試）；dist 體積增量實測約 16.7KB
  （迭代 1 約 9.4KB，功能翻倍後小幅超出原估 15KB，可接受）
- 人工：桌機鍵盤彩蛋、手機觸控彩蛋、loading 重疊（登入後立刻線上暫存詢問）不閃爍、
  兩個開關的記憶與反悔路徑、結算 2 秒與加班模式

---

## Phase 9：填問卷 drawer 按鈕收納 + JWT 倒數條 sticky 化（2026-07-10 設計定案）

**動機**：填問卷主 drawer（App.vue line 9-96）有 7 顆按鈕＋1 開關散在內容流頭尾——
暫存三顆（匯出/匯入/線上暫存，三種顏色）在頂部、送出/清除/下載在最底，中間隔著全部題目，
主次不分、填到一半想暫存要捲回頂部。另外 JwtCountdownBar 是全域
`position: fixed; top: 0; z-index: 5000`，會蓋住所有 el-drawer 的 header。

### 佈局定案

| 區域 | 內容 |
|---|---|
| 頂部 sticky 控制列 | JWT 倒數條＋「暫存 ▾」dropdown＋「下載上次結果」獨立鈕＋編輯/唯讀雙態按鈕 |
| el-drawer footer（固定底欄） | 送出修改（改 primary 藍）＋清除暫存（danger 紅）；viewOnly 換「檢視完畢」 |
| 內容流 | 只剩 el-steps、alerts、FieldTimeline、FormField，不再有按鈕 |

### 工作項目

1. **頂部 sticky 控制列**（新元件，建議 `src/components/FormToolbar.vue`）：
   - 放在填問卷 drawer body 內、el-steps 下方；`position: sticky; top: 0`。
     drawer body 是捲動容器，往下捲時控制列釘在 **drawer header 正下方**，天然不遮
     header，不需 fixed 與 z-index 5000（sticky 只需蓋過 FormField 的區域性 z-index）
   - **JWT 倒數條**嵌入控制列頂緣（元件改嵌入式，見第 3 項）
   - **「暫存 ▾」el-dropdown**：線上暫存（`draftEnabled` 才顯示項目、`!tempFound`
     disabled、`draftSaving` loading）、匯出暫存答案（`!tempFound` disabled）、
     匯入暫存答案（`!enableModify` 時 disabled 或匯入時自動開啟修改模式，實作時擇一）
   - **「下載上次結果」獨立按鈕**（`lastSubmit.length > 0` 才顯示）——語意與暫存不同
     （已送出結果 vs 未送出暫存），不收進 dropdown
   - **編輯/唯讀雙態按鈕**（`!viewOnly` 才顯示）：**不用 el-switch**——一顆按鈕按下去
     在兩種狀態間切換 `enableModify`，按鈕外觀直接反映當前狀態（例如唯讀態顯示
     「🔒 目前唯讀，點我修改問卷」、編輯態顯示「✏️ 修改中」，文案與 type 實作時定），
     避免使用者對開關費解
   - viewOnly 時控制列只剩 JWT 條＋（若有）下載鈕
2. **footer slot**（el-drawer 真 footer）：
   - **送出修改**：`type="primary"`（藍；現為 danger 紅，紅色改保留給破壞性動作）。
     按鈕文字固定「送出修改」，`checkData()` 不過時 disabled；現在塞在按鈕文字裡的長提示
     （「請確認必填欄位都已填…」）改為 footer 內按鈕上方/旁的一行 danger 小字
     （實作時定視覺）
   - **清除未送出的暫存答案**：`type="danger"`（紅，破壞性），`tempFound` 才顯示
   - viewOnly 時 footer 換成「檢視完畢」
3. **JwtCountdownBar sticky 化（全站一併處理）**：
   - `JwtCountdownBar.vue` 拿掉 `position: fixed` / `z-index: 5000`，改成可嵌入元件
     （width 100%，由外層容器給 sticky）；三態配色、pulse、點擊續約、手機縮細條行為全保留
   - App.vue 移除全域 fixed 實例（line 2-8）
   - 登入後會開啟的 btt 100% 主 drawer body 頂部各嵌一條 sticky JWT：
     columnDialog（併入控制列）、sheetsDialog、signatureDialog、TempTransferDrawers
     的匯出/匯入兩個 drawer；ttb 輔助面板（confirm/inviteCode/Stat/Latest/ConfirmDrawer）
     不放
   - InviteeSignDialog：確認受邀者 session 目前是否有餵 JwtCountdownBar，有的話同樣嵌 sticky
4. **移除項**（主 drawer 內容流）：三顆暫存按鈕的 el-row（line 42-73）、
   「我要修改問卷」el-switch（line 74，改為控制列雙態按鈕）、底部送出/清除/檢視完畢/下載
   四顆（line 87-94）——全部遷入控制列與 footer。
   FieldTimeline、alerts、el-steps、FormField、送出二次確認流程均不動。

### 驗證

- `npm run lint`（模板大改，`vue/no-undef-properties` 必跑）＋ `npm test` ＋ `npm run build`
- 人工：捲動時控制列釘在 header 下方、不遮 header；dropdown 三項功能與 disabled 條件照舊；
  JWT 三態＋警告態點擊續約在 sticky 位置可用；手機直式控制列不擠爆；
  viewOnly / enableModify / tempFound / draftEnabled 各組合的按鈕顯示正確；
  sheets/signature/TempTransfer drawer 的 JWT 條都在、不再遮 header

### 迭代 2（2026-07-10 驗收回饋）：sticky 條要升到全頁 y=0

驗收回饋：sticky 釘在 drawer header 正下方沒問題，但希望捲動時 JWT 條/控制列
一路升到**視窗最頂（y=0）**。sticky 出不了捲動容器（drawer body），所以改讓
header 本身變成會捲走的內容：

- 主流程 btt 100% drawer（columnDialog／sheetsDialog／signatureDialog／loginDialog／
  TempTransfer 匯出+匯入／InviteeSignDialog）一律 `:with-header="false"`（保留 `:title`
  供 aria），標題改渲染成 body 內第一行 `.drawer-flow-title`（_theme.scss：沿用
  `.el-drawer__header` 的糖果漸層視覺，負 margin 吃掉 body 上/左/右 padding 貼齊
  視窗頂端）。body 於是從 y=0 開始，標題跟內容一起捲走，`.drawer-sticky-top` 的
  top:0 就等於全頁 y=0。
- TempTransfer 兩個 drawer 原本靠 header 右上 ✕ 關閉，改在 `.drawer-flow-title`
  右端放 text 圓鈕 ✕（Close icon，白字）。
- loginDialog 沒有 JWT 條，但同流程的標題視覺/捲動行為保持一致，一併轉換。
- ttb 輔助面板（confirm/inviteCode/Stat/Latest/ConfirmDrawer/FileUpload/MultiSelect）
  維持原生 header 不動。

### 迭代 3（2026-07-11 驗收回饋）：sticky 條實際停在 y=20，不是 0

驗收回饋：捲動後 sticky 條頂端仍留一段空隙。headless Chromium 實測根因：
**瀏覽器把 sticky 的釘住範圍用捲動容器（`.el-drawer__body`）的 padding 內縮**——
body 有 20px padding-top，`top: 0` 的 sticky 條就永遠停在 y=20 釘不到頂
（負 margin 只影響排版位置，影響不了釘住範圍）。修法：

- 七個 `with-header=false` 的主流程 drawer 全部加 `body-class="drawer-flow-body"`，
  `_theme.scss` 對 `.el-drawer__body.drawer-flow-body` 把 **padding-top 歸零**
  （左右/下 padding 保留），sticky 釘住範圍上緣回到 body 頂 = 視窗 y=0。
- `.drawer-flow-title` 的負 margin 改成只吃左右（`margin: 0 -20px 16px`），
  上緣不再需要負 margin（body 已無 padding-top）。
- 驗證：以 playwright-core + 快取 Chromium 對 dist 實際 CSS + 相同 DOM 結構實測，
  修正前 stuck top = 20px、修正後 = 0px。
- 註：GAS /exec 頁面本身在 app iframe 上方有 Google 的防釣魚警告橫幅
  （父頁 `#warning-bar-table`，sandbox iframe 動不了），那一段不在我們的控制範圍。

---

## Phase 10：FieldTimeline 目前題目 indicator（2026-07-10 設計定案）

**動機**：FieldTimeline（右緣點線導航）只顯示各題填寫狀態，看不出「我現在捲到哪一題」。
加一個 current 指示：LoadingGame 的像素小學生**正面版縮小**當 indicator，
站在目前題目的點旁邊。

### 設計定案

- **角色**：沿用 `useLoadingGame.js` 的 `getGameSession().playerIsGirl`——跟 loading
  遊戲同一個角色（該值本來就是每次頁面 session 隨機抽的），整個 session「你」是同一個小人，
  不另寫隨機邏輯
- **正面 sprite，不搬側面圖**：遊戲是水平捲軸所以小人側臉朝右；timeline 是垂直的，
  indicator 改繪**正面朝向使用者**的新 sprite（同調色盤：髮/膚/奶油米制服/深藍領帶/
  石墨灰褲裙，女生鮑伯頭＋裙＋黑絲襪，維持男女可辨識）
- **尺寸更小**：緊湊正面 chibi，格數約 8 寬 × 10 列（實作時可微調），scale 2 顯示
  約 16×20px——**高度必須小於點距 22px**，站在點旁不壓到相鄰題目的點
- **極簡開關不連動**：「不要再看到遊戲」（hideGame）語意是 loading 時的遊戲，timeline
  小人是安靜的位置指示、不佔等待時間，極簡模式下照樣顯示
- **踏步動畫要加**：正面版的「跑步」= 原地踏步（兩幀手腳交替，~120ms 換幀），
  捲動進行中踏步、停止捲動（最後一次 scroll 事件後 ~150ms）回到立定幀

### 工作項目

1. **抽共用 sprite 模組 `src/utils/pixelSprites.js`**：
   - 從 `LoadingGame.vue` 搬出：人物調色盤 `PAL`（吃 colors.config.js，鍵 k/s/w/t/g/b/d）、
     側面 `BOY`、`GIRL`（12 寬 × 15 列、兩幀，LoadingGame 續用）、`drawSprite`
     （改成收 ctx 參數的純函數；`squashTop`/`override` 參數保留給 LoadingGame 用）
   - **新增正面兩幀 sprite**：`BOY_FRONT`、`GIRL_FRONT`（約 8×10，同 PAL 鍵，
     幀 1 立定、幀 2 踏步），給 FieldTimeline 用
   - `LoadingGame.vue` 改 import 這份；背景色（BRICK/CREAM 等）與其他道具 sprite 留在原地
   - demoloading.html 是一次性 demo，不動
2. **FieldTimeline.vue 加 indicator**：
   - 版面：容器加寬（軌道 24px 左側再加約 18px 小人欄，總寬 ~42px）；SVG 與小人 canvas
     包進同一個 `position: relative` 內層 div——timeline 自身可捲動（>70vh）時小人
     自然跟著捲
   - 小人：`<canvas>`（邏輯像素 = sprite 格數）CSS 放大 scale 2 約 16×20、
     `image-rendering: pixelated`，絕對定位、`top` 對齊目前題目的點（垂直置中對點）、
     CSS `transition: top .2s` 平滑滑動
   - 畫布重繪只在換幀/初始時發生（幾十個像素，成本可忽略）
3. **「目前題目」判定（FieldTimeline 自理，App.vue 不加 props）**：
   - scroll 不冒泡，onMounted 掛 **window 捕獲階段** listener（rAF 節流）收所有捲動
     容器的事件——不依賴 `.el-drawer__body` 內部結構；timeline 自身的跟隨捲動
     （event.target === 自己）濾掉；`onBeforeUnmount` 拆
   - 每次捲動對所有 `formfield-<tid>` 錨點 `getBoundingClientRect()`，取中心最接近
     視窗中線者為 current；初始（未捲動）也算一次
   - 點擊圓點的 `goTo` 平滑捲動會連續觸發 scroll → 小人一路跑過去，天然動畫，不需特判
4. **timeline 自捲動跟隨**：current 點超出 `.field-timeline` 可視範圍（max-height 70vh）
   時，把容器 scrollTop 捲到讓 current 點可見（`scrollIntoView` 或手算，實作時定）

### 邊界與提醒

- `prefers-reduced-motion: reduce` 時關跑步換幀與 top transition（直接跳位）
- FieldTimeline 本來就 `v-if="!viewOnly"` 且題數 >1 才渲染，條件不變；
  InviteeSignDialog 沒有用 FieldTimeline，不涉及
- 手機寬度：容器總寬約 42px、fixed 貼右緣，實測直式手機下不壓到 FormField 內容再定
  （必要時手機縮小 sprite 至 scale 1 或收窄間距）

### 驗證

- `npm run lint` + `npm test` + `npm run build`；pixelSprites 抽出後 LoadingGame
  現有測試（tests/loadingGame.test.js）須過
- 人工：捲動時小人跟著移動並原地踏步（兩幀動畫）、停止立定；點 timeline 圓點小人
  滑到該題；小人高度不壓到相鄰題目的點；
  題目多到 timeline 內捲時小人與捲動跟隨正常；hideGame 開啟時小人仍在；
  loading 遊戲抽到女生時 timeline 也是女生

---

## Phase 11：受邀簽名者 Email OTP 二段驗證（2026-07-10 設計定案，即 C 案）

> **✅ 已於 2026-07-10 實作完成（未部署）**：後端 `resolveActiveInvite_` 抽取、
> `requestInviteOtp` 新 RPC、`inviteeLogin(token, otp)` 二段化、`_invites` 擴充 L–N
> 三欄（含 11 欄舊列向下相容）、邀請信/OTP 信文案、兩步 UI、
> App.vue 名詞統一。lint／211 測試／build 全綠（invites.test.js +8、inviteRpc.test.js +9，
> 含同 OTP 二次使用、連錯 5 次作廢、重發後舊 OTP 失效、cooldown、配額 0 等攻防劇本）。
> 與計畫的差異：1) 「`history.replaceState` 洗網址」改用 **`google.script.history.replace`**
> ——GAS 沙盒 iframe（googleusercontent.com）是跨網域，原生 history API 改不了上層
> script.google.com 的網址列，GAS 專用 API 才行 2) OTP 生成用 `Utilities.getUuid()` 前
> 12 位 hex 轉十進位取 6 位（模數偏差對 16^12 可忽略）3) cooldown 不加欄位，以
> `otpExpireAt - TTL` 反推寄出時間 4) `requestInviteOtp` 對 signed 邀請也放行
> （受邀者回來查看自己的簽名，與 inviteeLogin 現行行為一致）5) cooldown 回應附
> maskedEmail（reload 後 UI 仍能顯示「已寄到 xxx」）6) 兩步 UI 不在 InviteeSignDialog
> 而在首屏「我有簽名邀請碼」drawer 內完成（確認邀請碼 → 同 drawer 出現 OTP 輸入框），
> OTP 通過才開 InviteeSignDialog（`open(inviteeLogin 回傳值)`，開啟時內容已就緒）；
> `?token=` 直連改為自動填碼開同一個 drawer（2026-07-10 與使用者確認的 UX 修正）
> 7) OTP 輸入框用自 scoringSystem-cf 移植的 PinCodeInput（一格一碼、輸入順序數字
> popIn 動畫、手機 RWD），6 碼 3-3 分組、填滿自動送出、驗證失敗清空聚焦重試；
> 移植時修掉原版 @complete 永不觸發的 bug、numeric 模式只收數字、配色改吃
> Element Plus 主題變數。
> 待辦：實機驗證（見下方端對端驗證清單）後再部署。

### 動機與威脅模型

- 現行 `inviteeLogin(token)`（Code.js:725）token 一對上就回**整份 read-only 問卷
  （含填寫者個資）＋可簽名的 session JWT**，沒有任何身分挑戰
- 64-hex 邀請 token 品質沒問題（256 bits 猜不到），但 token 會**脫離 email 上下文外流**：
  `?token=` 掛在 GET URL 上會進瀏覽器歷史（學校/家庭共用電腦）、驗證碼被截圖、貼錯聊天室
- C 案（email OTP）證明的是「**現在**持有邀請列上登記的信箱」：裸 token 外流、
  甚至整封邀請信被轉寄，撿到的人收不到 OTP 就進不來
- 前提已成立：學校網域 `app.lksh.ntpc.edu.tw` 的 SPF/DKIM/DMARC 三筆 DNS 記錄
  已於 2026-07-10 確認上線，OTP 信投遞可靠性有保障
- 名詞澄清：這是 **email OTP**（寄送式一次性碼），不是 RFC 6238 的 TOTP
  （沒有共享秘鑰與時間演算），對外文案一律稱「一次性驗證碼」

### 名詞統一（信件與 UI 文案都要改）

- **邀請碼** = 64-hex token（邀請信裡那串；現行信件文案把它叫「驗證碼」，要改掉）
- **一次性驗證碼（OTP）** = 6 位數字，登入當下即時寄到邀請列登記信箱，10 分鐘有效

### 流程（定案）

1. 受邀者貼邀請碼（首屏「我有簽名的驗證碼」入口，或 `?token=` 直連）
2. 前端呼叫**新 RPC `requestInviteOtp(inviteToken)`**：
   - 前段檢查同 `inviteeLogin` 現行邏輯（token 格式白名單 → 查列 → 表單未過期未關閉
     → 邀請未過期），這段抽成共用私有函數 `resolveActiveInvite_(token)` 兩支 RPC 共用
   - 節流：同列 60 秒內不重寄，回 `{ success:false, cooldownSeconds }`
   - `MailApp.getRemainingDailyQuota() <= 0` 回明確訊息（「今日郵件額度用盡，請稍後再試
     或聯絡填寫者」）——這是可操作的錯誤，不隱藏
   - 產 6 位數 OTP（`Utilities.getUuid()` 取數字或自組亂數，不足 6 位補零）、效期 10 分鐘
   - **只存 hash**：`otpHash = SHA-256(otp + inviteToken)`（inviteToken 當 salt），
     連同 `otpExpireAt`、`otpAttempts=0` 寫回列上新欄位（ScriptLock 內）
   - 寄信到**邀請列上登記的 email**（RPC 不收 email 參數，絕不信前端）
   - 回 `{ success:true, maskedEmail }`（沿用 `maskString`）；token 不合法一律回 `false`
     不透露原因（同 `inviteeLogin` 慣例）
3. **`inviteeLogin(inviteToken, otp)` 增加第二參數**：
   - OTP 格式白名單 `/^\d{6}$/`；ScriptLock 內重讀列、比對 hash、檢查未過期、
     `otpAttempts < 5`
   - 比對失敗：`otpAttempts+1` 寫回，回 `{ otpFailed:true, message }`（與邀請無效的
     `false` 區分——requestInviteOtp 成功已揭露 token 有效，這裡區分不增加洩漏）；
     達 5 次即清空 OTP 欄（作廢，需重寄）
   - 比對成功：**立即清空 OTP 三欄（單次使用）**，其餘流程與回傳完全同現行
     （問卷 headers + session JWT + alreadySigned/myImage）
   - OTP 通過前不回傳任何問卷內容（結構上天然成立：挑戰與回傳在同一支 RPC）

### `_invites` 分頁 schema 擴充

- 現有 A–K 11 欄，**新增 L–N 3 欄**：`otpHash`、`otpExpireAt(ms)`、`otpAttempts`
- `inviteRowOf_` / `parseInviteRow_` 改 14 欄；**向下相容**：既有 11 欄舊列讀到
  undefined/空字串一律視為「無有效 OTP」，不做資料搬遷（讀寫時容錯即可）
- 重發（force 含）/換 email /撤回時 OTP 三欄一併清空（token 換掉 OTP 本來就對不上，
  但明確清乾淨，避免殘留）
- 所有 OTP 寫入（request 產碼、login 的 attempts+1 與作廢）都在 ScriptLock 內，
  與 submitInviteSignature/revokeInvite 同鎖，防暴力嘗試的並發繞過

### 寄信文案

- OTP 信：主旨 `systemTitle + "一次性驗證碼"`；內文純文字、**無任何網址**、
  6 位數碼、註明 10 分鐘內有效、「若非您本人操作請忽略本信」；沿用 replyEmail
- 邀請信（sendInvite）文案同步更新：64-hex 改稱「邀請碼」，並說明
  「進入網站貼上邀請碼後，系統會再寄一組 6 位數驗證碼到這個信箱，輸入後即可簽名」

### 前端

- `InviteeSignDialog.open(inviteToken)` 改**兩步**：
  1. 先打 `requestInviteOtp` → 顯示「驗證碼已寄到 {maskedEmail}」＋6 位數輸入框
     （`el-input` 大字距）＋「重寄驗證碼」按鈕（前端也做 60 秒倒數，後端節流兜底）
  2. 輸入 6 位數 → `inviteeLogin(token, otp)` → 成功進入現行 read-only 問卷＋簽名板；
     `otpFailed` 顯示可重試文案（含剩餘次數不透露，統一「驗證碼錯誤或已逾時，
     請重新輸入或按重寄」）
- `?token=` 直連：開 dialog 即自動觸發一次 `requestInviteOtp`（reload 濫發由後端
  60 秒節流擋）
- **`history.replaceState` 洗掉網址列的 `?token=`**：dialog 一開就洗，不論後續成敗，
  讓裸 token 不進瀏覽器歷史（這是當時討論「不管選哪案都該做」的便宜加固）
- 首屏貼碼入口與各處文案：「驗證碼」→「邀請碼」，並預告會再收一封驗證碼信
- session 逾時文案改為對應新流程：「請重新貼上邀請碼，系統會再寄一組驗證碼」

### renewToken（不變）

- 受邀者 session 內點倒數條續約**不需重跑 OTP**（後端本來就會重讀邀請列裁決）；
  session 過期後重進才需要完整 token→OTP 流程

### 配額影響

- 每次受邀者登入多耗 1 封 MailApp 信（Workspace 帳號 1500 封/日，夠用）；
  requestInviteOtp 與 sendInvite 共用每日額度，都檢查 `getRemainingDailyQuota()`

### 測試（tests/inviteRpc.test.js 擴充）

- requestInviteOtp：合法 token → 寄信一封＋列上寫入 hash/expire/attempts；
  60 秒內重打 → 不寄信、回 cooldownSeconds；過期/撤回邀請 → false 且不寄信；
  配額 0 → 明確訊息不寄信
- inviteeLogin：正確 OTP → 通過且 OTP 欄清空（**同一 OTP 第二次用失敗**）；
  錯誤 OTP → attempts+1、回 otpFailed；連錯 5 次 → OTP 作廢；逾期 OTP → 拒絕；
  列上無 OTP 直接猜 6 位數 → 拒絕；重發換 token 後舊 OTP 失效
- parseInviteRow_ 向下相容：11 欄舊列 parse 不炸、視為無 OTP
- 現有 186 個測試全過（sendInvite 文案改動會影響既有斷言，同步更新）

### 端對端驗證（實機）

- 貼邀請碼 → 收到 OTP 信（檢查原始郵件 SPF/DKIM/DMARC 三 PASS）→ 輸入 → 進入簽名
- 重寄按鈕 cooldown；`?token=` 直連自動寄碼；網址列 token 被 replaceState 洗掉
- outlook.com 收件者實測 OTP 信投遞（去網址化＋網域認證後的驗證機會）
- 填寫者在受邀者輸入 OTP 期間撤回/重發 → 受邀者 inviteeLogin 被拒（競態走現行防線）

---

## Phase 12：問卷生命週期時間軸（2026-07-10 設計定案）

### 動機

現有「問卷即將在 XXXX 秒後過期，屆時將無法送出！」的 el-alert（App.vue 兩處，
`expired <= 10*60` 才浮現）只在最後 10 分鐘出現、只有文字，平時使用者對「這份問卷
還能填多久」毫無感知。改用 register-dashboard 的「報到計時器」時間軸呈現：
起點—終點軌道、進度填色、進行中顯示當前時間參考線＋距結束倒數，常駐顯示。

### 設計定案（AskUserQuestion 三決策，2026-07-10）

1. **警示行為**：剩餘 <10 分鐘整條時間軸轉 warning/danger 配色、倒數文字強調，
   不另外彈 alert；已逾期轉灰/紅並顯示「已經無法填寫」。
2. **受邀簽名者畫面也放**：同元件重用，起點=邀請發出（`invite.createdAt`）、
   終點=邀請到期（`invite.expireAt`）。
3. **createdAt 來源**：`getQList_` 逐表 `DriveApp.getFileById(refer).getDateCreated()`
   ＋ CacheService 快取（上限 21600 秒；建立時間永不變，過期重讀無正確性問題）。
   **實作時勘誤（2026-07-10 實機抓到）**：Drive ID 是 **B 欄 `refer`**（問卷結構表，
   getHeaders/publicHeader/readRecord 全用它 openById）；N 欄 `sheetID` 只是問卷
   識別字串（前端 localStorage 暫存 key，實務上是「204」這種編號），拿去
   getFileById 會直接炸——首版誤用 N 欄，已修正並有回歸測試。

### 起訖語意

| 畫面 | 起點 | 終點 | 起/終點標籤 |
|------|------|------|------|
| 登入 drawer | 問卷結構表（B 欄 `refer`）建立時間 | `dueDate` | 問卷建立／問卷結束 |
| 填寫 drawer | 同上 | 同上 | 問卷建立／問卷結束 |
| InviteeSignDialog | `invite.createdAt` | `invite.expireAt` | 邀請發出／邀請到期 |

注意：重發邀請沿用原 `createdAt`（Code.js:649），起點不會因重發跳動——正確語意。

### 後端（src/Code.js）

- [ ] 新增私有函數 `sheetCreatedAt_(referSSID)`：先查
      `CacheService.getScriptCache()`（key = `"createdAt_" + referSSID`），miss 才
      `DriveApp.getFileById(referSSID).getDateCreated().getTime()` 並
      `put(key, String(ms), 21600)`；整段 try/catch，失敗回 `0`（前端退化隱藏時間軸，
      不能讓一張表壞掉拖垮整個 getQList）
- [ ] `getQList_` 的每個 sheet 物件加 `createdAt: sheetCreatedAt_(visible[i].refer)`
      （只對 visible 清單做，減少 Drive 呼叫；**是 B 欄 refer，不是 N 欄 sheetID**）
- [ ] `inviteeLogin` 的 result 加 `inviteCreatedAt: invite.createdAt`
      （expireAt 已有，起點補上即可）
- [ ] 權限：DriveApp 既有大量使用，manifest 無 explicit oauthScopes，無新授權

### 前端

**呈現定案（2026-07-10 二次討論）**：橫向比例軌道＋像素小人沿軌走，
放在「問卷狀態 el-steps」正下方；視覺語言挪用 FieldTimeline 的點線系統
（灰=未到/綠=進行/紅=逾期），register-dashboard 只搬 state/percent 邏輯、不搬樣式。

```
問卷狀態 el-steps
─────────────────────
              🚶（側面走路 sprite，依時間比例定位）
 ●━━━━━━━━━┫┈┈┈┈┈○
 問卷建立         │        問卷結束
 07/01 09:00  當前 14:32   07/15 17:00
              距結束 5天3時
```

- [ ] 新元件 `src/components/LifecycleTimeline.vue`（避免與 FieldTimeline 題目導航
      混淆）：
      - props：`startAt`/`endAt`（ms）、`startLabel`/`endLabel`、`endedText`
        （逾期中央文字，問卷用「已經無法填寫」、邀請用「邀請已過期」）
      - 結構：橫向軌道（起/終圓點＋已過時段 fill）＋小人標記當前位置＋小人下方
        「當前時間＋距結束倒數」標籤＋軌道兩端起訖標籤（`dateConverter` 格式）
      - **小人**：`pixelSprites.js` 的側面走路款 BOY/GIRL（12×15 邏輯像素兩幀，
        即 demoloading/LoadingGame 同一組素材，零新繪；遊戲 SCALE=3 畫 36×45，
        這裡縮成 scale 2 畫 24×30；FieldTimeline 垂直導航才用正面款），
        角色沿用 `getGameSession().playerIsGirl`（遊戲/FieldTimeline/這裡同一個「你」）；
        active 態兩幀慢速踏步（時間一直在走）、pending/ended 立定，
        `prefers-reduced-motion` 關動畫（同 FieldTimeline 慣例）；
        `left` 依 percent 定位加 transition 平滑移動
      - 三態 pending/active/ended ＋ **warning 態**（active 且剩 <10 分鐘）：
        軌道與倒數文字轉 warning→danger 配色、倒數加粗
      - 元件自持 1 秒 setInterval tick（onUnmounted 清除）；起訖缺值或 `endAt<=startAt`
        （含 createdAt=0、dueDate=0「不開放」）時整個不渲染（`v-if` 在元件內判）
      - 配色吃 Element Plus 主題變數／`colors.config.js`（同 PinCodeInput 慣例）；
        放內容流跟著捲動、不 sticky（sticky 位留給 JWT 條/FormToolbar）；
        手機直式軌道吃滿寬、起訖標籤縮字級
- [ ] 純函數下沉 `src/utils/timeline.js`：`timelineState(now, startAt, endAt)`
      （回 pending/active/warning/ended）、`timelinePercent(now, startAt, endAt)`
      （0–100 clamp）——供單元測試
- [ ] App.vue：
      - 移除兩處過期 el-alert（登入區 ~263、填寫 drawer ~30）；`expired` computed
        及送出封鎖邏輯保留不動
      - 登入 drawer：問卷狀態 el-steps（~246）正下方渲染
        `<LifecycleTimeline :start-at="sheet.createdAt" :end-at="sheet.dueDate" …>`
      - 填寫 drawer：問卷狀態 el-steps（~9）正下方放同一元件（同一張表的起訖）
- [ ] InviteeSignDialog.vue：`open()` 收到的 payload 取 `inviteCreatedAt`/`expireAt`
      渲染時間軸（該 drawer 無 el-steps，放 read-only 內容頂部），
      標籤「邀請發出／邀請到期」、endedText「邀請已過期」

### 測試

- [ ] `tests/timeline.test.js`：state 四態邊界（now<start、start<=now<end-10min、
      剩 <10 分、now>=end）、percent clamp（0/100/負 span）、缺值退化
- [ ] Code.js 測試（既有 stub 全域模式）：`sheetCreatedAt_` cache hit 不打 Drive、
      miss 寫入 cache、Drive 拋錯回 0；`getQList_` 物件含 createdAt
- [ ] `npm run lint`（模板綁定完整性）／`npm test`／`npm run build`

### 端對端驗證（實機）

- 登入/填寫 drawer 的 el-steps 下方時間軸顯示、小人位置與比例相符、
  active 態慢速踏步、起訖時間正確（Asia/Taipei）
- 小人角色與 loading 遊戲/FieldTimeline 同一個（playerIsGirl 一致）
- 用測試表把 dueDate 調到 10 分鐘內 → warning 配色；調到過去 → 「已經無法填寫」
  ＋小人立定
- 受邀者畫面：邀請發出/到期時間軸；重發後起點不變、終點更新
- dueDate=0 的表：時間軸不出現、無 console 錯誤
- 手機直式：軌道滿寬、起訖標籤與小人標籤不重疊

---

## Phase 13：進度指示物收斂——el-steps 退役 + LifecycleTimeline 安靜化（2026-07-10 設計定案）

### 動機

填寫 drawer 同屏已有四種進度指示物：el-steps（流程軸）、LifecycleTimeline（問卷時間軸）、
JwtCountdownBar（登入時效軸）、FieldTimeline（題目軸）。討論結論：設計語言統一是
「同一種資訊用同一種形式」，不是「所有資訊都套 timeline 形式」；只在轉場瞬間有用的
資訊不該常駐。UI 已比原始版本複雜很多，用不到的元素退役。

### 設計定案（2026-07-10 討論定案，放棄先前的 FlowTimeline 提案）

1. **el-steps 全數移除（四處：登入/填寫/簽名/送出確認 drawer），useSteps.js 退役**。
   - 「我在哪」由 `.drawer-flow-title` 承載（每個全螢幕 drawer 本身就是一個步驟）。
   - error 態不損失：步驟標紅的當下同畫面必有 ErrorAlert 講具體錯誤。
   - 唯一真價值「預告後面要簽名」搬到填寫 drawer footer 主按鈕文案：
     需簽名（`allSignNames.length > 0`）時顯示「完成填寫，前往簽名」、否則維持「送出修改」。
2. **FieldTimeline／JwtCountdownBar 保留**——前者全程有用且可互動（主角），後者可操作續約。
3. **LifecycleTimeline 降級為「安靜直到要緊」**：新增 `quiet` prop（預設 false）。
   - `quiet=true` 時只在 `warning`（剩 <10 分鐘）或 `ended` 態才渲染——回歸它所取代的
     「問卷即將過期」el-alert 的警示語意。
   - 登入 drawer 維持常駐（quiet 不設）：那是「要不要開始填」的決策點，截止資訊在此最有價值。
   - 填寫 drawer 與 InviteeSignDialog 傳 `quiet`。

### 前端

- [ ] App.vue：
  - 移除四處 `<el-steps>` 區塊（填寫 ~9、簽名 ~147、登入 ~246、送出確認 ~349）
  - 移除 `useSteps` import 與解構，清掉所有 `changeStep`/`viewStep` 呼叫
    （openSheet 內 viewStep 分支只留 `viewOnly`/`enableModify` 副作用；
    各處只包 changeStep 的 `nextTick` 整段刪除；sendMod 的 nextTick 保留
    `uploadStatus.value = false`）
  - 填寫 drawer footer 主按鈕文案改 computed（見定案 1）
  - 填寫 drawer 的 LifecycleTimeline 加 `quiet`
- [ ] 刪除 `src/composables/useSteps.js`
- [ ] useSignatures.js：`initSignaturePads(onReady)` 的 onReady 參數退役
      （唯一用途就是切步驟條狀態；App.vue 與 InviteeSignDialog 改無參呼叫）
- [ ] LifecycleTimeline.vue：加 `quiet` prop，渲染條件改
      `valid && (!quiet || state === 'warning' || state === 'ended')`；
      原本 `watch(valid)` 補畫第一幀改 watch 整個可見條件（quiet 下 warning 轉入時
      canvas 才進 DOM）
- [ ] InviteeSignDialog.vue：LifecycleTimeline 加 `quiet`
- [ ] FormToolbar.vue：註解「放在 el-steps 下方」改掉

### 測試

- [ ] `npm run lint`（模板綁定完整性——移除 stepIndicator/availableSteps 後由
      `vue/no-undef-properties` 兜底）／`npm test`／`npm run build`
- [ ] tests/timeline.test.js 純函數不受影響（quiet 判斷在元件層，不新增純函數）

### 端對端驗證（實機）

- 四個 drawer 頂部無步驟條、版面無破損；填寫 drawer 頂部剩 title＋FormToolbar
- 有簽名格的表：footer 主按鈕顯示「完成填寫，前往簽名」；無簽名格顯示「送出修改」
- 填寫 drawer 平時無 LifecycleTimeline；用測試表把 dueDate 調到 10 分鐘內 →
  時間軸以 warning 態浮現；調到過去（檢視模式）→ ended 紅字
- 登入 drawer 時間軸照常常駐
- 受邀者畫面：邀請剩 >10 分鐘不顯示時間軸、<10 分鐘 warning 浮現

---

## Phase 14：問卷列表卡片化 + 流程預覽看板串（2026-07-10 設計定案）

### 動機

Phase 13 拔掉 el-steps 後，「這份問卷需要簽名」這個資訊失去了載體（footer 按鈕文案
只有進場後才看得到）。定案：把資訊放到**進場前的決策點**——問卷列表。挪用
scoringSystem-cf `ProjectCard.vue` 的「階段看板串」**機制**（開始標記→階段 chips→
結束標記、箭頭串接、標記帶日期），使用者選問卷時就知道「這份要簽名幾組、
什麼時候開始/截止」。

### 設計定案（AskUserQuestion，2026-07-10）

1. **不要指示物**：問卷不是多階段專案，沒有「當前階段」可停靠——不搬 LED 開車、
   不搬 matter.js 彈跳、不用像素小人。看板串是**純靜態**的流程預覽。
2. **整列卡片化**：sheetsDialog 的 el-table 退役，每份問卷一張卡
   （名稱＋tags／看板串／進入按鈕）。
3. 甘特模式、useInViewport、使用者偏好切換——都不搬。

### 資料面（零後端改動）

`getQList` 每份問卷已帶齊：`signatures`（Code.js:208；簽名格名稱陣列）、
`createdAt`（Phase 12）、`dueDate`/`viewDate`/`writeAllowed`。
注意 Code.js:227 對過期問卷把 signatures 清空——過期只能檢視不簽名，
chip 不顯示簽名剛好語意正確，不要「修」它。

### 卡片版面（骨架照抄 ProjectCard，2026-07-10 補充定案；右上角提醒 2026-07-11 退役）

```
問卷名稱（過長 ellipsis）
[tags]
[開始]──→[填寫]──→[簽名 ×2]──→[填寫結束]
07/01                            07/15 17:00   ← 結束日期依急迫度變色
                                     [填寫&檢視表單]
```

**右上角提醒退役、急迫度改由結束節點承載（2026-07-11 定案）**：原右上角兩行
「可填寫至／可檢視至」色點提醒全數移除（剩餘時間與看板串的結束節點語意重複、
手機版擠）。「還來得及嗎」改由看板串最後的**結束節點日期文字色**表達——方框本身
維持灰框（跟全條 tone 一致），只染方框下方那行日期（`.sc-node-sub`）：

| 情境 | 結束節點 label | 日期文字色（subTone） |
|------|------|----|
| 開放填寫中、離截止 >10 分（充裕） | 填寫結束 ＋ dueDate | 灰（base 次要色，不特別染） |
| 開放填寫中、剩 ≤10 分（warning） | 填寫結束 ＋ dueDate | 橘 `--sm-warning-on-light` |
| 已截止（ended） | 查看結束 ＋ **viewDate** | 磚紅 `--el-color-danger` |
| `writeAllowed=false` / `dueDate=0` | 填寫結束 ＋ dueDate 或「不開放」 | 灰 |

結束節點語意：填寫未截止顯示「填寫結束」＋dueDate；填寫已過（`now>=dueDate`）
不再顯示填寫結束，改「查看結束」＋viewDate（剩下的只有查看期）。
卡片不自跑 1 秒 tick（列表停留短，開卡當下的 now 算一次即可；
要即時感留給進場後的 LifecycleTimeline）。

### 看板串組成（依問卷設定動態）

```
[開始]──→[填寫]──→[簽名 ×2]──→[結束]
07/01                            07/15 17:00
```

- **開始標記**：「開始」＋下方小字日期（`createdAt`；=0 不顯示日期）
- **「填寫」chip**：開放填寫中顯示「填寫」；已截止但仍可檢視（`dueDate<=now<viewDate`）
  顯示「檢視」
- **「簽名 ×n」chip**：`signatures.length > 0` 才出現，n=簽名格數——簽名需求的資訊載體
- **結束標記**：填寫未截止「填寫結束」＋`dueDate`；已截止改「查看結束」＋`viewDate`；
  `dueDate=0` 顯示「不開放」。日期文字色依急迫度（灰/橘/磚紅，見上表），方框不變色
- 箭頭用 FontAwesome（`fa-chevron-right`），配色吃色表變數（灰＋磚紅：起訖框/箭頭石墨灰、
  中段填寫/簽名 chip 珊瑚紅）；已截止整條方框轉灰；`writeAllowed=false` 整條灰
- 無任何動畫

### 前端

- [ ] 純函數 `src/utils/sheetFlow.js`：`buildFlowChips(sheet, now)` 回
      `[{ type: 'start'|'chip'|'end', label, sub?, tone, subTone? }]`
      （結束節點 `subTone`：''=充裕灰、warning=剩<10分橘、danger=已截止磚紅）
      ——組成/文案/急迫度全在純函數，供單元測試；右上角 `sheetStatus` 已退役
- [ ] 新元件 `src/components/SheetCard.vue`：props `sheet`，emit `open`；
      頂列名稱（ellipsis）、tags（沿用 tagPalette）、中段看板串、底列進入按鈕
      （沿用現行邏輯：`writeAllowed` disabled、`viewCheck` 決定「檢視」/「填寫&檢視」文案）
- [ ] App.vue sheetsDialog：el-table 換 `v-for` SheetCard；
      「我有簽名邀請碼」按鈕與 footerText 保留原位
- [ ] RWD：直式手機看板串 `overflow-x: auto` + `nowrap`（照抄 ProjectCard 直屏處理）；
      卡片間距與 drawer 內容寬一致
- [ ] 登入 drawer 的常駐 LifecycleTimeline **保留**：`?sheet=` 深連結使用者跳過列表，
      那是他們唯一看得到起訖的地方

### 測試

- [ ] `tests/sheetFlow.test.js`：有/無簽名格、開放中/已截止可檢視/已截止不可檢視/
      `dueDate=0`/`writeAllowed=false`、`createdAt=0` 的 chips 組成
- [ ] `npm run lint`／`npm test`／`npm run build`

### 端對端驗證（實機）

- 有簽名格的問卷卡出現「簽名 ×n」chip，無簽名格不出現
- 過期問卷（後端清空 signatures）：無簽名 chip、「填寫」轉「檢視」、整條灰
- `dueDate=0`：結束標記「不開放」；`writeAllowed=false`：整條灰＋按鈕 disabled
- 手機直式：看板串橫向捲動不擠壓、卡片不破版
- tags 染色與原表格一致；「我有簽名邀請碼」入口還在

---

## Phase 15：「無資料」宣告——nullable 列新增 D 註記＋一鍵填答按鈕（2026-07-11 設計定案）

> **✅ 2026-07-11 實作完成（未部署）**：lint／259 測試全綠。與規格的差異與補充：
> 1. 後端跳過機制掛在既有的「不提供資料」哨兵判斷旁（writeRecord 原本就有
>    `N` 空值→內部哨兵的逃生門，`D` 分支獨立、哨兵「無資料」會原樣落地）；
>    盤點時發現該逃生門對所有欄位生效（既有竄改孔）與「後端沒有群組驗證」
>    兩件事，均記入 plan/issue.md。**同日追加定案**：「不提供資料」哨兵改為
>    原樣落地（N 欄位留空不再存空字串）、跳過判斷限縮到 nullable 欄位（竄改孔
>    關閉）、readRecord 回填時哨兵轉回空值（前端不認識這個字串）——詳見
>    issue.md「不提供資料」條目。
> 2. 群組「哨兵視同空值」只實作前端（後端本來就沒有群組檢查）。
> 3. 新增 `columnRules.noneDeclared()` 純函數（按鈕狀態與驗證短路共用）；
>    測試為 columnRules 6 案例＋tests/noneable.test.js（getHeaders 詞彙解析）。
> **待人工驗收**（端對端清單見下）＋部署；部署前不要在對照表單標 `D`。

### 動機

「無則填無」是實務問卷的固定慣例（家長二姓名/證號/手機/Email/關係、學生手機等），
現況是出題者把內建驗證器的正則抄一遍加 `|無`（如 `^(?:09\d{8}|無)$`）、設成必填，
填寫者親手打「無」，打錯字就觸發格式錯誤。這暴露的是**組合缺口**：內建格式
（M/I/E…）無法表達「必答、但『沒有』是合法答案」。

否決的替代方案（供日後引用）：
- **跳題邏輯**（無資料就跳過 X 欄）：要新 mini-grammar＋改 writeRecord 驗證＋
  出題者學新語法，違反凍結決策（plan/2026-summer.md）。
- **regex 嗅探**（偵測正則含「無資料」就出按鈕）：治標不治本，regex 重抄問題還在。
- **掛在既有 `N` 上**：`N`（可留白）與「宣告無資料」語意不同——真實問卷的家長二
  欄位是 `M`＋regex 而**不是** `N`，出題者要的是強迫表態；且 `N` 是既有資料在用的
  旗標，重新定義＝回溯改變現存問卷行為（電話三擇一群組會被哨兵值打穿）。

### 設計定案（2026-07-11 討論）

1. **第 8 列（nullable 列）詞彙擴充**：合法值 `''`／`N`／`D`／`ND`。
   解析從 `=== "N"` 改為 `/N/.test()`＋新增 `noneable: /D/.test()`——
   既有問卷格子都是單字母，行為零變化（比照 type 欄一格多字母的既有慣例，
   屬 2026-summer「向後相容加法」豁免）。
2. **`D` 語意**：「無資料」（固定哨兵字串）是這一欄的合法答案。與 `N` 正交：
   `N`＝可以留白（漏填也沒關係）；`D`＝不能留白混過，但可以明確宣告「沒有」。
   **`M`＋`D`＝必答、但『無資料』是合法答案**——家長二的真實語意，適用所有格式
   （M/I/E/T/X…），內建正則不用再抄一遍加 `|無`。
3. **驗證規則（前後端一致）**：`noneable` 欄位 `value === '無資料'` 時跳過格式檢查、
   通過必填檢查；**群組檢查（「不得全空」與 `:U` 不重複）中「無資料」一律視同空值**
   ——群組要的是至少一筆真資料，哨兵值不得打穿它。
4. **UI＝雙態按鈕，不用 el-switch**（既有規範：switch 對填表人費解）。
   未按：「這題我沒有資料」（plain）；按下：實心＋「已填『無資料』（點此改回手動輸入）」，
   同時輸入元件 disabled。`enableModify=false`（唯讀/過期檢視）不顯示按鈕。
5. **按鈕狀態是 value 的衍生顯示，不另存旗標**：`value === '無資料'` 即為按下狀態。
   草稿載回、本機暫存疊回、匯入匯出、跨裝置全部自動正確，零額外儲存。
6. **紀錄表寫入哨兵字串「無資料」**：下游明確區分「宣告沒有」與「留白／漏填」，
   匯出端語意自明，export.js 不用動。
7. **舊問卷零影響**：不標 `D` 一切如舊；`|無` 手打慣例繼續有效。要遷移就把欄位
   改標 `D`（可順手把正則裡的 `|無` 拿掉或保留皆可）。
8. **部署順序**：先部署新 Code.js 再開始在對照表單標 `D`——舊版 web app 讀到
   `ND` 會當作非 `N`（行為退化不炸），但正確語意需要新後端。

### 實作範圍

- `src/Code.js`：`getHeaders` 的 `must`/`nullable` 改 regex test、新增
  `noneable: /D/.test(referArr[7][i])`；`writeRecord` 驗證鏈：noneable 且值＝「無資料」
  → 跳過格式檢查；群組「不得全空」檢查把「無資料」視同空值。
- `src/utils/columnRules.js`：`validateColumn` 同步上述規則（noneable 短路＋
  群組檢查的哨兵視空）；`statusDetector` 不用改（非空即已回答）。
- `src/components/FormField.vue`：`v-if="column.noneable && enableModify"` 雙態按鈕，
  點擊 toggle `column.value` 於 `'無資料'`／`''`；按下時輸入元件 `:disabled`。
- 檢查器 `tools/export.js`：第 8 列合法詞彙更新為 `''`／`N`／`D`／`ND`（其他警告）；
  `C`/`O` 型欄位標 `D` 無意義 → 警告。
- 測試：`tests/columnRules.test.js` 加 noneable 案例（M+D 必填通過、D 值哨兵跳格式、
  群組全哨兵被擋、`N` 行為不變）；Code.js 端沿用 stub 載入模式測 `getHeaders` 解析
  （`''`/`N`/`D`/`ND`/怪值）。
- 改模板必跑 `npm run lint`（vue/no-undef-properties）。

### 端對端驗證（實機）

- `M`＋`D` 的手機欄（format M、content 空）：按「這題我沒有資料」→輸入框鎖定→
  送出通過→紀錄表該欄＝「無資料」
- 同欄不按按鈕留白送出→被必填擋下（表態強制有效）
- 按下→存草稿→重新登入載回：按鈕維持按下狀態、輸入框鎖定
- 群組欄位全部宣告「無資料」→被「不得全空」擋下
- 舊問卷（第 8 列只有 `N`）行為與改版前完全一致；檢查器對第 8 列填 `X` 出警告
- 過期問卷檢視模式不出現按鈕

---

## Phase 16：`_invites` 純 append 化（deleteRow + setValues 全除；2026-07-11 設計定案）

> **✅ 2026-07-11 實作完成（未部署）**：`_invites` 已改為純 append 快照日誌——新增
> `inviteCellKey_`/`latestInvites_`/`latestInviteForCell_`/`latestInviteForToken_`（superseded 舊碼判 null）；
> 六個寫入點（sendInvite/requestInviteOtp/inviteeLogin×2/submitInviteSignature/revokeInvite/writeRecord 消耗）
> 全改 `appendRow` 快照，`revokeInvite`／`writeRecord` 兩處 `deleteRow` 移除、改 append `revoked`/`consumed`
> 終態；狀態機補兩終態，reader 全走「每格最新列」，`listInvites` 隱藏終態格。全庫 `.deleteRow(` 歸零
> （暫存 `deleteDraft` 亦於同日改 `clearContent`）。測試 273 全綠（invites/inviteRpc 兩檔改 append 語意
> ＋新增 superseded/終態/consumed 覆蓋）、lint 淨、build OK。**待實機驗證後部署**。
>
> **同日修正（使用者指正）——快照一律忠實、零清空**：初版在終態/OTP 快照裡清空了
> fileID/otpHash 等欄位，違反 append 哲學。定案原則：**append 的每一筆都是「原狀態忠實快照＋只翻
> 這次事件改變的欄位」，絕不寫空值代表失效——失效一律由讀取端判斷**。具體：撤回/消耗快照保留
> fileID/email/OTP 全欄位；OTP 連錯滿 5 次的「作廢」不落地（讀取端 `attempts >= MAX` 即作廢）；
> 單次使用＝成功快照把 `otpExpireAt` 記為使用當下（效期終止事件，hash/attempts 留存）。
> 終態列無任何 reader 會取 fileID 讀檔（已逐一核對），稽核軌跡完整。

> **決策**：使用者定調——**全系統只支持「一律 append」，資料失效與否一律在程式端過濾＋判斷，
> 不刪列（`deleteRow`）也不就地覆寫（`setValues`）**。已同步寫進 CLAUDE.md「Sheets 寫入規範」。
> 本 Phase 把 `_invites` 從「一格一列、就地 upsert」翻成**純 append 快照日誌**。
> email 邀請碼有效期改 `inviteTtlMinutes`（ScriptProperties，分鐘）已於 2026-07-11 先行完成，不在本 Phase。
> 暫存的 `deleteDraft`（另一處 `deleteRow`）於暫存相關對話另行處理，不在本 Phase。

### 核心模型翻轉

- `_invites` 每列＝一筆完整 14 欄**快照**；發邀請、寄 OTP、OTP 錯誤累加、簽名、撤回、消耗——
  每個動作都 **`appendRow` 一筆新快照**，**永不 `setValues` 舊列、永不 `deleteRow`**。
- **快照忠實原則（零清空）**：新快照＝原狀態全欄照抄＋只翻這次事件改變的欄位（status/attempts/
  otpExpireAt/updatedAt…），**任何欄位都不准寫成空值來表示失效**——失效是讀取端的判斷結果，
  不是落地的資料狀態。
- 「當前狀態」＝程式端取**每格（`referSSID|primaryValue|signName`）最新一列**（append 保序，最大 rowIndex 即最新）
  再套 `inviteStatusFor_`（timestamp + status 欄）判定。失效（expired/superseded/終態）全在讀取端過濾。

### 新增讀取 helper（純函數，可單元測試）

- `latestInviteRows_(rows)`：掃全表、依 cellKey 分組取最新 → 回「每格最新快照」清單（reader 一律先過這關）。
  **注意跳過第 1 列表頭**（`INVITE_HEADER`，2026-07-11 已導入）：表頭 cellKey 是字面字串、對真實查詢惰性，
  但 `latestInviteRows_` 做分組時應顯式從第 2 列起（或濾掉首欄 === `INVITE_HEADER[0]` 的列），避免產生無用的假分組。
- `latestInviteForToken_(rows, token)`：找**最新一列的 token 等於此 token**的那格；若該 token 只出現在
  已被後續列取代的舊快照（重發後的舊碼）→ 回 null＝**superseded 失效**（correctness 重點，必測）。
- `inviteRowIndexByCell_` / `inviteRowIndexByToken_`（現回 index 供 setValues）→ 退役，改用上面兩個。

### 寫入點逐一改（全部 `appendRow`，全部在 ScriptLock 內「讀最新 → append」）

1. **sendInvite**（發／重發／換 email）：讀最新 → 組新快照（新 token、status `pending`、清 OTP 三欄、
   `createdAt` 沿用最早值）→ append。`signed` force 分支照舊 trash 舊簽名檔，但也改 append。
2. **requestInviteOtp**：讀最新 → 複製 + 填 `otpHash`/`otpExpireAt`/`otpAttempts=0` → append。
   60 秒節流仍由最新快照的 `otpExpireAt - INVITE_OTP_TTL_MS` 反推（邏輯不變）。
3. **inviteeLogin** OTP 比對：錯 → append `otpAttempts+1` 快照（hash 原樣保留；滿
   `INVITE_OTP_MAX_ATTEMPTS` 的「作廢」**不落地**，讀取端 `attempts >= MAX` 的判斷就是作廢本身）；
   對 → append「`otpExpireAt`＝使用當下」的事實快照（單次使用＝效期於使用那一刻終止，hash/attempts
   原樣保留供稽核）後回問卷內容 + session JWT。
4. **submitInviteSignature**：append `status='signed'` + `fileID` 快照。
5. **revokeInvite**：**移除 `deleteRow`** → append `status='revoked'` 快照（`force` 且原 `signed` 仍 trash 簽名檔）。
6. **writeRecord 消耗清列**：**移除 `deleteRow` 迴圈** → 對該使用者這份問卷每個 active 簽名格
   append `status='consumed'` 快照（簽名 fileID 已寫進紀錄列，不動）。

### 狀態機

- 新增終態 `revoked` / `consumed`；`inviteStatusFor_` 對兩者回終態；`inviteTransition_` 矩陣補這兩欄。
- 所有 reader（`resolveActiveInvite_`、`resolveSignatureSources_`、`listInvites`、`invitesForUser_`）
  一律先 `latestInviteRows_` 取每格最新，再把 `expired`／`revoked`／`consumed`／superseded 視為非活躍。

### 競態防線（維持）

- 仍用 `LockService.getScriptLock()` 包住「讀最新快照 → append」（TOCTOU 防線不變）。
  原本「在 Lock 內重讀邀請列」的競態測試改成「在 Lock 內重讀**最新快照**」語意。

### 成長與離線壓縮

- 純 append 成長比 tombstone 更快（OTP 每次重試／錯誤都各留一列），**為刻意取捨**（換零位移風險 + 完整稽核）。
- 量大後的壓縮另立工具進 `tools/`（不隨 clasp 部署），**且壓縮本身也不得線上 `deleteRow`**：
  由維運手動把「每格最新列」重建到新分頁 / 整批覆寫，離線執行。不在本 Phase。
  （**2026-07-11 更正**：壓縮函數不能放 `tools/`——`LockService`/`ScriptProperties` 都是
  per-project，tools/ 是問卷列表 container-bound 專案，拿的鎖擋不住 web app 寫入、也讀不到
  `draftSheetID`，改放 `src/Code.js`，見 Phase 18）

### 向下相容

- 既有列（11 欄 legacy／14 欄）照 `parseInviteRow_` 解析不變；現有表本就一格一列 →「每格最新」即該列 → 無縫。
  部署後新動作才開始 append，混雜無妨。

### 測試點

- 純函數：`latestInviteRows_`（多列取最新）、`latestInviteForToken_`（最新命中／superseded 回 null）、
  `inviteStatusFor_` 對 `revoked`/`consumed`。
- RPC（`tests/inviteRpc.test.js` 改寫）：每個寫入點斷言「`getLastRow()` 增加、舊列仍在」而非覆寫；
  revoke／consume 後最新列 status 正確且原 `pending` 列仍在；superseded 舊 token 被拒；
  OTP 錯誤累加跨快照；consume 後同格再 `requestInviteOtp`/`inviteeLogin` 被擋。全數維持 ScriptLock。

### 端對端驗證（實機）

- 發 → 重發：舊邀請碼失效（superseded）、新邀請碼可用。
- 撤回後該格可重發；`_invites` 留有 `revoked` 快照、原列未被刪。
- 受邀者簽名 → 填寫者送出 → `_invites` 出現 `consumed` 快照、原列仍在、紀錄表簽名正常內嵌。
- 連錯 OTP 5 次作廢，每次錯誤各留一列。

---

## Phase 17：線上暫存純 append 化——永遠抓最新版＋payload gzip 單格化（2026-07-11 設計定案）

> **決策**：比照 Phase 16「一律 append」原則翻新線上暫存；`saveDraft` 就地 `setValues` upsert 與
> `deleteDraft` 的 `clearContent`（2026-07-11 過渡版）全數退役。設計經三輪收斂到**最簡形**：
> 草稿失效只有一種——**存新版，舊版因非最新列自動失效（superseded）**。沒有消耗/刪除概念
> （中途討論過的終態快照、獨立 `_usedDrafts` 消耗帳表兩案均否決——資料表純資料＋永遠抓最新列即可）。
> 併答「payload 編碼能否不切多格」的探索：後端 gzip+base64 讓一般草稿穩進單格；
> **50,000 字/格是 Sheets 硬限制，任何編碼只能大幅降低切塊機率、無法保證單格**，保留切塊 fallback。

### 核心模型

- 草稿分頁（一份問卷一個分頁、分頁名 = referSSID，不變）是**純 append 資料日誌**：每次暫存
  `appendRow` 一筆快照，永不 `setValues`/`deleteRow`/`clearContent`；「當前草稿」＝該主鍵**最新一列**
  （append 保序，最大 rowIndex 即最新）。
- **`deleteDraft` RPC 整支退役**；前端 `useDraft.js` 的 `deleteDraftOnline` 與 `App.vue` 送出成功後的
  呼叫點一併移除。使用者可以一直暫存，系統永遠抓最後一個。
- **送出後提示照跳**（接受此代價，由使用者自選）：`checkOnlineDraft` 的 drawerConfirm 文案加註
  **「線上暫存不代表最終結果，正式結果以已送出的紀錄為準」**。

### 分頁結構

- 第 1 列人類可讀表頭＋凍結（比照 `INVITE_HEADER` 惰性 marker 模式）：
  `DRAFT_HEADER = ['primaryKey 主鍵', 'updatedAt 存檔(ms)', 'payload 草稿(gz:base64，超長切塊)']`
  表頭首欄是字面字串、永不等於真實主鍵 → 以主鍵查列的 reader 天然跳過，不需特判。
- 資料列：A 主鍵、B updatedAt（存檔當下 ms）、C 起 payload 切塊。

### payload 編碼（gzip+base64 單格化）

- `encodeDraftPayload_(str)`：`'gz:' + Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(str)).getBytes())`。
  JSON 壓縮通常 3~6 倍、base64 回胖 4/3，淨縮 2~4 倍——一般草稿（數 KB～數十 KB）穩進單格。
- `decodeDraftPayload_(str)`：`gz:` 前綴 → base64Decode → `Utilities.ungzip` → `getDataAsString()`；
  無前綴原樣回傳（`gz:` 是自描述版本記號，非舊資料相容）。
- 編碼後仍 >45,000 字退回既有 `chunkPayload_` 切塊（函數與 `DRAFT_CHUNK_SIZE` 保留），
  讀取端 C 起串接後 decode。
- 選 GAS 端而非前端 CompressionStream：前端零改動、且 iPad OS13（Safari 16.4 以下）不支援該 API。

### 後端改動（src/Code.js）

- **退役**：`deleteDraft`（整支 RPC）、`draftRowIndex_`（就地覆寫找列用，append 模型無此需求）。
- **新增純函數**（可 vitest）：`encodeDraftPayload_`、`decodeDraftPayload_`、
  `parseDraftRow_(row)`（→ {key, updatedAt, payload=C 起串接}）、
  `latestDraftRowForKey_(rows, key)`（同主鍵後列勝出＝superseded，無則 null；表頭列天然不匹配）。
- **`draftSheet_`**：新分頁建立時補 `DRAFT_HEADER` + `setFrozenRows(1)`（比照 `inviteSheet_`）。
- **`saveDraft`**：auth（`authByToken_` 安全邊界不變）→ encode → chunk → ScriptLock 內
  `appendRow([key, now].concat(chunks))`。回傳 `{success, updatedAt: now}` 介面不變。
- **`loadDraft` / `draftPayloadByKey_`**：讀全表 → `latestDraftRowForKey_` → 無列回 null；
  有則 C 起串接、decode，回 `{updatedAt, payload}`。介面不變 → `buildReadonlyHeaders_`
  （受邀者 read-only 疊草稿）零改動。

### 前端改動（唯二）

- `src/composables/useDraft.js`：移除 `deleteDraftOnline`；`checkOnlineDraft` 的 drawerConfirm 文案
  加「線上暫存不代表最終結果，正式結果以已送出的紀錄為準」。
- `src/App.vue`：移除送出成功後的 `deleteDraftOnline(...)` 呼叫點。

### 競態與鎖

- `saveDraft` 維持 `LockService.getScriptLock()`（建分頁競態＋與 Phase 16「寫入一律在鎖內」慣例一致）；
  純 append 無 TOCTOU 讀改寫。

### 成長取捨

- 每次手動暫存／`saveDraftForInvite` 都 append 完整 payload 快照（多版並存、永不清）——刻意取捨
  （同 Phase 16：換零位移風險）；量大後離線壓縮進 `tools/`（每主鍵留最新列重建分頁），不在本 Phase。
  （**2026-07-11 更正**：同 Phase 16 的更正，壓縮函數改放 `src/Code.js`，見 Phase 18）

### 向下相容

- **無**：尚未正式上線、無現存草稿需要保護。部署前手動刪除暫存試算表既有問卷分頁
  （舊 upsert 格式；**保留 `_invites`**），新格式＋表頭自動重建。

### 測試點（tests/draftChunks.test.js 改寫＋擴充）

- encode/decode roundtrip：Utilities stub 用 node:zlib `gzipSync`/`gunzipSync` + Buffer base64
  （GAS 的 gzip 即標準 gzip 格式）；含中文 payload；無前綴原樣回傳。
- 編碼後 >45,000 字 → 切塊 → 串接 decode roundtrip；空字串。
- `latestDraftRowForKey_`：多版後列勝出（superseded）；表頭列永不匹配真實主鍵；查無回 null。
- `parseDraftRow_`：變長 chunk 列。
- 既有 `chunkPayload_` 測試保留；`draftRowIndex_` 測試隨函數退役刪除。

### 端對端驗證（實機）

- 手動暫存 → 換裝置同身分登入 → 還原；暫存兩次 → 取最新版、分頁兩列都在（舊版 superseded）。
- 正式送出 → 草稿分頁不動 → 重新登入仍跳提示、文案含「不代表最終結果」提醒 → 選「不用」正常進入。
- 送出後再暫存 → 新版正常還原。
- 受邀者 `?token=` read-only：疊最新草稿正常（`buildReadonlyHeaders_` 路徑）。
- 超大草稿（>150KB 文字）→ 多格切塊 → 還原正確。
- 暫存分頁單格內容為 `gz:` 開頭、非明文個資（base64 非加密，不宣稱保密，僅暴露面下降）。

---

## Phase 18：暫存試算表定期重建＋備份 folder——離線壓縮具體化（2026-07-11 設計定案）

> **決策**：Phase 16/17「量大後離線壓縮」具體化。維運函數 `rebuildDraftSpreadsheet()` 建新暫存
> 試算表（草稿分頁留每主鍵最新列、`_invites` 留每格最新快照），舊表整份改名搬進管理者指定的
> 備份 folder（不可變備份、稽核軌跡零丟失、不違反「不線上刪列」），最後翻 ScriptProperties
> `draftSheetID` 原子換手——`draftSheet_`/`inviteSheet_` 每次呼叫都即時 `getProperty` 再 `openById`
> （`src/Code.js:326`/`:558`），換手後所有 RPC 自動吃新表，前端零改動。
>
> **函數必須放 `src/Code.js`，不能放 `tools/`**（推翻 Phase 16/17 原註記）：`LockService` 與
> `ScriptProperties` 都是 per-project，`tools/export.js` 是貼進「問卷列表」試算表 container-bound
> 專案的另一個 script，拿的鎖擋不住 web app 的 `saveDraft`、也讀不到 web app 的 `draftSheetID`。
> 比照 `initInviteHeader` 的手動維運函數先例（waitLock(30000)、回傳訊息字串、離峰執行註解）。
>
> **觸發**：管理者在 Apps Script 編輯器手動掛時間觸發器指向 `rebuildDraftSpreadsheet`
> （**程式不自建 trigger**），亦可編輯器手動跑；建議離峰時段。

### 核心流程（全程 ScriptLock，waitLock(30000)）

1. **前置檢查**（任一不過 → return 訊息、不動任何東西，fail-safe）：`draftEnabled_()`；
   ScriptProperties `draftBackupFolderID` 已設且 `DriveApp.getFolderById` 開得起來
   （**沒有備份目的地就不重建**）。
2. **門檻檢查**：ScriptProperties `draftRebuildMinRows`（正整數；未設/非法＝0＝不跳過）——
   全表資料列數（各分頁 `getLastRow` 總和，扣表頭列）< 門檻 → return「未達門檻，未重建」
   （避免低流量期每次觸發都建一個幾乎沒縮的備份檔）。
3. **建新試算表** `SpreadsheetApp.create`（沿用舊表名；Drive 允許同名，舊表稍後改名）→
   逐分頁壓縮寫入：
   - `_invites` → 每格（referSSID+主鍵值+簽名格）留**最新一列**（重用 `latestInvites_` 的判定，
     必要時抽 rows 版純函數 `compactInviteRows_` 以利 vitest），INVITE_HEADER＋凍結首列。
     **零語意判讀**：終態（revoked/consumed）、過期、attempts 滿的列只要是該格最新列就
     **原樣保留**，不趁機丟——完整歷史在備份檔。
   - 第 1 列首欄 === `DRAFT_HEADER[0]` 的分頁 → 每主鍵留**最新一列**（新純函數
     `compactDraftRows_`），DRAFT_HEADER＋凍結；變長 chunk 列以 `''` 補齊成矩形後一次
     `setValues`（`parseDraftRow_` 已容忍尾端空格）。
   - **其他無法辨識的分頁 → 原樣整份複製**（fail-safe，不解讀未知格式）。
   - 新表是**未上線**檔案，bulk `setValues` 合法——「一律 append」保護的是線上表，
     Phase 16 已明文允許「離線重建整張表」。刪掉 `create` 的預設空白分頁
     （空佔位分頁，非資料列，不違反禁刪列）。
4. **sanity check**：逐分頁比對新表列數 === 壓縮結果預期列數；不合 → **不翻 property**、
   return 錯誤（新表留著供人工檢查）。
5. **翻 `draftSheetID`** → 新表 ID（**原子換手生效點**）。
6. 舊表 `setName` 加時間戳（含 ms）→ `moveTo` 備份資料夾；新表 `moveTo` 舊表原父資料夾
   （Drive 整潔）。
7. return 摘要字串（分頁數、壓前/壓後列數、新表 ID）。

### 競態與換手安全（2026-07-11 已對程式碼逐點驗證）

- **全部 8 個寫入點都是鎖內才 open 表**：saveDraft(:349)、sendInvite(:730)、revokeInvite(:812)、
  requestInviteOtp(:918)、inviteeLogin(:958)、submitInviteSignature(:1031)、writeRecord_ 消耗段
  (:1752)、initInviteHeader(:584)。鎖外先讀的（`resolveActiveInvite_:881`、`invitesForUser_:647`）
  進鎖後都重讀（Phase 16 慣例）→ **重建全程持 ScriptLock 即無寫入落到舊表**；換手後寫入自動進新表。
- **無鎖 reader 安全**：loadDraft/draftPayloadByKey_、buildReadonlyHeaders_、renewToken、
  listInvites、resolveActiveInvite_ 皆無鎖——重建期間寫入被鎖擋、表內容穩定；`moveTo` 不改
  file ID、openById 照讀；跨換手兩段讀（如 inviteeLogin 先讀邀請後讀草稿）邏輯一致
  （新表＝舊表最新態壓縮）。
- 寫入者等鎖 10 秒逾時會拋錯 → 前端顯示可重試錯誤（可接受，離峰跑）。
- **失敗殘局兩態皆無害、可重跑**：翻 property 前掛＝新表成孤兒檔、舊表照常；
  翻後搬移前掛＝系統已在新表、舊表原地待人工搬。
- 6 分鐘執行上限：逐分頁一次 `getValues`/一次 `setValues`，數萬列規模無虞。

### ScriptProperties 新增

- `draftBackupFolderID`（**必要**）：備份資料夾 Drive ID，未設不重建。
- `draftRebuildMinRows`（選用）：跳過門檻，未設＝永遠重建。

### 前端文案（使用者要求：線上暫存的說明得提到會被定時清理）

- `src/composables/useDraft.js` 暫存成功訊息加註：如「已線上暫存！換裝置用同一組身分登入
  即可還原（簽名需重簽）。暫存會被系統定期清理，請勿當作長期保存」。
- `checkOnlineDraft` 還原詢問 drawerConfirm 文案加同旨提醒（與既有「不代表最終結果」句併陳）。
- FormToolbar 下拉選項標籤過短不塞長句，維持原樣。
- **語意差明記**：重建實際保留每主鍵**最新一版**（最新草稿不會因重建消失），文案採
  **保守宣稱**「定期清理、不保證長期保存」——給維運日後收緊清理政策（如丟已截止問卷分頁）
  的自由度，不鎖死使用者預期。

### 測試點（tests/draftRebuild.test.js 新開）

- `compactDraftRows_`：每主鍵最新列、表頭列（首欄字面字串）跳過、變長 chunk 補 `''` 成矩形、
  空表/只有表頭。
- `compactInviteRows_`：每格最新列；終態/過期列原樣保留。
- `rebuildDraftSpreadsheet` 整合測試（fake SpreadsheetApp/DriveApp/LockService/PropertiesService，
  比照 tests/inviteRpc.test.js 的 stub 手法）：folderID 未設中止、門檻跳過、sanity 失敗不翻
  property、成功路徑翻 property＋改名搬移順序、未知分頁原樣複製。

### 端對端驗證（實機）

- 手動跑一次：新表建立、property 換手、舊表進備份夾且改名帶時間戳、暫存/邀請照常。
- 重建後暫存兩次 → 取最新版；受邀者 `?token=` 流程照常。
- 未設 `draftBackupFolderID` → 中止訊息；設門檻 → 跳過訊息。
- 掛 time trigger 離峰自動跑一次。
- 暫存成功訊息與還原詢問都含「定期清理」提醒。

---

## Phase 19：草稿分頁收斂為單一 `_draft` 分頁——referSSID 降為資料欄（2026-07-11 設計定案）

> **決策**：Phase 17 的「一份問卷一個分頁、分頁名 = referSSID」模型退役。實際使用發現
> 暫存試算表冒出一堆亂數名（Drive file ID）分頁，人看不懂；且 `draftSheet_` 的「找不到就建」
> 副作用連 **loadDraft（讀取）都會落地只有表頭的空分頁**——開過幾份問卷就多幾個空分頁。
> 使用者點破本質：**「母表名稱不過就是一個欄位」**。比照 `_invites` 的單表模型，草稿統一
> 收進單一 **`_draft`** 分頁，referSSID 降為資料欄。

### 分頁結構（`_draft`，全問卷共用）

- 第 1 列人類可讀表頭（凍結、對 reader 惰性——A/C 欄是字面字串，永不等於真實主鍵/referSSID，
  複合比對下雙重惰性，不需特判）：
  `DRAFT_HEADER = ['primaryKey 主鍵', 'updatedAt 存檔(ms)', 'referSSID 問卷表ID', 'payload 草稿(gz:base64，超長切塊)']`
- 資料列：A 主鍵、B updatedAt(ms)、C referSSID、D 起 payload 切塊。
- 「當前草稿」＝ **(主鍵, referSSID) 複合鍵**的最新一列；純 append、`gz:` 編碼、切塊 fallback
  （Phase 17）全部不變。

### 後端改動（src/Code.js，唯一程式改動點）

- 常數：`DRAFT_SHEET_NAME = '_draft'`；`DRAFT_HEADER` 改 4 欄。
- `draftSheet_()`：去掉 referSSID 參數，開 `_draft` 分頁；「找不到就建（表頭＋凍結）」保留，
  但**建分頁權只在寫入路徑（saveDraft）**——讀取路徑一律 `getSheetByName` 自己判 null，
  修掉 loadDraft 探一下就落地空分頁的副作用。
- `parseDraftRow_`：payload 改 D 起串接；回傳補 `referSSID`。
- `latestDraftRowIndexForKey_(rows, referSSID, key)`（改造自 `latestDraftRowForKey_`）：
  複合鍵比對、回**最新匹配列的索引**（無則 -1）——配合兩段式讀取；純函數可 vitest。
- `draftPayloadByKey_`：**兩段式讀取**——先只讀 A:C 三欄定位最新一列，命中才單讀該列全寬。
  單表混所有問卷的草稿，不把所有 payload 大格搬進記憶體；純 append 保證列永不位移，
  兩段讀之間就算有人 append 也不影響已定位的列索引（無 race）。
- `compactDraftRows_`：去重鍵改 `JSON.stringify([主鍵, referSSID])` 複合鍵（比照 `inviteCellKey_`）。
- `rebuildDraftSpreadsheet_`：分頁分派**改按名稱**（`_draft`/`_invites`/其餘原樣複製），
  不做首格嗅探——Phase 19 前的舊 3 欄草稿分頁首格字串相同，嗅探會被新欄位邏輯誤壓；
  按名稱分派下舊亂數分頁只會被原樣照抄（fail-safe）。
- 前端 / RPC 介面**零改動**：`saveDraft`/`loadDraft` 簽名不變，referSSID 從「選分頁」改為
  「寫進 C 欄／參與比對」；`buildReadonlyHeaders_`（受邀者疊草稿）零改動。

### 測試（已隨實作完成）

- `tests/draftChunks.test.js`：`parseDraftRow_` 4 欄、`latestDraftRowIndexForKey_` 複合鍵/
  跨問卷同主鍵互不干擾/表頭惰性/查無回 -1。
- `tests/draftRebuild.test.js`：`compactDraftRows_` 複合鍵去重；fixture 改 `_draft` 單表＋
  舊亂數名分頁被原樣照抄的回歸測試。

### 部署注意

- 部署前手動刪除暫存試算表裡的舊 referSSID 分頁（**保留 `_invites`**）；`_draft` 由首次暫存
  自動建。未上線測試資料，不做舊格式相容（沿用 Phase 17 立場）。

## Phase 20：暫存內容端到端加密——per-(問卷×用戶) HMAC 派生金鑰（2026-07-12 設計收斂定案；同日實作完成，未部署——待端對端實機驗證）

> **收斂脈絡**：本次安全討論從「登入憑證是否留前端」（Phase 5 JWT 已解決）一路收斂到**唯一定案項**——
> 保護**暫存內容**。現況：localStorage 以「明文主鍵值（常為身分證）」當 key、
> 「明文答案 JSON」當 value；線上 `_draft` 的 A 欄是明文主鍵值、payload 只是 gzip+base64（編碼非加密）。
> 共用/公用電腦事後打開 DevTools、或能讀暫存試算表的人，都能直接讀到誰＋填了什麼（含特種個資）。
>
> **防**：暫存內容（裝置端 localStorage ＋ 雲端 `_draft`）與暫存定位鍵的明文駐留（事後撈取）。
> **不防（誠實邊界）**：即時 XSS（金鑰就在記憶體，靠 DOMPurify/CSP 那層）；Google 帳號整個被攻陷（secret 同淪陷）。
> **正式送出的 record 不在範圍**：管理者要直接在 sheet 上看結果，維持明文（其保護走試算表分享權限＝營運面）。

### 決策表（2026-07-12 收斂定案）

| 決策點 | 選擇 | 理由 |
|--------|------|------|
| 金鑰模型 | **無字典、確定性派生**：`HMAC(後端secret, [purpose, referSSID, pkey])` 每次登入當場算 | 使用者原話「一個問卷＋登入者 UID 組出對外字串」；不存任何對照表＝沒有字典可被偷；重登永遠重算出同一把 |
| 派生幾把 | **兩把**：`purpose='id'` 假名（可落地當定位鍵）＋ `purpose='enc'` 加密金鑰（**只留記憶體，絕不落地**） | 鎖與鑰匙分離——若同一把既當 localStorage key 名又當加密鑰，等於鑰匙貼在鎖上 |
| secret | 另開 `draftEncSecret`（ScriptProperties，首次自動生成，比照 `jwtSecret`） | 與 JWT secret 分離：輪替 jwtSecret 不會弄丟所有暫存 |
| 加密位置 | **前端**（兩把 key 由 `readRecord` 登入成功時隨 token 回傳） | localStorage 只有前端摸得到；線上暫存前後端共用同一坨密文 blob，後端零解密需求（GAS 也沒有 AES） |
| 加密實作 | 沿用 `useCrypto` 的 AES-256-GCM（enc key 十六進位字串當 password 走既有 PBKDF2/smv2） | 零新增密碼學程式碼；高熵輸入過 PBKDF2 雖非必要但無害且已有測試 |
| 壓縮 | **先 gzip 再加密**（密文壓不動）；前端用原生 `CompressionStream`，**不可用時跳過壓縮**（格式帶旗標） | iPad OS 13（專案明確支援）無 CompressionStream；加密是必須、壓縮只是省空間；不為此引新套件 |
| payload 格式 | 自描述前綴 `smd1:<g|r>:` ＋ useCrypto 的 `smv2:` 密文（g=gzip 過、r=原文） | 比照 `gz:` 前綴慣例；讀取端自判 |
| `_draft` 定位鍵 | A 欄改存 **id 假名**（後端從 JWT claims.pkey 自算，不信前端） | 暫存試算表全面去識別化——連「誰有草稿」都看不到明文；純 append/最新列勝出機制不變 |
| 舊資料 | `_draft`：Phase 17/19 未上線，**不做舊格式相容**（decode 的 `gz:` 分支留作防呆）；localStorage：**登入時一次性搬家**（見前端節） | localStorage 是已部署版本留在真實使用者瀏覽器裡的明文個資，搬家順手清除 |

### 金鑰派生（後端 `src/Code.js`）

1. `getDraftEncSecret_()`：ScriptProperties `draftEncSecret`，不存在時自動生成（比照 `getJwtSecret_`）。
2. `deriveDraftKey_(purpose, referSSID, pkeyValue)`：`base64url(HMAC-SHA256(secret, JSON.stringify([purpose, referSSID, pkeyValue])))`
   ——`JSON.stringify` 複合鍵防串接碰撞（比照 `inviteCellKey_`）；purpose ∈ `'id'`｜`'enc'`｜`'log'`（Phase 21 用）
   做 key separation。**跨 Phase 相依**：本函數與 `getDraftEncSecret_` 為 Phase 20/21 共用基礎——哪個 Phase
   先實作就由誰建立，後做的直接沿用。
3. `readRecord_` 登入成功回傳追加 `draftKeys: { id, enc }`（pkey 用伺服器裁決值 `draftKey_`，不信前端）。
   `renewToken` 不需重發（前端已持有、值不變）。

### 後端暫存流程改動

- `saveDraft(referSSID, token, payload)`：payload 已是前端加密好的 `smd1:` blob——後端**不再 gzip**（`encodeDraftPayload_`
  對 `smd1:` 前綴直接原樣通過），照舊 `chunkPayload_` 切塊、appendRow；**A 欄改寫 id 假名**（`deriveDraftKey_('id', …)` 自算）。
- `loadDraft`：以 id 假名定位（`latestDraftRowIndexForKey_` 機制不變），密文原樣回傳，前端解。
- `decodeDraftPayload_`：`smd1:` 原樣回傳（前端解）；`gz:` 分支保留（防呆＋受邀者舊資料）。
- **受邀簽名者（關鍵接點，已查證 Code.js:853/1184）**：`buildReadonlyHeaders_` 目前在**後端**把填寫者草稿疊進 headers，
  後端解不開新密文 → 改為：`inviteeLogin` 回傳 headers（不疊）＋草稿密文 blob ＋ **後端重算的填寫者 enc key**
  （`deriveDraftKey_('enc', referSSID, invite.primaryValue)`），**疊草稿移到受邀者前端**（解密→gunzip→疊）。
  安全邊界不變：受邀者本來就被授權看填寫內容（他要簽的就是這份），該 key 也只能解這一份問卷×這一人的暫存。
- 鐵律照舊：純 append、ms timestamp、禁 deleteRow、快照零清空；`compactDraftRows_`/rebuild 對 key 內容無感、零改動。

### 前端

1. 新增 `utils/draftCipher.js`（純函數）：`sealDraft(json, encKey)`（CompressionStream 可用→gzip→`smd1:g:`，否則 `smd1:r:`；
   再 useCrypto.encrypt）與 `openDraft(blob, encKey)`（自判前綴反向）。
2. `App.vue`：登入成功存 `draftKeys`（記憶體 ref，比照 authToken；重新整理即消失、重登重取）。
3. `tempStorage.js`：localStorage key 由明文主鍵值改 **id 假名**、value 改 `sealDraft` 密文。結構性影響：假名含 referSSID
   → 每（問卷×人）一條目（原本一人一條、內含多問卷陣列），helpers 相應簡化。
4. **一次性搬家**（登入成功當下，此時明文主鍵值仍在手）：發現舊明文 key 有資料 → `sealDraft` 寫進假名 key →
   `localStorage.removeItem(舊明文key)`——把已部署版本留在使用者瀏覽器的明文個資順手清掉。
5. `useDraft.js`：saveDraftOnline 前 `sealDraft`、還原時 `openDraft`；其餘 tokenExpired 流程不變。
6. 匯出/匯入（TempTransferDrawers）：加密金鑰組成由「主鍵值＋密碼」改「**id 假名＋密碼**」（跨裝置：另一台登入後
   拿到同一把假名，照樣解）。舊格式匯出檔 fallback：記憶體裡的主鍵值（Phase 5 決策本就保留 P 欄值）＋密碼再試一次。
7. 受邀者側（InviteeSignDialog 流程）：收 `inviteeLogin` 回的密文＋enc key，前端 `openDraft` 後疊進唯讀 headers。

### 測試

- 後端（stub 模式）：`deriveDraftKey_` 同輸入穩定／跨 purpose/refer/pkey 皆不同；`draftEncSecret` 自動生成；saveDraft
  對 `smd1:` 不重壓、A 欄落假名；loadDraft 以假名定位；inviteeLogin 回密文＋正確派生 key（不疊草稿）。
- 前端：`draftCipher` roundtrip（g 與 r 兩路）；壞前綴/錯 key 失敗不炸；tempStorage 新 key 形狀；搬家邏輯（舊條目
  轉入＋刪除、無舊條目跳過、冪等）；匯出匯入新金鑰＋舊檔 fallback。

### 端對端驗證（實機）

- 填寫→暫存→關頁→重登：localStorage 只見假名 key＋`smd1:` 密文；還原正確。跨裝置：第二台登入→線上還原/匯入檔皆解得開。
- 受邀者：邀請流程開啟後能看到填寫者草稿疊層（前端解密路徑）。
- 舊版明文暫存的瀏覽器：登入後舊明文條目消失、資料無損轉入假名條目。
- iPad OS 13（無 CompressionStream）：走 `smd1:r:` 未壓縮路徑，存/還原正常。

### 注意點

- **`draftEncSecret` 輪替/遺失 ＝ 所有既有暫存（含使用者裝置上的）解不開**——影響僅止暫存（非正式結果，文案本就聲明
  「線上暫存不代表最終結果」），可接受但要知道；輪替視同「暫存全部歸零」。
- 送出後草稿照舊不刪（append-only）；`_draft` 新列全面假名化後，暫存表對「能開表的人」既看不到誰、也看不到內容。
- localStorage 的 5MB 配額：密文 base64 約多 1/3，草稿量級下無虞。

---

## Phase 21：登入防枚舉——CacheService 即時防線 ＋ `_logins` 稽核日誌（2026-07-12 設計定案；同日實作完成，未部署——待端對端實機驗證＋管理者掛觸發器）

> **收斂脈絡**：主登入 `authRecord`（`Code.js:1512`）純比對名冊值，無失敗計數/鎖定（防暴力那套只有
> `_invites` 的 email OTP 有），web app 又是 `ANYONE_ANONYMOUS`——對認證欄位低熵的問卷可窮舉撞庫。
> 討論過程中確認 **GAS 拿不到 client IP**（doGet/`google.script.run` 事件都不含），因此逐項裁決：
> per-目標鎖定不需要 IP、可做；全域自動封鎖無 IP 必誤傷＋送攻擊者 DoS 按鈕、**明確不做**；
> 橫向掃描改「偵測＋通知管理者、人來斷」。使用者拍板：**CacheService 當即時防線、`_logins` 表當事後稽核，
> 兩個都做、各司其職**——cache 快但會被驅逐（防線暫鬆非破口），表慢但一筆不漏（不進熱路徑），互補。

> **設計修訂（2026-07-12，實作後同日）：`_logins` 改存明文真實帳號值（非 HMAC 假名）。**
> 收斂脈絡：假名化本意是「能開暫存表的人也看不到誰登入」，但討論後發現三點——(a) 同一張 draftSheetID
> 早有 `_invites` 的明文主鍵＋email，「表零個資」從來不成立；(b) 我們決定不做假名查詢工具（見誠實邊界/
> security.md §6-1），假名讓「疑似撞中」只能指到問卷、指不到人，稽核價值歸零；(c) 業界慣例是**認證/稽核
> 日誌存真實身分＋靠存取控制保護**（Linux auth.log、CloudTrail、Okta 皆然），把身分加密掉會讓事件響應報廢。
> 使用者拍板：**保護邊界＝draftSheetID 暫存試算表永不對外分享**（存取控制是對的地方，不是加密自己看不懂的欄位）。
> 與 Phase 20 不衝突：`_draft` 的 id 假名是端到端加密的**結構性必需**（前端用同一把派生鍵加解密草稿）＋內容
> 本就密文，維持不動；`_logins` 只是稽核日誌、無此相依，存真值。**cache key 仍用 HMAC 假名**（`deriveDraftKey_`
> `purpose='log'`）純為 key 長度/字元衛生（cache 腳本內部、不落任何表），與隱私無關。下方決策表「個資」列與
> schema 已按此修訂；其餘決策不變。

### 決策表（2026-07-12 定案）

| 決策點 | 選擇 | 理由 |
|--------|------|------|
| 即時防線 | **CacheService**（毫秒級，熱路徑）；`_logins` 表不參與即時判斷 | appendRow＋讀表尾要幾百 ms；擋不擋這次登入必須當場決定 |
| 稽核 | **`_logins` 分頁**（draftSheetID 試算表，與 `_invites`/`_draft` 同居），純 append | 事後鑑識/對帳；cache 被驅逐時日誌仍完整，互補 |
| 縱向防護 | per-帳號失敗計數：連錯 **5** 次冷卻 **5 分鐘**，成功清零 | 窮舉從秒級拉到小時/天級；短冷卻封頂「故意連錯鎖受害者」的 DoS（本人晚幾分鐘可重試，取捨已確認） |
| 橫向防護 | **不自動封鎖**；per-refer 失敗計數過閾值（**10 分鐘窗口 >30 次**）→ MailApp 寄該問卷管理者（列表 M 欄），同 refer **1 小時**警報節流 | 無 IP 下全域封鎖必誤傷尖峰＋變 DoS 按鈕；管理者可自行翻 O 欄「開放進入」斷問卷——機器只做不會誤傷的事，會誤傷的決定留給人 |
| 個資（**2026-07-12 修訂**） | `_logins` **存明文真實帳號值**；**cache key** 才用 HMAC 假名（`deriveDraftKey_` `purpose='log'`，純 key 衛生） | 稽核日誌價值＝知道是誰，假名化會讓事件響應報廢（業界慣例存真值＋存取控制）；保護靠 **draftSheetID 永不分享**（同表已有 `_invites` 明文主鍵）。與 Phase 20 `_draft` 加密不衝突——那是端到端加密的結構性必需，此處只是稽核日誌 |
| 訊息 | 登入失敗/冷卻文案一致化 | 不洩漏「主鍵值在不在名冊」 |
| 離線掃描 | `scanLoginLog()` 定時掃 `_logins` 新增列（游標增量），異常寄信給**系統管理者**；管理者手動掛時間觸發器（程式不自建） | 補即時層的漏（cache 驅逐、低速攻擊）＋深度規則（連錯後成功＝疑似撞中）只有回頭看日誌才判得出 |
| 常數 | `loginFailMax`／`loginCooldownMinutes`／`scanAlertThreshold`（次數與窗口）／`scanAlertCooldownMinutes`／`loginScanFailThreshold`／`loginScanDistinctThreshold`／`securityAlertEmail` 走 ScriptProperties，未設用預設 | 比照 `inviteTtlMinutes`，管理者依尖峰調 |

### 後端（src/Code.js）

1. cache key 的 HMAC 假名沿用 Phase 20 的 `deriveDraftKey_`（`purpose='log'`）。**跨 Phase 相依**
   （見 Phase 20 金鑰派生節）：哪個 Phase 先實作就由誰建 `getDraftEncSecret_`＋`deriveDraftKey_`，後做的直接沿用。
   實作時 `readRecord_` 同時算 `loginId = draftKey_(...)`（真值，落 `_logins`）與 `pseudonym`（HMAC，當 cache key）。
2. `checkLoginThrottle_(refer, pseudonym, nowMs)` → `{allowed, cooldownRemainMs}`：讀 cache 的 per-帳號失敗計數/冷卻旗標。
3. `recordLoginAttempt_(refer, pseudonym, loginId, success, nowMs)`：
   - cache（key 用 pseudonym）：失敗＝per-帳號計數 +1（達上限設冷卻 TTL）、per-refer 窗口計數 +1；成功＝清除該帳號計數。
   - `appendLoginLog_(refer, loginId, success, nowMs)` appendRow 一筆，C 欄存**真值**（成功失敗都記——掃描若命中，
     長相是一次成功，稽核要看得到是誰）。
   - per-refer 計數過 `scanAlertThreshold` 且無警報節流旗標 → MailApp 寄該問卷管理者（M 欄）＋設節流旗標
     （1 小時），信中附窗口內失敗次數與建議動作（可翻 O 欄「開放進入」暫停問卷）。**即時警報只給計數、不列帳號**
     （收件人可能是老師，信任層級較低）。
4. `readRecord_` 整合：`authRecord` 前先 `checkLoginThrottle_`，被擋直接回一致化「稍後再試」＋冷卻秒數
   （不區分「被鎖」與其他失敗細節）；驗證後呼叫 `recordLoginAttempt_`。失敗計數的 cache key 用**嘗試的主鍵值**
   過 HMAC、`_logins` 存該主鍵值明文（失敗時沒有伺服器裁決值可用；Gmail 模式取 Session email）。
5. `_logins` schema：A `timestamp(ms)`、B `referSSID`、C **`帳號（明文真實主鍵值）`**、D `成功/失敗`。第 1 列凍結
   人類可讀表頭（比照 `DRAFT_HEADER`/`INVITE_HEADER`，對 reader 惰性）。鐵律照舊：純 append、禁 `deleteRow`、
   ms timestamp、快照零清空；長期成長交離線重建（rebuild 對不認得的分頁原樣照抄，fail-safe 已保證）。
6. check 與 append 之間**不上鎖**：並發下攻擊者多擠一兩次嘗試，可接受；不在登入尖峰上 ScriptLock。

### 定時掃描 `scanLoginLog()`——管理者手動掛時間觸發器（2026-07-12 增補）

即時警報（cache）的補漏層＋深度分析層：cache 被驅逐、或攻擊節奏刻意壓在即時閾值以下時即時層會漏，
且「連錯多次後突然成功」（疑似撞中）這種模式只有回頭看日誌才看得出來。

- **放 `src/Code.js`、不放 tools/**（tools/ 不隨 clasp 部署，時間觸發器掛不到）；**程式不自建 trigger**
  （沿用 Phase 18 慣例）——系統管理者自行在 Apps Script 編輯器掛時間觸發器（建議每小時或每日、離峰）。
- **游標增量掃描**：ScriptProperties `loginScanCursor` 記上次處理到的列號，本次只讀 `cursor+1 ~ lastRow`
  （純 append 保證列永不位移，游標定位絕對可靠——與兩段式讀取同一個立足點），掃完更新游標。
  不重複分析、不重複告警，表再長掃描成本也只跟新增量成正比。
- **判定規則**（對新增列按 refer 分組）：
  1. 失敗總數 ≥ `loginScanFailThreshold`（預設 20）；
  2. 失敗的**相異帳號數** ≥ `loginScanDistinctThreshold`（預設 10）——橫向掃描特徵；
  3. **同一帳號連錯 ≥ 3 次後出現成功**——疑似撞庫命中，單獨列出（最高優先級）。
- **收件人**：ScriptProperties `securityAlertEmail`，未設寄給觸發器擁有者（`Session.getEffectiveUser()`，
  時間觸發器以安裝者身分執行）——即系統管理者本人；與即時警報（寄該問卷 M 欄管理者）分工。
- **只在有異常時寄信**（乾淨就靜默）；信內容：各 refer 的嘗試/失敗統計、相異帳號數、疑似命中清單
  （**含實際帳號值**，只寄系統管理者、信中註明勿轉發）、建議動作（翻 O 欄暫停、比對 `_logins` 詳查）。
- `ScriptLock` `tryLock` 開頭防重疊執行（上一輪還在跑就直接 return，下一輪游標會補上）；
  游標只前進不回退，鐵律照舊（不動 `_logins` 任何一列）。

### 前端

1. 被冷卻時顯示「嘗試過於頻繁，請稍後再試」＋冷卻倒數（沿用 `loginfailTip`/步驟條 error 機制）。
2. 前端不做任何限流判斷（純顯示）——安全邊界在後端。

### 測試（tests/，stub 模式比照 jwt.test.js；CacheService／MailApp 用 fake）

- per-帳號連錯達上限 → `checkLoginThrottle_` 回 `allowed:false`；冷卻期滿（fake 時間推進）自動解除；成功清零。
- 掃描閾值觸發寄信一次；節流期內再觸發不重寄；節流期滿可再寄。
- `_logins` 只 append、成功失敗都落地、**C 欄存明文真實帳號值（非假名）**；即時警報只給計數不列帳號。
- cache key 假名同輸入穩定、跨 purpose/refer/pkey 皆不同。
- `scanLoginLog()`：游標增量（只讀新列、掃完前進、重跑不重複告警）；三條判定規則各自觸發／不觸發的
  邊界案例（含「連錯 3 次後成功」被標記、連錯 2 次後成功不標）；乾淨批次不寄信；tryLock 失敗直接 return；
  收件人 fallback（`securityAlertEmail` 未設 → 觸發器擁有者）。
- 被擋回應與一般登入失敗的結構/文案一致化，不洩漏存在性。

### 端對端驗證（實機）

- 正常登入完全不受影響（含開放填寫尖峰）。
- 同一主鍵值連錯 5 次 → 被冷卻、訊息含倒數；5 分鐘後可再試；成功登入後計數歸零。
- 高速打失敗（模擬掃描）→ 管理者收到警報信一封，一小時內不重複；`_logins` 出現對應列且無明文。
- cache 驅逐（隔天再看）後防線自動重建，`_logins` 日誌完整無缺。
- `scanLoginLog()`：手動跑一次乾淨批次 → 不寄信、游標前進；製造連錯後成功 → 收到含「疑似命中」的
  警報信；再跑一次 → 不重複告警；掛上時間觸發器後確認以安裝者身分寄達（或 `securityAlertEmail`）。

### 管理者設定（實作後寫進文件）

- 掛 `scanLoginLog()` 時間觸發器（Apps Script 編輯器手動，建議每小時或每日、離峰）。
- 選用 ScriptProperties：`securityAlertEmail`（掃描警報收件人，未設寄觸發器擁有者）、
  `loginFailMax`／`loginCooldownMinutes`／`scanAlertThreshold`／`scanAlertCooldownMinutes`／
  `loginScanFailThreshold`／`loginScanDistinctThreshold`（皆有預設）。

### 誠實邊界

- cache 驅逐＝計數歸零（防線暫鬆，非破口，`_logins` 一筆不漏）。
- 無 IP → 橫向枚舉只能「偵測＋人工斷」，不能自動擋；根治靠該問卷認證欄位的熵（管理者建名冊時的選擇，文件層面建議）。
- 針對性鎖人（故意連錯鎖受害者）以短冷卻（5 分）封頂，取捨已與使用者確認。
- timing side-channel 不處理（GAS 延遲噪音大，不值得做固定延遲）。
- 警報信吃 MailApp 每日配額，已用 1 小時節流封頂（每問卷每天最多 24 封，實際遠低於此）。
- **`_logins` 存明文真實帳號（2026-07-12 修訂）**：保護完全靠「draftSheetID 暫存試算表永不對外分享」的存取控制
  ——管理者責任，非程式強制。失敗列存的是**嘗試值**，枚舉攻擊者可拿真學號清單來猜，那些真值會進失敗列（本人
  其實沒登入）——明文下這點會放大，已知並接受。假名查詢工具（把假名反查回人）**定案不做**（見 security.md §6-1），
  因為存真值後稽核直接可讀、不需要它，且少一個去匿名化 oracle。

---

## Phase 22：sticky 控制列手機可收合——按鈕群摺進 handle、JWT 條留著（2026-07-12 設計定案，已實作）

### 動機

Phase 9 的 sticky 控制列（FormToolbar／SignatureToolbar）在 PC／平板上排開一列剛好，
但**手機直式**會把按鈕撐滿整寬、上方按鈕區太高，往下填題/簽名時擋掉太多畫面。
參考 `scoringSystem-cf` 的 `ProjectDetail` 抽屜（`PhysicsDrawerContainer`）——
**不學它的 matter.js 物理模擬**，只學「收合成一條 handle」這件事：手機往上拉
（往下捲內容）後，控制列縮到只剩 handle（寫「更多功能請點此」），畫面讓出來。

### 定案表

| 決策點 | 選擇 |
|---|---|
| 收合觸發 | 進場預設展開 → 明顯往下捲題目/簽名（`scrollTop` 遞增 >6px 且離頂 >32px）**自動收合**成 handle；**捲回頂端（`scrollTop`≤32px，含 top:0）自動彈開**；也可隨時點 handle 手動展開／收合 |
| 保留什麼 | 摺疊後 **JWT 倒數條永遠留著**（效期時間敏感），只有按鈕群收進 handle 後面 |
| 螢幕範圍 | **只手機（≤768px，`matchMedia`）**；PC／平板 `collapsible=false`，原樣顯示、無 handle、無收合 |
| 套用範圍 | **FormToolbar**（暫存▾／下載上次結果／編輯唯讀雙態鈕）＋ **SignatureToolbar**（下一個簽名／清除簽名／遠端簽名／更新邀請狀態）兩條。匯出/匯入暫存、受邀簽名那兩條 sticky 只有 JWT 條、內容短，不套 |
| 收合動畫 | `grid-template-rows: 1fr↔0fr`（不必量內容高度，按鈕會換行、高度不定，這是穩解），0.25s ease |
| 空殼保護 | `active` prop：父層據按鈕顯示條件傳入（FormToolbar `!viewOnly || hasLastSubmit`、SignatureToolbar `signatureCount>0 || hasInvites`），無按鈕時退化為 passthrough、不長 handle |

### 工作項目

- 新元件 **`src/components/CollapsibleControls.vue`**：`<slot>` 包住按鈕群那個 `__controls` div；
  props `active`／`collapsedText`（預設「更多功能請點此」）／`expandedText`（預設「收合功能列」）。
  `collapsible = isMobile && active`（computed）；`onMounted` 建 `matchMedia('(max-width:768px)')`
  監聽（`addEventListener` 有 fallback `addListener` 給 Safari <14）＋以 `rootRef.closest('.el-drawer__body')`
  取所在 drawer 的捲動容器、掛 passive scroll listener；`onBeforeUnmount` 全數移除。
- `FormToolbar.vue`／`SignatureToolbar.vue`：把 `__controls` div 包進 `<CollapsibleControls :active="…">`，
  JWT 條留在外層不動。兩條共用同一元件、不重複寫收合邏輯。
- 色彩走主題語意變數（`--el-border-color-lighter`／`--el-fill-color-light`／`--el-text-color-secondary`），
  不寫死 hex；圖示走 FontAwesome（handle 用 `fa-chevron-up/down`）。

### 驗證

- `npm run lint`（模板改動，`vue/no-undef-properties` 必跑）＋ `npm test`（298 通過）＋ `npm run build`（158 KB）——全綠。
- 無頭 Chromium 實測（headless shell，repro 搬同一套 grid 手風琴＋捲動收合＋closest 邏輯）：
  - 手機視窗（400px）：`closest` 找到容器、handle 顯示、往下捲 200px → 自動收合（body 高 56→0）、
    handle 文字「更多功能請點此」、點 handle → 展開（0→56）、文字「收合功能列」。**ALLPASS**。
  - 桌機視窗（1200px）：`isMobile=false`、handle 隱藏（display none）、往下捲不收合（高度恆 56）。**符合預期**。
- 人工（實機）：手機填問卷/簽名往下捲，控制列縮成 handle、JWT 條仍在；點 handle 展開按鈕群；
  PC/平板維持完整列不受影響。

### 修正（2026-07-12，實機回報兩個 bug）

- **收合後點 handle 不彈開**：手機上點 handle 展開的當下，慣性捲動（momentum scroll）會立刻
  觸發一個「往下捲」事件把它收回去，看起來像「按了沒反應」。修法：`toggle()` 手動展開時設
  `EXPAND_GRACE_MS`（350ms）寬限期，`onScroll` 於寬限期內不自動收合；並把自動收合門檻從「遞增即收」
  改為「遞增 >`SCROLL_DELTA`（6px）才收」，濾掉頂端輕微抖動。
- **捲回頂端自動彈開**（新需求）：`onScroll` 加一條 `scrollTop ≤ COLLAPSE_THRESHOLD → expanded=true`，
  回到 top:0 附近就自動展開，不必再點 handle。原「往上捲不動作」規則作廢。
- 無頭 Chromium 重測：往下捲收合 → 點 handle 展開 → 寬限期內慣性捲（+5／+40）不被收回 →
  寬限期後真往下捲才收 → 捲回 top:0 自動彈開，**ALLPASS**；345 測試綠、build 通過。
- **簽名列收合保留「下一個簽名」**（實機回報：只剩 handle 使用者不知能換下一位）：
  CollapsibleControls 新增具名插槽 `#peek`——收合（`collapsible && !expanded`）時露出的主要動作，
  展開態/桌機隱藏（本尊由預設 slot 負責，不重複觸發）。SignatureToolbar 把「下一個簽名」
  （`signatureCount > 1`）放進 `#peek`，收合後 = JWT 條＋下一個簽名＋handle。FormToolbar 不設 peek、
  全收合。無頭驗證：手機展開/再展開 peek 隱藏、收合露出（ALLPASS），桌機 peek 從不顯示。

### 誠實邊界

- 收合狀態不跨 drawer 重開記憶（el-drawer 預設 `destroy-on-close=false`，元件不重掛，
  重開會保留上次收合狀態）——無害，未特別重置。
- 旋轉裝置在桌機↔手機間切換時收合態沿用，屬邊角、不處理。

---

## Phase 23：每題答案來源切換器（el-segmented）＋左側狀態邊界條＋送出前純文字 diff＋檔案「沿用上次」哨兵裁決＋`_file` 上傳登記表（2026-07-14 設計定案；同日實作完成，未部署——待端對端實機驗證）

### 動機

每題其實有四個答案狀態：系統儲存值（`savedContent`←名冊母表該人該欄）、上次送出值
（`lastInput`←紀錄表該主鍵最後一列，`pos+5` 偏移）、正在填的值（`value`）、
localStorage／線上 `_draft` 草稿備份（登入時疊回 `value`）。現況六個問題：

1. **FormField 兩行唯讀佔版面**（FormField.vue:23-61）：每題永遠顯示「[系統原本儲存的答案]」
   「[你上次輸入的答案]」兩行，空值也掛標籤，三十題就是六十行重複文字。
2. **草稿疊回是隱形的**：優先權最高的狀態（暫存 queue 蓋 `value`）反而沒有任何視覺標示，
   使用者分不清輸入框裡的值是自己剛打的還是草稿還原的。
3. **送出前無差異確認**：使用者親簽前看不到「這次送出跟上次差在哪」。
4. **檔案欄重登被迫重傳**：readRecord 對檔案欄硬設 `value=""`（Code.js:1664），writeRecord
   對空值反而擋（nullable「原本有資料不可清除」1948-1963、must「必需要有值」1965-1968），
   沒有沿用舊檔的通道，使用者反映擾民。
5. **安全缺口**：檔案欄 fileID 由前端傳、後端原樣落地無歸屬驗證（Code.js:1988→2212），
   與簽名的 `resolveSignatureSources_` 伺服器裁決模型相反。根因＝上傳的 fileID 從來沒地方登記、
   後端無從驗證。本 Phase 用 **`_file` 上傳登記表**補掉：「沿用舊檔」走哨兵＋伺服器裁決、
   「新上傳」writeRecord 時對照登記表驗歸屬。
6. **頂部格式狀態 el-tag 太吵**（FormField.vue:8-10）：一題一個「已回答／未回答」，
   且長問卷裡題與題的視覺邊界不清。

### 定案表

| 決策點 | 選擇 |
|---|---|
| UI 骨架 | 每題一條**答案來源 `el-segmented`**（FieldValueSwitch）：預設值／你上次的／暫存／你現在填的，**切換即自動帶入該來源的值**；沒有值的來源不長出選項；「你現在填的」永遠列出但使用者真的動手前 disabled；現有兩行唯讀文字移除（唯讀展示欄 C-T/C-F/C-S 改為直接顯示值，不進切換器） |
| 「你現在填的」怎麼記 | `markUserInput()`：使用者一動手（打字/選單/滑桿/上傳/多選/郵遞區號/「無資料」鈕）就把當下的值存進 `column.userInput`、`column.source='user'`——**切去看預設值再切回來不會弄丟自己填的東西** |
| 格式狀態標籤 | 頂部 el-tag 移除，改每題**左側狀態邊界條**：一條狀態色細線（撐滿題高＝題與題的視覺界線）＋頂端一組 FA 標記圖示（填答狀態＋「與上次送出不同」`fa-pen`），文字說明走 tooltip 不佔版面 |
| diff 元件 | 從 scoringSystem-cf 搬 `RankingComparison.vue` 改造成 `DiffText.vue`（`diff@9` createTwoFilesPatch ＋ `diff2html@3.4.56`），手機 <768px 自動切 line-by-line、桌機 side-by-side |
| diff 基準 | 預設「你上次的」（無紀錄自動退回預設值），可切「預設值」；切換用 **el-segmented**（與題目上的來源切換器同一種控制項，不用 el-switch） |
| diff footer | 兩顆按鈕**各半寬**，比照填問卷 drawer 的 `.formFooter__buttons`（次要「回去修改」靠前、主要「繼續下一步」靠後） |
| diff 流程 | authMod 驗證通過後、簽名/確認 drawer 之前**必經**；**零差異自動跳過**不打擾 |
| 沿用舊檔 | **哨兵＋伺服器裁決**：前端只送哨兵常數（絕不傳舊 fileID），後端從該使用者（claims.pkey）紀錄表最後一列查 fileID；**不 fallback 名冊**（名冊存檔名片段非 fileID，模糊搜歸屬無保證）；查無整筆擋下報錯 |
| `_file` 登記表 | draftSheetID 試算表新增 `_file` 分頁（比照 `_logins`/`_draft`：純 append、凍結人類可讀表頭、對 reader 惰性、永不刪列）；saveFile 成功後 appendRow 登記；writeRecord 收到新上傳 fileID 時驗歸屬，驗不過整筆擋下 |
| 暫存來源 | `column.draftOrigin={val,source}`（columnPrep／tempQueue 疊回時標，值是**格式轉換之後**的最終形式；同時 `column.source='draft'` ＝登入後切換器一進場停在「暫存」）——切回「暫存」拿得到原本疊回的值 |

### 工作項目

**新增檔案**

- `src/utils/sentinels.js`：哨兵常數 `REUSE_LAST_FILE = '__SM_REUSE_LAST_FILE__'`（獨立檔避免
  columnRules／fieldChips／tempQueue 循環 import）。機器味字串，與會落地的中文哨兵
  「無資料」「不提供資料」語意分家：此哨兵是**傳輸層指令、絕不落地**，進 pureData 前必被
  替換成真 fileID（另見 issue.md「三哨兵關係」）。
- `src/utils/fieldSources.js`：答案來源的選項導出與帶入——`buildSourceOptions(column)`
  （沒值的來源不長選項；'user' 永遠列出、`hasUserInput` 為 false 時 `disabled`）、
  `currentSource(column)`（以 `column.source` 為準；沒切過時值＝savedContent 回推 'saved'、
  否則 'user'）、`applySource(column, kind)`（**切換即帶入**：檔案欄的 last 寫哨兵、draft 寫暫存
  當時記下的決定；其餘走 `coerceSourceValue`）、`markUserInput(column)`（把當下的值存進
  `column.userInput`、`source='user'`）。`coerceSourceValue` 的 per-format 轉換：
  T/I/M/N/E/P/X 直塞＋`replace(/^📝/,'')` 防呆（savedContent 來自名冊可能殘留前綴）；
  S 直塞交給 validateColumn 標紅（不吞掉，讓使用者看見不合法）；U 走選項交集過濾（把
  columnPrep 該段抽成 `filterMultiValue(column, raw)` 共用，columnPrep 改呼叫它）；
  L `parseInt`（轉不出數字的來源不長選項）。帶入後一律 `validateColumn(column, columnDb)`。
- `src/utils/submitDiff.js`：`buildDiffText(columns, mode)`（一題【題名】＋值行；X 多行原樣逐行、
  U 每選項一行、L `String()`、空值輸出「（未填）」佔位讓「有值→清空」在 diff 可見）、
  `baselineValue(column, mode)`（mode='last' 時 `lastInput === undefined` 退回 savedContent）、
  `hasAnyDiff(columns, mode)`（文字側逐欄 normalize 比對＋檔案側「有新上傳（value 非空非哨兵）」
  算差異、哨兵不算；只收 F-type 非檔案欄進文字 diff，C/G 排除——沿用 authMod 的 ignoreCDB 過濾）、
  `buildFileComparison(columns)`（前後檔案 URL 對照清單）。
- `src/components/FieldValueSwitch.vue`：答案來源切換器。props `column`/`columnDb`/`enableModify`；
  `el-segmented` 的 `v-model` 綁 computed（get＝`currentSource`、set＝`applySource`＋`validateColumn`），
  `:options` 綁 `buildSourceOptions`（含 disabled）；**只有一個選項時整條不顯示**（沒有版本可切）。
  旁邊掛「與上次送出不同」warning tag（`differsFromLast`，唯讀時不顯示）。
  檔案欄：值進不了輸入框，切換器下方直接顯示該來源的檔案連結（沿用上次／你這次上傳的／你上次提供的）；
  「暫存」來源另附一行說明（本機暫存／雲端暫存／匯入的暫存檔＋「線上暫存不代表最終結果」）。
- `src/components/DiffText.vue`：RankingComparison.vue 搬移改造——props 改
  `oldText/newText/oldTitle/newTitle` 兩段純文字，刪 rankingsToText 與 TS 註記；
  `outputFormat` 依 matchMedia 768px 切換（監聽比照 CollapsibleControls：addEventListener
  ＋Safari <14 fallback addListener、onBeforeUnmount 移除）；刪
  `import 'diff2html/.../diff2html.min.css'` 改 index.html `<link>`；原元件寫死的
  `#d4edda/#f8d7da` 換配色表變數（`--el-color-success-light-9`/`--el-color-danger-light-9`，
  不足先加 colors.config.js）；**diffHtml 輸出過 DOMPurify 再 v-html**（全站紅線）。
- `src/components/SubmitDiffDrawer.vue`：主流程一步——btt、size 100%、`with-header=false`、
  `body-class="drawer-flow-body"`、`.drawer-flow-title`「送出前確認」；比對基準用 **el-segmented**
  （「你上次的」／「預設值」，value 對應 submitDiff 的 mode）；檔案對照區在文字 diff 下方
  （前＝基準 URL el-link；後＝新上傳 URL／「沿用上次的檔案」＋同 URL／「（無檔案）」）；
  `<template #footer>` 的 `.formFooter__buttons` **兩顆各半寬**（比照填問卷 drawer：
  info「有地方要改，回去修改」emit back＋primary「我核對過了，繼續下一步」emit confirm；
  App.vue 的 `.formFooter__buttons` 樣式是 scoped，本元件自帶一份同規格的）。

**修改檔案**

- `src/components/FormField.vue`：
  - 刪 23-61 兩行唯讀區；**唯讀展示欄（type=C）改為直接顯示值**（C-S 計算結果／C-T 名冊文字／
    C-F 檔案連結）——它們沒有「答案來源」可切，不進切換器。作答欄（type=F）掛
    `<FieldValueSwitch>`；檔案上傳鈕三態文案（`value===哨兵`→「(沿用上次檔案)」／非空→
    「(已上傳)」／空→「(無上傳)」）。
  - 使用者動手的入口一律 `markUserInput()`：輸入元件的 `@change`（走 `validate()`）與
    「無資料」雙態鈕（`toggleNoData`）。App.vue 的三個程式塞值路徑同理——`applyFileUpload`
    （新上傳）、`applyMultiSelection`（多選）、`queryPC`（郵遞區號按鈕）。
  - **刪頂部狀態 el-tag（8-10 行）**，根容器改左右兩欄 flex：左欄＝狀態邊界條（窄條 ~18px：
    頂端 FA 圖示依 statusDetector 的 status 對應 `fa-circle-check`／`fa-circle-exclamation`／
    `fa-circle-half-stroke`／`fa-circle-dot`，下接一條 3px 細線 `flex:1` 撐滿題高、
    `background: currentColor` 與圖示同色；顏色走配色表變數如 `--el-color-success-dark-2`，
    不寫死 hex；狀態文字掛 el-tooltip＋`aria-label`）；右欄＝原有內容。M-C 說明欄與 G 分組欄不掛
    （非作答題）；statusDetector 沿用不改（僅加哨兵一條，見 columnRules）。
- `src/App.vue`：authMod 成功分支（961-1000 的簽名/確認二分，含 refreshInvites 與
  rebuildSignatureUI）抽成 `proceedAfterDiff()`；authMod 改為驗證通過後
  `hasAnyDiff(ignoreCDB,'last')` 判斷——零差異直接 `proceedAfterDiff()`、有差異關 columnDialog
  開 `diffDrawer`（新 reactive）；SubmitDiffDrawer `@confirm`→關 diff 開 proceedAfterDiff、
  `@back`→關 diff 回 columnDialog；`handleTokenExpired` 補關 diffDrawer；
  **confirmDialog／signatureDialog 順序內容完全不動**，只在前面插一層。
- `src/utils/columnPrep.js`＋`src/utils/tempQueue.js`：疊回草稿後設
  `column.draftOrigin={val,source}`＋`column.source='draft'`（L 欄在 parseInt **之後**設，
  切回「暫存」才拿得到正確形式的值；檔案欄分支也設）；`applyQueueToColumns(queue, columns, source)`
  加第三參數（預設不傳不壞），useDraft `applyOnlineDraft` 傳 `'online'`、TempTransferDrawers 匯入傳
  `'import'`、columnPrep 登入疊回標 `'local'`；`buildTempQueue` 不收 draftOrigin/userInput/source
  （只收 id/val/url/isFile）。
- `src/utils/columnRules.js`：statusDetector 加一條 `value === REUSE_LAST_FILE → '沿用上次的檔案'`
  （常數自 sentinels.js import，無循環）。
- `src/Code.js`：
  - 頂部同字面哨兵常數 `REUSE_LAST_FILE_SENTINEL`；新私有純函數
    `latestRecordRowFor_(recordArr, pkeyValue)`（比照 readRecord 的 userRecords 邏輯取該主鍵
    最後一列）與 `resolveReuseFileId_(userRecord, pos)`（`pos+5` 取 fileID、無效回 null）；
    writeRecord_ 檔案欄分支（現 1987-1988）遇哨兵→惰性讀紀錄表一次→裁決替換成真 fileID，
    查無 `proceedWrite=false`＋錯誤「找不到你先前上傳的檔案，請重新上傳」；nullable/must 檢查
    天然放行（哨兵非空）不需改；非檔案欄被竄改送哨兵→走各 format 正常格式檢查被擋，不需特判；
    郵件 csvOutput 在替換後拿到真 fileID 天然正確。**readRecord 不改**（檔案欄 value 維持清空，
    沿用＝顯式動作，避免使用者不知情重送舊檔）。
  - **`_file` 上傳登記表**：`fileSheet_()` 惰性建分頁（比照 `_logins`，建分頁權只在寫入路徑
    ＝saveFile）；欄位記 **column.id 不記 pos**（pos 隨對照表單插欄/搬欄位移，舊登記列會對到別的
    欄位）；凍結表頭 `FILE_HEADER`（人類可讀、字面值永不等於真實假名/fileID、對 reader
    惰性）；saveFile_ 成功建檔後 appendRow：`[ms 時間, referSSID, pkey 假名
    (deriveDraftKey_('id', referSSID, pkey)，與 _draft A 欄同源、表面去識別化), 欄位 ID,
    fileID, mimeType]`——draftSheetID 未設則靜默不記（比照 `_logins`）。
  - **writeRecord_ 新上傳 fileID 驗證**：檔案欄 value 非空、非哨兵時，
    `verifyUploadedFileId_(referSSID, pkeyPseudo, pos, fileID)` 查 `_file` 有無同
    (referSSID, pkey 假名, fileID) 登記列（pos 一併核對）；查無時 fallback 比對該使用者紀錄表
    最後一列同欄 fileID（與哨兵裁決同源，涵蓋登記表上線前的舊暫存值）；兩者皆無→
    `proceedWrite=false`＋錯誤「檔案來源無法確認，請重新上傳」。draftSheetID 未設→跳過驗證
    維持現行為（誠實邊界）。讀表成本：`_file` 與紀錄表各惰性讀一次、整筆 writeRecord 共用。
- `vite.config.js`：CDN_IMPORT_MAP 加 `diff`（esm.sh diff@9）、`diff2html`（esm.sh 3.4.56）；
  external 由 imports keys 導出自動生效。
- `index.html`：加 diff2html CSS `<link>`（jsDelivr，版本與 import map 兩處同步、比照
  element-plus 註解互指；落實時 curl 驗證路徑 200）。
- `package.json`：dependencies 加 `diff`、`diff2html`（dev 模式 Vite 從 node_modules 解析必須裝；
  新套件已於 2026-07-14 討論拍板）。

**測試（Vitest）**

- 新 `tests/submitDiff.test.js`：buildDiffText 各 format（單行/X 多行/U 逐選項/L 數字/空值佔位/
  📝 剝除）、baselineValue 退回、hasAnyDiff（零差異／新上傳算差異／哨兵不算／C-G 排除）。
- 新 `tests/fieldSources.test.js`：`coerceSourceValue` 各 format（U 交集、L parseInt、📝 防呆）、
  `buildSourceOptions`（沒值的來源不長選項、'user' 沒填過 disabled、檔案欄無「預設值」選項）、
  `applySource`（切換即帶入、檔案欄寫哨兵、**切走再切回 'user' 不弄丟 userInput**）、
  `currentSource` 回推、**哨兵常數前後端字面一致**（讀 Code.js 原始碼 assert，比照 draftChunks 讀源測法）。
- 新 `tests/fileSentinel.test.js`：inviteRpc 的 new Function＋GAS stub 模式——兩個純函數
  （多列取最後、pos+5、空值/null）＋writeRecord 整合（哨兵替換落 pureData、查無擋下、非檔案欄
  送哨兵被格式檢查擋）＋`_file` 驗證（登記命中放行、fallback 紀錄表命中放行、兩者皆無擋下、
  draftSheetID 未設跳過、saveFile 登記 appendRow 內容）。
- 既有：columnPrep.test.js 補 draftOrigin＋source='draft' 斷言、tempQueue.test.js 補 source 參數與
  哨兵 case（哨兵進 localStorage 暫存是刻意：使用者做了「沿用」這個決定，hasFilledData 視為有暫存）；
  inviteRpc 不動。

**文件同步（實作時）**

plan/struct.md（新元件×3／新 utils×3／`_file` 分頁）、plan/dataformat.md（`_file` 欄列語意）、
plan/security.md（fileID 歸屬驗證防線）、CLAUDE.md（套件表加 diff/diff2html、安全提醒段補 `_file`）、
plan/issue.md（「三哨兵關係」一節）。

### 驗證（2026-07-14 實作完成）

- `npm run lint` 淨（三新元件＋FormField/App.vue 模板改動）＋`npm test` **396 綠**
  （23 檔；新增 submitDiff 14／fieldSources 18／fileSentinel 15，columnPrep／tempQueue 各補案例）＋
  `npm run build` 通過（**174.1 KB**；diff/diff2html 走 import map 未進 bundle，dist 內確認為
  `import{createTwoFilesPatch as ae}from"diff"` 的裸名 import）。
- **無頭 Chromium 實測**（headless shell，repro 頁載入與正式版同一組 CDN URL）：
  - **diff**（esm.sh 的 diff@9.0.0／diff2html@3.4.56／dompurify，jsDelivr 的 diff2html CSS）：
    桌機 `side-by-side`／手機 `line-by-line` 兩種 outputFormat 都渲染成功、增行 6／刪行 4、
    DOMPurify 後無 script 殘留、改過的行與新增的多選項都看得到。**ALLPASS**。
  - **答案來源 el-segmented**（element-plus 2.14.2）：四個選項標籤正確、「你現在填的」打字前
    `is-disabled`／打字後解鎖、登入後停在「暫存」、點「預設值」值自動帶入、切到「你上次的」再切回
    「你現在填的」**保留使用者填的內容**。**ALLPASS**。
- **待人工（實機）驗證**：
  - 來源切換器：沒值的來源不長選項、切換即帶入各 format（U 多選、L 滑桿、S 下拉）、
    手機上四個選項不撐爆版面。
  - 左側狀態邊界條：圖示隨驗證狀態變化（未答/已答/格式錯）、改過的題多一個 `fa-pen` 標記、
    tooltip 在手機可點出、題與題邊界清楚。
  - diff drawer：零差異自動跳過、基準 segmented 切換、檔案前後對照三態、footer 兩鈕各半寬。
  - 檔案欄：重登→切「你上次的」（切換器下方顯示「沿用上次上傳的檔案」）→送出成功且紀錄表落
    **真 fileID**（非哨兵）；新上傳→`_file` 出現登記列→送出放行；`_file` 分頁自動建立且表頭凍結。

### 部署順序（本 Phase 特有，寫在前面免踩雷）

**先部署後端再換前端**：舊 Code.js 會把哨兵當 fileID 原樣落地。順序＝gpush 新 Code.js →
測試部署驗證 → 再換新前端。

### 誠實邊界

- diff 只比文字不比檔案內容（檔案走前後 URL 對照區）。
- 「你現在填的」在使用者動手之前是 disabled——這是刻意的：沒動過手就沒有「自己填的版本」可回。
- `_file` 驗證只在 draftSheetID 有設時生效；未設＝維持現行為，歸屬缺口仍開（比照 `_logins`
  靜默降級）。
- 登記表上線前上傳、且不在紀錄表最後一列的 fileID 會被擋（要求重傳，一次性過渡成本）。
- CDN 風險同既有取捨：diff2html JS 掛掉 diff 區白（不擋送出流程本身）、CSS 掛掉只醜不擋功能。

---

## Phase 24：`_file` 登記表截止後清理＋登記競態補鎖（2026-07-17 設計定案；同日實作完成，未部署——待端對端實機驗證）

### 動機

`_file` 上傳登記表（Phase 23）是純 append、永不壓縮的表，且坐在熱路徑上，三個問題：

1. **送出延遲隨歷史上傳總量線性成長**：`writeRecord` 每遇新上傳的檔案欄就 `fileLogRows_()`
   `getDataRange().getValues()` **整表讀**（Code.js:2088，惰性快取只在單次 submit 內生效）——
   使用者按「送出」的當下付這個錢。
2. **重建對它白做工**：`rebuildDraftSpreadsheet_` 的分頁名分派只認 `_invites`／`_draft`，
   `_file` 走「認不得原樣複製」分支（Code.js:823-824），每次重建整份讀＋整份 bulk setValues
   搬運、毫無壓縮效果；表越大重建越慢、ScriptLock 鎖窗越寬。且 `draftRebuildMinRows` 門檻
   計數把 `_file` 列全算進去（連表頭都被當資料列），`_file` 大了會持續觸發重建。
3. **登記無鎖競態**：`appendFileLog_`（Code.js:2486-2491 呼叫處）不上 ScriptLock，重建期間
   （讀表快照 → 翻 `draftSheetID` 之間，bulk setValues＋flush＋sanity check 可達數十秒）
   的上傳登記會 append 進舊表、不被搬進新表——該使用者送出第一次的新檔會被擋（可自救重傳，
   但體驗差、原檔成 Drive 孤兒）。Code.js:853「寫入點皆鎖內 open」的註解保證自 Phase 23 起
   不完全成立。

### 為什麼清理鍵是「問卷截止」而不是列的新舊或時間

- **「每欄留最新一列」不安全**：使用者可能上傳 A 檔後又傳 B 檔，送出時透過答案來源切換器
  （Phase 23）選回暫存裡的 A——壓掉 A 的登記列，送出就被擋。
- **「留最近 N 天」不安全**：長期填寫者的草稿裡可能躺著幾天前上傳、還沒送出的 fileID，
  TTL 一清反而製造誤擋。
- **「問卷截止後清」安全**：`writeRecord` 對過期問卷本來就整筆擋下（「表單已過時」，
  Code.js:2444 同款判斷），截止日過了的 referSSID 其登記列永遠不會再被查到。
  再加 7 天緩衝，涵蓋管理者小幅回調截止日的情況。

### 定案表

| 決策點 | 選擇 |
|---|---|
| 清理時機 | **只在 `rebuildDraftSpreadsheet_` 離線重建時做**（守禁刪列鐵律，不線上刪列），`_file` 從「認不得原樣複製」分支獨立出來 |
| 清理規則 | `now > 該列 referSSID 的問卷截止日 + 保留期` 的列整批丟；其餘照抄 |
| 保留期 | ScriptProperties **`fileLogRetentionDays`**（天），未設或非正整數退回預設 **7**；reader `fileLogRetentionMs_()` 比照 `inviteTtlMs_`／`draftRebuildMinRows_` 寫法 |
| fail-safe | referSSID 在母表**查無** → 保留；截止日 parse 出 NaN → 保留；表頭列照舊惰性跳過（沿用「認不得就不動」哲學） |
| 錯誤文案 | `"：檔案來源無法確認，請重新上傳"`（Code.js:2100）→ **`"：你先前上傳的檔案已失效，請重新上傳"`**（使用者看得懂該幹嘛；避開「暫存」一詞防與線上草稿撞詞）。哨兵路的 `"：找不到你先前上傳的檔案，請重新上傳"` 不動（查紀錄表，與 `_file` 清理無關） |
| 競態補鎖 | `appendFileLog_` 的 append 包 ScriptLock `waitLock(10000)`（比照 saveDraft）收進同 Phase |

### 實作規格

1. **純函數 `compactFileRows_(rows, deadlineByRefer, nowMs, retentionMs)`**（比照
   `compactInviteRows_`，不碰 GAS 全域、可 vitest）：
   - 跳過表頭列（首格 === `FILE_HEADER[0]`，由呼叫端補回）；
   - 每列取 B 欄 referSSID 查 `deadlineByRefer`：查無 → 保留；`parseInt` 截止日得 NaN → 保留；
   - `nowMs > 截止日 + retentionMs` → 丟棄，否則原樣保留（快照忠實，不改欄位）。
2. **重建分派新增分支**（Code.js:817-825）：`name === FILE_SHEET_NAME` 時
   `outRows = [FILE_HEADER].concat(compactFileRows_(values, deadlineByRefer, now, fileLogRetentionMs_()))`、
   `frozen = true`。`deadlineByRefer` 在 sheets.forEach 前建一次：讀 listSheetID 母表 A:O，
   B 欄（index 1）referSSID → D 欄（index 3）截止日 ms。
3. **`fileLogRetentionMs_()`**：讀 `fileLogRetentionDays`，未設或非正整數退回 7，回傳
   `天 * 86400000`。
4. **`appendFileLog_` 補鎖**：append（含建分頁）包 `LockService.getScriptLock()` +
   `waitLock(10000)`，`finally` release；waitLock 逾時拋錯由 saveFile_ 既有 try/catch 接住 →
   console.error、上傳照常（維持「登記失敗不擋上傳」）。修完 Code.js:853「寫入點皆鎖內 open」
   的註解保證重新成立。
5. **門檻計數順手修**（Code.js:793）：totalDataRows 的表頭判斷補 `FILE_HEADER[0]`
   （`_logins` 的表頭常數同理一併補——實作時確認常數名）。
6. **測試**：vitest 新增 `compactFileRows_`——保留期邊界（截止+7 天前後各一）、referSSID
   查無保留、NaN 截止保留、表頭跳過（比照既有 `compactInviteRows_` 測試的 stub 載入方式）。
7. **文件同步**：README ScriptProperties 表（草稿 GAS 專案那張，`draftRebuildMinRows` 附近）
   補 `fileLogRetentionDays` 一列；CLAUDE.md「Sheets 寫入規範」段 rebuild 描述（「其餘分頁
   原樣複製」多了 `_file` 例外）＋安全提醒 Phase 23 條目補清理規則與新錯誤文案。

### 誠實邊界

- 稽核不遺失：舊表整份改名搬備份資料夾，被清列的完整歷史在備份檔（同 `_invites` 壓縮說詞）。
- 清理以重建當下讀到的截止日為準：管理者事後**大幅延長**已截止問卷，期間被清掉登記的
  未送出檔案會被要求重傳（fallback 查紀錄表仍在，曾送出過的檔無感）；+7 天緩衝只涵蓋
  小幅回調。
- 補鎖後登記要等鎖，重建期間的上傳登記會等鎖釋放寫進**新表**；waitLock 逾時仍可能漏登記
  （降級路徑不變：fallback 或要求重傳），只是把窗口從「整段重建」縮到「逾時 10 秒」。
- 熱路徑仍是整表讀，本 Phase 靠「表不再無限長」控成本，不改讀取結構（游標化留待真的痛再說）。

### 驗收

- `npm run lint`、`npm test` 全綠。
- 手動跑 `rebuildDraftSpreadsheet()`：`_file` 中已截止＋逾保留期問卷的列消失、
  未截止／查無 referSSID 的列原樣保留、表頭凍結；重建 summary 列數合理。
- 送出流程：新上傳照常放行；竄改 fileID 被擋且錯誤訊息為新文案。

---

## Phase 25：email 紀錄搬進暫存表 `_email` 分頁——emailLog property 退役＋五種信全記（2026-07-17 設計定案；同日實作完成，未部署——待端對端實機驗證）

### 動機

寄信紀錄現在走獨立試算表（ScriptProperties `emailLog`），三個問題：

1. **不在打包機制裡**：`rebuildDraftSpreadsheet_` 的備份/重建只涵蓋 draftSheetID 試算表，
   emailLog 表是編制外孤兒。
2. **零讀取卻要多養一個 property**：全 Code.js 對 emailLog 只有兩處 appendRow（Code.js:995、
   2386），零讀取、tools/ 也不碰——純寫入稽核日誌，跟 `_logins` 同性質，理應同一套處理。
3. **漏記＋欄位太瘦**：五個寄信點只記兩種（簽名邀請信、填寫結果回條），OTP 驗證碼信
   （Code.js:1133）、登入異常警示信（1390）、掃描警報信（1535）都沒記——README「記錄系統
   寄出的每封信」的宣稱不成立。且現有 4 欄把用途混在表單名字串裡、無 referSSID、無寄送結果、
   無配額水位（免費 GAS 每日 100 封，大批邀請前無耗盡預警數據）。

### 定案表

| 決策點 | 選擇 |
|---|---|
| 落地位置 | draftSheetID 試算表新分頁 **`_email`**，`appendEmailLog_` 完全比照 `appendLoginLog_`（Code.js:1368-1375）：純 append、找不到分頁自建＋appendRow 表頭＋凍結首列、**不上鎖**（比照 `_logins` 哲學；重建窗口寫進舊表的列留在備份檔，反正線上零讀取） |
| 降級 | draftSheetID 未設 → **靜默不記，信照寄**（登記不在寄信成敗路徑上）；不 fallback 舊 emailLog 表 |
| 補記範圍 | **五種信全記**：`invite`／`otp`／`receipt`／`throttleAlert`／`scanAlert` |
| emailLog property | **退役**：程式碼移除兩處引用，README 表與 plan/dataformat.md 同步；舊試算表留作歷史檔案，不搬移不轉換 |
| 重建端 | **零改動**——`_email` 非 `_invites`/`_draft`/`_file`，自動落入「認不得原樣複製」分支，跟著打包備份；不做截止清理（永久稽核日誌，同 `_logins`） |

### `EMAIL_HEADER`（8 欄，表頭凍結、對 reader 惰性）

| 欄 | 內容 |
|---|---|
| A `timestamp 寄信時間(ms)` | ms timestamp（全系統慣例） |
| B `referSSID 問卷表ID` | 比照 `LOGIN_HEADER`；警報信也帶所屬 refer（scanAlert 一封涵蓋多 refer 時記彙總字串或留空，實作時擇一並註明） |
| C `type 信件類型` | enum：`invite`／`otp`／`receipt`／`throttleAlert`／`scanAlert` |
| D `subject 信件主旨` | 實際主旨（含表單名、簽名欄名等人讀資訊） |
| E `recipient 收件信箱` | 收件者；警報信＝管理者信箱 |
| F `pkey 關聯主鍵值(明文)` | 明文，保護邊界同 `_logins`/`_invites`＝draftSheetID 永不分享；OTP 信記邀請所屬填寫者主鍵、警報信留空 |
| G `result 結果` | `ok` 或錯誤訊息——`sendEmail` 拋錯時先 append 失敗列再維持原本錯誤行為（現在拋錯＝整個 RPC 炸掉零紀錄） |
| H `quotaLeft 寄後剩餘配額` | 寄後 `MailApp.getRemainingDailyQuota()`——配額耗盡預警的原始數據 |

**不記**：OTP 碼、邀請碼、信件內文（回條內文含填寫結果 CSV，記了＝把答案個資複寫進暫存表，
違反 Phase 20「能開暫存表也看不到內容」的去識別化方向）。

### 實作規格

1. 常數 `EMAIL_SHEET_NAME = '_email'`、`EMAIL_HEADER`（上表）。
2. `appendEmailLog_(referSSID, type, subject, recipient, pkey, result, nowMs)`：比照
   `appendLoginLog_`；quotaLeft 在函數內自取 `MailApp.getRemainingDailyQuota()`（失敗記空字串）。
3. 統一「寄信＋登記」helper：`sendLoggedEmail_(...)` 之類——內部 try/catch 包 `sendEmail`，
   成功 append `ok` 列、失敗 append 錯誤列後 **rethrow**（維持呼叫端原本的錯誤行為）；
   登記本身失敗只 console.error 不擋流程（比照 `appendFileLog_` 呼叫端）。五個寄信點
   （Code.js:986、1133、1390、1535、2385）全改走 helper；警報信兩點注意別把登記失敗變成
   警報寄不出去。
4. 移除兩處 `appProperties.getProperty('emailLog')`（Code.js:995-996、2383-2388 的 append 段）。
5. **文件同步**：README ScriptProperties 表刪 `emailLog` 列（或標退役＋說明歷史表留存）、
   補「`_email` 分頁」說明；plan/dataformat.md 的 emailLog 提及同步；CLAUDE.md 安全提醒
   視需要補一句（`_email` 明文個資，邊界同 `_logins`）。
6. **測試**：helper 若含可抽純函數（組列邏輯）進 vitest；GAS 全域（MailApp）以 stub 方式
   比照既有 Code.js 測試。

### 誠實邊界

- `MailApp.sendEmail` 是 void：**message-id、送達/退信狀態、開信紀錄都拿不到**，`result=ok`
  只代表「GAS 受理」不代表送達。
- 不上鎖＝重建窗口內寄的信，其紀錄列留在備份檔而非新表（線上零讀取，可接受；同 `_logins`）。
- draftSheetID 未設的部署完全沒有寄信紀錄（信照寄）——比照 `_logins`/`_file` 的靜默降級，
  README 寫明。
- 舊 emailLog 試算表的歷史資料不搬——查舊紀錄回舊表，新舊以部署日切分。

### 驗收

- `npm run lint`、`npm test` 全綠。
- 實機：填寫送出→回條寄達＋`_email` 出現 `receipt` 列（8 欄齊）；發簽名邀請→`invite` 列；
  OTP 流程→`otp` 列；draftSheetID 清空→信照寄、無紀錄、無錯誤。
- 全 codebase `grep emailLog` 只剩文件裡的退役說明。

---

## Phase 26：「查詢我填答了沒」需認證的唯讀查詢＋`LatestDialog` 死碼退役（2026-07-30 設計定案；同日實作完成，未部署——待端對端實機驗證）

### 動機

1. **流程不明顯**：要知道「我到底送出了沒」，唯一路徑是走完整登入（`readRecord`）——但登入成功
   會直接把人丟進填寫問卷的 drawer（`columnDialog`），填答狀態那條 el-alert 混在整份問卷上方。
   使用者只想查一次「填幾次、最後何時、簽名長怎樣」，不想被推進填寫流程。
2. **舊查詢是死碼＋沒認證**：`LatestDialog.vue` 只有 App.vue 的 `defineExpose({ viewLatest })`
   保留函式，模板零按鈕呼叫（元件註解自承「目前列表頁按鈕停用中」）。它獨佔的 `duplicateSubmits`
   **不驗身分**——知道別人的主鍵值就能查別人填過沒；`latestSubmits` 則把最後填寫者的遮罩主鍵
   吐給所有人。既然要做需認證的版本，舊的兩支一併退役。

### 定案表

| 決策點 | 選擇 |
|---|---|
| 入口 | 登入 drawer 內原本「查看填答率統計」那一列**切成兩顆並排按鈕**（統計／查詢我填答了沒），窄螢幕 flex-wrap 疊起 |
| 認證欄位 | **沿用上方 authDB 已填的欄位**，不重畫一份輸入框；按鈕 `:disabled="checkAuth()"`（與登入鈕同一套空值/格式檢查），Gmail 主鍵模式下值由 `loginGmail` 取得 |
| 開放條件 | **與登入同規則**：名冊 O 欄「開放進入」非「是」一律拒絕；已截止（dueDate 過）仍可查（比照登入的檢視模式）——查填答紀錄正是截止後最想知道的事 |
| 防線 | **認證骨架完全沿用 `readRecord_`**：`checkLoginThrottle_` → `authRecord` → `recordLoginAttempt_`（`_logins` 稽核＋冷卻計數＋per-refer 橫向警報照走）。不可另開沒有防線的認證路徑，否則成為 Phase 21 防枚舉的旁路 |
| 回傳範圍 | 次數／每次送出時間／最後一次時間與是否為修改／最後一次紀錄列上的簽名圖。**不發 token／draftKeys**（這支不寫任何東西、不需 session），不回主鍵值、不回答案內容 |
| 舊 RPC | `duplicateSubmits`／`latestSubmits`／`LatestDialog.vue`／`viewLatest`／`pkeyName` 全部移除 |

### 實作規格

1. **後端** `mySubmitStatus(referSSID, recordSSID, auth)`（擺在 `duplicateSubmits` 原址，`logged_` 包起）：
   冷卻被擋回 `{ throttled, cooldownSeconds }`（與 `readRecord_` 同形狀，前端共用倒數說法）；
   `authRecord` 未過回 `false`；O 欄非「是」回 `false`；主鍵值一律 `draftKey_` 伺服器端判定、
   `getUserRow` 確認在名冊；簽名走既有私有函數 `signatureDataUrl_`（**絕不做成收 fileID 的 RPC**）。
   回 `{ length, lastTick, modified, history:[{tick,modified}], signatures:[dataURL], hasSignatureSlot }`。
2. **純函數** `summarizeUserRecords_(recordArr, pkeyValue)`：紀錄表欄位語意比照 `latestRecordRowFor_`
   （A=tick、B=modified、C=主鍵值、D=簽名 fileID 以 `;` 串接）；`signIDs` 只取最後一列、濾空值，
   呼叫端才轉 data URL（純函數不碰 GAS 全域，可 vitest）。
3. **前端** `src/components/MyStatusDrawer.vue`：`direction="btt" size="100%"` ＋ `.drawer-flow-title`
   （現行彈窗規範）；`defineExpose({ open })`，`open(auth)` 收 App 傳來的 `plainClone(authDB.value)`。
   **必掛 loading 小遊戲**（`beginLoading('查詢你的填答紀錄中')` ＋ `finally endLoading()`）——
   這支要驗身分＋掃整份紀錄表＋逐張讀 Drive 簽名圖，等待時間與 `compareSheets` 同級。
   顯示三塊：總結 alert／`el-timeline` 每次送出時間（超過 5 次只列最近 3 次、其餘收進 `el-collapse`）／
   最後一次的簽名圖（標題取 `allSignNames`，已截止問卷該陣列被 `getQList_` 清空 → 退回「簽名 N」）。
   關閉清空結果，避免殘留上一次查詢。
4. **App.vue**：`viewMyStatus()` 三行（比照 `viewStat()`）；`.login-query-row` 兩顆按鈕
   `flex: 1 1 240px`；移除 `LatestDialog` import／元件／`viewLatest`／`defineExpose`／`pkeyName`。
5. **測試** `tests/mySubmitStatus.test.js`（9 例）：`summarizeUserRecords_` 的無紀錄／多筆順序／
   signIDs 切割，以及 `mySubmitStatus_` 的認證通過內容（含「回傳 JSON 不含主鍵值、無 token/draftKeys」）、
   認證失敗記 `_logins`、連錯滿 `loginFailMax` 後回 throttled 且該次不進 `_logins`、O 欄=否拒絕、
   無簽名格時 `hasSignatureSlot=false`。

### 誠實邊界

- 這支與登入共用同一組冷卻計數：**在這裡連錯也會鎖住登入**（刻意——不然它就是繞過防線的第二扇門）。
- `compareSheets` 語意未動（仍是不需認證的群組填答率），只改它所在那一列的 UI。
- 簽名圖只取**最後一次送出**那列的 fileID；歷史各次的簽名不回（紀錄表舊列的 fileID 仍在，但沒有
  「回看每次簽名」的需求，多讀 Drive 只會更慢）。

### 驗收

- `npm run lint`、`npm test`（417 綠）、`npm run build` 全過。
- 實機：填對認證欄位 → 按「查詢我填答了沒」→ 次數／每次時間／簽名正確且**沒有進入填寫 drawer**；
  沒填過的人顯示「還沒送出過」；連錯 5 次 → 顯示冷卻倒數且 `_logins` 有對應失敗列；
  名冊 O 欄改「否」→ 查詢一併被拒。

---

## Phase 27：填寫狀態上 topbar——會自己縮圖的狀態 tag 群＋FieldTimeline 小人開場台詞（2026-07-30 設計定案；同日實作完成，未部署——待端對端實機驗證）

### 動機

填寫問卷 drawer 頂端那條「填寫狀態」el-alert（`你填過了N次，最後一次是…`）佔掉兩三行、字級 1.5em，
而且內容有一半是廢話（「如果你沒有要更新可以不用一直來填寫」）。Phase 26 讓「我填了沒」在登入頁
就查得到之後，這條 alert 的資訊價值只剩「次數／最後時間／有沒有備份」——那是**狀態指示**，
該用 tag 表達並收進 sticky 控制列，把內容區完全讓給題目。

### 定案表

| 決策點 | 選擇 |
|---|---|
| 位置 | `FormToolbar` 內。**桌機：暫存 ▾ → tags → 下載上次結果 → 鎖定/修改 全部同一列**（`.form-toolbar__row` 寬度貼齊內容、不獨佔一列）；**手機：暫存 ▾ 與 tags 整寬左右對開**，下載與鎖定各佔一列 |
| 手機收合 | tag 群同時渲染進 `CollapsibleControls` 的 **`#peek` 插槽**——往下捲收合後仍露在 handle 上方（不被遮住），與展開態共用同一個 computed |
| 空狀態 | 沒送出過又沒備份＝**一顆 tag 都不出**（不做「未上傳」的空狀態 tag） |
| 舊 alert | 整條移除（App.vue 填寫 drawer 內）；「共 N 題」改由 FieldTimeline 小人台詞承載 |

### 三顆 tag 與兩態動畫

| tag | 條件 | 展開態（0–60 秒） | 縮圖態（60 秒後） | tooltip（兩態都有） |
|---|---|---|---|---|
| 已送出 | `submitCount > 0` | `✓ 已填過 N 次`（success） | `✓N`（icon＋數字） | 最後一次送出：<時間> |
| 本機備份 | `tempFound` | `📱 本機備份`（warning，`fa-mobile-screen`） | 只剩 icon | 瀏覽器自動存檔，檔案欄位不會存、換裝置看不到（有時間就附上） |
| 遠端備份 | `onlineDraftAt > 0` | `☁ 遠端備份`（primary，`fa-cloud`） | 只剩 icon | 雲端暫存於 <時間>，同身分換裝置可還原 |

- **打勾語意**：`submitCount > 0` 才有這顆 tag，icon 固定 `fa-circle-check`＝「真的上傳過」。
- **動畫**：tag 內 `<span class="tag-label">` 走 `max-width: 8em → 0` ＋ `opacity: 1 → 0` 的 0.4s
  transition（不用 `display:none`，才收得平滑；`overflow:hidden` + `white-space:nowrap` 防換行抖動）。
  icon 與數字永不消失——縮圖後仍是可辨識的一顆 el-tag。
- **計時**：每顆 tag 各自一個 60 秒 timer，從「該 tag 出現」起算；**狀態變化重新展開並重新計時**
  （按下線上暫存後「遠端備份」重新亮文字 60 秒，不然使用者看不出變化）；`onBeforeUnmount` 清 timer。
- **想回頭看**：縮圖態點一下（桌機 hover 也算）暫時展開 5 秒再自動收回。
- **`prefers-reduced-motion`**：不做 transition，60 秒後直接切縮圖態（結果一致、無動畫）。

### 需要新增的 state（目前不存在）

- `useDraft` 回傳新的 `onlineDraftAt`：`checkOnlineDraft` 探到 payload 就記 `draft.updatedAt`
  （**不論使用者載不載入**，雲端有就是有）；`saveDraftOnline`／`saveDraftForInvite` 成功記當下時間。
- App.vue 的 `localDraftAt`：watch 寫入 localStorage 後記時間。`utils/tempStorage.js` 的 queue
  **沒有時間戳**，所以登入時載到的舊暫存無時間 → tooltip 只說「有本機存檔」不給時間。
- 傳給 toolbar：`submit-count`（`requestCount.length`）、`last-submit-at`（`requestCount.lastTick`）、
  `temp-found`、`local-draft-at`、`online-draft-at`。

### FieldTimeline 小人開場台詞（取代「共 N 題」）

- 掛載後 5 秒，在小人左側浮出氣泡（絕對定位跟著 `walkerTop` 走）：
  **「共 N 題，這條軸會標記你的填答進度與格式狀態」**（N 取 FieldTimeline 自己的 `questions.length`）。
- 顯示 6 秒自動淡出，點一下可提前關；每次開問卷 drawer 算一次（不落地 localStorage）；
  題數 <2 時 timeline 本身不 render、自然沒台詞；手機 `max-width: 60vw` 不超出畫面；
  `prefers-reduced-motion` 不做淡入淡出但照樣顯示。
- App.vue 的 `totalInputs` computed 在 alert 移除後只剩台詞用途 → 一併退役。

### 查詢 drawer 也能下載上次結果（Phase 26 的 MyStatusDrawer 補強）

- `mySubmitStatus` 增回 `lastAnswers`（欄位名＋值，只取 type 含 F 的可填欄，純函數
  `answersFromRecordRow_`）：**本人自己的資料**、認證強度與 `readRecord` 相同（同一組認證欄位、
  同一套冷卻與 `_logins` 稽核），故回傳自己的答案與既有行為一致；仍不回主鍵值、不發 token。
- 檔案欄的 Drive 連結**用字串拼接**（`https://drive.google.com/file/d/<id>/view`）不走 DriveApp——
  每格一次 API 呼叫太貴（沿用匯出效能修復的做法）；非檔案欄沿用 `readRecord_` 的 📝 標記剝除。
- MyStatusDrawer footer 加「下載我上次填寫的結果」（走既有 `utils/formatters` 的 `downloadCSV`，
  CSV 格式與填寫 drawer 的「下載上次結果」一致）——使用者在同一個 drawer 就能看簽名＋拿檔案，
  不必為了下載而登入進填寫流程。填寫 drawer 的那顆按鈕保留（兩邊都有）。

### 查詢 drawer 的活動時間線：送出＋登入合併倒序（2026-07-31 補）

- `mySubmitStatus` 增回 `logins`／`loginLogAvailable`／`loginLogTruncated`：本人在這份問卷的
  登入嘗試（`{tick, success}`，新到舊）。資料源是 Phase 21 的 `_logins` 稽核表，**回的是本人自己的
  嘗試紀錄**，認證強度與 `readRecord` 相同；不回帳號值本身（前端已知是誰在查）。
- 讀取成本上限刻意寫死：`myLoginHistory_` 只回掃 `_logins` **最後 3000 列**（純 append 保證列不位移，
  尾端就是最近的）、最多回 **50 筆**；更早的登入不顯示（`loginLogTruncated` 交前端說明）——
  這是成本上限不是資料遺失，稽核仍以整張 `_logins` 為準。純函數 `filterLoginRows_` 由尾往前掃、
  湊滿即停手，時間欄非數字的列（表頭殘留、髒資料）跳過。
- `draftSheetID` 未設或 `_logins` 不存在＝`loginLogAvailable:false`（靜默降級，比照 `appendLoginLog_`
  的「未設則不記」），時間線只剩送出紀錄。
- 前端 MyStatusDrawer 把 `history`（送出）與 `logins` 合併成**一條倒序 el-timeline**：
  送出＝實心點（首次 success／修改 primary，FA `fa-paper-plane`／`fa-pen-to-square`）、
  登入＝空心點（成功 info `fa-right-to-bracket`／失敗 danger `fa-triangle-exclamation`）；
  同毫秒時送出排在登入之上（送出必定發生在該次登入之後）。簽名維持在時間線之後（最後展示）。
- 說明文字寫明「本次查詢本身也算一次登入嘗試」——查詢走的就是 `recordLoginAttempt_`，
  使用者會在自己的時間線最上面看到剛剛這一筆，不說明會被當成異常。

### 驗收

- `npm run lint`、`npm test`、`npm run build` 全過。
- 查詢 drawer：時間線最新在上、送出與登入交錯正確；連錯幾次後再查，失敗列以紅色空心點出現；
  未啟用線上暫存的環境確認只剩送出紀錄且說明文字對應。
- 實機四種組合：未填過無 tag／已填過／本機備份／遠端備份；60 秒後三顆都縮圖、點一下暫時展開；
  按下線上暫存後「遠端備份」重新亮文字；手機往下捲確認 tag 從 peek 露出；
  小人台詞 5 秒後出現、6 秒後自動消失。

---

## Phase 28：問卷列表公告改吃 JSON——排程上下架＋標題/樣式可設（2026-08-01 設計定案）

### 動機

問卷列表頁的重要公告目前是 ScriptProperties 的 `announcement`，值就是一段 Markdown 原文
（`Code.js` 的 `getAnnouncement()`：`getProperty` 回 null 就回 `""`，前端 `announcement !== ''`
才渲染那張 el-alert）。實際維運踩到兩個問題：

1. **關不掉**——GAS 編輯器的「指令碼屬性」表單**不接受空值**，所以「清空內容讓公告消失」在 UI 上
   辦不到；唯一的關法是把整個 property 刪掉，公告內容跟著沒了，下次要用得整段重打。
2. **忘了關**——公告多半是有時效的（「8/15 系統維護」），到期要靠管理者自己記得回來刪。

解法是把值從「純文字」升級為 **JSON 物件**，帶 `startAt`／`expireAt` 讓系統自己上下架；
「手動關閉」＝把 `expireAt` 設成過去的時間，property 與內容都留著。順手把寫死的標題
（「重要公告」）與 alert 樣式（`type="warning"`）一併開放設定。

### 定案表

| 決策點 | 選擇 |
|---|---|
| 值格式 | ScriptProperties `announcement` 存 **JSON 物件字串** |
| 時間格式 | **只收 ms timestamp（數字）**——符合全系統「時間一律 ms」慣例，不做字串日期解析 |
| 欄位 | `message`（必要）／`title`／`type`／`startAt`／`expireAt` 五個 |
| 時間判斷位置 | **後端**（`new Date().getTime()`）——client 時鐘不可信，且前端維持零邏輯 |
| 向後相容 | **parse 失敗＝當成既有的純文字 Markdown 原樣回傳**，現有設定不會壞、不必搬遷 |
| 回傳型別 | `getAnnouncement()` 改回**物件** `{message, title, type}`；前端對「舊後端回字串」也做 normalize |
| 明確不做 | 多則公告（陣列）、per-問卷公告、公告已讀記憶 |

### 值格式

```json
{
  "title": "系統維護",
  "message": "8/15 22:00–23:00 暫停填答，屆時已填的暫存不受影響。",
  "type": "warning",
  "startAt": 1755000000000,
  "expireAt": 1755273600000
}
```

| 欄位 | 型別 | 缺省 / 容錯 |
|---|---|---|
| `message` | string | **公告內文（Markdown）**。缺、非字串或 trim 後為空＝**不顯示** |
| `title` | string | 缺＝`重要公告`（維持現行寫死文案） |
| `type` | string | el-alert 型別，**白名單 `warning`／`info`／`error`／`success`**；缺或不在白名單＝`warning` |
| `startAt` | number(ms) | 生效時間。缺／非有限數／`0`＝**不限制**（立即生效）。`now < startAt` → 不顯示 |
| `expireAt` | number(ms) | 到期時間。缺／非有限數／`0`＝**不限制**（永不到期）。`now >= expireAt` → 不顯示 |

- **手動關閉的正規做法**＝把 `expireAt` 改成任一過去的 ms（例如 `1`）。property 留著、內容留著，
  要重新上架就改回未來時間或直接刪掉這個欄位。
- **時區**：ms timestamp 無時區問題；管理者換算 ms 的方式沿用問卷截止日的既有習慣
  （`tools/export.js` 的 datetime-local 對話框、或瀏覽器 console `new Date('2026-08-15T22:00').getTime()`）。

### 後端（`src/Code.js`）

把判斷抽成**純函數**方便 vitest，`getAnnouncement()` 只負責讀 property 與取當下時間：

```javascript
const ANNOUNCE_DEFAULT_TITLE = '重要公告';
const ANNOUNCE_TYPES = ['warning', 'info', 'error', 'success'];

// 純函數：raw = property 原始字串（可能 null）、now = ms。回傳前端要的物件
function resolveAnnouncement_(raw, now) { /* 見下方規則 */ }

function getAnnouncement() {
  return resolveAnnouncement_(appProperties.getProperty('announcement'), new Date().getTime());
}
```

`resolveAnnouncement_` 的判斷順序（每一步都往「不顯示」fail-safe，公告壞掉不能拖垮問卷列表）：

1. `raw` 為 null／非字串／trim 後空 → 回空公告 `{message: '', title: '', type: 'warning'}`
2. `JSON.parse` 包 try/catch；**parse 失敗** → 舊格式純文字，回
   `{message: trim 後的原字串, title: ANNOUNCE_DEFAULT_TITLE, type: 'warning'}`
3. parse 成功但**不是 plain object**（number／string／null／**Array**）→ 同第 2 步當純文字原樣回傳
   （`"123"`、`"[…]"` 這種值不會被誤判成結構化公告）
4. 是物件 → 取 `message`（非字串或 trim 空 → 回空公告）
5. `startAt` 為有限正數且 `now < startAt` → 回空公告
6. `expireAt` 為有限正數且 `now >= expireAt` → 回空公告
7. 通過 → 回 `{message, title: title || 預設, type: 白名單內則用之，否則 warning}`

回傳一律是**同一個 shape 的物件**（不會回 null／字串），前端只判 `message`。

### 前端（`src/App.vue`）

- `announcement` ref 從 `''` 改成物件，初值 `{message: '', title: '', type: 'warning'}`。
- `loadSheet()` 收到 `getAnnouncement` 結果後 **normalize**，同時吃兩種型別：
  - 字串（**舊後端**，部署時序保險）→ `{message: 字串, title: '重要公告', type: 'warning'}`
  - 物件 → 取三個欄位，`type` 同樣過白名單（前端也擋一次，不讓怪值進 el-alert 的 prop）
  - 其他（null／undefined／RPC 失敗）→ 空公告
- el-alert 改綁定：`v-if="announcement.message !== ''"`、`:title="announcement.title"`、
  `:type="announcement.type"`；內文維持 `v-html="HTMLConverter(announcement.message)"`
  （marked + DOMPurify，不變）。`show-icon`／`:closable="false"`／class 都不動。
- **公告仍只在 `loadSheet()` 抓一次**：已開著的頁面不會自己上下架，重新整理（或回問卷列表）
  才更新——這是刻意取捨，不為公告加 polling。

### 測試（`tests/`）

新開 `tests/announcement.test.js`，對 `resolveAnnouncement_` 打純函數測試（沿用既有 Code.js
stub 全域載入模式）：

- null／空字串／全空白 → 空公告
- 舊格式純文字（含 Markdown 語法、含看起來像 JSON 但 parse 失敗的字串）→ 原樣當 message
- parse 成功但為 number／字串／陣列 → 當純文字原樣回傳
- 完整物件在區間內 → 三欄位正確
- `startAt` 未到 → 空；剛好 `now === startAt` → 顯示（下界含）
- `expireAt` 已過 → 空；`now === expireAt` → **空**（上界不含，「到期」即隱藏）
- `expireAt: 1`（手動關閉慣用值）→ 空
- `startAt`／`expireAt` 缺／`0`／`null`／字串 → 視同不限制
- `type` 不在白名單／缺 → `warning`；白名單四種各自通過
- `title` 缺 → `重要公告`
- `message` 缺／非字串／空白 → 空公告

### 文件同步

- `README.md` 的 ScriptProperties 表把 `announcement` 那格改寫：JSON 格式、五個欄位、
  **ms timestamp**、「要關掉公告請把 `expireAt` 設成過去的時間，不必刪 property」、
  「填純文字仍可運作（舊格式相容）」。
- `plan/todo.md` 加簡目。CLAUDE.md 不需改（沒動資料表結構與安全邊界）。

### 驗收

- `npm run lint`、`npm test`、`npm run build` 全過。
- 實機四種設定各看一次：舊純文字值（照舊顯示、標題「重要公告」）／完整 JSON 在期間內
  （標題與 type 吃設定）／`expireAt` 設成過去（列表頁乾淨無 alert，property 還在）／
  `startAt` 設成未來（不顯示，時間到後重整才出現）。
- 故意塞壞值（`{` 開頭但語法錯、`type: "banana"`、`expireAt: "2026-08-15"`）確認
  問卷列表照常載入、不噴錯——公告壞掉最多就是不顯示或退回預設樣式。

---

## 部署原則（每次都適用）

- clasp 用工作帳號登入（`npx clasp show-authorized-user` 先確認）
- 測試部署 `AKfycbzpzvFOyMXQ2rGz2aQdQDNAQmo_IbvWSdJT4HJffnpURTeuhtUl_hoO8WHi5Al-f-mY`
  以 `npx clasp deploy -i <該ID>` 就地更新供實測（2026-07-10 起的常態流程）
- **其他既有部署**只建新：`npx clasp deploy -d "說明"` 不帶 `-i`，不動版本
- 已知 @HEAD 測試部署會隨 push 更新（已確認可接受）

---

## Phase 29：填答率入口按鈕變 bar chart——compareSheets 數學修正＋成本減肥＋StatDialog 升格全屏（2026-09-05 設計定案；同日實作完成，未部署——待端對端實機驗證）

### 動機

登入頁那顆整寬的「查看填答率統計」（`App.vue:338`）現在只是一顆普通按鈕，點下去開一個
`ttb` 60% 的輔助面板 drawer。這次把它本身變成一條 **bar chart**：按鈕背景的填充比例＝該問卷
目前的總填答率，文字疊在條上跨越填充邊界仍然可讀。視覺點子來自 scoringSystem-cf 的
`CountdownButton.vue`，但**不移植該元件**——它 70% 是倒數計時器的東西（duration／autoStart／
flipAt／externalProgress／spinner／翻轉動畫／九種樣式組合），而且顏色全寫死 hex、文字用
`mix-blend-mode: difference`（會把主題色變成不受控的負片）。本專案已有更乾淨的同型元件
`JwtCountdownBar.vue`，新元件照它的骨架長。

同時修掉三件在檢視這段程式碼時發現的問題：

1. **總填答率算錯**（`StatDialog.vue:70`）：`_.meanBy(stats, item => parseInt(item.rate))` 是
   **各組填答率的未加權平均**，不是總填答率。各組應填人數本來就不同（不是每次都全班要填），
   直接平均會系統性高估。例：A 班 40 人填 4（10%）、B 班 5 人填 5（100%）、C 班 5 人填 5（100%），
   現在顯示 70%，實際 `(4+5+5)/(40+5+5)` = **28%**。藏在 drawer 標題裡還好，放大成整寬按鈕的
   填充比例就不能接受。
2. **填答率可能 > 100%**（`Code.js:2877`）：`recordCount.length / referCount.length` 的分子
   從未與名冊對照，填完後被移出名冊的人會讓分子超出分母。bar 吃到 120% 會壞。
3. **成本浪費**：`compareSheets` 兩張表都 `getDataRange().getValues()` 整份拉下來，但實際只用到
   record 的 2 欄、refer 的 3 欄；而且 refer 被讀了**兩次**（`Code.js:2837` 一次、同行下方
   `getHeaders()` 內部又一次）。

### 定案表

| 決策點 | 選擇 | 理由 |
|---|---|---|
| 觸發時機 | **使用者點才發 RPC，不自動預取** | 多數人只是來填答；自動觸發會把執行次數從「想看的人」放大成「所有訪客」 |
| 快取 | **不用 CacheService** | 填寫當下要看「還有誰沒寫完」，必須即時；減肥後單次已夠便宜 |
| 重新整理鈕 | **不做** | 關掉 drawer 再點一次就是全新的即時查詢，需求自然消失 |
| 連點冷卻 | **不做** | 載入中已 disable、drawer 全屏擋著，要連點得「開→關→開→關」，成本高到不會發生 |
| 載入中按鈕 | **disable** | 唯一的 fetch 就是使用者自己按的，意圖明確，無須保留點擊意圖 |
| drawer 開啟時機 | **等 bar 縮回動畫跑完再開**（約 600ms） | drawer 是 `btt` 100% 全屏會蓋住按鈕，不等就看不到動畫 |
| loading 小遊戲 | **這支破例不掛** | 遊戲是全螢幕遮罩，會蓋住我們正在做的 bar 動畫；bar 本身就是回饋 |
| drawer 樣式 | **升格主流程**：`btt` 100% ＋ `with-header=false` ＋ `.drawer-flow-title` | `plan/struct.md:602` 慣例：主流程 btt 100%、輔助面板 ttb 60% |
| 分級色 | **5 段**，全部白字（見下方色階表） | |
| 無 G 欄 | **算總體填答率，不列未填答者** | 有 P 欄就有主鍵（登入必要），算得出分子分母；沒有分組就沒有分組細目 |
| 無 P 欄 | **整顆按鈕不顯示** | 沒有主鍵誰是誰都認不出來，真的算不了 |
| 明確不做 | 自動預取、CacheService、重新整理鈕、連點冷卻、倒數計時功能 | |

### 後端：`compareSheets` 改寫

#### 回傳格式（由陣列改為物件——breaking change，唯一消費者是 StatDialog）

分組模式（名冊有 G 型欄）：

```js
{
  mode: 'grouped',
  filled: 128,          // 名冊上有、且已填的人數（全體）
  total: 175,           // 名冊上應填人數（全體）
  rate: 73,             // Math.round(filled / total * 100)，number 不是 string
  ungrouped: 2,         // 名冊上組別欄空白、未歸入任何一組的人數（仍計入 filled/total）
  groups: [
    { classno: '101', filled: 28, total: 35, rate: 80, unfinished: '3,11,24,30 (7/35)' },
    ...  // 依 classno 以 compareNatural_ 排序
  ]
}
```

總體模式（名冊無 G 型欄）：

```js
{ mode: 'overall', filled: 128, total: 175, rate: 73, ungrouped: 0, groups: [] }
```

`total === 0` 時 `rate` 回 `0`（不產生 NaN／Infinity）。

#### 數學修正

**(a) 分子取交集，杜絕 rate > 100%**

```js
let filled = _.intersection(referCount, allRecordKeys);
let rate = referCount.length > 0 ? Math.round((filled.length / referCount.length) * 100) : 0;
```

**(b) 分組配對改用主鍵，組別一律以名冊現值為準**

原本是拿紀錄列的組別欄配對：

```js
let recordTemp = _.filter(recordArr, (record) => record[4].toString().trim() === groups[i].toString());
```

但 `record[4]` 是**送出那一刻的組別快照**（`Code.js:2456`）。有人送出後轉組、或管理者改了名冊的
組別值，那個人會**同時算進舊組的已填與新組的未填**，兩邊都錯。改成：

```js
let allRecordKeys = _.uniq(recordArr.map((r) => r[0].toString().trim()));  // 全部送出過的主鍵，只算一次
let filled = _.intersection(referCount, allRecordKeys);                     // 名冊該組的人 ∩ 送出過的人
```

「已填」的定義變成「這個人有沒有送出過」，分組一律照名冊現值。沒改過組別時結果與舊版完全相同，
改過就是這版對。**副作用是 `record[4]` 不再被使用**，故 record 表只讀 C 欄（見上節）。

**(c) 總體 `filled`／`total` 用完整名冊算，不是各組相加**

`Code.js:2860` 的 `if(groups[i] !== "")` 會把**組別欄空白的人整個跳過**——不進任何一組的分子，
也不進分母。以前只有分組細目時看不出來，現在要出「總填答率」的大數字就是正確性問題。

故總體的 `total` ＝名冊全部主鍵數、`filled` ＝ `intersection(全部名冊主鍵, allRecordKeys)`，
**與分組無關**；`groups[]` 只涵蓋有組別的人。這樣就算有幾列漏填組別，頭條數字仍然正確。
另回 `ungrouped`（名冊上組別空白的人數），drawer 在 > 0 時標一行「另有 N 人未分組」。

總體 `rate` 由 `filled / total` 當場算出（**不是各組 rate 的平均**，見動機段）。
`unfinished` 的 `_.differenceWith` 方向本來就對（從 refer 減 record），不受影響。

#### 成本減肥（零新鮮度損失）

- **record 表只讀 C 欄**：紀錄列結構是 `[0]=writeTick(ms)、[1]=accept、[2]=主鍵、[3]=簽名 fileID、[4]=組別`
  （`Code.js:2097`、`2453-2456`）。配對改走「主鍵比對」（見下節）後 **`record[4]` 完全用不到**
  （已核：全專案只有原 `compareSheets:2869` 一處引用），故只需 `[2]`＝C 欄：
  `recordSheet.getRange(1, 3, lastRow, 1).getValues()`，索引變成 `row[0]`。紀錄表存的是所有人的
  完整答案，可能幾十欄含長文字，只讀 1 欄的節省比例約等於欄數，同時降低撞到 GAS 6 分鐘上限的風險。
- **空紀錄表 guard（改窄範圍讀取才新引入的風險）**：`getRange` 的 `numRows` 必須 ≥ 1，但全新問卷
  `getLastRow()` 是 **0** → `getRange(1, 3, 0, 1)` 直接拋例外。而「問卷剛開還沒人填」正是有人會去看
  填答率的時刻。`lastRow < 1` 就當 `allRecordKeys = []`、回 `filled: 0`，不得丟錯誤。
  （原本的 `getDataRange()` 空表回 1×1 所以沒這問題，容易漏。）
- **`splice` 不可用在共用的 array**：`Code.js:2851` 現在用 `referArr.splice(0,7)` 原地切掉表頭 7 列。
  refer 改成只讀一次、與 `getHeadersFrom_` 共用同一份 array 之後，**這個 splice 會把表頭從共用陣列
  挖掉**，`getHeadersFrom_` 若在其後執行就拿到錯的資料。改用 `slice(7)` 產生新陣列或純索引偏移，
  不得原地修改。這是本次重構最容易踩的雷。
- **refer 表只讀一次**：抽出私有 `getHeadersFrom_(referArr)`，`getHeaders(referSSID)` 改為
  「讀一次 → 呼叫 `getHeadersFrom_`」的薄殼（**簽名不變，其他呼叫端零影響**）；
  `compareSheets` 自己讀一次 refer 後同時拿 headers 與資料列，不再讀第二次。
- **總體模式再省一層**：無 G 欄時不做 `differenceWith`、不查座號欄、連組別欄都不用讀，
  只要 refer 的主鍵欄 + record 的主鍵欄兩份資料。

#### 排序：`compareNatural_`

兩層排序：**列依 `classno`**、**每列 `unfinished` 內部依座號**（無座號欄時依主鍵原值排序、
排完再套 `maskString`，不能排遮罩後的 `王*明`）。

這是通用問卷系統，`classno`／座號**不保證是數字**（可能是「甲」「忠」「三年一班」「A05」），
`_.toNumber('甲')` 回 `NaN`，`NaN` 進 comparator 會讓排序結果未定義。故一律走：

```js
// 數字優先（數值比大小，避免 "10" 排在 "9" 前面）、非數字退回 localeCompare
function compareNatural_(a, b) {
  const sa = String(a).trim();
  const sb = String(b).trim();
  const na = Number(sa);
  const nb = Number(sb);
  const aNum = sa !== '' && !isNaN(na);
  const bNum = sb !== '' && !isNaN(nb);
  if (aNum && bNum) return na - nb;
  if (aNum) return -1;          // 數字排在文字前
  if (bNum) return 1;
  return sa.localeCompare(sb, 'zh-Hant');
}
```

**`localeCompare` 帶 locale 參數在 GAS 要先驗**：Apps Script 的 V8 runtime 對 `Intl`／ICU 的支援
歷來有缺口，最壞情況是 locale 被忽略、退化成 code point 比較。實作時先在 GAS 編輯器實跑確認；
不支援就退回 `sa < sb ? -1 : sa > sb ? 1 : 0`——純數字那條路才是主要情境，中文組別只要**排序穩定**
就夠，不必是標準字典序。

### 前端：`RateBar.vue`（新元件）

放 `src/components/`。**不自己寫 `<button>`**——保留現有 `el-button`，只用 `:style` 覆蓋
background 成 `linear-gradient` 硬斷點，這樣 el-button 的尺寸、focus ring、disabled 行為
全部免費保留，也符合專案用 Element Plus 的慣例。

#### 跨填充邊界的文字對比：clip-path 疊兩層，**不用 `mix-blend-mode`**

同一段文字疊兩份：底層用「未填充區文字色」（白底上的深色），上層用「填充區文字色」（白）並

```css
clip-path: inset(0 calc(100% - var(--sm-rate-fill)) 0 0);
```

兩個顏色都是配色表裡對比度已知的色，跨邊界切換是像素級精準。CountdownButton 的
`mix-blend-mode: difference` 明確不採用：它把底色變負片（`#020180` 深藍 → 亮黃 `#fdfe7f`），
顏色不受控且違反「配色單一來源」規範。

#### 五段色階（新增進 `colors.config.js`）

以 `RATE_SCALE` 陣列新增，並擴充 `vite.config.js` 的 `generateThemeScssPlugin` 生成
`--sm-rate-{n}-bg` / `--sm-rate-{n}-text` 變數；另加 getter `getRateScale()` 供 JS 取用。

| 區間 | 底色 | 文字 | WCAG | 來源 |
|---|---|---|---|---|
| 0–20% | `#c0392b` | `#ffffff` | 5.44:1 | 沿用 `danger` |
| 20–40% | `#b4551d` | `#ffffff` | 4.93:1 | **新增**（鏽橙） |
| 40–60% | `#8a7113` | `#ffffff` | 4.72:1 | **新增**（芥末褐） |
| 60–80% | `#4d7c0f` | `#ffffff` | 4.99:1 | **新增**（橄欖綠） |
| 80–100% | `#008000` | `#ffffff` | 5.10:1 | 沿用 `success` |

設計說明：

- **五段全用白字**，明度刻意接近（4.7～5.4:1），避免文字色在色階中途翻轉造成視覺跳動。
- **蜜桃橘 `warning` 刻意不入列**——它是淺底配深棕字，放進來會逼文字色中途翻轉。
- 對比度為本規格撰寫時計算，**實作時請以工具複驗**；`#8a7113` 的 4.72:1 最接近 AA 下限
  （4.5:1），若複驗未過就往深處微調。
- 色相近乎等明度對色覺障礙者不利，但**此處顏色是冗餘編碼**——填充寬度與按鈕上的
  「已填 128/175（73%）」數字都獨立表達了同一個值，色相只是輔助。

#### 狀態機

| 狀態 | 按鈕文字 | 填充 | 可點 |
|---|---|---|---|
| `idle` | `查看填答率統計` | 0% | ✓ |
| `loading` | `填答率計算中…` | 100%（**info 石墨灰**，與真實數據的分級色區隔，避免被誤讀成「填答率 100%」） | ✗ disabled |
| `ready` | `查看填答率統計．已填 128/175（73%）` | 實際 % ＋對應分級色 | ✓ |
| `error` | `填答率載入失敗，點此重試` | 0% | ✓ |

流程：`idle` →（點擊）→ `loading`（條 0→100% 灰）→ 資料到達 → 換分級色、條 100%→實際 %
（約 600ms）→ **動畫結束才開 drawer** → `ready`。關掉 drawer 後按鈕維持 `ready` 顯示該次
快照；再點一次＝全新的即時查詢。

`filled === 0` 時條會縮到全空、外觀與 `idle` 相同，靠文字「已填 0/175（0%）」區分——
這也是按鈕文字一定要帶人數而不只帶百分比的原因。

#### 防競態：世代序號

GAS 的 `google.script.run` **沒有 abort**，伺服器端那次執行一定跑完，前端只能丟棄結果、
省不了伺服器成本。發射前記下當下的 `currentSID`，resolve 時比對，對不上就整包丟棄不寫入。
擋掉三種情境：

1. **使用者登入了**：按鈕被 `v-if="!loginStatus"` 藏起來，但 StatDialog 一直掛在
   `App.vue:469` 沒被銷毀，promise 照樣 resolve 照樣寫 ref。無害但要丟。
2. **回列表換了另一份問卷**：舊問卷的結果回來會顯示在新問卷的按鈕上。**實害。**
3. **兩份問卷的請求交錯回來**：新的先回、舊的後回把新的蓋掉。比 2 更糟，畫面會先對再變錯。

換 SID 時一併把已抓到的統計清空，回到 `idle`。

### `StatDialog.vue` 翻修

- **升格主流程 drawer**：`direction` `ttb`→`btt`、`size` 60%→100%、`:with-header="false"`、
  `body-class="drawer-flow-body"`，標題移進 body 第一行 `.drawer-flow-title` 並在右側加關閉圓鈕
  （照 `MyStatusDrawer.vue` 抄）；底部原本那顆「關閉對話框」按鈕收掉，「匯出統計表」保留。
- **標題文案**：`你在「{{ sheetName }}」的填答率：已填 128/175（73%）`。
- **`grouped` 模式**：維持 el-table 三欄（班級／填答率／未完成者）。填答率欄的
  `el-progress` 換成同一顆 `RateBar`（唯讀變體，不可點），讓表內與入口按鈕是同一套色。
  `rate` 已是 number，`rateSort` 可簡化為 `a.rate - b.rate`。
- **`overall` 模式**：**不畫表格**，只顯示一個大的填答率數字＋「已填 128/175」＋一條 `RateBar`。
- **統計時間戳**：drawer 內顯示「統計於 HH:mm:ss」（`loadTick` 已在存 `dayjs().valueOf()`，
  只是沒渲染）。不是為了重新整理，是因為 drawer 開著不動時資料會變舊。
- 寫死的 `progressColor` 五段 hex（`#F56C6C`／`#FF9900`／`#E6A23C`／`#CCCC00`／`#67C23A`）
  整組刪除，改讀 `RATE_SCALE`。
- `downloadCSV` 的資料來源改吃新格式（`groups`），`overall` 模式匯出單列。

### 隱私：無 G 欄不列未填答者

無 G 欄時**完全不回 `unfinished`**，因此不會走到 `maskString` 那條路徑。有 G 欄時維持既有
隱私規則不動（有座號欄→列座號；無座號欄→3 人以內列遮罩姓名、超過 3 人只給
「N/M（超過3人不顯示名單）」）。

### 測試（`tests/`）

- `compareNatural_`：純數字（`"10"` 排在 `"9"` 之後）、純文字（zh-Hant 序）、混合（數字在前）、
  空字串、前後空白、`"A05"` 這類非純數字不得產生 NaN 排序。
- 填答率數學：`sum(filled)/sum(total)` ≠ 各組 rate 平均（用動機段那組 40/5/5 的例子鎖住 28% 而非 70%）；
  分子交集後 rate 不得 > 100%；`total === 0` 回 0 不回 NaN。
- 分級色的 bucket 索引（純函數）：0／20／20.1／80／100 的邊界歸屬。
- 組別配對改主鍵後的行為：某人送出後被改到別組，**不得**同時出現在舊組已填與新組未填。
- 名冊有組別空白的列時，總體 `total` 仍等於名冊全部人數（不因跳過空組而少算），`ungrouped` 正確。
- 紀錄表為空（`getLastRow() === 0`）時回 `filled: 0` 而非拋例外。
- 既有 `Code.js` 以 stub 全域載入的測試慣例照舊。

### 檔案異動

| 檔案 | 異動 |
|---|---|
| `src/Code.js` | `compareSheets` 改寫（回傳物件、交集、欄位裁切、兩種 mode、排序）；新增 `compareNatural_`、`getHeadersFrom_`；`getHeaders` 改薄殼 |
| `src/components/RateBar.vue` | **新增**：el-button 外殼 ＋ linear-gradient 填充 ＋ clip-path 雙層文字 ＋ 狀態機；唯讀變體供表格內使用 |
| `src/components/StatDialog.vue` | 升格主流程 drawer、兩種 mode、改用 RateBar、刪寫死 progressColor、顯示統計時間戳、CSV 改格式 |
| `src/theme/colors.config.js` | 新增 `RATE_SCALE`（5 段，附 WCAG 實測）＋ `getRateScale()` |
| `vite.config.js` | `generateThemeScssPlugin` 擴充：生成 `--sm-rate-{n}-bg` / `--sm-rate-{n}-text` |
| `src/App.vue` | 「查看填答率統計」按鈕換成 RateBar；無 P 型欄時不顯示；換 SID 時重置；世代序號 |
| `tests/` | 上節測試 |
| `plan/struct.md` | 補 RateBar 元件說明、StatDialog 升格主流程 drawer |
| `plan/issue.md` | 記三條：「compareSheets 的 mode 兩型回傳」「不自動預取填答率」為刻意設計；**多個 G／P 欄一律只取 `[0]` 且無任何提示**（既有行為，不改，但要有紀錄免得日後重查）|

### 明確不做

- **不移植 `CountdownButton.vue`**：只取「填充條當按鈕背景 + 文字跨邊界可讀」的視覺點子，
  照 `JwtCountdownBar.vue` 的骨架重寫。倒數計時功能在本專案沒有落腳處。
- **不用 `mix-blend-mode`**（理由見上）、**不收 `themeColor` prop**（顏色一律走配色表變數）。
- 不自動預取、不加 CacheService、不做重新整理鈕、不加連點冷卻。

### 實作註記（2026-09-05）

與規格的兩處差異（都在實作時發現規格沒想周全）：

1. **RPC 的發動移到 App.vue，StatDialog 不再自己打**。規格沒指定由誰抓，但入口按鈕本身要吃
   同一份數字當填充比例——兩邊各抓一次會多花一次全表掃描，且兩個數字可能不一致。
   StatDialog 改成 `open(payload, tick)` 只收結果、純呈現；載入態、錯誤態與防競態都在 App.vue。
   連帶把 StatDialog 內已成死碼的 `ErrorAlert` 拿掉（失敗時 drawer 根本不會開，錯誤走
   RateBar 的 error 態與 App 的 scriptError）。
2. **世代序號改用單調遞增計數器，不是 `currentSID`**。規格寫「記下當下的 currentSID」，
   但那擋不住「同一份問卷離開又回來再點一次」——在途的舊請求會拿到與新請求相同的 token 而被
   誤放行，寫入較舊的資料。改成每次發射前 `+= 1`，`resetRateBar` 也遞增以作廢在途請求。

另外實作時發現並一併修掉的既有缺陷（規格未涵蓋）：

- **名冊資料列起點錯一列**：`compareSheets` 舊版用 `referArr.splice(0,7)`，但 `dataformat.md`
  與 `getHeadersFrom_`／`buildSelections` 都是「前 8 列定義、第 9 列起資料」。少切一列會把
  nullable 定義列當成一筆名冊資料灌進分母。已改 `slice(8)` 並加測試鎖住。

驗證：`npm run lint` 過、`npm test` 443 綠（新增 `tests/compareSheets.test.js` 17 例、
`tests/rateScale.test.js` 9 例）、`npm run build` 211.22 KB。五段色階的 WCAG 對比度已用
相對亮度公式複驗：5.44／4.93／4.72／4.99／5.14，全數過 AA。
**RateBar 的 clip-path 疊層與 el-button 背景覆蓋尚未實機目視確認**（GAS 沙盒／手機直式）。

## Phase 30：計算欄（C-S）升級為運算式——jsep parse ＋ 白名單 evaluator（2026-09-06 設計定案；同日實作完成，未部署——待端對端實機驗證）

### 動機

C-S 計算欄目前只能做「欄位值 × 倍數的加總」（content `S02:170;S03:170;…`），三個限制在真實
問卷上都踩到了：

1. **常數加不進去**。報名基本費 200 沒有地方寫，作者只好把它塞進題目名稱：
   「一般生預計考科作業費概算（報名基本費200，**請記得把下面的金額加上200**）」——要填表人自己心算。
2. **顯示字串寫死**在 `sumUp()` 裡（`6個欄位總和為：1020`），沒有標籤、沒有單位。
3. **不能分歧**。「中低收／低收」身分決定單價與基本費，現況只能拆成一個身分欄 ＋ 一個計算欄，
   各算一份攤給學生自己看。
4. 取值靠 `value.match(/\d+/g)` 取最後一個數字區塊——選項若是「是/否」這種沒有數字的字面值，
   六欄會**靜默全部當 0**，畫面顯示「6個欄位總和為：0」而沒有任何警告。引用不存在的欄位 ID 亦同。

### 設計決策：宣告式運算式，不是 callback

**明確不做「讓 content 寫 JS callback」**。要把字串當 JS 跑只有 `eval` / `new Function`，
而這兩條路沒有「只准用內建函數」這個旋鈕——同一個字串也能寫 `fetch(…, {body: …})`。
關鍵在於**這段字串是在填表人的瀏覽器裡跑**，那個頁面當下持有 JWT、`draftKeys.enc`
（Phase 20 明訂絕不落地的記憶體金鑰）與使用者正在填的個資明文。對照表單通常分享給
協作同事編輯，一格公式被改不會有人發現——最壞情況不是「作者算錯自己的表」，
而是**所有填這份問卷的人個資外流**。另外三個現實理由：`tools/export.js` 的上線前檢查器
對任意 JS 無法靜態驗證；日後後端若要重算，GAS 端 eval 直接是管理者 Google 帳號權限；
GAS 沙盒 CSP 是否放行 `unsafe-eval` 未經實測。真要跑任意 JS，唯一站得住的做法是
sandboxed iframe/Worker ＋ postMessage，工程量大於自己畫白名單。

**改用 jsep（只 parse、不執行）＋ 自寫白名單 evaluator。** 分工要講清楚：jsep 省掉的是
「手刻 tokenizer/parser 容易寫錯運算子優先序」的**正確性**風險；**資安邊界仍然是我們自己
畫的那張白名單**（只認五種節點、擋掉 `MemberExpression`、函數查表），這部分沒有現成的可套、
也不該套——「准許什麼」本來就是本專案的決定。選 jsep 的理由：零相依、不執行任何程式碼、
min 12KB、有 IIFE 單檔版（日後後端重算貼得進 `Code.js`）。評估過但不採用：**filtrex**
（把運算式編譯成 JS function，內部用 `new Function`，正是要避開的路）、**expr-eval**
（維護停滯 ＋ CVE-2025-12735）、**mathjs**（體積過大、歷來有逃逸修補紀錄）。

### content 格式（第 6 列）

三段以 `::` 分隔（沿用 T/U 欄既有的 `::` 慣例）：

```
顯示模板::運算式::小數位數
```

- **顯示模板**：`{}` 是結果要插入的位置；沒有 `{}` 就把結果接在字串尾端；整段留空＝只顯示數字。
- **運算式**：見下節。
- **小數位數**：空或非數字＝0（`toFixed`）。

真實案例（本 Phase 的驗收範例）：

```
預計作業費 {} 元（已含報名基本費）::
科數 = countif("是", S02, S03, S04, S05, S06, S07);
單價 = match(F01, "低收入戶", 0, "中低收入戶", 85, 170);
基本費 = match(F01, "低收入戶", 0, "中低收入戶", 100, 200);
基本費 + 單價 * 科數
::0
```

**舊格式（不含 `::`）一律走 legacy 路徑，行為與字串輸出完全不變**（含「抓最後一個數字區塊」
的取值規則與 `N個欄位總和為：X` 的文案），既有問卷零異動。判定方式：content 含 `::` ＝新格式。

### 運算式文法

語法就是 **JavaScript 的運算式**（jsep 照 JS 文法 parse），因此：等號寫 `==` 不是 `=`；
只能寫運算式，不能寫 `if` / `return` 這類敘述——分歧用三元 `? :`（jsep 解析成
`ConditionalExpression`，evaluator 只求值被選中那一支，短路是天然的）。

**具名中間值**：運算式段可用**引號外的分號**切成多行，前面每一行都必須是 `名稱 = 式子`，
最後一行是結果式。這一層**不是 jsep 在解析**（jsep 預設不吃賦值）——由 `splitStatements()`
自己切行、只把等號右邊丟給 jsep，所以賦值語意完全在我們手裡。切行**要跳過引號內的分號**
（選項值可能是 `"是;否"`）。名稱不得與任何欄位 ID 同名（否則報錯，避免遮蔽）。
中文名稱可用（jsep 對 ≥U+00A0 的字元視為識別字，已實測 `科數`／`單價`／`基本費` 可用，
不需 `addIdentifierChar`）。

### evaluator 白名單（`src/utils/formula.js`）

**只認以下節點，其餘一律丟錯**（預設拒絕——jsep 日後支援新語法也自動擋下）：

| 節點 | 處理 |
|---|---|
| `Literal` | 數字／字串常值原樣回傳 |
| `Identifier` | 查 scope（先中間值、再欄位 ID）；查無＝丟錯，**不再默默當 0** |
| `UnaryExpression` | 只認 `-`、`!` |
| `BinaryExpression` | 白名單運算子 `+ - * / % == != < <= > >= && \|\|`（`&&`/`\|\|` 短路） |
| `ConditionalExpression` | 三元，只求值選中那支 |
| `CallExpression` | callee 必須是 `Identifier`，且名稱在函數表內 |
| 其他全部 | 丟錯——特別是 `MemberExpression`（`a.b`／`a["b"]`，屬性存取的入口）、`ArrayExpression`、箭頭函數、`ThisExpression` |

scope 以 `Object.create(null)` 建（無原型，連 `constructor` 都摸不到，與擋 `MemberExpression`
互為雙保險）。

**函數表**：`countif(目標值, 欄位…)` 等於目標值的個數／`filled(欄位…)` 非空欄位數／
`sum(…)`／`min`／`max`／`round(值[, 位數])`／`floor`／`ceil`／`abs`／
`match(值, 比對1, 結果1, …[, 預設])`（找不到且參數為偶數個時回空字串）。
加新函數＝函數表加一行 ＋ 一個測試，不動 parser。

**數值轉換**：`toNum()` 用 `parseFloat` 並先剝除 `📝` 前綴（後端防轉型標記，見 issue.md），
非有限數一律當 0；比較運算子（`==` / `!=`）以字串比對，其餘運算子以數值比對。
`+` 在兩邊都不是字串時做數值加法（避免字串串接的意外）。

### 欄位取值規則（scope 組裝）

寫式子的人不需要知道「這個值是學生填的還是名冊給的」：

| 被引用欄位 | 取值 |
|---|---|
| type F / G / P / A / O | `column.value`，為空字串時退回 `column.savedContent` |
| type C ＋ format T | `column.savedContent`（名冊該欄文字） |
| type C ＋ format S | **遞迴計算該欄的結果值**（不是它的顯示字串） |
| type C ＋ format M / F | 丟錯（說明區塊／檔案檢視沒有可運算的值） |

**循環偵測**：遞迴時帶一個 `stack`，再次遇到同一個欄位 ID ＝丟錯
「計算欄互相引用形成循環（A → B → A）」，不進無限遞迴。

### 錯誤處理

`computeCalcColumn()` 一律回 `{ ok, text, error }`，**永遠不丟例外到 render**
（在模板裡呼叫，丟例外會整頁白畫面）。`ok === false` 時 FormField 顯示固定文案
**「這一題的計算設定有誤，請聯絡問卷管理者」**（danger 色），細節（`error`）走 el-tooltip
給管理者看，同時 `console.warn` 一次。**絕不讓 `NaN` 出現在畫面上**——結果非有限數
一律轉成錯誤態。

### 上線前檢查器（`tools/export.js`）

`checkContent_` 的 C-S 分支拆兩路：舊格式維持既有三條檢查；新格式做
**輕量結構檢查（不 parse）**——`::` 段數、運算式非空、括號配對、
指派行格式（非最後一行必須是 `名稱 = 式子`）、中間值名稱不得與欄位 ID 衝突、
**擷取所有識別字 token 比對欄位 ID／中間值／函數名是否都認得**、
偵測明顯誤用（單一個 `=` 當比較、出現 `.` 屬性存取、`=>`）。

**刻意取捨（要寫進 issue.md）**：檢查器**不引入 jsep**（`tools/export.js` 是手貼進
container-bound 專案的單檔 GAS 程式碼，塞 12KB 第三方 parser 維護成本不划算），
因此是 **best-effort 的靜態檢查**，抓得到打錯的欄位 ID、括號沒關、`=` 寫成比較這類
實際會犯的錯，但不保證文法完全正確。真正的把關在執行期 evaluator 的預設拒絕
＋ 前端的錯誤態顯示（作者預覽問卷時就會看到）。精靈（新增欄位）的 `calc` 項目
維持產生舊格式，**新格式手寫**——精靈要出運算式編輯器是另一個題目。

### 相容與遷移

- 舊 content（不含 `::`）行為零變化，不需要改任何既有問卷。
- 新舊在同一份問卷可並存（逐欄判定）。
- `sumUp()` 從 `columnRules.js` 搬到 `formula.js`（唯一呼叫點是 FormField），
  改名 `legacySumUp`，行為與文案原樣保留。

### 測試（`tests/formula.test.js`）

- 三段解析：模板有／無 `{}`、模板空、小數位數空／非數字、`::` 段數不足。
- 切行：引號內分號不切（`countif("是;否", …)`）、單引號、行尾多餘分號。
- 真實案例三個身分別的數字（一般 200+170×3=710／中低 100+85×3=355／低收 0）。
- 三元寫法與 `match` 寫法結果一致。
- 白名單拒絕：`constructor.constructor("return 1")()`、`window.localStorage`、
  `(() => 1)()`、`[1,2,3]`、`foo(1)`、`S99 + 1`、`S02 = 999` 全部回 `ok:false` 且**不丟例外**。
- 取值規則：F 欄 value 空時退回 savedContent、C-T 取 savedContent、C-S 遞迴取結果值、
  C-M/C-F 引用報錯、`📝` 前綴剝除。
- 循環偵測：A→B→A 與自我引用都回錯誤、不 stack overflow。
- 錯誤態：結果為 NaN／Infinity／除以零 → `ok:false`，畫面不出現 `NaN`。
- legacy：既有 `S02:170;…` 的輸出字串與舊 `sumUp` 完全一致（含 `N個欄位總和為：`）。
- 檢查器純函數（與 export.js 同規則的那份）：打錯欄位 ID、括號不配對、`=` 誤用。

### 檔案異動

| 檔案 | 異動 |
|---|---|
| `src/utils/formula.js` | **新增**：jsep 白名單 evaluator、`splitStatements`、`parseCalcContent`、`computeCalcColumn`、`legacySumUp`、`validateCalcExpression`（檢查器共用規則） |
| `src/utils/columnRules.js` | 移除 `sumUp`（搬到 formula.js） |
| `src/components/FormField.vue` | C-S 改用 `computeCalcColumn`，加錯誤態顯示（danger ＋ tooltip） |
| `package.json` / `vite.config.js` | 新增相依 `jsep`，加進 `CDN_IMPORT_MAP` |
| `tools/export.js` | `checkContent_` 的 C-S 分支支援新格式（輕量結構檢查） |
| `tests/formula.test.js` | 上節測試 |
| `plan/dataformat.md` | S 欄 content 說明改寫、C type 說明、實務用法補充改用新格式 |
| `plan/struct.md`、`CLAUDE.md` | utils 清單加 formula.js；相依表加 jsep |
| `plan/issue.md` | 記兩條：不做 callback 的理由、檢查器 best-effort 的取捨 |

### 明確不做

- **不做 callback / eval / new Function**（理由見上）、不引入 sandboxed iframe 或 Worker。
- **不把計算結果落地到紀錄表**。C-S 是唯讀展示欄，`writeRecord_` 對它維持不寫入
  （現況是 fall through 剛好寫成空字串，本 Phase 只補上註解說明這是刻意的）。
  真要留痕必須由後端用同一支 parser 重算（前端送來的數字不可信），那要把 jsep ＋
  evaluator 複製進 `Code.js` 並用測試鎖住兩邊一致——留待確有需求時另開 Phase。
- **不做精靈的運算式編輯器**、不支援迴圈／自訂函數／變數重新賦值／屬性存取。

---

## Phase 31：輸出 PDF——問卷列表 P 欄「輸出PDF」＋送出時產生＋登入頁取得（2026-09-16 設計定案）

### 動機

有些問卷填完要**印出來拿去核章**（家長、導師、行政單位蓋章），再到另一份問卷上傳核章後的掃描檔。
過去要管理者自己拿紀錄表套版、一份一份產生。本 Phase 讓問卷在送出時自動用 Google 文件範本
產生 PDF，填寫者當場拿連結，事後也能在登入頁重新取得。

「核章後上傳」**拆成另一份問卷**（用現有的 F-F 上傳欄），不在本 Phase 範圍——這樣 PDF 一定是
用「已送出、已驗證」的紀錄產生，紙本內容與紀錄天生一致，不必處理「產生後又改答案」。

### 定案表（2026-09-16 與維護者逐條討論）

| 決策點 | 選擇 |
|---|---|
| 設定位置 | **問卷列表 P 欄「輸出PDF」**＝Google 文件範本 ID，留空＝不輸出。加在尾端，既有欄位不位移（`plan/2026-summer.md` 允許的擴充方式） |
| 產生時機 | **送出成功後**由後端產生（`writeRecord_` appendRow 之後）；**產生失敗不擋送出**（紀錄已寫入），前端提示稍後到登入頁補拿 |
| 事後取得 | 開啟 PDF 的問卷，登入頁藍色「查詢是否填寫」**換成**「取得我的 PDF」（維護者判斷：有 PDF 就不需要查詢功能）；沒有送出紀錄＝警告「需完成填寫並送出後，才可產生 PDF」 |
| 交付方式 | **資料夾開「知道連結可檢視」，回傳檔案連結**，與 F-F／C-F 欄位同模型（維護者決定，見下方誠實邊界） |
| 存放 | ScriptProperties **`pdfFolderID`**；每人每份問卷**只有一個 PDF 檔** |
| 檔名 | `base64url(HMAC-SHA256(pdfNameSecret, JSON.stringify(['pdf', refer, record, 主鍵])))` + `.pdf`：好搜、檔名不露主鍵、不能從問卷 ID 窮舉反推主鍵 |
| 檔名密鑰 | 新增 **`pdfNameSecret`**（首次自動生成，比照 `jwtSecret`），**不可輪替**；不共用 `jwtSecret`（要能隨時換）或 `draftEncSecret`（暫存出事時要換） |
| 重新送出 | **Drive 版本覆蓋同一檔**（進階 Drive 服務 `Drive.Files.update`）：檔案 ID 與連結不變，舊版留在「管理版本」 |
| 簽名圖 | **支援但不強制**：範本放 `{{簽名:格名}}` 才插圖，沒放不影響 |
| 對照記錄 | **不另開試算表分頁**：靠檔名（HMAC）找檔，版本新鮮度記在檔案 description——不依賴 `draftSheetID`、不怕暫存表重建或 `draftEncSecret` 輪替 |

### 實作規格

#### 範本語法（Google 文件，內文／頁首／頁尾都認）

| 佔位符 | 印出 |
|---|---|
| `{{欄位ID}}`（type F） | 紀錄列該欄；`📝` 剝除；多選 `a;b` → `a、b`；檔案欄 fileID → Drive 連結（多檔空白分隔）；「不提供資料」「無資料」照原樣印 |
| `{{欄位ID}}`（type P） | 伺服器判定的主鍵值 |
| `{{欄位ID}}`（type A／O／G、C-T） | 產生當下名冊列該欄 |
| `{{送出時間}}` | 紀錄列 A 欄，`yyyy/MM/dd HH:mm:ss`（腳本時區） |
| `{{問卷名稱}}` | 問卷列表 A 欄 |
| `{{簽名:格名}}` | 紀錄列 D 欄依問卷列表 G 欄格名順序取 fileID，插成寬度上限 180px 的圖（全形冒號亦可） |

C-M／C-S／C-F **沒有可印的值**（C-S 計算結果不落地，見 issue.md），這類佔位符與打錯的 ID 一樣原樣留在
PDF 上、`console.warn` 記一筆；「檢查問卷格式」會事先警告。欄位 ID 與系統鍵撞名時欄位優先。

#### 後端（`src/Code.js`）

1. **`listValues_(listSheet)`**：`getMaxColumns() >= 16` 讀 `A:P`，否則讀 `A:O`。**舊表只有 15 欄時
   直接 `getRange("A:P")` 會丟例外讓整站掛掉**，所以不能無條件改讀範圍。`getQList_`、`writeRecord_`、
   認證骨架改用它；其他只用到 A~O 的讀取點不動。
2. **`readonlyAuthGate_`**：把 `mySubmitStatus_` 的認證骨架（冷卻 → `authRecord` → `_logins` → N 欄
   「開放進入」→ 伺服器判定主鍵 → 名冊有這個人）抽成共用函數，`mySubmitStatus_` 與新的
   `myRecordPdf_` 都走它——新入口字面上共用同一段程式，不可能變成防枚舉旁路。名冊列一律用
   伺服器判定的主鍵查（`authArrayFromClaims_`），不用前端傳來的值。
3. **純函數**（可 vitest）：`pdfPlaceholders_`（抽出 `{{…}}`）、`pdfValueMap_`（組值）、
   `pdfMissingKeys_`、`pdfDescription_`（新鮮度字串）、`pdfTemplateOf_`（P 欄，舊表 undefined → 空字串）。
4. **填值 `fillPdfDocument_`**：兩輪。第一輪把範本佔位符換成**這次產生專用、帶亂數 nonce 的記號**；
   第二輪才逐一把記號換成值（先插值再刪記號，避免整段文字刪光後元素被移除）。填寫者在文字欄打的
   `{{P01}}` 是第二輪才進文件，不會被當成佔位符再換一次。簽名圖插在記號所在文字段**之前**
   （記號在段首）或**之後**（其他位置，不拆字串）——範本建議把簽名佔位符單獨放一行或一格。
5. **產生 `generateRecordPdf_`**：範本 `makeCopy` 到部署帳號**根目錄**（不進分享資料夾）→
   `DocumentApp` 填值 → `saveAndClose()`（少這行 PDF 是替換前的內容）→ `getAs('application/pdf')`
   → `finally` 暫存文件丟垃圾桶。存放在 `ScriptLock` 內：資料夾找同名檔（多個取最新、其餘丟垃圾桶），
   有就 `Drive.Files.update` 覆蓋並更新 description，沒有就 `createFile`。未啟用進階 Drive 服務直接丟錯。
6. **新鮮度**：description＝`sheet-machine PDF tick=<送出ms> template=<範本ID>@<範本最後修改ms>`。
   登入頁取得時字串完全相同才直接回連結；**送出時間或範本有變就重新產生**（範本改版後舊 PDF 會在
   本人下次取得時自動換新版面）。
7. **`writeRecord_`**：P 欄有值時產生，回傳多 `pdf: { url } | null`、`pdfError: boolean`；回條信多一行 PDF 連結。
8. **新 RPC `myRecordPdf(referSSID, recordSSID, auth)`**：認證不過回 `false`／冷卻形狀；P 欄空
   `{pdfDisabled}`；無紀錄 `{noRecord}`；產生失敗 `{failed}`；成功 `{url, lastTick, generated}`。
   也涵蓋「功能中途才開啟、之前送出的人還沒有 PDF」與「送出時產生失敗」的補拿。
9. **管理者工具 `listRecordPdfs()`**（編輯器手動執行）：檔名是 HMAC、從資料夾認不出誰是誰，這支把
   每份有開 PDF 的問卷、每人最新送出對應的連結印到執行紀錄。它是 public 函數（編輯器只能跑沒底線的），
   google.script.run 也叫得到，所以開頭擋「執行者必須是部署帳號本人」、不回傳任何東西。
10. **`appscript/appsscript.json`** 加 `enabledAdvancedServices` Drive v3。

#### 前端

- `src/utils/recordPdf.js`：`pdfResultKind(res)` 分類回應＋`PDF_MESSAGES` 文案（純函數，有測試）。
- `App.vue`：`currentSheet.pdfEnabled` 時第二顆按鈕換成「取得我的 PDF」（掛 loading 小遊戲、
  冷卻共用登入倒數），成功顯示「開啟 PDF」連結與版本時間；結束頁顯示「開啟 PDF」或產生失敗提示。
  換問卷時清空兩者。

#### `tools/export.js`

- 列表讀寫改 16 欄（舊表存檔前補到 16 欄，只在尾端加欄）；「新增問卷」P 欄留空；
  「修改問卷設定」對話框加「輸出PDF」欄位。
- 檢查器：P 欄 ID 格式；範本打不開＝錯誤；佔位符對不到欄位 ID／系統鍵／簽名格名＝警告；
  引用 C-M／C-S／C-F＝警告。

### Code review 修正（2026-09-16，同日）

實作完後跑 code review，維護者要求只修「程式會做錯事」的與效能類，以下都已補測試（每條都用故意改壞的方式確認測試抓得到）：

| 問題 | 修法 |
|---|---|
| 登入頁拿到的 PDF 連結換人後還留在畫面上（共用電腦看得到上一個人的 PDF） | `myPdf` 在認證欄位任何變動（換人輸入、登入、送出、結束時清空）時收掉；`loginView`、`endView` 也明確清 |
| P 欄只要非空就當範本 ID，寫個備註就打開 PDF 功能、每次失敗 | `pdfTemplateOf_` 只認 `^[-\w]{25,}$`（與檢查器同規則），其他一律當沒設 |
| 同名檔去重留最新的，已經發出去的連結被丟垃圾桶 | `existingPdfFile_` 改留**最早建立**的（連結最早發出去的那個） |
| 資料夾在共用雲端硬碟時覆蓋一律 404 | `Drive.Files.update` 帶 `{ supportsAllDrives: true }` |
| 比較慢的舊版產生蓋掉剛存好的新版 | 覆蓋前 `pdfTickOf_` 解析現有 description 的送出時間，現有的比較新就不寫 |
| 鎖包住整段 Drive 讀寫，尖峰拖垮線上暫存等只等 10 秒的功能 | 先不上鎖找檔，有就直接覆蓋；只有要新建時才拿鎖、鎖內再找一次 |
| 送出沒有次數限制，拿有效 token 反覆送出可燒光全站建立文件額度 | `claimPdfGeneration_`：每人每份問卷在窗口內最多產生 `pdfGenMax` 次（預設 10 次／`pdfGenWindowMinutes` 360 分，CacheService 上限 6 小時）；超過時送出照常、回 `pdfThrottled`，登入頁回 `{pdfThrottled, retryMinutes}`；「已是最新版直接回連結」不算次數 |
| 佔位符被超連結等格式切開時替換默默失敗 | 第一輪後檢查記號有沒有真的出現，沒有就列入回傳與 `console.warn` |
| （效能）沒開進階 Drive 服務時先整套產生才失敗 | 檢查移到 `pdfTarget_` 最前面 |
| （效能）每個佔位符對內文、頁首、頁尾都跑一次替換 | 只對文字裡真的有這個佔位符的區段呼叫 |
| （效能）一次查詢讀名冊 9～10 遍 | 骨架重用 `draftKey_` 結果、名冊只讀一次並回傳 `headers` 給呼叫端（剩 5 次，其中 authRecord 的 3 次與 readRecord_ 共用未動） |
| （效能）`listRecordPdfs` 每人讀一次密鑰 | `pdfFileName_` 可傳入先讀好的密鑰 |
| 連結自己拼網址 | 一律用 Drive 回的 `getUrl()`（需要時自帶 resourcekey）；範本裡的檔案欄也是，檔案不見印「（找不到檔案）」不讓整份失敗 |

維護者判斷**不修**：文字欄內容被試算表自動轉型（文字欄不會填數字）、「開放進入＝否會擋掉 PDF 補拿」的操作說明（管理者就是維護者本人）。
**改不了**：送出後改了簽名格順序，重產的簽名圖會對錯格（紀錄表沒存送出當時的格名）。

### 誠實邊界

- **連結分享的代價（維護者已知並接受）**：拿到**資料夾**網址的人能看到所有人的 PDF；檔案連結永久有效、
  可匿名開啟、系統查不到是誰看的。檔名 HMAC 只藏主鍵，不藏內容。
- **`pdfNameSecret` 換掉或遺失**＝每個人下次產生都找不到舊檔、另建新檔，**舊連結停在舊版**。
- **版本保留**：依 Google Drive 說明，一般檔案舊版本 30 天後或超過 100 個版本會被清，除非標「永久保留」。
- **額度**：每次產生（送出、或範本改版後的取得）用掉一份「建立文件」額度，官方配額表個人帳號
  250 份／天、Workspace 1,500 份／天，全系統共用；`makeCopy` 是否計入要實測。
- **名冊值取產生當下**：名冊改了姓名，要等下次產生才會反映。
- **計算欄印不出來**：要印金額得先把運算式搬到後端重算，另開 Phase。
- **無法單元測試的部分**：`DocumentApp` 填值、`makeCopy`／`getAs`／`Drive.Files.update` 只能實機驗證。

### 驗收

- `npm run lint`、`npm test`、`npm run build` 全過。
- 實機：
  1. 範本放一般欄位、名冊欄、`{{送出時間}}`、`{{簽名:…}}`、多行文字、含 `$` 的值 → 送出 → 結束頁連結打得開、內容正確、暫存文件已進垃圾桶。
  2. 同一人修改後重送 → **連結不變**、內容更新、「管理版本」有舊版。
  3. 登入頁「取得我的 PDF」：已送出 → 直接回連結（不重產）；改範本後再取得 → 重產新版面；沒送出 → 警告；認證錯 5 次 → 冷卻倒數。
  4. 文字欄輸入 `{{P01}}` → PDF 上照原樣印出、不被換成主鍵。
  5. 舊 15 欄問卷列表不加 P 欄 → 全站照常。
  6. `listRecordPdfs()` 在編輯器執行有輸出；從前端 console 以 `google.script.run.listRecordPdfs()` 呼叫無效果。

---

## Phase 32：簽名欄位（程序單）——欄位內簽名／清除＋簽完即鎖定（2026-12-14 設計定案；同日實作完成，未部署——待端對端實機驗證）

### 動機

新問卷需求是「程序單」：使用者一關一關找關主簽名，關主可以當面在使用者裝置上簽，也可以用 email 邀請遠端簽。
現行模式的問題**不是沒地方簽，而是關主簽的時候看不到內容**：簽名 drawer 要等按下送出、跑完差異確認之後才出現，
畫面上只有空白簽名板和格子名稱，問卷內容已經收起來了。關主不知道自己在擔保什麼。

### 定案表（2026-12-14 與維護者討論）

| 決策點 | 選擇 |
|---|---|
| 模式開關 | **問卷設定參數**：問卷列表尾端新增 **Q 欄「簽名模式」**（`plan/2026-summer.md` 允許的尾端加欄）。空白或`傳統`＝原始模式（問卷列表 G 欄，填完按送出才跳出 drawer 一次簽完，**零變化**）；`寬鬆`、`嚴格`＝簽名欄位模式（見下方「寬鬆與嚴格」） |
| 簽名放哪（欄位模式） | **簽名欄位**：對照表單新增一種欄位（暫定 type `F`＋format `W`，`W` 目前沒有用過）。它排在第幾欄，就是在那個位置簽。content＝給關主看的說明（markdown，例「請確認上方請假日期與事由無誤後簽名」） |
| 欄位上的按鈕 | 簽名欄位本身有兩顆按鈕：**「簽名」**（打開簽名 drawer，只簽這一格；也可以改發 email 邀請）、**「清除簽名」**（簽過才出現）。FormToolbar 不加按鈕 |
| drawer | **同一個簽名 drawer，兩個打開的地方**：欄位模式從欄位按鈕打開；傳統模式維持在送出流程裡打開 |
| 簽完就鎖（欄位模式） | **分段鎖**：簽名欄把問卷切成一段一段，每個簽名只擔保、只鎖住**自己這一段**＝從上一個簽名欄（不含）到自己；沒有上一個簽名欄就從第一題開始。最後一個簽名欄之後的欄位沒有人擔保，永遠可改 |
| 傳統模式的鎖 | **不加新規則**：傳統模式本來就是「送出後鎖定」，回來修改時要重新簽（一直以來都是這樣） |
| 送出後再回來修改 | 欄位模式比照傳統模式：送出後這一輪的簽名就用掉了（`consumed`），回來修改要重新找關主簽 |
| 簽完即存 | 欄位模式簽完當下就上傳 Drive＋登記（程序單會分好幾天跑，只放在畫布上，關掉網頁就沒了）。欄位顯示「已簽」＋縮圖 |
| 紀錄落地 | 簽名圖 fileID 寫進紀錄表**這一欄自己的格子**（同檔案欄），不擠 D 欄；欄位模式的 D 欄留空 |

### 寬鬆與嚴格

| | 寬鬆 | 嚴格 |
|---|---|---|
| 「簽名」按鈕何時能按 | 上方欄位都通過檢查（避免關主簽到一半空白的內容） | 同左，**且**上一個簽名欄已經簽了 |
| 還沒簽的簽名欄**下方**欄位 | 可以先填 | 鎖住，簽完才開放 |
| 送出 | 每個簽名欄都要簽完 | 同左 |

### 清除簽名只清這一關（2026-12-14 維護者決定）

清除第 k 關只解鎖第 k 段（上一個簽名欄到第 k 關之間；沒有上一個就從第一題開始），**下面已簽的關不受影響**。
這跟分段鎖是同一件事：每一關只擔保自己那一段，所以改第 k 段不牽動別關的簽名。

- 代價（已接受）：第 k+1 關的關主簽名時看得到第 k 段內容，但他的簽名不擔保那段；第 k 段事後被改，第 k+1 關的簽名照樣有效。
  程序單「每位關主只對自己那一關負責」的用法下這是對的。
- 嚴格模式：順序只在**簽名當下**檢查（上一關沒簽，這一關的「簽名」按鈕不能按）。之後清掉第 k 關，第 k+1 關的簽名保留；
  送出時仍要求每一關都簽好，所以第 k 關一定會被補簽。

### 實作要點（草案）

- **問卷列表 Q 欄**：`listValues_` 目前依欄數讀 `A:P` 或 `A:O`，要擴充成依實際欄數讀到 Q（**直接 `getRange("A:Q")` 會讓舊表整站掛掉**，
  同 Phase 31 的教訓）；`tools/export.js` 的讀寫、設定對話框、「新增問卷」一起加欄。值不是三個合法字之一＝檢查器報錯。
- **drawer 拆元件**：目前寫死在 `src/App.vue`（約 217–252 行，輪播＋「回去修改／送出」按鈕）。拆成 `SignatureDrawer.vue`，
  用參數決定簽哪幾格：傳統模式＝全部、底部按鈕維持原樣；欄位模式＝單格、底部按鈕改成「簽好了／取消」。簽名板邏輯沿用
  `useSignatures.js`（iPadOS 13 初始化時機的處理照舊）。drawer 裡再顯示一次欄位 content 的說明。
- **本機簽完即存**：新增 RPC（暫名 `saveFieldSignature(token, refer, record, columnID, dataUrl)`），用 `authByToken_` 認證，
  主鍵由伺服器端判定；PNG 存進 `universalStorageID`，在 `_invites` append 一列 `signed` 快照。簽名格鍵＝欄位 ID；
  尾端加第 15 欄「來源」（本機／邀請）——在尾端加欄不會影響既有 reader 的欄位索引。清除沿用既有 `revokeInvite` 路徑
  （append `revoked` 終態、簽名檔進垃圾桶），不刪列。
- **送出**：`writeRecord_` 對 `W` 欄比照 `resolveSignatureSources_`，從 `_invites` 最新列查出 fileID 落地；**前端沒有傳 fileID 的通道**
  （維持現有安全設計）。有任何 `W` 欄未簽＝整筆擋下；後端也要重驗嚴格模式的順序（不能只靠前端鎖按鈕）。
- **遠端邀請（欄位模式）**：受邀者看到同一份唯讀問卷，從該欄位按鈕打開 drawer 簽名，不再是最後的獨立步驟。
- **鎖定要連帶擋住的路徑**：FieldValueSwitch 切換答案來源、載入線上暫存或本機暫存、匯入檔案——任何會改到被鎖欄位的動作都要擋
  （或提示先清除簽名）。
- **PDF**：`{{W欄位ID}}` 直接插簽名圖；舊的 `{{簽名:格名}}` 照舊。
- **周邊**：`tools/export.js` 輸出時把 `W` 欄的 fileID 轉成連結（同檔案欄）；檢查器新增規則：Q 欄是傳統卻有 `W` 欄、
  Q 欄是欄位模式卻沒有 `W` 欄或 G 欄還有值＝錯誤；`W` 的 content 空白＝警告。
- **文件**：dataformat.md（問卷列表 Q 欄、format 表）、struct.md（簽名機制）、issue.md（簽完即鎖的理由）、README、CLAUDE.md。

### 實作紀錄（2026-12-14）

**跟上面草案不同的地方**

- **簽名欄用 type C＋format W，不是 type F**：比照號碼欄（C-K）。type F 會被當成作答題，暫存、答案來源切換、必填檢查、
  送出前差異都會套上去，簽名欄全用不到。C-W 因此成為第二種會寫進紀錄表的 C 欄（issue.md 已更新）。
- **後端加了內容雜湊比對**（草案沒寫）：簽名（或寄遠端邀請）當下把那一段答案算成雜湊，記在 `_invites` 第 15 欄；
  送出時用送出的答案重算，不同就擋下。沒有這一步，「簽完即鎖」只是畫面上的鎖，改得掉。第 15 欄就是這個雜湊，
  草案說的「來源」欄沒有加——本機簽的列 A 欄寫字面 `本機簽名`，`listInvites` 據此回 `source`。
- **drawer 沒有拆成 `SignatureDrawer.vue`**：原本的簽名 drawer 加一個 `fieldSignColumn` 狀態，非 null 就是「只簽這一格」
  （標題、說明、底部按鈕跟著換），傳統模式的畫面一行沒動。拆元件風險大、這次不必要。
- **遠端邀請的受邀者畫面沒有改成「從欄位按鈕簽」**：維持原本受邀者畫面（唯讀問卷＋最下方簽名板），只把格名換成欄位名稱、
  帶出簽名欄的說明。
- **受邀者唯讀畫面現在會攤出答案**（草案沒寫，順手修）：原本唯讀時輸入框整個收起來，遠端關主看不到任何答案。
  傳統模式的遠端簽名也一起受惠。
- **鎖住的題目怎麼擋其他改值路徑**：答案來源切換跟著輸入框一起停用；匯入暫存檔略過鎖住的題目；**線上暫存還原不略過**
  （換裝置時要靠它拿回簽名當下的內容）。清除暫存答案會重新載入，內容回到原值的話送出時會被雜湊擋下並說明。

**新增／改動**

- `src/Code.js`：`listValues_` 依欄數讀到 Q；`getQList_` 回 `signMode`；簽名欄位一節（`signModeOf_`、`signSegmentIds_`、
  `signSegmentHash_`、`fieldSignGateError_`、`resolveFieldSignatures_`、`decodeSignaturePng_`、RPC `saveFieldSignature`）；
  `sendInvite` 多收 `segmentValues`；`listInvites` 回 `source`；`inviteeLogin` 回欄位名稱與說明；`writeRecord_` 簽名欄裁決；
  PDF `{{簽名欄ID}}` 插簽名圖；`_invites` 15 欄。
- 前端：`utils/signFields.js`（分段鎖、寬鬆／嚴格、按鈕可用性）；`useInvites` 加 `saveFieldSignature`／`clearFieldSignature`；
  `FormField` 加簽名欄區塊、`lockReason`／`showValue` 答案框；`App.vue` 接線（登入即查簽名狀態、送出前檢查每一關都簽了、
  欄位模式不亂數出題）；`TempTransferDrawers` 匯入略過鎖住的題目；`InviteeSignDialog` 顯示答案與說明。
- `tools/export.js`：問卷列表 17 欄、設定對話框加「簽名模式」、檢查器規則（Q 欄值、傳統卻有簽名欄、欄位模式沒簽名欄／
  G 欄有值／開亂數、簽名欄沒說明／上方沒題目）、匯出把簽名欄 fileID 轉連結且不被名冊蓋掉、PDF 檢查認得 `{{簽名欄ID}}`
  （順手修 Phase 33 漏掉的：PDF 檢查原本說號碼欄「沒有可印的值」，其實印得出來）。
- 測試：`tests/signField.test.js`（後端 24 例）、`tests/signFields.test.js`（前端鎖定規則 13 例）、
  `tests/signFieldChecker.test.js`（檢查器 9 例）、`tests/invites.test.js` 改成 15 欄。全套 39 檔 724 例通過；
  拿掉雜湊比對與嚴格順序檢查時有 3 例失敗（確認測試真的守得住）。

**待人工驗收（實機）**

1. 寬鬆：填第一段 → 按「簽名」→ 關主簽 → 第一段變唯讀並顯示答案；第二段還能填；清除第一關後第一段可改、第二關的簽名還在。
2. 嚴格：第二關的「簽名」在第一關簽完前不能按，下面的題目鎖住；簽完依序開放。
3. 換一台裝置登入：載入線上暫存 → 簽過的段落內容正確 → 能送出；不載入 → 送出被擋、訊息說明清楚。
4. 遠端邀請：從簽名 drawer 寄出 → 那一段鎖住 → 受邀者畫面看得到答案和說明 → 簽完回來按「更新簽名狀態」→ 送出。
5. 送出後重新登入：每一關都回到未簽，要重簽。
6. 匯出、PDF `{{簽名欄ID}}`、回條信的簽名連結。
7. iPad（iPadOS 13）上從欄位打開簽名 drawer：簽名板尺寸正確（填寫 drawer 沒關，簽名 drawer 疊在上面）。

---

## Phase 33：號碼欄——第一份問卷送出時發號、第二份問卷帶入（116cap 需求，2026-12-14 設計定案；同日實作完成，未部署——待端對端實機驗證）

### 動機

116cap 的實體流程：使用者先填第一份問卷，送出必要欄位後拿到一個序號；接著開第二份問卷（程序單，搭配 Phase 32 簽名欄位），
帶著序號一關一關跑完。序號只要在手機畫面上看得到，不印紙本。

### 定案表（2026-12-14 與維護者討論）

| 決策點 | 選擇 |
|---|---|
| 發號的人 | **同一個 Code.js 後端**，不另外架 GAS API（另架一支就要再做一套認證，等於多一個沒有防窮舉保護的入口；也多一套部署要維護） |
| 欄位 | 新 format `K`，搭 **type `C`**（實作時改：type F 會被前端當作答題，暫存／答案來源切換／必填／差異比對都會套上去；C-K 成為唯一會寫進紀錄表的 C 欄，見 issue.md）。**content 空白＝發號欄**（這份問卷送出時發號）；**content＝另一份問卷的 referSSID＝帶入欄**（顯示並記錄那份問卷發給同一個人的號碼）。兩種都由後端在送出時寫進紀錄，前端不能自己傳號碼 |
| 發號時機 | 第一份問卷**送出成功時**（`writeRecord_` appendRow 前，在排隊鎖裡取號） |
| 號碼規則 | **日期＋流水號**，格式 `MMDD-NNN`（例 `1214-005`；流水號補滿 3 位，超過 999 照長），**每天從 1 開始**（以腳本時區的日期切日）。日期取發號當天，跨天也不會撞號。**號碼不回收**：同一份問卷、同一個人只發一次，重新送出、換裝置登入都拿到原本的號碼 |
| 顯示 | 手機畫面即可，不印紙本。第一份問卷的送出完成頁用大字顯示號碼；第二份問卷的帶入欄置頂顯示 |
| 存放 | 暫存試算表新增 **`_tickets`** 分頁，純 append、表頭凍結：A 發號時間 ms／B referSSID／C 主鍵（過 `pkeyCell_` 帶 📝）／D 欄位 ID／E 號碼。下一個號碼＝排隊鎖內數「同一份問卷、同一天」已發列數＋1，不另存計數器 |
| 沒有號碼的人 | **第二份問卷直接不讓登入**（維護者決定）：有帶入欄的問卷＝連鎖問卷，登入時查不到前一份問卷發給這個人的號碼就擋下，文案「請先完成第一份問卷取得號碼」。送出時後端再查一次（防線不能只放登入） |

### 連鎖問卷的登入檢查（2026-12-14 定案）

- **沒有新的對外 API**：發號在 `writeRecord_` 裡做，查號在登入（`readRecord_`）裡做，都是既有 RPC 的一段。不新增可以單獨呼叫的「取號」RPC。
- **檢查要放在身分驗證通過之後**：先過 `checkLoginThrottle_` → `authRecord`，驗證通過才查號碼。順序反過來的話，
  沒登入的人就能拿「擋下的訊息不同」來試探某個身分證號有沒有做過第一份問卷。
- **查不到號碼不算登入失敗**：不計入 `recordLoginAttempt_` 的連錯次數（帳密是對的，只是還沒做完第一份）。
- **只擋填寫者**：遠端簽名的受邀者（關主）走 OTP 登入，不檢查號碼。
- 「過了 A」的定義＝A 已經發號給這個人＝A 送出成功過；跟 A 現在是否已截止無關（號碼留在 `_tickets`）。
- 鏈可以更長：C 的帶入欄也指向 A 即可（號碼跟著人走，B、C 都顯示同一個號碼）。

### 實作要點（草案）

- **兩份問卷要用同一種主鍵**（例如都用身分證字號），帶入欄才對得上同一個人。這無法跨問卷自動檢查，要寫進問卷作者說明。
- 取號在 `writeRecord_` 內、和寫入紀錄同一把 ScriptLock；先查 `_tickets` 有沒有 (refer, 主鍵, 欄位) 的舊號，有就沿用。
- 需要 `draftSheetID`；未設＝發號欄整筆擋下並記 `_errors`（號碼機不能靜默降級成沒有號碼）。
- 號碼欄不受 Phase 32 影響，**可以先於 Phase 32 實作**：第一份問卷用傳統簽名也行。
- 「查詢我填答了沒」也回傳號碼（關掉頁面後找得回來）。
- PDF：`{{K01}}` 印出號碼。檢查器：帶入欄的 referSSID 不在問卷列表＝錯誤；同一份問卷有兩個發號欄＝錯誤。
- 文件：dataformat.md（format 表、`_tickets` 分頁）、struct.md、README（116cap 使用說明）。

### 實作紀錄（2026-12-14）

- 假設 A 問卷是到現場才填（發號時間＝A 送出時間）；如果有人會在家先填，要改成「到現場報到才發號」。
- 後端（`src/Code.js`「號碼欄」段）：`formatTicket_`／`findTicket_`／`nextTicketSeq_`（純函數）、`issueTicket_`（ScriptLock 內查舊號或 append 新號，
  拿不到鎖回 null → 擋下請再按一次）、`fillTicketColumns_`（登入／查詢時填 savedContent，回查不到號碼的帶入來源）、
  `assignTicketColumns_`（送出時寫 column.value＝`📝`＋號碼）。`readRecord_` 在身分驗證通過後擋 `ticketRequired`；
  `writeRecord_` 跳過 C-K 的前端值、檢查全過後才發號、回傳 `ticket`、回條信加一行號碼；`mySubmitStatus_` 回 `tickets`；`pdfValueMap_` 印號碼。
- 前端：`utils/ticket.js`、FormField 的 C-K 大字號碼、結束頁「你的號碼」、MyStatusDrawer 號碼、登入被擋提示。
- `tools/export.js`：C 合法 format 加 `K`、content 格式檢查、一份問卷最多一個發號欄、帶入來源要在問卷列表且不能是自己、
  `injectRefer` 不拿名冊蓋掉號碼。**要手動貼進 container-bound 專案**。
- 測試：`tests/ticket.test.js`（19 例，含故意拿掉登入檢查會失敗的驗證）、`tests/ticketFrontend.test.js`（4 例）。
- **待人工驗收**：(1) 116cap 確認 `draftSheetID` 已設；(2) 實機兩份問卷：A 送出拿號、B 沒號登入被擋、有號登入看得到號碼、B 送出紀錄有號碼；
  (3) 隔天第一個人是 001；(4) 同一人重送號碼不變；(5) 匯出工具輸出的號碼欄有值；(6) PDF `{{號碼欄ID}}`。

