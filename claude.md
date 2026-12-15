# Sheet Machine - Claude Code 專案指引

## 專案概述

這是一個基於 Google Apps Script + Vue.js 的動態表單系統，使用 Google Sheets 作為後端資料庫。

## 技術棧

- **前端**: Vue 3（`<script setup>` + composables）+ Element Plus + Lodash
- **後端**: Google Apps Script
- **建置工具**: Vite + vite-plugin-singlefile
- **測試/品質**: Vitest + ESLint（flat config）+ Prettier
- **部署工具**: clasp (Google Apps Script CLI)

## 使用套件（開發規範）

新需求優先用下面已裝的套件解決，不要另掛同性質的新依賴；真的需要新套件先討論。
版本以 `package.json` 為準。

### dependencies（會被打進單一 HTML）

| 套件 | 用途 / 使用規範 |
|------|----------------|
| `vue` | 前端框架，一律 `<script setup>` |
| `element-plus` | UI 元件庫（全量引入）；彈窗規範見「重要檔案」——全站零 el-dialog、禁用 ElMessageBox（改用 useConfirmDrawer） |
| `@element-plus/icons-vue` | 現僅為 element-plus 內部相依（drawer 關閉鈕、select 箭頭等自帶圖示）；**專案模板不再用它**，全域註冊已移除，UI 圖示改走 FontAwesome CDN（見下方「圖示規範」） |
| `lodash` | 陣列/物件操作（`_`） |
| `dayjs` | 日期格式化（`utils/formatters.js` 的 dateConverter、`utils/sheetFlow.js` 等） |
| `dompurify` | 所有 `v-html` 前必過的消毒層（`utils/markdown.js`） |
| `marked` | Markdown 轉 HTML 引擎（同上，輸出必過 DOMPurify） |
| `signature_pad` | 簽名板（`composables/useSignatures.js`） |
| `uuid` | 產生識別碼 |
| `diff` | 產生 unified patch（`components/DiffText.vue` 的 `createTwoFilesPatch`，送出前差異對照） |
| `diff2html` | 把 patch 轉成 HTML（同上；輸出必過 DOMPurify 才 v-html）。**CSS 走 index.html 的 jsDelivr `<link>`，版號與 import map 兩處必須同步** |
| `jsep` | 計算欄（C-S）運算式的 **parser**（`utils/formula.js`）。**只 parse 不執行**——能不能跑由我們自己的白名單 evaluator 決定（只認六種節點、擋掉 `MemberExpression`、函數查表）。**全系統禁止 `eval` / `new Function`**，理由見 plan/issue.md |
| `three` | loading 小遊戲的 3D 模式（`utils/loadingScene3d.js`）。**唯一一個「動態 import」的 library**——只在該次 loading 抽中 3D 時才載，載不到就整場留在 2D，不像其他 library 掛掉就白畫面。除了這支 renderer 以外不要用它 |

### devDependencies

| 套件 | 用途 |
|------|------|
| `vite` + `@vitejs/plugin-vue` + `vite-plugin-singlefile` | 建置：app 程式碼＋樣式內聯成單一 `dist/index.html`（GAS 部署格式）；vendor library 外部化走 CDN（見下方「依賴策略」） |
| `sass` | SCSS 主題層（`src/styles/`，配色來源 `src/theme/colors.config.js`） |
| `vitest` | 單元測試 |
| `eslint`（flat config）+ `eslint-plugin-vue` + `eslint-config-prettier` + `@eslint/js` + `globals` | Lint（含 `vue/no-undef-properties`） |
| `prettier` | 格式化 |
| `clasp` + `@types/google-apps-script` | GAS 推送/型別 |

**依賴策略：library 走 CDN（單檔只留 app 程式碼）**——原「禁止 CDN」紅線已解除。
建置時 `vite.config.js` 把 dependencies 標成 `rollupOptions.external`，不打進 bundle，
改由注入的 **import map**（`<script type="importmap">`，`CDN_IMPORT_MAP`）於執行期解析到
**esm.sh** 的 ESM build；`element-plus` 帶 `?external=vue` 與 app 共用同一份 vue 實例。
`dist/index.html` 只內聯 app 自身程式碼（vendor 外部化後約 146 KB，原本 1.6 MB）。
外部資源（`index.html` 的 `<link>`／import map）singlefile 不 inline，原樣留在 dist、
於 GAS 沙盒 iframe 執行期載入。清單：

- **JS library**（import map → esm.sh）：vue、element-plus、lodash、dayjs、dompurify、
  marked、signature_pad、uuid、diff、diff2html、jsep、three（**唯一動態 import，載不到只是
  loading 遊戲退回 2D，不會白畫面**）。改版本要**同步改** `vite.config.js` 的
  `CDN_IMPORT_MAP` 與 `index.html` 的 CSS `<link>` 版號（element-plus、diff2html 各一條，
  兩處版本必須一致）。
