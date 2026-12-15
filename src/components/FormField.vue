<template>
  <div class="form-field" :class="{ 'has-status-bar': showStatusBar }">
    <!-- 左側狀態邊界條：一條狀態色的細邊界（＝這一題到哪裡為止），頂端一個圖示標填答狀態
         （已回答／未回答／格式錯誤…）。文字說明走 tooltip，不佔版面 -->
    <div v-if="showStatusBar" class="form-field__status" :class="'is-' + fieldStatus.status">
      <el-tooltip :content="fieldStatus.result" placement="right">
        <span class="form-field__status-icon" role="img" :aria-label="fieldStatus.result">
          <i class="fa-solid" :class="STATUS_ICON[fieldStatus.status]"></i>
        </span>
      </el-tooltip>
      <!-- 這題跟上次送出的不一樣：接在狀態圖示下面，同一組標記（不佔題目的橫向版面） -->
      <el-tooltip v-if="showDiffMark" content="與上次送出不同" placement="right">
        <span class="form-field__diff-icon" role="img" aria-label="與上次送出不同">
          <i class="fa-solid fa-pen"></i>
        </span>
      </el-tooltip>
      <span class="form-field__status-line"></span>
    </div>
  <el-space direction="vertical" fill wrap class="ma1 pa2 xs12 breakword form-field__body">
    <el-alert :title="column.name" type="info" show-icon v-if="formatDetector('M', 'C', column)">
      <template #default>
        <span style="font-size: 1.5em" v-html="htmlConverter(column.content)"></span>
      </template>
    </el-alert>
    <div
      v-if="!/G/.test(column.type)"
      v-show="!formatDetector('M', 'C', column)"
      class="qTitle xs12"
    >
      {{ column.name }}
    </div>
    <!-- 唯讀展示欄（type=C）：直接把值攤出來給人看，沒有「答案來源」可切
         C-S 計算欄＝即時運算結果；C-T＝名冊該欄的文字；C-F＝名冊指定的檔案 -->
    <div v-if="formatDetector('S', 'C', column)" class="xs12 breakword">
      <span v-if="calcResult.ok">{{ calcResult.text }}</span>
      <!-- 設定有誤：只給填表人一句可行動的話，細節（給管理者看）走 tooltip；畫面絕不出現 NaN -->
      <el-tooltip v-else :content="calcResult.error" placement="top">
        <span class="calc-error">
          <el-icon class="el-icon--left"><i class="fa-solid fa-triangle-exclamation"></i></el-icon>
          這一題的計算設定有誤，請聯絡問卷管理者
        </span>
      </el-tooltip>
    </div>
    <div v-if="formatDetector('T', 'C', column)" class="xs12 breakword">
      {{ column.savedContent }}
    </div>
    <div v-if="formatDetector('F', 'C', column)" class="xs12 breakword">
      <el-link v-if="column.savedContent" :href="column.savedContent" target="_blank">
        <el-icon><i class="fa-solid fa-eye"></i></el-icon>系統提供的檔案（點擊開啟新分頁）
      </el-link>
      <span v-else class="captionWord">（系統沒有提供你對應的檔案）</span>
    </div>
    <!-- 號碼欄（C-K，Phase 33）：號碼由系統在送出時發（或從前一份問卷帶入），這裡只顯示 -->
    <div v-if="formatDetector('K', 'C', column)" class="xs12 breakword">
      <span v-if="column.savedContent" class="ticket-number">{{ column.savedContent }}</span>
      <span v-else class="captionWord">（送出後系統會發給你號碼）</span>
    </div>
    <!-- 簽名欄（C-W，Phase 32）：關主在這裡簽，簽完這一段就鎖住。按鈕交給 App（要開簽名 drawer、打 RPC）；
         沒有 signInfo（受邀者的唯讀畫面）只顯示說明 -->
    <div v-if="formatDetector('W', 'C', column)" class="xs12 breakword sign-field">
      <div v-if="column.content" class="sign-field__hint" v-html="htmlConverter(column.content)"></div>
      <template v-if="signInfo">
        <template v-if="signInfo.status === 'signed'">
          <img v-if="signInfo.image" :src="signInfo.image" :alt="column.name + '的簽名'" class="savedSignatureImg" />
          <div class="captionWord">
            <el-icon class="el-icon--left"><i class="fa-solid fa-lock"></i></el-icon>
            {{ signInfo.source === 'local' ? '已在這台裝置簽名' : '已由 ' + signInfo.email + ' 遠端簽名' }}，上方這一關的內容已鎖住
          </div>
          <el-button v-if="!signInfo.readonly" size="large" type="danger" plain :loading="signInfo.busy" @click="emitSign('clear')">
            <el-icon class="el-icon--left"><i class="fa-solid fa-eraser"></i></el-icon>清除簽名
          </el-button>
        </template>
        <template v-else-if="signInfo.status === 'pending'">
          <div class="captionWord">
            已邀請 {{ signInfo.email }} 遠端簽名（有效至 {{ dateConverter(signInfo.expireAt) }}），等待關主簽名中；這段期間上方內容鎖住
          </div>
          <div v-if="!signInfo.readonly" class="sign-field__actions">
            <el-button size="large" type="primary" :loading="signInfo.busy" @click="emitSign('refresh')">
              <el-icon class="el-icon--left"><i class="fa-solid fa-arrows-rotate"></i></el-icon>更新簽名狀態
            </el-button>
            <el-button size="large" type="info" :loading="signInfo.busy" @click="emitSign('revoke')">撤回邀請</el-button>
          </div>
        </template>
        <template v-else>
          <div v-if="signInfo.status === 'expired'" class="alertWord">
            寄給 {{ signInfo.email }} 的遠端簽名邀請已過期，可以重新寄或改在這台裝置簽
          </div>
          <el-button
            v-if="!signInfo.readonly"
            size="large"
            type="primary"
            :disabled="!signInfo.canSign"
            :loading="signInfo.busy"
            @click="emitSign('sign')"
          >
            <el-icon class="el-icon--left"><i class="fa-solid fa-signature"></i></el-icon>簽名
          </el-button>
          <div v-if="signInfo.reason" class="captionWord">{{ signInfo.reason }}</div>
        </template>
      </template>
      <div v-else class="captionWord">（關主簽名欄）</div>
    </div>
    <!-- 鎖住的作答欄（簽名欄位模式）與受邀者的唯讀畫面：輸入框收起來，把答案攤出來給人看 -->
    <div v-if="showValueBox" class="xs12 breakword locked-value">
      <div class="locked-value__text">{{ valueText }}</div>
      <div v-if="lockReason !== ''" class="captionWord">
        <el-icon class="el-icon--left"><i class="fa-solid fa-lock"></i></el-icon>{{ lockReasonText(lockReason) }}
      </div>
    </div>
    <!-- 作答欄（type=F）：答案來源切換器（預設值／你上次的／暫存／你現在填的，切了就自動帶入） -->
    <FieldValueSwitch
      v-if="formatDetector('', 'F', column)"
      :column="column"
      :column-db="columnDb"
      :enable-modify="enableModify"
    />
    <el-input
      v-show="enableModify"
      v-if="formatDetector('I|M|N|T|E|P', 'F', column)"
      size="large"
      class="xs12"
      :label="column.name"
      v-model="column.value"
      v-on:change="validate()"
      :disabled="isNoneDeclared"
      outline
    >
    </el-input>
    <el-input
      v-show="enableModify"
      v-if="formatDetector('X', 'F', column)"
      size="large"
      class="xs12"
      :label="column.name"
      v-model="column.value"
      v-on:change="validate()"
      :disabled="isNoneDeclared"
      :autosize="{ minRows: column.content[2], maxRows: column.content[3] }"
      show-word-limit
      :maxlength="column.content[0]"
      :minlength="column.content[1]"
      type="textarea"
      outline
    >
    </el-input>
    <el-select
      v-show="enableModify"
      v-if="formatDetector('S', 'F', column)"
      v-model="column.value"
      class="xs12"
      :placeholder="column.name"
      v-on:change="validate()"
      :disabled="isNoneDeclared"
      size="large"
    >
      <el-option
        v-for="item in column.content.split(';')"
        :key="item + column.tid + 'key'"
        :label="item"
        :value="item"
      />
    </el-select>
    <el-slider
      v-show="enableModify"
      v-if="formatDetector('L', 'F', column)"
      v-model="column.value"
      v-on:change="validate()"
      size="large"
      input-size="large"
      :step="column.content[0]"
      :min="column.content[1]"
      :max="column.content[2]"
      show-input
      show-stops
    />
    <el-button
      v-show="enableModify"
      v-if="formatDetector('P', 'F', column)"
      class="ma1 pa2 xs12"
      size="large"
      type="success"
      :disabled="isNoneDeclared"
      v-on:click="$emit('query-pc', column)"
    >
      按此自動填入郵遞區號（但你得自己確認對不對）
    </el-button>
    <!-- 檔案欄：就地選檔、選好自動上傳（2026-10-12 起不再開 drawer——獨立的上傳畫面加上
         「上傳成功」會讓人以為整份問卷交出去了）。下方平常是限制說明，上傳中換成進度條 -->
    <div v-show="enableModify" v-if="formatDetector('F', 'F', column)" class="xs12 file-field">
      <el-upload
        class="file-field__picker"
        :auto-upload="false"
        :show-file-list="false"
        :disabled="isNoneDeclared || upload.uploading"
        :on-change="pickFile"
      >
        <el-button
          class="pa2 xs12"
          size="large"
          type="success"
          :disabled="isNoneDeclared || upload.uploading"
          :loading="upload.uploading"
        >
          <el-icon v-if="!upload.uploading" class="el-icon--left"
            ><i class="fa-solid fa-paperclip"></i></el-icon
          >{{ uploadBtnText }}
        </el-button>
      </el-upload>
      <div v-if="upload.uploading" class="file-field__progress" role="status">
        <el-progress
          :percentage="100"
          :indeterminate="true"
          :duration="2"
          :show-text="false"
          :stroke-width="10"
        />
        <div class="captionWord">
          「{{ upload.filename }}」上傳中，請不要關閉視窗（上傳完成前不能送出問卷）
        </div>
      </div>
      <div v-else class="captionWord">{{ fileLimit }}</div>
      <div v-if="upload.error !== ''" class="alertWord">{{ upload.error }}</div>
    </div>
    <el-button
      v-show="enableModify"
      v-if="formatDetector('U', 'F', column)"
      class="ma1 pa2 xs12"
      size="large"
      type="success"
      :disabled="isNoneDeclared"
      v-on:click="$emit('multi-select', column)"
      >點此挑選你要的選項[{{
        column.value !== '' ? '已選' + column.value.split(';').length : '無選擇'
      }}]</el-button
    >
    <el-button
      v-show="enableModify"
      v-if="column.noneable && formatDetector('', 'F', column)"
      class="ma1 pa2 xs12 no-data-btn"
      :class="{ 'is-declared': isNoneDeclared }"
      size="large"
      v-on:click="toggleNoData()"
      >{{ isNoneDeclared ? '已填「無資料」（點此改回手動輸入）' : '這題我沒有資料' }}</el-button
    >
    <div v-show="enableModify" class="captionWord" v-if="column.nullable">這個欄位可以留空</div>
    <div v-show="enableModify" class="captionWord" v-if="column.group !== ''">
      {{ groupTip(column, columnDb) }}
    </div>
    <div v-show="enableModify" class="alertWord" v-if="column.status !== ''">
      {{ column.status }}
    </div>
    <!-- 檔案欄的限制說明已寫在選檔鈕正下方，這裡不重複 -->
    <div
      v-show="enableModify"
      class="captionWord"
      v-if="column.status === '' && !formatDetector('F', 'F', column)"
    >
      {{ formatHelper(column) }}
    </div>
  </el-space>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { htmlConverter } from '../utils/markdown';
