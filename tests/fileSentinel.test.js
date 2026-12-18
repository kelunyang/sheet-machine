// 檔案欄的「沿用上次」哨兵裁決 ＋ `_file` 上傳登記表 ＋ fileID 歸屬驗證（Phase 23）。
// 以 new Function 載入 Code.js 並 stub GAS 全域（比照 inviteRpc.test.js 的載入模式）。
// 這裡守的是安全紅線：**前端沒有傳任意 fileID 進紀錄的通道**——
//   1. 沿用舊檔只送哨兵，fileID 由伺服器從本人紀錄表最後一列查出（哨兵絕不落地）
//   2. 新上傳的 fileID 必須在 _file 有登記（同問卷＋同人＋同欄位），或命中本人上次送出的值
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHmac, createHash } from 'node:crypto';
import _ from 'lodash';

const source = readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8');

const REFER = 'REFER_SHEET_ID';
const RECORD = 'RECORD_SHEET_ID';
const PKEY = 'S001';
const DAY = 24 * 60 * 60 * 1000;

function toBuffer(data) {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  return Buffer.from(data.map((b) => b & 0xff));
}

function makeListRow() {
  const row = new Array(15).fill('');
  row[0] = '測試問卷';
  row[1] = REFER;
  row[2] = RECORD;
  row[3] = Date.now() + 30 * DAY;
  row[6] = ''; // 無簽名格
  row[12] = 'admin@example.com';
  row[13] = '是';
  return row;
}

// 問卷結構：A=uid(主鍵 P-T)、B=doc(檔案欄 F-F)、C=num(數字欄 F-N，用來驗「哨兵不是逃生門」)
// 第 1~8 列＝id／名稱／type／format／group／content／must／nullable，第 9 列起是名冊
const referRows = [
  ['uid', 'doc', 'num'],
  ['學號', '證明文件', '座號'],
  ['P', 'F', 'F'],
  ['T', 'F', 'N'],
  ['', '', ''],
  ['', '', ''],
  ['', '', ''],
  ['', '', ''],
  [PKEY, '', ''],
];

