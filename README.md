# Sheet Machine — Google 試算表動態問卷系統

以 **Google Apps Script + Vue 3** 打造、拿 **Google 試算表當後端資料庫**的動態表單系統。
目的在「限定名冊內的人填寫、並讓填寫者對照既有資料修正」，比 Google 表單更有邏輯：

- 名冊登入驗證（自訂認證欄位，或同機構 Google 帳號登入）
- 對照既有資料、只改要改的欄位
- 手寫簽名、看得到進度的檔案上傳、Markdown 描述、加總（記帳）欄位
- 線上暫存（端到端加密）、遠端多方簽名邀請（Email 一次性驗證碼）
- 匯出檔 AES-256-GCM 加密、登入防枚舉

> 這份 README 是**安裝與維運入口**。深入的設計規格、資料格式、踩過的坑，見 [`plan/`](#九文件導覽) 目錄。

---

## 一、系統怎麼運作（三張表 + 一張暫存表）

1. **問卷列表試算表**（`listSheetID`）：一列一份問卷，記問卷標題、主鍵欄、認證欄、截止時間、
   管理者信箱、是否開放等。是整個系統的總目錄。
2. **對照表單（結構表）**：每份問卷一張，定義欄位（題型、選項、預設值）與匯入的既有資料。
3. **紀錄表（填入表）**：每份問卷一張，使用者送出的結果寫進這裡。
4. **暫存試算表**（`draftSheetID`，選配）：全系統共用一張，內含 `_draft`（線上暫存）、
   `_invites`（簽名邀請）、`_logins`（登入稽核）、`_file`（上傳檔案登記）、`_email`（寄信稽核）、`_errors`（錯誤紀錄：送出被擋下／登入逾時／程式中斷，
   2026-10-12）六個分頁。
   **永不對外分享**（見安全說明）。

資料格式的欄列語意見 [`plan/dataformat.md`](plan/dataformat.md)。

---

## 二、技術棧

| 層 | 用的東西 |
|----|----------|
| 前端 | Vue 3（`<script setup>` + composables）、Element Plus、Lodash、dayjs、marked+DOMPurify、signature_pad、uuid |
| 後端 | Google Apps Script（`src/Code.js`，非 ES module） |
| 建置 | Vite + `vite-plugin-singlefile`（app 程式碼＋樣式內聯成單一 `dist/index.html`；vendor library 走 CDN import map） |
| 品質 | Vitest、ESLint（flat config）、Prettier |
| 部署 | clasp（Google Apps Script CLI） |

---

## 三、安裝與部署

### 0. 前置需求

- Node.js（建議 18+）與 npm
- [`clasp`](https://github.com/google/clasp)（`npm install` 已含在 devDependencies）
- 一個 Google 帳號（建議用機構工作帳號部署）

### 1. 安裝相依、建置

```bash
npm install
npm run build      # 產生 dist/index.html（GAS 部署格式）
```

### 2. 建立「問卷列表」母表（**先做這個，其他子表都從它生出來**）

問卷列表是整個系統的母表：管理者之後用選單「新增問卷」會**自動生出對照表單（結構表）、
紀錄表（填入表）子表並掛回母表新列**。但母表本身要先手動建好——工具程式只會 `getSheetByName`，
不會自建分頁與表頭：

1. 新建一份 Google 試算表（這就是母表）。
2. 把**第一個分頁改名為 `問卷列表`**（名稱必須一模一樣）。
3. 在第 1 列填 **17 欄標題（A:Q）**——web app 把第 1 列當標題略過、第 2 列起才是問卷：

   > A 表單名稱｜B 對照表單ID｜C 新表單ID｜D 填表截止日期Timestamp｜E 檢視截止時間Timestamp｜
   > F 預設修改｜G 簽名｜H 登入後說明｜I 登入前說明｜J 填寫完畢備註語｜K 登入失敗備註語｜
   > L 顯示｜M 管理員Email｜N 開放進入｜O 亂數出題｜P 輸出PDF｜Q 簽名模式

   各欄語意（timestamp 用毫秒、布林填「是/否」等）見 [`plan/dataformat.md`](plan/dataformat.md) 第 1 節。
4. 記下這份試算表的 **Sheet ID**（網址 `/d/` 後那段），等一下要填進 web app 專案的 `listSheetID`。

> 資料列不必手動填——建好空表頭即可，之後全用下面步驟 3(B) 的「問卷管理」選單新增問卷。

> **Q 欄「簽名模式」（2026-12-14 Phase 32 新增）**：空白／傳統＝原本「送出時一次簽完」；寬鬆／嚴格＝在對照表單的
> 簽名欄（type C＋format W）上一關一關簽（程序單）。同 P 欄加在尾端，舊表不必遷移，要用時補上 Q1 標題即可。

> **P 欄「輸出PDF」（2026-09-16 Phase 31 新增）**：填 Google 文件範本 ID 的問卷，送出後會自動產生 PDF。
> 加在尾端、不位移既有欄位——**既有 15 欄母表不必遷移**（web app 依實際欄數決定讀 A:O 或 A:P，
> 選單「修改問卷設定」存檔時會自動補欄），要用時補上 P1 標題即可。範本語法與限制見
> [`plan/dataformat.md`](plan/dataformat.md)「輸出 PDF 範本」。

> ⚠️ **從 2026-07-31 之前的版本升級**：舊版母表在 M 與「開放進入」之間多一欄 **N 固定ID**（A~P 共 16 欄），
> 該欄已整欄刪除、原 O/P 前移成 N/O。既有母表請在**問卷列表容器綁定專案**的 Apps Script 編輯器
> 手動執行一次 `dropFixedIdColumn()`（冪等、表頭對不上會自動停手）。
> **這支與新版 web app 必須同時到位**——只做一邊欄位索引會錯開一格，後端把「開放進入」讀成別欄的值，
> 所有問卷都會變成無法登入填寫。建議流程：挑離峰 → 跑 `dropFixedIdColumn()` → 立刻 `npm run gpush`
> 並部署新版 web app → 實測一份問卷能正常登入。

### 3. 準備兩個 GAS 專案

本系統有**兩個各自獨立**的 Apps Script 專案（各有自己的 ScriptProperties，互不相通）：

**(A) Web app 專案** — 就是這個 repo 用 clasp 推的（`appscript/`，掛 LodashGS 函式庫）：

```bash
npm run glogin           # clasp 登入（用要部署的帳號）
# 沿用現有專案：改 .clasp.json 的 scriptId 指到你的專案
# 或全新建立：
npm run gcreate          # clasp create，會寫入新的 scriptId
npm run gpush            # 複製 Code.js + dist/index.html 到 appscript/ 並 clasp push
```

推上去後，在 Apps Script 編輯器「部署 → 新增部署 → 網頁應用程式」，
執行身分 = 部署者、存取權 = 任何人（匿名），拿到 web app 網址。
（設定已寫在 `appscript/appsscript.json`：`executeAs: USER_DEPLOYING`、`access: ANYONE_ANONYMOUS`。）

> **Phase 31（輸出 PDF）起**：manifest 啟用了**進階 Drive 服務**（`enabledAdvancedServices` Drive v3，
> 用來覆蓋 PDF 版本），程式也多用了 `DocumentApp`。推上去後第一次執行會要求**重新授權**
> （多「管理 Google 文件」等權限）——在編輯器隨便執行一支函數（例如 `getQList`）走完授權流程再部署。

**(B) 問卷列表容器綁定專案** — 管理者建卷/改卷/匯出的工具，程式碼在 [`tools/export.js`](tools/export.js)：
把該檔內容手動貼進**步驟 2 建的那份問卷列表母表**的「擴充功能 → Apps Script」，存檔後重整試算表，
會多一個「問卷管理」選單（新增問卷、建立新問卷骨架、欄位輔助精靈、修改設定/內容、輸出、格式檢查、PDF 附掛文件檢查）。
**這個專案不隨 clasp 部署**（見 [`tools/README.md`](tools/README.md)）。

### 4. 設定 ScriptProperties（見下方第四節）

兩個專案都要各自設（web app 的 `listSheetID` 填步驟 2 母表的 Sheet ID）。
設完就能用；改參數即時生效、**不必重新部署**。

**Web app 專案可以先跑一次 `setupScriptProperties()`**（Apps Script 編輯器選這支按「執行」，
不用掛觸發器，只有部署帳號本人執行才會動作）：
- 有預設值的 16 項直接補上（數值和程式內建預設一樣，補了行為不變，只是讓你在設定頁看得到、好調）。
- **已經有值的一律不動**，重跑安全；三把密鑰（`jwtSecret`／`draftEncSecret`／`pdfNameSecret`）
  與 `loginScanCursor` 完全不碰。
- 沒有預設值的 13 項（`listSheetID`、`systemTitle`、各種資料夾 ID…）不會亂填，
  而是列在執行紀錄裡，照著手動填完即可。

### 5. 用「問卷管理」選單長出子表

回到母表，選單「問卷管理 → 新增問卷（貼上對照表單ID）」或「建立新問卷骨架（從零開始）」，
即會建立對照表單/紀錄表並自動掛回母表新列。之後填寫者就能從 web app 網址進入該問卷。

### 常用指令

```bash
npm run dev        # 本機開發（Vite，從 node_modules 解析、不注入 CDN import map）
npm run build      # 建置到 dist/
npm run gpush      # 複製檔案 + clasp push 到 web app 專案
npm run lint       # ESLint（含 vue/no-undef-properties 模板綁定檢查）
npm test           # Vitest 純函數測試（可離線）
```

> ⚠️ 改元件模板後**務必 `npm run lint`**：`<script setup>` 下模板綁定錯誤建置不會報錯，
> 只有 `vue/no-undef-properties` 擋得住。

---

## 四、ScriptProperties 完整清單

### 4-A. Web app 專案（`appscript/` 這個專案）

程式共讀 26 個 property：有預設值 13、要手動填 9、自動生成或系統維護 4（三把密鑰＋`loginScanCursor`）。
有預設值的可用 `setupScriptProperties()` 一次補齊（見上方步驟 4）。

**必填 / 核心**

| Property | 說明 |
|----------|------|
| `listSheetID` | **問卷列表試算表 ID**。沒有它整個系統無法運作。 |
| `systemTitle` | 系統標題：瀏覽器分頁標題、寄出信件的主旨前綴。 |

**機密（首次使用自動生成，勿手動設、勿刪、勿改）**

| Property | 說明 | 動了會怎樣 |
|----------|------|-----------|
| `jwtSecret` | 登入 JWT 簽章密鑰 | 輪替＝已發 token 全失效，使用者重登即可（傷害小） |
| `draftEncSecret` | 暫存加密的 HMAC 派生密鑰 | **輪替/遺失＝所有暫存（雲端＋裝置＋匯出檔）解不開**，視同暫存全歸零。沒有極端理由別動 |
| `pdfNameSecret` | （Phase 31）輸出 PDF 檔名的 HMAC 密鑰 | **不可輪替**：換掉或遺失＝每個人下次產生 PDF 都找不到舊檔、另建新檔，**舊連結停在舊版**（拿舊版去核章的風險） |

**功能開關 / 選配**（未設 = 該功能停用，其餘照常）

| Property | 說明 |
|----------|------|
| `draftSheetID` | 暫存試算表 ID。開啟「線上暫存 + 遠端簽名邀請 + `_logins` 登入稽核 + `_file` 上傳檔案歸屬驗證 + `_email` 寄信稽核」。未設＝五者停用（登入冷卻防線仍運作；檔案欄退回「相信前端傳來的 fileID」的舊行為；寄信照常但無紀錄）。**此表永不對外分享** |
| ~~`emailLog`~~ | **（Phase 25 起退役，2026-07-17）** 舊的獨立寄信記錄試算表 ID。寄信紀錄已改記到 `draftSheetID` 試算表的 `_email` 分頁（8 欄：時間/referSSID/信件類型/主旨/收件信箱/主鍵明文/結果/寄後剩餘配額，五種信全記）。此 property 已不再讀取；舊試算表留作歷史檔案、不搬移，查舊紀錄回舊表、新舊以部署日切分。可安全刪除 |
| `universalStorageID` | 檔案上傳欄位的**預設** Drive 資料夾 ID（欄位可各自覆寫） |
| `pdfGenMax`／`pdfGenWindowMinutes` | （Phase 31）每人每份問卷產生 PDF 的次數上限（預設 10 次／360 分鐘）。保護全系統共用的「建立文件」每日額度；超過時送出照常，只是這次不產生，使用者之後到登入頁補拿。見 `plan/security.md` §2-1b |
| `pdfFolderID` | （Phase 31）輸出 PDF 的存放資料夾 ID。問卷列表 P 欄有設範本、這裡沒設＝紀錄照常寫入但 PDF 產生失敗。管理者自行把資料夾開「知道連結可檢視」（與上傳檔資料夾同模型）；檔名是 HMAC、看不出是誰，要對照在編輯器執行 `listRecordPdfs()` |
| `postCodeAPI` | 地址/郵遞區號查詢 API 的前綴 URL（地址型欄位呼叫，會接 `encodeURIComponent(地址)`）。自架服務見 `../postcode`，填 `https://<網址>/zip?adrs=` |
| `postCodeKey` | 查詢 API 的金鑰，以 `Authorization: Bearer` 標頭送出；未設＝不送（API 不需驗證時留空） |
| `postCodeMax`／`postCodeWindowMinutes` | 每人每份問卷查郵遞區號的次數上限（預設 30 次／60 分鐘，窗口最長 360 分鐘） |
| `announcement` | 問卷列表頁的重要公告（Markdown）；有設才顯示 |
| `loadingGameDefault` | loading 小遊戲的預設值。設 `0`＝沒自己切過開關的使用者，等待時只看到一行進度文字（如「確認身分中…」）、不跳遊戲；設 `1` 或未設＝照常顯示遊戲。只改預設：使用者自己在卡片上切過開關就以使用者為準。見第五節 |
| `boardFeedToken` | 電子紙看板饋送的共用權杖（**至少 32 字元的隨機字串**）。有設才開啟 `<web app 網址>?feed=board&token=<權杖>` 這個唯讀 JSON 端點：只列「開放填寫且未截止」的問卷（最急的前 4 份）的標題、登入提示、開始/截止時間與流程節點，**不含**任何試算表 ID 或信箱。未設或不足 32 字元＝端點關閉；**不會自動生成**（免得端點在沒人知道時被打開）。權杖錯、沒帶、端點關閉一律回 `{"ok":false}`。要停用就刪掉這筆、要換權杖就改值，即時生效 |
| `progressFeedEnabled` | 闖關進度饋送的手動開關：填 `1`＝開，未設或其他值＝關（預設關）。改了即時生效、不用重新部署；開著時還要 `progressFeedToken` 有設才會回資料 |
| `progressFeedToken` | 闖關進度饋送的金鑰（**至少 32 字元的隨機字串，不要跟 `boardFeedToken` 相同**）。有設、而且 `progressFeedEnabled` 是 `1`，才開啟 `<web app 網址>?feed=progress&token=<金鑰>` 這個唯讀 JSON 端點，給現場大螢幕用：列出進行中的簽名欄位問卷，每個號碼走到哪一關。**只有號碼，不含**主鍵、姓名、信箱、答案；沒有號碼的人只給人數。需要 `draftSheetID`；結果快取 20 秒。未設或太短＝端點關閉。回應格式見 `plan/struct.md`「闖關進度饋送」 |
| `siteUrl` | 問卷網站網址（`https://` 開頭），會放進**簽名邀請信**。未設或格式不對＝信裡不附網址，請受邀者向填寫者索取。注意：直接填 `script.google.com` 網址，outlook.com 等信箱可能把整封信當釣魚信無聲丟掉，建議先寄一封測試，或填學校網域的轉址 |
| `inviteTtlMinutes` | 邀請碼有效期（**分鐘**），未設＝7 天（10080）；實際到期不晚於問卷截止 |
| `draftBackupFolderID` | 離線重建暫存表（`rebuildDraftSpreadsheet()`）的備份資料夾 ID；未設不重建 |
| `draftRebuildMinRows` | 離線重建的列數門檻（正整數），低於此不重建 |
| `fileLogRetentionDays` | （Phase 24）`_file` 上傳登記列的保留期（**天**，正整數），未設或非正整數＝預設 7。離線重建時清掉「問卷截止日 + 保留期」已過的登記列（守禁刪列鐵律，只在重建時清、不線上刪）；查無 referSSID 或截止日無法解析的列一律保留 |

**登入防枚舉（Phase 21，全部有預設、只吃正整數、改了即時生效）**

一般只需**設 `securityAlertEmail`**，其餘用預設即可。完整調參建議、警報信判讀、
維運手冊見 **[`plan/security.md`](plan/security.md)**。快速版：

| Property | 預設 | 一句話 |
|----------|------|--------|
| `securityAlertEmail` | （未設寄觸發器擁有者） | **設成你的信箱**——唯一建議明確設定的 |
| `loginFailMax` | 5 | 同帳號連錯幾次進冷卻（大批通知前調大 `99999` 等於暫停鎖定） |
| `loginCooldownMinutes` | 5 | 冷卻幾分鐘（自癒，不建議 >10） |
| `scanAlertThreshold` | 30 | 10 分窗口失敗幾次寄即時警示信（純偵測不擋人） |
| `scanAlertWindowMinutes` | 10 | 警示窗口長度 |
| `scanAlertCooldownMinutes` | 60 | 同問卷警示信重寄間隔 |
| `loginScanFailThreshold` | 20 | 定時掃描的失敗總數閾值 |
| `loginScanDistinctThreshold` | 10 | 定時掃描的相異失敗帳號數閾值 |
| `loginScanCursor` | — | **系統自動維護**的掃描游標，別手動改 |

> 定時掃描 `scanLoginLog()` 需管理者自己在編輯器掛時間觸發器（程式不自建），建議每小時或每日、離峰。

### 4-B. 問卷列表容器綁定專案（`tools/export.js` 那個）

| Property | 必要性 | 說明 |
|----------|--------|------|
| `exportStorage` | **必填** | 問卷匯出檔的存放資料夾 ID |
| `referStorage` | 選填 | 新建「結構表」的存放資料夾（設了會共享檢視權給執行帳號，之後自動繼承） |
| `recordStorage` | 選填 | 新建「填入表」的存放資料夾（設了會共享編輯權給執行帳號） |
| `webAppAccount` | 選填 | web app 的執行帳號 email，供新建填入表自動 protect（僅擁有者＋此帳號可編輯） |

---

## 五、Loading 小遊戲：改主題或關掉

首屏與 RPC 等待時會跳一個 8-bit 小遊戲（`src/components/LoadingGame.vue`，
獨立預覽檔 `demoloading.html`）。遊戲**每次出現會隨機用 2D 像素或 3D voxel 呈現**（各半），
兩種模式跑同一份遊戲邏輯與同一份像素圖：

| 檔案 | 職責 |
|------|------|
| `src/components/LoadingGame.vue` | 模擬（物理/障礙/計分/AI）、輸入、生命週期、抽 2D/3D |
| `src/utils/loadingArt.js` | 道具 sprite、尺寸常數、校園段落寬度——**兩種模式的單一來源** |
| `src/utils/loadingScene2d.js` | 2D renderer：240x80 像素緩衝放大 3 倍，含 `SEGMENT_DRAWS` 背景段 |
| `src/utils/loadingScene3d.js` | 3D renderer：three.js voxel、側面正交鏡頭 |
| `src/utils/pixelSprites.js` | 小人 sprite（**三個元件共用**，見下方警告） |

three.js 走 CDN 且**只在抽中 3D 時動態 import**，載不到就整場留在 2D（不會白畫面）。
只想留 2D 的話：把 `LoadingGame.vue` 的 `onMounted` 裡 `want3d = Math.random() < 0.5;`
改成 `want3d = false;` 即可（`loadingScene3d.js` 與 three 依賴可一併移除）。

**目前主題是「林口高中」專屬**——校舍/圖書館/科學館建築、
制服小人、射擊隊外套、天文望遠鏡等，別的單位拿去多半要改或關掉。使用者已有兩個內建開關
（遊戲卡上的「我不要再看到遊戲了」「載入完成也不結束遊戲」，存 localStorage），
但那是**每個使用者自己選**；下面是**部署者**層級的改法。

### 選項 0：不改程式，用 ScriptProperties 預設關掉（推薦先試這個）

在 web app 專案的 ScriptProperties 加 **`loadingGameDefault` = `0`**（改回 `1` 或刪掉這筆＝恢復顯示遊戲），重新整理網頁就生效，
不必重新建置或部署。效果：

- 沒自己切過開關的使用者，等待時只看到一行進度文字卡（如「確認身分中…」），不會跳遊戲。
- 文字卡下方仍有一顆「重新顯示 loading 小遊戲」按鈕；有人按了，**那台裝置、那個瀏覽器**
  之後就會看到遊戲（他自己的選擇優先於部署預設）。想讓所有人都完全看不到，用選項 A。
- 開頁那幾秒的首屏動畫（校園 emoji 波浪）不是遊戲，不受這個設定影響，只是進度文字
  從「準備遊戲…」改成「準備畫面…」。
- ScriptProperties 是**跟著 GAS 專案走**的：要給另一個單位用、而且只有那邊關，
  那個單位要有自己的 web app 專案（本來就需要自己的 `listSheetID`）。
  同一個專案開多個部署網址，會共用同一個設定。

> ⚠️ **本系統大量使用「像素小人」元素，不只在 loading 遊戲裡**——同一套小人 sprite
> （`src/utils/pixelSprites.js` 匯出的 `BOY`/`GIRL` 側面、`BOY_FRONT`/`GIRL_FRONT` 正面）
> 還被以下元件共用：
> - `LoadingGame.vue`：跑酷的兩個側面小人
> - `FieldTimeline.vue`：填答進度軌道上**正面小人**踩著目前題目、原地踏步
> - `LifecycleTimeline.vue`：問卷/邀請生命週期時間軸上小人踩著當前時間點
>
> 而且**選哪個小人（男/女）是跨元件同步的**（`getGameSession().playerIsGirl`，「你」在遊戲、
> 進度條、時間軸都是同一個人）。所以**只改 `LoadingGame.vue` 不夠**：小人造型要一起改就得動
> `pixelSprites.js`，否則進度條/時間軸還是舊小人。給 LLM 改主題時務必把這點講清楚（見選項 B）。

### 選項 A：直接關掉遊戲，只留單純載入提示

最小改動——編輯 `src/App.vue`，把

```vue
<LoadingGame v-if="loadingGameVisible" />
```

換成一個單純的 loading 疊層（例如 Element Plus 的 `v-loading` 或一個置中的 spinner + 「載入中…」），
並移除上方的 `import LoadingGame from './components/LoadingGame.vue';`。
`useLoadingGame()` 的 `loadingGameVisible` / `beginLoading` 計數邏輯照用不動，只是換掉 UI。
改完 `npm run build && npm run gpush`。

### 選項 B：換成你自己的主題（丟給 LLM 改）

畫面全是資料驅動的繪圖（像素 sprite 字串 + 背景段函數），很適合請 LLM 重畫。
把 `src/utils/loadingArt.js`、`src/utils/loadingScene2d.js`、`src/utils/loadingScene3d.js`
和 `src/utils/pixelSprites.js` 餵給你的 LLM（遊戲邏輯在 `LoadingGame.vue`，通常不用動），
附上這段提示：

> 這是一個 8-bit 橫向跑酷 loading 小遊戲的美術層，同一份資料同時餵 2D canvas renderer
> 與 3D three.js voxel renderer，目前主題是「林口高中」（校園建築、制服小人、
> 跨欄/小黑狗/台灣藍鵲障礙、書包/外套/氣手槍/天文望遠鏡加分物件）。請把**美術主題**換成
> 「_（填你的單位／情境，例如某公司、某活動）_」，保留所有遊戲機制、輸入操控
> （WASD／方向鍵／觸控）、計分與生命週期啟停邏輯不變。具體要換：
> 1. `loadingScene2d.js` 的 `SEGMENT_DRAWS` 背景建築段（改成你的地標，用 `ctx.fillRect`
>    畫像素方塊）**以及 `loadingScene3d.js` 的 `BUILD` 陣列**（同一批地標的 3D 版，用
>    `box()` 堆方塊、`textPlane()` 貼招牌字）。兩者的段序與段寬吃 `loadingArt.js` 的
>    `SEGMENT_WIDTHS`，**改寬度要兩邊一起對**，否則兩種模式的校園會對不起來；
> 2. `loadingArt.js` 的障礙物 `DOG`/`BIRD` 與加分物件 `PICKUP_DEFS`（`BAG`/`JACKET`/
>    `PISTOL`/`SCOPE`）sprite 字串（`.` = 透明，其餘字母對應 `*_PAL` 調色盤）與名稱
>    ——這份 3D 會直接拿去堆成 voxel，改了兩種模式一起換；
> 3. **`src/utils/pixelSprites.js` 裡的「小人」sprite**——這是**全系統共用的角色**，
>    匯出六個造型：`BOY`/`GIRL`（側面站姿跑步四幀，用於遊戲）、`BOY_DUCK`/`GIRL_DUCK`
>    （側面蹲姿兩幀，比站姿矮 3px，用來鑽過藍鵲）、`BOY_FRONT`/`GIRL_FRONT`（正面兩幀，用於
>    進度條與時間軸）。**這個檔案一改，除了 loading 遊戲，`FieldTimeline.vue`（填答進度軌道上的
>    正面小人）和 `LifecycleTimeline.vue`（生命週期時間軸上的小人）也會一起換掉**——這正是重點，
>    六個造型要一致地換成你的新角色（別只改側面忘了正面／蹲姿），否則進度條/時間軸會跟遊戲對不
>    起來。男女造型的選擇跨元件同步（`getGameSession().playerIsGirl`），改造型時兩性都要有對應的
>    側面站姿＋蹲姿＋正面版本。**蹲姿一定要獨立畫，不要拿站姿去砍頂端幾列**（那會變成頭頂被削掉
>    一塊）；兩個 timeline 只取側面的 frame 0/1，側面加幀不影響它們。
> 調色盤盡量沿用 `src/theme/colors.config.js` 匯出的 `THEME_COLORS`/`SURFACE_COLORS`，
> 不要憑空寫死 hex（純黑純白例外）。改完 `demoloading.html` 是可獨立開啟的預覽檔，可同步更新。

> 註 1：**像素小人是本系統的招牌元素、出現在三個元件**（loading 遊戲、`FieldTimeline`、
> `LifecycleTimeline`），全部吃 `src/utils/pixelSprites.js` 這一份 sprite。要換角色風格記得三處一起看。
>
> 註 2：`demoloading.html` 是**同一個遊戲的獨立 HTML 預覽版**（不依賴建置），方便單獨開來看效果；
> 若你改了元件，記得對照更新它（或直接刪掉，它不影響系統運作）。

---

## 六、安全重點（部署前務必知道）

- **`draftSheetID` 暫存試算表永不對外分享**：`_logins` 分頁存**明文真實登入帳號**（稽核用）、
  `_invites` 存明文主鍵、`_email` 存明文收件信箱與主鍵（寄信稽核）、`_errors` 存明文主鍵（錯誤紀錄，
  不含填答內容），保護完全靠存取控制（管理者責任）。
- 暫存內容（`_draft` 與使用者 localStorage）**端到端加密**，能開表的人看不到誰、也看不到內容。
- 匯出檔 AES-256-GCM 加密；跨裝置匯入需以同一身分登入同一問卷才能解密。
- 登入採 JWT，認證個資不重複傳輸；主鍵值一律伺服器端判定，不信前端傳值。
- 檔案欄與簽名的 Drive fileID **一律伺服器端裁決**：簽名不收前端 fileID；檔案欄的新上傳要在
  `_file` 登記表對得上（同問卷＋同人＋同欄位）、「沿用上次的檔案」只送哨兵由伺服器查出真 fileID
  （需設 `draftSheetID`，未設則退回舊行為）。
- **輸出 PDF（Phase 31）走連結分享**：拿到 `pdfFolderID` **資料夾**網址的人看得到所有人的 PDF；
  檔案連結永久有效、可匿名開啟、查不到誰看過。檔名 HMAC 只藏主鍵、不藏內容。資料夾網址別外流。
- 完整機制、誠實邊界（防什麼、不防什麼）、維運手冊見 **[`plan/security.md`](plan/security.md)**。

---

## 七、個資與測試資料原則

- **絕不把真實個資寫進程式碼**（含 mock/測試/範例/註解）。範例一律用明顯虛構值
  （如 `A123456789`、`王小明`）。
- 真實憑證與 Sheet ID 一律走 ScriptProperties，不進 repo；確認已被 `.gitignore` 排除。
- `npm test` 為離線純函數測試；端對端測試需有效的 Google Sheets 設定並在 GAS 環境執行。

---

## 八、開發規範速記

- 前端一律 `<script setup>`；有狀態進 `composables/`、純函數進 `utils/`。
- UI 圖示走 **FontAwesome CDN**，不用 emoji、不用 `@element-plus/icons-vue`。
- 配色一律引用 `src/theme/colors.config.js`（唯一來源），不憑空寫死 hex。
- 彈窗全站零 `el-dialog`、禁用 `ElMessageBox`（改用 `useConfirmDrawer`）。
- **Sheets 寫入禁止 `deleteRow`/`deleteRows`/`deleteColumn`**：失效資料保留、用 timestamp/狀態欄
  當場推導，需作廢就 append 終態列；量大做離線重建。
- 時間一律用毫秒 timestamp 儲存與比較。
- 動手前先看 [`plan/issue.md`](plan/issue.md)（踩過的坑與刻意設計），推翻任一條先討論。

---

## 九、文件導覽

| 文件 | 內容 |
|------|------|
| [`CLAUDE.md`](CLAUDE.md) | 專案指引（技術棧、套件規範、開發注意事項）——最完整的一份 |
| [`plan/struct.md`](plan/struct.md) | 系統架構、前端元件細節 |
| [`plan/dataformat.md`](plan/dataformat.md) | Google 試算表資料結構（欄列語意，全虛構範例） |
| [`plan/security.md`](plan/security.md) | 安全機制總覽＋ScriptProperties 建議值＋維運手冊 |
| [`plan/plan.md`](plan/plan.md) / [`plan/todo.md`](plan/todo.md) | 開發計畫（Phase 規格）與待辦簡目 |
| [`plan/issue.md`](plan/issue.md) | 已知的坑與刻意設計（改動前先看） |
| [`plan/2026-summer.md`](plan/2026-summer.md) | 資料結構凍結決策＋schema 檢查器規劃 |
| [`plan/checklist.md`](plan/checklist.md) | 收尾檢查清單 |
| [`tools/README.md`](tools/README.md) | 管理者手動工具（建卷/匯出）說明 |

---

任何問題歡迎聯絡 kelunyang@outlook.com