- **CSS／字型／其他 `<link>`／`<script>`**：Element Plus CSS（jsDelivr）、FontAwesome
  6（cdnjs）、Noto Sans TC 黑體（Google Fonts，全域 `--el-font-family` 設在 `src/style.scss`）、
  PapaParse（cdnjs `<script>`）。
- `@element-plus/icons-vue` 未被 src 直接 import，不列 import map，由 esm.sh 的
  element-plus build 內含。

**取捨（務必知道）**：核心 library 走 CDN 後，**CDN 掛掉或被 GAS 沙盒 CSP 擋住 = 整頁
白畫面**（不再像單檔那樣自帶）。加/換 library 一律走上述 CDN 機制，不再往 bundle 塞；
dev（`npm run dev`）由 Vite 從 node_modules 解析、不注入 import map（`apply:'build'`）。

### 圖示規範：走 FontAwesome CDN，非不得已不准用 emoji

- UI 圖示**一律用 FontAwesome 6**（免費 solid + brands，cdnjs `<link>` 掛在 `index.html`），
  模板寫 `<i class="fa-solid fa-xmark"></i>` / `<i class="fa-brands fa-github"></i>`；
  按鈕內圖示沿用 `<el-icon class="el-icon--left/right">` 外殼包住 FA 的 `<i>`（保留 element-plus
  的對齊/間距），例：`<el-icon class="el-icon--right"><i class="fa-solid fa-chevron-down"></i></el-icon>`。
- **不准**在模板/字串裡放 emoji 當圖示，也不再用 `@element-plus/icons-vue`（全域註冊已移除）。
- 既有 emoji 例外（Code.js 的 📝 資料標記、pixelSprites 像素畫）維持不動——見 plan/issue.md，
  新程式不再新增 emoji 例外。

## 重要檔案

| 檔案 | 說明 |
|------|------|
| `README.md` | 對外安裝／維運入口：系統架構、雙 GAS 專案部署步驟、**ScriptProperties 完整清單（兩專案各一張表）**、loading 小遊戲換主題/關閉指引（含小人共用說明）、文件導覽。給第一次拿到專案的人看 |
| `src/App.vue` | 主元件：狀態編排、對話框流程、GAS 呼叫 |
| `src/components/` | UI 元件：FormField（左側狀態邊界條：細線＋頂端狀態圖示；檔案欄就地選檔上傳，下方限制說明在上傳中換成進度條——FileUploadDrawer 已退役，見 plan/issue.md）、FieldValueSwitch（答案來源 el-segmented：預設值/你上次的/暫存/你現在填的，切了自動帶入）、SubmitDiffDrawer、DiffText、SheetCard、FormToolbar、FormStatusTags（填寫狀態 tag 群：已填過 N 次／本機備份／遠端備份，60 秒後縮成 icon）、SignatureToolbar、JwtCountdownBar、FieldTimeline、LifecycleTimeline、InviteeSignDialog、PinCodeInput、MultiSelectDrawer、TempTransferDrawers、ConfirmDrawer、LoadingGame（8-bit 跑步跨欄小遊戲；每次掛載隨機抽 2D 像素或 3D voxel renderer，元件本身只管模擬與狀態編排）、StatDialog、MyStatusDrawer（查詢我填答了沒，需認證的唯讀查詢）、ErrorAlert、AppFooter（版權列單一來源）——各元件職責與彈窗規範（全站零 el-dialog、drawer 方向、`.drawer-flow-title`）見 plan/struct.md「前端元件細節」 |
| `src/composables/` | 有狀態共用邏輯：useCrypto、useGasRpc、useDraft、useInvites、useSignatures、useJwtSession、useConfirmDrawer（全站禁用 ElMessageBox）、useLoadingGame、useFileUpload（檔案欄上傳的單例狀態，App 據 `anyUploading` 停用送出鈕）——細節見 plan/struct.md |
| `src/utils/` | 純函數：columnRules、columnPrep、formula（計算欄運算式：jsep parse＋白名單 evaluator，Phase 30）、signFields（簽名欄位的分段鎖與寬鬆／嚴格規則，Phase 32）、recordPdf（輸出 PDF 回應分類，Phase 31）、fileUpload（檔案欄設定解析與選檔檢查）、tempQueue、tempStorage、draftCipher、sentinels、fieldChips、submitDiff、markdown、multiSelect、formatters、jwt、timeline、sheetFlow、pixelSprites（側面跑者四幀＋蹲姿、正面 indicator，三個元件共用）、loadingArt（loading 遊戲的道具/尺寸/校園段寬，兩種 renderer 的單一來源）、loadingScene2d、loadingScene3d（兩個 renderer 工廠函數，無 module 層狀態）——細節見 plan/struct.md |
| `src/theme/colors.config.js` | 主題配色單一來源（含 WCAG 實測對比度）；`vite.config.js` 的插件在建置時據此生成 `src/styles/_theme-generated.scss`（gitignored），手寫樣式層在 `src/styles/_theme.scss`，改色只改 config |
| `src/Code.js` | Google Apps Script 後端程式（非 ES module，clasp 原樣推送） |
| `tests/` | Vitest 單元測試（純函數；Code.js 以 stub 全域載入測試） |
| `tools/` | 管理者手動工具，不隨 clasp 部署 |
| `plan/struct.md` | 系統架構文件 |
| `plan/issue.md` | 已知的坑與刻意設計清單（改動前先看，要推翻先討論） |
| `plan/dataformat.md` | Google Sheets 資料結構文件（問卷列表／對照表單／紀錄表的欄列語意，全虛構範例） |
| `plan/plan.md`、`plan/todo.md` | 開發計畫（Phase 規格）與待辦簡目 |
| `plan/security.md` | 安全機制總覽＋ScriptProperties 參數建議值＋維運手冊（大批通知前調參、被鎖處理、警報信判讀、候選增補發想）——動安全相關參數或防線前先看這份 |
| `plan/2026-summer.md` | 2026 暑期路線：資料結構凍結決策＋schema 檢查器規劃 |
| `plan/checklist.md` | 收尾檢查清單（每次結束前檢查 footer 版權列、圖示走 FA CDN 等） |