import { dateConverter } from '../utils/formatters';
import { lockReasonText } from '../utils/signFields';
import {
  formatDetector,
  formatHelper,
  statusDetector,
  groupTip,
  validateColumn,
  noneDeclared,
} from '../utils/columnRules';
import { computeCalcColumn } from '../utils/formula';
import { REUSE_LAST_FILE } from '../utils/sentinels';
import { markUserInput, differsFromLast } from '../utils/fieldSources';
import { parseFileConfig, fileLimitText } from '../utils/fileUpload';
import { uploadStateFor } from '../composables/useFileUpload';
import FieldValueSwitch from './FieldValueSwitch.vue';

const props = defineProps({
  // 單一欄位物件（就地驗證會改寫 column.status / column.value）
  column: { type: Object, required: true },
  // 整份 columnDB：群組驗證與 C-S 計算欄需要
  columnDb: { type: Array, required: true },
  enableModify: { type: Boolean, default: false },
  // 簽名欄位模式（Phase 32）：這一題被哪一種鎖住（'signed'|'pending'|'order'，'' ＝沒鎖）。
  // 鎖住時呼叫端同時傳 enableModify=false 收起輸入框，這裡把答案攤出來
  lockReason: { type: String, default: '' },
  // 唯讀畫面也要看得到答案（受邀關主的畫面）：沒有鎖頭說明
  showValue: { type: Boolean, default: false },
  // 簽名欄（C-W）的狀態與按鈕可用性：{ status, source, email, expireAt, image, canSign, reason, readonly, busy }
  signInfo: { type: Object, default: null },
});

