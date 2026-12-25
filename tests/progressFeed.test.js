// 闖關進度饋送（doGet ?feed=progress）：
// 1. 各關狀態：沒簽／等遠端／已簽／清除後重簽／送出後（consumed）仍算過關、時間是簽名時間
// 2. 畫面公開：主鍵、姓名、信箱、試算表 ID、簽名檔 ID 都不能出現；沒號碼的人只給人數
// 3. 開關 progressFeedEnabled＝1 才開；金鑰與看板分開；錯誤、沒帶、未設、太短一律 {ok:false}
// 4. 純讀取：分頁不存在不建；有快取就不再讀試算表
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import _ from 'lodash';

const source = readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8');
const TOKEN = 'test-progress-feed-token-0123456789abc';
const BOARD_TOKEN = 'test-board-feed-token-0123456789abcdef';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const sec = (ms) => Math.floor(ms / 1000);

const REFER_ROWS = [
  ['P01', 'O01', 'K01', 'F01', 'W01', 'F02', 'W02'],
  ['帳號', '姓名', '號碼', '日期', '第一關', '事由', '第二關'],
  ['P', 'O', 'C', 'F', 'C', 'F', 'C'],
  ['T', '', 'K', 'T', 'W', 'T', 'W'],
  ['', '', '', '', '', '', ''],
  ['', '', 'TICKET_REFER', '', '說明', '', '說明'],
  ['', '', '', '', '', '', ''],
  ['', '', '', '', '', '', ''],
  ['secret01', '測試甲', '', '', '', '', ''],
];

function listRow({ name = '程序單', mode = '嚴格', open = '是', dueDate = NOW + DAY } = {}) {
  const row = new Array(17).fill('');
  row[0] = name;
  row[1] = 'FLOW_REFER';
  row[2] = 'FLOW_RECORD';
  row[3] = String(dueDate);
  row[4] = String(NOW + 60 * DAY);
  row[11] = '是';
  row[12] = 'admin@example.com';
  row[13] = open;
  row[16] = mode;
  return row;
}
const ticketRow = (pkey, seq, at = NOW - DAY + seq, refer = 'TICKET_REFER') => [
  at,
  refer,
  '📝' + pkey,
  'K01',
  20261214,
  seq,
];
function inviteRow(pkey, gate, status, at, { expireAt = NOW + DAY, refer = 'FLOW_REFER' } = {}) {
  const fileID = status === 'signed' || status === 'consumed' ? 'SIGN_FILE_ID' : '';
  return [
    'INVITE_TOKEN',
    refer,
    'FLOW_RECORD',
    '📝' + pkey,
    gate,
    'guard@example.com',
    expireAt,
    status,
    fileID,
    at,
    at,
    '',
    0,
    0,
    'HASH',
  ];
}
const HEAD = (width) => new Array(width).fill('表頭');

function load({ props = {}, lists = [listRow()], tickets, invites, records = [], fail } = {}) {
  const store = {
    listSheetID: 'LIST',
    draftSheetID: 'DRAFT',
    progressFeedToken: TOKEN,
    progressFeedEnabled: '1',
    boardFeedToken: BOARD_TOKEN,
    ...props,
  };
  const stats = { opens: 0 };
  const cache = {};
  const tab = (rows) => ({
    getLastRow: () => rows.length,
    getMaxColumns: () => rows[0].length,
    getDataRange: () => ({ getValues: () => rows }),
    getRange: (...a) => ({
      getValues: () => (a.length === 4 ? rows.slice(0, a[2]).map((r) => r.slice(0, a[3])) : rows),
    }),
  });
  const books = {
    LIST: [tab([HEAD(17), ...lists])],
    FLOW_REFER: [tab(REFER_ROWS)],
    FLOW_RECORD: [tab([['', '', '', '', ''], HEAD(5), ...records])],
  };
  const drafts = {
    ...(tickets && { _tickets: tab([HEAD(6), ...tickets]) }),
    ...(invites && { _invites: tab([['token 邀請碼', ...HEAD(14)], ...invites]) }),
  };
  const blob = (d) => ({
    getBytes: () => d,
    getDataAsString: () => Buffer.from(d).toString('utf8'),
  });
  const globals = {
    LodashGS: { load: () => _ },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (k) => (k in store ? store[k] : null) }),
    },
    SpreadsheetApp: {
      openById: (id) => {
        stats.opens++;
        if (fail) throw new Error('boom SECRET_SPREADSHEET_ID');
        // 沒有 insertSheet：讀取路徑要是想建分頁，這裡會直接丟例外
        return { getSheets: () => books[id], getSheetByName: (name) => drafts[name] || null };
      },
    },
    DriveApp: { getFileById: () => ({ getDateCreated: () => new Date(NOW) }) },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (k in cache ? cache[k] : null),
        put: (k, v) => {
          cache[k] = v;
        },
      }),
    },
    Utilities: {
      newBlob: blob,
      gzip: (b) => blob(gzipSync(b.getBytes())),
      ungzip: (b) => blob(gunzipSync(b.getBytes())),
      base64Encode: (b) => Buffer.from(b).toString('base64'),
      base64Decode: (s) => Buffer.from(s, 'base64'),
    },
    ContentService: {
      MimeType: { JSON: 'JSON' },
      createTextOutput: (text) => ({
        text,
        setMimeType() {
          return this;
        },
      }),
    },
  };
  const gas = new Function(
    ...Object.keys(globals),
    `${source}\n;return { doGet, progressFeed_, boardFeed_ };`
  )(...Object.values(globals));
  return { gas, stats, store };
}
const feed = (options) => load(options).gas.progressFeed_(TOKEN);