## 開發注意事項

**遇到「看起來像 bug」或「看起來該重構」的地方，先看 `plan/issue.md`**——那裡記錄了
踩過的坑與刻意設計（送出鈕驗證時機、過期問卷清簽名、📝 資料標記、圖示走 FA CDN 等），
要推翻任何一條先討論，不要直接修。

### 建置與部署

```bash
npm run lint     # ESLint（含 vue/no-undef-properties 模板綁定完整性檢查）
npm test         # Vitest 單元測試
npm run build    # Vite 建置 (輸出到 dist/)
npm run gpush    # 複製檔案並推送到 Google Apps Script
```

改動元件模板後務必跑 `npm run lint`——script setup 下模板綁定錯誤建置不會報錯，
只有 `vue/no-undef-properties` 擋得住（詳見 plan/issue.md）。

### 資料流重點

1. **columnDB**: Vue 響應式陣列（App.vue 的 ref），儲存所有表單欄位
2. **watch handler**: 監聽 columnDB 變更，透過 `utils/tempQueue.js` + `utils/tempStorage.js` 自動存入 localStorage
3. **tempFound**: 布林值，表示是否有可匯出的暫存資料（判斷邏輯在 `tempQueue.hasFilledData`）

### 時間格式（全系統慣例）

**全系統一律用毫秒 timestamp（`Date.prototype.getTime()` 的回傳值）當時間的儲存與比較格式**——
`_invites` 的 expireAt/createdAt/updatedAt/otpExpireAt、JWT 的 iat/exp、OTP 的 TTL/cooldown
常數、email log 的時間欄、暫存的時間戳等，落地與運算都是 ms 整數，不存 Date 物件、不存字串。
時間「失效」一律由程式比對 timestamp 當場推導（如 `inviteStatusFor_` 的 expired），不落地成狀態。
`new Date()` / dayjs / `toLocaleString()` 只用在**顯示層或信件內文**的格式化，不進資料。
新程式碼要處理時間，一律沿用 ms timestamp，不要引入別種時間表示法。

### 欄位類型判斷

使用 `formatDetector(format, type, column)`（位於 `src/utils/columnRules.js`）：
```javascript
// 檢查是否為文字輸入欄位
formatDetector('T', 'F', column)  // format=T, type=F

// 檢查是否為檔案上傳欄位
formatDetector('F', 'F', column)  // format=F, type=F
```

### 暫存判斷邏輯

`src/utils/tempQueue.js` 的 `hasFilledData(queue, columns)`：值非空、非 NaN、
且與欄位原始值（savedContent）不同才算有暫存。已有單元測試覆蓋。

### 常見欄位格式

- `value = ""`: 空文字欄位
- `value = "選項1;選項2"`: 多選欄位 (U 格式)
- `value = 5`: 滑桿欄位 (L 格式)，注意 `parseInt('')` 會回傳 `NaN`

## 程式碼風格

- 前端為 `<script setup>`；共用邏輯進 composables（有狀態）或 utils（純函數）
- `src/Code.js` 與 `tools/` 是 GAS script（非 module），維持 GAS 慣例（`_` 結尾為私有函數）
- 使用 Lodash (`_`) 進行陣列/物件操作
- 使用 Element Plus 元件 (el-button, el-drawer, el-input 等)
- **配色規範**：任何 UI 配色一律參考全域配色表 `src/theme/colors.config.js`（唯一來源，
  含 hex 與 WCAG 實測對比度），執行期用它建置生成的 CSS 變數——`--el-color-*`（Element
  Plus 語義色＋色階，如 `--el-color-danger` / `--el-color-danger-dark-2` / `-light-9`）與
  `--sm-*`（主題自有：`--sm-*-text`、`--sm-*-on-light`、`--sm-alert-bg` 等）。**不要在
  元件／樣式裡憑空寫死 hex**（純黑 `#000`／純白 `#fff` 當文字反白色例外）；要客製 el 元件
  色就設 `--el-<元件>-*` 變數指向配色表變數（例：FormField 的 `.no-data-btn` 設
  `--el-button-*`）。需要現成沒有的色，先加進 `colors.config.js`（附 WCAG 對比）再用；
  `src/styles/_theme-generated.scss` 是 gitignored 的建置產物，勿手改、勿當來源。

