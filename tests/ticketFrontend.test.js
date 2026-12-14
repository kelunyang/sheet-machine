// 號碼欄（Phase 33）前端顯示小工具
import { describe, it, expect } from 'vitest';
import { ticketRequiredMessage, submitTicketOf } from '../src/utils/ticket';

describe('ticketRequiredMessage', () => {
  it('帶前一份問卷的名稱', () => {
    expect(ticketRequiredMessage('報名問卷')).toContain('請先完成「報名問卷」');
  });
  it('沒名稱（問卷列表查不到）時說「前一份問卷」', () => {
    expect(ticketRequiredMessage('')).toContain('請先完成前一份問卷');
    expect(ticketRequiredMessage(undefined)).toContain('請先完成前一份問卷');
  });
});

describe('submitTicketOf', () => {
  it('送出成功才顯示號碼', () => {
    expect(submitTicketOf({ status: true, ticket: '1214-005' })).toBe('1214-005');
    expect(submitTicketOf({ status: false, ticket: '1214-005' })).toBe('');
  });
  it('舊後端沒有 ticket 欄位、或回傳是空的都不顯示', () => {
    expect(submitTicketOf({ status: true })).toBe('');
    expect(submitTicketOf(null)).toBe('');
  });
});
