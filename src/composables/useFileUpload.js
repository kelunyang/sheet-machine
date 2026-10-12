import { reactive, computed } from 'vue';
import _ from 'lodash';
import { gasRun } from './useGasRpc';
import { parseFileConfig, checkPickedFile } from '../utils/fileUpload';

// 檔案欄就地上傳的單例狀態（2026-10-12 起取代 FileUploadDrawer）：
//   columnId → { uploading, filename, error }
// FormField 讀自己那一欄的狀態畫進度條／錯誤；App 讀 anyUploading 停用送出鈕。
// **狀態刻意不放在 column 物件上**——columnDB 一變動就會被寫進暫存，「上傳中」跟著落地的話，
// 重新整理後還原出來就是一個永遠轉不完的進度條。
// GAS 的 google.script.run 不回報傳輸進度，所以只有「上傳中／結束」兩態，沒有百分比。
const uploads = reactive({});
const IDLE = Object.freeze({ uploading: false, filename: '', error: '' });

export function uploadStateFor(columnId) {
  return uploads[columnId] || IDLE;
}

export const anyUploading = computed(() => _.some(uploads, (upload) => upload.uploading));

// 換問卷／重新登入時清掉上一輪留下的錯誤訊息（還在傳的不動，等它自己結束）
export function clearUploadErrors() {
  _.forEach(_.keys(uploads), (columnId) => {
    if (!uploads[columnId].uploading) {
      delete uploads[columnId];
    }
  });
}

function readBytes(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = (e) => resolve([...new Int8Array(e.target.result)]);
    fr.onerror = () => reject(new Error('讀取檔案失敗，請重新選擇檔案'));
    fr.readAsArrayBuffer(file);
  });
}

// 回傳 { status, fileID, fileURL, message }，status：
//   invalid ＝檔案不合規（沒開始傳）／ ok ／ expired ＝登入逾時 ／ failed ＝後端拒絕或傳輸失敗
// onStart 只在通過檢查、真的開始傳的時候呼叫一次（給呼叫端發「上傳中」提示）
export async function uploadColumnFile({ column, file, sheet, authToken, onStart }) {
  const columnId = column.id;
  const problem = checkPickedFile(parseFileConfig(column.content), file);
  if (problem !== '') {
    uploads[columnId] = { uploading: false, filename: '', error: problem };
    return { status: 'invalid', fileID: '', fileURL: '', message: problem };
  }
  uploads[columnId] = { uploading: true, filename: file.name, error: '' };
  if (onStart) {
    onStart();
  }
  try {
    const bytes = await readBytes(file);
    const report = await gasRun('saveFile', sheet.refer, sheet.record, authToken, columnId, {
      filename: file.name,
      mimeType: file.type,
      bytes: bytes,
    });
    if (report.tokenExpired) {
      uploads[columnId] = { uploading: false, filename: '', error: '' };
      return { status: 'expired', fileID: '', fileURL: '', message: '' };
    }
    if (report.status) {
      uploads[columnId] = { uploading: false, filename: file.name, error: '' };
      return { status: 'ok', fileID: report.fileID, fileURL: report.fileURL, message: '' };
    }
    const reason = _.join(report.errorLog, '、') || '上傳失敗，請稍後再試';
    uploads[columnId] = { uploading: false, filename: '', error: reason };
    return { status: 'failed', fileID: '', fileURL: '', message: reason };
  } catch (err) {
    const reason = err && err.message ? err.message : '上傳失敗，請稍後再試';
    uploads[columnId] = { uploading: false, filename: '', error: reason };
    return { status: 'failed', fileID: '', fileURL: '', message: reason };
  }
}