// upload-file 帶 { column, file }：選到檔案就交給 App 上傳（App 握有 token 與目前問卷）；
// sign-action 帶 { action: 'sign'|'clear'|'revoke'|'refresh', column }
const emit = defineEmits(['query-pc', 'upload-file', 'multi-select', 'sign-action']);

function emitSign(action) {
  emit('sign-action', { action, column: props.column });
}

const showValueBox = computed(
  () => formatDetector('', 'F', props.column) && (props.lockReason !== '' || props.showValue)
);
// 攤出來的答案：檔案欄的值是 fileID／哨兵，看不懂，改說人話
const valueText = computed(() => {
  const column = props.column;
  const value = column.value;
  if (formatDetector('F', 'F', column)) {
    if (value === REUSE_LAST_FILE) return '沿用上次上傳的檔案';
    if (value === '無資料') return '無資料';
    return value !== '' && value !== null && value !== undefined ? '已附上檔案' : '（沒有檔案）';
  }
  if (value === '' || value === null || value === undefined || (typeof value === 'number' && isNaN(value))) {
    return '（未填）';
  }
  if (formatDetector('U', 'F', column)) return value.toString().split(';').join('、');
  return value.toString();
});

// 計算欄（C-S）的顯示結果（Phase 30）：computeCalcColumn 永遠不丟例外，
// 設定有誤回 { ok: false, error }——在 render 裡丟例外會整頁白畫面
const calcResult = computed(() =>
  formatDetector('S', 'C', props.column)
    ? computeCalcColumn(props.column, props.columnDb)
    : { ok: true, text: '', error: '' }
);
// 左側狀態邊界條：只有作答欄（F-type）有；說明欄（M-C）與分組欄（G）不是題目，不掛
const showStatusBar = computed(() => formatDetector('', 'F', props.column));
const fieldStatus = computed(
  () => statusDetector(props.column) || { status: 'info', result: '' }
);
// statusDetector 的四種 status 各配一個 FA 圖示（顏色由 CSS 的 .is-* 給）
const STATUS_ICON = {
  success: 'fa-circle-check',
  danger: 'fa-circle-exclamation',
  warning: 'fa-circle-half-stroke',
  info: 'fa-circle-dot',
};