describe('各關狀態', () => {
  const T1 = NOW - 5000000;
  const T2 = NOW - 4000000;
  const T3 = NOW - 3000000;

  it('只拿號碼沒開始、已簽、等遠端、邀請過期', () => {
    const out = feed({
      tickets: [ticketRow('p1', 1), ticketRow('p2', 2), ticketRow('p3', 3)],
      invites: [
        inviteRow('p2', 'W01', 'signed', T1),
        inviteRow('p2', 'W02', 'pending', T2),
        inviteRow('p3', 'W01', 'pending', T1, { expireAt: NOW - 1 }),
      ],
    });
    const [sheet] = out.sheets;
    expect(sheet.gates).toEqual(['第一關', '第二關']);
    expect(sheet.people.map((p) => p.ticket)).toEqual(['1214-001', '1214-002', '1214-003']);
    const none = { status: 'none', at: 0 };
    expect(sheet.people[0].gates).toEqual([none, none]);
    expect(sheet.people[1].gates).toEqual([
      { status: 'done', at: sec(T1) },
      { status: 'waiting', at: sec(T2) },
    ]);
    expect(sheet.people[2].gates).toEqual([none, none]);
    expect(sheet.unnumbered).toBe(0);
  });

  it('清除簽名＝還沒過；重簽＝用新的時間', () => {
    const cleared = [inviteRow('p1', 'W01', 'signed', T1), inviteRow('p1', 'W01', 'revoked', T2)];
    const gate = (invites) =>
      feed({ tickets: [ticketRow('p1', 1)], invites }).sheets[0].people[0].gates[0];
    expect(gate(cleared).status).toBe('none');
    expect(gate([...cleared, inviteRow('p1', 'W01', 'signed', T3)])).toEqual({
      status: 'done',
      at: sec(T3),
    });
  });

  it('全簽完未送出 submittedAt=0；送出後仍算過關，時間是簽名時間不是送出時間', () => {
    const signed = [inviteRow('p1', 'W01', 'signed', T1), inviteRow('p1', 'W02', 'signed', T2)];
    const before = feed({ tickets: [ticketRow('p1', 1)], invites: signed }).sheets[0].people[0];
    expect(before.submittedAt).toBe(0);
    const after = feed({
      tickets: [ticketRow('p1', 1)],
      invites: [
        ...signed,
        inviteRow('p1', 'W01', 'consumed', T3),
        inviteRow('p1', 'W02', 'consumed', T3),
      ],
      records: [[T3, true, '📝p1', '', '']],
    }).sheets[0].people[0];
    expect(after.gates).toEqual(before.gates);
    expect(after.gates[0]).toEqual({ status: 'done', at: sec(T1) });
    expect(after.submittedAt).toBe(sec(T3));
  });

  it('別份問卷的號碼與簽名不混進來', () => {
    const [sheet] = feed({
      tickets: [ticketRow('p1', 1), ticketRow('p9', 1, NOW, 'OTHER')],
      invites: [inviteRow('p1', 'W01', 'signed', T1, { refer: 'OTHER' })],
    }).sheets;
    expect(sheet.people).toHaveLength(1);
    expect(sheet.people[0].gates[0].status).toBe('none');
  });
});

