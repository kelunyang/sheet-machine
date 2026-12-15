// 簽名欄位（Phase 32）前端的鎖定規則：分段鎖、寬鬆／嚴格、清除只解鎖那一關
import { describe, it, expect } from 'vitest';
import {
  isFieldSignMode,
  segmentIdsOf,
  answerValuesOf,
  fieldSignLayout,
  unsignedColumns,
  lockReasonText,
} from '../src/utils/signFields';

// q1 → w1 → q2 → w2 → q3（尾段）；m 是說明欄（C-M），不算題目
const columns = [
  { id: 'm', name: '說明', type: 'C', format: 'M', value: '' },
  { id: 'q1', name: '日期', type: 'F', format: 'T', value: '12/20' },
  { id: 'w1', name: '導師簽名', type: 'C', format: 'W', value: '' },
  { id: 'q2', name: '事由', type: 'F', format: 'T', value: 5 },
  { id: 'w2', name: '主任簽名', type: 'C', format: 'W', value: '' },
  { id: 'q3', name: '備註', type: 'F', format: 'T', value: '' },
];
const states = (map) => {
  const out = {};
  for (const [id, status] of Object.entries(map)) out[id] = { status };
  return out;
};

describe('基本', () => {
  it('只有寬鬆／嚴格是簽名欄位模式', () => {
    expect(isFieldSignMode('寬鬆')).toBe(true);
    expect(isFieldSignMode('嚴格')).toBe(true);
    expect(isFieldSignMode('傳統')).toBe(false);
    expect(isFieldSignMode(undefined)).toBe(false);
  });

  it('segmentIdsOf：上一個簽名欄之後到自己，說明欄不算', () => {
    expect(segmentIdsOf(columns, 'w1')).toEqual(['q1']);
    expect(segmentIdsOf(columns, 'w2')).toEqual(['q2']);
    expect(segmentIdsOf(columns, 'q1')).toEqual([]);
  });

  it('answerValuesOf：交給後端的是全部作答欄的原值', () => {
    expect(answerValuesOf(columns)).toEqual([
      { id: 'q1', value: '12/20' },
      { id: 'q2', value: 5 },
      { id: 'q3', value: '' },
    ]);
  });
});

describe('寬鬆', () => {
  it('都沒簽：全部可以改，每一關都能簽（下面可以先填）', () => {
    const { locks, gates } = fieldSignLayout(columns, {}, '寬鬆');
    expect(locks).toEqual({});
    expect(gates.w1.canSign).toBe(true);
    expect(gates.w2.canSign).toBe(true);
    expect(gates.w2.aboveIds).toEqual(['q1', 'q2']);
  });

  it('第一關簽了：只鎖第一段；第二關遠端邀請中：第二段也鎖；尾段永遠可改', () => {
    const { locks, gates } = fieldSignLayout(columns, states({ w1: 'signed', w2: 'pending' }), '寬鬆');
    expect(locks).toEqual({ q1: 'signed', q2: 'pending' });
    expect(gates.w1.canSign).toBe(false);
    expect(gates.w2.canSign).toBe(false);
  });

  it('清掉第一關（第二關還簽著）：只解鎖第一段', () => {
    const { locks } = fieldSignLayout(columns, states({ w2: 'signed' }), '寬鬆');
    expect(locks).toEqual({ q2: 'signed' });
  });

  it('過期的遠端邀請不佔段：可以改、可以改在這台裝置簽', () => {
    const { locks, gates } = fieldSignLayout(columns, states({ w1: 'expired' }), '寬鬆');
    expect(locks).toEqual({});
    expect(gates.w1.canSign).toBe(true);
  });
});

describe('嚴格', () => {
  it('都沒簽：第一段可填，下面全部鎖住；第二關不能先簽', () => {
    const { locks, gates } = fieldSignLayout(columns, {}, '嚴格');
    expect(locks).toEqual({ q2: 'order', q3: 'order' });
    expect(gates.w1.canSign).toBe(true);
    expect(gates.w2.canSign).toBe(false);
    expect(gates.w2.reason).toContain('導師簽名');
  });

  it('第一關簽了：第二段開放、尾段仍鎖', () => {
    const { locks, gates } = fieldSignLayout(columns, states({ w1: 'signed' }), '嚴格');
    expect(locks).toEqual({ q1: 'signed', q3: 'order' });
    expect(gates.w2.canSign).toBe(true);
  });

  it('全部簽了：尾段開放', () => {
    const { locks } = fieldSignLayout(columns, states({ w1: 'signed', w2: 'signed' }), '嚴格');
    expect(locks).toEqual({ q1: 'signed', q2: 'signed' });
  });

  it('清掉第一關：第一段解鎖可改，第二關的簽名保留（第二段照樣鎖），尾段又鎖回去', () => {
    const { locks, gates } = fieldSignLayout(columns, states({ w2: 'signed' }), '嚴格');
    expect(locks).toEqual({ q2: 'signed', q3: 'order' });
    expect(gates.w1.canSign).toBe(true);
  });
});

describe('送出前與文案', () => {
  it('unsignedColumns：遠端邀請還在等也算沒簽好', () => {
    const names = unsignedColumns(columns, states({ w1: 'signed', w2: 'pending' })).map((c) => c.name);
    expect(names).toEqual(['主任簽名']);
  });

  it('每一種鎖都有說明文字', () => {
    expect(lockReasonText('signed')).toContain('清除簽名');
    expect(lockReasonText('pending')).toContain('撤回邀請');
    expect(lockReasonText('order')).toContain('上方的簽名');
    expect(lockReasonText(undefined)).toBe('');
  });
});
