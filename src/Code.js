const _ = LodashGS.load();
const appProperties = PropertiesService.getScriptProperties();

function doGet(e) {
  // 電子紙看板饋送 ?feed=board：唯讀 JSON（ContentService），排在最前面、成立就直接 return，
  // 不碰下面的 HtmlService 流程。boardFeed_ 自己吞掉所有例外，這裡不會丟錯
  if(e !== undefined && e !== null && e.parameter !== undefined && e.parameter.feed === 'board') {
    return ContentService.createTextOutput(JSON.stringify(boardFeed_(e.parameter.token)))
      .setMimeType(ContentService.MimeType.JSON);
  }
  // 闖關進度饋送 ?feed=progress：同一個模式、另一把金鑰（progressFeedToken）
  if(e !== undefined && e !== null && e.parameter !== undefined && e.parameter.feed === 'progress') {
    return ContentService.createTextOutput(JSON.stringify(progressFeed_(e.parameter.token)))
      .setMimeType(ContentService.MimeType.JSON);
  }
  try {
    // 一定要用 createHtmlOutputFromFile（不走 template 引擎）：bundle 內含 <? 序列
    // （marked 的 regex），createTemplateFromFile().evaluate() 會把它當 scriptlet
    // 編譯直接 SyntaxError；注入一律走下面的字串 replace，不用 scriptlet
    let content = HtmlService.createHtmlOutputFromFile('index').getContent();
    // 簽名邀請連結 ?token=xxx：regex 白名單（64 字元 hex）+ JSON.stringify 雙保險防注入，
    // 不合法的 token 一律當作沒帶、不注入任何東西
    let inviteToken = e !== undefined && e.parameter !== undefined ? e.parameter.token : undefined;
    if(inviteTokenValid_(inviteToken)) {
      content = content.replace('<head>', '<head><script>window.__SM_INVITE_TOKEN__=' + JSON.stringify(inviteToken) + ';</script>');
    }
    // 問卷深連結 ?sheet=<referSSID>：同樣 regex 白名單 + JSON.stringify 雙保險，
    // doGet 只驗格式不查清單，存在性由前端載完列表後比對
    let sheetParam = e !== undefined && e.parameter !== undefined ? e.parameter.sheet : undefined;
    if(sheetParamValid_(sheetParam)) {
      content = content.replace('<head>', '<head><script>window.__SM_SHEET_REFER__=' + JSON.stringify(sheetParam) + ';</script>');
    }
    // loading 小遊戲的部署者預設（ScriptProperties loadingGameDefault=0）：注入固定字面值、
    // 不含任何外部輸入；前端只拿它當「使用者沒自己切過開關」時的預設
    if(loadingGameDefaultOff_()) {
      content = content.replace('<head>', '<head><script>window.__SM_LOADING_GAME_OFF__=true;</script>');
    }
    let htmlOutput = HtmlService.createHtmlOutput(content)
      .setTitle(appProperties.getProperty('systemTitle'));
    htmlOutput.addMetaTag('viewport', 'width=device-width, initial-scale=1');
    return htmlOutput;
  } catch (err) {
    console.error('doGet failed: ' + err.stack);
    throw err;
  }
}

// 主要 RPC 進入點統一包一層錯誤記錄（記錄到 Stackdriver 後重拋，前端 withFailureHandler 行為不變）
// ctx（選填）＝{ referSSID, token }：中斷時順手記進 `_errors`（見下方「錯誤紀錄」），讓管理者不必
// 進執行紀錄就看得到是哪份問卷、誰遇到的。沒給 ctx 的入口照記，只是那兩欄留空
function logged_(name, fn, ctx) {
  try {
    return fn();
  } catch (err) {
    console.error(name + ' failed: ' + (err.stack || err));
    logError_(ctx && ctx.referSSID ? ctx.referSSID : '', name, ERROR_KIND_CRASH,
      ctx ? tokenPkeyForLog_(ctx.token) : '', (err && (err.stack || err.message || err)).toString());
    throw err;
  }
}

// ===== JWT 登入權杖 =====
// 登入（readRecord）驗證通過後簽發 HS256 JWT，之後的特權 RPC 只帶 token，
// 不再重傳認證欄位值（學號/身分證等個資）。無狀態：不存 session，驗簽章 + exp 即可。
// claims：{ pkey: 主鍵值, refer: referSSID, iat, exp }（iat/exp 依 JWT 慣例為秒）
const JWT_TTL_MS = 60 * 60 * 1000; // 1 小時；前端倒數條以 iat/exp 計算剩餘比例

function base64UrlEncode_(data) {
  // GAS 的 WebSafe 編碼仍帶 = padding，JWT 慣例去掉
  return Utilities.base64EncodeWebSafe(data).replace(/=+$/, "");
}

function base64UrlDecodeToString_(str) {
  let padded = str + "=".repeat((4 - (str.length % 4)) % 4);
  return Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString();
}

function getJwtSecret_() {
  let secret = appProperties.getProperty('jwtSecret');
  if(secret === null || secret.toString().trim() === "") {
    // 首次使用自動生成 256-bit 隨機密鑰，零管理者設定
    secret = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
    appProperties.setProperty('jwtSecret', secret);
  }
  return secret;
}

function signJwt_(payload, secret) {
  let header = base64UrlEncode_(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  let body = base64UrlEncode_(JSON.stringify(payload));
  let signature = base64UrlEncode_(Utilities.computeHmacSha256Signature(header + "." + body, secret));
  return header + "." + body + "." + signature;
}

// 驗簽章 + exp；通過回傳 claims 物件，任何不合法情況一律回 false（不 throw）
function verifyJwt_(token, secret, nowMs) {
  try {
    if(typeof token !== "string") { return false; }
    let parts = token.split(".");
    if(parts.length !== 3) { return false; }
    let expected = base64UrlEncode_(Utilities.computeHmacSha256Signature(parts[0] + "." + parts[1], secret));
    if(expected !== parts[2]) { return false; }
    let claims = JSON.parse(base64UrlDecodeToString_(parts[1]));
    if(typeof claims.exp !== "number" || nowMs >= claims.exp * 1000) { return false; }
    return claims;
  } catch {
    return false;
  }
}

function issueToken_(referSSID, pkeyValue, nowMs) {
  return signJwt_({
    pkey: pkeyValue.toString(),
    refer: referSSID,
    iat: Math.floor(nowMs / 1000),
    exp: Math.floor((nowMs + JWT_TTL_MS) / 1000)
  }, getJwtSecret_());
}

// 受邀者 session JWT（遠端簽名邀請）：邀請 token 只當入場券用一次，之後 RPC 帶 session token。
// 多帶 signName/invite claims 讓後端不用信任前端傳來的格名；exp 受邀請效期與問卷 dueDate 封頂
function issueInviteSession_(invite, nowMs, dueDateMs) {
  let exp = Math.min(nowMs + JWT_TTL_MS, invite.expireAt, dueDateMs);
  return signJwt_({
    pkey: invite.primaryValue,
    refer: invite.referSSID,
    signName: invite.signName,
    invite: invite.token,
    iat: Math.floor(nowMs / 1000),
    exp: Math.floor(exp / 1000)
  }, getJwtSecret_());
}

// 特權 RPC 的統一驗證入口：驗 token 且綁定本問卷；通過回 claims、失敗回 false。
// 受邀者 session（帶 invite claim）一律拒絕——受邀者只能打受邀者專用 RPC，
// 不能拿 session token 冒充填寫者存暫存/送出問卷/發邀請
function authByToken_(referSSID, token) {
  let claims = verifyJwt_(token, getJwtSecret_(), (new Date()).getTime());
  if(claims === false) { return false; }
  if(claims.refer !== referSSID) { return false; }
  if(claims.invite !== undefined) { return false; }
  return claims;
}

// 由 claims 合成既有函數（getUserRow 等）吃的 auth 陣列（只需主鍵欄）
function authArrayFromClaims_(referSSID, claims) {
  let headers = getHeaders(referSSID);
  let pKey = _.filter(headers, (header) => {
    return /P/.test(header.type);
  });
  if(pKey.length === 0) { return null; }
  return [{ id: pKey[0].id, value: claims.pkey }];
}

// 點倒數條手動續約：token 必須仍有效（過期不能救），且重驗表單仍開放。
// 填寫者與受邀者共用；受邀者 session（帶 invite claim）續約前重讀邀請列，
// 被撤回/重發/已簽/過期即不能續，新 exp 同樣被邀請效期與 dueDate 封頂
function renewToken(referSSID, recordSSID, token) {
  return logged_('renewToken', () => {
    let claims = verifyJwt_(token, getJwtSecret_(), (new Date()).getTime());
    if(claims === false || claims.refer !== referSSID) { return { tokenExpired: true }; }
    let listSS = SpreadsheetApp.openById(appProperties.getProperty('listSheetID'));
    let listArr = listSS.getSheets()[0].getRange("A:O").getValues();
    let currentSheet = _.filter(listArr, (sheet) => {
      return sheet[1].toString().trim() === referSSID && sheet[2].toString().trim() === recordSSID;
    });
    if(currentSheet.length === 0) { return { renewed: false, message: "找不到這份表單，無法續約" }; }
    let now = (new Date()).getTime();
    let dueDate = parseInt(currentSheet[0][3].toString());
    if(now > dueDate) { return { renewed: false, message: "表單已過期，無法續約" }; }
    if(currentSheet[0][13].toString().trim() === "否") { return { renewed: false, message: "表單已關閉，無法續約" }; }
    if(claims.invite !== undefined) {
      if(!inviteTokenValid_(claims.invite)) { return { tokenExpired: true }; }
      let sheet = inviteSheet_();
      let invite = latestInviteForToken_(sheet, claims.invite);
      if(invite === null) { return { renewed: false, message: "邀請已被撤回或重發，無法延長" }; }
      if(inviteStatusFor_(invite, now) !== 'pending') { return { renewed: false, message: "邀請已失效，無法延長" }; }
      return { renewed: true, token: issueInviteSession_(invite, now, dueDate) };
    }
    return { renewed: true, token: issueToken_(referSSID, claims.pkey, now) };
  });
}

function getQList() {
  return logged_('getQList', () => getQList_());
}

// 問卷列表頁的重要公告（Markdown）：ScriptProperties 的 announcement 有設才回內容，
// 沒設回空字串，前端據此決定要不要顯示公告 el-alert（內容過 marked+DOMPurify 渲染）。
function getAnnouncement() {
  let msg = appProperties.getProperty('announcement');
  return msg === null ? "" : msg.toString().trim();
}

// 問卷結構表（refer，B 欄的試算表 ID）的 Drive 建立時間（ms）：前端生命週期時間軸
// 的起點。要的是 B 欄 refer（舊版曾誤用「固定ID」欄，該欄已於 2026-07-31 整欄刪除）。
// 建立時間永不變，CacheService 快取到期（上限 6 小時）重讀一次即可；
// 單表失敗回 0（前端時間軸退化隱藏），不能讓一張表壞掉拖垮整個 getQList
function sheetCreatedAt_(referSSID) {
  if(referSSID === "") { return 0; }
  let cacheKey = "createdAt_" + referSSID;
  try {
    let cache = CacheService.getScriptCache();
    let cached = cache.get(cacheKey);
    if(cached !== null) { return parseInt(cached); }
    let ms = DriveApp.getFileById(referSSID).getDateCreated().getTime();
    cache.put(cacheKey, String(ms), 21600);
    return ms;
  } catch (err) {
    console.error('sheetCreatedAt_ failed for ' + referSSID + ': ' + (err.stack || err));
    return 0;
  }
}

// 問卷列表讀到 P 欄「輸出PDF」（Phase 31）。舊表可能只有 15 欄（A~O）——對它直接
// getRange("A:P") 會丟「範圍超出工作表」讓整站掛掉，所以依實際欄數決定讀到哪；
// 15 欄的表讀出來 row[15] 是 undefined，一律經 pdfTemplateOf_ 取值。只用到 A~O 的讀取點不必改
// Phase 32 再加 Q 欄「簽名模式」：同樣依欄數決定，16 欄的表讀出來 row[16] 是 undefined，一律經 signModeOf_ 取值
function listValues_(listSheet) {
  let maxColumns = listSheet.getMaxColumns();
  return listSheet.getRange(maxColumns >= 17 ? "A:Q" : (maxColumns >= 16 ? "A:P" : "A:O")).getValues();
}

function getQList_() {
  let listSS = SpreadsheetApp.openById(appProperties.getProperty('listSheetID'));
  let listSheet = listSS.getSheets()[0];
  let listArr = listValues_(listSheet);
  let lists = [];
  if(listArr.length > 1) {
    for(let i=1; i<listArr.length; i++) {
      let row = listArr[i];
      if(row.length > 0) {
        if(row[0].toString() !== "") {
          if(row[11].toString() === "是") {
            lists.push({
              record: row[2].toString().trim(),
              name: row[0].toString().trim(),
              refer: row[1].toString().trim(),
              dueDate: parseInt(row[3].toString().trim()),
              viewDate: parseInt(row[4].toString().trim()),
              enableModify: row[5].toString().trim() === "否" ? false : true,
              signatures: row[6].toString() === "" ? [] : row[6].toString().trim().split(";"),
              comment: row[7].toString().trim(),
              loginTip: row[8].toString().trim(),
              submitTip: row[9].toString().trim(),
              loginfailTip: row[10].toString().trim(),
              email: row[12].toString().trim(),
              writeAllowed: row[13].toString().trim() === "是" ? true : false,
              randomQ: row[14].toString().trim() === "是" ? true : false,
              // P 欄有範本 ID＝這份問卷送出後產生 PDF（只給布林，範本 ID 不必傳到前端）
              pdfEnabled: pdfTemplateOf_(row) !== "",
              // Q 欄簽名模式（Phase 32）：傳統／寬鬆／嚴格；空白或看不懂的值一律當傳統
              signMode: signModeOf_(row)
            });
          }
        }
      }
    }
  }
  let outofDate = _.filter(lists, (item) => {
    return item.dueDate < (new Date()).getTime();
  });
  for(let i=0; i<outofDate.length; i++) {
    outofDate[i].signatures = [];
    outofDate[i].enableModify = false;
  }
  let visible = _.filter(lists, (item) => {
    return item.viewDate > (new Date()).getTime();
  });
  // 線上暫存功能開關：有設定 draftSheetID 才啟用
  let draftEnabled = draftEnabled_();
  for(let i=0; i<visible.length; i++) {
    visible[i].draftEnabled = draftEnabled;
    // 只對過濾後仍可見的表查 Drive 建立時間，減少 Drive 呼叫
    visible[i].createdAt = sheetCreatedAt_(visible[i].refer);
  }
  return visible;
}

// ===== 電子紙看板饋送（doGet ?feed=board&token=…） =====
// 給外部看板（Cloudflare Worker 每 15 分鐘拉一次）的唯讀 JSON：只列「現在還能填」的問卷。
// web app 匿名可打，所以三條線：
// 1. 共用權杖放 ScriptProperties boardFeedToken——沒設或不足 32 字元＝端點關閉。**不自動生成**
//    （比照不了 jwtSecret：自動生成＝端點在沒人知道的情況下被打開）
// 2. 權杖錯／沒帶／端點關閉回應一模一樣 {ok:false}，比對走定時比較
// 3. 輸出走白名單逐欄組新物件（boardFeedSheets_），getQList_ 物件裡的 record／refer／email
//    一個都不帶出去——日後 getQList_ 加欄位也不會跟著漏（tests/boardFeed.test.js 鎖鍵名）
const BOARD_FEED_MAX_SHEETS = 4; // 看板一份一個畫面輪播，再多一圈太久
const FEED_TOKEN_MIN_LENGTH = 32;

// 定時比較：長度不同也跑完整圈，不因第一個不同的字元提早結束
function constantTimeEquals_(given, expected) {
  let a = typeof given === 'string' ? given : "";
  let b = typeof expected === 'string' ? expected : "";
  let diff = a.length ^ b.length;
  let rounds = Math.max(a.length, b.length);
  for(let i=0; i<rounds; i++) {
    diff |= (i < a.length ? a.charCodeAt(i) : 0) ^ (i < b.length ? b.charCodeAt(i) : 0);
  }
  return diff === 0;
}

// expectedRaw＝ScriptProperties 讀出來的原值（未設是 null）。看板與進度兩支饋送共用比對邏輯、金鑰各自一把
function feedTokenOk_(token, expectedRaw) {
  let expected = expectedRaw === null || expectedRaw === undefined ? "" : expectedRaw.toString().trim();
  // 端點關閉時照樣跑一次比較（對空字串必不相等），三種失敗走同一條路
  let matched = constantTimeEquals_(token, expected);
  return expected.length >= FEED_TOKEN_MIN_LENGTH && matched;
}

function unixSeconds_(ms) {
  return ms > 0 && isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

// 看板的流程節點：定義要跟前端 src/utils/sheetFlow.js 的 buildFlowChips 一致（它是 ES module＋dayjs，
// GAS 這邊 import 不到，所以各寫一份、由 tests/boardFeed.test.js 逐一比對 label 序列鎖住——
// 改流程節點時兩邊一起改）。只處理進行中的問卷，所以沒有「檢視／查看結束」那一支。
// 時間一律 Unix 秒、只有頭尾帶，樣式資訊（tone／sub）不送
function boardFlowSteps_(sheet) {
  let steps = [
    { label: '開始', at: unixSeconds_(sheet.createdAt), done: true },
    { label: '填寫', at: 0, done: false }
  ];
  if(Array.isArray(sheet.signatures) && sheet.signatures.length > 0) {
    steps.push({ label: '簽名 ×' + sheet.signatures.length, at: 0, done: false });
  }
  steps.push({ label: '填寫結束', at: unixSeconds_(sheet.dueDate), done: false });
  return steps;
}

// 純函數（可 vitest）：getQList_() 的陣列 → 看板要的清單。
// 只留進行中（開放填寫且未截止）、最急的排前面、最多 BOARD_FEED_MAX_SHEETS 份
function boardFeedSheets_(lists, now) {
  let active = _.filter(lists, (item) => {
    return item.writeAllowed === true && item.dueDate > 0 && now < item.dueDate;
  });
  return _.sortBy(active, (item) => item.dueDate).slice(0, BOARD_FEED_MAX_SHEETS).map((item) => {
    return {
      title: String(item.name).trim(),
      loginTip: String(item.loginTip).trim(),
      startAt: unixSeconds_(item.createdAt),
      endAt: unixSeconds_(item.dueDate),
      steps: boardFlowSteps_(item)
    };
  });
}

function boardFeed_(token) {
  if(!feedTokenOk_(token, appProperties.getProperty('boardFeedToken'))) { return { ok: false }; }
  try {
    let now = (new Date()).getTime();
    return { ok: true, generatedAt: unixSeconds_(now), sheets: boardFeedSheets_(getQList_(), now) };
  } catch (err) {
    // 細節只進 Stackdriver，對外只給代碼（堆疊可能帶試算表 ID）
    console.error('boardFeed failed: ' + (err.stack || err));
    return { ok: false, error: 'internal' };
  }
}

// ===== 闖關進度饋送（doGet ?feed=progress&token=…） =====
// 給現場大螢幕的唯讀 JSON：進行中的簽名欄位問卷（Q 欄寬鬆／嚴格），誰（只用號碼表示）走到哪一關。
// 1. 金鑰是 ScriptProperties progressFeedToken，與看板的 boardFeedToken 分開——一把外流不影響另一支；
//    未設／太短＝端點關閉，不自動生成，錯誤回應同看板一律 {ok:false}
// 2. **畫面是公開的**：只送號碼、關卡名稱、狀態、時間。主鍵、姓名、信箱、試算表 ID、簽名檔 ID、答案都不送；
//    沒有號碼的人無法匿名表示，只給人數 unnumbered（tests/progressFeed.test.js 鎖鍵名與外洩）
// 3. 純讀取：分頁不存在就當沒資料，不建分頁
const PROGRESS_CACHE_KEY = 'progressFeed';
const PROGRESS_CACHE_SEC = 20; // 多台螢幕同時輪詢也只讀一次試算表；代價是畫面最多慢這麼久

// 純函數（可 vitest）：號碼＋簽名快照＋紀錄列 → 一份問卷的進度。
// inviteList 要照 append 順序（後列勝出）；recordRows 是紀錄表的 A:C
function progressSheet_(sheet, headers, ticketRows, inviteList, recordRows, now) {
  let gates = signColumnsOf_(headers);
  let gateIds = gates.map((column) => column.id);
  let ticketColumn = _.find(headers, isTicketColumn_);
  let source = ticketColumn === undefined ? null : ticketSourceRefer_(ticketColumn, sheet.refer);
  let tickets = new Map(); // 主鍵 → 號碼；同一人只認第一列，同 findTicket_
  if(source !== null) {
    for(let i=0; i<ticketRows.length; i++) {
      let pkey = pkeyFromCell_(ticketRows[i][2]);
      if(ticketRows[i][1].toString() !== source || tickets.has(pkey)) { continue; }
      tickets.set(pkey, {
        ticket: formatTicket_(ticketRows[i][4].toString(), parseInt(ticketRows[i][5].toString(), 10)),
        order: parseInt(ticketRows[i][0].toString(), 10)
      });
    }
  }
  let cells = new Map(); // 主鍵 → { 關卡ID: { latest, signedAt } }
  for(let i=0; i<inviteList.length; i++) {
    let inv = inviteList[i];
    if(inv.referSSID !== sheet.refer || gateIds.indexOf(inv.signName) === -1) { continue; }
    if(!cells.has(inv.primaryValue)) { cells.set(inv.primaryValue, {}); }
    let person = cells.get(inv.primaryValue);
    let cell = person[inv.signName] || { latest: null, signedAt: 0 };
    cell.latest = inv;
    // 送出後最後一列是 consumed、時間是送出時間，所以簽名時間要記 signed 那一列的
    if(inv.status === 'signed') { cell.signedAt = inv.updatedAt; }
    person[inv.signName] = cell;
  }
  let submitted = new Map(); // 主鍵 → 最後一次送出時間
  for(let i=0; i<recordRows.length; i++) {
    let at = parseInt(recordRows[i][0].toString(), 10);
    let pkey = pkeyFromCell_(recordRows[i][2]);
    if(pkey !== "" && at > 0) { submitted.set(pkey, at); }
  }
  let gateState = (cell) => {
    if(cell === undefined) { return { status: 'none', at: 0 }; }
    let status = inviteStatusFor_(cell.latest, now);
    // consumed＝已隨送出用掉的簽名，對進度來說是「過了」
    if(status === 'signed' || (status === 'consumed' && cell.latest.fileID !== "")) {
      return { status: 'done', at: unixSeconds_(cell.signedAt) };
    }
    if(status === 'pending') { return { status: 'waiting', at: unixSeconds_(cell.latest.createdAt) }; }
    return { status: 'none', at: 0 };
  };
  let people = Array.from(tickets.entries()).sort((a, b) => a[1].order - b[1].order).map((entry) => {
    let person = cells.get(entry[0]) || {};
    return {
      ticket: entry[1].ticket,
      ticketAt: unixSeconds_(entry[1].order),
      gates: gateIds.map((id) => gateState(person[id])),
      submittedAt: unixSeconds_(submitted.get(entry[0]) || 0)
    };
  });
  let active = new Set(Array.from(cells.keys()).concat(Array.from(submitted.keys())));
  return {
    title: sheet.name,
    endAt: unixSeconds_(sheet.dueDate),
    gates: gates.map((column) => column.name),
    people: people,
    unnumbered: Array.from(active).filter((pkey) => !tickets.has(pkey)).length
  };
}

function progressSheets_(now) {
  let lists = _.filter(getQList_(), (item) => {
    return isFieldSignMode_(item.signMode) && item.writeAllowed === true && now < item.dueDate;
  });
  if(lists.length === 0) { return []; }
  let inviteSheet = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID')).getSheetByName(INVITE_SHEET_NAME);
  let lastInvite = inviteSheet === null ? 0 : inviteSheet.getLastRow();
  let inviteList = lastInvite === 0 ? [] :
    inviteSheet.getRange(1, 1, lastInvite, INVITE_SHEET_COLS).getValues().map(parseInviteRow_);
  let tickets = ticketRows_();
  return lists.map((item) => {
    let recordSheet = SpreadsheetApp.openById(item.record).getSheets()[0];
    let lastRecord = recordSheet.getLastRow();
    let recordRows = lastRecord === 0 ? [] : recordSheet.getRange(1, 1, lastRecord, 3).getValues();
    return progressSheet_(item, getHeaders(item.refer), tickets, inviteList, recordRows, now);
  });
}

// 手動開關：ScriptProperties progressFeedEnabled 填 1 才開，未設或其他值＝關
function progressFeedEnabled_() {
  return (appProperties.getProperty('progressFeedEnabled') || '').toString().trim() === '1';
}

function progressFeed_(token) {
  if(!feedTokenOk_(token, appProperties.getProperty('progressFeedToken'))) { return { ok: false }; }
  // 排在快取之前，關掉立刻生效；金鑰對的人才看得到「關閉中」，dashboard 才分得出是關了還是金鑰錯
  if(!progressFeedEnabled_()) { return { ok: false, error: 'disabled' }; }
  try {
    if(!draftEnabled_()) { return { ok: false, error: 'draftDisabled' }; }
    let cache = CacheService.getScriptCache();
    let cached = cache.get(PROGRESS_CACHE_KEY);
    if(cached !== null) { return JSON.parse(decodeDraftPayload_(cached)); }
    let now = (new Date()).getTime();
    let result = { ok: true, generatedAt: unixSeconds_(now), sheets: progressSheets_(now) };
    try {
      // 壓縮後再存：CacheService 單筆上限 100KB，人多時 JSON 會超過
      cache.put(PROGRESS_CACHE_KEY, encodeDraftPayload_(JSON.stringify(result)), PROGRESS_CACHE_SEC);
    } catch (err) {
      console.error('progressFeed cache failed: ' + (err.stack || err)); // 存不進去只是下次重讀
    }
    return result;
  } catch (err) {
    console.error('progressFeed failed: ' + (err.stack || err));
    return { ok: false, error: 'internal' };
  }
}

// ===== 線上暫存 =====
// 暫存試算表：ScriptProperties 的 draftSheetID 指定，全部問卷共用單一 _draft 分頁（Phase 19：
// referSSID 是資料欄不是分頁名——比照 _invites 的單表模型，不再一份問卷開一個亂數名分頁）。
// 純 append 快照日誌（Phase 17）：每次暫存 appendRow 一筆快照，永不 setValues/clearContent/deleteRow；
// 「當前草稿」＝(主鍵, referSSID) 複合鍵最新一列（append 保序，後列勝出＝舊版 superseded 自動失效，
// 無刪除/消耗概念）。分頁結構：第 1 列人類可讀表頭 DRAFT_HEADER（凍結、對 reader 惰性——A/C 欄是
// 字面字串，永不等於真實主鍵/referSSID）；資料列 A 主鍵、B 更新時間(ms)、C referSSID、
// D 欄之後為 payload（gz:base64 單格化，超長才切塊，單一儲存格上限 50000 字元）。
// ===== 暫存內容端到端加密（Phase 20）：per-(問卷×用戶) HMAC 派生金鑰 =====
// 無字典、確定性派生：每次登入當場重算，不存任何對照表＝沒有字典可被偷。
// secret 與 jwtSecret 分離——輪替 jwtSecret 不會弄丟所有暫存；
// 輪替/遺失 draftEncSecret ＝ 所有既有暫存（含使用者裝置上的）解不開，視同「暫存全部歸零」
function getDraftEncSecret_() {
  let secret = appProperties.getProperty('draftEncSecret');
  if(secret === null || secret.toString().trim() === "") {
    // 首次使用自動生成 256-bit 隨機密鑰，零管理者設定（比照 getJwtSecret_）
    secret = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
    appProperties.setProperty('draftEncSecret', secret);
  }
  return secret;
}

// 派生鍵 = base64url(HMAC-SHA256(secret, JSON.stringify([purpose, referSSID, pkeyValue])))。
// JSON.stringify 複合鍵防串接碰撞（比照 inviteCellKey_）；purpose 做 key separation：
// 'id'＝假名（可落地當定位鍵：_draft A 欄、localStorage key）、'enc'＝加密金鑰（只回前端
// 記憶體、絕不落地）、'log'＝登入稽核假名（Phase 21 用，本 Phase 先佔位）。
// 鎖與鑰匙分離：同一把既當落地 key 名又當加密鑰，等於鑰匙貼在鎖上
function deriveDraftKey_(purpose, referSSID, pkeyValue) {
  return base64UrlEncode_(Utilities.computeHmacSha256Signature(
    JSON.stringify([purpose, referSSID, pkeyValue.toString()]), getDraftEncSecret_()
  ));
}

const DRAFT_SHEET_NAME = '_draft';
const DRAFT_CHUNK_SIZE = 45000;
const DRAFT_HEADER = ['primaryKey 主鍵假名(HMAC)', 'updatedAt 存檔(ms)', 'referSSID 問卷表ID', 'payload 草稿(smd1:前端加密密文，超長切塊)'];

// 把 payload 字串切成單一儲存格放得下的塊（空字串回傳空陣列）
function chunkPayload_(payloadStr) {
  let chunks = [];
  for(let i=0; i<payloadStr.length; i+=DRAFT_CHUNK_SIZE) {
    chunks.push(payloadStr.substring(i, i + DRAFT_CHUNK_SIZE));
  }
  return chunks;
}

// payload 單格化：'smd1:' 是前端已加密＋壓縮好的密文 blob（Phase 20），原樣通過——
// 後端解不開也壓不動（密文無冗餘），零解密需求。'gz:' 是後端 gzip+base64 的自描述版本記號
// （Phase 20 後正常路徑不再產生，留作防呆）：JSON 壓縮通常 3~6 倍、base64 回胖 4/3，
// 淨縮 2~4 倍——一般草稿穩進單格；50000 字/格是 Sheets 硬限制，仍超長由 chunkPayload_ 切塊。
function encodeDraftPayload_(str) {
  if(str.slice(0, 5) === 'smd1:') { return str; }
  return 'gz:' + Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(str)).getBytes());
}

// 反解：'smd1:' 密文原樣回傳（前端解）；'gz:' 前綴 → base64Decode → ungzip；
// 無前綴原樣回傳（不做舊格式相容，僅防呆）
// newBlob 第二參數 'application/x-gzip' 不可省：經 base64 往返重建的 blob content type 會遺失，
// 真機 Utilities.ungzip 對 null content type 會丟「Blob object must have non-null content type」
function decodeDraftPayload_(str) {
  if(str.slice(0, 5) === 'smd1:') { return str; }
  if(str.slice(0, 3) === 'gz:') {
    return Utilities.ungzip(
      Utilities.newBlob(Utilities.base64Decode(str.slice(3)), 'application/x-gzip')
    ).getDataAsString();
  }
  return str;
}