### Sheets 寫入規範：禁止刪除列

- **全系統禁止 `deleteRow` / `deleteRows` / `deleteColumn`**（會位移其餘列、在 GAS 沙盒寫入不穩時容易刪錯列、且難以復原）。
  失效資料**一律保留**，用 timestamp 或狀態欄當場推導有效性（如 `inviteStatusFor_`），需要「作廢」就 append 一筆終態列（tombstone），
  絕不實體刪列。表長期成長是刻意取捨（換取零位移風險與稽核軌跡），量大後做**離線壓縮**（重建整張表，不在線上刪列）——
  已實作為 `rebuildDraftSpreadsheet()`（Phase 18，2026-07-11）：建新暫存試算表（`_draft` 留每 (主鍵, referSSID) 複合鍵
  最新列、`_invites` 留每格最新快照、**`_file` 留「問卷未截止或截止未逾 `fileLogRetentionDays` 天（預設 7）」的登記列**
  （Phase 24，2026-07-17；`compactFileRows_`，查無 referSSID／截止日無法解析一律保留＝fail-safe，只在重建時清、不線上刪列）、
  其餘分頁按名稱認不得一律原樣複製——不做首格嗅探），舊表改名搬進備份資料夾
  （ScriptProperties `draftBackupFolderID`，未設不重建），翻
  `draftSheetID` 原子換手；全程 ScriptLock、sanity check 不過不翻 property；`draftRebuildMinRows` 門檻跳過低量重建；
  管理者手動掛時間觸發器（程式不自建 trigger）、建議離峰。規格見 plan/plan.md Phase 18。
- **快照忠實原則（零清空）**：append 的每一筆都是「原狀態忠實快照＋只翻這次事件改變的欄位」，
  **絕不把欄位寫成空值來表示失效**——失效是讀取端的判斷結果（timestamp 比對、attempts 上限、非最新列…），
  不是落地的資料狀態。
- **主鍵落地帶 📝（2026-09-17）**：主鍵寫進任何試算表（紀錄表 C、`_invites` D、`_logins` C、`_email` F）
  一律過 `pkeyCell_`，讀回比對一律過 `pkeyFromCell_`——`appendRow` 會把 `011310` 吃成 `11310`，
  欄格式設純文字也擋不住。📝 只活在儲存格裡，剝完才能比對／算 HMAC／簽 JWT。新增主鍵讀寫點照做，
  漏一處＝那個功能對 0 開頭的主鍵靜默失效。細節見 plan/issue.md。
- `clearContent`（就地清固定列、不位移）與 `setTrashed`（Drive 檔案，非 Sheet 列）不在此限。
- **唯一的刪除例外**：`tools/export.js` 的一次性 `dropFixedIdColumn()`（2026-07-31 刪除問卷列表舊
  「固定ID」欄，管理者手動離峰執行、ScriptLock、表頭對不上就停手、刪完回頭核對）——動的是**欄**不是列、
  對象是每個管理者一份的**設定表**不是資料表。**不是可以開始刪列/刪欄的先例**，見 plan/issue.md。
- 線上暫存已純 append 化（Phase 17）＋單表化（Phase 19，2026-07-11 實作完成）：全問卷共用單一 **`_draft`** 分頁
  （referSSID 是資料欄不是分頁名——Phase 17 的「一份問卷一個亂數名分頁」已退役），純 append 資料日誌，每次暫存
  `appendRow([主鍵, updatedAt(ms), referSSID, payload...])` 一筆快照，永不 `setValues`/`clearContent`/`deleteRow`；
  「當前草稿」＝(主鍵假名, referSSID) 複合鍵最新一列（`latestDraftRowIndexForKey_`，後列勝出＝舊版 superseded），
  無刪除/消耗概念，`deleteDraft` RPC 與 `draftRowIndex_` 已整支退役。第 1 列為人類可讀表頭 `DRAFT_HEADER`
  （凍結、對 reader 惰性——A/C 欄字面字串永不等於真實假名/referSSID）。**建分頁權只在寫入路徑（saveDraft）**，
  讀取路徑 `getSheetByName` 自己判 null（loadDraft 探一下就落地空分頁的副作用已修）；`draftPayloadByKey_` 走
  兩段式讀取（先讀 A:C 定位、命中才單讀該列全寬——純 append 保證列不位移，兩段讀無 race）。
  **端到端加密後（Phase 20，2026-07-12 實作完成）A 欄存 id 假名、payload 為前端加密的 `smd1:` 密文**——
  `encodeDraftPayload_` 對 `smd1:` 原樣直通（密文壓不動、後端零解密需求），後端 gzip+base64 的 `gz:`
  分支留作防呆（正常路徑不再產生）；50000 字/格為 Sheets 硬限制，超長仍由 `chunkPayload_` 切塊、
  讀取端 D 起串接後回前端 decode。
  送出後草稿不刪、重新登入仍跳暫存提示（文案含「線上暫存不代表最終結果，正式結果以已送出的紀錄為準」）。

