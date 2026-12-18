# 已知的坑與刻意設計

改到相關區域前先看這份清單：這裡記的都是「看起來像 bug 或看起來該重構，
其實是踩過坑之後的刻意安排」。要推翻任何一條，先跟維護者討論，不要直接修。

## 送出鈕的驗證時機：只看 status，不做即時檢測

- **現象**：問卷剛打開、必填全空時，送出鈕是亮的；按一下才全部標紅、按鈕才 disable。
- **原因**：Element Plus 給不了可靠的即時驗證時機——el-input 系（I/M/N/T/E/P/X）的
  `change` 要 blur/Enter 才觸發，打字途中 status 不會更新；檔案上傳（F）與郵遞區號
  自動填入的值是程式直接塞進 `column.value`、根本不走 change。任何對 value 的即時
  disable 都會在這些題型上出現按鈕狀態與畫面對不上的情況。
- **正確流程**：按一次送出 → `authMod` 預檢對全部欄位跑 `valField` 全標紅 →
  ElMessage 報錯誤數量＋自動捲到第一個錯誤欄位 → `checkData()` 轉真、按鈕 disable。
  這個「按下去才指路」的互動是功能，不是漏寫。
- **登入鈕不是反例**：`checkAuth` 有即時空值檢查，是因為認證欄位少且都是純輸入框。
- **踩坑紀錄**：2026-07 曾改成對 value 即時檢測（countBlockingColumns），同日 revert。

## script setup 模板綁定錯誤不會讓建置失敗

- **現象**：模板引用了 script 裡不存在的識別字，`npm run build` 照樣過，
  執行期悄悄變成 undefined（按鈕沒反應、內容空白，console 也未必有錯）。
- **防線**：ESLint 的 `vue/no-undef-properties`。所以改動 `App.vue` / `FormField.vue`
  等元件模板後**務必跑 `npm run lint`**，這是唯一會抓到的地方。

## getQList 對過期問卷清空 signatures / enableModify 是刻意行為

- **位置**：`src/Code.js` 的 getQList（`outofDate[i].signatures = []`）。
- **原因**：過期問卷＝純檢視，前端據此不進簽名流程、SheetCard 也不顯示「簽名 ×n」
  chip。這不是資料遺失，不要「修好」它。

## 計算欄（C-S）運算式：全系統禁止 eval / new Function

- **決策**：C-S 的運算式（Phase 30）用 jsep **parse**、再由 `src/utils/formula.js` 的
  白名單 evaluator 執行。**不做「content 直接寫 JS callback」**，這條要推翻先討論。
- **理由**：content 來自對照表單（通常分享給協作同事編輯）。要把字串當 JS 跑只有
  `eval` / `new Function`，而它們沒有「只准用內建函數」這個旋鈕；那段字串是在**填表人的
  瀏覽器**裡跑，該頁面當下持有 JWT、`draftKeys.enc`（Phase 20 明訂絕不落地）與使用者正在填的
  個資明文——最壞情況不是作者算錯自己的表，是所有填表人的個資外流。另外：`tools/export.js`
  的檢查器對任意 JS 無法靜態驗證；後端若要重算，GAS 端 eval 直接是管理者帳號權限。
- **安全邊界在哪**：不在 jsep（它只是 parser，省的是手刻文法容易寫錯的風險），
  而在 evaluator 只認六種節點、其餘預設拒絕——特別是擋掉 `MemberExpression`（屬性存取入口），
  scope 又以 `Object.create(null)` 建。加語法／加函數前先想清楚這條線。

## C-S 計算結果**不寫進紀錄表**，是刻意的

- **現象**：紀錄表裡 C-S 欄永遠是空字串（`writeRecord_` 的 format 分支沒有 `S` × `C`，
  一路 fall through，`column.value` 維持 `getHeadersFrom_` 給的 `""`）。
- **原因**：C 是唯讀展示欄，計算結果是「算給人看的」。前端送來的數字不可信，
  要落地必須由後端用同一支 parser 重算——那要把 jsep ＋ evaluator 複製進 `Code.js`
  並用測試鎖住兩邊一致（比照 `sentinels.js` 那對常數）。留待確有需求時另開 Phase。
- **副作用要知道**：倍數／價目表之後改了，就再也還原不出當初給填表人看的金額。

## 上線前檢查器對計算欄運算式是 best-effort

- `tools/export.js` 的 `checkCalcExpression_` **刻意不 parse**（那是手貼進 container-bound
  專案的單檔程式碼，塞第三方 parser 不划算），只做結構檢查：段數、括號配對、指派行格式、
  識別字比對、`=`／`.`／`=>` 誤用。抓得到實際會犯的錯，但**不保證文法完全正確**。
- 真正的把關在執行期 evaluator 的預設拒絕 ＋ 前端錯誤態（作者預覽問卷時就會看到）。
- 規則要與 `src/utils/formula.js` 的 `validateCalcExpression` 同步（該側有測試）。

## Code.js 的 📝 emoji 是資料標記，不是 UI 圖示

- 滑桿（L 格式）欄位寫進試算表的值帶 📝 前綴，既有資料相依這個標記。
- 全站清 emoji 換 icon 時（2026-07 做過一輪）這顆**不得移除**；
  `utils/pixelSprites.js` 的像素畫屬遊戲素材，也不在清理範圍。

## 主鍵寫進試算表一律帶 📝，讀回一律先剝（2026-09-17）