// 「與上次送出不同」：接在狀態圖示下面（只在可編輯時有意義——唯讀檢視沒有「這次要送出」這回事）
const showDiffMark = computed(() => props.enableModify && differsFromLast(props.column));

// 檔案欄這一題的上傳狀態（單例，見 composables/useFileUpload）
const upload = computed(() => uploadStateFor(props.column.id));
const fileLimit = computed(
  () => (props.column.must ? '[必填]' : '') + fileLimitText(parseFileConfig(props.column.content))
);

// 選檔鈕文案：刻意不寫「已上傳」——檔案附上了不等於問卷送出了
const uploadBtnText = computed(() => {
  if (upload.value.uploading) return '檔案上傳中';
  if (props.column.value === REUSE_LAST_FILE) return '沿用上次的檔案（點此改傳新檔案）';
  if (props.column.value !== '' && !noneDeclared(props.column)) {
    return '已附上檔案，問卷尚未送出（點此更換檔案）';
  }
  return '選擇檔案';
});

// el-upload 的 on-change：選到檔案就往上交，不在這裡打 RPC
function pickFile(uploadFile) {
  if (uploadFile && uploadFile.raw) {
    emit('upload-file', { column: props.column, file: uploadFile.raw });
  }
}

// D 欄位「無資料」雙態按鈕：狀態純粹從 value 導出，不另存旗標
const isNoneDeclared = computed(() => noneDeclared(props.column));

function toggleNoData() {
  props.column.value = isNoneDeclared.value ? '' : '無資料';
  // 宣告「無資料」也是使用者動手填的答案，記進「你現在填的」
  markUserInput(props.column);
  validateColumn(props.column, props.columnDb);
}

// 輸入元件的 change：使用者動手了 → 當下的值記成「你現在填的」，來源切到 user
// （切去看別的來源再切回來不會弄丟它）
function validate() {
  markUserInput(props.column);
  validateColumn(props.column, props.columnDb);
}
</script>