describe('列出哪些問卷', () => {
  it('傳統簽名、不開放、已截止的不列', () => {
    const lists = [
      listRow({ name: '傳統', mode: '' }),
      listRow({ name: '關閉', open: '否' }),
      listRow({ name: '截止', dueDate: NOW - 1000 }),
      listRow({ name: '寬鬆', mode: '寬鬆' }),
    ];
    expect(feed({ lists }).sheets.map((s) => s.title)).toEqual(['寬鬆']);
  });

  it('_tickets／_invites 分頁都還不存在：空清單，不建分頁', () => {
    const out = feed();
    expect(out.ok).toBe(true);
    expect(out.sheets[0].people).toEqual([]);
  });
});

describe('不外洩', () => {
  it('鍵名鎖死；主鍵、姓名、信箱、ID 都不出現；沒號碼的人只算人數', () => {
    const out = feed({
      tickets: [ticketRow('secret01', 1)],
      invites: [
        inviteRow('secret01', 'W01', 'signed', NOW - 1000),
        inviteRow('secret02', 'W01', 'signed', NOW - 1000),
      ],
      records: [[NOW, true, '📝secret01', '', '']],
    });
    expect(Object.keys(out).sort()).toEqual(['generatedAt', 'ok', 'sheets']);
    const [sheet] = out.sheets;
    expect(Object.keys(sheet).sort()).toEqual(['endAt', 'gates', 'people', 'title', 'unnumbered']);
    expect(Object.keys(sheet.people[0]).sort()).toEqual([
      'gates',
      'submittedAt',
      'ticket',
      'ticketAt',
    ]);
    expect(Object.keys(sheet.people[0].gates[0]).sort()).toEqual(['at', 'status']);
    expect(sheet.unnumbered).toBe(1);
    const json = JSON.stringify(out);
    for (const leak of [
      'secret0',
      '測試甲',
      '@example.com',
      '_REFER',
      '_RECORD',
      'SIGN_FILE',
      'INVITE_TOKEN',
      'HASH',
    ]) {
      expect(json).not.toContain(leak);
    }
  });

  it('內部錯誤只回代碼', () => {
    expect(feed({ fail: true })).toEqual({ ok: false, error: 'internal' });
  });
});

describe('金鑰與快取', () => {
  it('錯誤、沒帶、未設、太短、拿看板的金鑰來用：都是 {ok:false}，也不讀試算表', () => {
    const open = load();
    const closed = load({ props: { progressFeedToken: null } });
    const short = load({ props: { progressFeedToken: 'short' } });
    for (const out of [
      open.gas.progressFeed_('wrong'),
      open.gas.progressFeed_(undefined),
      open.gas.progressFeed_(BOARD_TOKEN),
      open.gas.boardFeed_(TOKEN),
      closed.gas.progressFeed_(''),
      closed.gas.progressFeed_(TOKEN),
      short.gas.progressFeed_('short'),
    ]) {
      expect(out).toEqual({ ok: false });
    }
    expect(open.stats.opens + closed.stats.opens + short.stats.opens).toBe(0);
  });

  it('第二次走快取、內容相同；有快取時金鑰錯照樣擋', () => {
    const { gas, stats } = load({ tickets: [ticketRow('p1', 1)] });
    const first = gas.progressFeed_(TOKEN);
    const opens = stats.opens;
    expect(gas.progressFeed_(TOKEN)).toEqual(first);
    expect(stats.opens).toBe(opens);
    expect(gas.progressFeed_('wrong')).toEqual({ ok: false });
  });

  it('開關不是 1（未設、0、是）：金鑰對回 disabled、金鑰錯看不出開關狀態，都不讀試算表', () => {
    for (const progressFeedEnabled of [null, '', '0', '是', 'true']) {
      const { gas, stats } = load({ props: { progressFeedEnabled } });
      expect(gas.progressFeed_(TOKEN)).toEqual({ ok: false, error: 'disabled' });
      expect(gas.progressFeed_('wrong')).toEqual({ ok: false });
      expect(stats.opens).toBe(0);
    }
  });

  it('關掉立刻生效，不會繼續吐快取', () => {
    const props = { progressFeedEnabled: '1' };
    const { gas, store } = load({ props });
    expect(gas.progressFeed_(TOKEN).ok).toBe(true);
    store.progressFeedEnabled = '0';
    expect(gas.progressFeed_(TOKEN)).toEqual({ ok: false, error: 'disabled' });
  });

  it('沒設暫存試算表：回 draftDisabled', () => {
    expect(feed({ props: { draftSheetID: null } })).toEqual({ ok: false, error: 'draftDisabled' });
  });

  it('doGet ?feed=progress 回 JSON', () => {
    const { gas } = load();
    const get = (token) => JSON.parse(gas.doGet({ parameter: { feed: 'progress', token } }).text);
    expect(get(TOKEN).ok).toBe(true);
    expect(get('wrong')).toEqual({ ok: false });
  });
});