// 解析一筆草稿列 → {key, updatedAt, referSSID, payload=D 起串接（含變長 chunk）}；純函數，不碰 GAS 全域
function parseDraftRow_(row) {
  let payload = "";
  for(let i=3; i<row.length; i++) {
    payload += row[i].toString();
  }
  return {
    key: row[0].toString(),
    updatedAt: parseInt(row[1].toString(), 10),
    referSSID: row[2].toString(),
    payload: payload,
  };
}

// (主鍵, referSSID) 複合鍵取最新一列的索引（後列勝出＝舊版 superseded），無則 -1；
// 回索引而非列＝配合兩段式讀取（先讀 A:C 定位、再單讀該列全寬）。表頭列 A/C 欄為字面字串、
// 永不等於真實主鍵/referSSID，天然不匹配、不需特判。純函數可 vitest
function latestDraftRowIndexForKey_(rows, referSSID, key) {
  let found = -1;
  for(let i=0; i<rows.length; i++) {
    if(rows[i][0].toString() === key && rows[i][2].toString() === referSSID) { found = i; }
  }
  return found;
}

// 草稿分頁壓縮（Phase 18 離線重建用）：每 (主鍵, referSSID) 複合鍵留最新一列（後列勝出，
// superseded 舊版只進備份），跳過表頭列與無主鍵的空列；變長 chunk 列以 '' 補齊成矩形
// （parseDraftRow_ 容忍尾端空格）。純函數不碰 GAS 全域，可 vitest
function compactDraftRows_(rows) {
  let byKey = {};
  let order = [];
  for(let i=0; i<rows.length; i++) {
    if(i === 0 && rows[0][0].toString() === DRAFT_HEADER[0]) { continue; } // 跳過表頭列
    if(rows[i][0].toString() === "") { continue; }
    let key = JSON.stringify([rows[i][0].toString(), rows[i][2].toString()]); // 複合鍵，比照 inviteCellKey_
    if(!(key in byKey)) { order.push(key); }
    byKey[key] = rows[i];
  }
  let width = 0;
  order.forEach((key) => { width = Math.max(width, byKey[key].length); });
  return order.map((key) => {
    let row = byKey[key].slice();
    while(row.length < width) { row.push(""); }
    return row;
  });
}

function draftEnabled_() {
  let draftID = appProperties.getProperty('draftSheetID');
  return draftID !== null && draftID.toString().trim() !== "";
}

// 主鍵落地的 📝 資料標記（2026-09-17）：試算表會把 appendRow 寫進去的純數字字串自動轉成數字，
// 學校代碼 011310 落地變 11310，之後拿名冊的 011310 去比永遠對不上（填答率 0、查不到上次紀錄、
// 找不到邀請列）——把欄格式設成純文字也擋不住。比照答案欄的 📝，主鍵寫進任何試算表
// （紀錄表 C 欄、_invites D 欄、_logins C 欄、_email F 欄）一律過 pkeyCell_，
// 讀回比對一律過 pkeyFromCell_。只剝開頭一個標記，沒有標記的舊列照樣比得上。
// 已經掉 0 的舊列救不回來（不知道原本有幾個 0），要人工改回
const PKEY_MARKER = "📝";

// 空主鍵（警報信沒有關聯主鍵、登入嘗試認不出帳號）照舊落空格，不寫一個孤零零的 📝
function pkeyCell_(pkey) {
  if(pkey === null || pkey === undefined || pkey.toString() === "") { return ""; }
  return PKEY_MARKER + pkey.toString();
}

function pkeyFromCell_(cell) {
  if(cell === null || cell === undefined) { return ""; }
  let text = cell.toString();
  return text.indexOf(PKEY_MARKER) === 0 ? text.slice(PKEY_MARKER.length) : text;
}

function draftKey_(referSSID, auth) {
  let headers = getHeaders(referSSID);
  let pKey = _.filter(headers, (header) => {
    return /P/.test(header.type);
  });
  if(pKey.length === 0) { return null; }
  if(/G/.test(pKey[0].format)) {
    let account = Session.getActiveUser().getEmail();
    return account === "" ? null : account;
  }
  let uKey = _.filter(auth, (aObj) => {
    return aObj.id === pKey[0].id;
  });
  if(uKey.length > 0) {
    let value = uKey[0].value.toString().trim();
    return value === "" ? null : value;
  }
  return null;
}

// _draft 分頁（找不到就建：表頭＋凍結首列，比照 inviteSheet_）。建分頁權只在寫入路徑
// （saveDraft）——讀取路徑一律 getSheetByName 自己判 null，不從這裡走，
// 避免 loadDraft 探一下就落地空分頁的副作用（Phase 19 前的空分頁元兇）
function draftSheet_() {
  let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
  let sheet = draftSS.getSheetByName(DRAFT_SHEET_NAME);
  if(sheet === null) {
    sheet = draftSS.insertSheet(DRAFT_SHEET_NAME);
    sheet.appendRow(DRAFT_HEADER);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function saveDraft(referSSID, token, payload) {
  return logged_('saveDraft', () => {
    if(!draftEnabled_()) { return { success: false, message: "線上暫存未啟用" }; }
    // token 是安全邊界：web app 為匿名存取，沒有有效 token 就不能存任何人的暫存
    let claims = authByToken_(referSSID, token);
    if(claims === false) { return { success: false, tokenExpired: true, message: "登入已逾時，請重新驗證身分" }; }
    // A 欄落 id 假名（後端自算，不信前端）：暫存表全面去識別化，連「誰有草稿」都看不到明文
    let key = deriveDraftKey_('id', referSSID, claims.pkey);
    let chunks = chunkPayload_(encodeDraftPayload_(payload.toString()));
    let updatedAt = (new Date()).getTime();
    let lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      let sheet = draftSheet_();
      // 純 append 快照日誌：永不 setValues/clearContent/deleteRow；舊版因非最新列自動失效（superseded）
      sheet.appendRow([key, updatedAt, referSSID].concat(chunks));
      return { success: true, updatedAt: updatedAt };
    } finally {
      lock.releaseLock();
    }
  });
}

function loadDraft(referSSID, token) {
  return logged_('loadDraft', () => {
    if(!draftEnabled_()) { return null; }
    // token 是安全邊界：web app 為匿名存取，沒有有效 token 就不能撈任何人的暫存
    let claims = authByToken_(referSSID, token);
    if(claims === false) { return { tokenExpired: true }; }
    // 以 id 假名定位（與 saveDraft 同一把派生鍵）；回傳的 payload 是 smd1: 密文，前端解
    return draftPayloadByKey_(referSSID, deriveDraftKey_('id', referSSID, claims.pkey));
  });
}

// 以 id 假名撈暫存 payload（loadDraft 與受邀者 inviteeLogin 共用；呼叫端負責身分驗證與假名派生）。
// 讀取路徑不建分頁（getSheetByName 判 null）；兩段式讀取：先只讀 A:C 三欄以 (主鍵, referSSID)
// 複合鍵定位最新一列，命中才單讀該列全寬——單表混所有問卷的草稿，不把所有 payload 大格搬進記憶體。
// 純 append 保證列永不位移，兩段讀之間就算有人 append 也不影響已定位的列索引
function draftPayloadByKey_(referSSID, key) {
  let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
  let sheet = draftSS.getSheetByName(DRAFT_SHEET_NAME);
  if(sheet === null) { return null; }
  let lastRow = sheet.getLastRow();
  if(lastRow < 1) { return null; }
  let keyRows = sheet.getRange(1, 1, lastRow, 3).getValues();
  let idx = latestDraftRowIndexForKey_(keyRows, referSSID, key);
  if(idx === -1) { return null; }
  let row = sheet.getRange(idx + 1, 1, 1, sheet.getLastColumn()).getValues()[0];
  let parsed = parseDraftRow_(row);
  if(parsed.payload === "") { return null; }
  return { updatedAt: parsed.updatedAt, payload: decodeDraftPayload_(parsed.payload) };
}

// ===== 遠端多方簽名邀請 =====
// 填寫者對任一簽名格發 email 邀請，受邀者以 token 進入 read-only 問卷、只簽自己那格。
// token 與各格狀態存 draftSheetID 暫存試算表的 _invites 分頁（功能與線上暫存綁定）。
// 純 append 快照模型（Phase 16）：每個動作 append 一筆完整 14 欄快照，永不 setValues/deleteRow。
// 「當前狀態」＝每格（key=referSSID+主鍵值+簽名格名稱）最新一列；重發/換 email = append 新 token 快照
// （舊 token 因非最新列自動失效＝superseded）；撤回/消耗 = append revoked/consumed 終態快照；未邀請 = 無列。
// 失效（expired/superseded/終態）一律讀取端判定（latestInvites_/inviteStatusFor_）。
// 分頁欄位（A-N）：token, referSSID, recordSSID, primaryValue, signName, email,
// expireAt(ms), status(pending/signed/revoked/consumed), fileID, createdAt(ms), updatedAt(ms),
// otpHash, otpExpireAt(ms), otpAttempts —— L-N 三欄是 email OTP 二段驗證的暫時狀態，
// 舊的 11 欄列（A-K）讀到空值一律視為「無有效 OTP」，不做資料搬遷
// 第 1 列放人類可讀表頭（見 INVITE_HEADER）並凍結，方便人工檢視；此列對所有 reader 惰性——
// col A/B/D 是字面字串（'token …'/'referSSID …'/'primaryValue …'），永不等於真實邀請碼/
// referSSID/主鍵值，一律被既有 key 過濾掉，故加表頭不必改任何掃描邏輯。
const INVITE_SHEET_NAME = '_invites';
// _invites 表頭（14 欄，欄序對齊 inviteRowOf_）；首欄字串同時當「已有表頭」marker
const INVITE_HEADER = [
  'token 邀請碼', 'referSSID 問卷表ID', 'recordSSID 紀錄表ID', 'primaryValue 填寫者主鍵',
  'signName 簽名格', 'email 受邀信箱', 'expireAt 到期(ms)', 'status 狀態', 'fileID 簽名檔ID',
  'createdAt 建立(ms)', 'updatedAt 更新(ms)', 'otpHash 驗證碼雜湊', 'otpExpireAt 驗證碼到期(ms)',
  'otpAttempts 錯誤次數', 'segmentHash 簽名時內容雜湊'
];
// Phase 32 在尾端加第 15 欄（簽名欄位這一段答案的雜湊）；舊的 14 欄列讀出來第 15 格是空的，照樣認得
const INVITE_SHEET_COLS = 15;
// 邀請信有效期預設 7 天（分鐘為單位，10080）；管理者可用 ScriptProperties 的
// inviteTtlMinutes（分鐘）覆寫，未設或非正整數即退回此預設
const INVITE_TTL_DEFAULT_MINUTES = 7 * 24 * 60;
const INVITE_MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;
// email OTP：受邀者貼邀請碼後，系統即時寄 6 位數一次性驗證碼到邀請列登記信箱，
// 證明「現在持有該信箱」——裸邀請碼外流（瀏覽器歷史/截圖/轉寄）撿到的人收不到 OTP 就進不來
const INVITE_OTP_TTL_MS = 10 * 60 * 1000;
const INVITE_OTP_COOLDOWN_MS = 60 * 1000;
const INVITE_OTP_MAX_ATTEMPTS = 5;

// 64 字元 hex 白名單：doGet 注入與所有 token 查詢的第一道閘門
function inviteTokenValid_(token) {
  return typeof token === "string" && /^[a-f0-9]{64}$/.test(token);
}

// Drive 檔案 ID 格式白名單：?sheet= 深連結的 doGet 注入閘門（實際約 44 字元，範圍放寬）
function sheetParamValid_(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(id);
}

// loading 小遊戲部署者預設：只有 loadingGameDefault 設成 0（容忍前後空白）才關，
// 未設、1 或其他值一律維持開（沿用舊行為，既有部署不必動）
function loadingGameDefaultOff_() {
  let value = appProperties.getProperty('loadingGameDefault');
  return value !== null && value.toString().trim() === "0";
}

function newInviteToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "").toLowerCase();
}

// 6 位數字 OTP 白名單：inviteeLogin 第二參數的第一道閘門
function inviteOtpValid_(otp) {
  return typeof otp === "string" && /^\d{6}$/.test(otp);
}

// 取 uuid 前 12 位 hex 轉十進位再取 6 位（16^12 對 10^6 的模數偏差可忽略），不足補零
function newInviteOtp_() {
  let n = parseInt(Utilities.getUuid().replace(/-/g, "").slice(0, 12), 16) % 1000000;
  return String(n).padStart(6, "0");
}

// 列上只存 hash 不存明碼：SHA-256(otp + 邀請碼)，邀請碼當 salt——
// 拿到 _invites 分頁讀取權的人也無法直接讀出可用的 OTP
function inviteOtpHash_(otp, inviteToken) {
  return Utilities.base64Encode(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, otp + inviteToken)
  );
}

// 邀請信有效期（毫秒）：讀 ScriptProperties 的 inviteTtlMinutes（分鐘，管理者自訂），
// 未設或非正整數退回預設（INVITE_TTL_DEFAULT_MINUTES）。全系統時間一律 ms（見 CLAUDE.md）
function inviteTtlMs_() {
  let minutes = parseInt((appProperties.getProperty('inviteTtlMinutes') || '').toString().trim(), 10);
  if(isNaN(minutes) || minutes <= 0) { minutes = INVITE_TTL_DEFAULT_MINUTES; }
  return minutes * 60 * 1000;
}

// 邀請效期：min(發出後 ttlMs, 問卷 dueDate)——不讓邀請活過問卷截止
function inviteExpireAt_(nowMs, dueDateMs, ttlMs) {
  return Math.min(nowMs + ttlMs, dueDateMs);
}

// 邀請物件 ⇄ 分頁列（14 欄）互轉；OTP 三欄缺漏時以「無有效 OTP」補齊（舊 11 欄列向下相容）
function inviteRowOf_(invite) {
  return [
    invite.token,
    invite.referSSID,
    invite.recordSSID,
    pkeyCell_(invite.primaryValue),
    invite.signName,
    invite.email,
    invite.expireAt,
    invite.status,
    invite.fileID,
    invite.createdAt,
    invite.updatedAt,
    invite.otpHash === undefined ? "" : invite.otpHash,
    invite.otpExpireAt === undefined ? 0 : invite.otpExpireAt,
    invite.otpAttempts === undefined ? 0 : invite.otpAttempts,
    invite.segmentHash === undefined ? "" : invite.segmentHash
  ];
}

function parseInviteRow_(row) {
  let otpExpireAt = row[12] === undefined || row[12].toString() === "" ? 0 : parseInt(row[12].toString());
  let otpAttempts = row[13] === undefined || row[13].toString() === "" ? 0 : parseInt(row[13].toString());
  return {
    token: row[0].toString(),
    referSSID: row[1].toString(),
    recordSSID: row[2].toString(),
    primaryValue: pkeyFromCell_(row[3]),
    signName: row[4].toString(),
    email: row[5].toString(),
    expireAt: parseInt(row[6].toString()),
    status: row[7].toString(),
    fileID: row[8].toString(),
    createdAt: parseInt(row[9].toString()),
    updatedAt: parseInt(row[10].toString()),
    otpHash: row[11] === undefined ? "" : row[11].toString(),
    otpExpireAt: otpExpireAt,
    otpAttempts: otpAttempts,
    segmentHash: row[14] === undefined || row[14] === null ? "" : row[14].toString()
  };
}

// 讀取時衍生狀態：無列=none；revoked/consumed 是 append 快照的落地終態（純 append 模型，
// 撤回/消耗不刪列改 append 終態列，見 Phase 16）；signed 永遠算 signed（簽完不因時間失效）；
// 其餘看 expireAt 推導 expired（不落地）
function inviteStatusFor_(invite, nowMs) {
  if(invite === null || invite === undefined) { return 'none'; }
  if(invite.status === 'revoked' || invite.status === 'consumed') { return invite.status; }
  if(invite.status === 'signed') { return 'signed'; }
  if(nowMs >= invite.expireAt) { return 'expired'; }
  return 'pending';
}

// 狀態機矩陣：send=發/重發/換email（signed 需 force：作廢舊簽名重發，由 RPC 層二段確認）、
// revoke=撤回（signed 需 force，由 RPC 層另行裁決）、sign=受邀者送出簽名（過期即不可簽）。
// revoked/consumed 為終態：可重新發邀請（send=true），但不能再撤回/簽名
function inviteTransition_(currentStatus, action) {
  let allowed = {
    send:   { none: true,  pending: true, expired: true,  signed: false, revoked: true,  consumed: true },
    revoke: { none: false, pending: true, expired: true,  signed: false, revoked: false, consumed: false },
    sign:   { none: false, pending: true, expired: false, signed: false, revoked: false, consumed: false }
  };
  if(!(action in allowed)) { return false; }
  return allowed[action][currentStatus] === true;
}

// writeRecord 的簽名來源裁決（race 防線核心，純函數供單測）：
// 每個必要簽名格 → invite 列 signed 用列上 fileID（優先於本地）、pending/expired 整筆擋下、
// 無列 → 用前端傳來的本地簽名 blob、都沒有 → missing
function resolveSignatureSources_(requiredNames, localSignatures, inviteRows, nowMs) {
  let results = [];
  for(let i=0; i<requiredNames.length; i++) {
    let name = requiredNames[i];
    let invite = _.find(inviteRows, (row) => {
      return row.signName === name;
    });
    let status = inviteStatusFor_(invite, nowMs);
    if(status === 'signed') {
      results.push({ name: name, source: 'invite', fileID: invite.fileID });
    } else if(status === 'pending' || status === 'expired') {
      results.push({ name: name, source: 'pending' });
    } else {
      let local = _.find(localSignatures, (sign) => {
        return sign.name === name;
      });
      if(local !== undefined && local.blob !== undefined && local.blob !== "") {
        results.push({ name: name, source: 'local', blob: local.blob });
      } else {
        results.push({ name: name, source: 'missing' });
      }
    }
  }
  return results;
}