**刻意設計，要推翻先討論。**

- **事故**：116 部署的「基本資料調查表」主鍵是學校代碼（`011310`）。送出後紀錄表 C 欄變成 `11310`——
  `appendRow` 寫進去的純數字字串會被試算表自動轉成數字，開頭的 0 就沒了。名冊是 `011310`，所以
  填答率永遠 0，而且同一個原因也讓「你上次的答案」「查詢我填答了沒」「沿用上次的檔案」「取得我的 PDF」
  全都找不到這個人。**把紀錄表 C 欄格式設成純文字擋不住**（維護者實測，新列照樣被吃 0）。
- **做法**：比照答案欄既有的 📝，主鍵寫進試算表時加前綴 `📝`，讀回比對前剝掉。
  單一入口：`Code.js` 的 `pkeyCell_`（寫）／`pkeyFromCell_`（讀）；`tools/export.js` 是另一個 GAS 專案、
  叫不到 Code.js，另放一份 `pkeyFromCell_`（字面值有測試鎖，`tests/pkeyMarker.test.js`）。
- **涵蓋的欄**：紀錄表 C、`_invites` D、`_logins` C、`_email` F。**新增任何會把主鍵寫進試算表、
  或從試算表讀主鍵回來比對的程式，都要走這兩支**——主鍵到處都是，漏一處就是「那個功能對 0 開頭的人
  靜默失效」，不會報錯。
- **📝 只活在儲存格裡**：剝完的原值才能拿去比對、算 HMAC（暫存假名、PDF 檔名）、簽 JWT、組檔名、寄信。
  名冊不加（名冊是管理者手打的，而且登入 `getUserRow` 拿名冊原值比）。
- **相容**：`pkeyFromCell_` 只剝開頭一個 📝，沒有前綴的舊列原樣——上線前送出的紀錄照樣認得，同一人
  新舊列算同一個主鍵。**已經被吃掉 0 的舊列救不回來**（不知道原本有幾個 0），要人工改成 `📝011310`。
- **匯出**：`tools/export.js` 分組前先剝 📝（同一人新舊列才歸同一組、名冊回填才查得到），輸出時主鍵
  一律帶 📝——C 欄主鍵，**以及從名冊回填進答案區的主鍵題（type P，不論 format）**。輸出也是 `setValues`，
  不帶會再被吃一次；原本名冊回填只有 L|N|M|P|G 格式才帶 📝，P-T 的學校代碼就漏了。匯出完成的提醒本來
  就要管理者自己去掉數字前的 📝。
- **部署順序：`tools/export.js` 要比 web app 早換（或同時）**。export.js 是手動貼進問卷列表母表的另一個
  專案，新版對沒標記的舊列完全相容；反過來 web app 先上、匯出工具還是舊版，同一人會被匯成
  「S001」「📝S001」兩列，而且新列查不到名冊、回填欄位空白。
- **倒回舊版 web app 不乾淨**：新版寫下的 📝 列，舊程式認不得（填答率、上次答案、邀請全部對不上）。
  真要倒回，得連同把這段期間的 📝 人工去掉。
- **repo 以外**：管理者自己在試算表寫的公式（`COUNTIF`／`VLOOKUP` 紀錄表 C 欄、`_logins` C 欄）
  對新列會失效，要先 `SUBSTITUTE(…,"📝","")`。
- **沒動的**：紀錄表 E 欄（分組值）同樣會被吃 0（如班級 `01`），`compareSheets` 分組模式目前還拿它配對；
  Phase 29 規格本來就要改成只用主鍵配對、不讀 E 欄，那件事另外處理。

## 圖示走 FontAwesome CDN（2026-07 起，推翻舊「FA 沒裝」決策）

- **舊決策已作廢**：原本「FA 沒有安裝、圖示唯一來源是 @element-plus/icons-vue」的理由是
  「FA webfont/CDN 與 singlefile 全內聯建置相衝」。實測發現 **vite-plugin-singlefile 不 inline
  遠端 URL、原樣留在 `dist/index.html`**（`index.html` 一直掛著 PapaParse 的 cdnjs `<script>` 為證），
  外部 CDN 在 GAS 沙盒 iframe 執行期可載入，故改用 FA CDN。
- 現況：`index.html` `<head>` 掛 cdnjs FontAwesome 6 `all.min.css`（免費 solid+brands，帶 SRI）；
  模板用 `<i class="fa-solid fa-...">` / `<i class="fa-brands fa-github">`，按鈕內沿用
  `<el-icon>` 外殼包住 FA `<i>` 以保留 element-plus 對齊/間距。`@element-plus/icons-vue` 全域註冊
  已從 `src/index.js` 移除（套件仍為 element-plus 內部相依，其自帶 chrome 圖示不受影響）。
- **CSP 前提**：FA 是 webfont，需 GAS 沙盒 CSP 放行 cdnjs 的 style-src/font-src。已實機驗證可渲染；
  若日後 GAS 收緊 CSP 導致豆腐框 □，備案為 FA 的 SVG+JS 引法或內聯 SVG。
- **視覺混搭**：element-plus 內部 chrome 圖示（drawer 關閉、select 箭頭、表單驗證）仍是 element-plus
  自帶圖示，與我方 FA 圖示並存；兩者皆線性圖示，差異可接受，非 bug。
- 📝 資料標記（Code.js）、pixelSprites 像素畫仍是 emoji/像素例外，維持不動（見本檔上一節）。