## 測試注意事項

- `npm test` 可離線跑純函數測試（columnRules、tempQueue、useCrypto、Code.js 的 chunk 切割）
- 端對端測試仍需有效的 Google Sheets 設定、在 Google Apps Script 環境下執行
- localStorage 暫存需在同一瀏覽器/同一網域下才能存取

## 安全提醒

- 匯出檔案使用 AES-256-GCM 加密（`src/composables/useCrypto.js`；smv2 隨機 salt，舊格式相容）
- 加密金鑰 = id 假名（`draftKeys.id`）+ 使用者設定的密碼（Phase 20 起；舊檔 fallback = 主鍵值 + 密碼）
- 跨裝置匯入需要以同一組身分登入同一問卷（拿到同一把假名）才能解密
- **暫存內容端到端加密（Phase 20，2026-07-12 實作完成，規格見 plan/plan.md Phase 20）**：後端
  `deriveDraftKey_(purpose, referSSID, pkey)` = base64url(HMAC-SHA256(`draftEncSecret`, JSON.stringify 複合鍵))，
  secret 存 ScriptProperties `draftEncSecret`（首次自動生成，與 jwtSecret 分離——**輪替/遺失＝所有既有暫存
  解不開，視同暫存全部歸零**）；purpose 做 key separation：`id` 假名可落地（`_draft` A 欄、localStorage key、
  匯出檔金鑰料）、`enc` 只在前端記憶體加解密草稿（`readRecord` 隨 token 回 `draftKeys:{id,enc}`，絕不落地）、
  `log` 保留給 Phase 21。無字典、確定性派生：不存對照表、重登重算同一把。前端 `utils/draftCipher.js`
  （`sealDraft`/`openDraft`）：gzip（CompressionStream，iPad OS 13 不可用時跳過）→ useCrypto AES-256-GCM，
  格式 `smd1:<g|r>:` + smv2 密文；localStorage 與 `_draft` 都只落假名 key＋密文（暫存表全面去識別化——
  能開表的人既看不到誰、也看不到內容），舊明文 localStorage 條目登入時 `migrateLegacyEntry` 一次性搬家清除。
  受邀者疊草稿改前端解密（`inviteeLogin` 回密文 blob＋後端重算的填寫者 enc key；後端 `buildReadonlyHeaders_`
  不再疊）。**防**暫存內容明文駐留（事後撈取）；**不防**即時 XSS 與 Google 帳號整體淪陷；**正式送出的
  record 不在範圍**（管理者要直接看 sheet，保護走分享權限）
- **登入採 JWT**（HS256，`Code.js` 的 `signJwt_`/`verifyJwt_`，secret 存 ScriptProperties `jwtSecret` 首次自動生成）：`readRecord` 驗證通過簽發 1 小時 token（claims：pkey/refer/iat/exp），之後 `writeRecord`/`saveFile`/暫存三支 RPC 只帶 token（`authByToken_`），認證欄位值（個資）不再重傳；登入成功後前端即清空非主鍵的認證欄位值
- 線上暫存的安全邊界在後端 `authByToken_()` 驗證（web app 為匿名存取）
- 主鍵值一律由伺服器端判定（`draftKey_`；Gmail 主鍵取 Session），不信前端傳來的 pkey 值
- **登入防枚舉（Phase 21，2026-07-12 實作完成，規格見 plan/plan.md Phase 21）**：主登入 `authRecord` 純比對
  名冊、web app 匿名 → 低熵認證欄位可窮舉撞庫。GAS 拿不到 client IP，故只做「不會誤傷」的防護，**全域自動
  封鎖明確不做**。三層：(1) **CacheService 即時防線**（`checkLoginThrottle_`/`recordLoginAttempt_`）——
  per-假名連錯 `loginFailMax`（預設 5）次冷卻 `loginCooldownMinutes`（5 分）、成功清零；`readRecord_` 驗證前
  先 check、被擋回 `{throttled, cooldownSeconds}`（一致化，不洩漏主鍵值在不在名冊），驗證後 record。
  (2) **`_logins` 純 append 稽核日誌**（draftSheetID 試算表，A ms／B refer／C **明文真實帳號值**（**2026-07-12
  修訂：改存真值、非 HMAC 假名**——稽核價值＝知道是誰，假名化讓事件響應報廢；比照業界 auth log 存真值＋靠
  存取控制，**保護邊界＝draftSheetID 永不對外分享**，同表本就有 `_invites` 明文主鍵）／D 成功失敗；表頭凍結、
  對 reader 惰性；成功失敗都記；draftSheetID 未設則靜默不記、cache 防線照常）。**cache key 才用 HMAC 假名**
  （`deriveDraftKey_` purpose='log'，純 key 長度/字元衛生，cache 腳本內部不落表）——對比 `_draft` 的 id 假名是
  Phase 20 端到端加密的結構性必需（維持不動），`_logins` 只是稽核日誌、存真值。(3) **橫向偵測**：
  per-refer 窗口失敗過 `scanAlertThreshold`（30）→ MailApp 寄該問卷管理者（名冊 M 欄，**只給計數不列帳號**）、
  `scanAlertCooldownMinutes`（60 分）節流，人自行翻 O 欄「開放進入」斷問卷（機器只做不誤傷的事）。
  **check 與 append 之間不上鎖**（不在登入尖峰上 ScriptLock）。**定時掃描 `scanLoginLog()`**（管理者手動掛
  時間觸發器、**程式不自建**，比照 Phase 18）：`loginScanCursor` 游標增量（純 append 保證列不位移、只前進）、
  `tryLock` 防重疊、純函數 `analyzeLoginRows_`/`flagLoginAnomalies_` 三規則（失敗總數 `loginScanFailThreshold`／
  相異帳號數 `loginScanDistinctThreshold`／同帳號連錯≥3後成功＝疑似撞中），寄 `securityAlertEmail`（未設 fallback
  觸發器擁有者 `getEffectiveUser`，**信含實際帳號值、註明勿轉發**）、乾淨批次靜默。前端純顯示冷卻倒數、不做任何
  限流判斷。**誠實邊界**：cache 驅逐＝計數歸零（防線暫鬆非破口、`_logins` 一筆不漏）；`_logins` 明文保護全靠
  draftSheetID 永不分享（管理者責任）；無 IP 下橫向枚舉只能偵測＋人工斷，根治靠
  認證欄位的熵（管理者建名冊時的選擇）