function inviteSheet_() {
  let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
  let sheet = draftSS.getSheetByName(INVITE_SHEET_NAME);
  if(sheet === null) {
    // 新表：直接帶人類可讀表頭 + 凍結首列（無既有資料，零風險）。
    // 既有的舊表（資料從第 1 列開始、無表頭）不在此自動補，改由手動 initInviteHeader() 一次性處理
    sheet = draftSS.insertSheet(INVITE_SHEET_NAME);
    sheet.appendRow(INVITE_HEADER);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// 第 1 列是否已是表頭（marker = 首欄字面字串，真實邀請碼為 64-hex 永不相等）
function inviteHeaderPresent_(sheet) {
  if(sheet.getLastRow() < 1) { return false; }
  return sheet.getRange(1, 1, 1, 1).getValues()[0][0].toString() === INVITE_HEADER[0];
}

// 一次性維護：替既有 _invites 補上人類可讀表頭（新表由 inviteSheet_ 建立時已自帶）。
// 從 Apps Script 編輯器手動執行一次即可，**請在系統無人使用時跑**——既有資料從第 1 列開始，
// 補表頭需 insertRowBefore(1) 把資料整列下移（不刪、不覆寫任何資料），若同時有人寫入，位移會
// 導致寫錯列，故用 ScriptLock 保護並要求離峰手動執行。冪等：已有表頭則不動。
function initInviteHeader() {
  let lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    let sheet = inviteSheet_();
    if(inviteHeaderPresent_(sheet)) { return '已有表頭，未變更'; }
    if(sheet.getLastRow() === 0) {
      sheet.appendRow(INVITE_HEADER);
    } else {
      sheet.insertRowBefore(1);
      sheet.getRange(1, 1, 1, INVITE_HEADER.length).setValues([INVITE_HEADER]);
    }
    sheet.setFrozenRows(1);
    return '已補上表頭';
  } finally {
    lock.releaseLock();
  }
}

// ===== 純 append 快照模型（Phase 16）=====
// _invites 是 append-only 日誌：發/重發/寄OTP/OTP錯誤累加/簽名/撤回/消耗，每個動作都 append 一筆
// 完整 14 欄快照，**永不 setValues、永不 deleteRow**。「當前狀態」＝每格（referSSID|主鍵值|簽名格）
// 最新一列（append 保序，後列覆蓋同格前列）；失效（expired/superseded/終態）一律讀取端判定。

// 每格識別鍵：JSON 陣列編碼，分隔無歧義（避免欄位值內含分隔字元誤合併）；僅記憶體分組用，不落地
function inviteCellKey_(referSSID, primaryValue, signName) {
  return JSON.stringify([referSSID, primaryValue, signName]);
}

// 掃全表回「每格最新快照」的 parse 後物件清單。跳過第 1 列表頭（若有）；後出現的列覆蓋同格先前的列
function latestInvites_(sheet) {
  let lastRow = sheet.getLastRow();
  if(lastRow === 0) { return []; }
  let rows = sheet.getRange(1, 1, lastRow, INVITE_SHEET_COLS).getValues();
  let byCell = {};
  for(let i=0; i<rows.length; i++) {
    if(i === 0 && rows[0][0].toString() === INVITE_HEADER[0]) { continue; } // 跳過表頭列
    let invite = parseInviteRow_(rows[i]);
    byCell[inviteCellKey_(invite.referSSID, invite.primaryValue, invite.signName)] = invite;
  }
  return Object.keys(byCell).map((k) => byCell[k]);
}

// 某格最新快照（無則 null）
function latestInviteForCell_(sheet, referSSID, primaryValue, signName) {
  let key = inviteCellKey_(referSSID, primaryValue, signName);
  let all = latestInvites_(sheet);
  for(let i=0; i<all.length; i++) {
    if(inviteCellKey_(all[i].referSSID, all[i].primaryValue, all[i].signName) === key) {
      return all[i];
    }
  }
  return null;
}

// 以邀請碼找「該格最新快照」；若此 token 只出現在被同格更新列取代的舊快照（重發後的舊碼）→
// 它不會是任何一格的最新列 → 回 null（superseded 失效，correctness 關鍵）
function latestInviteForToken_(sheet, token) {
  let all = latestInvites_(sheet);
  for(let i=0; i<all.length; i++) {
    if(all[i].token === token) { return all[i]; }
  }
  return null;
}

// 某填寫者在某問卷的「每格最新快照」（純 append 模型：取每格最新列，非全部歷史列）
function invitesForUser_(referSSID, primaryValue) {
  let sheet = inviteSheet_();
  return latestInvites_(sheet).filter((inv) => {
    return inv.referSSID === referSSID && inv.primaryValue === primaryValue;
  });
}

// ===== 暫存試算表定期重建（Phase 18）=====
// Phase 16/17 純 append 化後的「量大離線壓縮」具體化：建新暫存試算表（草稿分頁留每主鍵最新列、
// _invites 留每格最新快照、認不得的分頁原樣複製），舊表改名搬進備份資料夾（不可變備份、
// 稽核軌跡零丟失、不線上刪列），最後翻 ScriptProperties 的 draftSheetID 原子換手——
// draftSheet_/inviteSheet_ 每次呼叫都即時 getProperty 再 openById，換手後所有 RPC 自動吃新表。
// 必須放本檔（web app 專案）、不可放 tools/：LockService/ScriptProperties 都是 per-project，
// tools/ 是問卷列表 container-bound 專案，拿的鎖擋不住本專案的寫入、也讀不到 draftSheetID。
// 觸發：管理者在 Apps Script 編輯器手動掛時間觸發器指向 rebuildDraftSpreadsheet
// （程式不自建 trigger），亦可手動執行；**建議離峰**——重建全程持 ScriptLock，期間寫入
// 等鎖 10 秒逾時會拋錯（前端顯示可重試錯誤）。失敗殘局皆無害、可重跑：翻 property 前掛＝
// 新表成孤兒檔、舊表照常；翻後搬移前掛＝系統已在新表、舊表原地待人工搬。

// _invites 壓縮（Phase 18 離線重建用）：每格（referSSID+主鍵值+簽名格）留最新一列**原樣快照**——
// 零語意判讀：終態（revoked/consumed）、過期、attempts 滿的列只要是該格最新列就照抄保留，
// 不趁機丟，完整歷史在備份檔。跳過表頭列。純函數不碰 GAS 全域，可 vitest
function compactInviteRows_(rows) {
  let byCell = {};
  let order = [];
  for(let i=0; i<rows.length; i++) {
    if(i === 0 && rows[0][0].toString() === INVITE_HEADER[0]) { continue; } // 跳過表頭列
    let key = inviteCellKey_(rows[i][1].toString(), pkeyFromCell_(rows[i][3]), rows[i][4].toString());
    if(!(key in byCell)) { order.push(key); }
    byCell[key] = rows[i];
  }
  return order.map((key) => byCell[key]);
}

// 門檻：ScriptProperties 的 draftRebuildMinRows（正整數），全表資料列數低於門檻就跳過重建
// （避免低流量期每次觸發都堆一個幾乎沒縮的備份檔）；未設或非正整數＝0＝永遠重建
function draftRebuildMinRows_() {
  let n = parseInt((appProperties.getProperty('draftRebuildMinRows') || '').toString().trim(), 10);
  return (isNaN(n) || n <= 0) ? 0 : n;
}

// _file 登記列保留期（Phase 24）：問卷截止日過後再留 fileLogRetentionDays 天才在離線重建時清掉，
// 涵蓋管理者小幅回調截止日的情況。未設或非正整數退回預設 7 天；回傳毫秒（比照 inviteTtlMs_）
const FILE_LOG_RETENTION_DEFAULT_DAYS = 7;
function fileLogRetentionMs_() {
  let n = parseInt((appProperties.getProperty('fileLogRetentionDays') || '').toString().trim(), 10);
  let days = (isNaN(n) || n <= 0) ? FILE_LOG_RETENTION_DEFAULT_DAYS : n;
  return days * 86400000;
}

// 純函數（Phase 24，可 vitest）：把母表 A:O 的列組成 {referSSID: 截止日D欄原值} 對照表——
// B 欄（index 1）referSSID → D 欄（index 3）截止日。空 referSSID 略過；後列勝出（同一 refer 取最後一筆）。
// D 欄不在此 parseInt（NaN 保留的 fail-safe 留給 compactFileRows_ 判，讓兩條 fail-safe 都可測）
function deadlineMapFromListRows_(listRows) {
  let map = {};
  for(let i=0; i<listRows.length; i++) {
    let refer = listRows[i][1] === undefined || listRows[i][1] === null ? '' : listRows[i][1].toString().trim();
    if(refer === '') { continue; }
    map[refer] = listRows[i][3];
  }
  return map;
}

// 純函數（Phase 24，比照 compactInviteRows_，可 vitest）：_file 登記列離線清理。
// 跳過表頭列（首格 === FILE_HEADER[0]）；每列取 B 欄 referSSID 查 deadlineByRefer——
// 查無 → 保留；截止日 parseInt 得 NaN → 保留（fail-safe：認不得就不動）；
// nowMs > 截止日 + retentionMs → 丟棄（問卷早已截止、writeRecord 對過期問卷整筆擋下，登記列永不再被查到），
// 否則原樣保留（快照忠實，不改欄位）。守禁刪列鐵律：只在離線重建時做，不線上刪列
function compactFileRows_(rows, deadlineByRefer, nowMs, retentionMs) {
  let out = [];
  for(let i=0; i<rows.length; i++) {
    if(i === 0 && rows[0][0].toString() === FILE_HEADER[0]) { continue; } // 跳過表頭列
    let refer = rows[i][1].toString();
    if(!(refer in deadlineByRefer)) { out.push(rows[i]); continue; } // referSSID 查無 → 保留
    let dueMs = parseInt(deadlineByRefer[refer]);
    if(isNaN(dueMs)) { out.push(rows[i]); continue; } // 截止日 NaN → 保留
    if(nowMs > dueMs + retentionMs) { continue; } // 已截止且逾保留期 → 丟棄
    out.push(rows[i]);
  }
  return out;
}

// 手動維運進入點：GAS 編輯器執行函數不顯示 return 值，故在此把結果 console.log 進執行紀錄，
// 讓管理者手動跑時看得到走了哪條路徑（門檻跳過、未設 folder、重建完成…）。實體邏輯在 _ 版
function rebuildDraftSpreadsheet() {
  let result = rebuildDraftSpreadsheet_();
  console.log(result);
  return result;
}

function rebuildDraftSpreadsheet_() {
  let lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // 前置檢查：任一不過直接 return，不動任何東西（fail-safe：沒有備份目的地就不重建）
    if(!draftEnabled_()) { return '線上暫存未啟用，未重建'; }
    let folderID = (appProperties.getProperty('draftBackupFolderID') || '').toString().trim();
    if(folderID === '') { return '未設定 draftBackupFolderID（備份資料夾），未重建'; }
    let backupFolder;
    try {
      backupFolder = DriveApp.getFolderById(folderID);
      backupFolder.getName(); // 確認真的開得起來（無效 ID 可能到第一次操作才拋錯）
    } catch(err) {
      return 'draftBackupFolderID 開啟失敗（' + err + '），未重建';
    }
    let oldSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
    let sheets = oldSS.getSheets();
    // 門檻檢查（getLastRow 便宜，不必讀全表）：資料列數＝各分頁列數扣表頭列
    let minRows = draftRebuildMinRows_();
    if(minRows > 0) {
      let totalDataRows = 0;
      sheets.forEach((sheet) => {
        let lastRow = sheet.getLastRow();
        if(lastRow === 0) { return; }
        let first = sheet.getRange(1, 1, 1, 1).getValues()[0][0].toString();
        totalDataRows += lastRow - ((first === DRAFT_HEADER[0] || first === INVITE_HEADER[0] ||
          first === FILE_HEADER[0] || first === LOGIN_HEADER[0] || first === EMAIL_HEADER[0] ||
          first === ERROR_HEADER[0]) ? 1 : 0);
      });
      if(totalDataRows < minRows) {
        return '未達門檻（資料 ' + totalDataRows + ' 列 < draftRebuildMinRows ' + minRows + '），未重建';
      }
    }
    // 建新表：未上線檔案，bulk setValues 合法——「一律 append」保護的是線上表（Phase 16 已明文
    // 允許離線重建整張表）。預設空白分頁先改暫名避免與來源分頁同名相撞，最後刪掉
    // （空佔位分頁、非資料列，不違反禁刪列）
    let now = (new Date()).getTime();
    let newSS = SpreadsheetApp.create(oldSS.getName());
    let placeholder = newSS.getSheets()[0];
    placeholder.setName('__rebuild_' + now);
    let expected = [];
    let summary = [];
    // Phase 24：_file 清理需要每個 referSSID 的問卷截止日。母表 A:O 只讀一次（B 欄 referSSID → D 欄截止日）；
    // 讀不到（未設 listSheetID／開啟失敗）就給空對照表 → compactFileRows_ 一律「查無保留」，fail-safe 不誤刪
    let deadlineByRefer = {};
    try {
      let listID = (appProperties.getProperty('listSheetID') || '').toString().trim();
      if(listID !== '') {
        let listRows = SpreadsheetApp.openById(listID).getSheets()[0].getRange("A:O").getValues();
        deadlineByRefer = deadlineMapFromListRows_(listRows);
      }
    } catch(err) {
      console.error('rebuildDraftSpreadsheet_ 讀母表截止日失敗（_file 清理將全數保留）：' + (err.stack || err));
      deadlineByRefer = {};
    }
    let fileRetentionMs = fileLogRetentionMs_();
    sheets.forEach((sheet) => {
      let name = sheet.getName();
      let lastRow = sheet.getLastRow();
      let lastCol = sheet.getLastColumn();
      let values = (lastRow > 0 && lastCol > 0) ? sheet.getRange(1, 1, lastRow, lastCol).getValues() : [];
      let frozen = false;
      let outRows;
      // 按分頁名分派（Phase 19）：只認 _invites 與 _draft 兩個固定名，其餘一律原樣複製——
      // 不做首格嗅探（Phase 19 前的舊 3 欄草稿分頁首格字串相同，嗅探會被新欄位邏輯誤壓）
      if(name === INVITE_SHEET_NAME) {
        outRows = [INVITE_HEADER].concat(compactInviteRows_(values));
        frozen = true;
      } else if(name === DRAFT_SHEET_NAME) {
        outRows = [DRAFT_HEADER].concat(compactDraftRows_(values));
        frozen = true;
      } else if(name === FILE_SHEET_NAME) {
        // Phase 24：_file 從「認不得原樣複製」獨立出來——已截止＋逾保留期問卷的登記列在此清掉，
        // 其餘照抄（快照忠實）。清理鍵是「問卷截止」而非列新舊/時間（見 plan.md Phase 24）
        outRows = [FILE_HEADER].concat(compactFileRows_(values, deadlineByRefer, now, fileRetentionMs));
        frozen = true;
      } else {
        outRows = values; // 認不得的分頁原樣整份複製（fail-safe，不解讀未知格式）
      }
      let newSheet = newSS.insertSheet(name);
      if(outRows.length > 0) {
        // 表頭與變長資料列補 '' 對齊成矩形（setValues 需要等寬）
        let width = 0;
        outRows.forEach((row) => { width = Math.max(width, row.length); });
        let rect = outRows.map((row) => {
          let padded = row.slice();
          while(padded.length < width) { padded.push(""); }
          return padded;
        });
        newSheet.getRange(1, 1, rect.length, width).setValues(rect);
      }
      if(frozen) { newSheet.setFrozenRows(1); }
      expected.push({ name: name, rows: outRows.length });
      summary.push(name + ' ' + values.length + '→' + outRows.length + ' 列');
    });
    newSS.deleteSheet(placeholder);
    SpreadsheetApp.flush();
    // sanity check：重新開啟新表逐分頁比對列數，不合就不翻 property（新表留存供人工檢查）
    let verifySS = SpreadsheetApp.openById(newSS.getId());
    for(let i=0; i<expected.length; i++) {
      let verifySheet = verifySS.getSheetByName(expected[i].name);
      if(verifySheet === null || verifySheet.getLastRow() !== expected[i].rows) {
        return 'sanity check 失敗（分頁 ' + expected[i].name + '）：draftSheetID 未變更，新表 ' +
          newSS.getId() + ' 留存供人工檢查';
      }
    }
    // 原子換手生效點：翻 property 後所有 RPC 自動吃新表（寫入點皆鎖內 open，等本鎖釋放後進新表）
    let oldID = oldSS.getId();
    appProperties.setProperty('draftSheetID', newSS.getId());
    // 新表搬到舊表原父資料夾（Drive 整潔）；舊表改名帶時間戳搬進備份資料夾
    // （moveTo 不改 file ID，換手前已 open 的無鎖 reader 照讀）
    let oldFile = DriveApp.getFileById(oldID);
    let newFile = DriveApp.getFileById(newSS.getId());
    let parents = oldFile.getParents();
    if(parents.hasNext()) { newFile.moveTo(parents.next()); }
    oldFile.setName(oldFile.getName() + '｜備份 ' +
      Utilities.formatDate(new Date(now), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') +
      '（' + now + '）');
    oldFile.moveTo(backupFolder);
    return '重建完成：' + sheets.length + ' 個分頁（' + summary.join('、') + '）；新表 ' +
      newSS.getId() + '；舊表已改名搬入備份資料夾';
  } finally {
    lock.releaseLock();
  }
}

// 清單分頁裡（referSSID, recordSSID）對應的那一列（依欄數讀到 O／P／Q，見 listValues_）；找不到回 null
function listRowFor_(referSSID, recordSSID) {
  let listSS = SpreadsheetApp.openById(appProperties.getProperty('listSheetID'));
  let listArr = listValues_(listSS.getSheets()[0]);
  let rows = _.filter(listArr, (sheet) => {
    return sheet[1].toString().trim() === referSSID && sheet[2].toString().trim() === recordSSID;
  });
  return rows.length > 0 ? rows[0] : null;
}

// 受邀者的 read-only 問卷內容：已送出的紀錄（savedContent）。填寫者最新線上暫存自 Phase 20
// 起是 smd1: 密文、後端解不開——疊草稿移到受邀者前端（inviteeLogin 另回密文 blob＋enc key）。
// primaryValue 一律來自伺服器端查出的邀請列，不信前端
function buildReadonlyHeaders_(referSSID, primaryValue) {
  let headers = getHeaders(referSSID);
  let pKey = _.filter(headers, (header) => {
    return /P/.test(header.type);
  });
  let userRows = pKey.length > 0 ? getUserRow(referSSID, [{ id: pKey[0].id, value: primaryValue }]) : [];
  for(let i=0; i<headers.length; i++) {
    let column = headers[i];
    if(userRows.length > 0 && /F|C|G/.test(column.type)) {
      column.savedContent = userRows[0][column.pos].toString();
      column.value = column.savedContent;
    }
    column.pos = undefined;
  }
  return headers;
}

// 發邀請＝重發＝換 Email 同一支：對（本人, 簽名格）append 新 token 快照（舊 token 因非該格最新列自動失效）。
// signed 的格預設拒絕（回最新狀態讓前端二段確認），force=true 才作廢舊簽名檔重發——
// 簽名必須出自受邀者本人，「簽得不滿意」的救濟是請對方重簽，不是填寫者本機代簽
// Phase 32 簽名欄位模式：signName＝簽名欄（C-W）的欄位 ID，segmentValues＝填寫者此刻的答案 [{id, value}]，
// 伺服器只取這一關那一段算雜湊記在邀請列上（受邀者看到的線上暫存就是這一刻存的），送出時比對；
// 嚴格模式另外檢查上一關已經簽好。傳統模式 segmentValues 不用
function sendInvite(referSSID, recordSSID, token, signName, email, force, segmentValues) {
  return logged_('sendInvite', () => {
    if(!draftEnabled_()) { return { success: false, message: "線上暫存未啟用，無法使用簽名邀請" }; }
    let claims = authByToken_(referSSID, token);
    if(claims === false) { return { success: false, tokenExpired: true, message: "登入已逾時，請重新驗證身分" }; }
    let listRow = listRowFor_(referSSID, recordSSID);
    if(listRow === null) { return { success: false, message: "找不到這份表單" }; }
    let now = (new Date()).getTime();
    let dueDate = parseInt(listRow[3].toString());
    if(now > dueDate) { return { success: false, message: "表單已過期，無法發出邀請" }; }
    if(listRow[13].toString().trim() === "否") { return { success: false, message: "表單已關閉，無法發出邀請" }; }
    let signMode = signModeOf_(listRow);
    let signLabel = signName;
    let segmentHash = "";
    let headers = null;
    if(isFieldSignMode_(signMode)) {
      headers = getHeaders(referSSID);
      let signColumn = _.find(signColumnsOf_(headers), (column) => column.id === signName);
      if(signColumn === undefined) { return { success: false, message: "這份表單沒有這個簽名欄" }; }
      signLabel = signColumn.name;
      segmentHash = signSegmentHash_(signSegmentIds_(headers, signName), signValueMapOf_(segmentValues));
    } else {
      let signNames = listRow[6].toString().trim() === "" ? [] : listRow[6].toString().trim().split(";");
      if(!_.includes(signNames, signName)) { return { success: false, message: "這份表單沒有「" + signName + "」這個簽名格" }; }
    }
    if(!/^\w+((-\w+)|(\.\w+))*@[A-Za-z0-9]+((\.|-)[A-Za-z0-9]+)*\.[A-Za-z]+$/.test(email)) {
      return { success: false, message: "Email 格式錯誤" };
    }
    if(MailApp.getRemainingDailyQuota() <= 0) {
      return { success: false, message: "今日系統 Email 配額已用完，請明天再發邀請" };
    }
    let inviteToken = newInviteToken_();
    let expireAt = inviteExpireAt_(now, dueDate, inviteTtlMs_());
    let lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      let sheet = inviteSheet_();
      if(headers !== null) {
        let userInvites = latestInvites_(sheet).filter((inv) => {
          return inv.referSSID === referSSID && inv.primaryValue === claims.pkey;
        });
        let gateError = fieldSignGateError_(signMode, signColumnsOf_(headers), userInvites, signName, now);
        if(gateError !== "") { return { success: false, message: gateError }; }
      }
      let existing = latestInviteForCell_(sheet, referSSID, claims.pkey, signName);
      let createdAt = now;
      if(existing !== null) {
        let existingStatus = inviteStatusFor_(existing, now);
        if(existingStatus === 'signed') {
          if(force !== true) {
            return {
              success: false,
              status: 'signed',
              invite: {
                signName: existing.signName,
                email: existing.email,
                expireAt: existing.expireAt,
                status: 'signed',
                image: signatureDataUrl_(existing.fileID)
              },
              message: "這一格已經完成簽名！重發邀請會作廢對方目前的簽名。"
            };
          }
          if(existing.fileID !== "") {
            DriveApp.getFileById(existing.fileID).setTrashed(true);
          }
        } else if(!inviteTransition_(existingStatus, 'send')) {
          return { success: false, message: "這一格目前的狀態不能發邀請" };
        }
        createdAt = existing.createdAt;
      }
      let invite = {
        token: inviteToken,
        referSSID: referSSID,
        recordSSID: recordSSID,
        primaryValue: claims.pkey,
        signName: signName,
        email: email,
        expireAt: expireAt,
        status: 'pending',
        fileID: '',
        createdAt: createdAt,
        updatedAt: now,
        // OTP 三欄是「新邀請」這筆新事實的初始空值（新 token 還沒寄過 OTP，hash 也綁不上舊 token）；
        // 不是清空舊資料——舊快照原樣留在表上，只是因非最新列而失效（superseded）
        otpHash: '',
        otpExpireAt: 0,
        otpAttempts: 0,
        segmentHash: segmentHash
      };
      sheet.appendRow(inviteRowOf_(invite)); // 純 append：一律新增快照，永不覆寫舊列
    } finally {
      lock.releaseLock();
    }
    // 寄邀請信（在鎖外，寄信慢）：純文字邀請碼 + 到期時間；網站網址只在管理者設了 siteUrl 才放。
    // 不自動改用 getScriptURL()——script.google.com 是釣魚重災區，outlook.com 等會無聲丟棄整封信，
    // 要不要放、放哪個網址由管理者決定。只放網站首頁，不帶 ?token=（邀請碼仍要自己貼）
    let siteUrl = siteUrl_();
    let siteGuide = siteUrl !== ""
      ? "請開啟表單網站：\n" + siteUrl + "\n\n進入網站後選擇「我有簽名邀請碼」，貼上這組邀請碼：\n"
      : "為了郵件安全，本信不附網址。請向邀請您的填寫者索取表單網站網址，\n" +
        "開啟網站後選擇「我有簽名邀請碼」，貼上這組邀請碼：\n";
    let formTitle = listRow[0].toString().trim();
    let replyEmail = listRow[12].toString().trim();
    let systemTitle = appProperties.getProperty('systemTitle');
    let inviteSubject = systemTitle + "簽名邀請：" + formTitle;
    sendLoggedEmail_(
      { referSSID: referSSID, type: 'invite', subject: inviteSubject, recipient: email, pkey: claims.pkey },
      [email, replyEmail, inviteSubject,
        "您好：\n" + maskString(claims.pkey) + " 邀請您在表單「" + formTitle + "」中簽署「" + signLabel + "」欄位。\n\n" +
        siteGuide + inviteToken + "\n\n" +
        "貼上邀請碼後，系統會再寄一組 6 位數的一次性驗證碼到這個信箱，\n" +
        "輸入驗證碼即可檢視問卷並簽名。\n\n" +
        "本邀請有效期限至：" + (new Date(expireAt)).toLocaleString() + "\n" +
        "您只能檢視問卷內容並簽署自己的欄位；如對填答內容有異議，請直接聯絡填寫者。\n" +
        "任何問題，請回信至：" + replyEmail]);
    return { success: true, invite: { signName: signName, email: email, expireAt: expireAt, status: 'pending' } };
  });
}

// 撤回授權：預設 force=false 永不信前端認知——伺服器見 signed 不刪、回最新狀態
// 讓前端刷新卡片並二段確認；force=true 才連剛簽好的一起撤（簽名檔進垃圾桶）
function revokeInvite(referSSID, recordSSID, token, signName, force) {
  return logged_('revokeInvite', () => {
    if(!draftEnabled_()) { return { success: false, message: "線上暫存未啟用" }; }
    let claims = authByToken_(referSSID, token);
    if(claims === false) { return { success: false, tokenExpired: true, message: "登入已逾時，請重新驗證身分" }; }
    let now = (new Date()).getTime();
    let lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      let sheet = inviteSheet_();
      let invite = latestInviteForCell_(sheet, referSSID, claims.pkey, signName);
      if(invite === null) { return { success: true, status: 'none' }; }
      let status = inviteStatusFor_(invite, now);
      if(status === 'signed' && force !== true) {
        return {
          success: false,
          status: 'signed',
          invite: {
            signName: invite.signName,
            email: invite.email,
            expireAt: invite.expireAt,
            status: 'signed',
            image: signatureDataUrl_(invite.fileID)
          },
          message: "這一格剛完成簽名！確定要撤銷已簽好的簽名、改在這個裝置重簽嗎？"
        };
      }
      if(status === 'revoked' || status === 'consumed') {
        return { success: true, status: 'none' }; // 已是終態，無需再 append
      }
      if(status === 'signed' && invite.fileID !== "") {
        DriveApp.getFileById(invite.fileID).setTrashed(true);
      }
      // 純 append：不刪列、也不清空任何欄位——append 一筆「原狀態忠實快照 + status=revoked」，
      // fileID/email/OTP 全保留供稽核（fileID 指向的簽名檔雖已 trash，但終態列沒有 reader 會去讀它）
      invite.status = 'revoked';
      invite.updatedAt = now;
      sheet.appendRow(inviteRowOf_(invite));
      return { success: true, status: 'none' };
    } finally {
      lock.releaseLock();
    }
  });
}

// 填寫者查各簽名格邀請狀態；signed 的格附內嵌簽名圖
function listInvites(referSSID, recordSSID, token) {
  return logged_('listInvites', () => {
    if(!draftEnabled_()) { return { invites: [] }; }
    let claims = authByToken_(referSSID, token);
    if(claims === false) { return { tokenExpired: true }; }
    let now = (new Date()).getTime();
    let rows = invitesForUser_(referSSID, claims.pkey);
    let invites = [];
    for(let i=0; i<rows.length; i++) {
      let status = inviteStatusFor_(rows[i], now);
      // revoked/consumed 是終態快照，對填寫者等同「未邀請」，不列出（與舊 deleteRow 行為一致）
      if(status === 'revoked' || status === 'consumed') { continue; }
      let item = {
        signName: rows[i].signName,
        email: rows[i].email,
        expireAt: rows[i].expireAt,
        status: status,
        // 簽名欄位模式（Phase 32）可以在本機簽：前端據此顯示「在這台裝置簽的」還是「由誰遠端簽的」
        source: rows[i].token === LOCAL_SIGN_TOKEN ? 'local' : 'invite'
      };
      if(status === 'signed' && rows[i].fileID !== "") {
        item.image = signatureDataUrl_(rows[i].fileID);
      }
      invites.push(item);
    }
    return { invites: invites };
  });
}

// requestInviteOtp 與 inviteeLogin 的共用前段：邀請碼格式白名單 → 查列 →
// 表單未過期未關閉 → 邀請未過期（signed 放行：受邀者可回來查看自己的簽名）。
// 任何不合法情況回 null（呼叫端一律回 false 不透露原因）
function resolveActiveInvite_(token) {
  if(!inviteTokenValid_(token)) { return null; }
  let sheet = inviteSheet_();
  let invite = latestInviteForToken_(sheet, token);
  if(invite === null) { return null; } // 找不到，或已被重發取代（superseded）
  let listRow = listRowFor_(invite.referSSID, invite.recordSSID);
  if(listRow === null) { return null; }
  let now = (new Date()).getTime();
  let dueDate = parseInt(listRow[3].toString());
  if(now > dueDate) { return null; }
  if(listRow[13].toString().trim() === "否") { return null; }
  let status = inviteStatusFor_(invite, now);
  if(status === 'expired' || status === 'revoked' || status === 'consumed') { return null; }
  return { invite: invite, listRow: listRow, dueDate: dueDate, now: now, status: status };
}

// 受邀者登入第一步：驗邀請碼並即時寄 6 位數一次性驗證碼（OTP）到邀請列登記的信箱。
// RPC 不收 email 參數（絕不信前端）；列上只存 hash。邀請碼不合法一律回 false 不透露原因
function requestInviteOtp(inviteToken) {
  return logged_('requestInviteOtp', () => {
    if(!draftEnabled_()) { return false; }
    let resolved = resolveActiveInvite_(inviteToken);
    if(resolved === null) { return false; }
    // 節流：上一組 OTP 寄出（= otpExpireAt - TTL）後 60 秒內不重寄，擋 reload 濫發
    let sentAt = resolved.invite.otpExpireAt - INVITE_OTP_TTL_MS;
    if(resolved.invite.otpExpireAt !== 0 && resolved.now < sentAt + INVITE_OTP_COOLDOWN_MS) {
      return {
        success: false,
        cooldownSeconds: Math.ceil((sentAt + INVITE_OTP_COOLDOWN_MS - resolved.now) / 1000),
        maskedEmail: maskEmail_(resolved.invite.email)
      };
    }
    if(MailApp.getRemainingDailyQuota() <= 0) {
      return { success: false, message: "今日系統 Email 額度已用盡，請稍後再試或聯絡填寫者" };
    }
    let otp = newInviteOtp_();
    let lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      let sheet = inviteSheet_();
      let invite = latestInviteForToken_(sheet, inviteToken);
      if(invite === null) { return false; } // 剛被填寫者撤回/重發（superseded）
      invite.otpHash = inviteOtpHash_(otp, inviteToken);
      invite.otpExpireAt = resolved.now + INVITE_OTP_TTL_MS;
      invite.otpAttempts = 0;
      invite.updatedAt = resolved.now;
      sheet.appendRow(inviteRowOf_(invite)); // 純 append：新增帶 OTP 的快照
    } finally {
      lock.releaseLock();
    }
    // 寄 OTP 信（鎖外，寄信慢）：純文字、刻意無任何網址（釣魚過濾會無聲丟信）
    let formTitle = resolved.listRow[0].toString().trim();
    let replyEmail = resolved.listRow[12].toString().trim();
    let systemTitle = appProperties.getProperty('systemTitle');
    let otpSubject = systemTitle + "一次性驗證碼";
    // 不記 OTP 碼本身（enum type 已足供稽核）；pkey 記邀請所屬填寫者主鍵
    sendLoggedEmail_(
      { referSSID: resolved.invite.referSSID, type: 'otp', subject: otpSubject,
        recipient: resolved.invite.email, pkey: resolved.invite.primaryValue },
      [resolved.invite.email, replyEmail, otpSubject,
        "您好：您正在使用簽名邀請碼進入表單「" + formTitle + "」。\n\n" +
        "您的一次性驗證碼（10 分鐘內有效）：\n" + otp + "\n\n" +
        "請回到網站輸入這組 6 位數驗證碼，即可檢視問卷並簽名。\n" +
        "若非您本人操作，請忽略本信。\n" +
        "任何問題，請回信至：" + replyEmail]);
    return { success: true, maskedEmail: maskEmail_(resolved.invite.email) };
  });
}

// 受邀者登入第二步：邀請碼 + email OTP 雙因子通過才回問卷內容並簽發 session JWT，
// 之後受邀者的 RPC 只帶 session token。OTP 通過前不回傳任何問卷內容（挑戰與回傳同一支 RPC）。
// 邀請碼不合法一律回 false 不透露原因；OTP 錯誤回 { otpFailed }——requestInviteOtp 成功
// 已揭露邀請碼有效，這裡區分不增加洩漏。比對/計次/作廢都在 ScriptLock 內，防並發暴力嘗試
function inviteeLogin(token, otp) {
  return logged_('inviteeLogin', () => {
    if(!draftEnabled_()) { return false; }
    let resolved = resolveActiveInvite_(token);
    if(resolved === null) { return false; }
    let otpError = { otpFailed: true, message: "驗證碼錯誤或已逾時，請重新輸入或按重寄" };
    if(!inviteOtpValid_(otp)) { return otpError; }
    let invite;
    let lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      let sheet = inviteSheet_();
      invite = latestInviteForToken_(sheet, token);
      if(invite === null) { return false; } // 剛被填寫者撤回/重發（superseded）
      if(invite.otpHash === "" || resolved.now >= invite.otpExpireAt ||
         invite.otpAttempts >= INVITE_OTP_MAX_ATTEMPTS) {
        return otpError;
      }
      if(inviteOtpHash_(otp, token) !== invite.otpHash) {
        // 純 append：只記「又錯一次」這個事實，其餘欄位原樣保留。
        // 連錯滿 INVITE_OTP_MAX_ATTEMPTS 的「作廢」不落地——上方 otpAttempts >= MAX 的
        // 讀取端判斷就是作廢本身（append 模型：失效一律由程式判讀，不寫空值）
        invite.otpAttempts = invite.otpAttempts + 1;
        invite.updatedAt = resolved.now;
        sheet.appendRow(inviteRowOf_(invite));
        return otpError;
      }
      // 比對成功：單次使用＝「這組 OTP 的效期在被使用那一刻終止」——append 一筆
      // otpExpireAt 記為使用當下的事實快照（hash/attempts 原樣保留供稽核），
      // 重放同一組 OTP 走上方既有的 now >= otpExpireAt 判斷自然被拒，不清空任何欄位
      invite.otpExpireAt = resolved.now;
      invite.updatedAt = resolved.now;
      sheet.appendRow(inviteRowOf_(invite));
    } finally {
      lock.releaseLock();
    }
    let status = inviteStatusFor_(invite, resolved.now);
    let readonlyHeaders = buildReadonlyHeaders_(invite.referSSID, invite.primaryValue);
    // 簽名欄位模式（Phase 32）的邀請格名是欄位 ID：畫面上改顯示欄位名稱，並帶出給關主看的說明
    let signColumn = _.find(readonlyHeaders, (column) => isSignColumn_(column) && column.id === invite.signName);
    let result = {
      sheetName: resolved.listRow[0].toString().trim(),
      comment: resolved.listRow[7].toString().trim(),
      refer: invite.referSSID,
      record: invite.recordSSID,
      dueDate: resolved.dueDate,
      signName: signColumn === undefined ? invite.signName : signColumn.name,
      signHint: signColumn === undefined ? "" : signColumn.content,
      expireAt: invite.expireAt,
      // 邀請發出時間：受邀者畫面生命週期時間軸的起點（重發沿用原值，起點不跳動）
      inviteCreatedAt: invite.createdAt,
      maskedPkey: maskString(invite.primaryValue),
      alreadySigned: status === 'signed',
      headers: readonlyHeaders,
      sessionToken: issueInviteSession_(invite, resolved.now, resolved.dueDate)
    };
    // 填寫者最新草稿（Phase 20：smd1 密文後端解不開，疊草稿移到受邀者前端）：
    // 密文 blob＋後端重算的填寫者 enc key 一起回。安全邊界不變——受邀者本來就被授權
    // 看填寫內容（他要簽的就是這份），這把 key 也只能解這一份問卷×這一人的暫存
    let draft = draftPayloadByKey_(invite.referSSID,
      deriveDraftKey_('id', invite.referSSID, invite.primaryValue));
    if(draft !== null) {
      result.draftBlob = draft.payload;
      result.draftEncKey = deriveDraftKey_('enc', invite.referSSID, invite.primaryValue);
    }
    if(status === 'signed' && invite.fileID !== "") {
      result.myImage = signatureDataUrl_(invite.fileID);
    }
    return result;
  });
}

// 受邀者送出簽名：收 session JWT（不收裸邀請 token），Lock 內以 claims 裡的邀請 token
// 重查列——填寫者剛撤回/重發時列會不在或 token 不符，這裡是 race 的最後防線
function submitInviteSignature(sessionToken, blobDataURL) {
  return logged_('submitInviteSignature', () => {
    if(!draftEnabled_()) { return { success: false, message: "線上暫存未啟用" }; }
    let now = (new Date()).getTime();
    let claims = verifyJwt_(sessionToken, getJwtSecret_(), now);
    if(claims === false || typeof claims.invite !== "string") {
      return { success: false, tokenExpired: true, message: "登入已逾時，請重新貼上邀請信中的驗證碼進入" };
    }
    if(typeof blobDataURL !== "string" || !/^data:image\/png;base64,/.test(blobDataURL)) {
      return { success: false, message: "簽名格式錯誤，請清除後重簽" };
    }
    let bytes;
    try {
      bytes = Utilities.base64Decode(blobDataURL.split(",")[1]);
    } catch {
      return { success: false, message: "簽名格式錯誤，請清除後重簽" };
    }
    if(bytes.length > INVITE_MAX_SIGNATURE_BYTES) {
      return { success: false, message: "簽名圖片過大，請清除後重簽" };
    }
    let lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      let sheet = inviteSheet_();
      let invite = latestInviteForToken_(sheet, claims.invite);
      if(invite === null) {
        return { success: false, revoked: true, message: "這份邀請已被填寫者撤回或重發，你的簽名沒有送出；請聯絡填寫者重新邀請" };
      }
      let listRow = listRowFor_(invite.referSSID, invite.recordSSID);
      if(listRow === null) { return { success: false, message: "找不到這份表單" }; }
      let dueDate = parseInt(listRow[3].toString());
      if(now > dueDate || listRow[13].toString().trim() === "否") {
        return { success: false, message: "表單已關閉或過期，無法送出簽名" };
      }
      let status = inviteStatusFor_(invite, now);
      if(!inviteTransition_(status, 'sign')) {
        return {
          success: false,
          message: status === 'signed' ? "這一格已經完成簽名了" : "邀請已過期，請聯絡填寫者重新邀請"
        };
      }
      let folder = DriveApp.getFolderById(appProperties.getProperty('universalStorageID'));
      let blob = Utilities.newBlob(bytes, 'image/png', invite.signName);
      let writtenFile = folder.createFile(blob);
      writtenFile.setName("[" + writtenFile.getId() + "]" + listRow[0].toString().trim() + invite.primaryValue + "的" + invite.signName + "簽名");
      invite.status = 'signed';
      invite.fileID = writtenFile.getId();
      invite.updatedAt = now;
      sheet.appendRow(inviteRowOf_(invite)); // 純 append：signed 快照
      return { success: true };
    } finally {
      lock.releaseLock();
    }
  });
}

function getGoogleID() {
  return Session.getActiveUser().getEmail();
}

// 簽名圖轉 data URI 供前端 <img> 內嵌（Drive 的 getUrl 是檢視器頁面，無法直接內嵌）。
// 私有函數：fileID 一律由伺服器端查出（紀錄列或 _invites 列），絕不做成收 fileID 的 RPC，
// 否則會變成任意 Drive 檔案讀取漏洞
function signatureDataUrl_(fileID) {
  let blob = DriveApp.getFileById(fileID).getBlob();
  return 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
}

// 登入時讀 Drive 一律走這支：檔案（被刪、沒權限、Drive 偶發失敗）跟登入是兩回事，
// 讀不到只少顯示一個連結／一張圖，不可以讓人登不進來（見 plan/issue.md）
function readDriveForLogin_(label, fallback, reader) {
  try {
    return reader();
  } catch (err) {
    console.error('readRecord ' + label + ' failed: ' + (err.stack || err));
    return fallback;
  }
}