// draftEnabled：draftSheetID 有沒有設（未設＝_file 不記、驗證跳過，維持舊行為）
// driveReadFails：模擬 Drive 偶發讀取失敗（getFileById 丟例外）；mailQuota：回條信配額
function loadGas({
  recordRows = [],
  fileRows = null,
  draftEnabled = true,
  driveReadFails = false,
  mailQuota = 0,
} = {}) {
  const store = {
    jwtSecret: 'unit-test-secret',
    draftEncSecret: 'unit-test-draft-secret',
    listSheetID: 'LIST_SHEET_ID',
    universalStorageID: 'STORAGE_FOLDER_ID',
    emailLog: 'EMAIL_LOG_ID',
    systemTitle: '測試系統',
  };
  if (draftEnabled) store.draftSheetID = 'DRAFT_SHEET_ID';

  const fileStore = fileRows === null ? [] : fileRows;
  const makeSheet = (rows) => ({
    getLastRow: () => rows.length,
    getDataRange: () => ({ getValues: () => rows.map((r) => [...r]) }),
    appendRow: (row) => rows.push([...row]),
    setFrozenRows: () => {},
  });
  let fileSheetFake = fileRows === null ? null : makeSheet(fileStore);
  const createdFiles = [];
  // `_errors` 錯誤紀錄（2026-10-12）：第一次寫入才建分頁
  const errorRows = [];
  const sentMails = [];
  let errorSheetFake = null;
  // 送出成功後 writeRecord 會清本人的邀請列（_invites），這裡沒有邀請、只要不炸即可
  const inviteSheetFake = {
    getLastRow: () => 0,
    getRange: () => ({ getValues: () => [] }),
    appendRow: () => {},
    setFrozenRows: () => {},
  };

  const fakeSpreadsheetApp = {
    openById: (id) => {
      if (id === 'DRAFT_SHEET_ID') {
        return {
          getSheetByName: (name) =>
            name === '_file'
              ? fileSheetFake
              : name === '_invites'
                ? inviteSheetFake
                : name === '_errors'
                  ? errorSheetFake
                  : null,
          insertSheet: (name) => {
            if (name === '_file') {
              fileSheetFake = makeSheet(fileStore);
              return fileSheetFake;
            }
            if (name === '_invites') {
              return inviteSheetFake;
            }
            if (name === '_errors') {
              errorSheetFake = makeSheet(errorRows);
              return errorSheetFake;
            }
            return makeSheet([]);
          },
        };
      }
      if (id === REFER) {
        return { getSheets: () => [{ getDataRange: () => ({ getValues: () => referRows }) }] };
      }
      if (id === RECORD) {
        return {
          getSheets: () => [
            {
              appendRow: (row) => recordRows.push([...row]),
              getDataRange: () => ({ getValues: () => recordRows.map((r) => [...r]) }),
            },
          ],
        };
      }
      if (id === 'EMAIL_LOG_ID') return { getSheets: () => [{ appendRow: () => {} }] };
      // 舊版 15 欄問卷列表（無 P 欄「輸出PDF」）：listValues_ 依 getMaxColumns 只讀 A:O
      return { getSheets: () => [{ getMaxColumns: () => 15, getRange: () => ({ getValues: () => [makeListRow()] }) }] };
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
    newBlob: (bytes, type, name) => ({
      getBytes: () => bytes,
      getContentType: () => type,
      getName: () => name,
      getDataAsString: () => toBuffer(bytes).toString('utf8'),
    }),
    getUuid: () => '00000000-0000-4000-8000-000000000001',
  };
  const fakeDriveApp = {
    getFolderById: () => ({
      createFile: (blob) => {
        const file = {
          id: 'NEWFILE_' + createdFiles.length,
          name: blob.getName(),
          getId() {
            return this.id;
          },
          setName(n) {
            this.name = n;
            return this;
          },
          getUrl() {
            return 'https://drive.example/view/' + this.id;
          },
        };
        createdFiles.push(file);
        return file;
      },
    }),
    getFileById: (id) => {
      // 真的 Drive 收到不像 ID 的字串會丟例外（「無資料」曾因此讓人登不進來）
      if (!/^[\w-]+$/.test(id)) throw new Error('檔案或資料夾 ID 無效：' + id);
      if (driveReadFails) throw new Error('Service error: Drive');
      return { getUrl: () => 'https://drive.example/view/' + id };
    },
    searchFiles: () => {
      if (driveReadFails) throw new Error('Service error: Drive');
      return { hasNext: () => false };
    },
  };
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
      issueToken_, readRecord_, writeRecord_, saveFile_, deriveDraftKey_,
      latestRecordRowFor_, resolveReuseFileId_, fileLogHasUpload_, appendFileLog_,
      REUSE_LAST_FILE_SENTINEL, FILE_HEADER, FILE_SHEET_NAME,
      logged_, writeRecord, ERROR_HEADER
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
    { getRemainingDailyQuota: () => mailQuota, sendEmail: (...args) => sentMails.push(args) },
    { getService: () => ({ getUrl: () => 'https://script.example/exec' }) },
    { getActiveUser: () => ({ getEmail: () => '' }) },
    (() => {
      const map = new Map();
      const cache = {
        get: (k) => (map.has(k) ? map.get(k) : null),
        put: (k, v) => map.set(k, String(v)),
        remove: (k) => map.delete(k),
      };
      return { getScriptCache: () => cache };
    })()
  );
  return { gas, recordRows, fileRows: fileStore, store, createdFiles, errorRows, sentMails };
}

// 紀錄列：A 時間、B accept、C 主鍵、D 簽名、E 分組、F 起依 headers 順序
// （uid=pos0→索引5、doc=pos1→索引6、num=pos2→索引7）
function makeRecordRow(docFileId, { pkey = PKEY } = {}) {
  return [Date.now(), true, pkey, '', '', pkey, docFileId, ''];
}
// _file 登記列：A 時間、B refer、C 上傳者假名、D **欄位 ID**（不是 pos——pos 會隨對照表單
// 插欄/搬欄位移，舊登記列就對到別的欄位了）、E fileID、F mimeType
function makeFileRow(gas, fileID, { columnID = 'doc', pkey = PKEY } = {}) {
  return [Date.now(), REFER, gas.deriveDraftKey_('id', REFER, pkey), columnID, fileID, 'image/png'];
}
function tokenFor(gas) {
  return gas.issueToken_(REFER, PKEY, Date.now());
}
// 送出一筆：只帶可填欄（前端 columnDB 過濾後就只有 F|C|G，主鍵欄不在其中——
// 送主鍵欄會被「你竄改數據？…不允許寫入！」擋下）
function submit(gas, token, docValue) {
  return gas.writeRecord_(REFER, RECORD, token, [{ id: 'doc', value: docValue }], true, [], '');
}

