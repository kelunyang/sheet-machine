// 簽名欄位（Phase 32，程序單）：問卷列表 Q 欄「簽名模式」＝寬鬆／嚴格時，對照表單的 C-W 欄就是簽名的位置。
// 以 new Function 載入 Code.js 並 stub GAS 全域（比照 ticket.test.js 的載入模式）。
// 守的規則：
//   1. 每個簽名只擔保自己那一段（上一個簽名欄之後到自己）：簽名時記下那一段答案的雜湊，送出時比對，
//      改了別段不影響這一關，改了這一段就擋下
//   2. 清除簽名只清這一關，下面已簽的關不受影響
//   3. 嚴格模式要照順序簽（上一關沒簽，這一關不能簽，也不能寄遠端邀請）；寬鬆不限
//   4. 簽名檔 fileID 由伺服器從 _invites 查出寫進簽名欄自己的格子，前端傳什麼都不理
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHmac, createHash } from 'node:crypto';
import _ from 'lodash';

const source = readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8');

const REFER = 'SIGN_REFER_ID';
const RECORD = 'SIGN_RECORD_ID';
const DAY = 24 * 60 * 60 * 1000;
const PNG = 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64');

function toBuffer(data) {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  return Buffer.from(data.map((b) => b & 0xff));
}

// 程序單：uid(主鍵) pw(認證) q1 → w1(第一關簽名) → q2 → w2(第二關簽名) → q3（沒有人擔保的尾段）
const referRows = [
  ['uid', 'pw', 'q1', 'w1', 'q2', 'w2', 'q3'],
  ['帳號', '密碼', '請假日期', '導師簽名', '請假事由', '主任簽名', '備註'],
  ['P', 'A', 'F', 'C', 'F', 'C', 'F'],
  ['T', 'T', 'T', 'W', 'T', 'W', 'T'],
  ['', '', '', '', '', '', ''],
  ['', '', '', '請確認上方日期無誤', '', '', ''],
  ['', '', 'M', '', '', '', ''],
  ['', '', '', '', '', '', ''],
  ['S001', 'pw1', '', '', '', '', ''],
];
// 紀錄列：A 時間、B accept、C 主鍵、D 簽名、E 分組、F 起依欄位順序
const CELL = { q1: 7, w1: 8, q2: 9, w2: 10, q3: 11 };

function listRow(mode, { signatures = '', dueDate } = {}) {
  const row = new Array(17).fill('');
  row[0] = '請假程序單';
  row[1] = REFER;
  row[2] = RECORD;
  row[3] = dueDate === undefined ? Date.now() + 30 * DAY : dueDate;
  row[4] = row[3] + 14 * DAY;
  row[6] = signatures;
  row[11] = '是';
  row[12] = 'admin@example.com';
  row[13] = '是';
  row[16] = mode;
  return row;
}