<style scoped>
/* 簽名欄（Phase 32）與鎖住題目的答案框：配色走全域變數 */
.sign-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px dashed var(--el-color-primary);
  border-radius: 6px;
}
.sign-field__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.sign-field__actions .el-button + .el-button {
  margin-left: 0;
}
.locked-value {
  padding: 8px 10px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
}
.locked-value__text {
  font-size: 1.2em;
  white-space: pre-wrap;
}

/* 計算欄設定有誤時的提示（Phase 30）：配色走全域變數，不寫死 hex */
.calc-error {
  color: var(--el-color-danger);
  cursor: help;
}

/* 檔案欄：選檔鈕撐滿寬度（el-upload 預設是 inline），下方接限制說明／進度條 */
.file-field__picker :deep(.el-upload) {
  display: flex;
  width: 100%;
}
.file-field__progress {
  margin-top: 6px;
}

/* 每題＝左側狀態邊界條 ＋ 右側內容。邊界條是一條細線（撐滿題高，當「這題到哪為止」的界線——
   長問卷裡題與題原本黏成一片），頂端一個圖示標填答狀態；狀態文字走 tooltip，不佔版面。
   顏色一律走配色表變數（用 currentColor 讓線與圖示同色），不寫死 hex。 */
.form-field {
  display: flex;
  align-items: stretch;
  width: 100%;
}
.form-field__body {
  flex: 1;
  min-width: 0; /* 不讓長字串把 flex 子項撐爆 */
}
.form-field__status {
  flex: 0 0 auto;
  width: 18px;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 6px 0 4px;
}
.form-field__status-icon {
  font-size: 14px;
  line-height: 1;
  cursor: help;
}
/* 「與上次送出不同」永遠是 warning 色，不跟著 .is-* 的狀態色走
   （它講的是「這次改了什麼」，跟「填得對不對」是兩回事） */
.form-field__diff-icon {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1;
  cursor: help;
  color: var(--el-color-warning-dark-2);
}
.form-field__status-line {
  flex: 1;
  width: 3px;
  margin-top: 4px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.55; /* 線比圖示淡一階：圖示是重點，線只是界線 */
}
.form-field__status.is-success {
  color: var(--el-color-success-dark-2);
}
.form-field__status.is-danger {
  color: var(--el-color-danger-dark-2);
}
.form-field__status.is-warning {
  color: var(--el-color-warning-dark-2);
}
.form-field__status.is-info {
  color: var(--el-text-color-secondary);
}

/* D 欄位「無資料」雙態按鈕：配色一律取自全域配色表變數（src/theme/colors.config.js）。
   用 .el-button.no-data-btn 兩類名提高權重，穩壓 Element Plus 預設的 .el-button 變數，
   靠設定 --el-button-* 自訂屬性上色（EP 內部樣式讀這些變數，含 hover/active）。
   未宣告態：奶油米底（--sm-alert-bg）＋深珊瑚紅框字（--el-color-danger-dark-2）——
   純珊瑚紅 --el-color-danger 疊奶油米僅 4.19:1 不及 AA，故框字用深一階（實測 5.80:1）。 */
.el-button.no-data-btn {
  --el-button-bg-color: var(--sm-alert-bg);
  --el-button-border-color: var(--el-color-danger-dark-2);
  --el-button-text-color: var(--el-color-danger-dark-2);
  --el-button-hover-bg-color: var(--el-color-danger-light-9);
  --el-button-hover-border-color: var(--el-color-danger-dark-2);
  --el-button-hover-text-color: var(--el-color-danger-dark-2);
  --el-button-active-bg-color: var(--el-color-danger-light-9);
  --el-button-active-border-color: var(--el-color-danger-dark-2);
  --el-button-active-text-color: var(--el-color-danger-dark-2);
}
/* 已宣告「無資料」態：實心珊瑚紅反白（白字疊珊瑚紅實測 5.44:1，AA 合規），
   一眼看出「已選無資料」是啟用狀態（沿用原 :plain 兩態的視覺區分意圖）。 */
.el-button.no-data-btn.is-declared {
  --el-button-bg-color: var(--el-color-danger);
  --el-button-border-color: var(--el-color-danger);
  --el-button-text-color: #ffffff;
  --el-button-hover-bg-color: var(--el-color-danger-dark-2);
  --el-button-hover-border-color: var(--el-color-danger-dark-2);
  --el-button-hover-text-color: #ffffff;
  --el-button-active-bg-color: var(--el-color-danger-dark-2);
  --el-button-active-border-color: var(--el-color-danger-dark-2);
  --el-button-active-text-color: #ffffff;
}
</style>
