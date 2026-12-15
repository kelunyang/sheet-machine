// 簽名欄位（Phase 32，程序單）的純邏輯：哪些題目被鎖、哪一關的「簽名」能不能按。
// 問卷列表 Q 欄「簽名模式」＝寬鬆／嚴格時，對照表單的簽名欄（type C＋format W）把問卷切成一段一段：
// 每個簽名只擔保、只鎖住自己這一段（上一個簽名欄之後到自己；沒有上一個就從第一題開始）。
// 最後一個簽名欄之後的題目沒有人擔保。鎖只是畫面上的防呆——真正擋竄改的是後端：簽名當下記下這一段
// 答案的雜湊，送出時比對（Code.js 的 resolveFieldSignatures_）。
// 簽名狀態來自 useInvites 的 inviteStates（以欄位 ID 為格名）：沒 key＝沒簽；pending／expired／signed。
import { formatDetector } from './columnRules';

export const SIGN_MODE_TRADITIONAL = '傳統';
export const SIGN_MODE_LOOSE = '寬鬆';
export const SIGN_MODE_STRICT = '嚴格';

export function isFieldSignMode(mode) {
  return mode === SIGN_MODE_LOOSE || mode === SIGN_MODE_STRICT;
}

export function isSignColumn(column) {
  return formatDetector('W', 'C', column);
}

function isAnswerColumn(column) {
  return formatDetector('', 'F', column);
}

// 欄位依畫面順序（簽名欄位模式不亂數出題，畫面順序＝對照表單欄序）
export function signColumnsOf(columns) {
  return columns.filter(isSignColumn);
}

// 某簽名欄擔保的作答欄 ID（上一個簽名欄之後到它自己之間）；不是簽名欄回空陣列
export function segmentIdsOf(columns, signId) {
  let ids = [];
  for (const column of columns) {
    if (isSignColumn(column)) {
      if (column.id === signId) {
        return ids;
      }
      ids = [];
    } else if (isAnswerColumn(column)) {
      ids.push(column.id);
    }
  }
  return [];
}

// 簽名／寄邀請時交給後端算雜湊的答案：整份作答欄的 {id, value}，後端只取那一段
// （前端不必知道怎麼切，也不會因為切法不同算錯）
export function answerValuesOf(columns) {
  return columns.filter(isAnswerColumn).map((column) => ({ id: column.id, value: column.value }));
}

export function signStatusOf(inviteStates, signId) {
  const state = inviteStates ? inviteStates[signId] : undefined;
  return state && state.status ? state.status : 'none';
}

// 一關「佔著」它那一段：已簽，或遠端邀請還在等關主簽（關主看的是寄邀請那一刻的內容，期間不能改）。
// 過期的邀請不算——對方已經簽不了，填寫者可以改內容、改在這台裝置簽
function holdsSegment(status) {
  return status === 'signed' || status === 'pending';
}

export const LOCK_SIGNED = 'signed';
export const LOCK_PENDING = 'pending';
export const LOCK_ORDER = 'order';

// 整份問卷的鎖定狀態：
//   locks: { 欄位ID: 'signed'|'pending'|'order' }（沒列出＝可以改）
//   gates: { 簽名欄ID: { status, canSign, reason, aboveIds } }
//     canSign＝「簽名」按鈕能不能按（只看簽名狀態與順序；上方欄位格式要按下去時才驗）
//     aboveIds＝這一關上方的全部作答欄（按「簽名」時要先通過檢查的範圍）
// 寬鬆：還沒簽的關，下面可以先填。嚴格：前面有任何一關沒簽，下面全部鎖住；簽名要照順序
export function fieldSignLayout(columns, inviteStates, mode) {
  const locks = {};
  const gates = {};
  const strict = mode === SIGN_MODE_STRICT;
  const signColumns = signColumnsOf(columns);
  const statuses = signColumns.map((column) => signStatusOf(inviteStates, column.id));
  let firstUnsigned = statuses.findIndex((status) => status !== 'signed');
  if (firstUnsigned === -1) {
    firstUnsigned = signColumns.length;
  }
  let segment = 0; // 目前走到第幾段（＝下一個遇到的簽名欄的索引；走完所有簽名欄後是尾段）
  let aboveIds = [];
  for (const column of columns) {
    if (isSignColumn(column)) {
      const index = segment;
      const status = statuses[index];
      let canSign = !holdsSegment(status);
      let reason = '';
      if (strict && index > 0 && statuses[index - 1] !== 'signed') {
        canSign = false;
        reason = '要先完成上一關「' + signColumns[index - 1].name + '」的簽名';
      }
      gates[column.id] = { status, canSign, reason, aboveIds: aboveIds.slice() };
      segment += 1;
      continue;
    }
    if (!isAnswerColumn(column)) {
      continue;
    }
    aboveIds.push(column.id);
    if (segment < signColumns.length && holdsSegment(statuses[segment])) {
      locks[column.id] = statuses[segment] === 'signed' ? LOCK_SIGNED : LOCK_PENDING;
    } else if (strict && segment > firstUnsigned) {
      locks[column.id] = LOCK_ORDER;
    }
  }
  return { locks, gates };
}

// 還沒簽好的簽名欄（送出前檢查用；遠端邀請還在等的也算沒簽好）
export function unsignedColumns(columns, inviteStates) {
  return signColumnsOf(columns).filter((column) => signStatusOf(inviteStates, column.id) !== 'signed');
}

const LOCK_TEXT = {
  [LOCK_SIGNED]: '這一關已經簽名，內容鎖住了；要修改請先到這一關的簽名欄按「清除簽名」',
  [LOCK_PENDING]: '這一關已寄出遠端簽名邀請，等關主簽名期間內容鎖住；要修改請先撤回邀請',
  [LOCK_ORDER]: '要等上方的簽名完成之後才能填寫',
};

export function lockReasonText(lock) {
  return LOCK_TEXT[lock] || '';
}
