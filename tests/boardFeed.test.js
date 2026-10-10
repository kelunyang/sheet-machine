// 電子紙看板饋送（doGet ?feed=board）：
// 1. boardFeedSheets_ 篩選（只留進行中）→ 排序（最急在前）→ 最多 4 份 → 白名單組欄位
// 2. 輸出鍵名鎖死：getQList_ 物件裡的 record／refer／email 一個都不能帶出去
// 3. 流程節點與前端 buildFlowChips 一致（兩邊各寫一份，這裡比 label 序列）
// 4. 權杖：錯誤、沒帶、屬性未設／太短回應完全一樣 {ok:false}
// 5. doGet 只有 feed=board 才走 ContentService，其餘照舊走 HtmlService
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import _ from 'lodash';
import { buildFlowChips } from '../src/utils/sheetFlow.js';

const source = readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8');

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const TOKEN = 'test-board-feed-token-0123456789abcdef';

// getQList_() 回傳物件的完整形狀（含看板絕對不能送出的欄位）
function qSheet(overrides) {
  return {
    record: 'RECORD_SHEET_ID',
    name: '測試問卷',
    refer: 'REFER_SHEET_ID',
    dueDate: NOW + 5 * DAY,
    viewDate: NOW + 30 * DAY,
    enableModify: true,
    signatures: [],
    comment: '備註',
    loginTip: '請用學號登入',
    submitTip: '送出提示',
    loginfailTip: '登入失敗提示',
    email: 'admin@example.com',
    writeAllowed: true,
    randomQ: false,
    pdfEnabled: false,
    draftEnabled: true,
    createdAt: NOW - 7 * DAY,
    ...overrides,
  };
}

// 清單分頁的一列（A:O）
function listRow({ name = '測試問卷', dueDate = Date.now() + 5 * DAY } = {}) {
  const row = new Array(15).fill('');
  row[0] = name;
  row[1] = 'REFER_SHEET_ID';
  row[2] = 'RECORD_SHEET_ID';
  row[3] = String(dueDate);
  row[4] = String(Date.now() + 60 * DAY);
  row[8] = '請用學號登入';
  row[11] = '是';
  row[12] = 'admin@example.com';
  row[13] = '是';
  return row;
}

