// 郵遞區號查詢：後端 queryPC 的登入檢查／次數限制／金鑰標頭／不洩漏地址，與前端結果判斷
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import _ from 'lodash';
import { postCodeOutcome } from '../src/utils/postCode.js';

const source = readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8');
const REFER = 'REFER_SHEET_ID';
const ADDRESS = '測試市測試區測試路1號';
const buf = (d) =>
  typeof d === 'string' ? Buffer.from(d, 'utf8') : Buffer.from(d.map((b) => b & 0xff));

function load({
  props = {},
  respond = () => ({ code: 200, body: '{"zipcode":"999001","zipcode6":"999001"}' }),
} = {}) {
  const store = {
    jwtSecret: 's1',
    draftEncSecret: 's2',
    postCodeAPI: 'https://pc.test/zip?adrs=',
    ...props,
  };
  const cache = {};
  const calls = [];
  const globals = {
    LodashGS: { load: () => _ },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (k) => (k in store ? store[k] : null) }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (k in cache ? cache[k] : null),
        put: (k, v) => {
          cache[k] = v;
        },
      }),
    },
    Utilities: {
      Charset: { UTF_8: 'utf8' },
      computeHmacSha256Signature: (data, key) => [
        ...createHmac('sha256', buf(key)).update(buf(data)).digest(),
      ],
      base64EncodeWebSafe: (d) => buf(d).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64DecodeWebSafe: (s) => [...Buffer.from(s, 'base64url')],
      newBlob: (d) => ({
        getDataAsString: () => buf(d).toString('utf8'),
        getBytes: () => [...buf(d)],
      }),
    },
    UrlFetchApp: {
      fetch: (url, options) => {
        calls.push({ url, options });
        const r = respond(url);
        return { getResponseCode: () => r.code, getContentText: () => r.body };
      },
    },
  };
  const gas = new Function(...Object.keys(globals), `${source}\n;return { queryPC, signJwt_ };`)(
    ...Object.values(globals)
  );
  const now = Math.floor(Date.now() / 1000);
  const token = (extra = {}) =>
    gas.signJwt_(
      { pkey: '011310', refer: REFER, iat: now, exp: now + 3600, ...extra },
      store.jwtSecret
    );
  return { gas, token, calls, cache };
}

afterEach(() => vi.restoreAllMocks());

describe('queryPC', () => {
  it('沒登入、token 錯誤、過期、別份問卷、受邀者：都不會打外部服務', () => {
    const { gas, token, calls } = load();
    for (const t of [
      undefined,
      '',
      'x.y.z',
      token({ exp: 1 }),
      token({ refer: 'OTHER' }),
      token({ invite: 'i1' }),
    ]) {
      expect(gas.queryPC(REFER, t, ADDRESS)).toEqual({ ok: false, tokenExpired: true });
    }
    expect(calls).toHaveLength(0);
  });

  it('登入者可查；有設金鑰才送標頭，網址不含金鑰', () => {
    const plain = load();
    expect(plain.gas.queryPC(REFER, plain.token(), ADDRESS)).toEqual({
      ok: true,
      data: { zipcode: '999001', zipcode6: '999001' },
    });
    expect(plain.calls[0].options.headers).toBeUndefined();

    const keyed = load({ props: { postCodeKey: 'secret-key' } });
    keyed.gas.queryPC(REFER, keyed.token(), ADDRESS);
    expect(keyed.calls[0].options.headers).toEqual({ Authorization: 'Bearer secret-key' });
    expect(keyed.calls[0].url).toBe('https://pc.test/zip?adrs=' + encodeURIComponent(ADDRESS));
  });

  it('超過次數就擋，不同人分開算，cache 不留主鍵', () => {
    const { gas, token, calls, cache } = load({ props: { postCodeMax: '2' } });
    expect(gas.queryPC(REFER, token(), ADDRESS).ok).toBe(true);
    expect(gas.queryPC(REFER, token(), ADDRESS).ok).toBe(true);
    const third = gas.queryPC(REFER, token(), ADDRESS);
    expect(third.ok).toBe(false);
    expect(third.retryMinutes).toBeGreaterThan(0);
    expect(calls).toHaveLength(2);
    expect(gas.queryPC(REFER, token({ pkey: '011311' }), ADDRESS).ok).toBe(true);
    expect(JSON.stringify(cache)).not.toContain('011310');
  });

  it('空地址不打外部服務；過長的截斷', () => {
    const { gas, token, calls } = load();
    expect(gas.queryPC(REFER, token(), ' ')).toEqual({ ok: true, data: {} });
    expect(calls).toHaveLength(0);
    gas.queryPC(REFER, token(), 'a'.repeat(500));
    expect(calls[0].url).toBe('https://pc.test/zip?adrs=' + 'a'.repeat(200));
  });

  it('服務失敗：回 ok:false，紀錄與回傳都不含地址', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const responders = [
      () => ({ code: 401, body: '{}' }),
      () => ({ code: 200, body: '<html>' }),
      (url) => {
        throw new Error('DNS error: ' + url);
      },
    ];
    for (const respond of responders) {
      const { gas, token } = load({ respond });
      expect(gas.queryPC(REFER, token(), ADDRESS)).toEqual({ ok: false });
    }
    expect(log).toHaveBeenCalledTimes(3);
    const text = JSON.stringify(log.mock.calls);
    expect(text).not.toContain(encodeURIComponent(ADDRESS));
    expect(text).not.toContain(ADDRESS);
  });
});