## GAS 沙盒 iframe 裡改不了上層網址

- 受邀者 `?token=` 直連進入後要洗掉網址列參數，原生 `history.replaceState`
  在 GAS 的沙盒 iframe 動不了上層網址，必須用 `google.script.history.replace`。

## 群組「不得全空」只有前端在驗，後端沒有這條檢查

- **位置**：`src/utils/columnRules.js` 的 validateColumn 群組分支；`src/Code.js`
  的 writeRecord 只驗每欄各自的格式，**沒有**群組全空／`:U` 重複檢查。
- 竄改過的 client 理論上可送出全空群組。2026-07-11 盤點時確認為現狀，
  要不要在後端補一份是獨立議題，先討論再動；Phase 15 的「哨兵視同空值」
  群組規則因此只實作在前端（後端本來就沒有群組檢查可改）。

## 「不提供資料」是 N 欄位留空的落地哨兵（2026-07-11 改版）

- **位置**：`src/Code.js` writeRecord——`N`（可空）欄位空值送出時，伺服器把
  `data.value` 換成「不提供資料」跳過格式檢查。
- **2026-07-11 改版（同日討論定案）**：(1) 哨兵**原樣落地**進紀錄（原本寫空
  字串），管理端看得出「可空欄位留空」而不是一片空白；(2) 跳過判斷**限縮到
  nullable 欄位**——原本任何欄位（含必填）送這個字串都能跳過格式檢查寫入空值
  （竄改孔），現在非 `N` 欄位送它會走正常格式檢查被擋；(3) readRecord 回填時
  把哨兵轉回空值（`lastInput` 保留原字樣供顯示），前端完全不認識這個字串，
  不要在前端加對它的判斷。
- **舊資料**：改版前的紀錄該欄是空字串，新舊並存——下游解讀時「空字串」與
  「不提供資料」都代表可空欄位留空。
- 與 Phase 15 的「無資料」（`D` 欄位）是兩個哨兵：「無資料」＝使用者主動宣告、
  前端有按鈕、回填時原樣保留（按鈕狀態靠它）；「不提供資料」＝留空的落地形式、
  純伺服器端。

## 三個哨兵各司其職，不要「統一整理」

- **「無資料」**（D 欄位，Phase 15）＝使用者主動宣告，前端有按鈕、**原樣落地**進紀錄、
  回填時原樣保留（按鈕狀態靠它）。
- **「不提供資料」**（N 欄位，見上一節）＝可空欄位留空的**落地形式**，純伺服器端，
  前端完全不認識。
- **`__SM_REUSE_LAST_FILE__`**（檔案欄「沿用上次」，Phase 23）＝**傳輸層指令、絕不落地**：
  前端帶入舊檔時 value 設它（前端沒有傳舊 fileID 的通道），後端 writeRecord 遇到它才從該
  使用者紀錄表最後一列查出真 fileID 替換進 pureData；查無整筆擋下。刻意選機器味字串與前兩個
  中文哨兵視覺分家。常數單一來源 `src/utils/sentinels.js`（前端）＋ Code.js 同字面常數，
  兩邊字面一致由測試鎖（fieldSources.test.js 讀 Code.js 原始碼 assert）。
- 三者語意（使用者宣告／留空落地／傳輸指令）互不相通，看到「好幾個魔法字串好亂」
  想收斂前先來讀這節。

## 檔案欄的 lastInput 是「上次送出的檔案」，前端不得覆寫

- **踩坑紀錄（2026-07-14，Phase 23 實機回報）**：`applyFileUpload` 原本把這次上傳的 URL 直接寫進
  `column.lastInput`（為了顯示「你剛剛上傳的檔案」），於是送出前的 diff 拿新檔當舊檔比——
  「從沒傳過檔的欄位這次傳了」會顯示成前後同一個檔案。
- **正確語意**：`lastInput` ＝ readRecord 給的「上次送出的檔案」（紀錄表最後一列），是 diff 與
  「你上次的」來源的基準值，**前端只讀不寫**；這次上傳的連結一律放 `column.uploadUrl`
  （暫存 queue 的 `url` 欄存的也是它）。`utils/fieldSources.js` 的 `fileUrlOfSource(column, kind)`
  是唯一該用來取「某來源指向哪個檔案」的地方，不要在元件裡自己接 lastInput。
- 同理，受邀者檢視填寫者草稿（InviteeSignDialog）也不再疊進 lastInput，改疊成 `draftOrigin`
  ＋`uploadUrl`（source='draft'）。

## FieldTimeline 桌機拖曳捲軸時小人指標亂飄（2026-07-15 修，第二輪為 log 實證後定案）

- **現象**：桌機用滑鼠拖曳捲軸時，右側 timeline 的像素小人指標會衝到條的最底再彈回中間、
  高速循環亂飄；手機 1:1 慢拖不明顯。
- **第一輪（渲染＋偵測層調整）**：回捲改 `root.scrollTo({ behavior: 'smooth' })`（reduced-motion
  用 `'auto'`）不再瞬移、遲滯加大到 `DOT_GAP*2`（44px）；current 判定改 IntersectionObserver 錨點制
  （對每個 `#formfield-<tid>` 掛 IO，`rootMargin:'-45% 0px -45% 0px'` 只留中間 10% 中線帶、threshold 0，
  交會集合挑中心最接近中線者當 current，空窗 fallback 回 `updateCurrent` 全量掃）。**改完桌機仍亂飄**。