- **`mySubmitStatus`（Phase 26，2026-07-30）**：「查詢我填答了沒」的唯讀 RPC，**認證骨架必須完全沿用
  `readRecord_`**（`checkLoginThrottle_` → `authRecord` → `recordLoginAttempt_` → 名冊 O 欄「開放進入」
  判斷）——任何新增的認證入口都不能自己另寫一套，否則就是 Phase 21 防枚舉的旁路（攻擊者改打新的那支
  即可無限試）。它與登入共用同一組冷卻計數（在這支連錯也會鎖住登入，刻意）；不發 token／draftKeys、
  不回主鍵值，簽名一律走私有 `signatureDataUrl_`。回傳的 `lastAnswers`（下載上次結果用）與 `logins`
  （本人在 `_logins` 的登入嘗試，供查詢 drawer 的倒序活動時間線；`myLoginHistory_` 回掃尾端 3000 列、
  最多 50 筆，draftSheetID 未設＝靜默降級）都是**本人自己的資料**，認證強度與 `readRecord` 相同
- **輸出 PDF（Phase 31，2026-09-16 實作完成，規格見 plan/plan.md Phase 31）**：問卷列表 P 欄「輸出PDF」＝
  Google 文件範本 ID。送出成功後（`writeRecord_` appendRow 之後，失敗不擋送出）複製範本到部署帳號根目錄、
  `fillPdfDocument_` **兩輪替換**（佔位符 → nonce 記號 → 值，填寫者打的 `{{…}}` 不會被再換一次）、轉 PDF 存進
  ScriptProperties `pdfFolderID`，**每人每問卷一檔**：檔名 `HMAC(pdfNameSecret, ['pdf', refer, record, 主鍵])`，
  重新送出以進階 Drive 服務 `Drive.Files.update` 覆蓋（連結不變）；新鮮度記在檔案 description，**不落任何對照表**。
  登入頁「取得我的 PDF」RPC `myRecordPdf` 的認證**與 `mySubmitStatus_` 共用 `readonlyAuthGate_`**（新認證入口一律
  走它）。**交付走資料夾連結分享**（維護者決定：拿到資料夾網址＝看得到所有人 PDF、查不到誰看過），
  **`pdfNameSecret` 不可輪替**（換＝舊連結停在舊版）。同名檔留**最早建立**的（連結最早發出去）、覆蓋不上鎖只有新建上鎖、
  每人產生次數有上限（`pdfGenMax`／`pdfGenWindowMinutes`，保護全系統共用的建立文件額度），P 欄不是 Drive ID 格式一律當沒設。
  問卷列表讀取一律 `listValues_`（舊 15 欄表讀 A:O，
  **直接 `getRange("A:P")` 會讓整站掛掉**）。取捨見 plan/issue.md「輸出 PDF 走連結分享」