describe('postCodeOutcome', () => {
  const ok = (data) => ({ ok: true, data });

  it('查到就填，依碼數截斷', () => {
    const data = { zipcode: '999001', zipcode6: '999001' };
    expect(postCodeOutcome(ok(data), 6)).toEqual({ value: '999001', status: '', notice: '' });
    expect(postCodeOutcome(ok(data), 3)).toEqual({ value: '999', status: '', notice: '' });
    expect(postCodeOutcome(ok({ zipcode: '999', zipcode6: '' }), 3)).toEqual({
      value: '999',
      status: '',
      notice: '',
    });
  });

  it('服務有回辨識到的地址就請使用者核對', () => {
    const r = postCodeOutcome(ok({ zipcode: '999001', zipcode6: '999001', address: ADDRESS }), 3);
    expect(r).toMatchObject({ value: '999', status: '' });
    expect(r.notice).toContain(ADDRESS);
  });

  it('要 6 碼卻只有 3 碼：一定有訊息（舊版會默默留白）', () => {
    const r = postCodeOutcome(ok({ zipcode: '999', zipcode6: '' }), 6);
    expect(r.value).toBe('');
    expect(r.status).toContain('只查得到前 3 碼 999');
  });

  it('列出候選與路名建議', () => {
    const candidates = ['999001', '999002'].map((zipcode) => ({ zipcode, address: ADDRESS }));
    const r = postCodeOutcome(ok({ zipcode: '999', zipcode6: '', candidates }), 6);
    expect(r.status).toContain('999001');
    expect(r.status).toContain('999002');
    const s = postCodeOutcome(ok({ zipcode: '999', zipcode6: '', suggestions: ['測試路一段'] }), 6);
    expect(s.status).toContain('路名是不是「測試路一段」？');
  });

  it('查無、服務異常、太頻繁都有訊息；後兩者不清掉使用者已填的值', () => {
    expect(postCodeOutcome(ok({ zipcode: '', zipcode6: '' }), 3)).toMatchObject({ value: '' });
    expect(postCodeOutcome({ ok: false }, 3).value).toBeNull();
    expect(postCodeOutcome(undefined, 3).status).not.toBe('');
    expect(postCodeOutcome({ ok: false, retryMinutes: 5 }, 3)).toMatchObject({ value: null });
    expect(postCodeOutcome({ ok: false, retryMinutes: 5 }, 3).status).toContain('5 分鐘');
  });
});
