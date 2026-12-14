// 號碼欄（Phase 33）：第一份問卷送出時發號、第二份問卷帶入＋沒號碼不讓登入（連鎖問卷）。
// 以 new Function 載入 Code.js 並 stub GAS 全域（比照 fileSentinel／mySubmitStatus 的載入模式）。
// 守的規則：
//   1. 號碼＝發號日 MMDD＋當日流水號，每天從 1 開始；同一份問卷同一個人只發一次（不回收、不重發）
//   2. 號碼由伺服器產生，前端傳什麼都不理；被擋下的送出不會用掉號碼
//   3. 帶入欄查不到號碼：登入擋（而且要在身分驗證通過之後才查）、送出也擋
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHmac, createHash } from 'node:crypto';
import _ from 'lodash';

const source = readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8');

const A_REFER = 'A_REFER_ID';
const A_RECORD = 'A_RECORD_ID';
const B_REFER = 'B_REFER_ID';
const B_RECORD = 'B_RECORD_ID';
const PW = { S001: 'pw1', S002: 'pw2', S003: 'pw3' };
const DAY = 24 * 60 * 60 * 1000;

function toBuffer(data) {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  return Buffer.from(data.map((b) => b & 0xff));
}

// 測試用「腳本時區」一律 UTC，算出來的發號日才固定
function dayOf(ms) {
  return new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
}

function roster() {
  return Object.keys(PW).map((pkey) => [pkey, PW[pkey], '', '']);
}
// 第一份問卷：uid(主鍵) pw(認證) name(F-T，必填) tk(C-K 發號欄)
const aReferRows = [
  ['uid', 'pw', 'name', 'tk'],
  ['帳號', '密碼', '姓名', '號碼'],
  ['P', 'A', 'F', 'C'],
  ['T', 'T', 'T', 'K'],
  ['', '', '', ''],
  ['', '', '', ''],
  ['', '', 'M', ''],
  ['', '', '', ''],
  ...roster(),
];
// 第二份問卷（程序單）：uid pw step(F-T) tk(C-K 帶入欄，content＝第一份的 referSSID)
const bReferRows = [
  ['uid', 'pw', 'step', 'tk'],
  ['帳號', '密碼', '第一關', '號碼'],
  ['P', 'A', 'F', 'C'],
  ['T', 'T', 'T', 'K'],
  ['', '', '', ''],
  ['', '', '', A_REFER],
  ['', '', '', ''],
  ['', '', '', ''],
  ...roster(),
];

function listRow(name, refer, record) {
  const row = new Array(15).fill('');
  row[0] = name;
  row[1] = refer;
  row[2] = record;
  row[3] = Date.now() + 30 * DAY;
  row[10] = '登入失敗提示';
  row[12] = 'admin@example.com';
  row[13] = '是';
  return row;
}

function makeSheet(rows) {
  return {
    rows,
    getLastRow: () => rows.length,
    getLastColumn: () => rows.reduce((m, r) => Math.max(m, r.length), 0),
    getDataRange: () => ({ getValues: () => rows.map((r) => [...r]) }),
    getRange: (row, col, numRows, numCols) => ({
      getValues: () =>
        rows.slice(row - 1, row - 1 + numRows).map((r) => {
          const out = [...r].slice(col - 1, col - 1 + numCols);
          while (out.length < numCols) out.push('');
          return out;
        }),
    }),
    appendRow: (row) => rows.push([...row]),
    setFrozenRows: () => {},
  };
}

