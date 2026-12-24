// 郵遞區號查詢結果 → 欄位要填的值與要顯示的訊息（純函數）。
// value 為 null＝不動使用者原本填的；status 為空字串＝查詢成功，
// 此時 notice 是要請使用者核對的提示（服務沒回地址就是空字串）。
const MANUAL = '（手動輸入後去點其他的欄位，本訊息即會消失）';

export function postCodeOutcome(result, digits) {
  if (result && result.retryMinutes > 0) {
    return {
      value: null,
      status: `查詢太頻繁，請 ${result.retryMinutes} 分鐘後再試，或者自己輸入${MANUAL}`,
    };
  }
  if (!result || !result.ok) {
    return {
      value: null,
      status: `自動查詢郵遞區號服務異常，請自己上網查郵遞區號吧${MANUAL}`,
    };
  }
  const data = result.data || {};
  const full = String((digits === 6 ? data.zipcode6 : data.zipcode) || '');
  if (full.length >= digits) {
    // 使用者可能漏寫縣市或打錯路名，把服務認成的地址講出來讓他自己核對
    const notice = data.address ? `依「${data.address}」查得，請確認是不是你的地址` : '';
    return { value: full.substring(0, digits), status: '', notice };
  }

  // 查不到要的碼數：把服務給的線索講出來，不能默默留白
  const hints = [];
  const candidates = (data.candidates || []).filter((c) => String(c.zipcode).length >= digits);
  if (candidates.length > 0) {
    const list = candidates
      .slice(0, 3)
      .map((c) => `${c.zipcode.substring(0, digits)}（${c.address}）`);
    hints.push(`可能是 ${list.join('、')}${candidates.length > 3 ? ' 等' : ''}`);
  } else if (data.zipcode) {
    hints.push(`只查得到前 3 碼 ${String(data.zipcode).substring(0, 3)}`);
  }
  if (data.suggestions && data.suggestions.length > 0) {
    hints.push(`路名是不是「${data.suggestions.slice(0, 3).join('」或「')}」？`);
  }
  const hint = hints.length > 0 ? `（${hints.join('；')}）` : '';
  return {
    value: '',
    status: `無法確定你的地址所屬的 ${digits} 碼郵遞區號${hint}，請修正地址或者自己輸入${MANUAL}`,
  };
}