describe('純函數：紀錄表最後一列與 fileID 取值', () => {
  it('latestRecordRowFor_ 取該主鍵的最後一列（多次送出取最新）', () => {
    const { gas } = loadGas();
    const rows = [makeRecordRow('OLD'), [1, true, 'OTHER', '', '', 'OTHER', 'X'], makeRecordRow('NEW')];
    expect(gas.latestRecordRowFor_(rows, PKEY)[6]).toBe('NEW');
    expect(gas.latestRecordRowFor_(rows, 'NOBODY')).toBe(null);
  });

  it('resolveReuseFileId_ 走 pos+5 偏移；無列或空值回 null', () => {
    const { gas } = loadGas();
    expect(gas.resolveReuseFileId_(makeRecordRow('FID'), 1)).toBe('FID');
    expect(gas.resolveReuseFileId_(makeRecordRow(''), 1)).toBe(null);
    expect(gas.resolveReuseFileId_(null, 1)).toBe(null);
  });

  it('fileLogHasUpload_ 要問卷＋上傳者＋欄位ID＋fileID 四者全中', () => {
    const { gas } = loadGas();
    const me = gas.deriveDraftKey_('id', REFER, PKEY);
    const rows = [gas.FILE_HEADER, makeFileRow(gas, 'FID')];
    expect(gas.fileLogHasUpload_(rows, REFER, me, 'doc', 'FID')).toBe(true);
    // 別人上傳的同一個檔（假名不同）→ 不算他的
    expect(gas.fileLogHasUpload_(rows, REFER, gas.deriveDraftKey_('id', REFER, 'S999'), 'doc', 'FID')).toBe(false);
    // 換欄位、換問卷、換檔案 → 都不中
    expect(gas.fileLogHasUpload_(rows, REFER, me, 'other_col', 'FID')).toBe(false);
    expect(gas.fileLogHasUpload_(rows, 'OTHER_REFER', me, 'doc', 'FID')).toBe(false);
    expect(gas.fileLogHasUpload_(rows, REFER, me, 'doc', 'OTHER')).toBe(false);
    // 表頭列的字面字串不會誤中
    expect(gas.fileLogHasUpload_([gas.FILE_HEADER], REFER, 'x', 'doc', 'y')).toBe(false);
  });
});

describe('saveFile：上傳成功後在 _file 登記', () => {
  it('appendRow 一筆 [ms, refer, 上傳者假名, pos, fileID, mime]，分頁自帶表頭', () => {
    const ctx = loadGas();
    const report = ctx.gas.saveFile_(REFER, RECORD, tokenFor(ctx.gas), 'doc', {
      filename: 'a.png',
      mimeType: 'image/png',
      bytes: [1, 2, 3],
    });
    expect(report.status).toBe(true);
    expect(ctx.fileRows[0]).toEqual(ctx.gas.FILE_HEADER);
    const row = ctx.fileRows[1];
    expect(row[1]).toBe(REFER);
    expect(row[2]).toBe(ctx.gas.deriveDraftKey_('id', REFER, PKEY)); // 假名，非明文主鍵
    expect(row[2]).not.toBe(PKEY);
    expect(row[3]).toBe('doc'); // 欄位 ID（不是 pos）
    expect(row[4]).toBe(report.fileID);
    expect(row[5]).toBe('image/png');
    expect(typeof row[0]).toBe('number'); // ms timestamp
  });

  it('draftSheetID 未設：靜默不記，上傳照常成功', () => {
    const ctx = loadGas({ draftEnabled: false });
    const report = ctx.gas.saveFile_(REFER, RECORD, tokenFor(ctx.gas), 'doc', {
      filename: 'a.png',
      mimeType: 'image/png',
      bytes: [1, 2, 3],
    });
    expect(report.status).toBe(true);
    expect(ctx.fileRows.length).toBe(0);
  });
});

