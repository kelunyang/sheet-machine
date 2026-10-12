// 檔案欄（F-F）的設定解析與選檔檢查（純函數）。
// 對照表單 content = "類型說明;mime正則;大小上限MB;儲存資料夾ID"（第 4 段只有後端 saveFile 用）。
// 這裡的檢查只是讓使用者早點知道檔案不合規、省一趟上傳——真正的把關在後端 saveFile_
// （同一條 mime 正則、同一個大小算法），兩邊規則必須一致。

export const DEFAULT_MAX_MB = 1;

export function parseFileConfig(content) {
  let config = { mimeAlt: '', mimePattern: '', maxSize: DEFAULT_MAX_MB };
  if (content === undefined || content === null || content === '') {
    return config;
  }
  let parts = String(content).split(';');
  if (parts[0]) {
    config.mimeAlt = parts[0];
  }
  if (parts[1]) {
    config.mimePattern = parts[1];
  }
  let size = parseInt(parts[2], 10);
  if (!isNaN(size)) {
    config.maxSize = size;
  }
  return config;
}

// 題目下方的限制說明（上傳中會換成進度條）
export function fileLimitText(config) {
  return (
    '檔案類型：' +
    (config.mimeAlt === '' ? '無限制' : config.mimeAlt) +
    '／檔案大小上限：' +
    config.maxSize +
    'MB／只能選 1 個檔案，選好後自動上傳'
  );
}

// 選到的檔案合不合規：合規回空字串，否則回給使用者看的原因
export function checkPickedFile(config, file) {
  if (!file) {
    return '沒有選到檔案';
  }
  if (!new RegExp(config.mimePattern, 'i').test(file.type || '')) {
    return (
      '無法接受你的檔案格式' + (config.mimeAlt === '' ? '！' : '，只接受' + config.mimeAlt + '！')
    );
  }
  if (file.size > config.maxSize * 1000000) {
    return '檔案超過' + config.maxSize + 'MB 大小限制！';
  }
  return '';
}