// ===== 登入防枚舉（Phase 21）：CacheService 即時防線 ＋ _logins 稽核日誌 =====
// 主登入 authRecord 純比對名冊、web app 匿名 → 對低熵認證欄位可窮舉撞庫。GAS 拿不到 client IP，
// 故只做「不會誤傷」的防護：per-帳號縱向鎖定（連錯冷卻）＋per-refer 橫向偵測（過閾值通知管理者、
// 人來斷），全域自動封鎖明確不做。cache 快但會被驅逐（防線暫鬆非破口）、_logins 表慢但一筆不漏
// （事後稽核），兩者互補。
// **_logins 存明文真實登入帳號值（非 HMAC）**——它是稽核日誌、價值就在「誰登入了什麼」，假名化會
// 讓事件響應（誰被撞中）當場報廢，比照業界做法（auth log 存真值＋靠存取控制保護）。保護邊界＝
// **draftSheetID 暫存試算表永不對外分享**（同表已有 _invites 的明文主鍵，本就是個資資產）。
// 對比：_draft 的 id 假名是 Phase 20 端到端加密的結構性必需（前端用同一把派生鍵加解密草稿），
// 不是隱私裝飾，故 _draft 維持假名＋密文，_logins 走真值——兩者用途不同、取捨不同。
// cache key 仍用 HMAC（deriveDraftKey_ purpose='log'）純為 key 的長度/字元衛生（cache 是腳本內部、
// 不落任何表），與隱私無關。
const LOGIN_SHEET_NAME = '_logins';
const LOGIN_HEADER = ['timestamp 時間(ms)', 'referSSID 問卷表ID', 'account 登入帳號(明文主鍵值)', 'result 結果'];
const LOGIN_FAIL_MAX_DEFAULT = 5;
const LOGIN_COOLDOWN_MINUTES_DEFAULT = 5;
const SCAN_ALERT_THRESHOLD_DEFAULT = 30;         // per-refer 窗口內失敗次數（橫向即時警報）
const SCAN_ALERT_WINDOW_MINUTES_DEFAULT = 10;    // per-refer 失敗計數窗口（cache TTL，滑動）
const SCAN_ALERT_COOLDOWN_MINUTES_DEFAULT = 60;  // 同 refer 警報節流（封頂 MailApp 配額）
const LOGIN_SCAN_FAIL_THRESHOLD_DEFAULT = 20;    // scanLoginLog：refer 失敗總數
const LOGIN_SCAN_DISTINCT_THRESHOLD_DEFAULT = 10;// scanLoginLog：refer 相異失敗帳號數（橫向掃描特徵）
const LOGIN_SCAN_SUSPECT_RUN = 3;                // 同一帳號連錯 ≥N 次後成功＝疑似撞中

// ScriptProperties 正整數常數（未設或非正整數用預設，比照 inviteTtlMs_）
function positiveIntProp_(name, fallback) {
  let n = parseInt((appProperties.getProperty(name) || '').toString().trim(), 10);
  return (isNaN(n) || n <= 0) ? fallback : n;
}
function loginFailMax_() { return positiveIntProp_('loginFailMax', LOGIN_FAIL_MAX_DEFAULT); }
function loginCooldownMs_() { return positiveIntProp_('loginCooldownMinutes', LOGIN_COOLDOWN_MINUTES_DEFAULT) * 60 * 1000; }
function scanAlertThreshold_() { return positiveIntProp_('scanAlertThreshold', SCAN_ALERT_THRESHOLD_DEFAULT); }
function scanAlertWindowSec_() { return positiveIntProp_('scanAlertWindowMinutes', SCAN_ALERT_WINDOW_MINUTES_DEFAULT) * 60; }
function scanAlertCooldownSec_() { return positiveIntProp_('scanAlertCooldownMinutes', SCAN_ALERT_COOLDOWN_MINUTES_DEFAULT) * 60; }

// 嘗試的主鍵值過 HMAC 成假名，**只當 cache key**（長度/字元衛生，非隱私；cache 腳本內部不落表）。
// 失敗時無伺服器裁決值可用，用前端傳來的嘗試值；Gmail 取 Session。
// 取不到（無 P 欄或空值）回 null → 呼叫端跳過限流（空嘗試不是有意義的枚舉）
function loginPseudonym_(referSSID, auth) {
  return loginPseudonymOf_(referSSID, draftKey_(referSSID, auth));
}

// 已經算好主鍵嘗試值時直接派生（readonlyAuthGate_ 用，省一次 draftKey_ 讀名冊）
function loginPseudonymOf_(referSSID, attempted) {
  if(attempted === null) { return null; }
  return deriveDraftKey_('log', referSSID, attempted);
}

// 即時防線：讀 cache 的 per-假名冷卻旗標。check 與 append 之間刻意不上鎖（並發下攻擊者多擠
// 一兩次可接受，不在登入尖峰上 ScriptLock）
function checkLoginThrottle_(referSSID, pseudonym, nowMs) {
  let until = CacheService.getScriptCache().get('sm:lc:' + pseudonym);
  if(until !== null && nowMs < parseInt(until, 10)) {
    return { allowed: false, cooldownRemainMs: parseInt(until, 10) - nowMs };
  }
  return { allowed: true, cooldownRemainMs: 0 };
}

// 記一次登入嘗試：cache 更新縱向（per-帳號）/橫向（per-refer）計數＋_logins append 一筆
// （成功失敗都記——掃描若命中，長相是一次成功，稽核要看得到）。
// pseudonym＝HMAC，只當 cache key；loginId＝明文真實帳號值，落 _logins C 欄
function recordLoginAttempt_(referSSID, pseudonym, loginId, success, nowMs) {
  let cache = CacheService.getScriptCache();
  if(success) {
    // 成功清零（含冷卻旗標）——「連錯後成功」的稽核痕跡留在 _logins，不靠 cache
    cache.remove('sm:lf:' + pseudonym);
    cache.remove('sm:lc:' + pseudonym);
  } else {
    let cooldownSec = Math.ceil(loginCooldownMs_() / 1000);
    let failCount = parseInt(cache.get('sm:lf:' + pseudonym) || '0', 10) + 1;
    cache.put('sm:lf:' + pseudonym, failCount.toString(), cooldownSec);
    if(failCount >= loginFailMax_()) {
      cache.put('sm:lc:' + pseudonym, (nowMs + loginCooldownMs_()).toString(), cooldownSec);
    }
    // per-refer 橫向窗口計數（TTL＝窗口，滑動）；過閾值且無警報節流旗標 → 寄該問卷管理者
    let referFails = parseInt(cache.get('sm:lr:' + referSSID) || '0', 10) + 1;
    cache.put('sm:lr:' + referSSID, referFails.toString(), scanAlertWindowSec_());
    if(referFails >= scanAlertThreshold_() && cache.get('sm:la:' + referSSID) === null) {
      sendLoginScanAlert_(referSSID, referFails, nowMs);
      cache.put('sm:la:' + referSSID, '1', scanAlertCooldownSec_());
    }
  }
  appendLoginLog_(referSSID, loginId, success, nowMs);
}

// _logins 分頁純 append 稽核（找不到就建，比照 draftSheet_）；draftSheetID 未設則靜默不記
// （cache 防線照常運作）。C 欄存**明文真實帳號值**（稽核價值＝知道是誰；保護靠暫存表永不分享）。
// 鐵律照舊：純 append、禁 deleteRow、ms timestamp、快照零清空
function appendLoginLog_(referSSID, loginId, success, nowMs) {
  if(!draftEnabled_()) { return; }
  let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
  let sheet = draftSS.getSheetByName(LOGIN_SHEET_NAME);
  if(sheet === null) {
    sheet = draftSS.insertSheet(LOGIN_SHEET_NAME);
    sheet.appendRow(LOGIN_HEADER);
    sheet.setFrozenRows(1);
  }
  sheet.appendRow([nowMs, referSSID, pkeyCell_(loginId), success ? '成功' : '失敗']);
}

// 寄信稽核（Phase 25）：所有系統寄出的信落地 draftSheetID 試算表的 `_email` 分頁，取代退役的
// emailLog 獨立試算表 property。純寫入日誌（線上零讀取，同 _logins），故跟著 rebuildDraftSpreadsheet_
// 打包備份、不做截止清理（永久稽核）。F 欄 pkey 為**明文**個資，保護邊界同 _logins/_invites＝
// draftSheetID 永不對外分享。不記 OTP 碼/邀請碼/信件內文（回條內文含填寫結果，記了＝違反 Phase 20 去識別化）
const EMAIL_SHEET_NAME = '_email';
const EMAIL_HEADER = ['timestamp 寄信時間(ms)', 'referSSID 問卷表ID', 'type 信件類型', 'subject 信件主旨',
  'recipient 收件信箱', 'pkey 關聯主鍵值(明文)', 'result 結果', 'quotaLeft 寄後剩餘配額'];

// _email 分頁純 append 登記（找不到就建＋凍結表頭，比照 appendLoginLog_）；**不上鎖**（同 _logins 哲學：
// 重建窗口寫進舊表的列留在備份檔，線上零讀取可接受）；draftSheetID 未設則靜默不記（信照寄）。
// quotaLeft 在函數內自取 MailApp.getRemainingDailyQuota()（取失敗記空字串），配額耗盡預警的原始數據
function appendEmailLog_(referSSID, type, subject, recipient, pkey, result, nowMs) {
  if(!draftEnabled_()) { return; }
  let quotaLeft;
  try { quotaLeft = MailApp.getRemainingDailyQuota(); } catch { quotaLeft = ''; }
  let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
  let sheet = draftSS.getSheetByName(EMAIL_SHEET_NAME);
  if(sheet === null) {
    sheet = draftSS.insertSheet(EMAIL_SHEET_NAME);
    sheet.appendRow(EMAIL_HEADER);
    sheet.setFrozenRows(1);
  }
  sheet.appendRow([nowMs, referSSID, type, subject, recipient, pkeyCell_(pkey), result, quotaLeft]);
}

// ===== 錯誤紀錄 `_errors`（2026-10-12）=====
// 起因：有人「附件在 Drive、紀錄表卻沒有那一列」，事後完全查不出是沒按送出、登入逾時、被哪一欄擋下
// 還是程式中斷——被擋的送出只把原因回給使用者畫面，後端不留痕跡；中斷只進執行紀錄（留約 7 天、
// 且 GAS 程式讀不到自己的執行紀錄，沒辦法定時匯出）。所以改成**出事當下自己記一列**到 draftSheetID
// 試算表的 `_errors` 分頁，三種 kind：
//   程式中斷 ＝ RPC 丟例外（logged_ 統一接）
//   被擋下   ＝ writeRecord／saveFile 正常回 status:false（detail 是回給使用者的那串 errorLog）
//   登入逾時 ＝ writeRecord／saveFile 的 token 過期或無效
// **不記填答內容**（Phase 20 去識別化——errorLog 只有欄位名稱＋原因，沒有使用者填的值）；E 欄 pkey 為
// **明文**（要知道是誰才能通知），保護邊界同 _logins/_email＝draftSheetID 永不對外分享。
// 比照 _email：純 append、不上鎖、線上零讀取、draftSheetID 未設則靜默不記；登記失敗只 console.error，
// 絕不影響原本的回應。離線重建時走「認不得的分頁原樣複製」
const ERROR_SHEET_NAME = '_errors';
const ERROR_HEADER = ['timestamp 發生時間(ms)', 'referSSID 問卷表ID', 'rpc 功能', 'kind 類別',
  'pkey 關聯主鍵值(明文)', 'detail 原因'];
const ERROR_KIND_CRASH = '程式中斷';
const ERROR_KIND_BLOCKED = '被擋下';
const ERROR_KIND_EXPIRED = '登入逾時';
const ERROR_DETAIL_MAX = 1000; // 例外的 stack 可能很長，截斷（遠低於 Sheets 單格 50000 字上限）

function appendErrorLog_(referSSID, rpc, kind, pkey, detail, nowMs) {
  if(!draftEnabled_()) { return; }
  let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
  let sheet = draftSS.getSheetByName(ERROR_SHEET_NAME);
  if(sheet === null) {
    sheet = draftSS.insertSheet(ERROR_SHEET_NAME);
    sheet.appendRow(ERROR_HEADER);
    sheet.setFrozenRows(1);
  }
  let text = (detail === null || detail === undefined) ? '' : detail.toString();
  if(text.length > ERROR_DETAIL_MAX) { text = text.substring(0, ERROR_DETAIL_MAX) + '…'; }
  sheet.appendRow([nowMs, referSSID, rpc, kind, pkeyCell_(pkey), text]);
}

// 呼叫端一律用這支：登記本身失敗（試算表開不了、配額…）只 console.error，不往外丟
function logError_(referSSID, rpc, kind, pkey, detail) {
  try {
    appendErrorLog_(referSSID, rpc, kind, pkey, detail, (new Date()).getTime());
  } catch (err) {
    console.error('appendErrorLog failed: ' + (err.stack || err));
  }
}

// 只給錯誤紀錄用：從 token 取主鍵，**驗簽章但不看有沒有過期**（nowMs 給 0）——過期的 token 正是
// 「登入逾時」那一列想知道是誰的來源；簽章不對一律回空字串。**不可拿來當認證**（認證走 authByToken_）
function tokenPkeyForLog_(token) {
  try {
    let claims = verifyJwt_(token, getJwtSecret_(), 0);
    return (claims !== false && claims.pkey !== undefined && claims.pkey !== null) ? claims.pkey.toString() : '';
  } catch {
    return '';
  }
}

// 「寄信＋登記」統一入口（Phase 25）：try/catch 包 MailApp.sendEmail，成功記 ok 列、失敗記錯誤列後
// **rethrow**（維持呼叫端原本的錯誤行為——現在 sendEmail 拋錯＝整個 RPC 炸掉）；登記本身失敗只
// console.error 絕不擋寄信/不擋原流程（比照 appendFileLog_ 呼叫端）。args 為 MailApp.sendEmail 的原參數
function sendLoggedEmail_(meta, sendArgs) {
  let nowMs = (new Date()).getTime();
  let result = 'ok';
  let sendErr = null;
  try {
    MailApp.sendEmail.apply(MailApp, sendArgs);
  } catch(err) {
    result = (err && (err.message || err)).toString();
    sendErr = err;
  }
  try {
    appendEmailLog_(meta.referSSID || '', meta.type, meta.subject, meta.recipient, meta.pkey || '', result, nowMs);
  } catch(logErr) {
    console.error('appendEmailLog failed: ' + (logErr.stack || logErr));
  }
  if(sendErr !== null) { throw sendErr; } // 維持原本「寄失敗就拋」行為
}

// 即時警報（per-refer 窗口失敗過閾值）：寄該問卷管理者（名冊 M 欄）。全計數、無明文個資。
// 信尾附參數說明（帶當前生效值）——收信的管理者才知道門檻怎麼調、大批通知期間怎麼避免誤報
function sendLoginScanAlert_(referSSID, windowFails, nowMs) {
  let row = listRowByRefer_(referSSID);
  if(row === null) { return; }
  let email = row[12].toString().trim();
  if(email === "" || MailApp.getRemainingDailyQuota() <= 0) { return; }
  let name = row[0].toString().trim();
  let windowMin = Math.round(scanAlertWindowSec_() / 60);
  let cooldownMin = Math.round(loginCooldownMs_() / 60000);
  let alertSubject = '【問卷系統｜登入異常警示】' + name;
  // pkey 留空（警報信不對應單一填寫者，僅失敗次數統計）；referSSID 帶所屬問卷
  sendLoggedEmail_(
    { referSSID: referSSID, type: 'throttleAlert', subject: alertSubject, recipient: email, pkey: '' },
    [email, alertSubject, [
      '問卷「' + name + '」在最近 ' + windowMin + ' 分鐘內累計 ' + windowFails +
        ' 次登入失敗，達到警示門檻（時間 ' + new Date(nowMs).toLocaleString() + '）。',
      '',
      '這可能是有人在窮舉猜測登入資訊；但若你剛用簡訊/Email 大批通知填寫者，尖峰期打錯字也可能觸發本信，請自行判讀。',
      '系統不會自動封鎖任何人——只有「同一帳號連錯 ' + loginFailMax_() + ' 次」會被冷卻 ' +
        cooldownMin + ' 分鐘，期滿自動解除，不會牽連其他人。',
      '如判斷是惡意攻擊、要暫停這份問卷，請到問卷列表把「開放進入」欄改成「否」（改後填寫者暫時無法登入，改回「是」即恢復）。',
      '',
      '─── 本警示相關參數（腳本的 ScriptProperties，改了即時生效、免重新部署）───',
      '・scanAlertThreshold＝' + scanAlertThreshold_() + '：窗口內失敗達此次數就寄本信。大批通知前可暫時調高（如 500）避免誤報',
      '・scanAlertWindowMinutes＝' + windowMin + '：失敗計數的滑動窗口（分鐘）',
      '・scanAlertCooldownMinutes＝' + Math.round(scanAlertCooldownSec_() / 60) + '：同一問卷本信的重寄間隔（分鐘），避免洗信箱',
      '・loginFailMax＝' + loginFailMax_() + '／loginCooldownMinutes＝' + cooldownMin +
        '：單一帳號連錯上限與冷卻分鐘——唯一會實際擋人的機制。大批通知前可把 loginFailMax 調大（如 99999）暫停鎖定',
      '（參數只吃正整數；填 0 或留空＝退回預設值，不是關閉。）',
      '',
      '（本信不含任何填寫者個資，僅為登入失敗次數統計。）'
    ].join('\n')]);
}

// 名冊分頁裡 referSSID 對應的第一列（A:O）；找不到回 null（比照 listRowFor_ 但只認 refer）
function listRowByRefer_(referSSID) {
  let listSS = SpreadsheetApp.openById(appProperties.getProperty('listSheetID'));
  let listArr = listSS.getSheets()[0].getRange("A:O").getValues();
  let rows = _.filter(listArr, (sheet) => sheet[1].toString().trim() === referSSID);
  return rows.length > 0 ? rows[0] : null;
}

// ===== 定時掃描 _logins（Phase 21）：管理者手動掛時間觸發器，程式不自建（沿用 Phase 18 慣例） =====
// 游標記上次處理到的列號，本次只讀 cursor+1 ~ lastRow（純 append 保證列永不位移，游標定位絕對可靠），
// 掃完更新游標——不重複分析、不重複告警，表再長成本也只跟新增量成正比。第 1 列永遠是表頭故游標至少 1
function loginScanCursor_() {
  let n = parseInt((appProperties.getProperty('loginScanCursor') || '').toString().trim(), 10);
  return (isNaN(n) || n < 1) ? 1 : n;
}

// 純函數：對一批 _logins 列（B refer、C 帳號值、D 結果）按 refer 分組統計，並偵測「同一帳號
// 連錯 ≥ suspectRun 次後成功」＝疑似撞中。不碰 GAS 全域，可 vitest
function analyzeLoginRows_(rows, suspectRun) {
  let byRefer = {};
  let runByAccount = {}; // 'refer|帳號值' → 目前連錯次數
  for(let i=0; i<rows.length; i++) {
    let refer = rows[i][1].toString();
    let account = pkeyFromCell_(rows[i][2]);
    let res = rows[i][3].toString();
    if(res !== '成功' && res !== '失敗') { continue; } // 跳過表頭/雜訊列
    if(!(refer in byRefer)) { byRefer[refer] = { attempts: 0, fails: 0, distinctFails: {}, suspectedHits: [] }; }
    let g = byRefer[refer];
    g.attempts += 1;
    let runKey = refer + '|' + account;
    if(res === '失敗') {
      g.fails += 1;
      g.distinctFails[account] = true;
      runByAccount[runKey] = (runByAccount[runKey] || 0) + 1;
    } else {
      if((runByAccount[runKey] || 0) >= suspectRun) { g.suspectedHits.push(account); }
      runByAccount[runKey] = 0;
    }
  }
  let out = {};
  Object.keys(byRefer).forEach((r) => {
    let g = byRefer[r];
    out[r] = {
      attempts: g.attempts, fails: g.fails,
      distinctFailCount: Object.keys(g.distinctFails).length,
      suspectedHits: g.suspectedHits
    };
  });
  return out;
}

// 純函數：套用閾值挑出異常 refer（任一規則命中即列入）。可 vitest 驗三規則邊界
function flagLoginAnomalies_(analysis, failThreshold, distinctThreshold) {
  let flagged = [];
  Object.keys(analysis).forEach((refer) => {
    let s = analysis[refer];
    if(s.fails >= failThreshold || s.distinctFailCount >= distinctThreshold || s.suspectedHits.length > 0) {
      flagged.push({ refer: refer, attempts: s.attempts, fails: s.fails,
        distinctFailCount: s.distinctFailCount, suspectedHits: s.suspectedHits });
    }
  });
  return flagged;
}

// 掃描警報信內文（純函數，config 帶當前生效閾值——信尾附參數說明讓收信者知道怎麼調）。
// **內含實際登入帳號值（真值）**——只寄給系統管理者（securityAlertEmail），是刻意的稽核用途，請勿轉發
function buildScanAlertBody_(flagged, config) {
  let lines = ['登入日誌掃描發現以下問卷有異常登入樣態（含實際登入帳號值，僅供系統管理者稽核，請勿轉發）：', ''];
  flagged.forEach((f) => {
    lines.push('■ referSSID：' + f.refer);
    lines.push('　嘗試 ' + f.attempts + ' 次、失敗 ' + f.fails + ' 次、相異失敗帳號 ' + f.distinctFailCount + ' 個');
    if(f.suspectedHits.length > 0) {
      lines.push('　⚠ 疑似撞中（連錯多次後成功）帳號 ' + f.suspectedHits.length + ' 個：' + f.suspectedHits.join('、'));
    }
    lines.push('');
  });
  lines.push('建議動作：到問卷列表把對應問卷的「開放進入」欄改成「否」暫停登入，並比對 _logins 分頁詳查；');
  lines.push('若清單有「疑似撞中」，上面已列出實際帳號值，優先聯絡該問卷管理者確認名冊帳號是否遭冒用。');
  lines.push('');
  lines.push('─── 本次掃描的判定參數（腳本的 ScriptProperties，改了下次掃描生效）───');
  lines.push('・loginScanFailThreshold＝' + config.failThreshold + '：單一問卷在本批新增紀錄中失敗總數達此值即列入。批次越大（掃描間隔越長）建議調越高——每日掃建議 50+，每小時掃可維持預設');
  lines.push('・loginScanDistinctThreshold＝' + config.distinctThreshold + '：本批相異失敗帳號數達此值即列入。橫向掃庫特徵，最可信的訊號，一般不必調');
  lines.push('・同一帳號連錯 ' + config.suspectRun + ' 次後成功＝疑似撞中（固定值），最高優先級');
  lines.push('・收件人走 securityAlertEmail（未設則寄時間觸發器擁有者）；掃描頻率＝你掛的時間觸發器間隔');
  lines.push('（參數只吃正整數；填 0 或留空＝退回預設值，不是關閉。）');
  return lines.join('\n');
}

// 手動維運進入點（比照 rebuildDraftSpreadsheet）：GAS 編輯器執行不顯示 return，console.log 進紀錄
function scanLoginLog() {
  let result = scanLoginLog_();
  console.log(result);
  return result;
}

function scanLoginLog_() {
  if(!draftEnabled_()) { return '線上暫存未啟用，無 _logins 可掃描'; }
  let lock = LockService.getScriptLock();
  if(!lock.tryLock(1000)) { return '上一輪掃描仍在執行，本輪跳過（游標下輪補上）'; }
  try {
    let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
    let sheet = draftSS.getSheetByName(LOGIN_SHEET_NAME);
    if(sheet === null) { return '_logins 分頁不存在，無登入紀錄可掃描'; }
    let lastRow = sheet.getLastRow();
    let cursor = loginScanCursor_();
    if(lastRow <= cursor) { return '無新增登入紀錄（游標 ' + cursor + '，最後列 ' + lastRow + '）'; }
    let rows = sheet.getRange(cursor + 1, 1, lastRow - cursor, 4).getValues();
    let scanConfig = {
      failThreshold: positiveIntProp_('loginScanFailThreshold', LOGIN_SCAN_FAIL_THRESHOLD_DEFAULT),
      distinctThreshold: positiveIntProp_('loginScanDistinctThreshold', LOGIN_SCAN_DISTINCT_THRESHOLD_DEFAULT),
      suspectRun: LOGIN_SCAN_SUSPECT_RUN
    };
    let flagged = flagLoginAnomalies_(
      analyzeLoginRows_(rows, scanConfig.suspectRun),
      scanConfig.failThreshold, scanConfig.distinctThreshold
    );
    // 游標只前進不回退（純 append 保證列不位移）——先更新，異常與否都不重掃這批
    appProperties.setProperty('loginScanCursor', lastRow.toString());
    if(flagged.length === 0) { return '掃描 ' + rows.length + ' 列，無異常（游標前進至 ' + lastRow + '）'; }
    let recipient = (appProperties.getProperty('securityAlertEmail') || '').toString().trim();
    if(recipient === "") { recipient = Session.getEffectiveUser().getEmail(); }
    if(recipient === "" || MailApp.getRemainingDailyQuota() <= 0) {
      return '掃描 ' + rows.length + ' 列，發現 ' + flagged.length + ' 個異常但無收件人或配額，未寄信（游標前進至 ' + lastRow + '）';
    }
    // referSSID 留空：一次掃描的 flagged 可橫跨多份問卷（buildScanAlertBody_ 內文已逐問卷列出），
    // 單格 referSSID 無法忠實表達，留空優於誤記彙總字串；pkey 同理留空（警報信非對應單一填寫者）
    let scanSubject = '【問卷系統｜登入日誌掃描異常】';
    sendLoggedEmail_(
      { referSSID: '', type: 'scanAlert', subject: scanSubject, recipient: recipient, pkey: '' },
      [recipient, scanSubject, buildScanAlertBody_(flagged, scanConfig)]);
    return '掃描 ' + rows.length + ' 列，發現 ' + flagged.length + ' 個異常已寄警報給 ' + recipient + '（游標前進至 ' + lastRow + '）';
  } finally {
    lock.releaseLock();
  }
}

function readRecord(referSSID, recordSSID, auth) {
  return logged_('readRecord', () => readRecord_(referSSID, recordSSID, auth));
}

function readRecord_(referSSID, recordSSID, auth) {
  // Phase 21 即時防線：驗證前先查冷卻旗標。loginId＝嘗試的真實帳號值（進 _logins 稽核），
  // pseudonym＝其 HMAC（只當 cache key，長度/字元衛生，不落表）
  let nowMs = (new Date()).getTime();
  let loginId = draftKey_(referSSID, auth);
  let pseudonym = loginPseudonym_(referSSID, auth);
  if(pseudonym !== null) {
    let throttle = checkLoginThrottle_(referSSID, pseudonym, nowMs);
    if(!throttle.allowed) {
      // 一致化回應：不區分「被鎖」與其他失敗細節，不洩漏主鍵值在不在名冊
      return { throttled: true, cooldownSeconds: Math.ceil(throttle.cooldownRemainMs / 1000) };
    }
  }
  let passed = authRecord(referSSID, auth);
  // 驗證後記一筆（成功清零/失敗累加＋橫向偵測＋_logins 稽核）；空嘗試（pseudonym null）不記
  if(pseudonym !== null) { recordLoginAttempt_(referSSID, pseudonym, loginId, passed, nowMs); }
  if(passed) {
    let listSS = SpreadsheetApp.openById(appProperties.getProperty('listSheetID'));
    let listSheet = listSS.getSheets()[0];
    let listRange = listSheet.getRange("A:O");
    let listArr = listRange.getValues();
    let currentSheet = _.filter(listArr, (sheet) => {
      if(sheet[1].toString().trim() === referSSID) {
        if(sheet[2].toString().trim() === recordSSID) {
          return true;
        }
      }
      return false;
    });
    let signatures = [];
    if(currentSheet.length > 0) {
      if(currentSheet[0][13].toString().trim() === "是") {
        let headers = getHeaders(referSSID);
        let pkeys = _.filter(headers, (header) => {
          return /P/.test(header.type);
        });
        if(pkeys.length > 0) {
          let uKeys = _.filter(auth, (aObj) => {
            return aObj.id === pkeys[0].id;
          });
          if(uKeys.length > 0) {
            // 主鍵值由伺服器端判定（Gmail 主鍵取 Session、密碼路徑取已通過 authRecord 驗證的值），
            // 蓋掉前端傳來的值——避免 Gmail 模式下竄改 auth 讀到別人的紀錄
            let serverPkey = draftKey_(referSSID, auth);
            if(serverPkey === null) { return false; }
            uKeys[0].value = serverPkey;
            let userRows = getUserRow(referSSID, auth);
            if(userRows.length > 0) {
              // 連鎖問卷（Phase 33）：有帶入欄、卻查不到前一份問卷發給這個人的號碼＝還沒完成前一份，
              // 不發 token、不回問卷內容。放在身分驗證通過之後：順序反過來，沒登入的人就能拿
              // 「擋下的訊息不同」試探某個帳號有沒有做過前一份。帳密是對的，所以不計入連錯次數
              // （上面 recordLoginAttempt_ 已記成功）
              let ticketGate = fillTicketColumns_(headers, referSSID, serverPkey);
              if(ticketGate.missing !== null) {
                return { ticketRequired: true, sourceName: formNameByRefer_(listArr, ticketGate.missing) };
              }
              let recordSS = SpreadsheetApp.openById(recordSSID);
              let recordSheet = recordSS.getSheets()[0];
              let recordRange = recordSheet.getDataRange();
              let recordArr = recordRange.getValues();
              let userRecords = _.filter(recordArr, (arr) => {
                return pkeyFromCell_(arr[2]) === uKeys[0].value;
              });
              let userRecord = userRecords.length > 0 ? userRecords[userRecords.length - 1] : undefined;
              if(userRecord !== undefined) {
                if(userRecord[3].toString() !== "") {
                  let signs = userRecord[3].toString().trim().split(";");
                  for(let i=0; i<signs.length; i++) {
                    let image = readDriveForLogin_('signature', null, () => signatureDataUrl_(signs[i]));
                    if(image !== null) { signatures.push(image); }
                  }
                }
              }
              for(let i=0; i<headers.length; i++) {
                let column = headers[i];
                column.lastInput = undefined;
                if(/C/.test(column.type)) {
                  if(/F/.test(column.format)) {
                    let imgContent = userRows[0][column.pos].toString().trim()
                    // 先歸零：名冊有填檔名、資料夾卻找不到檔時，savedContent 不能留 undefined
                    // （前端只認 "" 為「沒有檔案」，undefined 會長出一個點不開的連結）
                    column.savedContent = "";
                    if(imgContent !== "") {
                      let storageID = column.content === "" ? appProperties.getProperty('universalStorageID') : column.content;
                      readDriveForLogin_('C-F file', null, () => {
                        let files = DriveApp.searchFiles('parents in "'+ storageID +'" and title contains "' + imgContent + '"');
                        while(files.hasNext()) {
                          let file = files.next();
                          column.savedContent = file.getUrl();
                        }
                      });
                    }
                  } else if(/T/.test(column.format)) {
                    column.savedContent = userRows[0][column.pos].toString();
                  }
                } else if(/F|G/.test(column.type)) {
                  column.savedContent = userRows[0][column.pos].toString();
                  column.value = column.savedContent;
                  if(/F/.test(column.type)) {
                    if(/F/.test(column.format)) {
                      let fileContent = userRows[0][column.pos].toString().trim();
                      if(fileContent !== "") {
                        let storageID = appProperties.getProperty('universalStorageID');
                        if(column.content !== "") {
                          let contentConfig = column.content.split(";");
                          if(contentConfig[3] !== "") { storageID = contentConfig[3]; }
                        }
                        readDriveForLogin_('F-F roster file', null, () => {
                          let files = DriveApp.searchFiles('parents in "'+ storageID +'" and title contains "' + userRows[0][column.pos].toString().trim() + '"');
                          while (files.hasNext()) {
                            let file = files.next();
                            column.savedContent = file.getUrl();
                          }
                        });
                      } else {
                        column.savedContent = "";
                      }
                      if(userRecord !== undefined) {
                        if(userRecord[column.pos + 5] != null) {
                          fileContent = userRecord[column.pos + 5].toString().trim();
                          // 「無資料」「不提供資料」是落地的哨兵、不是檔案 ID：當成上次沒有檔案，
                          // 拿去 getFileById 會丟例外、整個人登不進來
                          if(fileContent !== "" && !_.includes(PDF_KEEP_SENTINELS, fileContent)) {
                            column.lastInput = readDriveForLogin_('last upload', undefined, () => DriveApp.getFileById(fileContent).getUrl());
                          } else {
                            column.lastInput = undefined;
                          }
                        } else {
                          column.lastInput = undefined;
                        }
                      } else {
                        column.lastInput = undefined;
                      }
                      // 上次宣告「無資料」的 D 欄位：哨兵回填到 value，按鈕維持按下（比照非檔案欄）
                      let declaredNone = column.noneable && userRecord !== undefined
                        && userRecord[column.pos + 5] != null
                        && userRecord[column.pos + 5].toString().trim() === "無資料";
                      column.value = declaredNone ? "無資料" : "";
                    } else {
                      if(userRecord !== undefined) {
                        if(userRecord[column.pos + 5] != null) {
                          column.lastInput = userRecord[column.pos + 5].toString().replace(/📝/, "");
                          // 「不提供資料」是 N 欄位留空的落地哨兵：回填時轉回空值，
                          // 前端不需要認識這個字串（lastInput 保留原字樣供顯示）。
                          // 「無資料」（D 欄位）刻意原樣回填——按鈕按下狀態由 value 導出
                          column.value = column.lastInput === "不提供資料" ? "" : column.lastInput;
                        } else {
                          column.lastInput = "";
                        }
                      }
                    }
                  }
                }
                column.pos = undefined;
              }
              return {
                status: {
                  length: userRecords.length,
                  modified: userRecord !== undefined ? userRecord[1] : "",
                  lastTick: userRecord !== undefined ? userRecord[0] : "",
                  pkey: maskString(pkeys[0].id)
                },
                emailQuota: MailApp.getRemainingDailyQuota(),
                signatures: signatures,
                headers: headers,
                // 登入成功即簽發 token，之後的特權 RPC 只帶它、不再重傳認證欄位值
                token: issueToken_(referSSID, serverPkey, (new Date()).getTime()),
                // 暫存加密金鑰對（Phase 20）：id 假名可落地當定位鍵（localStorage key、
                // 匯出檔金鑰料），enc 只留前端記憶體加解密草稿、絕不落地
                draftKeys: {
                  id: deriveDraftKey_('id', referSSID, serverPkey),
                  enc: deriveDraftKey_('enc', referSSID, serverPkey)
                }
              };
            }
          }
        }
      }
    }
  }
  return false;
}