- **實機 console log 實證的最終根因（三件事）**：
  1. **stale rect 顆粒抖動**：`intersecting` Map 存的是 `entry.boundingClientRect` **快照**，pick 時
     集合裡各筆是不同時間（有的幾秒前）存下的 rect，混在一起比距離會選錯 current，穩定下捲時
     currentIndex 也會一次跳 2~5 格再修正。
  2. **大跳是輸入端真跳、治不了**：長問卷 ~10000px、視窗 ~788px → 捲軸滑塊 ~60px，1px ≈ 13px 內容
     ≈ 一題；手抖／Windows 捲軸 snap-back 讓捲動位置單幀瞬移數千 px，currentIndex 跳 ±21 是忠實反映。
  3. **transition 放大成飛行**：`.walker { transition: top 0.2s }` 把每次大跳演成 0.2s 滑過整條軌道的
     動畫，來回大跳＝小人飛來飛去。
- **第二輪解法**：
  - **pick 改 live rect（消顆粒抖動）**：`intersecting` Map 改存 `tid -> 錨點元素`（不存 rect 快照），
    `pickCurrentFromIntersecting` 當場 `getBoundingClientRect` 量測（集合 3~7 個，成本可忽略）。
  - **rAF 統一入口（快速捲動每幀更新）**：新增 `schedulePick()`／`runPick()`，IO 回呼與 scroll 都經此
    節流；`runPick` 依集合是否為空決定走 live pick 或 `updateCurrent` 全量掃（空窗 fallback 保留）。
  - **小步平滑、大跳 snap（消飛行）**：`watch(currentIndex)` 位移 ≤ 2 個點距維持 `transition:top 0.2s`；
    超過就加 `.walker--snap`（`transition:none`）直接瞬移，位置落定後 `nextTick`＋`requestAnimationFrame`
    再移除 class 恢復平滑（watch 為 pre-flush，snap class 與新 walkerTop 同一次 render 套用＝那幀無動畫）。
    `prefers-reduced-motion`（`transition:none`）行為不動。
  - **明確否決**：小人「釘中央」方案使用者已否決——小人必須留在軌道上反映真實進度位置。
- **附帶（fixed 條壓捲軸）**：`@media (pointer: fine)` 桌機把 `right` 加大到 20px 離開全螢幕 drawer
  右緣 ~15px 的原生捲軸帶（避免抓滑塊誤點圓點觸發 goTo），手機維持 6px 不吃版面。

## 第 8 列的 D（可宣告無資料）需要新版後端先部署

- Phase 15（2026-07-11 實作）：`getHeaders` 第 7/8 列改 regex test 並新增
  `noneable`。**部署新版 Code.js 之前不要在對照表單標 `D`**——舊版後端用
  `=== "N"` 精確比對，把既有欄位從 `N` 改成 `ND` 會讓原本的可空行為直接消失
  （電話三擇一的空欄位會開始報格式錯誤）。

## 問卷列表舊「固定ID」欄已整欄刪除，不要復活（2026-07-31）

- **原意**：給 URL 參數直接開指定問卷用的短代號（`export.js` 新增問卷時自動配「現有最大值+1」）。
- **為什麼沒用**：(1) 深連結 `?sheet=` 從頭到尾帶的是 **B 欄 refer**（Drive ID，本身就唯一，
  `Code.js` doGet 注入 `__SM_SHEET_REFER__`、前端 `item.refer === refer` 比對），固定ID 沒參與過；
  (2) 系統實際包在 Google Sites 裡，**根本沒法帶 URL 參數**，這個設計目的已不存在；
  (3) 前端列表項的 `id` 是每次載入現場 `uuidv4()` 產的，也與它無關。
- **退役前最後一個讀取點**：`App.vue` 的 `currentUID` → `tempStorage.migrateLegacyEntry` 的
  `entry.uid` 比對（Phase 20 前的明文 localStorage 搬家）。舊表已退役、無人依賴那批暫存，
  故搬家整段拿掉，只留 **`purgeLegacyEntry(明文主鍵值)`** 無條件清除舊明文條目——
  **清明文個資這件事不能一起砍**（殘留在瀏覽器的是明文個資）。
- **現況**：問卷列表是 **A~O 共 15 欄**，原 O（開放進入）、P（亂數出題）前移成 **N、O**。
  `getQList_` 的 `writeAllowed`/`randomQ` 讀 index 13/14，所有 `listRow[14] === "否"` 這類
  判斷一律改成 13。要新增讀取欄位前先確認你數的是新版欄序。
- **既有試算表的遷移**：`tools/export.js` 的一次性 `dropFixedIdColumn()`（Apps Script 編輯器
  手動跑、ScriptLock、冪等、表頭對不上就停手、刪完回頭核對）。**這是全系統唯一一處
  `deleteColumn`**——禁刪的鐵律是為了「列」（位移會錯位到別人的資料、難復原），這裡動的是
  欄、對象是每個管理者一份的設定表、人工離峰執行、前後可肉眼核對。**不要拿它當以後可以
  刪列/刪欄的先例。**
- **⚠️ 部署順序（會全站中斷）**：遷移工具與新版 `src/Code.js` **必須同時到位**。只做一邊
  欄位索引就錯開一格，後端把「開放進入」讀成別欄的值 → **所有問卷都變成無法登入填寫**
  （不是靜默錯誤，是全站擋人）。流程：挑離峰 → 跑 `dropFixedIdColumn()` → 立刻
  `npm run gpush` + 部署新版 web app → 實測一份問卷能登入。
