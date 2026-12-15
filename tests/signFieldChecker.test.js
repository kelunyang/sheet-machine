// 簽名欄位（Phase 32）在 tools/export.js 的部分：檢查器規則、PDF 佔位符判斷、匯出時簽名欄轉連結
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import _ from 'lodash';

const toolSource = readFileSync(new URL('../tools/export.js', import.meta.url), 'utf8');

function loadTool() {
  const factory = new Function(
    'LodashGS',
    'SpreadsheetApp',
    'PropertiesService',
    `${toolSource}\n;return {
      checkSignFields_, checkListRow_, checkReferFormat_, classifyPdfKeys_, pdfReferColumns_, injectRefer
    };`
  );
  return factory(
    { load: () => _ },
    { getUi: () => ({}) },
    { getScriptProperties: () => ({ getProperty: () => null }) }
  );
}

// 程序單：uid(P) q1 → w1 → q2 → w2；tk 是號碼欄（C-K）
function referRows({ w1Hint = '請確認日期', emptyFirstSegment = false } = {}) {
  const rows = [
    ['uid', 'q1', 'w1', 'q2', 'w2', 'tk'],
    ['學號', '日期', '導師簽名', '事由', '主任簽名', '號碼'],
    ['P', 'F', 'C', 'F', 'C', 'C'],
    ['T', 'T', 'W', 'T', 'W', 'K'],
    ['', '', '', '', '', ''],
    ['', '', w1Hint, '', '請確認事由', ''],
    ['', '', '', '', '', ''],
    ['', '', '', '', '', ''],
    ['S001', '', '', '', '', ''],
  ];
  if (emptyFirstSegment) {
    rows[2][1] = 'C';
    rows[3][1] = 'M';
  }
  return rows;
}
const referSS = (rows) => ({ getSheets: () => [{ getDataRange: () => ({ getValues: () => rows }) }] });

function listRow({ mode = '寬鬆', signatures = '', randomQ = '否' } = {}) {
  const row = new Array(17).fill('');
  row[0] = '請假程序單';
  row[1] = 'R'.repeat(30);
  row[2] = 'D'.repeat(30);
  row[3] = 1;
  row[4] = 2;
  row[6] = signatures;
  row[14] = randomQ;
  row[16] = mode;
  return row;
}

function check(row, rows = referRows()) {
  const report = { errors: [], warnings: [] };
  loadTool().checkSignFields_(row, referSS(rows), report);
  return report;
}

describe('檢查器：Q 簽名模式與簽名欄', () => {
  it('寬鬆＋有簽名欄＋G 欄空白：沒有錯誤，提醒要設 draftSheetID', () => {
    const report = check(listRow());
    expect(report.errors).toEqual([]);
    expect(report.warnings.join()).toContain('draftSheetID');
  });

  it('傳統卻有簽名欄：錯誤（簽名欄不會有按鈕）', () => {
    expect(check(listRow({ mode: '' })).errors.join()).toContain('Q 欄改成「寬鬆」或「嚴格」');
  });

  it('欄位模式卻沒有簽名欄：錯誤', () => {
    const rows = referRows();
    rows[3][2] = 'T';
    rows[3][4] = 'T';
    expect(check(listRow({ mode: '嚴格' }), rows).errors.join()).toContain('沒有簽名欄');
  });

  it('欄位模式還填了 G 簽名格：錯誤；開了亂數出題：警告', () => {
    const report = check(listRow({ signatures: '家長', randomQ: '是' }));
    expect(report.errors.join()).toContain('G 欄清空');
    expect(report.warnings.join()).toContain('不會亂數出題');
  });

  it('簽名欄沒寫說明、上方沒有題目：各一條警告', () => {
    const report = check(listRow(), referRows({ w1Hint: '', emptyFirstSegment: true }));
    expect(report.warnings.join()).toContain('content 是空的');
    expect(report.warnings.join()).toContain('不擔保任何內容');
  });

  it('Q 欄填了看不懂的值：checkListRow_ 報錯', () => {
    const report = { errors: [], warnings: [] };
    loadTool().checkListRow_(listRow({ mode: '嚴謹' }), report);
    expect(report.errors.join()).toContain('Q 簽名模式');
  });

  it('C-W 是合法的欄位格式（對照表單檢查不報 format 錯）', () => {
    const report = loadTool().checkReferFormat_(referSS(referRows()));
    expect(report.errors.filter((e) => /w1|w2/.test(e))).toEqual([]);
  });
});

describe('PDF 佔位符與匯出', () => {
  it('{{簽名欄ID}} 與 {{號碼欄ID}} 都對得到（web app 會插簽名圖／印號碼）', () => {
    const tool = loadTool();
    const results = tool.classifyPdfKeys_(['w1', 'tk'], tool.pdfReferColumns_(referRows()), []);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(results[0].label).toContain('簽名欄');
  });

  it('匯出時簽名欄的 fileID 轉成連結、沒簽的寫「無簽名」，不被名冊空白蓋掉', () => {
    const tool = loadTool();
    const headers = [
      { id: 'uid', type: 'P', format: 'T', pos: 0 },
      { id: 'w1', type: 'C', format: 'W', pos: 2 },
      { id: 'w2', type: 'C', format: 'W', pos: 4 },
    ];
    const headerByPos = {};
    headers.forEach((h) => {
      headerByPos[h.pos] = h;
    });
    const ctx = {
      headers,
      pKeyPos: 0,
      referMap: { S001: ['S001', '', '', '', '', ''] },
      headerByPos,
      sigCount: 0,
      dataCols: [5, 7, 9],
    };
    const row = [1, true, '📝S001', '', '', 'S001', '', 'SIGNFILE1', '', ''];
    const out = tool.injectRefer('S001', ctx, row);
    expect(out.slice(4)).toEqual(['📝S001', 'https://drive.google.com/open?id=SIGNFILE1', '無簽名']);
  });
});