function getUserRow(referSSID, auth) {
  let referSS = SpreadsheetApp.openById(referSSID);
  let referSheet = referSS.getSheets()[0];
  let referRange = referSheet.getDataRange();
  let referArr = referRange.getValues();
  let headers = getHeaders(referSSID);
  let pKey = _.filter(headers, (header) => {
    return /P/.test(header.type);
  });
  if(pKey.length > 0) {
    let uKey = _.filter(auth, (aObj) => {
      return aObj.id === pKey[0].id;
    });
    if(uKey.length > 0) {
      return _.filter(referArr, (row) => {
        return row[pKey[0].pos].toString() === uKey[0].value;
      })
    }
  }
  return [];
}

// 查郵遞區號：每人每份問卷在窗口內最多查幾次（保護查詢服務的額度）。CacheService 存活上限 6 小時，窗口不能更長
const POST_CODE_MAX_DEFAULT = 30;
const POST_CODE_WINDOW_MINUTES_DEFAULT = 60;
const POST_CODE_ADDRESS_MAX = 200;

function postCodeMax_() { return positiveIntProp_('postCodeMax', POST_CODE_MAX_DEFAULT); }
function postCodeWindowMs_() {
  return Math.min(CACHE_TTL_MAX_SEC, positiveIntProp_('postCodeWindowMinutes', POST_CODE_WINDOW_MINUTES_DEFAULT) * 60) * 1000;
}

// 佔用一次查詢額度；可以查回 0，超過上限回還要等幾分鐘。不上鎖、cache 被驅逐＝歸零，取捨同 claimPdfGeneration_
function claimPostCodeQuery_(referSSID, pkey, nowMs) {
  let cache = CacheService.getScriptCache();
  let key = 'pc_' + deriveDraftKey_('id', referSSID, pkey);
  let state = null;
  let raw = cache.get(key);
  if(raw !== null) {
    try { state = JSON.parse(raw); } catch { state = null; }
  }
  let windowMs = postCodeWindowMs_();
  let decision = pdfGenDecision_(state, nowMs, postCodeMax_(), windowMs);
  if(!decision.allowed) { return Math.max(1, Math.ceil(decision.retryMs / 60000)); }
  cache.put(key, JSON.stringify(decision.next), Math.max(1, Math.ceil((decision.next.since + windowMs - nowMs) / 1000)));
  return 0;
}

// web app 是匿名存取，這支會帶著金鑰替呼叫者打外部服務，所以一定要先驗登入 token。
// 回 { ok, data } ／ { tokenExpired } ／ { retryMinutes }。
// 失敗只記狀態碼或錯誤類型：UrlFetchApp 的錯誤訊息會帶完整網址＝地址，不能進執行紀錄或回傳前端
function queryPC(referSSID, token, address) {
  let claims = authByToken_(referSSID, token);
  if(claims === false) { return { ok: false, tokenExpired: true }; }
  let text = (address === null || address === undefined ? '' : address.toString()).slice(0, POST_CODE_ADDRESS_MAX);
  if(text.trim() === '') { return { ok: true, data: {} }; }
  let retryMinutes = claimPostCodeQuery_(referSSID, claims.pkey, (new Date()).getTime());
  if(retryMinutes > 0) { return { ok: false, retryMinutes: retryMinutes }; }
  let options = { muteHttpExceptions: true };
  let apiKey = appProperties.getProperty('postCodeKey');
  if(apiKey !== null && apiKey.toString().trim() !== '') {
    options.headers = { Authorization: 'Bearer ' + apiKey.toString().trim() };
  }
  try {
    let response = UrlFetchApp.fetch(appProperties.getProperty('postCodeAPI') + encodeURIComponent(text), options);
    if(response.getResponseCode() !== 200) {
      console.error('queryPC: 郵遞區號服務回應 HTTP ' + response.getResponseCode());
      return { ok: false };
    }
    return { ok: true, data: JSON.parse(response.getContentText()) };
  } catch (err) {
    console.error('queryPC: 郵遞區號服務連線或格式錯誤（' + err.name + '）');
    return { ok: false };
  }
}

function publicHeader(referSSID) {
  let headers = getHeaders(referSSID);
  for(let i=0;i<headers.length; i++) {
    let column = headers[i];
    column.pos = undefined;
  }
  return headers;
}

function buildSelections(column, referSSID) {
  if(!/C/.test(column.type)) {
    if(/S/.test(column.format)) {
      if(column.content === "") {
        let referSS = SpreadsheetApp.openById(referSSID);
        let referSheet = referSS.getSheets()[0];
        let referRange = referSheet.getDataRange();
        let referArr = referRange.getValues();
        let values = [];
        if(referArr.length > 8) {
          for(let i=8; i<referArr.length; i++) {
            values.push(referArr[i][column.pos].toString());
          }
        }
        return _.join(_.uniq(values), ";");
      }
    }
  }
  return column.content;
}

function getHeaders(referSSID) {
  let referSS = SpreadsheetApp.openById(referSSID);
  let referSheet = referSS.getSheets()[0];
  let referRange = referSheet.getDataRange();
  let referArr = referRange.getValues();
  return getHeadersFrom_(referArr, referSSID);
}

// 由已讀好的名冊二維陣列解出欄位定義（Phase 29 抽出）
// ——讓已經讀過整張表的呼叫端（compareSheets）不必為了拿 headers 再讀一次。
// referSSID 仍要收：buildSelections 對「S 格式且 content 空」的欄位要回頭讀名冊取唯一值。
// getHeaders(referSSID) 是本函數的薄殼，簽名不變，其他呼叫端零影響。
function getHeadersFrom_(referArr, referSSID) {
  let headers = [];
  if(referArr.length > 1) {
    if(referArr[0].length > 0) {
      for(let i=0; i<referArr[0].length; i++) {
        if(referArr[0][0].toString() !== "") {
          let obj = {
            id: referArr[0][i].toString().trim(),
            name: referArr[1][i].toString().trim(),
            type: referArr[2][i].toString().trim(),
            format: referArr[3][i].toString().trim(),
            group: referArr[4][i].toString().trim(),
            content: referArr[5][i].toString().trim(),
            // 第 7/8 列改 regex test（原本精確比對）：既有單字母資料行為不變，
            // 第 8 列開放組合詞彙 N/D/ND——D＝可宣告「無資料」（Phase 15）
            must: /M/.test(referArr[6][i].toString().trim()),
            nullable: /N/.test(referArr[7][i].toString().trim()),
            noneable: /D/.test(referArr[7][i].toString().trim()),
            pos: i,
            value: ""
          };
          if(formatDetector('S', 'F|P|A', obj)) {
            obj.content = buildSelections(obj, referSSID);
          }
          if(formatDetector('L', 'F', obj)) {
            let defaultConfig = [1, 10, 100];
            let userConfig = obj.content.split(";");
            if(userConfig.length === 3) {
              defaultConfig = userConfig;
            }
            obj.content = _.join(defaultConfig, ";");
          }
          headers.push(obj);
        }
      }
    }
  }
  return headers;
}

function authRecord(referSSID, auth) {
  let headers = getHeaders(referSSID);
  for(let i=0; i<auth.length; i++) {
    auth[i].accept = false;
  }
  let gmailFinder = _.filter(headers, (column) => {
    if(/P/.test(column.type)) {
      return /G/.test(column.format);
    }
    return false;
  });
  let userRow;
  if(gmailFinder.length > 0) {
    let account = Session.getActiveUser().getEmail();
    if(account !== "") {
      gmailFinder[0].value = account;
      userRow = getUserRow(referSSID, [gmailFinder[0]]);
      if(userRow.length > 0) {
        return true;
      }
    }
  } else {
    userRow = getUserRow(referSSID, auth);
    if(userRow.length > 0) {
      let pKey = _.filter(headers, (header) => {
        return /P/.test(header.type);
      });
      if(pKey.length > 0) {
        let uKey = _.filter(auth, (aObj) => {
          return aObj.id === pKey[0].id;
        });
        if(uKey.length > 0) {
          uKey[0].accept = true;
          for(let i=0; i<auth.length; i++) {
            let aColumn = _.filter(headers, (header) => {
              return header.id === auth[i].id;
            });
            if(aColumn.length > 0) {
              if(/A/.test(aColumn[0].type)) {
                if(userRow[0][aColumn[0].pos].toString() === auth[i].value) {
                  auth[i].accept = true;
                } else {
                  break;
                }
              } else if(/G/.test(aColumn[0].type)) {
                auth[i].accept = true;
              }
            } else {
              break;
            }
          }
          return _.every(auth, { 'accept': true });
        }
      }
    }
  }
  return false;
}

// ===== 檔案欄位：沿用舊檔哨兵 ＋ `_file` 上傳登記表（Phase 23）=====
// 背景：舊版 writeRecord 對檔案欄「原樣採用前端傳來的 fileID」且不驗歸屬——任何人都能把不屬於
// 自己的 fileID 掛進自己的紀錄，回條信的 DriveApp.getFileById 還會幫忙把它轉成可開的 URL。
// 根因是上傳的 fileID 從來沒地方登記、後端無從驗證。本 Phase 兩手補上：
//  (1) **沿用舊檔走哨兵**：前端要「用上次那個檔」時只送 REUSE_LAST_FILE_SENTINEL（傳輸層指令、
//      絕不落地），伺服器自己從該使用者紀錄表最後一列查出真 fileID 填入——前端沒有傳舊 fileID 的
//      通道（比照簽名的 resolveSignatureSources_ 模型）。**不 fallback 名冊**：名冊母表該格存的是
//      檔名片段（readRecord 用 title contains 模糊搜），模糊搜出來的檔案歸屬無法保證，不可當寫入來源。
//  (2) **新上傳驗歸屬**：saveFile 成功建檔後在 `_file` append 一筆登記，writeRecord 收到非哨兵的
//      fileID 時比對登記（同 referSSID＋同人＋同欄位）；查無則 fallback 比對紀錄表最後一列同欄
//      fileID（自家落過地的值，涵蓋登記表上線前的舊暫存），兩者皆無就整筆擋下。
// `_file` 只是 metadata 登記（無檔案內容、無明文個資，pkey 走 id 假名與 _draft A 欄同源），
// 保護邊界同 _logins/_invites＝draftSheetID 永不對外分享；draftSheetID 未設則靜默不記、驗證跳過
// （維持舊行為，比照 appendLoginLog_ 的降級）。鐵律照舊：純 append、禁 deleteRow、ms timestamp。
const FILE_SHEET_NAME = '_file';
// D 欄記**欄位 ID**（對照表單第 1 列的 id），不是欄位位置——位置（pos）會隨管理者在對照表單
// 插欄/搬欄而改變，舊登記列就會對到別的欄位；id 是穩定識別碼
const FILE_HEADER = ['timestamp 上傳時間(ms)', 'referSSID 問卷表ID', 'uploader 上傳者假名(HMAC)', 'columnID 欄位ID', 'fileID Drive檔案ID', 'mimeType 檔案類型'];
// 前端帶入「沿用上次上傳的檔案」時送的哨兵。與會落地的中文哨兵（「無資料」／「不提供資料」）
// 語意分家：這個絕不落地，進 pureData 前必被替換成真 fileID，查無就擋（見 plan/issue.md 三哨兵）。
// 字面值與前端 src/utils/sentinels.js 的 REUSE_LAST_FILE 必須一致（有測試鎖）
const REUSE_LAST_FILE_SENTINEL = '__SM_REUSE_LAST_FILE__';

// _file 分頁純 append 登記（找不到就建，比照 appendLoginLog_）；draftSheetID 未設則靜默不記。
// 建分頁權只在寫入路徑（saveFile），讀取路徑一律 getSheetByName 自己判 null（比照 draftSheet_ 的教訓）。
// Phase 24 補 ScriptLock（比照 saveDraft）：離線重建（rebuildDraftSpreadsheet_）持鎖數十秒，補鎖後
// 這期間的登記會等鎖釋放寫進**新表**、不再變成寫進舊表的孤兒；waitLock 逾時拋錯由 saveFile_ 既有
// try/catch 接住 → console.error、上傳照常（維持「登記失敗不擋上傳」）
function appendFileLog_(referSSID, uploaderPseudo, columnID, fileID, mimeType, nowMs) {
  if(!draftEnabled_()) { return; }
  let lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
    let sheet = draftSS.getSheetByName(FILE_SHEET_NAME);
    if(sheet === null) {
      sheet = draftSS.insertSheet(FILE_SHEET_NAME);
      sheet.appendRow(FILE_HEADER);
      sheet.setFrozenRows(1);
    }
    sheet.appendRow([nowMs, referSSID, uploaderPseudo, columnID, fileID, mimeType]);
  } finally {
    lock.releaseLock();
  }
}

// 讀 _file 全部登記列（分頁不存在／未設 draftSheetID 回空陣列——呼叫端據此降級）
function fileLogRows_() {
  if(!draftEnabled_()) { return []; }
  let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
  let sheet = draftSS.getSheetByName(FILE_SHEET_NAME);
  if(sheet === null) { return []; }
  return sheet.getDataRange().getValues();
}

// 純函數：_file 裡有沒有這個人在這份問卷這個欄位上傳過這個檔？欄位認 **id 不認 pos**
// （pos 會隨對照表單插欄/搬欄而位移，舊登記列就對到別的欄位了）。表頭列的字面字串永不等於
// 真實 referSSID/假名/fileID，天然不匹配、不需特判
function fileLogHasUpload_(rows, referSSID, uploaderPseudo, columnID, fileID) {
  for(let i=0; i<rows.length; i++) {
    if(rows[i][1].toString() === referSSID &&
       rows[i][2].toString() === uploaderPseudo &&
       rows[i][3].toString() === columnID.toString() &&
       rows[i][4].toString() === fileID) { return true; }
  }
  return false;
}

// 純函數：紀錄表裡該主鍵的最後一列（比照 readRecord_ 的 userRecords 取法：C 欄＝主鍵值），無則 null
function latestRecordRowFor_(recordArr, pkeyValue) {
  let rows = _.filter(recordArr, (arr) => {
    return pkeyFromCell_(arr[2]) === pkeyValue.toString();
  });
  return rows.length > 0 ? rows[rows.length - 1] : null;
}

// 純函數：從紀錄列取某欄的 fileID（紀錄列前 5 欄是 metadata，headers 從第 6 欄起＝pos+5），
// 無列/空值回 null（呼叫端據此擋下）
function resolveReuseFileId_(userRecord, pos) {
  if(userRecord === null || userRecord === undefined) { return null; }
  if(userRecord[pos + 5] === null || userRecord[pos + 5] === undefined) { return null; }
  let fileID = userRecord[pos + 5].toString().trim();
  return fileID === "" ? null : fileID;
}

// ===== 號碼欄（Phase 33，2026-12-14）=====
// 對照表單 type C＋format K。content 空白＝「發號欄」：這份問卷送出成功時發一個號碼；
// content＝另一份問卷的 referSSID＝「帶入欄」：顯示並記錄那份問卷發給同一個人的號碼，
// 而且**沒號碼的人連登入都擋**（連鎖問卷：要先完成前一份才能進來）。
// 號碼＝發號日 MMDD＋當日流水號（每天從 1 開始、補滿 3 位），例 1214-005。
// 號碼不回收：同一份問卷、同一個人只發一次，重新送出、換裝置登入都是原本的號碼。
// C-K 與簽名欄 C-W（Phase 32）是**僅有兩種會寫進紀錄表的 C 欄**：值由伺服器產生、前端傳什麼都不理（不是使用者答案，所以不怕偽造）。
// `_tickets` 分頁（draftSheetID 試算表）純 append、凍結表頭；保護邊界同 _logins＝存明文主鍵（帶 📝），
// draftSheetID 永不對外分享。draftSheetID 未設＝發號／帶入一律擋下（號碼機不能靜默降級成沒有號碼）。
// 離線重建（rebuildDraftSpreadsheet_）對認不得的分頁原樣複製，_tickets 一列不少。
const TICKET_SHEET_NAME = '_tickets';
const TICKET_HEADER = ['timestamp 發號時間(ms)', 'referSSID 問卷表ID', 'primaryValue 主鍵', 'columnID 欄位ID', 'day 發號日(yyyyMMdd)', 'seq 當日流水號'];
const TICKET_LOCK_WAIT_MS = 20000;
const TICKET_MSG_DISABLED = '號碼功能沒有啟用（暫存試算表未設定），請聯絡問卷管理者';
const TICKET_MSG_BUSY = '目前取號的人太多，請稍等幾秒再按一次送出（已填的內容都還在）';

function isTicketColumn_(column) {
  return formatDetector('K', 'C', column);
}

// 這個號碼欄的號碼從哪份問卷來：發號欄＝自己，帶入欄＝content 指的那份
function ticketSourceRefer_(column, referSSID) {
  return column.content === "" ? referSSID : column.content;
}

// 純函數：發號日（yyyyMMdd，可能被 Sheets 讀回成數字）＋流水號 → 「MMDD-NNN」
function formatTicket_(day, seq) {
  let dayText = day.toString();
  let seqText = seq.toString();
  while(seqText.length < 3) { seqText = "0" + seqText; }
  return dayText.slice(-4) + "-" + seqText;
}

// 純函數：這個人在這份問卷拿過的號碼（取第一次發的那列——號碼不回收，也不會換），沒有回 null。
// 表頭列的字面字串永不等於真實 referSSID，天然不匹配
function findTicket_(rows, referSSID, pkey) {
  for(let i=0; i<rows.length; i++) {
    if(rows[i][1].toString() === referSSID && pkeyFromCell_(rows[i][2]) === pkey.toString()) {
      return formatTicket_(rows[i][4], rows[i][5]);
    }
  }
  return null;
}

// 純函數：這份問卷這一天的下一個流水號。取最大值＋1（不數列數）：就算有人手動在表裡插了一列，也不會撞號
function nextTicketSeq_(rows, referSSID, day) {
  let max = 0;
  for(let i=0; i<rows.length; i++) {
    if(rows[i][1].toString() === referSSID && rows[i][4].toString() === day.toString()) {
      let seq = parseInt(rows[i][5].toString(), 10);
      if(!isNaN(seq) && seq > max) { max = seq; }
    }
  }
  return max + 1;
}

// 讀 _tickets 全部列（分頁不存在回空陣列）。呼叫端先判 draftEnabled_()
function ticketRows_() {
  let sheet = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID')).getSheetByName(TICKET_SHEET_NAME);
  if(sheet === null) { return []; }
  return sheet.getDataRange().getValues();
}

// 發號：在 ScriptLock 裡先查有沒有發過（有就沿用），沒有才 append 新號。
// 建分頁權只在這條寫入路徑。拿不到鎖回 null（呼叫端擋下送出、請使用者再按一次）
function issueTicket_(referSSID, pkey, columnID, nowMs) {
  let lock = LockService.getScriptLock();
  try {
    lock.waitLock(TICKET_LOCK_WAIT_MS);
  } catch {
    return null;
  }
  try {
    let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
    let sheet = draftSS.getSheetByName(TICKET_SHEET_NAME);
    if(sheet === null) {
      sheet = draftSS.insertSheet(TICKET_SHEET_NAME);
      sheet.appendRow(TICKET_HEADER);
      sheet.setFrozenRows(1);
    }
    let rows = sheet.getDataRange().getValues();
    let existing = findTicket_(rows, referSSID, pkey);
    if(existing !== null) { return existing; }
    let day = Utilities.formatDate(new Date(nowMs), Session.getScriptTimeZone(), 'yyyyMMdd');
    let seq = nextTicketSeq_(rows, referSSID, day);
    sheet.appendRow([nowMs, referSSID, pkeyCell_(pkey), columnID, day, seq]);
    return formatTicket_(day, seq);
  } finally {
    lock.releaseLock();
  }
}

// 某份問卷的名稱（給「請先完成『○○』」的提示用）；問卷列表 B 欄＝referSSID、A 欄＝名稱
function formNameByRefer_(listArr, referSSID) {
  for(let i=0; i<listArr.length; i++) {
    if(listArr[i][1].toString().trim() === referSSID) { return listArr[i][0].toString().trim(); }
  }
  return "";
}

// 登入／查詢用：把每個號碼欄的號碼填進 column.savedContent（純顯示，不含 📝）。
// 回傳 missing＝查不到號碼的帶入欄的來源問卷 referSSID（有值＝這個人還沒完成前一份，登入要擋）。
// 發號欄查不到是正常的（還沒送出過），不算 missing
function fillTicketColumns_(headers, referSSID, pkey) {
  let ticketColumns = _.filter(headers, isTicketColumn_);
  if(ticketColumns.length === 0) { return { missing: null }; }
  if(!draftEnabled_()) {
    let carry = _.find(ticketColumns, (column) => column.content !== "");
    return { missing: carry === undefined ? null : carry.content };
  }
  let rows = ticketRows_();
  let missing = null;
  for(let i=0; i<ticketColumns.length; i++) {
    let column = ticketColumns[i];
    let ticket = findTicket_(rows, ticketSourceRefer_(column, referSSID), pkey);
    column.savedContent = ticket === null ? "" : ticket;
    column.value = "";
    if(ticket === null && column.content !== "" && missing === null) { missing = column.content; }
  }
  return { missing: missing };
}

// 送出用：在所有檢查都通過之後、appendRow 之前呼叫，把號碼寫進 column.value（帶 📝 防 Sheets 轉型）。
// 發號欄 → issueTicket_；帶入欄 → 查來源問卷的號碼，查不到整筆擋下（登入時擋過，這裡再擋一次：防線不能只放登入）。
// 回 { error } 或 { ticket }（ticket＝這次要給使用者看的號碼，沒有號碼欄＝""）
function assignTicketColumns_(headers, referSSID, pkey, listArr, nowMs) {
  let ticketColumns = _.filter(headers, isTicketColumn_);
  if(ticketColumns.length === 0) { return { ticket: "" }; }
  if(!draftEnabled_()) { return { error: TICKET_MSG_DISABLED }; }
  let rows = null;
  let shown = "";
  for(let i=0; i<ticketColumns.length; i++) {
    let column = ticketColumns[i];
    let ticket;
    if(column.content === "") {
      ticket = issueTicket_(referSSID, pkey, column.id, nowMs);
      if(ticket === null) { return { error: TICKET_MSG_BUSY }; }
    } else {
      if(rows === null) { rows = ticketRows_(); }
      ticket = findTicket_(rows, column.content, pkey);
      if(ticket === null) {
        let name = formNameByRefer_(listArr, column.content);
        return { error: "請先完成" + (name === "" ? "前一份問卷" : "「" + name + "」") + "取得號碼，才能送出這份問卷" };
      }
    }
    column.value = "📝" + ticket;
    if(shown === "") { shown = ticket; }
  }
  return { ticket: shown };
}

// ===== 簽名欄位（Phase 32，程序單）=====
// 問卷列表 Q 欄「簽名模式」：空白／傳統＝原本「填完按送出、最後一次簽完」（G 欄格名）；寬鬆／嚴格＝簽名欄位模式——
// 對照表單的簽名欄（type C＋format W）排在哪，就在哪裡簽。每個簽名只擔保、只鎖住自己這一段：
// 上一個簽名欄之後（沒有就從第一題）到它自己之間的作答欄。最後一個簽名欄之後的題目沒有人擔保。
// 簽名存在 _invites（格名＝欄位 ID），在這台裝置簽的列 token 欄放 LOCAL_SIGN_TOKEN——不是 64-hex，
// 任何拿邀請碼查列的路徑都碰不到它。簽名當下把這一段的答案算成雜湊記在第 15 欄，送出時用送出的答案重算比對：
// 簽完之後內容被改過（換裝置沒載入暫存、或繞過畫面上的鎖）就擋下，要清掉那一關重簽。
// 用 type C 不用 type F：比照號碼欄（C-K），作答欄的暫存、答案來源切換、必填檢查、差異對照都用不到它
const SIGN_MODE_LIST_COL = 16; // 問卷列表 Q 欄（0-based）
const SIGN_MODE_TRADITIONAL = '傳統';
const SIGN_MODE_LOOSE = '寬鬆';
const SIGN_MODE_STRICT = '嚴格';
const LOCAL_SIGN_TOKEN = '本機簽名';

function signModeOf_(listRow) {
  let raw = listRow === null || listRow === undefined ? undefined : listRow[SIGN_MODE_LIST_COL];
  let value = raw === undefined || raw === null ? "" : raw.toString().trim();
  return value === SIGN_MODE_LOOSE || value === SIGN_MODE_STRICT ? value : SIGN_MODE_TRADITIONAL;
}

function isFieldSignMode_(mode) {
  return mode === SIGN_MODE_LOOSE || mode === SIGN_MODE_STRICT;
}

function isSignColumn_(column) {
  return formatDetector('W', 'C', column);
}

// 簽名欄依對照表單的欄序排（前端亂數出題在簽名欄位模式下不生效）
function signColumnsOf_(headers) {
  return _.sortBy(_.filter(headers, isSignColumn_), 'pos');
}

// 某簽名欄擔保的那一段：上一個簽名欄（不含）到它自己之間的作答欄（type F），依欄序。不是簽名欄回 null
function signSegmentIds_(headers, columnID) {
  let signColumns = signColumnsOf_(headers);
  let index = _.findIndex(signColumns, (column) => column.id === columnID);
  if(index === -1) { return null; }
  let from = index === 0 ? -1 : signColumns[index - 1].pos;
  let to = signColumns[index].pos;
  let inSegment = _.filter(headers, (column) => {
    return formatDetector('', 'F', column) && column.pos > from && column.pos < to;
  });
  return _.map(_.sortBy(inSegment, 'pos'), 'id');
}

// 答案統一轉成文字再算雜湊：簽名時與送出時都經過這一支，數字 5 與 "5"、null 與 "" 算出來一樣
function signValueText_(value) {
  if(value === undefined || value === null) { return ""; }
  if(typeof value === 'number' && isNaN(value)) { return ""; }
  return value.toString();
}

// 前端傳來的 [{id, value}]（送出時的整份 record 也是這個形狀）→ { 欄位ID: 文字 }；形狀不對的項目略過
function signValueMapOf_(values) {
  let map = Object.create(null);
  if(!Array.isArray(values)) { return map; }
  for(let i=0; i<values.length; i++) {
    let item = values[i];
    if(item !== null && typeof item === 'object' && typeof item.id === 'string') {
      map[item.id] = signValueText_(item.value);
    }
  }
  return map;
}

function signSegmentHash_(ids, valueMap) {
  let pairs = (ids || []).map((id) => [id, hasOwn_(valueMap, id) ? valueMap[id] : ""]);
  return Utilities.base64Encode(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(pairs))
  );
}

// 簽這一關之前的檢查（在這台裝置簽、寄遠端邀請共用）。可以簽回 ""，否則回給使用者看的原因。
// 嚴格模式只看「上一關」：清掉前面某一關不會讓後面已簽的關失效（每一關只擔保自己那一段），
// 送出時每一關都要簽好，被清掉的那一關一定會補簽
function fieldSignGateError_(mode, signColumns, invites, columnID, nowMs) {
  let index = _.findIndex(signColumns, (column) => column.id === columnID);
  if(index === -1) { return "這份表單沒有這個簽名欄"; }
  if(mode === SIGN_MODE_STRICT && index > 0) {
    let previous = signColumns[index - 1];
    let previousInvite = _.find(invites, (invite) => invite.signName === previous.id);
    if(inviteStatusFor_(previousInvite, nowMs) !== 'signed') {
      return "「" + previous.name + "」還沒簽名：這份問卷要照順序簽，請先完成上一關";
    }
  }
  return "";
}