- **檔案欄 fileID 歸屬驗證（Phase 23，2026-07-14 實作完成，規格見 plan/plan.md Phase 23）**：舊版
  writeRecord 對檔案欄**原樣採用前端傳來的 fileID 且不驗歸屬**（可把他人 fileID 掛進自己的紀錄，
  回條信的 `DriveApp.getFileById` 還會轉成可開的 URL），根因是上傳的 fileID 從來沒地方登記。
  兩手補上：(1) **沿用舊檔走哨兵**——前端帶入舊檔時 `column.value` 只放
  `__SM_REUSE_LAST_FILE__`（`utils/sentinels.js`／Code.js 同字面常數、測試鎖），**前端沒有傳舊
  fileID 的通道**；writeRecord 遇哨兵才用 `latestRecordRowFor_`＋`resolveReuseFileId_` 從本人
  （claims.pkey）紀錄表最後一列查出真 fileID 落地（哨兵絕不落地），查無整筆擋下。不 fallback 名冊
  （名冊存檔名片段非 fileID，模糊搜歸屬無保證）。(2) **新上傳驗歸屬**——saveFile 成功後在 **`_file`
  分頁**（draftSheetID 試算表，純 append、凍結表頭、A ms／B refer／C 上傳者 id 假名／D **欄位 ID**
  （不記 pos——插欄/搬欄會位移）／E fileID／F mime）appendRow 登記；writeRecord 用 `fileLogHasUpload_`
  比對 (refer, 假名, columnID, fileID)，
  查無時 fallback 比對本人紀錄表最後一列同欄 fileID（涵蓋登記表上線前的舊值），兩者皆無擋下，
  錯誤文案 **`：你先前上傳的檔案已失效，請重新上傳`**（哨兵路查無則 `：找不到你先前上傳的檔案，請重新上傳`）。
  **draftSheetID 未設＝驗證跳過**（維持舊行為，比照 `_logins` 靜默降級）。
  **Phase 24（2026-07-17）補**：`appendFileLog_` 登記包 ScriptLock（比照 saveDraft，補離線重建期間登記寫進舊表的競態）；
  `_file` 登記列在離線重建時清理——「問卷截止日 + `fileLogRetentionDays` 天（預設 7）」已過的列整批丟（`compactFileRows_`，
  查無 referSSID／截止日 NaN 保留），控表長、守禁刪列鐵律（只在重建時清、不線上刪列）
- **寄信稽核（Phase 25，2026-07-17 實作完成，規格見 plan/plan.md Phase 25）**：系統寄出的五種信
  （`invite`／`otp`／`receipt`／`throttleAlert`／`scanAlert`）全記進 draftSheetID 試算表的 **`_email` 分頁**
  （8 欄：ms／referSSID／type／subject／recipient／pkey 明文／result／寄後剩餘配額，`appendEmailLog_` 純 append、
  不上鎖、draftSheetID 未設則靜默不記、信照寄，比照 `_logins`）。統一走 `sendLoggedEmail_`（try/catch 包 sendEmail，
  成功記 `ok`、失敗記錯誤後 rethrow；登記本身失敗只 console.error 不擋寄信）。**不記** OTP 碼/邀請碼/信件內文
  （回條內文含填寫結果，記了＝違反 Phase 20 去識別化）。**`_email` 存明文收件信箱與主鍵**，保護邊界同
  `_logins`/`_invites`＝draftSheetID 永不對外分享。舊 `emailLog` property 已退役、程式零引用，舊試算表留作歷史檔案
- **錯誤紀錄 `_errors`（2026-10-12）**：draftSheetID 試算表的純 append 分頁（6 欄：ms／referSSID／rpc／kind／
  pkey 明文／原因），三種 kind——`被擋下`（writeRecord／saveFile 正常回 status:false，原因＝回給使用者的 errorLog）、
  `登入逾時`（token 過期或無效）、`程式中斷`（`logged_` 接到例外）。起因是「附件在 Drive、紀錄表沒有那一列」
  事後查不出原因（被擋的送出後端不留痕跡、GAS 讀不到自己的執行紀錄）。一律走 `logError_`（登記失敗只
  console.error、不影響回應；不上鎖；draftSheetID 未設靜默不記，比照 `_email`）。**不記填答內容**（errorLog 只有
  欄位名稱＋原因——新增錯誤訊息時不要把使用者填的值串進去）；主鍵明文、保護邊界同 `_logins`。
  `tokenPkeyForLog_` 驗簽章但不看效期，**只准拿來寫紀錄、不可當認證**
- **號碼欄／連鎖問卷（Phase 33，2026-12-14）**：對照表單 type C＋format K。content 空白＝**發號欄**（送出成功時發
  `MMDD-流水號`，每天從 1 開始，同一份問卷同一人只發一次、不回收）；content＝另一份問卷 referSSID＝**帶入欄**，
  **沒號碼的人連登入都擋**（`readRecord_` 在身分驗證通過之後才查，查不到不計入連錯次數）、送出時再擋一次。
  號碼存 draftSheetID 的 **`_tickets`** 分頁（純 append、ScriptLock 內發號、明文主鍵帶 📝，保護邊界同 `_logins`），
  draftSheetID 未設＝發號擋下送出（號碼機不靜默降級）。**C-K 與 C-W 是僅有會寫進紀錄表的 C 欄**（值由伺服器產生、前端值一律不理），
  新增「C 欄不落地」相關程式時要記得這兩個例外（見 plan/issue.md）