function loadGas({ draftEnabled = true, lockFails = false, ticketRows = null } = {}) {
  const store = {
    jwtSecret: 'unit-test-secret',
    draftEncSecret: 'unit-test-draft-secret',
    listSheetID: 'LIST_SHEET_ID',
    universalStorageID: 'STORAGE_FOLDER_ID',
    systemTitle: '測試系統',
  };
  if (draftEnabled) store.draftSheetID = 'DRAFT_SHEET_ID';

  // 暫存試算表：分頁按名稱建，第一次寫入才出現（比照真實 insertSheet）
  const draftSheets = {};
  if (ticketRows !== null) draftSheets._tickets = makeSheet(ticketRows);
  const records = { [A_RECORD]: [], [B_RECORD]: [] };
  const lists = [listRow('報名問卷', A_REFER, A_RECORD), listRow('闖關程序單', B_REFER, B_RECORD)];

  const fakeSpreadsheetApp = {
    openById: (id) => {
      if (id === 'DRAFT_SHEET_ID') {
        return {
          getSheetByName: (name) => draftSheets[name] || null,
          insertSheet: (name) => {
            draftSheets[name] = makeSheet([]);
            return draftSheets[name];
          },
        };
      }
      if (id === A_REFER || id === B_REFER) {
        const rows = id === A_REFER ? aReferRows : bReferRows;
        return { getSheets: () => [{ getDataRange: () => ({ getValues: () => rows }) }] };
      }
      if (id in records) {
        return { getSheets: () => [makeSheet(records[id])] };
      }
      return {
        getSheets: () => [{ getMaxColumns: () => 15, getRange: () => ({ getValues: () => lists.map((r) => [...r]) }) }],
      };
    },
  };
  const fakeUtilities = {
    computeHmacSha256Signature: (data, key) => {
      const digest = createHmac('sha256', key).update(data).digest();
      return [...digest].map((b) => (b > 127 ? b - 256 : b));
    },
    DigestAlgorithm: { SHA_256: 'sha256' },
    computeDigest: (alg, str) =>
      [...createHash(alg).update(str, 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)),
    base64EncodeWebSafe: (data) => toBuffer(data).toString('base64url'),
    base64DecodeWebSafe: (str) => [...Buffer.from(str, 'base64url')],
    base64Encode: (data) => toBuffer(data).toString('base64'),
    base64Decode: (str) => [...Buffer.from(str, 'base64')],
    getUuid: () => '00000000-0000-4000-8000-000000000001',
    newBlob: (bytes, type, name) => ({
      getBytes: () => bytes,
      getContentType: () => type,
      getName: () => name,
      getDataAsString: () => toBuffer(bytes).toString('utf8'),
    }),
    formatDate: (date, tz, fmt) => {
      if (fmt !== 'yyyyMMdd') throw new Error('unexpected format ' + fmt);
      return dayOf(date.getTime());
    },
  };
  const fakeDriveApp = {
    getFileById: (id) => ({ getUrl: () => 'https://drive.example/view/' + id }),
    searchFiles: () => ({ hasNext: () => false }),
  };
  const cacheMap = new Map();
  const factory = new Function(
    'LodashGS',
    'PropertiesService',
    'Utilities',
    'SpreadsheetApp',
    'DriveApp',
    'LockService',
    'MailApp',
    'ScriptApp',
    'Session',
    'CacheService',
    `${source}\n;return {
      issueToken_, writeRecord_, readRecord_, mySubmitStatus_, pdfValueMap_,
      formatTicket_, findTicket_, nextTicketSeq_, getHeaders, TICKET_HEADER
    };`
  );
  const gas = factory(
    { load: () => _ },
    {
      getScriptProperties: () => ({
        getProperty: (key) => (key in store ? store[key] : null),
        setProperty: (key, value) => {
          store[key] = value;
        },
      }),
    },
    fakeUtilities,
    fakeSpreadsheetApp,
    fakeDriveApp,
    {
      getScriptLock: () => ({
        waitLock: () => {
          if (lockFails) throw new Error('Lock timeout');
        },
        releaseLock: () => {},
      }),
    },
    { getRemainingDailyQuota: () => 0, sendEmail: () => {} },
    { getService: () => ({ getUrl: () => 'https://script.example/exec' }) },
    { getActiveUser: () => ({ getEmail: () => '' }), getScriptTimeZone: () => 'UTC' },
    {
      getScriptCache: () => ({
        get: (k) => (cacheMap.has(k) ? cacheMap.get(k) : null),
        put: (k, v) => cacheMap.set(k, String(v)),
        remove: (k) => cacheMap.delete(k),
      }),
    }
  );
  const ticketRowsNow = () => (draftSheets._tickets ? draftSheets._tickets.rows : []);
  return { gas, records, ticketRowsNow };
}

function authOf(pkey, pw = PW[pkey]) {
  return [
    { id: 'uid', value: pkey },
    { id: 'pw', value: pw },
  ];
}
// 前端送出的 columnDB（F|C|G）：故意在號碼欄塞一個假號碼，驗證伺服器不理它
function submitA(gas, pkey, { name = '王小明' } = {}) {
  const token = gas.issueToken_(A_REFER, pkey, Date.now());
  return gas.writeRecord_(A_REFER, A_RECORD, token, [{ id: 'name', value: name }, { id: 'tk', value: '9999-999' }], true, [], '');
}
function submitB(gas, pkey) {
  const token = gas.issueToken_(B_REFER, pkey, Date.now());
  return gas.writeRecord_(B_REFER, B_RECORD, token, [{ id: 'step', value: '完成' }, { id: 'tk', value: '9999-999' }], true, [], '');
}
const today = () => dayOf(Date.now());
const ticketToday = (seq) => today().slice(4) + '-' + String(seq).padStart(3, '0');
// 紀錄列：A 時間、B accept、C 主鍵、D 簽名、E 分組、F 起依欄位順序（tk 是第 4 欄 → 索引 8）
const TK_CELL = 8;