// 送出時的簽名欄裁決（純函數）：每一關都要是 signed，而且這一段送出的答案要跟簽名當下一樣。
// 回 { errors: [給使用者的訊息], fileIds: { 欄位ID: 簽名檔 fileID } }
function resolveFieldSignatures_(headers, invites, valueMap, nowMs) {
  let errors = [];
  let fileIds = {};
  let signColumns = signColumnsOf_(headers);
  for(let i=0; i<signColumns.length; i++) {
    let column = signColumns[i];
    let invite = _.find(invites, (inv) => inv.signName === column.id);
    let status = inviteStatusFor_(invite, nowMs);
    if(status === 'pending') {
      errors.push("「" + column.name + "」的遠端簽名邀請還在等關主完成，請等對方簽完（或撤回邀請改在這台裝置簽）再送出");
    } else if(status !== 'signed') {
      errors.push("「" + column.name + "」還沒簽名，無法送出");
    } else if(invite.segmentHash !== signSegmentHash_(signSegmentIds_(headers, column.id), valueMap)) {
      errors.push("「" + column.name + "」簽名之後，這一關的內容跟簽名時不一樣（換了裝置卻沒有載入線上暫存，或內容被改過）：" +
        "請先載入線上暫存再送出，或清除這一關的簽名、請關主重新簽名");
    } else {
      fileIds[column.id] = invite.fileID;
    }
  }
  return { errors: errors, fileIds: fileIds };
}

// 簽名圖 dataURL → bytes；不是 PNG、解不開或太大回 null
function decodeSignaturePng_(blobDataURL) {
  if(typeof blobDataURL !== "string" || !/^data:image\/png;base64,/.test(blobDataURL)) { return null; }
  let bytes;
  try {
    bytes = Utilities.base64Decode(blobDataURL.split(",")[1]);
  } catch {
    return null;
  }
  if(bytes.length > INVITE_MAX_SIGNATURE_BYTES) { return null; }
  return bytes;
}

// 在這台裝置簽名欄（關主當面簽）：簽完當下就存——程序單會分好幾天跑，只放在畫布上關掉網頁就沒了。
// segmentValues＝前端此刻的答案 [{id, value}]，伺服器只取這一關那一段算雜湊。
// 主鍵一律來自 token；清除簽名走既有的 revokeInvite（force）
function saveFieldSignature(referSSID, recordSSID, token, columnID, blobDataURL, segmentValues) {
  return logged_('saveFieldSignature', () => {
    if(!draftEnabled_()) { return { success: false, message: "暫存試算表沒有設定，簽名欄位無法使用，請聯絡問卷管理者" }; }
    let claims = authByToken_(referSSID, token);
    if(claims === false) { return { success: false, tokenExpired: true, message: "登入已逾時，請重新驗證身分" }; }
    let listRow = listRowFor_(referSSID, recordSSID);
    if(listRow === null) { return { success: false, message: "找不到這份表單" }; }
    let now = (new Date()).getTime();
    let dueDate = parseInt(listRow[3].toString());
    if(now > dueDate || listRow[13].toString().trim() === "否") {
      return { success: false, message: "表單已關閉或過期，無法簽名" };
    }
    let signMode = signModeOf_(listRow);
    if(!isFieldSignMode_(signMode)) { return { success: false, message: "這份表單不是在欄位上簽名的模式" }; }
    let headers = getHeaders(referSSID);
    let signColumns = signColumnsOf_(headers);
    let signColumn = _.find(signColumns, (column) => column.id === columnID);
    if(signColumn === undefined) { return { success: false, message: "這份表單沒有這個簽名欄" }; }
    let bytes = decodeSignaturePng_(blobDataURL);
    if(bytes === null) { return { success: false, message: "簽名格式錯誤或圖片過大，請清除後重簽" }; }
    let segmentHash = signSegmentHash_(signSegmentIds_(headers, columnID), signValueMapOf_(segmentValues));
    let lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      let sheet = inviteSheet_();
      let userInvites = latestInvites_(sheet).filter((inv) => {
        return inv.referSSID === referSSID && inv.primaryValue === claims.pkey;
      });
      let gateError = fieldSignGateError_(signMode, signColumns, userInvites, columnID, now);
      if(gateError !== "") { return { success: false, message: gateError }; }
      let existing = _.find(userInvites, (inv) => inv.signName === columnID);
      let status = inviteStatusFor_(existing, now);
      if(status === 'signed') {
        return { success: false, status: 'signed', message: "這一關已經簽過名了；要重簽請先按「清除簽名」" };
      }
      if(status === 'pending') {
        return { success: false, status: 'pending', message: "這一關已經寄出遠端簽名邀請；要在這台裝置簽，請先撤回邀請" };
      }
      let folder = DriveApp.getFolderById(appProperties.getProperty('universalStorageID'));
      let writtenFile = folder.createFile(Utilities.newBlob(bytes, 'image/png', signColumn.name));
      writtenFile.setName("[" + writtenFile.getId() + "]" + listRow[0].toString().trim() + claims.pkey + "的" + signColumn.name + "簽名");
      sheet.appendRow(inviteRowOf_({
        token: LOCAL_SIGN_TOKEN,
        referSSID: referSSID,
        recordSSID: recordSSID,
        primaryValue: claims.pkey,
        signName: columnID,
        email: '',
        expireAt: dueDate,
        status: 'signed',
        fileID: writtenFile.getId(),
        createdAt: existing === undefined ? now : existing.createdAt,
        updatedAt: now,
        otpHash: '',
        otpExpireAt: 0,
        otpAttempts: 0,
        segmentHash: segmentHash
      }));
    } finally {
      lock.releaseLock();
    }
    return { success: true };
  });
}

function writeRecord(referSSID, recordSSID, token, record, accept, signatures, email) {
  return logged_('writeRecord', () => writeRecord_(referSSID, recordSSID, token, record, accept, signatures, email),
    { referSSID: referSSID, token: token });
}

function writeRecord_(referSSID, recordSSID, token, record, accept, signatures, email) {
  let writeTick = new Date();
  let claims = authByToken_(referSSID, token);
  if(claims === false) {
    logError_(referSSID, 'writeRecord', ERROR_KIND_EXPIRED, tokenPkeyForLog_(token), '登入逾時或憑證無效，送出未寫入');
    return {
      status: false,
      tokenExpired: true,
      errorLog: ["登入已逾時，請重新驗證身分後再送出（已填的內容都還在）"],
      data: [],
      tick: writeTick.getTime()
    };
  }
  let auth = authArrayFromClaims_(referSSID, claims);
  let listSS = SpreadsheetApp.openById(appProperties.getProperty('listSheetID'));
  let listSheet = listSS.getSheets()[0];
  let listArr = listValues_(listSheet);
  let pureData = [writeTick.getTime(), accept];
  let proceedWrite = true;
  let errorLog = [];
  let primaryData;
  let groupData = "";
  let hasGroup = false;
  let result = false;
  let recieved = [];
  // 輸出 PDF（Phase 31）：送出成功後才產生；產生失敗只標 pdfError（太頻繁另標 pdfThrottled），不影響已寫入的紀錄
  let pdfUrl = "";
  let pdfError = false;
  let pdfThrottled = null;
  // 號碼欄（Phase 33）這次給使用者看的號碼；沒有號碼欄＝""
  let ticketNumber = "";
  // 簽名欄位（Phase 32）比對用的答案：要在下方迴圈改寫 data.value（例如留空換成「不提供資料」）之前取，
  // 簽名當下算雜湊用的也是前端原樣的值
  let submittedValues = signValueMapOf_(record);
  let currentSheet = _.filter(listArr, (sheet) => {
    if(sheet[1].toString().trim() === referSSID) {
      if(sheet[2].toString().trim() === recordSSID) {
        return true;
      }
    }
    return false;
  });
  if(currentSheet.length > 0) {
    let now = (new Date()).getTime();
    if(now > parseInt(currentSheet[0][3].toString())) {
      /*if(now < parseInt(currentSheet[0][4].toString())) {
        for(let i=0; i<record.length; i++) {
          record[i].value = record[i].lastInput !== undefined ? record[i].lastInput : record[i].savedContent;
        }
      } else {*/
      proceedWrite = false;
      errorLog.push("表單已過時");
      //}
    }
    if(currentSheet[0][13].toString().trim() === "否") {
      proceedWrite = false;
      errorLog.push("表單關閉，不允許寫入");
    }
  }
  if(proceedWrite) {
    let headers = getHeaders(referSSID);
    let columnGroups = _.uniq(_.map(headers, 'group'));
    for(let i=0; i<record.length; i++) {
      let data = record[i];
      let column = _.filter(headers, (header) => {
        return header.id === data.id;
      });
      if(column.length > 0) {
        data.pos = column[0].pos
      }
    }
    record = _.orderBy(record, ['pos'], ['asc']);
    let userRows = getUserRow(referSSID, auth);
    // 檔案欄裁決（Phase 23）用的惰性快取：紀錄表與 _file 整筆 writeRecord 各最多讀一次
    // （純 append 保證列不位移，讀一次夠用）；uploaderPseudo 與 _draft A 欄同源（purpose='id'）
    let recordArrCache = null;
    let fileLogCache = null;
    let uploaderPseudo = draftEnabled_() ? deriveDraftKey_('id', referSSID, claims.pkey) : "";
    if(userRows.length > 0) {
      let userRow = userRows[0];
      for(let i=0; i<record.length; i++) {
        if(proceedWrite) {
          let data = record[i];
          let columns = _.filter(headers, (header) => {
            return header.id === data.id;
          });
          if(columns.length > 0) {
            let column = columns[0];
            // 號碼欄（Phase 33）：值由伺服器在下方 assignTicketColumns_ 產生，前端傳什麼都不理，
            // 也不套必填／可空／格式檢查
            // 簽名欄（Phase 32）同理：值是伺服器從 _invites 查出的簽名檔 fileID，在下方裁決
            if(isTicketColumn_(column) || isSignColumn_(column)) { continue; }
            if(column.nullable) {
              let emptyFound = false;
              if(/F/.test(column.type)) {
                if(data.value === "") {
                  emptyFound = true;
                }
              }
              if(emptyFound) {
                if(userRow[column.pos].toString() !== "") {
                  proceedWrite = false;
                  errorLog.push(column.name + "原本有資料，你不可以清除！");
                } else {
                  data.value = "不提供資料";
                  proceedWrite = true;
                }
              }
            }
            if(column.must) {
              if(data.value === "") {
                proceedWrite = false;
                errorLog.push(column.name + "必需要有值！");
              } else {
                proceedWrite = true;
              }
            }
            if(formatDetector('', 'C|F', column)) {
              if(proceedWrite) {
                if(column.noneable && data.value === "無資料") {
                  // Phase 15：D 欄位的「無資料」宣告——哨兵字串原樣寫入紀錄，
                  // 下游可區分「宣告沒有」與「留白/漏填」；跳過格式檢查、通過必填
                  column.value = "無資料";
                } else if(column.nullable && data.value === "不提供資料") {
                  // N 欄位留空（上方伺服器換上的哨兵）：2026-07-11 起哨兵原樣落地，
                  // 紀錄不再是空白（readRecord 回填時會轉回空值，前端看不到這個字串）。
                  // 跳過條件同時限縮到 nullable 欄位——非 N 欄位送這個字串改走下面的
                  // 格式檢查（原本「任何欄位都能跳過檢查」的逃生門就此關閉，見 issue.md）
                  column.value = "不提供資料";
                } else {
                  let errorReason = "";
                  if(formatDetector('F', 'F', column)) {
                    if(data.value === REUSE_LAST_FILE_SENTINEL) {
                      // 沿用上次上傳的檔案（Phase 23）：fileID 一律伺服器端從**本人**紀錄表最後一列
                      // 查出（claims.pkey 由 token 裁決），前端沒有傳舊 fileID 的通道；查無＝擋下要求重傳。
                      // 哨兵到此為止，絕不落地
                      if(recordArrCache === null) {
                        recordArrCache = SpreadsheetApp.openById(recordSSID).getSheets()[0].getDataRange().getValues();
                      }
                      let reuseID = resolveReuseFileId_(latestRecordRowFor_(recordArrCache, claims.pkey), column.pos);
                      if(reuseID === null) {
                        proceedWrite = false;
                        errorReason = "：找不到你先前上傳的檔案，請重新上傳";
                      } else {
                        column.value = reuseID;
                      }
                    } else if(data.value !== "" && draftEnabled_()) {
                      // 新上傳驗歸屬（Phase 23）：_file 登記命中（同問卷＋同人＋同欄位），或 fallback
                      // 命中本人紀錄表最後一列同欄 fileID（自家落過地的值，涵蓋 _file 上線前的舊暫存）；
                      // 兩者皆無＝來源不明（可能是竄改的任意 fileID），整筆擋下。
                      // draftSheetID 未設時整段跳過（無登記表可查，維持舊行為）
                      if(fileLogCache === null) { fileLogCache = fileLogRows_(); }
                      let owned = fileLogHasUpload_(fileLogCache, referSSID, uploaderPseudo, column.id, data.value.toString());
                      if(!owned) {
                        if(recordArrCache === null) {
                          recordArrCache = SpreadsheetApp.openById(recordSSID).getSheets()[0].getDataRange().getValues();
                        }
                        owned = resolveReuseFileId_(latestRecordRowFor_(recordArrCache, claims.pkey), column.pos) === data.value.toString();
                      }
                      if(owned) {
                        column.value = data.value;
                      } else {
                        proceedWrite = false;
                        errorReason = "：你先前上傳的檔案已失效，請重新上傳";
                      }
                    } else {
                      column.value = data.value;
                    }
                  } else if(formatDetector('L', 'F', column)) {
                    let defaultNum = [1, 10, 100];
                    let numConfig = column.content.split(";");
                    if(numConfig.length === 3) { 
                      defaultNum = _.map(numConfig, (str) => {
                        return parseInt(str);
                      })
                    };
                    if(_.inRange(data.value, defaultNum[1], defaultNum[2]+0.1)) {
                      let diff = data.value - defaultNum[1];
                      if(diff % defaultNum[0] === 0) {
                        column.value = "📝"+parseInt(data.value);
                      } else {
                        errorReason = "數字必須是介於" + defaultNum[1] + "和" + defaultNum[2] + "，每次增減" + defaultNum[0] + "的整數！"
                        proceedWrite = false;
                      }
                    } else {
                      errorReason = "數字必須是介於" + defaultNum[1] + "和" + defaultNum[2] + "，每次增減" + defaultNum[0] + "的整數！"
                      proceedWrite = false;
                    }
                  } else if(formatDetector('N|P', 'F|C', column)) {
                    let numLength = 0;
                    if(formatDetector('P', 'F|C', column)) {
                      let pConfig = column.content.split(";");
                      numLength = parseInt(pConfig[0]);
                    } else if(formatDetector('N', 'F|C', column)) {
                      if(column.content !== "") {
                        numLength = parseInt(column.content);
                      }
                    }
                    let zeroIndicator = numLength === 0 ? "0" : "";
                    numLength = numLength > 0 ? "{" + numLength + "}" : "*";
                    if(new RegExp("^" + zeroIndicator + "\\d" + numLength + "$").test(data.value)) {
                      column.value = "📝"+data.value;
                    } else {
                      proceedWrite = false;
                    }
                  } else if(formatDetector('I', 'F|C', column)) {
                    if(formatDetector('I', 'F', column)) {
                      if(/^[A-Z][0-9|A-Z]\d{8}$/.test(data.value)) {
                        column.value = data.value;
                      } else {
                        proceedWrite = false;
                      }
                    }
                  } else if(formatDetector('E', 'F|C', column)) {
                    if(/^\w+((-\w+)|(\.\w+))*@[A-Za-z0-9]+((\.|-)[A-Za-z0-9]+)*\.[A-Za-z]+$/.test(data.value)) {
                      column.value = data.value;
                    } else {
                      proceedWrite = false;
                    }
                  } else if(formatDetector('M', 'F', column)) {
                    if(/^09\d{8}$/.test(data.value)) {
                      column.value = "📝"+data.value;
                    } else {
                      proceedWrite = false;
                    }
                  } else if(formatDetector('X', 'F|C', column)) {
                    let xConfig = column.content.split(";");
                    let errorMsg = [];
                    if(xConfig[0] !== '') {
                      xConfig[1] = '';
                      let maxLen = parseInt(xConfig[0]);
                      if(data.value.length > maxLen) {
                        errorMsg.push("你輸入的文字長度超過限制！（" + data.value.length + "/" + maxLen +"）");
                      }
                    }
                    if(xConfig[1] !== '') {
                      let minLen = parseInt(xConfig[1]);
                      if(data.value.length < minLen) {
                        errorMsg.push("你輸入的文字太少了！（" + data.value.length + "/" + minLen + "）");
                      }
                    }
                    if(errorMsg.length > 0) {
                      proceedWrite = false;
                      errorReason = _.join(errorMsg, "，");
                    }
                    if(proceedWrite) {
                      column.value = data.value.replace(/台(北|中|南|灣)/,'臺$1');
                    }
                  } else if(formatDetector('T', 'F|C', column)) {
                    if(column.content === "") {
                      column.value = data.value.replace(/台(北|中|南|灣)/,'臺$1');
                    } else {
                      let regexConfig = column.content.split("::");
                      if(new RegExp(regexConfig[1]).test(data.value)) {
                        column.value = data.value.replace(/台(北|中|南|灣)/,'臺$1');
                      } else {
                        proceedWrite = false;
                      }
                    }
                  } else if(formatDetector('S', 'F', column)) {
                    // 只管 F-S（下拉選單）。C-S 計算欄刻意沒有分支：一路 fall through、落地空字串——
                    // 前端算的數字不可信，要落地得在後端用同一支 parser 重算（見 plan/issue.md）
                    let selections = column.content.split(";");
                    if(_.includes(selections, data.value)) {
                      column.value = data.value;
                    } else {
                      proceedWrite = false;
                    }
                  } else if(formatDetector('U', 'F|C', column)) {
                    let selectionConfig = column.content.split("::");
                    let selections = _.uniq(selectionConfig[1].split(';'));
                    let selected = _.uniq(data.value.split(';'));
                    let newSelected = [];
                    for(let k=0; k<selected.length; k++) {
                      let checkSelect = _.filter(selections, (selection) => {
                        return selection === selected[k];
                      });
                      if(checkSelect.length > 0) {
                        newSelected.push(checkSelect[0]);
                      }
                    }
                    newSelected = _.uniq(newSelected);
                    if(newSelected.length === selected.length) {
                      column.value = data.value;
                    } else {
                      proceedWrite = false;
                    }
                  }
                  if(!proceedWrite) {
                    errorLog.push(errorReason === "" ? column.name + "格式錯誤！" : column.name + errorReason);
                  }
                }
              }
            } else if(formatDetector('', 'G', column)) {
              if(/G/.test(column.format)) {
                groupData = data.value;
                hasGroup = true;
              }
            } else if(formatDetector('', 'O', column)) {
              // O 欄位（輸出用）：前端傳來也不寫入，但不算竄改
            } else {
              proceedWrite = false;
              errorLog.push("你竄改數據？" + column.name + "不允許寫入！");
            }
          } else {
            proceedWrite = false;
            errorLog.push("你竄改數據？根本沒有這個欄位啊！");
          }
        } else {
          break;
        }
      }
      if(proceedWrite) {
        for(let i=0; i<columnGroups.length; i++) {
          if(columnGroups[i] !== "") {
            let groupTest = _.filter(headers, (header) => {
              return header.group === columnGroups[i];
            });
            let gSetting = columnGroups[i].split(":");
            let groupName = gSetting[0];
            let uniqGroup = false;
            if(gSetting.length > 1) {
              if(gSetting[1] === "U") {
                uniqGroup = true;
              }
            }
            if(_.every(groupTest, { group: columnGroups[i], value: "" })) {
              proceedWrite = false;
              errorLog.push("群組欄位「" + groupName + "」不得均為空"); //分組功能未經測試，理想情境是分組可以用中文，然後分號區隔U是否開啟unique
              break;
            }
            if(uniqGroup) {
              let uniqed = _.uniqBy(groupTest, (item) => {
                return item.value.toString().trim();
              });
              if(groupTest.length !== uniqed.length) {
                proceedWrite = false;
                errorLog.push("群組欄位「" + groupName + "」中的欄位值不得重複");
                break;
              }
            }
          }
        }
      }
      if(proceedWrite) {
        // 身分已由開頭的 authByToken_ 驗過；auth 為 null 表示問卷沒有主鍵欄，不該發生
        if(auth !== null) {
          primaryData = claims.pkey;
          let signatureIDs = [];
          let csvOutput = "";
          let signMode = currentSheet.length > 0 ? signModeOf_(currentSheet[0]) : SIGN_MODE_TRADITIONAL;
          // 簽名欄位模式不看 G 欄格名（檢查器會把兩者並用標成錯誤）；簽名改在下方逐欄裁決
          if(currentSheet.length > 0 && !isFieldSignMode_(signMode)) {
            let requiredNames = currentSheet[0][6].toString().trim() === "" ? [] : currentSheet[0][6].toString().trim().split(";");
            if(requiredNames.length > 0) {
              // 每格簽名來源由伺服器裁決：邀請列 signed → 用列上 fileID（前端沒有傳 fileID
              // 的通道，無從偽造）；pending/expired → 整筆擋下；無列 → 用本地簽名 blob
              let inviteRows = draftEnabled_() ? invitesForUser_(referSSID, primaryData) : [];
              let resolved = resolveSignatureSources_(requiredNames, signatures, inviteRows, (new Date()).getTime());
              // 先整批檢查再建檔，避免部分格擋下時留下孤兒簽名檔
              for(let i=0; i<resolved.length; i++) {
                if(resolved[i].source === 'pending') {
                  proceedWrite = false;
                  errorLog.push("「" + resolved[i].name + "」的簽名邀請還在等待受邀者完成，請等對方簽完（或撤回授權改在本機簽）再送出");
                } else if(resolved[i].source === 'missing') {
                  proceedWrite = false;
                  errorLog.push("「" + resolved[i].name + "」缺少簽名，無法送出");
                }
              }
              if(proceedWrite) {
                let folder = DriveApp.getFolderById(appProperties.getProperty('universalStorageID'));
                for(let i=0; i<resolved.length; i++) {
                  let item = resolved[i];
                  if(item.source === 'invite') {
                    csvOutput += "你的簽名("+(i+1)+"/"+resolved.length+")： "+ DriveApp.getFileById(item.fileID).getUrl() + "\n";
                    signatureIDs.push(item.fileID);
                  } else {
                    let type = (item.blob.split(";")[0]).replace('data:','');
                    let imageUpload = Utilities.base64Decode(item.blob.split(",")[1]);
                    let blob = Utilities.newBlob(imageUpload,type,item.name);
                    let writtenFile = folder.createFile(blob);
                    csvOutput += "你的簽名("+(i+1)+"/"+resolved.length+")： "+ writtenFile.getUrl() + "\n";
                    writtenFile.setName("[" + writtenFile.getId() + "]" + currentSheet[0][0].toString().trim() + primaryData + "的" + item.name + "簽名");
                    signatureIDs.push(writtenFile.getId());
                  }
                }
              }
            }
          }
          // 簽名欄位（Phase 32）：每一關都要簽好、而且那一段的答案跟簽名時一樣；fileID 從 _invites 查，前端沒有傳的通道
          if(proceedWrite && isFieldSignMode_(signMode) && signColumnsOf_(headers).length > 0) {
            if(!draftEnabled_()) {
              proceedWrite = false;
              errorLog.push("暫存試算表沒有設定，簽名欄位無法使用，請聯絡問卷管理者");
            } else {
              let fieldSign = resolveFieldSignatures_(headers, invitesForUser_(referSSID, primaryData), submittedValues, (new Date()).getTime());
              if(fieldSign.errors.length > 0) {
                proceedWrite = false;
                errorLog = errorLog.concat(fieldSign.errors);
              } else {
                let signColumns = signColumnsOf_(headers);
                for(let i=0; i<signColumns.length; i++) {
                  let fileId = fieldSign.fileIds[signColumns[i].id];
                  signColumns[i].value = fileId;
                  // 回條信的連結取不到只少一行，不擋送出（同檔案欄）
                  try {
                    csvOutput += signColumns[i].name + "（簽名）： " + DriveApp.getFileById(fileId).getUrl() + "\n";
                  } catch (err) {
                    console.error('writeRecord receipt signature link failed: ' + (err.stack || err));
                  }
                }
              }
            }
          }
          // 號碼欄（Phase 33）：所有檢查都過了才發號，被擋下的送出不會白白用掉一個號碼
          if(proceedWrite) {
            let ticketResult = assignTicketColumns_(headers, referSSID, primaryData, listArr, writeTick.getTime());
            if(ticketResult.error !== undefined) {
              proceedWrite = false;
              errorLog.push(ticketResult.error);
            } else {
              ticketNumber = ticketResult.ticket;
              if(ticketNumber !== "") { csvOutput += "你的號碼： " + ticketNumber + "\n"; }
            }
          }
          if(proceedWrite) {
            pureData.push(pkeyCell_(primaryData));
            pureData.push(_.join(signatureIDs, ";"));
            if(!hasGroup) { groupData = "" }
            pureData.push(groupData);
            for(let i=0; i<headers.length; i++) {
              pureData.push(headers[i].value.toString());
              if(/^\w+((-\w+)|(\.\w+))*@[A-Za-z0-9]+((\.|-)[A-Za-z0-9]+)*\.[A-Za-z]+$/.test(email)) {
                if(/F/.test(headers[i].type)) {
                  if(/F/.test(headers[i].format)) {
                    if(headers[i].value !== "") {
                      // 這裡還沒寫進紀錄表：Drive 偶發讀取失敗若往外丟，整筆送出就沒了（檔案已上傳、
                      // 紀錄卻不見）。連結只是回條信的內容，取不到就少一行，不擋送出（2026-10-12）
                      try {
                        let file = DriveApp.getFileById(headers[i].value.toString());
                        csvOutput += headers[i].name + " ： " + file.getUrl() + "\n";
                      } catch (err) {
                        console.error('writeRecord receipt file link failed: ' + (err.stack || err));
                        csvOutput += headers[i].name + " ： 已收到檔案（連結暫時無法取得）\n";
                      }
                    } else {
                      csvOutput += headers[i].name + " ： 無檔案\n";
                    }
                  } else {
                    csvOutput += headers[i].name + " ： " + headers[i].value.toString().replace("📝", "") + "\n";
                  }
                }
              }
            }
            let recordSS = SpreadsheetApp.openById(recordSSID);
            let recordSheet = recordSS.getSheets()[0];
            recordSheet.appendRow(pureData);
            result = true;
            // 正式送出成功：清掉本人在這份問卷的全部邀請列（token 用畢即焚；
            // 簽名檔已記進紀錄列不動）。清列失敗不影響已寫入的結果
            if(draftEnabled_()) {
              try {
                let lock = LockService.getScriptLock();
                lock.waitLock(10000);
                try {
                  let inviteSheet = inviteSheet_();
                  let nowConsume = (new Date()).getTime();
                  // 純 append：token 用畢即焚——對本人這份問卷每個「非終態」的邀請格 append 一筆
                  // consumed 終態快照（不刪列、不清空任何欄位：原狀態忠實快照 + status=consumed，
                  // fileID/email/OTP 全保留供稽核；簽名檔已記進紀錄列不動）
                  let userInvites = latestInvites_(inviteSheet).filter((inv) => {
                    return inv.referSSID === referSSID && inv.primaryValue === primaryData;
                  });
                  for(let i=0; i<userInvites.length; i++) {
                    let inv = userInvites[i];
                    let st = inviteStatusFor_(inv, nowConsume);
                    if(st === 'revoked' || st === 'consumed') { continue; } // 已終態不重複 append
                    inv.status = 'consumed';
                    inv.updatedAt = nowConsume;
                    inviteSheet.appendRow(inviteRowOf_(inv));
                  }
                } finally {
                  lock.releaseLock();
                }
              } catch (err) {
                console.error('writeRecord invite cleanup failed: ' + (err.stack || err));
              }
            }
            // 輸出 PDF（Phase 31）：用剛落地的這筆紀錄（pureData）產生，與事後在登入頁補產生
            // 走同一支 generateRecordPdf_，兩條路印出來的內容一致。紀錄已寫入，失敗不擋送出
            if(pdfTemplateOf_(currentSheet[0]) !== "") {
              try {
                let target = pdfTarget_(referSSID, recordSSID, currentSheet[0], primaryData, pureData[0]);
                pdfUrl = generateRecordPdf_({
                  listRow: currentSheet[0],
                  headers: headers,
                  recordRow: pureData,
                  rosterRow: userRow,
                  pkey: primaryData
                }, target);
                csvOutput += "你的 PDF 文件： " + pdfUrl + "\n";
              } catch (err) {
                pdfError = true;
                if(err.pdfThrottled === true) {
                  pdfThrottled = { retryMinutes: err.retryMinutes };
                } else {
                  console.error('writeRecord PDF failed: ' + (err.stack || err));
                }
              }
            }
            if(/^\w+((-\w+)|(\.\w+))*@[A-Za-z0-9]+((\.|-)[A-Za-z0-9]+)*\.[A-Za-z]+$/.test(email)) {
              if(MailApp.getRemainingDailyQuota() > 0) {
                let replyEmail = currentSheet[0][12].toString().trim();
                let systemTitle = appProperties.getProperty('systemTitle');
                let formTitle = currentSheet[0][0].toString().trim();
                let receiptSubject = systemTitle + "填寫結果回條";
                // 不記回條內文（含填寫結果 CSV，記了＝把答案個資複寫進暫存表，違反 Phase 20 去識別化）；
                // pkey 記填寫者主鍵，referSSID 帶所屬問卷
                sendLoggedEmail_(
                  { referSSID: referSSID, type: 'receipt', subject: receiptSubject, recipient: email, pkey: primaryData },
                  [email, replyEmail, receiptSubject,
                    "您好：感謝您填寫表單「" + formTitle + "」，你的填寫時間是" + writeTick.toLocaleString() +
                    "\n以下是你的填寫結果\n" + csvOutput + "\n任何問題，請回信至：" + replyEmail]);
              }
            }
          }
        }
      }
      for(let i=0; i<headers.length; i++) {
        headers[i].pos = undefined;
      }
      recieved = headers
    } else {
      errorLog.push("你原本可以填這張表嗎？");
    }
  }
  // 沒寫進紀錄表＝被擋下：原因只回給使用者畫面的話，管理者事後無從查起（見上方「錯誤紀錄」）
  if(!result) {
    logError_(referSSID, 'writeRecord', ERROR_KIND_BLOCKED, claims.pkey,
      errorLog.length > 0 ? errorLog.join('；') : '未寫入紀錄表（沒有錯誤訊息）');
  }
  return {
    status: result,
    errorLog: errorLog,
    data: recieved,
    tick: writeTick.getTime(),
    pdf: pdfUrl !== "" ? { url: pdfUrl } : null,
    pdfError: pdfError,
    pdfThrottled: pdfThrottled,
    ticket: result ? ticketNumber : ""
  };
}