- **不要**因為看到「有欄位沒人讀」就把它接回去或拿它當識別鍵——要識別問卷一律用 B 欄 refer。

## Loading 遊戲的蹲姿要獨立畫，不要拿站姿砍列（2026-07-31）

- **舊做法**：`drawSprite(..., squashTop)` 蹲下時砍掉站姿頂端 3 列，3D 版則是 `scale.y`
  壓扁。兩種都是**把頭削掉/擠掉**，看起來很怪（使用者回報）。
- **現況**：`pixelSprites.js` 另外匯出 `BOY_DUCK`/`GIRL_DUCK`（12 寬 12 列，正好比站姿
  `STAND_H`=15 矮 3px，維持「站著撞頭、蹲下鑽過藍鵲」的判定不變），頭是完整的、只是壓低
  前傾、大腿/膝/小腿/鞋各一列。`drawSprite` 的 `squashTop` 參數**已移除**，簽名是
  `(ctx, rows, x, y, override)`。3D 也用同一份蹲姿 voxel，不做壓扁。
- 要改角色造型記得**站姿 4 幀＋蹲姿 2 幀＋正面 2 幀**都要有；兩個 timeline 只取側面
  frame 0/1，側面加幀不影響它們。

## Loading 遊戲隨機 2D/3D，three 是唯一動態 import 的 library（2026-07-31）

- `LoadingGame.vue` 每次掛載擲一次骰（`want3d = Math.random() < 0.5`）決定用
  `loadingScene2d.js`（像素）還是 `loadingScene3d.js`（three.js voxel，側面正交鏡頭）。
- **three 走動態 `import('three')`**，不是頂層 import——這是刻意的：其他 CDN library 掛掉
  等於整頁白畫面，而 three 掛掉只會讓這一場 loading 留在 2D（`tryStart3d` catch 住、
  `want3d = false`）。抽中 3D 時也是**先照常跑 2D**，模組到位才切，不會卡住 loading 回饋。
- 兩種 renderer 共用 `loadingArt.js` 的道具/尺寸/`SEGMENT_WIDTHS`，與同一份
  `pixelSprites.js`——3D 直接把像素圖堆成 voxel。**改美術要想到另一種模式**：段寬對不齊
  兩邊校園就會不一樣。
- 3D 的 HUD/記分板是 DOM 疊層（`.loading-game-hud3d`/`.loading-game-board3d`），不畫進
  canvas；它們自帶 `display`，所以樣式裡有一條 `.loading-game-stage [hidden] { display: none !important; }`
  ——拿掉的話隱形疊層會擋住點擊（demo 階段踩過）。
- `loadingScene3d.js` 的 `dispose()` 一定要在 `stopGame()` 叫（走訪 scene 收 geometry/
  material/貼圖 + `renderer.dispose()`）——loading 卡是反覆掛載/卸載的，不收會累積 GPU 資源。

## 匯出的表頭要跟著資料一起重排，不能照抄紀錄表（2026-07-31）

- **踩過的坑**：`tools/export.js` 的 `runExport_` 舊碼把紀錄表前 N 列**原樣貼**成輸出表頭，
  但資料列是 `injectRefer` 重排過的——固定欄的「簽名檔ID」一格被拆成 n 格簽名連結、
  對照表單沒設定的欄整欄丟掉。兩邊排法不同，**簽名格剛好 1 格時巧合對上**（拆 1 格＝原 1 格），
  這就是它一直沒被發現的原因；**2 格以上整排答案往右錯一格**，欄位名與答案都在、只是全對錯人。
- 附帶三個同源問題：少簽一格的列舊碼**往右補空字串**（該補的是中間那格，等於把錯位固定下來）；
  主鍵查不到名冊的列直接 `returnRow = row` 吐紀錄表原始排法，自成一種欄序混在輸出裡；
  `lengthMismatch` 恆為 0，所以連警告都不會亮。
- **現況**：先掃全表取最大簽名格數（`sigCount`），每列補滿（沒簽補 `無簽名`）；表頭走
  `remapHeaderRow_`、資料走 `injectRefer`，兩者共用同一組來源欄索引 `exportDataCols_`。
  輸出欄序固定為 `送出時間／有效／主鍵／分組` → `簽名檔連結1…n` → 題目欄。
- **改這段時**：表頭與資料的欄序**只能有一個來源**。要動 `injectRefer` 推欄的順序，
  `remapHeaderRow_`／`exportDataCols_` 必須同步——它們是刻意配對的，不是重複程式碼。
- 代價（已接受）：新輸出的表頭與 2026-07-31 前的舊輸出檔欄序不同（多簽名欄、固定欄少一格）。
  舊分頁留在原檔案不動，同一份問卷新舊分頁排法會不一樣。

## 填答率不自動預取、不快取，`compareSheets` 回兩種 mode（2026-09-05，Phase 29）

**刻意設計，要推翻先討論。**

- **不自動預取**：登入頁的填答率條（RateBar）只在使用者**點下去**才發 RPC。曾經設計過「進問卷
  5 秒自動抓」，後來否決——多數人只是來填答，自動觸發會把執行次數從「想看的人」放大成
  「所有停留超過 5 秒的訪客」，倍率就是 訪客數 ÷ 點擊數。代價是條在第一次點擊之前是空的
  （文字寫「查看填答率統計」），這是接受的取捨。
