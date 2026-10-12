// 檔案欄就地上傳（2026-10-12）：設定解析／選檔檢查的純函數，以及上傳狀態單例。
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { parseFileConfig, fileLimitText, checkPickedFile } from '../src/utils/fileUpload';

vi.mock('../src/composables/useGasRpc', () => ({ gasRun: vi.fn() }));
import { gasRun } from '../src/composables/useGasRpc';
import {
  uploadColumnFile,
  uploadStateFor,
  anyUploading,
  clearUploadErrors,
} from '../src/composables/useFileUpload';

// 測試環境是 node、沒有 FileReader；正式程式刻意用 FileReader（iPadOS 13 的 Safari 沒有 file.arrayBuffer）
class FakeFileReader {
  readAsArrayBuffer(file) {
    file.arrayBuffer().then((buf) => this.onload({ target: { result: buf } }));
  }
}
vi.stubGlobal('FileReader', FakeFileReader);

describe('parseFileConfig', () => {
  it('空設定＝不限類型、上限 1MB', () => {
    expect(parseFileConfig('')).toEqual({ mimeAlt: '', mimePattern: '', maxSize: 1 });
  });
  it('拆出類型說明、mime 正則、大小上限（第 4 段資料夾 ID 前端不用）', () => {
    expect(parseFileConfig('圖片或PDF;image|pdf;5;folderId')).toEqual({
      mimeAlt: '圖片或PDF',
      mimePattern: 'image|pdf',
      maxSize: 5,
    });
  });
  it('段數不足或大小不是數字時退回預設，不產生 undefined／NaN', () => {
    expect(parseFileConfig('圖片')).toEqual({ mimeAlt: '圖片', mimePattern: '', maxSize: 1 });
    expect(parseFileConfig('圖片;image;abc').maxSize).toBe(1);
  });
});

describe('fileLimitText', () => {
  it('列出類型與大小上限', () => {
    const text = fileLimitText(parseFileConfig('圖片;image;3'));
    expect(text).toContain('圖片');
    expect(text).toContain('3MB');
  });
  it('沒設類型時寫無限制', () => {
    expect(fileLimitText(parseFileConfig(''))).toContain('無限制');
  });
});

describe('checkPickedFile（規則與後端 saveFile_ 一致）', () => {
  const config = parseFileConfig('圖片;image;2');
  it('類型、大小都合規回空字串', () => {
    expect(checkPickedFile(config, { type: 'image/png', size: 2000000 })).toBe('');
  });
  it('類型不符', () => {
    expect(checkPickedFile(config, { type: 'application/pdf', size: 10 })).toContain('圖片');
  });
  it('超過大小上限（剛好等於上限算合規）', () => {
    expect(checkPickedFile(config, { type: 'image/png', size: 2000001 })).toContain('2MB');
  });
  it('瀏覽器給不出 type 的檔案：有限制就擋、沒限制就放', () => {
    expect(checkPickedFile(config, { type: '', size: 10 })).not.toBe('');
    expect(checkPickedFile(parseFileConfig(''), { type: '', size: 10 })).toBe('');
  });
});

describe('uploadColumnFile 的狀態流轉', () => {
  const sheet = { refer: 'R', record: 'C' };
  const column = { id: 'F01', name: '附件', content: '圖片;image;1' };
  const file = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' });

  beforeEach(() => {
    gasRun.mockReset();
    clearUploadErrors();
  });

  it('不合規的檔案不打 RPC、不叫 onStart，錯誤留在該欄', async () => {
    const onStart = vi.fn();
    const bad = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    const result = await uploadColumnFile({ column, file: bad, sheet, authToken: 't', onStart });
    expect(result.status).toBe('invalid');
    expect(gasRun).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
    expect(uploadStateFor('F01').error).not.toBe('');
    expect(anyUploading.value).toBe(false);
  });

  it('上傳期間 anyUploading 為真，成功後歸零並回 fileID', async () => {
    let release;
    gasRun.mockReturnValue(new Promise((resolve) => (release = resolve)));
    const onStart = vi.fn();
    const pending = uploadColumnFile({ column, file, sheet, authToken: 't', onStart });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(anyUploading.value).toBe(true);
    expect(uploadStateFor('F01')).toMatchObject({ uploading: true, filename: 'a.png' });
    await vi.waitFor(() => expect(gasRun).toHaveBeenCalled());
    expect(gasRun.mock.calls[0].slice(0, 5)).toEqual(['saveFile', 'R', 'C', 't', 'F01']);
    expect(gasRun.mock.calls[0][5]).toMatchObject({ filename: 'a.png', mimeType: 'image/png' });
    release({ status: true, fileID: 'fid', fileURL: 'url', errorLog: [] });
    expect(await pending).toMatchObject({ status: 'ok', fileID: 'fid', fileURL: 'url' });
    expect(anyUploading.value).toBe(false);
    expect(uploadStateFor('F01').error).toBe('');
  });

  it('後端拒絕：錯誤訊息留在該欄，送出鈕恢復', async () => {
    gasRun.mockResolvedValue({ status: false, errorLog: ['表單已過時'], fileID: '', fileURL: '' });
    const result = await uploadColumnFile({ column, file, sheet, authToken: 't' });
    expect(result).toMatchObject({ status: 'failed', message: '表單已過時' });
    expect(uploadStateFor('F01').error).toBe('表單已過時');
    expect(anyUploading.value).toBe(false);
  });

  it('傳輸失敗（RPC reject）也一定會解除上傳中', async () => {
    gasRun.mockRejectedValue(new Error('網路斷線'));
    const result = await uploadColumnFile({ column, file, sheet, authToken: 't' });
    expect(result).toMatchObject({ status: 'failed', message: '網路斷線' });
    expect(anyUploading.value).toBe(false);
  });

  it('登入逾時回 expired，不留錯誤訊息', async () => {
    gasRun.mockResolvedValue({ status: false, tokenExpired: true, errorLog: ['x'] });
    const result = await uploadColumnFile({ column, file, sheet, authToken: 't' });
    expect(result.status).toBe('expired');
    expect(uploadStateFor('F01').error).toBe('');
  });

  it('clearUploadErrors 清掉已結束的錯誤', async () => {
    gasRun.mockRejectedValue(new Error('x'));
    await uploadColumnFile({ column, file, sheet, authToken: 't' });
    clearUploadErrors();
    expect(uploadStateFor('F01').error).toBe('');
  });
});