describe('純函數：號碼格式與流水號', () => {
  const { gas } = loadGas();

  it('formatTicket_：MMDD-流水號補滿 3 位，超過 999 照長；發號日被 Sheets 讀回成數字也一樣', () => {
    expect(gas.formatTicket_('20261214', 5)).toBe('1214-005');
    expect(gas.formatTicket_(20261214, 1000)).toBe('1214-1000');
  });

  it('nextTicketSeq_：同一份問卷、同一天取最大值＋1；別的問卷、別天不算', () => {
    const rows = [
      gas.TICKET_HEADER,
      [1, A_REFER, '📝S001', 'tk', 20261214, 1],
      [2, A_REFER, '📝S002', 'tk', 20261214, 7],
      [3, B_REFER, '📝S003', 'tk', 20261214, 50],
      [4, A_REFER, '📝S003', 'tk', 20261213, 90],
    ];
    expect(gas.nextTicketSeq_(rows, A_REFER, '20261214')).toBe(8);
    expect(gas.nextTicketSeq_(rows, A_REFER, '20261215')).toBe(1);
  });

  it('findTicket_：主鍵帶 📝 也對得上；同一人有兩列時取第一次發的', () => {
    const rows = [
      gas.TICKET_HEADER,
      [1, A_REFER, '📝011', 'tk', 20261213, 3],
      [2, A_REFER, '📝011', 'tk', 20261214, 9],
    ];
    expect(gas.findTicket_(rows, A_REFER, '011')).toBe('1213-003');
    expect(gas.findTicket_(rows, B_REFER, '011')).toBe(null);
  });
});

describe('第一份問卷送出時發號', () => {
  it('依送出順序發 001、002；號碼寫進紀錄（帶 📝）並回給前端；前端塞的假號碼不理', () => {
    const { gas, records } = loadGas();
    const r1 = submitA(gas, 'S001');
    const r2 = submitA(gas, 'S002');
    expect(r1.status).toBe(true);
    expect(r1.ticket).toBe(ticketToday(1));
    expect(r2.ticket).toBe(ticketToday(2));
    expect(records[A_RECORD][0][TK_CELL]).toBe('📝' + ticketToday(1));
    expect(records[A_RECORD][1][TK_CELL]).toBe('📝' + ticketToday(2));
  });

  it('同一個人重新送出拿到原本的號碼，_tickets 不多一列', () => {
    const { gas, ticketRowsNow } = loadGas();
    submitA(gas, 'S001');
    submitA(gas, 'S002');
    const again = submitA(gas, 'S001');
    expect(again.ticket).toBe(ticketToday(1));
    expect(ticketRowsNow().length).toBe(3); // 表頭＋兩個人
  });

  it('每天從 1 開始：昨天發到 40 號，今天第一個人還是 001', () => {
    const yesterday = dayOf(Date.now() - DAY);
    const { gas } = loadGas({
      ticketRows: [[...['h', 'h', 'h', 'h', 'h', 'h']], [Date.now() - DAY, A_REFER, '📝S003', 'tk', yesterday, 40]],
    });
    expect(submitA(gas, 'S001').ticket).toBe(ticketToday(1));
  });

  it('號碼不回收：昨天拿過號的人今天重送，還是昨天那個號碼', () => {
    const yesterday = dayOf(Date.now() - DAY);
    const { gas } = loadGas({
      ticketRows: [['h', 'h', 'h', 'h', 'h', 'h'], [Date.now() - DAY, A_REFER, '📝S001', 'tk', yesterday, 40]],
    });
    expect(submitA(gas, 'S001').ticket).toBe(yesterday.slice(4) + '-040');
  });

  it('被擋下的送出不會用掉號碼（必填沒填）', () => {
    const { gas, ticketRowsNow } = loadGas();
    const blocked = submitA(gas, 'S001', { name: '' });
    expect(blocked.status).toBe(false);
    expect(blocked.ticket).toBe('');
    expect(ticketRowsNow().length).toBe(0);
    expect(submitA(gas, 'S002').ticket).toBe(ticketToday(1));
  });

  it('暫存試算表沒設：整筆擋下，不會變成沒有號碼的紀錄', () => {
    const { gas, records } = loadGas({ draftEnabled: false });
    const r = submitA(gas, 'S001');
    expect(r.status).toBe(false);
    expect(r.errorLog.join('')).toContain('號碼功能沒有啟用');
    expect(records[A_RECORD].length).toBe(0);
  });

  it('拿不到發號的鎖：擋下並請使用者再按一次', () => {
    const { gas, records } = loadGas({ lockFails: true });
    const r = submitA(gas, 'S001');
    expect(r.status).toBe(false);
    expect(r.errorLog.join('')).toContain('取號的人太多');
    expect(records[A_RECORD].length).toBe(0);
  });
});