describe('writeRecord：沿用舊檔哨兵', () => {
  it('哨兵 → 伺服器從本人紀錄表最後一列查出 fileID 落地（哨兵本身絕不落地）', () => {
    const ctx = loadGas({ recordRows: [makeRecordRow('OLDFILE')] });
    const report = submit(ctx.gas, tokenFor(ctx.gas), ctx.gas.REUSE_LAST_FILE_SENTINEL);
    expect(report.status).toBe(true);
    const written = ctx.recordRows[ctx.recordRows.length - 1];
    expect(written[6]).toBe('OLDFILE');
    expect(written).not.toContain(ctx.gas.REUSE_LAST_FILE_SENTINEL);
  });

  it('查無先前檔案（沒送出過）→ 整筆擋下要求重傳', () => {
    const ctx = loadGas({ recordRows: [] });
    const report = submit(ctx.gas, tokenFor(ctx.gas), ctx.gas.REUSE_LAST_FILE_SENTINEL);
    expect(report.status).toBe(false);
    expect(report.errorLog.join('')).toContain('重新上傳');
    expect(ctx.recordRows.length).toBe(0);
  });

  it('別人的紀錄不會被沿用（只查本人 pkey 的列）', () => {
    const ctx = loadGas({ recordRows: [makeRecordRow('OTHERS_FILE', { pkey: 'S999' })] });
    const before = ctx.recordRows.length;
    const report = submit(ctx.gas, tokenFor(ctx.gas), ctx.gas.REUSE_LAST_FILE_SENTINEL);
    expect(report.status).toBe(false);
    expect(ctx.recordRows.length).toBe(before); // 沒有新列被寫進去
  });

  it('非檔案欄送哨兵：走該欄格式檢查被擋（哨兵不是逃生門）', () => {
    const ctx = loadGas();
    const report = ctx.gas.writeRecord_(
      REFER,
      RECORD,
      tokenFor(ctx.gas),
      [
        { id: 'doc', value: '' },
        { id: 'num', value: ctx.gas.REUSE_LAST_FILE_SENTINEL }, // 數字欄被塞哨兵
      ],
      true,
      [],
      ''
    );
    expect(report.status).toBe(false); // 哨兵在非檔案欄沒有特權，照走格式檢查
    expect(ctx.recordRows.length).toBe(0);
  });
});

describe('writeRecord：新上傳的 fileID 驗歸屬', () => {
  it('_file 有登記 → 放行落地', () => {
    const ctx = loadGas({ fileRows: [] });
    ctx.fileRows.push(makeFileRow(ctx.gas, 'MINE'));
    const report = submit(ctx.gas, tokenFor(ctx.gas), 'MINE');
    expect(report.status).toBe(true);
    expect(ctx.recordRows[0][6]).toBe('MINE');
  });

  it('_file 查無、但命中本人上次送出的同欄 fileID → 放行（涵蓋登記表上線前的舊暫存）', () => {
    const ctx = loadGas({ recordRows: [makeRecordRow('LEGACY')], fileRows: [] });
    const report = submit(ctx.gas, tokenFor(ctx.gas), 'LEGACY');
    expect(report.status).toBe(true);
    expect(ctx.recordRows[ctx.recordRows.length - 1][6]).toBe('LEGACY');
  });

  it('來源不明的 fileID（沒登記、也不是自己上次送出的）→ 整筆擋下', () => {
    const ctx = loadGas({ fileRows: [] });
    ctx.fileRows.push(makeFileRow(ctx.gas, 'MINE'));
    const report = submit(ctx.gas, tokenFor(ctx.gas), 'SOMEONE_ELSES_FILE');
    expect(report.status).toBe(false);
    expect(report.errorLog.join('')).toContain('你先前上傳的檔案已失效');
    expect(ctx.recordRows.length).toBe(0);
  });

  it('別人登記的 fileID 冒充不了（假名綁 pkey）', () => {
    const ctx = loadGas({ fileRows: [] });
    ctx.fileRows.push(makeFileRow(ctx.gas, 'THEIRS', { pkey: 'S999' }));
    const report = submit(ctx.gas, tokenFor(ctx.gas), 'THEIRS');
    expect(report.status).toBe(false);
    expect(ctx.recordRows.length).toBe(0);
  });

  it('draftSheetID 未設：無登記表可查，跳過驗證維持舊行為（誠實邊界）', () => {
    const ctx = loadGas({ draftEnabled: false });
    const report = submit(ctx.gas, tokenFor(ctx.gas), 'ANY_FILE');
    expect(report.status).toBe(true);
    expect(ctx.recordRows[0][6]).toBe('ANY_FILE');
  });

  it('saveFile 上傳完直接送出（端到端）：登記命中、fileID 落地', () => {
    const ctx = loadGas();
    const up = ctx.gas.saveFile_(REFER, RECORD, tokenFor(ctx.gas), 'doc', {
      filename: 'a.png',
      mimeType: 'image/png',
      bytes: [1, 2, 3],
    });
    const report = submit(ctx.gas, tokenFor(ctx.gas), up.fileID);
    expect(report.status).toBe(true);
    expect(ctx.recordRows[0][6]).toBe(up.fileID);
  });
});