- **不快取（不用 CacheService）**：填寫當下的主要用途就是「看全班還有誰沒寫完」，快取會讓這件事
  失真。改為從成本源頭省：record 表只讀 C:E（原本整份含所有答案拉下來）、refer 表消除重複
  `getValues`（`getHeaders` 內部原本會再讀一次 → 抽出 `getHeadersFrom_`）。**先把不該花的錢停掉，
  剩下的就便宜到不用快取。**
- **沒有重新整理鈕**：關掉 drawer 再點一次按鈕，本來就是一次全新的即時查詢，「重新整理」這個需求
  不存在。drawer 裡的「統計於 HH:mm:ss」是給「drawer 開著不動、資料在變舊」用的，不是重新整理入口。
- **沒有連點冷卻**：載入中按鈕已 disabled、drawer 又是 `btt` 100% 全屏擋在前面，要連點得
  「開→關→開→關」，成本高到不會發生。
- **這支不掛 loading 小遊戲**（全站唯一例外）：遊戲是全螢幕遮罩，會蓋住 RateBar 從 100% 縮回實際值
  的動畫，而那段動畫正是這次改動的核心視覺。開 drawer 前刻意等 `RATE_ANIMATION_MS`（600ms）讓
  動畫跑完——drawer 是全屏，不等就完全看不到。
- **`compareSheets` 回物件不回陣列，且有兩種 mode**：`grouped`（名冊有 G 型欄）與 `overall`
  （無 G 欄＝算得出總填答率但沒有分組細目，**不列未完成者**）。無 **P** 型欄才是真的算不了
  （認不出誰是誰），此時前端整顆按鈕不顯示。不要為了「統一回傳格式」把 `overall` 硬塞成
  一個叫「全體」的假分組——那會讓表格顯示一個不存在的班級。
- **防競態走世代序號**：GAS 的 `google.script.run` **沒有 abort**，伺服器端那次一定跑完，前端只能
  丟棄結果。發射前記下 `currentSID`，resolve 時對不上就整包丟掉。擋的是「換問卷後舊結果蓋到新問卷
  的按鈕上」與兩次請求亂序回傳（後者會讓畫面先對再變錯，比前者更難查）。

## 名冊資料從第 9 列起，`splice(0,7)` 是錯的（2026-09-05 修）

`plan/dataformat.md` 寫明對照表單「前 8 列是欄位定義、第 9 列起是名冊資料」（`getHeadersFrom_`
讀索引 0～7 共 8 列、`buildSelections` 從索引 8 起）。但舊版 `compareSheets` 用的是
`referArr.splice(0,7)`——**少切一列**，把第 8 列（nullable 定義列）當成一筆名冊資料。

實務上多半無害（G/P 欄在那列通常空白，空組別會被 `!== ""` 濾掉），但它會有機會灌進**分母**。
新程式一律用 `referArr.slice(8)`。要迭代名冊資料列時**照抄這個常數**，不要憑印象寫 7。

## 輸出 PDF 走連結分享、檔名 HMAC、密鑰不可輪替（2026-09-16，Phase 31）

**刻意設計，要推翻先討論。**

- **連結分享是維護者的決定**：`pdfFolderID` 資料夾開「知道連結可檢視」、回傳檔案連結，與 F-F 上傳檔同模型。
  討論過「檔案不分享、登入後由系統讀檔傳給前端下載」——它**擋得住**（沒有網址可外流）也**留得下軌跡**
  （每次下載都經過系統），連結分享兩件都做不到。維護者以「唯一管理者、資料夾網址不外流」選連結分享。
  **看到「PDF 是公開連結」想改成下載前先讀這段**；真要改，存檔流程（HMAC 檔名、版本覆蓋、description
  新鮮度）都能沿用，只換交付方式。
- **檔名用 HMAC 不用單純 hash**：問卷 ID 載入列表時就傳給所有訪客，單純 hash 只剩主鍵要猜——6 碼學號
  100 萬種、身分證約 5.2 億種，拿到一個連結就能在自己電腦上反推。
- **`pdfNameSecret` 獨立一把、不可輪替**：不共用 `jwtSecret`（`README.md`／`security.md` 寫明它是「出事時
  換掉、傷害小」的緊急手段，綁上檔名就換不下手）、也不共用 `draftEncSecret`。換掉＝所有人下次找不到舊檔、
  另建新檔，**舊連結停在舊版**。
- **對照不落任何試算表**：曾考慮在暫存表記「誰對應哪個 PDF」，否決——`draftSheetID` 未設整套停用、
  假名跟著 `draftEncSecret` 輪替失效、日後有人替分頁加清理規則就斷線；而對照一斷就是「舊連結顯示舊版」。
  現在靠檔名找檔、description（送出 ms＋範本 ID＋範本最後修改 ms）判斷新鮮度，檔案在對照就在。
- **重新送出覆蓋同一檔（進階 Drive 服務）**：維護者選版本覆蓋而非「建新檔、舊檔丟垃圾桶」，換連結不變。
  代價是要開進階服務、重新授權；舊版本依 Drive 說明 30 天或超過 100 版會被清。
- **同名檔留「最早建立」的，不是「最新修改」的**：同名檔只會來自同一人幾乎同時產生兩次（Drive 搜尋索引延遲），
  最早建立的那個連結最早發出去（結束頁、回條信）。改成留最新的＝把使用者手上的連結丟進垃圾桶（code review 抓到過）。