function saveFile(referSSID, recordSSID, token, columnID, fileObj) {
  return logged_('saveFile', () => saveFile_(referSSID, recordSSID, token, columnID, fileObj),
    { referSSID: referSSID, token: token });
}

function saveFile_(referSSID, recordSSID, token, columnID, fileObj) {
  // 舊版沒驗身分就允許上傳 Drive，token 化時順手補上這層
  let claims = authByToken_(referSSID, token);
  if(claims === false) {
    logError_(referSSID, 'saveFile', ERROR_KIND_EXPIRED, tokenPkeyForLog_(token), '登入逾時或憑證無效，檔案未上傳');
    return {
      status: false,
      tokenExpired: true,
      errorLog: ["登入已逾時，請重新驗證身分後再上傳檔案"],
      fileID: "",
      fileURL: ""
    };
  }
  let listSS = SpreadsheetApp.openById(appProperties.getProperty('listSheetID'));
  let listSheet = listSS.getSheets()[0];
  let listRange = listSheet.getRange("A:O");
  let listArr = listRange.getValues();
  let proceedWrite = true;
  let errorLog = [];
  let fileID = "";
  let fileURL = "";
  let currentSheet = _.filter(listArr, (sheet) => {
    if(sheet[1].toString().trim() === referSSID) {
      if(sheet[2].toString().trim() === recordSSID) {
        return true;
      }
    }
    return false;
  });
  if(currentSheet.length > 0) {
    let now = (new Date()).getTime();
    if(now > parseInt(currentSheet[0][3].toString())) {
      /*if(now < parseInt(currentSheet[0][4].toString())) {
        for(let i=0; i<record.length; i++) {
          record[i].value = record[i].lastInput !== undefined ? record[i].lastInput : record[i].savedContent;
        }
      } else {*/
      proceedWrite = false;
      errorLog.push("表單已過時");
      //}
    }
  }
  if(proceedWrite) {
    let headers = getHeaders(referSSID);
    let columns = _.filter(headers, (header) => {
      return header.id === columnID;
    });
    if(columns.length > 0) {
      let column = columns[0];
      if(/F/.test(column.type)) {
        if(/F/.test(column.format)) {
          let storageID = appProperties.getProperty('universalStorageID');
          let maxSize = 1;
          let mimeLimit = "";
          if(column.content !== "") {
            let contentConfig = column.content.split(";");
            if(contentConfig[2] !== "") { maxSize = parseInt(contentConfig[2]); }
            if(contentConfig[1] !== "") { mimeLimit = contentConfig[1]; }
            if(contentConfig[3] !== "") { storageID = contentConfig[3]; }
          }
          if((new RegExp(mimeLimit, "i")).test(fileObj.mimeType)) {
            let blob = Utilities.newBlob(fileObj.bytes, fileObj.mimeType, fileObj.filename);
            if(fileObj.bytes.length <= maxSize * 1000000) {
              let folder = DriveApp.getFolderById(storageID);
              let writtenFile = folder.createFile(blob);
              writtenFile.setName("[" + writtenFile.getId() + "]" + currentSheet[0][0].toString().trim() + fileObj.filename);
              fileID = writtenFile.getId();
              fileURL = writtenFile.getUrl();
              // Phase 23：登記到 _file——writeRecord 送出時據此驗 fileID 歸屬（同問卷＋同人＋同欄位）。
              // 欄位記 **id 不記 pos**（pos 會隨對照表單插欄/搬欄位移，舊登記列會對到別的欄位）；
              // 上傳者走 id 假名（與 _draft A 欄同源）；draftSheetID 未設則靜默不記（驗證端一併降級）。
              // 登記失敗不擋上傳（檔案已在 Drive，擋了使用者也拿不回來）——退化成 writeRecord 走
              // 紀錄表 fallback 或要求重傳
              try {
                appendFileLog_(referSSID, deriveDraftKey_('id', referSSID, claims.pkey), column.id,
                  fileID, fileObj.mimeType, (new Date()).getTime());
              } catch (err) {
                console.error('appendFileLog failed: ' + (err.stack || err));
              }
            } else {
              proceedWrite = false;
              errorLog.push("檔案大小超過" + maxSize + "MB限制");
            }
          } else {
            proceedWrite = false;
            errorLog.push("檔案格式限定為" + mimeLimit + "類型");
          }
        } else {
          proceedWrite = false;
          errorLog.push("你確定這個欄位可以寫入？");
        }
      } else {
        proceedWrite = false;
        errorLog.push("你確定這個欄位可以寫入？");
      }
    }
  } else {
    errorLog.push("你原本可以填這張表嗎？");
  }
  if(!proceedWrite) {
    logError_(referSSID, 'saveFile', ERROR_KIND_BLOCKED, claims.pkey,
      errorLog.length > 0 ? errorLog.join('；') : '檔案未上傳（沒有錯誤訊息）');
  }
  return {
    status: proceedWrite,
    errorLog: errorLog,
    fileID: fileID,
    fileURL: fileURL
  };
}

// ===== 「查詢我填答了沒」（需認證的唯讀查詢）=====
// 背景：原本要知道「我送出了沒」只能走完整登入（readRecord），但登入成功會直接進入填寫問卷的
// drawer，填答狀態被埋在整份問卷上方。這支只回自己的送出統計（次數／每次時間／最後一次簽名），
// 不發 token、不寫任何資料、不回答案內容與主鍵值。
// **認證骨架完全沿用 readRecord_**（冷卻檢查 → authRecord → recordLoginAttempt_ → O 欄「開放進入」
// 判斷），不可另開一條沒有防線的認證路徑——否則就成了 Phase 21 防枚舉的旁路（攻擊者改打這支即可
// 無限試）。開放條件與登入同規則：O 欄非「是」一律拒絕；已截止（dueDate 過）仍可查，比照登入的
// 檢視模式。
function mySubmitStatus(referSSID, recordSSID, auth) {
  return logged_('mySubmitStatus', () => mySubmitStatus_(referSSID, recordSSID, auth));
}

// 需認證唯讀查詢的共用認證骨架（Phase 31 自 mySubmitStatus_ 抽出，myRecordPdf_ 共用）。
// 規則與 readRecord_ 相同：冷卻 → authRecord → _logins 稽核＋冷卻計數 → N 欄「開放進入」＝是 →
// 伺服器端判定主鍵 → 名冊有這個人。**新的認證入口一律走這支**，自己另寫一套就是 Phase 21
// 防枚舉的旁路（攻擊者改打新入口即可無限試）。
// 不通過回 { response }（呼叫端原樣回給前端：冷卻形狀或 false）；
// 通過回 { serverPkey, listRow, rosterRow, headers }（headers 給呼叫端用，不必再讀一次名冊）
function readonlyAuthGate_(referSSID, recordSSID, auth) {
  let nowMs = (new Date()).getTime();
  // 主鍵值一律由伺服器端判定（Gmail 主鍵取 Session），不信前端傳來的值。算一次重複用：
  // 冷卻假名、_logins 稽核、通過後的伺服器主鍵都是它（draftKey_ 每叫一次就讀一次名冊）
  let loginId = draftKey_(referSSID, auth);
  let pseudonym = loginPseudonymOf_(referSSID, loginId);
  if(pseudonym !== null) {
    let throttle = checkLoginThrottle_(referSSID, pseudonym, nowMs);
    if(!throttle.allowed) {
      // 一致化回應：與 readRecord_ 同一個形狀，前端共用倒數顯示；不洩漏主鍵值在不在名冊
      return { response: { throttled: true, cooldownSeconds: Math.ceil(throttle.cooldownRemainMs / 1000) } };
    }
  }
  let passed = authRecord(referSSID, auth);
  if(pseudonym !== null) { recordLoginAttempt_(referSSID, pseudonym, loginId, passed, nowMs); }
  if(!passed) { return { response: false }; }
  let listSS = SpreadsheetApp.openById(appProperties.getProperty('listSheetID'));
  let listArr = listValues_(listSS.getSheets()[0]);
  let currentSheet = _.filter(listArr, (sheet) => {
    return sheet[1].toString().trim() === referSSID && sheet[2].toString().trim() === recordSSID;
  });
  // N 欄＝「開放進入」，與 readRecord_ 同一道判斷（不新增可存取面）
  if(currentSheet.length === 0) { return { response: false }; }
  if(currentSheet[0][13].toString().trim() !== "是") { return { response: false }; }
  let serverPkey = loginId;
  if(serverPkey === null) { return { response: false }; }
  // 名冊列用伺服器判定的主鍵查（PDF 會把名冊值印出來，不能被竄改的 auth 帶去別人那列）。
  // 名冊只讀這一次：欄位定義與名冊列都從同一份陣列取（資料列從第 9 列起，見 issue.md）
  let referArr = SpreadsheetApp.openById(referSSID).getSheets()[0].getDataRange().getValues();
  let headers = getHeadersFrom_(referArr, referSSID);
  let pkeyColumn = _.find(headers, (header) => /P/.test(header.type));
  if(pkeyColumn === undefined) { return { response: false }; }
  let rosterRow = _.find(referArr.slice(8), (row) => row[pkeyColumn.pos].toString() === serverPkey);
  if(rosterRow === undefined) { return { response: false }; }
  return { serverPkey: serverPkey, listRow: currentSheet[0], rosterRow: rosterRow, headers: headers };
}

function mySubmitStatus_(referSSID, recordSSID, auth) {
  let gate = readonlyAuthGate_(referSSID, recordSSID, auth);
  if(gate.response !== undefined) { return gate.response; }
  let serverPkey = gate.serverPkey;
  let currentSheet = [gate.listRow];
  let recordSS = SpreadsheetApp.openById(recordSSID);
  let recordArr = recordSS.getSheets()[0].getDataRange().getValues();
  let summary = summarizeUserRecords_(recordArr, serverPkey);
  let signatures = [];
  for(let i=0; i<summary.signIDs.length; i++) {
    signatures.push(signatureDataUrl_(summary.signIDs[i]));
  }
  let loginLog = myLoginHistory_(referSSID, serverPkey);
  // 號碼欄（Phase 33）：關掉頁面後還找得回自己的號碼
  fillTicketColumns_(gate.headers, referSSID, serverPkey);
  let tickets = _.filter(gate.headers, isTicketColumn_)
    .map((column) => ({ name: column.name, number: column.savedContent || "" }))
    .filter((item) => item.number !== "");
  return {
    tickets: tickets,
    length: summary.length,
    lastTick: summary.lastTick,
    modified: summary.modified,
    history: summary.history,
    signatures: signatures,
    // 自己的登入紀錄（新到舊）：與送出紀錄合併成一條倒序時間線給前端
    logins: loginLog.rows,
    loginLogAvailable: loginLog.available,
    loginLogTruncated: loginLog.truncated,
    // 該問卷有沒有簽名格（G 欄；已截止問卷 getQList_ 會清空前端的簽名名稱，故這裡自己判一次）
    hasSignatureSlot: currentSheet[0][6].toString().trim() !== "",
    // 最後一次送出的答案（欄位名＋值），給查詢 drawer 的「下載我上次填寫的結果」用。
    // 這是**本人自己的資料**、認證強度與 readRecord 相同（同一組認證欄位＋同一套冷卻/稽核），
    // 故回傳自己的答案與 readRecord 的既有行為一致；仍不回主鍵值、不發 token
    lastAnswers: answersFromRecordRow_(gate.headers, summary.lastRow)
  };
}

// 純函數：某主鍵在紀錄表的送出統計。紀錄表欄位語意比照 latestRecordRowFor_／readRecord_——
// A 欄＝tick(ms)、B 欄＝是否為修改、C 欄＝主鍵值、D 欄＝簽名 fileID（以 ; 串接）。
// signIDs 只取最後一列（＝最後一次送出的簽名），呼叫端才轉 data URL（純函數不碰 GAS 全域）。
// 無紀錄回 length:0＋空陣列
function summarizeUserRecords_(recordArr, pkeyValue) {
  let userRecords = _.filter(recordArr, (arr) => {
    return pkeyFromCell_(arr[2]) === pkeyValue.toString();
  });
  let history = userRecords.map((row) => {
    return {
      tick: parseInt(row[0].toString(), 10),
      modified: /true/i.test(row[1].toString())
    };
  });
  let last = userRecords.length > 0 ? userRecords[userRecords.length - 1] : null;
  let signIDs = [];
  if(last !== null && last[3].toString().trim() !== "") {
    signIDs = _.filter(last[3].toString().trim().split(";"), (id) => {
      return id.toString().trim() !== "";
    });
  }
  return {
    length: userRecords.length,
    lastTick: last !== null ? parseInt(last[0].toString(), 10) : 0,
    modified: last !== null ? /true/i.test(last[1].toString()) : false,
    history: history,
    signIDs: signIDs,
    lastRow: last
  };
}

// 純函數：把紀錄列還原成「欄位名稱＋你填寫的值」清單（給查詢 drawer 的下載鈕用）。
// 只取可填欄（type 含 F，比照前端 lastSubmit 的 filter）；值在紀錄列的位置＝pos+5。
// 檔案欄的值落地是 fileID，這裡**拼接** Drive 連結不走 DriveApp（每格一次 API 呼叫太貴，
// 沿用匯出效能修復的做法）；非檔案欄沿用 readRecord_ 的 📝 資料標記剝除
function answersFromRecordRow_(headers, row) {
  if(row === null || row === undefined) { return []; }
  let answers = [];
  for(let i=0; i<headers.length; i++) {
    let column = headers[i];
    if(!/F/.test(column.type)) { continue; }
    let cell = row[column.pos + 5];
    let value = (cell === null || cell === undefined) ? "" : cell.toString().trim();
    if(value !== "" && formatDetector('F', 'F', column)) {
      value = 'https://drive.google.com/file/d/' + value + '/view';
    } else {
      value = value.replace(/📝/, "");
    }
    answers.push({ name: column.name, value: value });
  }
  return answers;
}

// 「我的登入紀錄」：讀 _logins 給查詢 drawer 的倒序時間線用（本人的紀錄，認證強度同 readRecord）。
// _logins 是全問卷共用的純 append 稽核表、會長到很長，故**只回掃最後 MY_LOGIN_SCAN_ROWS 列**
// （純 append 保證列不位移，尾端就是最近的），再往前的登入不顯示（truncated 交前端說明），
// 這是刻意的成本上限、不是資料遺失（稽核仍以整張 _logins 為準）。
// draftSheetID 未設或分頁不存在＝功能靜默降級（available:false），比照 appendLoginLog_ 的靜默不記。
const MY_LOGIN_SCAN_ROWS = 3000; // 單次查詢回掃的列數上限
const MY_LOGIN_MAX = 50;         // 最多回給前端幾筆
function myLoginHistory_(referSSID, account) {
  if(!draftEnabled_()) { return { rows: [], available: false, truncated: false }; }
  let draftSS = SpreadsheetApp.openById(appProperties.getProperty('draftSheetID'));
  let sheet = draftSS.getSheetByName(LOGIN_SHEET_NAME);
  if(sheet === null) { return { rows: [], available: false, truncated: false }; }
  let lastRow = sheet.getLastRow();
  if(lastRow < 2) { return { rows: [], available: true, truncated: false }; }
  let startRow = Math.max(2, lastRow - MY_LOGIN_SCAN_ROWS + 1); // 第 1 列是凍結表頭
  let values = sheet.getRange(startRow, 1, lastRow - startRow + 1, 4).getValues();
  return {
    rows: filterLoginRows_(values, referSSID, account, MY_LOGIN_MAX),
    available: true,
    truncated: startRow > 2
  };
}

// 純函數：從 _logins 列（A ms／B refer／C 明文帳號值／D 結果）挑出某人某問卷的登入嘗試，
// **由尾往前掃**（新到舊）並在湊滿 limit 筆時停手；時間欄非數字的列（表頭殘留、髒資料）跳過
function filterLoginRows_(rows, referSSID, account, limit) {
  let out = [];
  for(let i=rows.length-1; i>=0 && out.length < limit; i--) {
    let row = rows[i];
    if(row[1].toString().trim() !== referSSID.toString().trim()) { continue; }
    if(pkeyFromCell_(row[2]).trim() !== account.toString().trim()) { continue; }
    let tick = parseInt(row[0].toString(), 10);
    if(isNaN(tick)) { continue; }
    out.push({ tick: tick, success: row[3].toString().trim() === "成功" });
  }
  return out;
}

// ===== 輸出 PDF（Phase 31）=====
// 問卷列表 P 欄「輸出PDF」放 Google 文件範本 ID。送出成功後複製範本、把 {{欄位ID}} 換成這筆紀錄的值、
// 轉成 PDF 存進 pdfFolderID 資料夾（管理者開「知道連結可檢視」，與 F-F 上傳檔同模型），回傳檔案連結。
// 每人每份問卷只有一個檔：檔名＝HMAC(pdfNameSecret, [refer, record, 主鍵])，重新送出時用進階 Drive
// 服務覆蓋同一檔（連結不變、舊版留在「管理版本」）。對照不落任何試算表——靠檔名找檔、靠 description
// 判斷是不是最新版——所以不依賴 draftSheetID，也不怕暫存表重建或 draftEncSecret 輪替。
// pdfNameSecret **不可輪替**：換掉或遺失＝每個人下次產生都找不到舊檔、另建新檔，舊連結停在舊版。
// 不共用 jwtSecret（有狀況要能立刻換）或 draftEncSecret（暫存出事時要換），見 plan/issue.md
const PDF_LIST_COL = 15;              // 問卷列表 P 欄（0-based）
const PDF_SIGNATURE_MAX_WIDTH = 180;  // 簽名圖插入寬度上限（px）
const PDF_SIGN_KEY_PREFIX = '簽名:';
const PDF_KEY_SUBMITTED_AT = '送出時間';
const PDF_KEY_FORM_NAME = '問卷名稱';
const PDF_KEEP_SENTINELS = ["不提供資料", "無資料"]; // 哨兵照原樣印，不當成檔案 ID／多選拆開
const PDF_TEMPLATE_ID_PATTERN = /^[-\w]{25,}$/;     // Drive 檔案 ID（與 tools/export.js 的檢查同規則）
// 產生次數限制：每人每份問卷在窗口內最多產生幾次。每次產生都用掉一份「建立文件」每日額度（全系統共用），
// 送出又沒有次數限制——拿著有效 token 反覆送出就能把額度燒光。CacheService 存活上限 6 小時，窗口不能更長
const PDF_GEN_MAX_DEFAULT = 10;
const PDF_GEN_WINDOW_MINUTES_DEFAULT = 360;
const CACHE_TTL_MAX_SEC = 21600;

function pdfGenMax_() { return positiveIntProp_('pdfGenMax', PDF_GEN_MAX_DEFAULT); }
function pdfGenWindowMs_() {
  return Math.min(CACHE_TTL_MAX_SEC, positiveIntProp_('pdfGenWindowMinutes', PDF_GEN_WINDOW_MINUTES_DEFAULT) * 60) * 1000;
}

function getPdfNameSecret_() {
  let secret = appProperties.getProperty('pdfNameSecret');
  if(secret === null || secret.toString().trim() === "") {
    // 首次使用自動生成（比照 getJwtSecret_）。上鎖再讀一次：兩人同時第一次產生時各生一把，
    // 後寫的蓋掉先寫的，先產生的那份 PDF 就再也找不到了
    let lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      secret = appProperties.getProperty('pdfNameSecret');
      if(secret === null || secret.toString().trim() === "") {
        secret = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
        appProperties.setProperty('pdfNameSecret', secret);
      }
    } finally {
      lock.releaseLock();
    }
  }
  return secret;
}

function pdfFolderId_() {
  let id = appProperties.getProperty('pdfFolderID');
  return id === null ? "" : id.toString().trim();
}

// 純函數：問卷列表列的 P 欄範本 ID。不是 Drive ID 的內容（管理者寫的備註、舊 15 欄表沒有這格）
// 一律當沒設——不然隨手一個備註就會打開 PDF 功能、每次送出都失敗。「檢查問卷格式」會報這種錯
function pdfTemplateOf_(listRow) {
  if(listRow === null || listRow === undefined) { return ""; }
  let cell = listRow[PDF_LIST_COL];
  let id = cell === null || cell === undefined ? "" : cell.toString().trim();
  return PDF_TEMPLATE_ID_PATTERN.test(id) ? id : "";
}

// 檔名：JSON.stringify 複合鍵防串接碰撞（比照 deriveDraftKey_）；帶 'pdf' 前綴做用途區隔。
// secret 可由呼叫端先讀好傳入（listRecordPdfs 一次算上千人，不必每人讀一次 ScriptProperties）
function pdfFileName_(referSSID, recordSSID, pkeyValue, secret) {
  return base64UrlEncode_(Utilities.computeHmacSha256Signature(
    JSON.stringify(['pdf', referSSID, recordSSID, pkeyValue.toString()]),
    secret === undefined ? getPdfNameSecret_() : secret
  )) + '.pdf';
}

// 純函數：PDF 檔的 description＝「用哪一筆送出、哪一版範本產生的」。取得時字串完全相同才沿用現有檔，
// 送出時間或範本（改內容或換 ID）任何一個變了就重新產生
function pdfDescription_(tick, templateId, templateUpdatedMs) {
  return 'sheet-machine PDF tick=' + tick + ' template=' + templateId + '@' + templateUpdatedMs;
}

// 純函數：從 description 取回送出時間（覆蓋前比對用）；不是本系統寫的 description 回 NaN
function pdfTickOf_(description) {
  let match = /^sheet-machine PDF tick=(\d+) /.exec(description === null || description === undefined ? "" : description.toString());
  return match === null ? NaN : parseInt(match[1], 10);
}