// 錯誤紀錄 `_errors`（2026-10-12）：被擋的送出、登入逾時、程式中斷都在 draftSheetID 試算表留一列，
// 管理者事後才查得出「附件在、紀錄不在」是哪一種。只記欄位名稱與原因，不記填答內容
describe('錯誤紀錄 _errors', () => {
  it('送出被擋：記一列（問卷、功能、被擋下、明文主鍵、原因），紀錄表不寫', () => {
    const ctx = loadGas();
    const report = submit(ctx.gas, tokenFor(ctx.gas), 'NOT_MY_FILE');
    expect(report.status).toBe(false);
    expect(ctx.recordRows.length).toBe(0);
    expect(ctx.errorRows[0]).toEqual(ctx.gas.ERROR_HEADER);
    const row = ctx.errorRows[1];
    expect(typeof row[0]).toBe('number'); // ms timestamp
    expect(row.slice(1, 4)).toEqual([REFER, 'writeRecord', '被擋下']);
    expect(row[4]).toBe('📝' + PKEY); // 主鍵落地帶 📝
    expect(row[5]).toContain('證明文件');
    expect(row[5]).toBe(report.errorLog.join('；'));
  });

  it('不記填答內容：格式不過的值不會出現在原因裡', () => {
    const ctx = loadGas();
    const report = ctx.gas.writeRecord_(
      REFER, RECORD, tokenFor(ctx.gas), [{ id: 'num', value: 'SECRET-ANSWER' }], true, [], ''
    );
    expect(report.status).toBe(false);
    expect(JSON.stringify(ctx.errorRows)).not.toContain('SECRET-ANSWER');
  });

  it('送出成功不記', () => {
    const ctx = loadGas();
    expect(submit(ctx.gas, tokenFor(ctx.gas), '').status).toBe(true);
    expect(ctx.errorRows.length).toBe(0);
  });

  it('登入逾時：token 過期仍查得出是誰（驗簽章、不看效期）', () => {
    const ctx = loadGas();
    const expired = ctx.gas.issueToken_(REFER, PKEY, Date.now() - 2 * 60 * 60 * 1000);
    const report = submit(ctx.gas, expired, '');
    expect(report.tokenExpired).toBe(true);
    expect(ctx.errorRows[1].slice(1, 5)).toEqual([REFER, 'writeRecord', '登入逾時', '📝' + PKEY]);
  });

  it('簽章不對的 token：照記，但主鍵留空（不採信偽造的內容）', () => {
    const ctx = loadGas();
    const forged = tokenFor(ctx.gas).replace(/\.[^.]+$/, '.AAAA');
    expect(submit(ctx.gas, forged, '').tokenExpired).toBe(true);
    expect(ctx.errorRows[1][3]).toBe('登入逾時');
    expect(ctx.errorRows[1][4]).toBe('');
  });

  it('上傳被擋（類型不合）與上傳逾時也記', () => {
    const ctx = loadGas();
    referRows[5][1] = '圖片;image;1';
    try {
      const report = ctx.gas.saveFile_(REFER, RECORD, tokenFor(ctx.gas), 'doc', {
        filename: 'a.pdf',
        mimeType: 'application/pdf',
        bytes: [1],
      });
      expect(report.status).toBe(false);
      expect(ctx.errorRows[1].slice(1, 5)).toEqual([REFER, 'saveFile', '被擋下', '📝' + PKEY]);
    } finally {
      referRows[5][1] = '';
    }
    const expired = ctx.gas.issueToken_(REFER, PKEY, Date.now() - 2 * 60 * 60 * 1000);
    ctx.gas.saveFile_(REFER, RECORD, expired, 'doc', { filename: 'a', mimeType: 'x', bytes: [1] });
    expect(ctx.errorRows[2].slice(1, 4)).toEqual([REFER, 'saveFile', '登入逾時']);
  });

  it('程式中斷：logged_ 記一列後照樣往外丟；原因過長會截斷', () => {
    const ctx = loadGas();
    const token = tokenFor(ctx.gas);
    expect(() =>
      ctx.gas.logged_(
        'writeRecord',
        () => {
          throw new Error('boom ' + 'x'.repeat(5000));
        },
        { referSSID: REFER, token: token }
      )
    ).toThrow(/boom/);
    const row = ctx.errorRows[1];
    expect(row.slice(1, 5)).toEqual([REFER, 'writeRecord', '程式中斷', '📝' + PKEY]);
    expect(row[5]).toContain('boom');
    expect(row[5].length).toBeLessThanOrEqual(1001);
  });

  it('沒給 ctx 的入口也記，問卷與主鍵留空', () => {
    const ctx = loadGas();
    expect(() =>
      ctx.gas.logged_('getQList', () => {
        throw new Error('x');
      })
    ).toThrow();
    expect(ctx.errorRows[1].slice(1, 5)).toEqual(['', 'getQList', '程式中斷', '']);
  });

  it('draftSheetID 未設：靜默不記，回應不變', () => {
    const ctx = loadGas({ draftEnabled: false });
    const report = ctx.gas.writeRecord_(
      REFER, RECORD, tokenFor(ctx.gas), [{ id: 'num', value: 'abc' }], true, [], ''
    );
    expect(report.status).toBe(false);
    expect(ctx.errorRows.length).toBe(0);
  });
});