function makeSheet(rows) {
  return {
    rows,
    getLastRow: () => rows.length,
    getLastColumn: () => rows.reduce((m, r) => Math.max(m, r.length), 0),
    getMaxColumns: () => 26,
    getDataRange: () => ({ getValues: () => rows.map((r) => [...r]) }),
    getRange: (row, col, numRows = 1, numCols = 1) => ({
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

function loadGas({ mode = '寬鬆', draftEnabled = true, signatures = '' } = {}) {
  const store = {
    jwtSecret: 'unit-test-secret',
    draftEncSecret: 'unit-test-draft-secret',
    listSheetID: 'LIST_SHEET_ID',
    universalStorageID: 'STORAGE_FOLDER_ID',
    systemTitle: '測試系統',
  };
  if (draftEnabled) store.draftSheetID = 'DRAFT_SHEET_ID';
  const draftSheets = {};
  const records = { [RECORD]: [] };
  // 第 1 列是問卷列表的表頭（getQList_ 從第 2 列讀）
  const lists = [new Array(17).fill('表頭'), listRow(mode, { signatures })];
  const trashed = [];
  const sentEmails = [];
  let fileSeq = 0;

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
      if (id === REFER) {
        return { getSheets: () => [{ getDataRange: () => ({ getValues: () => referRows }) }] };
      }
      if (id === RECORD) {
        return { getSheets: () => [makeSheet(records[RECORD])] };
      }
      return {
        getSheets: () => [
          { getMaxColumns: () => 17, getRange: () => ({ getValues: () => lists.map((r) => [...r]) }) },
        ],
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
    getUuid: () => '00000000-0000-4000-8000-00000000000' + (fileSeq % 10),
    newBlob: (bytes, type, name) => ({
      getBytes: () => bytes,
      getContentType: () => type,
      getName: () => name,
      getDataAsString: () => toBuffer(bytes).toString('utf8'),
    }),
  };
  const fakeDriveApp = {
    getFolderById: () => ({
      createFile: () => {
        fileSeq += 1;
        const id = 'SIGNFILE' + fileSeq;
        return { getId: () => id, setName: () => {}, getUrl: () => 'https://drive.example/' + id };
      },
    }),
    getFileById: (id) => ({
      getUrl: () => 'https://drive.example/' + id,
      setTrashed: () => trashed.push(id),
      getBlob: () => ({ getContentType: () => 'image/png', getBytes: () => [1, 2, 3] }),
    }),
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
      issueToken_, writeRecord_, saveFieldSignature, sendInvite, revokeInvite, listInvites,
      signModeOf_, signSegmentIds_, signSegmentHash_, signValueMapOf_, getHeaders, getQList_,
      pdfValueMap_, LOCAL_SIGN_TOKEN, INVITE_HEADER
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
    { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    {
      getRemainingDailyQuota: () => 100,
      sendEmail: (...args) => sentEmails.push(args),
    },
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
  const token = gas.issueToken_(REFER, 'S001', Date.now());
  const inviteRows = () => (draftSheets._invites ? draftSheets._invites.rows : []);
  return { gas, token, records, inviteRows, trashed, sentEmails, lists };
}

// 前端送出的 columnDB 形狀（{id, value}）；簽名欄故意塞假的 fileID，驗證伺服器不理它
function answers(overrides = {}) {
  const base = { q1: '12/20', q2: '家裡有事', q3: '' };
  const values = { ...base, ...overrides };
  return [
    { id: 'q1', value: values.q1 },
    { id: 'w1', value: 'EVIL_FILE_ID' },
    { id: 'q2', value: values.q2 },
    { id: 'w2', value: 'EVIL_FILE_ID' },
    { id: 'q3', value: values.q3 },
  ];
}
const sign = (env, columnID, values = answers()) =>
  env.gas.saveFieldSignature(REFER, RECORD, env.token, columnID, PNG, values);
const submit = (env, values = answers()) =>
  env.gas.writeRecord_(REFER, RECORD, env.token, values, true, [], '');
const statusOf = (env, columnID) => {
  const found = _.find(env.gas.listInvites(REFER, RECORD, env.token).invites, { signName: columnID });
  return found === undefined ? 'none' : found.status;
};

describe('純函數', () => {
  const { gas } = loadGas();

  it('signModeOf_：只認寬鬆／嚴格，空白、舊表沒有 Q 欄、看不懂的值都當傳統', () => {
    const row = (q) => {
      const r = new Array(17).fill('');
      r[16] = q;
      return r;
    };
    expect(gas.signModeOf_(row('寬鬆'))).toBe('寬鬆');
    expect(gas.signModeOf_(row(' 嚴格 '))).toBe('嚴格');
    expect(gas.signModeOf_(row(''))).toBe('傳統');
    expect(gas.signModeOf_(row('傳統'))).toBe('傳統');
    expect(gas.signModeOf_(row('嚴'))).toBe('傳統');
    expect(gas.signModeOf_(new Array(16).fill(''))).toBe('傳統');
  });

  it('signSegmentIds_：每一關只擔保上一個簽名欄之後到自己之間的作答欄', () => {
    const headers = gas.getHeaders(REFER);
    expect(gas.signSegmentIds_(headers, 'w1')).toEqual(['q1']);
    expect(gas.signSegmentIds_(headers, 'w2')).toEqual(['q2']);
    expect(gas.signSegmentIds_(headers, 'q1')).toBe(null);
  });

  it('signSegmentHash_：數字 5 與字串 "5"、null 與空字串算出來一樣；值不同就不同', () => {
    const hash = (value) => gas.signSegmentHash_(['q1'], gas.signValueMapOf_([{ id: 'q1', value }]));
    expect(hash(5)).toBe(hash('5'));
    expect(hash(null)).toBe(hash(''));
    expect(hash('A')).not.toBe(hash('B'));
  });

  it('getQList_ 把 Q 欄的簽名模式帶給前端', () => {
    expect(gas.getQList_()[0].signMode).toBe('寬鬆');
  });
});

describe('在這台裝置簽名（寬鬆）', () => {
  it('簽完當下就存進 _invites：token 欄是「本機簽名」、記下這一段的雜湊；查狀態看得到是本機簽的', () => {
    const env = loadGas();
    expect(sign(env, 'w1')).toEqual({ success: true });
    const row = env.inviteRows()[env.inviteRows().length - 1];
    expect(row[0]).toBe(env.gas.LOCAL_SIGN_TOKEN);
    expect(row[4]).toBe('w1');
    expect(row[7]).toBe('signed');
    expect(row[14]).not.toBe('');
    const item = _.find(env.gas.listInvites(REFER, RECORD, env.token).invites, { signName: 'w1' });
    expect(item.source).toBe('local');
    expect(item.image).toMatch(/^data:image\/png;base64,/);
  });

  it('寬鬆：可以先簽第二關', () => {
    const env = loadGas();
    expect(sign(env, 'w2').success).toBe(true);
  });

  it('同一關簽過了不能再簽（要先清除）；簽名圖不是 PNG 被擋', () => {
    const env = loadGas();
    sign(env, 'w1');
    expect(sign(env, 'w1')).toMatchObject({ success: false, status: 'signed' });
    const bad = env.gas.saveFieldSignature(REFER, RECORD, env.token, 'w2', 'data:image/jpeg;base64,AAAA', answers());
    expect(bad.success).toBe(false);
  });

  it('不是簽名欄、傳統模式、沒設暫存試算表都不能簽', () => {
    expect(sign(loadGas(), 'q1').success).toBe(false);
    expect(sign(loadGas({ mode: '' }), 'w1').success).toBe(false);
    expect(sign(loadGas({ draftEnabled: false }), 'w1').success).toBe(false);
  });

  it('登入逾時回 tokenExpired', () => {
    const env = loadGas();
    const result = env.gas.saveFieldSignature(REFER, RECORD, 'bad.token.value', 'w1', PNG, answers());
    expect(result.tokenExpired).toBe(true);
  });
});

describe('嚴格模式要照順序簽', () => {
  it('上一關沒簽，這一關不能簽；簽了上一關就可以', () => {
    const env = loadGas({ mode: '嚴格' });
    const early = sign(env, 'w2');
    expect(early.success).toBe(false);
    expect(early.message).toContain('導師簽名');
    expect(sign(env, 'w1').success).toBe(true);
    expect(sign(env, 'w2').success).toBe(true);
  });

  it('遠端邀請也一樣：上一關沒簽，寄不出第二關的邀請', () => {
    const env = loadGas({ mode: '嚴格' });
    const result = env.gas.sendInvite(REFER, RECORD, env.token, 'w2', 'boss@example.com', false, answers());
    expect(result.success).toBe(false);
    expect(env.sentEmails.length).toBe(0);
  });
});

describe('清除簽名只清這一關', () => {
  it('兩關都簽了，清第一關：第一關回到未簽、簽名檔進垃圾桶，第二關照樣是已簽', () => {
    const env = loadGas();
    sign(env, 'w1');
    sign(env, 'w2');
    const cleared = env.gas.revokeInvite(REFER, RECORD, env.token, 'w1', true);
    expect(cleared.success).toBe(true);
    expect(env.trashed).toEqual(['SIGNFILE1']);
    expect(statusOf(env, 'w1')).toBe('none');
    expect(statusOf(env, 'w2')).toBe('signed');
  });

  it('嚴格模式清掉第一關之後，第一關可以重簽（第二關的簽名保留）', () => {
    const env = loadGas({ mode: '嚴格' });
    sign(env, 'w1');
    sign(env, 'w2');
    env.gas.revokeInvite(REFER, RECORD, env.token, 'w1', true);
    expect(sign(env, 'w1', answers({ q1: '12/21' })).success).toBe(true);
    expect(statusOf(env, 'w2')).toBe('signed');
  });
});

describe('送出', () => {
  it('每一關都簽好、內容沒改：寫進紀錄，簽名欄的格子是伺服器查出的簽名檔（前端傳的假 ID 不理）', () => {
    const env = loadGas();
    sign(env, 'w1');
    sign(env, 'w2');
    const report = submit(env);
    expect(report.status).toBe(true);
    const row = env.records[RECORD][0];
    expect(row[CELL.w1]).toBe('SIGNFILE1');
    expect(row[CELL.w2]).toBe('SIGNFILE2');
    expect(row[3]).toBe(''); // 簽名欄位模式不用 D 欄
    // 送出後這一輪的簽名就用掉了：回來修改要重簽
    expect(statusOf(env, 'w1')).toBe('none');
    expect(statusOf(env, 'w2')).toBe('none');
  });

  it('還有一關沒簽：擋下，訊息講出是哪一關', () => {
    const env = loadGas();
    sign(env, 'w1');
    const report = submit(env);
    expect(report.status).toBe(false);
    expect(report.errorLog.join()).toContain('主任簽名');
    expect(env.records[RECORD].length).toBe(0);
  });

  it('簽完之後改了那一段：擋下，要清掉那一關重簽', () => {
    const env = loadGas();
    sign(env, 'w1');
    sign(env, 'w2');
    const report = submit(env, answers({ q1: '12/25' }));
    expect(report.status).toBe(false);
    expect(report.errorLog.join()).toContain('導師簽名');
    expect(report.errorLog.join()).not.toContain('主任簽名');
  });

  it('改了沒有人擔保的尾段（最後一個簽名欄之後）照樣能送出', () => {
    const env = loadGas();
    sign(env, 'w1');
    sign(env, 'w2');
    expect(submit(env, answers({ q3: '事後補充' })).status).toBe(true);
  });

  it('清掉一關、改內容、重簽之後可以送出', () => {
    const env = loadGas();
    sign(env, 'w1');
    sign(env, 'w2');
    env.gas.revokeInvite(REFER, RECORD, env.token, 'w1', true);
    const changed = answers({ q1: '12/25' });
    sign(env, 'w1', changed);
    expect(submit(env, changed).status).toBe(true);
  });

  it('遠端邀請還沒簽完：擋下', () => {
    const env = loadGas();
    sign(env, 'w1');
    env.gas.sendInvite(REFER, RECORD, env.token, 'w2', 'boss@example.com', false, answers());
    const report = submit(env);
    expect(report.status).toBe(false);
    expect(report.errorLog.join()).toContain('遠端簽名邀請');
  });

  it('簽名欄位模式不看 G 欄格名（檢查器會報錯，但執行時不會因此擋下）', () => {
    const env = loadGas({ signatures: '家長' });
    sign(env, 'w1');
    sign(env, 'w2');
    expect(submit(env).status).toBe(true);
  });

  it('沒設暫存試算表：擋下並說明原因', () => {
    const env = loadGas({ draftEnabled: false });
    const report = submit(env);
    expect(report.status).toBe(false);
    expect(report.errorLog.join()).toContain('暫存試算表');
  });
});

describe('遠端邀請（簽名欄位模式）', () => {
  it('格名是簽名欄 ID：寄得出去、邀請信寫欄位名稱；不存在的欄位被擋', () => {
    const env = loadGas();
    const ok = env.gas.sendInvite(REFER, RECORD, env.token, 'w1', 'teacher@example.com', false, answers());
    expect(ok.success).toBe(true);
    expect(env.sentEmails[0][3]).toContain('「導師簽名」');
    const row = env.inviteRows()[env.inviteRows().length - 1];
    expect(row[14]).not.toBe(''); // 寄邀請當下的內容雜湊
    const bad = env.gas.sendInvite(REFER, RECORD, env.token, 'q1', 'teacher@example.com', false, answers());
    expect(bad.success).toBe(false);
  });

  it('寄出邀請後，在這台裝置簽同一關被擋（要先撤回）', () => {
    const env = loadGas();
    env.gas.sendInvite(REFER, RECORD, env.token, 'w1', 'teacher@example.com', false, answers());
    expect(sign(env, 'w1')).toMatchObject({ success: false, status: 'pending' });
  });
});

describe('PDF', () => {
  it('{{簽名欄ID}} 插簽名圖', () => {
    const { gas } = loadGas();
    const headers = gas.getHeaders(REFER);
    const recordRow = [Date.now(), true, '📝S001', '', '', '', '', '12/20', 'SIGNFILE1', '家裡有事', '', ''];
    const map = gas.pdfValueMap_({
      headers,
      recordRow,
      rosterRow: referRows[8],
      listRow: listRow('寬鬆'),
      pkey: 'S001',
      formatDate: (d) => String(d),
      formatTick: (t) => String(t),
      fileUrl: (id) => 'https://drive.example/' + id,
    });
    expect(map.w1).toEqual({ signFileId: 'SIGNFILE1' });
    expect(map.w2).toEqual({ text: '' });
  });
});