- **鎖只包「新建」，覆蓋不上鎖**：Drive 上傳要好幾秒，整段包在 ScriptLock 裡，尖峰時線上暫存、上傳登記等只等 10 秒
  的功能會等不到鎖而失敗。舊版晚到蓋掉新版改由 description 的送出時間比對擋。
- **每人產生次數有上限**（`pdfGenMax`／`pdfGenWindowMinutes`）：送出本身沒有次數限制，token 在前端清掉後
  後端仍有效一小時，每次產生都用掉全系統共用的建立文件額度。**不要為了「使用者連送好幾次拿不到 PDF」把上限拿掉**，
  要放寬就調 property。
- **暫存 Google 文件建在部署帳號根目錄**：資料夾開了連結分享，建在裡面的暫存文件（整份明文）會繼承分享。
- **兩輪替換不能改回逐個 `replaceText`**：逐個換的話，先換進去的值（填寫者打的 `{{P01}}`）會被後面的替換
  吃掉印成主鍵。第一輪換成帶亂數 nonce 的記號、第二輪才插值（有測試鎖）。
- **計算欄印不出來**：C-S 結果不落地（見上方「C-S 計算結果不寫進紀錄表」），PDF 要印金額得先把運算式搬到後端。
- **舊 15 欄問卷列表不必遷移**：`listValues_` 依 `getMaxColumns()` 決定讀 A:P 或 A:O。**不要把讀取範圍直接改成
  `"A:P"`**——對 15 欄的表會丟例外，`getQList_` 一掛整站白屏。

## 檔案欄就地上傳，不開 drawer、不叫 loading 遊戲（2026-10-12）

起因：實務上偶爾出現「附件在 Drive、`_file` 有登記，紀錄表卻沒有那一列」。舊的 FileUploadDrawer 佔 90% 畫面、
一顆紅色「上傳檔案！」大按鈕、傳完跳「上傳成功！」後收掉——長得跟送出一模一樣，使用者（尤其長者）以為交件完成就離開了。
有簽名的問卷沒這個問題（後面還有明顯的簽名步驟）。維護者決定拿掉 drawer：

- **選檔鈕直接放在題目裡，選好自動上傳**（FormField 的 el-upload，`auto-upload=false`＋`on-change` 往上 emit）。
  鈕下方平常是限制說明（類型／大小），上傳中換成進度條。**不要改回「選檔＋再按一次上傳」兩段式**，
  那顆「上傳」鈕就是錯覺的來源。代價：選錯的檔案也會進 Drive（留在正式目錄、沒被任何紀錄引用）。
- **文案一律不寫「已上傳／上傳成功」**：鈕上寫「已附上檔案，問卷尚未送出」，結束的 toast 寫
  「檔案已附上。問卷還沒送出，填完請按最下方的…」。改文案時守住這條。
- **進度條是不確定式（來回跑），沒有百分比**：`google.script.run` 不回報傳輸進度，做不出真的百分比；
  不要為了好看塞一個假的 0→100。
- **上傳期間停用送出、檢視完畢、清除暫存三顆鈕**（`anyUploading`）：送出時檔案還沒有 fileID 會送出空值；
  離開或重載會讓傳完的檔案無處可掛。
- **上傳狀態不放在 column 物件上**（放 `composables/useFileUpload.js` 的 module 層單例）：columnDB 一變動就寫暫存，
  「上傳中」落地後還原出來就是永遠轉不完的進度條。
- **不叫 `beginLoading`**：loading 遊戲卡會蓋住題目下方的進度條（Phase 8 的七個等待點因此少一個）。
- **傳完先確認欄位物件還在目前的 columnDB 才回寫**（`uploadFile` 的 `columnDB.value.includes(column)`）：
  上傳要好幾秒，這期間若重新登入或換問卷，只認欄位 id 會把檔案掛到別份問卷同 id 的欄位上。
- 仍然是**先上傳、後送出**（檔案先進 Drive、暫存記 fileID）——「送出時才一起傳」評估過、否決：
  重新整理／登入逾時／換裝置都會弄丟選好的檔案，長者最需要的正是中斷後回來東西還在。

## 錯誤自己記進 `_errors`，不靠執行紀錄（2026-10-12）

- **為什麼不是「定時匯出執行紀錄」**：GAS 程式讀不到自己的執行紀錄（要綁標準 Cloud 專案走 Logging API；
  clasp 內建的登入身分也拿不到 `script.processes` 授權，實測被 Google 擋）。所以改成出事當下 append 一列。
- **「被擋下」不是程式錯誤，但一定要記**：writeRecord 驗證不過是正常回傳 `status:false`，執行紀錄顯示「完成」，
  管理者端看起來跟「使用者根本沒按送出」一模一樣。不要因為「這不算 error」把這一類拿掉。
- **不記填答內容**：`errorLog` 目前只組欄位名稱＋原因。日後新增錯誤訊息**不要把使用者填的值串進去**
  （例如「你填的 xxx 不合規」）——那會經由 `_errors` 把答案明文寫進暫存表，違反 Phase 20 去識別化（有測試鎖）。
- **`tokenPkeyForLog_` 不看效期是刻意的**：「登入逾時」那一列要知道是誰，來源只有那顆過期的 token；
  簽章照驗（偽造的不採信）。它只能用來寫紀錄，**不可拿去當認證**。