describe('回條信的檔案連結取不到，不擋送出（2026-10-12）', () => {
  it('Drive 讀取失敗：紀錄照寫、回條照寄，只是少了連結', () => {
    const ctx = loadGas({ driveReadFails: true, mailQuota: 10 });
    const up = ctx.gas.saveFile_(REFER, RECORD, tokenFor(ctx.gas), 'doc', {
      filename: 'a.png',
      mimeType: 'image/png',
      bytes: [1, 2, 3],
    });
    const report = ctx.gas.writeRecord_(
      REFER, RECORD, tokenFor(ctx.gas), [{ id: 'doc', value: up.fileID }], true, [], 'me@example.com'
    );
    expect(report.status).toBe(true);
    expect(ctx.recordRows.length).toBe(1);
    expect(ctx.recordRows[0][6]).toBe(up.fileID);
    expect(ctx.sentMails.length).toBe(1);
    expect(ctx.sentMails[0][3]).toContain('連結暫時無法取得');
    expect(ctx.errorRows.length).toBe(0);
  });
});

describe('檔案欄送出哨兵後再登入', () => {
  const login = (gas) => gas.readRecord_(REFER, RECORD, [{ id: 'uid', value: PKEY }]);
  const docOf = (res) => res.headers.find((h) => h.id === 'doc');

  it.each([
    ['D', '無資料', '無資料', '無資料'],
    ['N', '', '不提供資料', ''],
  ])('%s 欄位送出「%s」→ 落地「%s」，下次登入不會中斷', (flag, value, stored, refilled) => {
    const original = referRows[7][1];
    referRows[7][1] = flag;
    try {
      const ctx = loadGas();
      expect(submit(ctx.gas, tokenFor(ctx.gas), value).status).toBe(true);
      expect(ctx.recordRows[0][6]).toBe(stored);
      const res = login(ctx.gas);
      expect(res.token).toBeTruthy();
      expect(docOf(res).lastInput).toBeUndefined();
      expect(docOf(res).value).toBe(refilled); // 無資料要留著，按鈕才會維持按下
    } finally {
      referRows[7][1] = original;
    }
  });

  it('Drive 讀不到（上次的檔案、簽名圖、名冊附檔）：照樣登入，只是少了連結和圖', () => {
    const original = referRows[8][1];
    referRows[8][1] = '名冊附檔';
    try {
      const row = makeRecordRow('GONE');
      row[3] = 'SIGN_GONE';
      const { gas } = loadGas({ recordRows: [row], driveReadFails: true });
      const res = login(gas);
      expect(res.token).toBeTruthy();
      expect(res.signatures).toEqual([]);
      expect(docOf(res).lastInput).toBeUndefined();
      expect(docOf(res).value).toBe('');
    } finally {
      referRows[8][1] = original;
    }
  });

  it('上次真的有檔案：照樣帶回連結', () => {
    const { gas } = loadGas({ recordRows: [makeRecordRow('FID')] });
    expect(docOf(login(gas)).lastInput).toBe('https://drive.example/view/FID');
  });
});