function hasOwn_(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// 純函數：從文件文字抽出佔位符 {{…}}。raw 是文件裡的原字串（第一輪替換要原樣比對），
// key 去頭尾空白、全形冒號視同半形（{{簽名：家長}} 也認）。同一個 raw 只回一次
function pdfPlaceholders_(text) {
  let seen = Object.create(null);
  let out = [];
  let re = /\{\{([^{}\r\n]{1,80})\}\}/g;
  let match;
  while((match = re.exec(text)) !== null) {
    if(seen[match[0]] === true) { continue; }
    seen[match[0]] = true;
    out.push({ raw: match[0], key: match[1].trim().replace(/：/g, ":") });
  }
  return out;
}

// 純函數：對不到值的 key（去重）——打錯的欄位 ID，或 C-M／C-S／C-F 這類沒有可印值的欄位
function pdfMissingKeys_(placeholders, valueMap) {
  return _.uniq(placeholders.filter((ph) => !hasOwn_(valueMap, ph.key)).map((ph) => ph.key));
}

// 純函數：儲存格 → 字串。Sheets 會把長得像日期的字串自動轉成 Date，交給 formatDate 印回日期
function pdfCellText_(cell, formatDate) {
  if(cell === null || cell === undefined) { return ""; }
  if(Object.prototype.toString.call(cell) === '[object Date]') { return formatDate(cell); }
  return cell.toString().trim();
}

// 純函數：組出「佔位符 key → 值」，值為 { text } 或簽名 { signFileId }。
// 送出當下（pureData）與事後補產生（紀錄表讀回的列）走同一支，兩條路印出來的內容才會一致。
// - 填寫欄（type F）：紀錄列 pos+5；📝 資料標記剝除；檔案欄 fileID 轉連結（ctx.fileUrl）；多選 a;b 印成 a、b
// - 主鍵（type P）：伺服器判定的主鍵值（ctx.pkey）
// - 名冊欄（type A／O／G、C-T）：名冊列 pos（產生當下的名冊）
// - C-M／C-S／C-F：不進對照（C-S 計算結果不落地，後端算不出來）
// - 系統鍵「送出時間」「問卷名稱」、簽名「簽名:格名」：與欄位 ID 撞名時欄位優先
// ctx: { headers（要有 pos）, recordRow, rosterRow, listRow, pkey, formatTick(ms), formatDate(Date), fileUrl(fileId) }
function pdfValueMap_(ctx) {
  let map = Object.create(null);
  let recordRow = ctx.recordRow;
  let rosterRow = ctx.rosterRow || [];
  for(let i=0; i<ctx.headers.length; i++) {
    let column = ctx.headers[i];
    if(column.id === "") { continue; }
    let text = null;
    if(/F/.test(column.type)) {
      text = pdfCellText_(recordRow[column.pos + 5], ctx.formatDate).replace(/📝/g, "");
      if(text !== "" && PDF_KEEP_SENTINELS.indexOf(text) === -1) {
        if(formatDetector('F', 'F', column)) {
          text = text.split(";").map((id) => id.trim()).filter((id) => id !== "").map(ctx.fileUrl).join(" ");
        } else if(formatDetector('U', 'F', column)) {
          text = text.split(";").map((item) => item.trim()).filter((item) => item !== "").join("、");
        }
      }
    } else if(/P/.test(column.type)) {
      text = ctx.pkey.toString();
    } else if(isTicketColumn_(column)) {
      // 號碼欄（Phase 33）：會寫進紀錄表的 C 欄（另一種是簽名欄 C-W），從紀錄列取
      text = pdfCellText_(recordRow[column.pos + 5], ctx.formatDate).replace(/📝/g, "");
    } else if(isSignColumn_(column)) {
      // 簽名欄（Phase 32）：紀錄格是簽名檔 fileID，{{欄位ID}} 直接插簽名圖
      let fileId = pdfCellText_(recordRow[column.pos + 5], ctx.formatDate).trim();
      map[column.id] = fileId === "" ? { text: "" } : { signFileId: fileId };
      continue;
    } else if(/A|O|G/.test(column.type) || formatDetector('T', 'C', column)) {
      text = pdfCellText_(rosterRow[column.pos], ctx.formatDate).replace(/📝/g, "");
    }
    if(text !== null) { map[column.id] = { text: text }; }
  }
  if(!hasOwn_(map, PDF_KEY_SUBMITTED_AT)) {
    let tick = parseInt(pdfCellText_(recordRow[0], ctx.formatDate), 10);
    map[PDF_KEY_SUBMITTED_AT] = { text: isNaN(tick) ? "" : ctx.formatTick(tick) };
  }
  if(!hasOwn_(map, PDF_KEY_FORM_NAME)) {
    map[PDF_KEY_FORM_NAME] = { text: pdfCellText_(ctx.listRow[0], ctx.formatDate) };
  }
  // 簽名：紀錄列 D 欄的 fileID 依問卷列表 G 欄格名順序以 ; 串接（writeRecord_ 的 resolveSignatureSources_
  // 順序）。不濾空字串，索引才對得齊
  let signNames = pdfCellText_(ctx.listRow[6], ctx.formatDate);
  signNames = signNames === "" ? [] : signNames.split(";");
  let signIds = pdfCellText_(recordRow[3], ctx.formatDate).split(";");
  for(let k=0; k<signNames.length; k++) {
    let name = signNames[k].trim();
    let key = PDF_SIGN_KEY_PREFIX + name;
    if(name === "" || hasOwn_(map, key)) { continue; }
    let fileId = signIds[k] === undefined ? "" : signIds[k].trim();
    map[key] = fileId === "" ? { text: "" } : { signFileId: fileId };
  }
  return map;
}

function escapeRegex_(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 內文＋頁首＋頁尾（沒設頁首／頁尾時是 null）
function pdfSections_(doc) {
  return [doc.getBody(), doc.getHeader(), doc.getFooter()].filter((section) => section !== null && section !== undefined);
}

// 把範本佔位符換成值，分兩輪。第一輪：佔位符 → 這次產生專用的記號（nonce 每次亂數、不可預測）；
// 第二輪：記號 → 值。使用者填的值第二輪才進文件，所以填寫者在文字欄打 {{P01}} 不會被當成佔位符
// 再換一次（逐個 replaceText 的話，先換進去的值會被後面的替換吃掉）。
// 只對「文字裡真的有這個佔位符」的區段呼叫替換（每次都是遠端呼叫，範本佔位符一多就差好幾秒）。
// 回傳 PDF 上會原樣留下的 key：對不到值的，加上被超連結／智慧型方塊等切開、replaceText 換不到的
function fillPdfDocument_(doc, valueMap) {
  let sections = pdfSections_(doc);
  let texts = sections.map((section) => section.getText());
  let placeholders = pdfPlaceholders_(texts.join("\n"));
  let leftover = pdfMissingKeys_(placeholders, valueMap);
  let markerPrefix = 'SMPDF' + Utilities.getUuid().replace(/-/g, "") + 'N';
  let slots = [];
  placeholders.forEach((ph) => {
    if(!hasOwn_(valueMap, ph.key)) { return; }
    let marker = markerPrefix + slots.length + 'E';
    slots.push({ key: ph.key, marker: marker });
    sections.forEach((section, i) => {
      if(texts[i].indexOf(ph.raw) !== -1) { section.replaceText(escapeRegex_(ph.raw), marker); }
    });
  });
  if(slots.length > 0) {
    let marked = sections.map((section) => section.getText());
    // 文字裡有佔位符、第一輪卻沒換成記號＝被格式切成好幾段（replaceText 只比對單一文字段），會原樣印出
    slots.forEach((slot) => {
      if(marked.join("\n").indexOf(slot.marker) === -1 && leftover.indexOf(slot.key) === -1) {
        leftover.push(slot.key);
      }
    });
    let pattern = markerPrefix + '[0-9]+E';
    sections.forEach((section, i) => {
      if(marked[i].indexOf(markerPrefix) === -1) { return; }
      // 每換掉一個記號就從頭再找（前面的已經不見了）；guard 防止記號因故沒刪掉時無窮迴圈
      let found = section.findText(pattern);
      for(let guard = 0; found !== null && guard < 5000; guard++) {
        let el = found.getElement().asText();
        let start = found.getStartOffset();
        let end = found.getEndOffsetInclusive();
        let slot = slots[parseInt(el.getText().substring(start + markerPrefix.length, end), 10)];
        let entry = valueMap[slot.key];
        if(entry.signFileId !== undefined) {
          insertPdfSignature_(el, start, end, entry.signFileId);
        } else {
          replacePdfMarker_(el, start, end, entry.text);
        }
        found = section.findText(pattern);
      }
    });
  }
  if(leftover.length > 0) {
    console.warn('PDF 範本有佔位符沒換到、會原樣印出（打錯 ID、沒有可印值的欄位，或被超連結等格式切開）：' + leftover.join('、'));
  }
  return leftover;
}

// 先插值再刪記號：記號還在時這段文字一定非空，避免「整段刪光、Text 元素被移除」後插到已分離的元素上
function replacePdfMarker_(el, start, end, text) {
  if(text !== "") {
    if(end + 1 >= el.getText().length) {
      el.appendText(text);
    } else {
      el.insertText(end + 1, text);
    }
  }
  el.deleteText(start, end);
}

// 簽名圖：記號在這段文字開頭 → 圖插在前面；其他位置 → 插在這段文字後面（不拆字串，所以範本要把
// 簽名佔位符單獨放一行或一格）。插圖失敗只刪記號，不讓一張簽名拖垮整份 PDF
function insertPdfSignature_(el, start, end, fileId) {
  try {
    let parent = el.getParent();
    let index = parent.getChildIndex(el);
    let image = parent.insertInlineImage(start === 0 ? index : index + 1, DriveApp.getFileById(fileId).getBlob());
    let width = image.getWidth();
    if(width > PDF_SIGNATURE_MAX_WIDTH) {
      image.setHeight(Math.round(image.getHeight() * PDF_SIGNATURE_MAX_WIDTH / width));
      image.setWidth(PDF_SIGNATURE_MAX_WIDTH);
    }
  } catch (err) {
    console.error('PDF signature insert failed: ' + (err.stack || err));
  }
  el.deleteText(start, end);
}

// 產生目標：範本、存放資料夾、檔名、description。拆出來讓 myRecordPdf_ 先判斷「現有檔是不是最新版」。
// 設定檢查全放這裡、在任何 Drive 讀寫之前：沒開進階 Drive 服務的話，後面複製範本、改文件、轉檔全是白做，
// 還白白用掉建立文件的額度
function pdfTarget_(referSSID, recordSSID, listRow, pkeyValue, tick) {
  if(typeof Drive === 'undefined') {
    throw new Error('未啟用進階 Drive 服務（appsscript.json 的 enabledAdvancedServices），無法覆蓋 PDF 版本');
  }
  let templateId = pdfTemplateOf_(listRow);
  if(templateId === "") { throw new Error('問卷列表 P 欄沒有範本 ID'); }
  let folderId = pdfFolderId_();
  if(folderId === "") { throw new Error('未設定 ScriptProperties 的 pdfFolderID（PDF 存放資料夾）'); }
  let templateUpdated = DriveApp.getFileById(templateId).getLastUpdated().getTime();
  return {
    templateId: templateId,
    folderId: folderId,
    tick: tick,
    fileName: pdfFileName_(referSSID, recordSSID, pkeyValue),
    description: pdfDescription_(tick, templateId, templateUpdated)
  };
}

// 資料夾裡某檔名的現有 PDF（未丟垃圾桶）。同名多個時**留最早建立的**——它的連結最早發出去
// （結束頁、回條信），留最新的會把使用者手上的連結丟進垃圾桶。同名檔只會來自同一人幾乎同時產生兩次
// （Drive 搜尋對剛建的檔可能還沒索引到）。trashExtras＝順手把多的丟垃圾桶；規則固定，兩支同時跑也選同一個
function existingPdfFile_(folder, fileName, trashExtras) {
  let files = [];
  let it = folder.getFilesByName(fileName);
  while(it.hasNext()) {
    let file = it.next();
    if(!file.isTrashed()) { files.push(file); }
  }
  if(files.length === 0) { return null; }
  files.sort((a, b) => a.getDateCreated().getTime() - b.getDateCreated().getTime());
  if(trashExtras) {
    for(let i=1; i<files.length; i++) {
      try {
        files[i].setTrashed(true);
      } catch (err) {
        console.error('PDF duplicate trash failed: ' + (err.stack || err));
      }
    }
  }
  return files[0];
}

// 純函數：產生次數限制的判斷。state＝cache 裡的 {count, since}（沒有或窗口已過＝重新計）
function pdfGenDecision_(state, nowMs, max, windowMs) {
  if(state === null || typeof state.count !== 'number' || typeof state.since !== 'number' || nowMs - state.since >= windowMs) {
    return { allowed: true, next: { count: 1, since: nowMs }, retryMs: 0 };
  }
  if(state.count >= max) {
    return { allowed: false, next: state, retryMs: state.since + windowMs - nowMs };
  }
  return { allowed: true, next: { count: state.count + 1, since: state.since }, retryMs: 0 };
}

// 佔用一次產生額度；超過就丟帶 pdfThrottled 的錯（呼叫端據此回「太頻繁」而不是「失敗」）。
// check 與 put 之間不上鎖（比照登入冷卻：並發下多擠一兩次可接受）；cache 被驅逐＝計數歸零，防線暫鬆非破口
function claimPdfGeneration_(target, nowMs) {
  let cache = CacheService.getScriptCache();
  let key = 'pdfgen_' + target.fileName;
  let state = null;
  let raw = cache.get(key);
  if(raw !== null) {
    try { state = JSON.parse(raw); } catch { state = null; } // 壞掉的值當沒有
  }
  let windowMs = pdfGenWindowMs_();
  let decision = pdfGenDecision_(state, nowMs, pdfGenMax_(), windowMs);
  if(!decision.allowed) {
    let err = new Error('PDF 產生太頻繁');
    err.pdfThrottled = true;
    err.retryMinutes = Math.max(1, Math.ceil(decision.retryMs / 60000));
    throw err;
  }
  cache.put(key, JSON.stringify(decision.next), Math.max(1, Math.ceil((decision.next.since + windowMs - nowMs) / 1000)));
}

// 範本複製到部署帳號根目錄（不進分享資料夾——暫存文件是整份明文）→ 填值 → 存檔 → 轉 PDF；
// 暫存文件不論成敗都丟垃圾桶
function renderRecordPdf_(templateId, valueMap, fileName) {
  let copy = DriveApp.getFileById(templateId).makeCopy('[PDF 產生中暫存] ' + fileName, DriveApp.getRootFolder());
  try {
    let doc = DocumentApp.openById(copy.getId());
    fillPdfDocument_(doc, valueMap);
    doc.saveAndClose(); // 少這行，轉出來的 PDF 是替換前的內容（而且不會報錯）
    return Utilities.newBlob(copy.getAs('application/pdf').getBytes(), 'application/pdf', fileName);
  } finally {
    try {
      copy.setTrashed(true);
    } catch (err) {
      console.error('PDF temp doc trash failed: ' + (err.stack || err));
    }
  }
}

// 存進資料夾，回傳檔案物件。只有「新建」要上鎖：先不上鎖找檔，有就直接覆蓋；沒有才拿 ScriptLock、
// 鎖內再找一次、確定沒有才建——鎖只包住找檔＋建檔這一小段，且每人只在第一次產生時拿一次。
// 不能整段包在鎖裡：Drive 上傳要好幾秒，尖峰時線上暫存、上傳登記等只等 10 秒的功能會等不到鎖而失敗。
// 覆蓋前比對送出時間：現有檔已經是更新的送出（比較慢的舊版產生晚到），就不覆蓋
function storeRecordPdf_(target, blob) {
  let folder = DriveApp.getFolderById(target.folderId);
  let existing = existingPdfFile_(folder, target.fileName, true);
  if(existing === null) {
    let lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      existing = existingPdfFile_(folder, target.fileName, true);
      if(existing === null) {
        let created = folder.createFile(blob);
        created.setDescription(target.description);
        return created;
      }
    } finally {
      lock.releaseLock();
    }
  }
  if(pdfTickOf_(existing.getDescription()) > target.tick) {
    return existing;
  }
  // supportsAllDrives：資料夾在共用雲端硬碟時，不帶這個參數 Drive API 會回 404
  Drive.Files.update({ description: target.description }, existing.getId(), blob, { supportsAllDrives: true });
  return existing;
}

// 檔案 ID → 連結：用 Drive 回的正式連結（需要時自帶 resourcekey 等參數），不自己拼網址。
// 範本裡的檔案欄用；檔案被刪或沒權限時不讓整份 PDF 失敗
function pdfFileUrl_(fileId) {
  try {
    return DriveApp.getFileById(fileId).getUrl();
  } catch (err) {
    console.warn('PDF file field url failed for ' + fileId + ': ' + err);
    return '（找不到檔案）';
  }
}

// 產生並存放，回傳檔案連結。先佔產生額度（超過丟 pdfThrottled 錯）才開始複製範本。
// ctx: { listRow, headers（要有 pos）, recordRow, rosterRow, pkey }
function generateRecordPdf_(ctx, target) {
  claimPdfGeneration_(target, (new Date()).getTime());
  let timeZone = Session.getScriptTimeZone();
  let valueMap = pdfValueMap_({
    headers: ctx.headers,
    recordRow: ctx.recordRow,
    rosterRow: ctx.rosterRow,
    listRow: ctx.listRow,
    pkey: ctx.pkey,
    formatTick: (ms) => Utilities.formatDate(new Date(ms), timeZone, 'yyyy/MM/dd HH:mm:ss'),
    formatDate: (date) => Utilities.formatDate(date, timeZone, 'yyyy/MM/dd'),
    fileUrl: pdfFileUrl_
  });
  let blob = renderRecordPdf_(target.templateId, valueMap, target.fileName);
  return storeRecordPdf_(target, blob).getUrl();
}

// 登入頁「取得我的 PDF」：認證與 mySubmitStatus_ 共用 readonlyAuthGate_（冷卻＋_logins 照走）。
// 現有檔是最新版（description 相同）就直接回連結；沒有檔（功能中途才開、送出時產生失敗）或
// 送出／範本有變才產生。回：認證不過 false／冷卻形狀；P 欄空 {pdfDisabled}；沒送出過 {noRecord}；
// 產生太頻繁 {pdfThrottled, retryMinutes}；產生失敗 {failed}；成功 {url, lastTick, generated}
function myRecordPdf(referSSID, recordSSID, auth) {
  return logged_('myRecordPdf', () => myRecordPdf_(referSSID, recordSSID, auth));
}

function myRecordPdf_(referSSID, recordSSID, auth) {
  let gate = readonlyAuthGate_(referSSID, recordSSID, auth);
  if(gate.response !== undefined) { return gate.response; }
  if(pdfTemplateOf_(gate.listRow) === "") { return { pdfDisabled: true }; }
  let recordArr = SpreadsheetApp.openById(recordSSID).getSheets()[0].getDataRange().getValues();
  let recordRow = latestRecordRowFor_(recordArr, gate.serverPkey);
  if(recordRow === null) { return { noRecord: true }; }
  let tick = parseInt(recordRow[0].toString(), 10);
  try {
    let target = pdfTarget_(referSSID, recordSSID, gate.listRow, gate.serverPkey, tick);
    let existing = existingPdfFile_(DriveApp.getFolderById(target.folderId), target.fileName, false);
    if(existing !== null && existing.getDescription() === target.description) {
      return { url: existing.getUrl(), lastTick: tick, generated: false };
    }
    let url = generateRecordPdf_({
      listRow: gate.listRow,
      headers: gate.headers,
      recordRow: recordRow,
      rosterRow: gate.rosterRow,
      pkey: gate.serverPkey
    }, target);
    return { url: url, lastTick: tick, generated: true };
  } catch (err) {
    if(err.pdfThrottled === true) {
      return { pdfThrottled: true, retryMinutes: err.retryMinutes };
    }
    console.error('myRecordPdf failed: ' + (err.stack || err));
    return { failed: true };
  }
}

// 純函數：紀錄表每個主鍵的最後一列（A 欄不是數字的列＝標題列，跳過）
function latestRecordRowsByPkey_(recordArr) {
  let latest = Object.create(null);
  for(let i=0; i<recordArr.length; i++) {
    if(isNaN(parseInt(recordArr[i][0].toString(), 10))) { continue; }
    let pkey = pkeyFromCell_(recordArr[i][2]).trim();
    if(pkey !== "") { latest[pkey] = recordArr[i]; }
  }
  return latest;
}

// 管理者手動工具：Apps Script 編輯器選這支按「執行」，把每份有開 PDF 的問卷、每人最後一次送出
// 對應的 PDF 連結印到執行紀錄——檔名是 HMAC，從資料夾看不出誰是誰，要靠這支對照。輸出含主鍵明文，
// 只有專案編輯者看得到執行紀錄。
// 編輯器只能執行沒有底線的函數，代價是 google.script.run 也叫得到它：所以開頭先擋「執行者必須是
// 部署帳號本人」（匿名存取時 getActiveUser 是空字串），而且什麼都不回傳給呼叫端
function listRecordPdfs() {
  let active = Session.getActiveUser().getEmail();
  if(active === "" || active !== Session.getEffectiveUser().getEmail()) {
    console.warn('listRecordPdfs 只允許部署帳號本人在 Apps Script 編輯器執行');
    return;
  }
  let folderId = pdfFolderId_();
  if(folderId === "") {
    console.log('未設定 pdfFolderID，沒有 PDF 可列');
    return;
  }
  let timeZone = Session.getScriptTimeZone();
  let secret = getPdfNameSecret_();
  // 資料夾整批讀一次（同名多檔取最早建立的，與 existingPdfFile_ 同規則），不逐人搜尋
  let byName = Object.create(null);
  let it = DriveApp.getFolderById(folderId).getFiles();
  while(it.hasNext()) {
    let file = it.next();
    if(file.isTrashed()) { continue; }
    let prev = byName[file.getName()];
    if(prev === undefined || file.getDateCreated().getTime() < prev.getDateCreated().getTime()) {
      byName[file.getName()] = file;
    }
  }
  let listArr = listValues_(SpreadsheetApp.openById(appProperties.getProperty('listSheetID')).getSheets()[0]);
  for(let i=1; i<listArr.length; i++) {
    let row = listArr[i];
    let templateId = pdfTemplateOf_(row);
    if(row[0].toString().trim() === "" || templateId === "") { continue; }
    let formName = row[0].toString().trim();
    let referSSID = row[1].toString().trim();
    let recordSSID = row[2].toString().trim();
    let templateUpdated;
    try {
      templateUpdated = DriveApp.getFileById(templateId).getLastUpdated().getTime();
    } catch (err) {
      console.log('【' + formName + '】範本打不開：' + err);
      continue;
    }
    let latest = latestRecordRowsByPkey_(SpreadsheetApp.openById(recordSSID).getSheets()[0].getDataRange().getValues());
    let lines = Object.keys(latest).map((pkey) => {
      let tick = parseInt(latest[pkey][0].toString(), 10);
      let file = byName[pdfFileName_(referSSID, recordSSID, pkey, secret)];
      let status = '尚未產生（本人在登入頁取得時會產生）';
      if(file !== undefined) {
        status = file.getUrl();
        if(file.getDescription() !== pdfDescription_(tick, templateId, templateUpdated)) {
          status += '（不是最後一次送出或目前範本的版本，本人下次取得時會重新產生）';
        }
      }
      return pkey + '\t' + Utilities.formatDate(new Date(tick), timeZone, 'yyyy/MM/dd HH:mm') + '\t' + status;
    });
    console.log('【' + formName + '】' + lines.length + ' 人\n' + lines.join('\n'));
  }
}

function maskString(str) {
  return str.replace(/(.{1})./g, "$1*");
}

// email 專用遮罩：只遮 @ 前的本地部分（保留頭尾各一字，中間換成 3 個 *），
// 網域原樣保留——例：johndoe@gmail.com → j***e@gmail.com。無 @ 或本地過短時退回頭字元 + ***
function maskEmail_(email) {
  let str = (email === undefined || email === null) ? "" : email.toString().trim();
  let at = str.indexOf("@");
  if(at <= 0) {
    return str.slice(0, 1) + "***";
  }
  let local = str.slice(0, at);
  let domain = str.slice(at); // 含 @
  if(local.length <= 2) {
    return local.slice(0, 1) + "***" + domain;
  }
  return local.slice(0, 1) + "***" + local.slice(-1) + domain;
}

// 依「數字優先、非數字退回字串序」比較（Phase 29）
// 班級／座號不保證是數字——通用問卷系統，可能是「甲」「三年一班」「A05」。
// _.toNumber('甲') 回 NaN，NaN 進 comparator 會讓排序結果未定義（比不排還亂），故一律走這支。
function compareNatural_(a, b) {
  let sa = (a === undefined || a === null) ? "" : a.toString().trim();
  let sb = (b === undefined || b === null) ? "" : b.toString().trim();
  let na = Number(sa);
  let nb = Number(sb);
  let aNum = sa !== "" && !isNaN(na);
  let bNum = sb !== "" && !isNaN(nb);
  if(aNum && bNum) {
    if(na !== nb) {
      return na - nb;
    }
    return sa.localeCompare(sb, 'zh-Hant'); // "01" 與 "1" 數值相同，退回字串序求穩定
  }
  if(aNum) {
    return -1; // 數字排在文字前
  }
  if(bNum) {
    return 1;
  }
  return sa.localeCompare(sb, 'zh-Hant');
}

// 名冊主鍵去重（去空白、丟空值）——分子分母的共同前處理。
// 紀錄表那一側的主鍵帶 📝 標記（pkeyCell_），一律剝掉再比；名冊不會有標記，剝了也不變
function pkeysOf_(rows, pos) {
  let keys = [];
  for(let i=0; i<rows.length; i++) {
    let val = pkeyFromCell_(rows[i][pos]).trim();
    if(val !== "") {
      keys.push(val);
    }
  }
  return _.uniq(keys);
}

// 一組（或全體）的填答率：分子取「名冊上有、而且填了」的交集
// ——原本 recordCount.length / referCount.length 的分子從未與名冊對照，
// 填完後被移出名冊的人會讓 rate > 100%（Phase 29 修正）
function rateOf_(referKeys, recordKeys) {
  let unfinished = _.difference(referKeys, recordKeys);
  let filled = referKeys.length - unfinished.length;
  let rate = referKeys.length > 0 ? Math.round((filled / referKeys.length) * 100) : 0;
  return { filled: filled, total: referKeys.length, rate: rate, unfinished: unfinished };
}

// 未完成者名單的顯示字串（隱私規則沿用舊版，不放寬）：
//   有座號欄 → 列座號（compareNatural_ 排序）＋ (未完成/應填)
//   無座號欄 → 3 人以內列遮罩主鍵、超過 3 人只給數字
function unfinishedLabel_(stat, referRows, pkeyPos, noPos) {
  if(stat.total > 0 && stat.unfinished.length === stat.total) {
    return "全體均未填寫";
  }
  if(stat.unfinished.length === 0) {
    return "已完成";
  }
  if(noPos !== undefined && noPos !== null) {
    let nos = [];
    for(let k=0; k<stat.unfinished.length; k++) {
      let hit = _.filter(referRows, (row) => {
        return row[pkeyPos].toString().trim() === stat.unfinished[k];
      });
      if(hit.length > 0) {
        nos.push(hit[0][noPos].toString().trim());
      }
    }
    nos.sort(compareNatural_);
    return nos.join(",") + " (" + stat.unfinished.length + "/" + stat.total + ")";
  }
  if(stat.unfinished.length <= 3) {
    let sorted = stat.unfinished.slice().sort(compareNatural_);
    let masked = [];
    for(let k=0; k<sorted.length; k++) {
      masked.push(maskString(sorted[k].toString())); // 先排原值再遮罩——排遮罩後的「王*明」沒有意義
    }
    return masked.join(",");
  }
  return stat.unfinished.length + "/" + stat.total + "（超過3人不顯示名單）";
}

// 填答率統計（Phase 29 改寫）
//
// 回傳物件（原本回陣列，唯一消費者是 StatDialog）：
//   { mode: 'grouped', filled, total, rate, groups: [{classno, filled, total, rate, unfinished}, ...] }
//   { mode: 'overall', filled, total, rate, groups: [] }   ← 名冊無 G 型欄
//
// 成本：refer 只讀一次（headers 與資料列共用同一份，原本 getHeaders 內部還會再讀一次）、
// record 只讀 C:E 三欄（紀錄列可能有幾十欄含長文字，只用得到主鍵與組別）。
function compareSheets(referSSID, recordSSID) {
  let referSS = SpreadsheetApp.openById(referSSID);
  let referSheet = referSS.getSheets()[0];
  let referArr = referSheet.getDataRange().getValues();
  let headers = getHeadersFrom_(referArr, referSSID);

  let pkeyColumns = _.filter(headers, (header) => {
    return /P/.test(header.type);
  });
  let empty = { mode: 'overall', filled: 0, total: 0, rate: 0, groups: [] };
  if(pkeyColumns.length === 0) {
    return empty; // 沒有主鍵欄＝認不出誰是誰，填答率算不了
  }
  let pkeyPos = pkeyColumns[0].pos;

  // 名冊資料列從第 9 列（索引 8）起——前 8 列是欄位定義。
  // 原本是 splice(0,7)，少切一列會把第 8 列（nullable 定義列）當成名冊資料（Phase 29 修正）
  let referRows = referArr.slice(8);

  // 紀錄列結構：[A]時間 [B]accept [C]主鍵 [D]簽名 [E]組別（見 writeRecord 的 pureData）
  // 只讀 C:E → recordRow[0]=主鍵、recordRow[2]=組別
  let recordSS = SpreadsheetApp.openById(recordSSID);
  let recordSheet = recordSS.getSheets()[0];
  let recordLastRow = recordSheet.getLastRow();
  let recordRows = recordLastRow > 0 ? recordSheet.getRange(1, 3, recordLastRow, 3).getValues() : [];

  let groupColumns = _.filter(headers, (header) => {
    return /G/.test(header.type);
  });
  if(groupColumns.length === 0) {
    // 總體模式：有 P 欄就算得出總填答率，但沒有分組＝沒有未完成者名單可列
    let stat = rateOf_(pkeysOf_(referRows, pkeyPos), pkeysOf_(recordRows, 0));
    return { mode: 'overall', filled: stat.filled, total: stat.total, rate: stat.rate, groups: [] };
  }

  let groupPos = groupColumns[0].pos;
  let groupNos = _.filter(groupColumns, (header) => {
    return /N/.test(header.format);
  });
  let noPos = groupNos.length > 0 ? groupNos[0].pos : undefined;

  let groups = [];
  for(let i=0; i<referRows.length; i++) {
    let name = referRows[i][groupPos].toString().trim();
    if(name !== "") {
      groups.push(name);
    }
  }
  groups = _.uniq(groups);
  groups.sort(compareNatural_);

  let result = [];
  let totalFilled = 0;
  let totalCount = 0;
  for(let i=0; i<groups.length; i++) {
    let referTemp = _.filter(referRows, (row) => {
      return row[groupPos].toString().trim() === groups[i];
    });
    let recordTemp = _.filter(recordRows, (row) => {
      return row[2].toString().trim() === groups[i];
    });
    let stat = rateOf_(pkeysOf_(referTemp, pkeyPos), pkeysOf_(recordTemp, 0));
    totalFilled += stat.filled;
    totalCount += stat.total;
    result.push({
      classno: groups[i],
      filled: stat.filled,
      total: stat.total,
      rate: stat.rate,
      unfinished: unfinishedLabel_(stat, referTemp, pkeyPos, noPos)
    });
  }
  return {
    mode: 'grouped',
    filled: totalFilled,
    total: totalCount,
    // 總填答率＝sum(已填)/sum(應填)，不是各組 rate 的平均
    // ——各組應填人數不同，直接平均會系統性高估（Phase 29 修正）
    rate: totalCount > 0 ? Math.round((totalFilled / totalCount) * 100) : 0,
    groups: result
  };
}

// 邀請信裡的網站網址（ScriptProperties siteUrl）；沒設或不是 http(s) 網址回空字串＝信裡不放
function siteUrl_() {
  let url = (appProperties.getProperty('siteUrl') || '').toString().trim();
  return /^https?:\/\/\S+$/.test(url) ? url : "";
}

function getScriptURL() {
  return ScriptApp.getService().getUrl();
}

function formatDetector(format, type, column) {
  if((new RegExp(type)).test(column.type)) {
    if((new RegExp(format)).test(column.format)) {
      return true;
    }
  }
  return false;
}
// ===== 管理者手動工具：一次補齊 ScriptProperties（移植到新部署用） =====
// Apps Script 編輯器選 setupScriptProperties 按「執行」，不掛觸發器。只補「還沒設（沒有或空白）」的項目，
// 已有值一律不動，重跑安全。三把密鑰各自首次使用時自動生成、loginScanCursor 由 scanLoginLog 維護，這支都不碰——
// 尤其 draftEncSecret／pdfNameSecret 不能被蓋掉（見 README 機密表）。
// 沒有合理預設值的項目（試算表/資料夾 ID、信箱、標題…）不寫空值佔位，只在執行紀錄列出提醒手動填。
// 預設值一律引用讀取端的同一組常數，補上去之後行為和沒設時完全一樣（有測試鎖）。
// 新增 ScriptProperty 時要登記進下面三份清單之一，否則 tests/setupScriptProperties.test.js 會失敗。
function scriptPropertyDefaults_() {
  return {
    inviteTtlMinutes: INVITE_TTL_DEFAULT_MINUTES,
    draftRebuildMinRows: 0,
    fileLogRetentionDays: FILE_LOG_RETENTION_DEFAULT_DAYS,
    loginFailMax: LOGIN_FAIL_MAX_DEFAULT,
    loginCooldownMinutes: LOGIN_COOLDOWN_MINUTES_DEFAULT,
    scanAlertThreshold: SCAN_ALERT_THRESHOLD_DEFAULT,
    scanAlertWindowMinutes: SCAN_ALERT_WINDOW_MINUTES_DEFAULT,
    scanAlertCooldownMinutes: SCAN_ALERT_COOLDOWN_MINUTES_DEFAULT,
    loginScanFailThreshold: LOGIN_SCAN_FAIL_THRESHOLD_DEFAULT,
    loginScanDistinctThreshold: LOGIN_SCAN_DISTINCT_THRESHOLD_DEFAULT,
    pdfGenMax: PDF_GEN_MAX_DEFAULT,
    pdfGenWindowMinutes: PDF_GEN_WINDOW_MINUTES_DEFAULT,
    postCodeMax: POST_CODE_MAX_DEFAULT,
    postCodeWindowMinutes: POST_CODE_WINDOW_MINUTES_DEFAULT,
    loadingGameDefault: 1,
    progressFeedEnabled: 0
  };
}

function scriptPropertyManual_() {
  return {
    listSheetID: '必填：問卷列表試算表 ID',
    systemTitle: '必填：系統標題（瀏覽器分頁標題、信件主旨前綴）',
    siteUrl: '選填：問卷網站網址，放進簽名邀請信（未設＝信裡不附網址）',
    draftSheetID: '選填：暫存試算表 ID（線上暫存、簽名邀請、登入/上傳/寄信稽核；永不對外分享）',
    universalStorageID: '有檔案上傳欄才要：上傳檔的預設 Drive 資料夾 ID',
    pdfFolderID: '有問卷開輸出 PDF 才要：PDF 存放資料夾 ID',
    postCodeAPI: '有地址欄才要：地址查詢 API 前綴 URL',
    postCodeKey: '地址查詢 API 要驗證才要：金鑰（以 Authorization: Bearer 標頭送出；未設＝不送）',
    announcement: '選填：問卷列表頁公告（Markdown）',
    securityAlertEmail: '建議設：登入掃描警報收件信箱（未設寄觸發器擁有者）',
    draftBackupFolderID: '要跑 rebuildDraftSpreadsheet 才要：備份資料夾 ID',
    boardFeedToken: '要開電子紙看板饋送（?feed=board）才要：至少 32 字元的隨機權杖（未設＝端點關閉，不會自動生成）',
    progressFeedToken: '要開闖關進度饋送（?feed=progress）才要，另外 progressFeedEnabled 要填 1：至少 32 字元的隨機金鑰，不要跟 boardFeedToken 相同（未設＝端點關閉，不會自動生成）'
  };
}

function scriptPropertySystemManaged_() {
  return ['jwtSecret', 'draftEncSecret', 'pdfNameSecret', 'loginScanCursor'];
}

// 純函數（可 vitest）：existing＝getProperties() 的物件 → 要補哪些、哪些保留、哪些還得手動填
function scriptPropertySetupPlan_(existing) {
  let isBlank = (key) => existing[key] === undefined || existing[key] === null || existing[key].toString().trim() === "";
  let defaults = scriptPropertyDefaults_();
  let manual = scriptPropertyManual_();
  let fill = {};
  let kept = [];
  Object.keys(defaults).forEach((key) => {
    if(isBlank(key)) {
      fill[key] = String(defaults[key]);
    } else {
      kept.push(key);
    }
  });
  let missing = Object.keys(manual).filter((key) => isBlank(key));
  return { fill: fill, kept: kept, missing: missing };
}

// 同 listRecordPdfs：編輯器只能執行沒有底線的函數，代價是 google.script.run 也叫得到它，
// 所以開頭先擋「執行者必須是部署帳號本人」，而且什麼都不回傳給呼叫端
function setupScriptProperties() {
  let active = Session.getActiveUser().getEmail();
  if(active === "" || active !== Session.getEffectiveUser().getEmail()) {
    console.warn('setupScriptProperties 只允許部署帳號本人在 Apps Script 編輯器執行');
    return;
  }
  let plan = scriptPropertySetupPlan_(appProperties.getProperties());
  let fillKeys = Object.keys(plan.fill);
  if(fillKeys.length > 0) {
    appProperties.setProperties(plan.fill, false);
  }
  let manual = scriptPropertyManual_();
  let lines = [];
  lines.push('已補上預設值（' + fillKeys.length + ' 項）：' + (fillKeys.length > 0 ? fillKeys.map((key) => key + '=' + plan.fill[key]).join('、') : '無'));
  lines.push('已有值、沒動（' + plan.kept.length + ' 項）：' + (plan.kept.length > 0 ? plan.kept.join('、') : '無'));
  lines.push('還沒設、要手動填（' + plan.missing.length + ' 項）：' + (plan.missing.length > 0 ? '' : '無'));
  plan.missing.forEach((key) => {
    lines.push('  ' + key + '　' + manual[key]);
  });
  lines.push('自動生成／系統維護、這支不碰：' + scriptPropertySystemManaged_().join('、'));
  console.log(lines.join('\n'));
}