- **回條信的檔案連結取不到不擋送出**：`DriveApp.getFileById` 在寫入紀錄表**之前**，以前失敗會讓整筆送出消失
  （檔案已上傳、紀錄沒有）。現在取不到就少一行連結。同理，寫入前的步驟要新增「會丟例外的外部呼叫」時先想清楚。
- **已知未處理**：回條信寄送失敗（`sendLoggedEmail_` rethrow）發生在紀錄**已寫入之後**，使用者會看到錯誤、
  其實資料已存——可能導致重複送出。現在會在 `_errors` 留下「程式中斷」列可供辨識，行為本身未改。

## 檔案跟登入是兩回事（2026-12-18）

- 檔案欄落地的「無資料」／「不提供資料」曾被 `readRecord_` 當成檔案 ID 拿去 `getFileById`，丟例外＝
  那個人從此登不進同一份問卷。現在這兩個詞跳過；「無資料」回填到 `value`，按鈕維持按下。
- `readRecord_` 裡讀 Drive **一律走 `readDriveForLogin_`**：檔案被刪、沒權限、Drive 偶發失敗，
  都只少一個連結或一張簽名圖，不擋登入。日後在登入流程新增 Drive 讀取照做。

## 全部 drawer 關掉 ESC（2026-12-14）

- **現象**：在問卷列表（以及任何一個流程 drawer）按 ESC，drawer 會被關掉，底下沒有其他畫面，使用者看到一片空白、也沒有按鈕可以回去。
- **原因**：全站的流程都是 drawer 疊 drawer，沒有「底頁」；Element Plus 的 el-drawer 預設按 ESC 就關。
- **作法**：14 個 `<el-drawer` 全部加 `:close-on-press-escape="false"`，要關只能按畫面上的按鈕（每個 drawer 本來就有自己的出口）。
- **新增 drawer 一律照做**，收尾檢查清單有 grep 指令可以查漏。不要改成「ESC 關掉後再把問卷列表打開」這種補救——
  有些 drawer 關掉會丟失狀態（例如簽名板上已畫的簽名），直接不讓 ESC 關最單純。

## 號碼欄（C-K）與簽名欄（C-W）是會寫進紀錄表的 C 欄（2026-12-14，Phase 33／32）

- **規則**：type C 一向「唯讀＝不寫進紀錄表」。號碼欄例外：號碼由伺服器在送出時產生（`assignTicketColumns_`），
  不是使用者的答案，前端傳什麼都不理，所以寫進紀錄不會被偽造。
- **為什麼用 C 不用 F**：F 會被前端當成作答題——暫存、答案來源切換、必填檢查、送出前差異都會套上去，號碼欄全部用不到。
- **連帶要注意的地方**：`tools/export.js` 的 `injectRefer` 會拿名冊值蓋掉非 F 欄，C-K 要排除（已排除），否則匯出時號碼被清空。
  以後新增「把 C 欄當作不落地」的程式碼，要記得 C-K 與 C-W 是例外（C-W 同樣已在 `injectRefer` 排除，並轉成連結）。
- **連鎖問卷的登入檢查放在身分驗證之後**（`readRecord_`）：順序反過來，沒登入的人能用「擋下的訊息不同」試探某帳號有沒有做過前一份。
  查不到號碼不算登入失敗（帳密是對的）。
- **發號放在所有檢查之後、appendRow 之前**：被擋下的送出不會用掉號碼；但 appendRow 本身失敗時號碼已發出，重新送出會拿回同一個號碼，不會跳號給同一個人。

## 簽名欄位：簽完記下那一段的雜湊，送出時比對（2026-12-14，Phase 32）

- **畫面上的鎖只是防呆**：簽完那一段的輸入框收起來，但前端是使用者自己的瀏覽器，改得掉。真正擋「關主簽完才改內容」
  的是後端：`saveFieldSignature`／`sendInvite` 當下把那一段答案算成雜湊記在 `_invites` 第 15 欄，
  `writeRecord_` 用送出的答案重算比對（`resolveFieldSignatures_`），不同就整筆擋下。不要拿掉這段比對、只靠前端鎖。
- **雜湊用的是前端原樣的值**：`submittedValues` 要在 writeRecord 迴圈改寫 `data.value`（留空換「不提供資料」等）**之前**取；
  兩邊都經 `signValueText_` 轉文字（5 與 "5"、null 與 "" 視同）。改了任何一邊的取值方式，已簽的程序單會全部對不上。
- **換裝置要載入線上暫存**：簽名時先把整份答案上雲（`saveDraftForInvite`），換裝置登入時載入暫存才拿得回簽名當下的內容；
  不載入就會在送出時被擋（訊息會說明）。線上暫存還原**不**略過鎖住的題目（那正是拿回簽名內容的方式）；
  匯入暫存檔則略過鎖住的題目（檔案可能是簽名前匯出的）。
- **簽名欄位模式不亂數出題**：簽名欄的位置決定它擔保哪幾題，打亂就沒有意義（O 欄被忽略，檢查器會提醒）。
- **本機簽的列 token 是字面 `本機簽名`**：不是 64-hex，所有用邀請碼查列的路徑（`inviteTokenValid_` 白名單）碰不到它。
- **受邀者（遠端關主）的唯讀畫面會攤出答案**：原本唯讀時輸入框整個收起來、看不到值，關主根本不知道自己簽什麼。
  `FormField` 的 `showValue`／`lockReason` 把答案以文字顯示；檔案欄只說「已附上檔案」。