describe('第二份問卷：帶入號碼＋沒號碼不讓登入', () => {
  it('沒完成第一份：身分正確也不讓登入，回 ticketRequired 與第一份的名稱，不發 token', () => {
    const { gas } = loadGas();
    const res = gas.readRecord_(B_REFER, B_RECORD, authOf('S001'));
    expect(res).toEqual({ ticketRequired: true, sourceName: '報名問卷' });
  });

  it('密碼錯：照一般登入失敗回 false，不透露這個人有沒有號碼', () => {
    const { gas } = loadGas();
    expect(gas.readRecord_(B_REFER, B_RECORD, authOf('S001', 'wrong'))).toBe(false);
  });

  it('完成第一份後可以登入，號碼欄顯示第一份發的號碼', () => {
    const { gas } = loadGas();
    submitA(gas, 'S002');
    submitA(gas, 'S001');
    const res = gas.readRecord_(B_REFER, B_RECORD, authOf('S001'));
    expect(typeof res.token).toBe('string');
    const tk = res.headers.find((h) => h.id === 'tk');
    expect(tk.savedContent).toBe(ticketToday(2));
  });

  it('第一份登入時看得到自己的號碼（送出前是空的）', () => {
    const { gas } = loadGas();
    let res = gas.readRecord_(A_REFER, A_RECORD, authOf('S001'));
    expect(res.headers.find((h) => h.id === 'tk').savedContent).toBe('');
    submitA(gas, 'S001');
    res = gas.readRecord_(A_REFER, A_RECORD, authOf('S001'));
    expect(res.headers.find((h) => h.id === 'tk').savedContent).toBe(ticketToday(1));
  });

  it('送出第二份：寫進第一份發的號碼，不另外發號', () => {
    const { gas, records, ticketRowsNow } = loadGas();
    submitA(gas, 'S001');
    const r = submitB(gas, 'S001');
    expect(r.status).toBe(true);
    expect(r.ticket).toBe(ticketToday(1));
    expect(records[B_RECORD][0][TK_CELL]).toBe('📝' + ticketToday(1));
    expect(ticketRowsNow().length).toBe(2); // 表頭＋第一份發的那一個
  });

  it('送出第二份時再擋一次：繞過登入直接送（拿得到 token）也寫不進去', () => {
    const { gas, records } = loadGas();
    const r = submitB(gas, 'S001');
    expect(r.status).toBe(false);
    expect(r.errorLog.join('')).toContain('請先完成「報名問卷」取得號碼');
    expect(records[B_RECORD].length).toBe(0);
  });

  it('暫存試算表沒設：第二份一律不讓登入（無法確認有沒有號碼）', () => {
    const { gas } = loadGas({ draftEnabled: false });
    expect(gas.readRecord_(B_REFER, B_RECORD, authOf('S001')).ticketRequired).toBe(true);
  });
});

describe('查詢與 PDF 都拿得到號碼', () => {
  it('mySubmitStatus_ 回 tickets（沒拿過號是空陣列）', () => {
    const { gas } = loadGas();
    expect(gas.mySubmitStatus_(A_REFER, A_RECORD, authOf('S001')).tickets).toEqual([]);
    submitA(gas, 'S001');
    expect(gas.mySubmitStatus_(A_REFER, A_RECORD, authOf('S001')).tickets).toEqual([
      { name: '號碼', number: ticketToday(1) },
    ]);
  });

  it('pdfValueMap_：{{tk}} 換成紀錄列上的號碼（去掉 📝）', () => {
    const { gas, records } = loadGas();
    submitA(gas, 'S001');
    const map = gas.pdfValueMap_({
      headers: gas.getHeaders(A_REFER),
      recordRow: records[A_RECORD][0],
      rosterRow: aReferRows[8],
      listRow: listRow('報名問卷', A_REFER, A_RECORD),
      pkey: 'S001',
      formatDate: (d) => String(d),
      formatTick: (t) => String(t),
      fileUrl: (id) => id,
    });
    expect(map.tk.text).toBe(ticketToday(1));
  });
});