- **簽名欄位（Phase 32，2026-12-14，程序單）**：問卷列表 **Q 欄「簽名模式」**（空白／傳統＝原本送出時一次簽完；
  寬鬆／嚴格＝在對照表單的簽名欄 type C＋format W 上簽）。每個簽名欄擔保、鎖住「上一個簽名欄之後到自己」的題目；
  嚴格要照順序簽、前面沒簽完下面鎖住。關主在這台裝置簽走 `saveFieldSignature`（簽完即存，`_invites` 格名＝欄位 ID、
  A 欄字面 `本機簽名`）、遠端簽沿用 `sendInvite`；清除只清這一關（`revokeInvite` force）。**簽名當下記下那一段答案的雜湊
  （`_invites` 第 15 欄），`writeRecord_` 用送出的答案重算比對、不同就擋**——畫面上的鎖只是防呆，不要只靠它。
  fileID 寫進簽名欄自己的格子（D 欄留空）；簽名欄位模式不亂數出題；需要 draftSheetID
- **遠端簽名邀請**（`_invites` 分頁存於 draftSheetID 試算表，功能與線上暫存綁定）：邀請碼（token）為 64 字元 hex，doGet 注入走 regex 白名單 + JSON.stringify 雙保險；受邀者登入走 **email OTP 二段驗證**——`requestInviteOtp(token)` 寄 6 位數一次性驗證碼到邀請列登記信箱（RPC 不收 email 參數；列上只存 `SHA-256(otp+邀請碼)` hash、10 分鐘有效、60 秒重寄節流、連錯 5 次作廢、單次使用），`inviteeLogin(token, otp)` 在 ScriptLock 內比對通過才回問卷內容並換 session JWT（帶 invite claim，`authByToken_` 一律拒絕，不能冒充填寫者打 writeRecord/暫存/邀請 RPC）；`?token=` 直連進入後前端以 `google.script.history.replace` 洗掉網址列參數（原生 history API 在 GAS 沙盒 iframe 改不了上層網址）；`submitInviteSignature`/`revokeInvite` 都在 ScriptLock 內重讀邀請列（競態防線，有測試覆蓋）；`writeRecord` 的簽名來源由 `resolveSignatureSources_` 伺服器端裁決（pending 整筆擋下、signed 用列上 fileID），前端沒有傳 fileID 的通道；簽名圖內嵌一律走 `signatureDataUrl_`（私有函數，fileID 由伺服器端查出，**絕不做成收 fileID 的 RPC**）；名詞統一：64-hex =「邀請碼」、6 位數 =「一次性驗證碼」
  - **邀請碼有效期可設定**：由 ScriptProperties 的 `inviteTtlMinutes`（**分鐘**）決定，管理者自行設定；`inviteTtlMs_()` 讀取、未設或非正整數退回預設 `INVITE_TTL_DEFAULT_MINUTES`（7 天＝10080 分）。實際到期 = `min(發出時間 + inviteTtlMinutes, 問卷截止日)`（`inviteExpireAt_`，邀請不會活過問卷截止）
  - **`_invites` 第 1 列為人類可讀表頭**（`INVITE_HEADER`，凍結）：新表由 `inviteSheet_()` 建立時自帶；此列對所有 reader **惰性**（col A/B/D 是字面字串，永不等於真實邀請碼/referSSID/主鍵值，被既有 key 過濾），故不必改掃描邏輯。**既有舊表（資料從第 1 列開始、無表頭）**用一次性 `initInviteHeader()`（Apps Script 編輯器手動跑、ScriptLock 保護、離峰執行、冪等）補上——`insertRowBefore(1)` 下移資料不刪不覆寫
  - **`_invites` 為純 append 快照日誌（Phase 16）**：發/重發/寄OTP/OTP錯誤/簽名/撤回/消耗，每個動作都 `appendRow` 一筆完整 14 欄快照，**永不 `setValues`、永不 `deleteRow`、快照零清空**（原狀態忠實照抄＋只翻這次事件改變的欄位，呼應「Sheets 寫入規範」）。「當前狀態」＝每格（referSSID+主鍵值+簽名格）最新一列：`latestInvites_`/`latestInviteForCell_`/`latestInviteForToken_`（重發後舊邀請碼因非最新列 **superseded 失效**）；撤回/消耗 append `revoked`/`consumed` 終態（fileID/email/OTP 原樣留存供稽核，終態列無 reader 取 fileID 讀檔）；OTP 連錯滿 5 次的作廢**不落地**（讀取端 `attempts >= MAX` 即作廢）、單次使用＝成功快照把 `otpExpireAt` 記為使用當下（效期終止事件）。reader（`resolveActiveInvite_`/`resolveSignatureSources_`/`listInvites`）一律讀最新列並把終態視為非活躍。表單調成長為刻意取捨，離線壓縮已實作為 `rebuildDraftSpreadsheet()`（放 src/Code.js 非 tools/——LockService per-project，tools/ 的鎖擋不住 web app 寫入；不線上 `deleteRow`；見「Sheets 寫入規範」段與 plan/plan.md Phase 18）
