// 號碼欄（Phase 33）的前端小工具：號碼由後端產生、前端只負責顯示。
// 後端規則見 Code.js「號碼欄」段與 plan/plan.md Phase 33。

// 第二份問卷登入被擋（還沒完成前一份、沒有號碼）時的提示
export function ticketRequiredMessage(sourceName) {
  const name = typeof sourceName === 'string' && sourceName !== '' ? '「' + sourceName + '」' : '前一份問卷';
  return '你還沒有號碼：請先完成' + name + '並送出，拿到號碼後才能登入這份問卷';
}

// writeRecord 回傳裡這次要給使用者看的號碼（送出失敗或沒有號碼欄＝''）
export function submitTicketOf(report) {
  if (!report || report.status !== true) return '';
  return typeof report.ticket === 'string' ? report.ticket : '';
}