function loadGas({ store = {}, listRows = [listRow()], listFails = false } = {}) {
  const factory = new Function(
    'LodashGS',
    'PropertiesService',
    'SpreadsheetApp',
    'DriveApp',
    'CacheService',
    'ContentService',
    'HtmlService',
    `${source}\n;return { doGet, boardFeed_, boardFeedSheets_, boardFlowSteps_, constantTimeEquals_ };`
  );
  const values = [new Array(15).fill('表頭'), ...listRows];
  return factory(
    { load: () => _ },
    { getScriptProperties: () => ({ getProperty: (key) => (key in store ? store[key] : null) }) },
    {
      openById: () => {
        if (listFails) throw new Error('boom SECRET_SPREADSHEET_ID');
        return {
          getSheets: () => [
            { getMaxColumns: () => 15, getRange: () => ({ getValues: () => values }) },
          ],
        };
      },
    },
    { getFileById: () => ({ getDateCreated: () => new Date(NOW - 7 * DAY) }) },
    { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    {
      MimeType: { JSON: 'JSON' },
      createTextOutput: (text) => ({
        kind: 'content',
        text,
        mime: null,
        setMimeType(mime) {
          this.mime = mime;
          return this;
        },
      }),
    },
    {
      createHtmlOutputFromFile: () => ({ getContent: () => '<html><head></head></html>' }),
      createHtmlOutput: (content) => ({
        kind: 'html',
        content,
        setTitle() {
          return this;
        },
        addMetaTag() {},
      }),
    }
  );
}

describe('boardFeedSheets_ 篩選與排序', () => {
  const gas = loadGas();

  it('已截止、writeAllowed=false、dueDate=0／NaN 的問卷不出現', () => {
    const out = gas.boardFeedSheets_(
      [
        qSheet({ name: '已截止', dueDate: NOW - 1 }),
        qSheet({ name: '剛好截止', dueDate: NOW }),
        qSheet({ name: '不開放', writeAllowed: false }),
        qSheet({ name: '沒截止日', dueDate: 0 }),
        qSheet({ name: '截止日壞掉', dueDate: NaN }),
        qSheet({ name: '進行中' }),
      ],
      NOW
    );
    expect(out.map((sheet) => sheet.title)).toEqual(['進行中']);
  });

  it('依截止時間由近到遠，超過 4 份只留最急的 4 份', () => {
    const lists = [5, 1, 6, 3, 2, 4].map((days) =>
      qSheet({ name: '第' + days + '天截止', dueDate: NOW + days * DAY })
    );
    const out = gas.boardFeedSheets_(lists, NOW);
    expect(out.map((sheet) => sheet.title)).toEqual([
      '第1天截止',
      '第2天截止',
      '第3天截止',
      '第4天截止',
    ]);
  });

  it('沒有進行中的問卷回空陣列', () => {
    expect(gas.boardFeedSheets_([], NOW)).toEqual([]);
  });
});

describe('boardFeedSheets_ 欄位', () => {
  const gas = loadGas();

  it('輸出物件的鍵只有 title／loginTip／startAt／endAt／steps（record／refer／email 不外流）', () => {
    const [sheet] = gas.boardFeedSheets_([qSheet({ signatures: ['家長', '導師'] })], NOW);
    expect(Object.keys(sheet).sort()).toEqual(['endAt', 'loginTip', 'startAt', 'steps', 'title']);
    sheet.steps.forEach((step) => {
      expect(Object.keys(step).sort()).toEqual(['at', 'done', 'label']);
    });
  });

  it('整份輸出找不到試算表 ID、信箱、簽名格名稱與其他提示文字', () => {
    const json = JSON.stringify(
      gas.boardFeedSheets_([qSheet({ signatures: ['家長', '導師'] })], NOW)
    );
    [
      'RECORD_SHEET_ID',
      'REFER_SHEET_ID',
      'admin@example.com',
      '家長',
      '導師',
      '備註',
      '送出提示',
      '登入失敗提示',
    ].forEach((leak) => expect(json).not.toContain(leak));
  });

  it('時間都是 Unix 秒（不是毫秒）', () => {
    const [sheet] = gas.boardFeedSheets_([qSheet()], NOW);
    expect(sheet.startAt).toBe(Math.floor((NOW - 7 * DAY) / 1000));
    expect(sheet.endAt).toBe(Math.floor((NOW + 5 * DAY) / 1000));
    expect(sheet.steps[0].at).toBe(sheet.startAt);
    expect(sheet.steps[sheet.steps.length - 1].at).toBe(sheet.endAt);
  });

  it('建立時間取不到（0／NaN）給 0', () => {
    [0, NaN, undefined].forEach((createdAt) => {
      const [sheet] = gas.boardFeedSheets_([qSheet({ createdAt })], NOW);
      expect(sheet.startAt).toBe(0);
      expect(sheet.steps[0].at).toBe(0);
    });
  });

  it('title 去頭尾空白；loginTip 的 Markdown 與換行原樣保留', () => {
    const tip = '**請用學號登入**\n\n- 一人只能填一次\n- [說明](https://example.com)';
    const [sheet] = gas.boardFeedSheets_(
      [qSheet({ name: '  社團調查 ', loginTip: '\n' + tip + '  ' })],
      NOW
    );
    expect(sheet.title).toBe('社團調查');
    expect(sheet.loginTip).toBe(tip);
  });
});

describe('流程節點', () => {
  const gas = loadGas();

  it('沒有簽名格：開始→填寫→填寫結束，只有頭尾帶時間、只有開始 done', () => {
    const steps = gas.boardFlowSteps_(qSheet());
    expect(steps.map((step) => step.label)).toEqual(['開始', '填寫', '填寫結束']);
    expect(steps.map((step) => step.at > 0)).toEqual([true, false, true]);
    expect(steps.map((step) => step.done)).toEqual([true, false, false]);
  });

  it('有簽名格才出現「簽名 ×n」', () => {
    const steps = gas.boardFlowSteps_(qSheet({ signatures: ['家長', '導師'] }));
    expect(steps.map((step) => step.label)).toEqual(['開始', '填寫', '簽名 ×2', '填寫結束']);
    expect(steps[2]).toEqual({ label: '簽名 ×2', at: 0, done: false });
  });

  it('節點定義與前端 buildFlowChips 一致（進行中的問卷）', () => {
    [[], ['家長'], ['家長', '導師', '學生']].forEach((signatures) => {
      const sheet = qSheet({ signatures });
      expect(gas.boardFlowSteps_(sheet).map((step) => step.label)).toEqual(
        buildFlowChips(sheet, NOW).map((chip) => chip.label)
      );
    });
  });
});

describe('權杖', () => {
  it('定時比較：相同才 true，長度不同、非字串都 false', () => {
    const gas = loadGas();
    expect(gas.constantTimeEquals_(TOKEN, TOKEN)).toBe(true);
    expect(gas.constantTimeEquals_(TOKEN + 'x', TOKEN)).toBe(false);
    expect(gas.constantTimeEquals_(TOKEN.slice(0, -1), TOKEN)).toBe(false);
    expect(gas.constantTimeEquals_('x' + TOKEN.slice(1), TOKEN)).toBe(false);
    expect(gas.constantTimeEquals_(undefined, TOKEN)).toBe(false);
    expect(gas.constantTimeEquals_('', TOKEN)).toBe(false);
  });

  it('權杖正確：ok:true、generatedAt 為秒、sheets 走白名單', () => {
    const gas = loadGas({ store: { boardFeedToken: TOKEN, listSheetID: 'LIST' } });
    const out = gas.boardFeed_(TOKEN);
    expect(out.ok).toBe(true);
    expect(Math.abs(out.generatedAt - Math.floor(Date.now() / 1000))).toBeLessThan(5);
    expect(out.sheets).toHaveLength(1);
    expect(Object.keys(out.sheets[0]).sort()).toEqual([
      'endAt',
      'loginTip',
      'startAt',
      'steps',
      'title',
    ]);
  });

  it('錯誤、沒帶、屬性未設、屬性太短：回應完全一樣 {ok:false}', () => {
    const open = loadGas({ store: { boardFeedToken: TOKEN, listSheetID: 'LIST' } });
    const closed = loadGas({ store: { listSheetID: 'LIST' } });
    const blank = loadGas({ store: { boardFeedToken: '   ', listSheetID: 'LIST' } });
    const short = loadGas({ store: { boardFeedToken: 'short', listSheetID: 'LIST' } });
    [
      open.boardFeed_('wrong'),
      open.boardFeed_(undefined),
      open.boardFeed_(''),
      closed.boardFeed_(TOKEN),
      closed.boardFeed_(undefined),
      closed.boardFeed_(''),
      blank.boardFeed_(''),
      blank.boardFeed_('   '),
      short.boardFeed_('short'),
    ].forEach((out) => expect(out).toEqual({ ok: false }));
  });

  it('內部錯誤只回代碼，不帶堆疊或試算表 ID', () => {
    const gas = loadGas({ store: { boardFeedToken: TOKEN, listSheetID: 'LIST' }, listFails: true });
    const out = gas.boardFeed_(TOKEN);
    expect(out).toEqual({ ok: false, error: 'internal' });
  });
});

describe('doGet 分流', () => {
  const store = { boardFeedToken: TOKEN, listSheetID: 'LIST', systemTitle: '測試' };

  it('feed=board 走 ContentService 回 JSON', () => {
    const out = loadGas({ store }).doGet({ parameter: { feed: 'board', token: TOKEN } });
    expect(out.kind).toBe('content');
    expect(out.mime).toBe('JSON');
    expect(JSON.parse(out.text).ok).toBe(true);
  });

  it('feed=board 權杖錯或沒帶：JSON {"ok":false}', () => {
    const gas = loadGas({ store });
    expect(gas.doGet({ parameter: { feed: 'board', token: 'wrong' } }).text).toBe('{"ok":false}');
    expect(gas.doGet({ parameter: { feed: 'board' } }).text).toBe('{"ok":false}');
  });

  it('沒帶 feed／feed 是別的值／沒有參數：照舊回網頁', () => {
    const gas = loadGas({ store });
    [{ parameter: {} }, { parameter: { feed: 'other', token: TOKEN } }, undefined].forEach((e) => {
      expect(gas.doGet(e).kind).toBe('html');
    });
  });
});
