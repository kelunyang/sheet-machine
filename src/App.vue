<template>
  <el-drawer :close-on-press-escape="false"
    v-model="columnDialog.show"
    direction="btt"
    size="100%"
    :with-header="false"
    body-class="drawer-flow-body"
    :title="'你正在' + viewTip + '問卷：' + currentQuery">
      <div class="drawer-flow-title">你正在{{ viewTip }}問卷：{{ currentQuery }}</div>
      <LifecycleTimeline
        :start-at="currentSheet ? currentSheet.createdAt : 0"
        :end-at="currentSheet ? currentSheet.dueDate : 0"
        start-label="問卷建立"
        end-label="問卷結束"
        ended-text="已經無法填寫"
        quiet
      />
      <FormToolbar
        :show-jwt="authToken !== ''"
        :remaining-time="remainingTime"
        :session-percentage="sessionPercentage"
        :renewing="renewing"
        :temp-found="tempFound"
        :draft-enabled="draftEnabled"
        :draft-saving="draftSaving"
        :view-only="viewOnly"
        :has-last-submit="lastSubmit.length > 0"
        :submit-count="requestCount.length"
        :last-submit-at="requestCount.lastTick"
        :local-draft-at="localDraftAt"
        :online-draft-at="onlineDraftAt"
        v-model:enable-modify="enableModify"
        @renew="handleRenewClick"
        @save-draft="saveDraftOnline()"
        @export-temp="tempTransfer.openExport()"
        @import-temp="importTempFromToolbar()"
        @download-result="downloadResult()"
      />
      <el-space direction="vertical" fill wrap style="width: 100%">
        <el-alert title="問卷提示" type="warning" show-icon v-if="alertWords !== ''" v-show="scriptError.message === ''">
          <template #default>
            <span style="font-size: 1.5em" v-html="HTMLConverter(alertWords)"></span>
          </template>
        </el-alert>
        <ErrorAlert :message="scriptError.message" />
        <!-- 「填寫狀態」el-alert 已退役（Phase 27）：次數／最後送出時間／本機與遠端備份
             全部搬進上方 FormToolbar 的狀態 tag 群，「共 N 題」交給 FieldTimeline 的開場台詞 -->
        <FieldTimeline v-if="!viewOnly" :columns="columnDB" />
        <FormField
          v-for="dataColumn in columnDB"
          :key="dataColumn.tid"
          :id="'formfield-' + dataColumn.tid"
          :column="dataColumn"
          :column-db="columnDB"
          :enable-modify="enableModify && lockOf(dataColumn) === ''"
          :lock-reason="lockOf(dataColumn)"
          :sign-info="signInfoFor(dataColumn)"
          @query-pc="queryPC"
          @upload-file="uploadFile"
          @multi-select="multiSelect"
          @sign-action="onSignAction"
        />
      </el-space>
      <template #footer>
        <div class="formFooter">
          <div class="formFooter__hint" v-if="!viewOnly && !enableModify">
            問卷目前唯讀，想修改請點上方的鎖頭 <i class="fa-solid fa-lock"></i> 按鈕解鎖
          </div>
          <div class="formFooter__hint" v-else-if="!viewOnly && anyUploading">
            檔案上傳中，上傳完成後才能送出，請不要關閉視窗
          </div>
          <div class="formFooter__hint" v-else-if="!viewOnly && checkData()">
            請確認必填欄位都已填，並且不可以有格式錯誤（紅字）才可以送出喔！
          </div>
          <div class="formFooter__buttons">
            <el-button v-if="tempFound" size="large" type="danger" v-on:click="clearTemp()" :disabled="anyUploading">清除暫存答案（會重新載入問卷）</el-button>
            <el-button v-else size="large" type="info" v-on:click="endView()" :disabled="anyUploading">檢視完畢</el-button>
            <el-button v-if="!viewOnly" size="large" type="primary" v-on:click="authMod()" :disabled="!enableModify || checkData() || anyUploading" :loading="submitChecking">{{ submitButtonText }}</el-button>
          </div>
        </div>
      </template>
  </el-drawer>
  <el-drawer :close-on-press-escape="false"
    :with-header="false"
    body-class="drawer-flow-body"
    v-model="sheetsDialog.show"
    direction="btt"
    size="100%"
    title="可供檢視／填答的表單">
    <div class="drawer-flow-title">可供檢視／填答的表單</div>
    <JwtCountdownBar
      v-if="authToken !== ''"
      class="drawer-sticky-top"
      :remaining-time="remainingTime"
      :session-percentage="sessionPercentage"
      :renewing="renewing"
      @renew="handleRenewClick"
    />
    <ErrorAlert :message="scriptError.message" />
    <el-space direction="vertical" fill wrap class="sheet-card-list" style="width: 100%">
      <el-alert
        title="重要公告"
        type="warning"
        show-icon
        :closable="false"
        class="ma1 xs12"
        v-if="announcement !== ''">
        <div class="breakword" v-html="HTMLConverter(announcement)"></div>
      </el-alert>
      <div class="xs12" style="font-size: 1em; color: #666; text-align: center;" v-if="sheets.length === 0">無資料</div>
      <SheetCard
        v-for="sheet in sheets"
        :key="sheet.id"
        :sheet="sheet"
        @open="openSheet(sheet.id)"
      />
      <el-button class="ma1 pa2 xs12" size="large" type="info" v-on:click="inviteCodeDialog.show = true">
        我有簽名邀請碼（我只是簽名者之一）
      </el-button>
      <AppFooter />
    </el-space>
  </el-drawer>
  <el-drawer :close-on-press-escape="false"
    :with-header="false"
    body-class="drawer-flow-body"
    v-model="signatureDialog.show"
    direction="btt"
    size="100%"
    :title="signatureDrawerTitle">
    <div class="drawer-flow-title">{{ signatureDrawerTitle }}</div>
    <SignatureToolbar
      :show-jwt="authToken !== ''"
      :remaining-time="remainingTime"
      :session-percentage="sessionPercentage"
      :renewing="renewing"
      :signature-count="signatures.length"
      :current-index="currentSignature"
      :can-invite="draftEnabled && !viewOnly"
      :invite-busy="inviteBusy"
      :has-invites="hasInviteCards"
      @renew="handleRenewClick"
      @next="nextSignature()"
      @clear="clearSignature()"
      @invite="fieldSignColumn !== null ? inviteFieldSlot() : inviteSlot(signatureTip)"
      @refresh="refreshInviteStates()"
    />
    <!-- 簽名欄位模式（Phase 32）：從欄位上的「簽名」打開，只簽這一關 -->
    <el-alert v-if="fieldSignColumn !== null" :title="'請關主確認問卷內容後，在灰框內簽「' + fieldSignColumn.name + '」'" type="warning" show-icon :closable="false">
      <template #default>
        <div v-if="fieldSignColumn.content" style="font-size: 1.5em" v-html="HTMLConverter(fieldSignColumn.content)"></div>
        <span style="font-size: 1.2em">
          簽完會立刻存起來，這一關的內容隨即鎖住（要修改得先清除簽名、再請關主重簽）。簽名需親簽（或得到授權），否則可能違反刑法217條偽造署押罪
        </span>
      </template>
    </el-alert>
    <el-alert title="簽名不得為空" type="error" show-icon v-if="emptySignatures.length > 0">
      <template #default>
        <span style="font-size: 1.5em">
          {{ emptySignatures.join("、") }}的簽名不得留空，否則無法繼續提交問卷！（你忘記按上方的「下一個簽名」？）
        </span>
      </template>
    </el-alert>
    <el-alert title="你已經提交過簽名了" type="warning" show-icon v-if="savedSignatures.length > 0 && fieldSignColumn === null">
      <template #default>
        <span style="font-size: 1.5em">
          以下是你提交過的簽名存檔，再次提交會洗掉舊的簽名喔！
        </span>
        <div>
          <img
            v-for="(sign, k) in savedSignatures"
            :key="'sign' + k"
            :src="sign"
            :alt="'第' + (k + 1) + '個存檔簽名'"
            class="savedSignatureImg"
          />
        </div>
      </template>
    </el-alert>
    <el-space direction="vertical" :fill="true" wrap style="width: 100%">
      <template v-for="name in allSignNames" :key="'invite-' + name">
        <el-card v-if="inviteStateFor(name).status !== 'none'" shadow="never">
          <template #header>
            <div class="inviteCardHeader">
              <div class="inviteCardHeader__title">
                <span style="font-weight: bold; font-size: 1.2em">「{{ name }}」的簽名</span>
                <el-tag
                  :type="inviteStateFor(name).status === 'signed' ? 'success' : inviteStateFor(name).status === 'expired' ? 'danger' : 'warning'">
                  {{ inviteStateFor(name).status === 'signed' ? '已簽名' : inviteStateFor(name).status === 'expired' ? '邀請已過期' : '授權中' }}
                </el-tag>
              </div>
              <!-- 已簽名格只有 2 顆操作，攤平不做單項 dropdown；pending/expired 攤平主行動、其餘收進「更多 ▾」 -->
              <div class="inviteCardHeader__actions" v-if="inviteStateFor(name).status === 'signed'">
                <el-button size="large" type="primary" :loading="inviteBusy" v-on:click="resendSlot(name)">
                  簽名有問題？作廢舊簽名重發
                </el-button>
                <el-button size="large" type="danger" :loading="inviteBusy" v-on:click="revokeSlot(name)">
                  撤回這個簽名，在本機重簽
                </el-button>
              </div>
              <div class="inviteCardHeader__actions" v-else>
                <el-button size="large" type="primary" :loading="inviteBusy" v-on:click="resendSlot(name)">
                  重發授權信
                </el-button>
                <el-dropdown trigger="click" @command="(command) => onInviteCommand(command, name)">
                  <el-button size="large" type="info" :loading="inviteBusy">
                    更多<el-icon class="el-icon--right"><i class="fa-solid fa-chevron-down"></i></el-icon>
                  </el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="change">更換簽名者Email</el-dropdown-item>
                      <el-dropdown-item command="revoke" divided>撤回授權，在這個裝置簽名</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </div>
          </template>
          <div v-if="inviteStateFor(name).status === 'signed'">
            <img :src="inviteStateFor(name).image" :alt="name + '的遠端簽名'" class="savedSignatureImg" />
            <div class="captionWord">已由受邀者（{{ inviteStateFor(name).email }}）遠端簽署完成，這一格會直接使用這個簽名送出</div>
          </div>
          <div v-else>
            <div class="captionWord">
              已邀請 {{ inviteStateFor(name).email }}（{{ inviteStateFor(name).status === 'expired' ? '已於' : '有效至' }}{{ dateConverter(inviteStateFor(name).expireAt) }}{{ inviteStateFor(name).status === 'expired' ? '過期' : '' }}），等待對方簽名中；對方簽完之前你無法送出問卷。對方簽好後，請你按最上方的「更新邀請狀態」載入
            </div>
          </div>
        </el-card>
      </template>
      <template v-if="signatures.length > 0">
        <el-alert v-if="fieldSignColumn === null" :title="'你正在簽第' + (currentSignature + 1) + '組簽名，本機共' + signatures.length + '組'" type="warning" show-icon>
          <template #default>
            <span style="font-size: 1.5em">
              <span style="font-weight: bold;">請在灰框內簽下「 {{ signatureTip }}」的簽名（需在本機簽{{ signatures.length }}組，這是第{{ currentSignature + 1 }}組）</span>，請注意，簽名需親簽（或得到授權），否則可能違反刑法217條偽造署押罪</span>
          </template>
        </el-alert>
        <el-carousel ref="signaturePad" :autoplay="false" indicator-position="none" arrow="never" @change="changeSignature">
          <el-carousel-item v-for="signature in signatures" :key="signature.id">
            <el-progress :percentage="signature.percentage" :status="signature.progressStatus">
              <template #default="{ percentage }">
                <span>{{ percentage }}%</span>
                <span v-if="signature.showWarning" style="color: red;">
                  簽名須佔有簽名板的0.5%以上面積
                </span>
              </template>
            </el-progress>
            <canvas class="signaturePad" :width="signatureWidth" :height="signatureHeight" />
          </el-carousel-item>
        </el-carousel>
      </template>
      <el-alert v-else-if="pendingInviteNames.length === 0 && allSignNames.length > 0" title="全部簽名已完成" type="success" show-icon>
        <template #default>
          <span style="font-size: 1.5em">所有簽名格都已完成（含遠端簽名），請按下方按鈕繼續</span>
        </template>
      </el-alert>
    </el-space>
    <template #footer>
      <div class="formFooter">
        <div class="formFooter__buttons" v-if="fieldSignColumn !== null">
          <el-button size="large" type="primary" v-on:click="closeFieldSign()" :disabled="inviteBusy">取消，回到問卷</el-button>
          <el-button size="large" type="danger" v-on:click="confirmFieldSign()" :disabled="signatureSubmitStatus.isDisabled" :loading="inviteBusy">
            {{ signatureSubmitStatus.isDisabled ? '簽名須佔簽名板的0.5%以上面積才可儲存' : '簽好了，儲存簽名' }}
          </el-button>
        </div>
        <div class="formFooter__buttons" v-else>
          <el-button size="large" type="primary" v-on:click="reverseBody()">剛剛輸入的有誤，回去修改</el-button>
          <el-button size="large" type="danger" v-on:click="endSignature()" :disabled="signatureSubmitStatus.isDisabled">{{ signatureSubmitStatus.message }}</el-button>
        </div>
      </div>
    </template>
  </el-drawer>
  <el-drawer :close-on-press-escape="false"
    :with-header="false"
    body-class="drawer-flow-body"
    v-model="loginDialog.show"
    direction="btt"
    size="100%"
    :title="'確認身分以' + viewTip + '問卷：'+currentQuery">
    <div class="drawer-flow-title">確認身分以{{ viewTip }}問卷：{{ currentQuery }}</div>
    <LifecycleTimeline
      :start-at="currentSheet ? currentSheet.createdAt : 0"
      :end-at="currentSheet ? currentSheet.dueDate : 0"
      start-label="問卷建立"
      end-label="問卷結束"
      ended-text="已經無法填寫"
    />
    <el-alert title="確認身分中" type="info" show-icon v-if="loginStatus">
      <template #default>
        <span style="font-size: 1.5em">
          正在確認你的身分以及查詢你是否有填過，請稍候
        </span>
      </template>
    </el-alert>
    <el-alert title="Google帳號狀態" type="info" show-icon v-if="googleStatus !== undefined">
      <template #default>
        <span style="font-size: 1.5em">
          {{ googleStatus === '' ? '你還沒登入Google帳號吧？開個新分頁登入之後重新整理本頁就可以了' : '目前登入的Gmail帳號是：' + googleStatus }}
        </span>
      </template>
    </el-alert>
    <el-alert title="表單關閉" type="warning" show-icon v-if="!writeAllowed">
      <template #default>
        <span style="font-size: 1.5em">
          本表單暫時關閉，有任何問題請洽管理員
        </span>
      </template>
    </el-alert>
    <el-alert :title="saveSuccessed ? '儲存成功' : '儲存失敗'" :type="saveSuccessed ? 'success' : 'error'" show-icon v-if="saveSuccessed !== undefined">
      <template #default>
        <span style="font-size: 1.5em">
          {{ saveSuccessed ? dateConverter(writeTick) + "已寫入，如果想查詢你最後一次填寫結果，重新登入即可查看" : "你輸入的格式錯誤，請依照下面訊息重新修正" }}
        </span>
      </template>
    </el-alert>
    <!-- 號碼欄（Phase 33）：這次送出拿到的號碼，緊跟「儲存成功」 -->
    <el-alert v-if="saveSuccessed && submitTicket !== ''" title="你的號碼" type="success" show-icon :closable="false">
      <template #default>
        <span class="ticket-number">{{ submitTicket }}</span>
        <div style="font-size: 1.5em">接下來的關卡都會用到這個號碼，建議截圖留存；重新登入這份問卷也看得到</div>
      </template>
    </el-alert>
    <!-- 送出後 PDF 沒產生的原因緊跟「儲存成功」，同屬這次送出的狀態；產生成功時不另出提示，
         連結就是下方的綠色「下載PDF」 -->
    <el-alert v-if="saveSuccessed && submitPdf.message !== ''" title="這次沒有產生 PDF" type="warning" show-icon :closable="false">
      <template #default>
        <span style="font-size: 1.5em">{{ submitPdf.message }}</span>
      </template>
    </el-alert>
    <ErrorAlert :message="scriptError.message" />
    <!-- 登入頁「取得我的 PDF」的結果放在上方提示區，與其他狀態訊息同一處（不夾在按鈕與結束頁內容之間） -->
    <el-alert v-if="myPdf !== null" title="你的 PDF 已備妥" type="success" show-icon :closable="false">
      <template #default>
        <span style="font-size: 1.5em">
          內容是你 {{ dateConverter(myPdf.lastTick) }} 送出的版本：
          <el-link :href="myPdf.url" target="_blank" type="primary">
            開啟 PDF
          </el-link>
        </span>
      </template>
    </el-alert>
    <el-alert title="問卷提示" type="warning" show-icon v-show="scriptError.message === '' && saveSuccessed === undefined">
      <template #default>
        <span style="font-size: 1.5em" v-html='HTMLConverter(loginTip)'></span>
      </template>
    </el-alert>
    <el-space direction="vertical" fill wrap style="width: 100%">
      <div class="qTitle xs12" v-if="saveSuccessed" v-html='HTMLConverter(submitTip)'></div>
      <el-space direction="vertical" fill wrap class="ma1 pa2 xs12" v-for="authColumn in authDB" :key="authColumn.tid">
        <div class="qTitle xs12" v-if="!/G/.test(authColumn.type)">{{ authColumn.name }}</div>
        <el-input
          v-if="formatDetector('I|N|T|E|M', 'A|P', authColumn)"
          size="large"
          class="xs12"
          :label="authColumn.name"
          v-model="authColumn.value"
          :show-password="/P/.test(authColumn.type)"
          v-on:change="valField(authColumn)"
          outline>
        </el-input>
        <el-select
          v-if="formatDetector('S', 'A|P', authColumn)"
          v-model="authColumn.value"
          class="xs12"
          :placeholder="authColumn.name"
          v-on:change="valField(authColumn)"
          size="large">
          <el-option
            v-for="item in authColumn.content.split(';')"
            :key="item+authColumn.tid+'key'"
            :label="item"
            :value="item"
          />
        </el-select>
        <el-button v-if="formatDetector('G', 'P', authColumn)" class="ma1 pa2 xs12" size="large" type="danger" v-on:click="loginGmail(authColumn)" v-show="!loginStatus">按此驗證你的Google帳號以進入表單</el-button>
        <div class="alertWord" v-if="authColumn.status !== ''">{{ authColumn.status }}</div>
        <div class="captionWord" v-if="authColumn.status === ''">{{ formatHelper(authColumn) }}</div>
      </el-space>
      <!-- 認證後的兩條路並排（都吃上方同一組認證欄位）：紅色＝登入後進去填寫、
           藍色＝只查自己填了沒（不進填寫 drawer）。窄螢幕由 .login-action-row 的 flex-wrap 疊起。
           有開「輸出PDF」的問卷（Phase 31），藍色那顆換成「取得我的 PDF」——能拿到 PDF 就等於知道填過了。
           送出成功後 authDB 會清成空陣列（結束頁沒有認證欄位）：整排收起來，否則藍色按鈕會帶空認證打後端、
           必定「登入失敗」。結束頁的綠色「下載PDF」直接用 writeRecord 回傳的連結（submitPdf），不用再按 -->
      <div class="login-action-row" v-show="!loginStatus && authDB.length > 0">
        <el-button v-if="authtypeCheck()" class="ma1 pa1" size="large" type="danger" :disabled="checkAuth()" v-on:click="loginView()">{{ checkAuth() ? "格式錯誤或有空值，修正後才可以送出" : "登入後" + viewTip + "表單" }}</el-button>
        <el-button v-if="pdfEnabled" class="ma1 pa1" size="large" type="primary" :disabled="checkAuth()" v-on:click="fetchMyPdf()">
          {{ checkAuth() ? "填好上面的認證欄位才能取得" : "取得我的 PDF" }}
        </el-button>
        <el-button v-else class="ma1 pa1" size="large" type="primary" :disabled="checkAuth()" v-on:click="viewMyStatus()">{{ checkAuth() ? "填好上面的認證欄位才能查詢" : "查詢是否填寫" }}</el-button>
      </div>
      <!-- 有產生 PDF：綠色按鈕就是 PDF 連結（tag="a" 走真的連結開新分頁，不經 window.open）；
           沒開 PDF 或這次沒產生成功，維持下載填寫結果 -->
      <el-button v-if="saveSuccessed && submitPdf.url !== ''" tag="a" :href="submitPdf.url" target="_blank" rel="noopener" class="ma1 pa2 xs12" size="large" type="success">下載PDF</el-button>
      <el-button v-else-if="saveSuccessed" class="ma1 pa2 xs12" size="large" type="success" v-on:click="downloadResult()">下載你剛剛填寫的結果</el-button>
      <RateBar
        v-if="!loginStatus && hasPkeyColumn"
        :percentage="rateBarPercentage"
        :label="rateBarLabel"
        :loading="rateState === 'loading'"
        :disabled="rateState === 'loading'"
        clickable
        @click="viewStat()"
      />
      <el-button class="ma1 pa2 xs12" size="large" type="primary" v-on:click="sendContact()" v-show="!loginStatus" v-if="contactEmail !== ''">Email給問卷負責人</el-button>
      <AppFooter />
    </el-space>
  </el-drawer>
  <MultiSelectDrawer
    v-model:show="multiDrawer.show"
    :column="multiDrawer.column"
    @done="applyMultiSelection"
  />
  <SubmitDiffDrawer
    v-model:show="diffDrawer.show"
    :columns="columnDB"
    @confirm="proceedAfterDiff"
    @back="reverseBody"
  />
  <el-drawer :close-on-press-escape="false"
    v-model="confirmDialog.show"
    title="確定要送出了嗎？"
    direction="ttb"
    :show-close="false"
    size="60%"
  >
    <el-alert title="上傳中" type="info" show-icon v-if="uploadStatus">
      <template #default>
        <span style="font-size: 1.5em">
          上傳可能會花上一段時間，在本訊息結束之前，請不要關閉視窗
        </span>
      </template>
    </el-alert>
    <ErrorAlert :message="scriptError.message" />
    <el-space direction="vertical" fill wrap style="width: 100%">
      <div class="qTitle">你確定資料無誤，可以送出了嗎？</div>
      <el-switch class="ma1" size="large" :active-text="'請寄一個確認信給我（本日剩餘Email通知信配額' + remainEmail  + '封）'" v-model="emailObj.enable" v-if="remainEmail > 0"></el-switch>
      <el-input
        v-if="emailObj.enable"
        v-show="remainEmail > 0"
        size="large"
        class="xs12"
        label="請在此輸入你的Email，系統會把你這次填寫的結果Email給你"
        v-model="emailObj.value"
        v-on:change="valField(emailObj)"
        outline>
      </el-input>
      <div class="alertWord" v-if="emailObj.status !== ''" v-show="emailObj.enable">{{ emailObj.status }}</div>
      <el-button class="ma1 pa2 xs12" size="large" type="danger" v-on:click="sendMod()" :disabled="checkSend()" v-if="!uploadStatus">{{ checkSend() ? "請修正你提供的Email格式，才能送出" : "是的，我確定送出本次填寫的結果！" }}</el-button>
      <el-button class="ma1 pa2 xs12" size="large" type="primary" v-on:click="reverseBody()" v-if="!uploadStatus">剛剛輸入的有誤，回去修改</el-button>
    </el-space>
  </el-drawer>
  <el-drawer :close-on-press-escape="false"
    v-model="inviteCodeDialog.show"
    title="我有簽名邀請碼（我只是簽名者之一）"
    direction="ttb"
    :show-close="false"
    size="60%"
    @close="handleInviteCodeClosed"
  >
    <el-space direction="vertical" fill wrap style="width: 100%">
      <template v-if="!inviteOtpStep">
        <el-input
          v-model="inviteCodeInput"
          size="large"
          placeholder="貼上邀請信中的邀請碼；系統會再寄一組 6 位數驗證碼到受邀信箱"
          clearable
        />
        <el-button class="ma1 pa2 xs12" size="large" type="primary" :loading="inviteChecking" v-on:click="confirmInviteCode()">確認邀請碼</el-button>
      </template>
      <template v-else>
        <el-alert title="驗證碼已寄出" type="info" show-icon :closable="false">
          <template #default>
            <span style="font-size: 1.5em">
              系統已寄一組 6 位數驗證碼到 {{ inviteMaskedEmail }}（10 分鐘內有效）。
              請查收信箱（含垃圾信件匣），輸入驗證碼後即可檢視問卷並簽名。
            </span>
          </template>
        </el-alert>
        <PinCodeInput
          ref="invitePinRef"
          v-model="inviteOtpInput"
          :length="6"
          :pin-group-size="3"
          input-mode="numeric"
          :disabled="inviteVerifying"
          @complete="verifyInviteOtp()"
        />
        <el-button
          class="ma1 pa2 xs12"
          size="large"
          type="primary"
          :loading="inviteVerifying"
          :disabled="!/^\d{6}$/.test(inviteOtpInput.trim())"
          v-on:click="verifyInviteOtp()"
        >
          送出驗證碼
        </el-button>
        <el-button
          class="ma1 pa2 xs12"
          size="large"
          type="info"
          :loading="inviteResending"
          :disabled="inviteResendCooldown > 0"
          v-on:click="sendInviteOtp(true)"
        >
          {{ inviteResendCooldown > 0 ? '重寄驗證碼（' + inviteResendCooldown + ' 秒後可重寄）' : '重寄驗證碼' }}
        </el-button>
      </template>
      <el-button class="ma1 pa2 xs12" size="large" type="info" v-on:click="inviteCodeDialog.show = false">取消</el-button>
    </el-space>
  </el-drawer>
  <TempTransferDrawers
    ref="tempTransfer"
    :auth-db="authDB"
    :column-db="columnDB"
    :locked-ids="lockedIds"
    :draft-keys="draftKeys"
    :sid="currentSID"
    :sheet-name="currentQuery"
    :jwt-visible="authToken !== ''"
    :remaining-time="remainingTime"
    :session-percentage="sessionPercentage"
    :renewing="renewing"
    @imported="tempFound = true"
    @renew="handleRenewClick"
  />
  <StatDialog ref="statDialogRef" :sheet-name="currentQuery" />
  <MyStatusDrawer
    ref="myStatusDrawerRef"
    :sheet="currentSheet"
    :sheet-name="currentQuery"
    :signature-names="allSignNames"
    :login-fail-tip="currentSheet ? currentSheet.loginfailTip : ''"
  />
  <InviteeSignDialog ref="inviteeDialogRef" @closed="handleInviteeClosed" />
  <ConfirmDrawer />
  <LoadingGame v-if="loadingGameVisible" />
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted, nextTick } from 'vue';
import { ElMessage } from 'element-plus';
import { drawerPrompt } from './composables/useConfirmDrawer';
import dayjs from 'dayjs';
import { v4 as uuidv4 } from 'uuid';
import _ from 'lodash';
import { getTagPalette } from './theme/colors.config.js';
import FormField from './components/FormField.vue';
import FormToolbar from './components/FormToolbar.vue';
import SignatureToolbar from './components/SignatureToolbar.vue';
import AppFooter from './components/AppFooter.vue';
import SheetCard from './components/SheetCard.vue';
import FieldTimeline from './components/FieldTimeline.vue';
import LifecycleTimeline from './components/LifecycleTimeline.vue';
import ConfirmDrawer from './components/ConfirmDrawer.vue';
import ErrorAlert from './components/ErrorAlert.vue';
import MultiSelectDrawer from './components/MultiSelectDrawer.vue';
import TempTransferDrawers from './components/TempTransferDrawers.vue';
import StatDialog from './components/StatDialog.vue';
import RateBar from './components/RateBar.vue';
import MyStatusDrawer from './components/MyStatusDrawer.vue';
import JwtCountdownBar from './components/JwtCountdownBar.vue';
import InviteeSignDialog from './components/InviteeSignDialog.vue';
import PinCodeInput from './components/PinCodeInput.vue';
import LoadingGame from './components/LoadingGame.vue';
import SubmitDiffDrawer from './components/SubmitDiffDrawer.vue';
import { dateConverter, downloadCSV } from './utils/formatters';
import { htmlConverter } from './utils/markdown';
import {
  formatDetector,
  formatHelper,
  findPrimaryKey,
  findGmailPrimary,
  validateColumn,
} from './utils/columnRules';
import { prepareColumnsForDisplay } from './utils/columnPrep';
import { markUserInput } from './utils/fieldSources';
import { hasAnyDiff } from './utils/submitDiff';
import { pdfResultKind, pdfTooFrequentMessage, submitPdfState, PDF_MESSAGES } from './utils/recordPdf';
import { ticketRequiredMessage, submitTicketOf } from './utils/ticket';
import {
  isFieldSignMode,
  isSignColumn,
  fieldSignLayout,
  answerValuesOf,
  unsignedColumns,
} from './utils/signFields';
import { buildTempQueue, hasFilledData } from './utils/tempQueue';
import { loadQueue, saveQueue, removeQueue, purgeLegacyEntry } from './utils/tempStorage';
import { gasRun, plainClone } from './composables/useGasRpc';
import { useSignatures } from './composables/useSignatures';
import { useDraft } from './composables/useDraft';
import { useInvites } from './composables/useInvites';
import { useJwtSession } from './composables/useJwtSession';
import { useLoadingGame, beginLoading } from './composables/useLoadingGame';
import { uploadColumnFile, anyUploading, clearUploadErrors } from './composables/useFileUpload';

// ===== 基本狀態 =====
const tempFound = ref(false);
// 本機自動存檔的時間（ms，0＝不知道/沒有）：給 topbar「本機備份」tag 的 tooltip 用（Phase 27）
const localDraftAt = ref(0);
const sheetLoaded = ref(false);
const currentSID = ref('');
const currentDue = ref(0);
const viewDate = ref(0);
const viewOnly = ref(false);
const currentQuery = ref('');
const alertWords = ref('這份問卷涉及到你的大考報名地址，請謹慎填寫！');
const loginTip = ref('');
const submitTip = ref('');
const contactEmail = ref('');
const writeAllowed = ref(false);
const remainEmail = ref(0);
const loginStatus = ref(false);
const googleStatus = ref(undefined);
const saveSuccessed = ref(undefined);
const uploadingSheet = ref(false);
const uploadStatus = ref(false);
const savedSignatures = ref([]);
const writeTick = ref(0);
const lastSubmit = ref([]);
const scriptError = ref({ message: '' });
const columnDB = ref([]);
const authDB = ref([]);
// 填答率入口按鈕（Phase 29）：按鈕本身是一條 bar，填充比例＝總填答率。
// idle｜loading｜ready｜error 四態；資料只在使用者主動點擊時抓（不自動預取——
// 多數人只是來填答，自動觸發會把執行次數從「想看的人」放大成「所有訪客」）。
const rateState = ref('idle');
const rateStats = ref(null);
const rateTick = ref(0);
// 名冊有沒有主鍵欄：沒有 P 欄＝認不出誰是誰，填答率算不了，整顆按鈕不顯示
const hasPkeyColumn = ref(false);
// 防競態世代序號：GAS 的 google.script.run 沒有 abort，伺服器端那次一定跑完，
// 前端只能丟棄結果。發射前遞增，resolve 時對不上就整包丟掉——
// 擋「換問卷後舊結果蓋到新問卷的按鈕上」與兩次請求亂序回傳。
// **用單調遞增計數器而不是 currentSID**：拿 SID 當 token 擋不住「同一份問卷離開又回來再點一次」
// ——那會讓在途的舊請求拿到與新請求相同的 token 而被誤放行。
const rateGeneration = ref(0);
// 登入後的 JWT：特權 RPC 只帶它，認證欄位值（個資）不再重傳（Phase 5）
const authToken = ref('');
// 暫存加密金鑰對（Phase 20）：readRecord 隨 token 回傳的 { id, enc }。
// 比照 authToken 只放記憶體 ref——重新整理即消失、重登重取；id 假名可落地當
// localStorage key／匯出檔金鑰料，enc 只用來加解密草稿、絕不落地
const draftKeys = ref(null);
const enableModify = ref(false);
const sheets = ref([]);
// 問卷列表頁重要公告（Markdown 原文，後端 getAnnouncement 供應，空字串＝不顯示）
const announcement = ref('');
const tagPalette = getTagPalette();
const requestCount = ref({ pkey: '', modified: false, length: 0, lastTick: 0 });

const emailObj = reactive({
  value: '',
  nullable: false,
  type: 'F',
  status: '請輸入一個Email',
  format: 'E',
  enable: false,
});

// 對話框開關
// Phase 7：主流程全部改用 btt 100% el-drawer，fullscreen 欄位隨 el-dialog 一起退場
// 送出修改後、進簽名步驟前的邀請狀態查詢中（按鈕 loading，drawer 保持開啟）
const submitChecking = ref(false);
const sheetsDialog = reactive({ show: true });
const loginDialog = reactive({ show: false });
const columnDialog = reactive({ show: false });
const signatureDialog = reactive({ show: false });
const confirmDialog = reactive({ show: false });
// Phase 23：送出前的差異對照（驗證通過後、簽名/確認之前；零差異不開）
const diffDrawer = reactive({ show: false });
const inviteCodeDialog = reactive({ show: false });
const multiDrawer = reactive({ show: false, column: null });

// template refs
const tempTransfer = ref(null); // TempTransferDrawers
const statDialogRef = ref(null); // StatDialog
const myStatusDrawerRef = ref(null); // MyStatusDrawer（查詢我填答了沒）
const signaturePad = ref(null); // el-carousel
const inviteeDialogRef = ref(null); // InviteeSignDialog

// 受邀簽名者入口：首屏手動貼邀請碼（?token= 直連入口保留，但邀請信不附直連連結
// ——管理者設了 ScriptProperties siteUrl 時，信裡只放網站首頁網址）。
// 邀請碼確認與 email OTP 驗證都在 inviteCodeDialog 同一個 drawer 內完成，
// OTP 通過才開 InviteeSignDialog（開啟時問卷內容已就緒）
const inviteCodeInput = ref('');
const inviteOtpStep = ref(false); // OTP 已寄出，drawer 切到驗證碼輸入
const inviteOtpInput = ref('');
const invitePinRef = ref(null); // PinCodeInput（清空重試時 reset + 聚焦第一格）
const inviteMaskedEmail = ref('');
const inviteChecking = ref(false); // 確認邀請碼＋寄 OTP 中
const inviteVerifying = ref(false); // inviteeLogin 驗證中
const inviteResending = ref(false); // 重寄 OTP 中
const inviteResendCooldown = ref(0);
let inviteCooldownTimer = null;
let enteringInvitee = false; // OTP 通過的轉場旗標：drawer @close 時不要導回列表

// 登入防枚舉冷卻倒數（Phase 21）：後端回 {throttled, cooldownSeconds} 時純顯示倒數，
// 前端不做任何限流判斷（安全邊界在後端）；倒數歸零自動清掉錯誤訊息讓使用者重試
const loginCooldown = ref(0);
let loginCooldownTimer = null;

// ===== composables =====
const {
  signatures,
  currentSignature,
  emptySignatures,
  enableSignature,
  signatureWidth,
  signatureHeight,
  signatureTip,
  signatureSubmitStatus,
  resetSignatures,
  addSignatures,
  initSignaturePads,
  setupOrientationListener,
  clearSignature,
  changeSignature,
  nextSignature: switchToNextSignature,
  findEmptySignatures,
  collectSignatures,
} = useSignatures();
const {
  draftEnabled,
  draftSaving,
  onlineDraftAt,
  saveDraftOnline,
  saveDraftForInvite,
  checkOnlineDraft,
} = useDraft({
  sheets,
  currentSID,
  columnDB,
  tempFound,
  authToken,
  draftKeys,
  onTokenExpired: handleTokenExpired,
});
const { remainingTime, sessionPercentage, renewing, handleRenewClick } = useJwtSession({
  token: authToken,
  onRenew: renewAuthToken,
  onExpired: handleTokenExpired,
});
// 8-bit loading game（Phase 8）：RPC 等待時浮出遊戲卡，visible 由 beginLoading 計數器驅動
const { loadingGameVisible } = useLoadingGame();
const {
  inviteStates,
  inviteBusy,
  refreshInvites,
  sendInvite: sendInviteRpc,
  revokeInvite: revokeInviteRpc,
  saveFieldSignature: saveFieldSignatureRpc,
  clearFieldSignature: clearFieldSignatureRpc,
  resetInvites,
} = useInvites({
  currentSheet: computed(() => currentSheet.value),
  authToken,
  saveDraftForInvite,
  onTokenExpired: handleTokenExpired,
});

// 模板沿用原本的方法名
const HTMLConverter = htmlConverter;

// ===== computed =====
// totalInputs（「共 N 題」）已退役（Phase 27）：題數改由 FieldTimeline 的開場台詞自己算

const viewTip = computed(() => {
  return viewOnly.value ? '檢視' : '檢視&填寫';
});

// 目前開啟的問卷（供抽出去的元件自己打 RPC 用）
const currentSheet = computed(() => {
  return _.find(sheets.value, (sheet) => sheet.id === currentSID.value) || null;
});

// ===== 輸出 PDF（Phase 31）=====
// 問卷列表 P 欄有設範本＝送出後產生 PDF；登入頁藍色按鈕換成「取得我的 PDF」
const pdfEnabled = computed(() => currentSheet.value !== null && currentSheet.value.pdfEnabled === true);
// 登入頁取得的結果（{url, lastTick}）；結束頁用 writeRecord 回傳的狀態（{url, message}）
const myPdf = ref(null);
const submitPdf = ref({ url: '', message: '' });
// 號碼欄（Phase 33）：這次送出拿到的號碼，顯示在結束頁
const submitTicket = ref('');

function resetPdfState() {
  myPdf.value = null;
  submitPdf.value = { url: '', message: '' };
}

// 登入頁拿到的 PDF 連結是「上方那組認證欄位」的人的：欄位一改（換人輸入、登入後清空、送出後清空、
// 按結束清空）就收掉。PDF 資料夾是連結分享，共用電腦上留著就等於把上一個人的 PDF 給下一個人
watch(
  () => authDB.value.map((column) => column.value),
  () => {
    myPdf.value = null;
  }
);

const expired = computed(() => {
  let now = dayjs().valueOf();
  return ((currentDue.value - now) / 1000).toFixed(0);
});

// ===== 簽名邀請狀態（填寫者側） =====
// 問卷設定的全部簽名格（邀請後 useSignatures 的 signatures 只剩本機簽的格，兩者要分開）。
// 簽名欄位模式（Phase 32）不用 G 欄格名（簽名改在欄位上簽），一律當沒有——送出流程就不會進簽名 drawer
const allSignNames = computed(() => {
  if (!currentSheet.value || fieldSignMode.value) {
    return [];
  }
  return currentSheet.value.signatures;
});

// ===== 簽名欄位（Phase 32，程序單）=====
// 問卷列表 Q 欄＝寬鬆／嚴格：對照表單的簽名欄（C-W）在哪就在哪簽，簽完那一段鎖住。
// 簽名狀態沿用 inviteStates（格名＝欄位 ID）；鎖住的題目與「簽名」能不能按由 fieldSignLayout 導出
const fieldSignMode = computed(() => currentSheet.value !== null && isFieldSignMode(currentSheet.value.signMode));
const signLayout = computed(() => {
  if (!fieldSignMode.value) {
    return { locks: {}, gates: {} };
  }
  return fieldSignLayout(columnDB.value, inviteStates.value, currentSheet.value.signMode);
});
const lockedIds = computed(() => Object.keys(signLayout.value.locks));
// 正在簽的簽名欄（null＝簽名 drawer 是傳統模式的「送出前一次簽完」）
const fieldSignColumn = ref(null);

function lockOf(column) {
  return signLayout.value.locks[column.id] || '';
}

function signInfoFor(column) {
  if (!fieldSignMode.value || !isSignColumn(column)) {
    return null;
  }
  const gate = signLayout.value.gates[column.id] || { status: 'none', canSign: false, reason: '' };
  const state = inviteStateFor(column.id);
  return {
    status: gate.status,
    source: state.source,
    email: state.email,
    expireAt: state.expireAt,
    image: state.image,
    canSign: gate.canSign && draftEnabled.value,
    reason: draftEnabled.value ? gate.reason : '這份問卷沒有開啟線上暫存，無法在欄位上簽名，請聯絡問卷管理者',
    readonly: viewOnly.value,
    busy: inviteBusy.value,
  };
}

const signatureDrawerTitle = computed(() => {
  if (fieldSignColumn.value !== null) {
    return '「' + fieldSignColumn.value.name + '」簽名';
  }
  return '簽名確認（本表單共需' + allSignNames.value.length + '組簽名）';
});

function scrollToColumn(column) {
  const target = document.getElementById('formfield-' + column.tid);
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

async function onSignAction({ action, column }) {
  if (action === 'sign') {
    openFieldSign(column);
  } else if (action === 'clear') {
    await clearFieldSignatureRpc(column.id, column.name);
  } else if (action === 'revoke') {
    await revokeInviteRpc(column.id);
  } else if (action === 'refresh') {
    const endLoading = beginLoading('更新簽名狀態中');
    try {
      await refreshInvites();
    } finally {
      endLoading();
    }
  }
}

// 欄位上的「簽名」：上方的題目都要先通過檢查（關主不該簽到一半空白或格式錯的內容），再打開簽名 drawer。
// 填寫 drawer 不關，簽完／取消回來還停在原本的位置
function openFieldSign(column) {
  const gate = signLayout.value.gates[column.id];
  if (!gate || !gate.canSign || !draftEnabled.value) {
    return;
  }
  const above = _.filter(columnDB.value, (item) => gate.aboveIds.includes(item.id));
  for (const item of above) {
    valField(item);
  }
  const errors = _.filter(above, (item) => item.status !== '');
  if (errors.length > 0) {
    ElMessage.error(
      '「' + column.name + '」上方有' + errors.length + '題還沒填好或格式有誤，要先改好才能簽名，自動滑到第一題'
    );
    scrollToColumn(errors[0]);
    return;
  }
  fieldSignColumn.value = column;
  resetSignatures();
  addSignatures([column.name]);
  enableSignature.value = true;
  emptySignatures.value = [];
  signatureDialog.show = true;
  nextTick(() => {
    initSignaturePads();
  });
}

function closeFieldSign() {
  signatureDialog.show = false;
  fieldSignColumn.value = null;
  enableSignature.value = false;
  emptySignatures.value = [];
  resetSignatures();
}

async function confirmFieldSign() {
  const column = fieldSignColumn.value;
  if (column === null) {
    return;
  }
  if (findEmptySignatures().length > 0) {
    emptySignatures.value = [column.name];
    return;
  }
  const blob = collectSignatures()[0].blob;
  const ok = await saveFieldSignatureRpc(column.id, blob, answerValuesOf(columnDB.value));
  if (ok) {
    closeFieldSign();
    ElMessage.success('「' + column.name + '」已簽名，這一關的內容已鎖住');
    nextTick(() => scrollToColumn(column));
  }
}

// 簽名 drawer 工具列的「遠端簽名」（欄位模式）：寄給這一關的關主，對方簽完之前這一段鎖住
async function inviteFieldSlot() {
  const column = fieldSignColumn.value;
  if (column === null) {
    return;
  }
  let email;
  try {
    const answer = await drawerPrompt(
      '關主會收到含邀請碼的 Email（信裡不附網址，請自行把本表單網址告知對方）。' +
        '對方看到的是你現在填的內容；在對方簽完之前，這一關的內容會鎖住。',
      '邀請關主遠端簽「' + column.name + '」',
      {
        confirmButtonText: '寄出邀請信',
        cancelButtonText: '取消',
        inputPlaceholder: '關主的 Email',
        inputPattern: /^\S+@\S+\.\S+$/,
        inputErrorMessage: 'Email 格式錯誤',
        size: '60%',
      }
    );
    email = answer.value;
  } catch {
    return;
  }
  const ok = await sendInviteRpc(column.id, email.toString().trim(), answerValuesOf(columnDB.value));
  if (ok) {
    closeFieldSign();
  }
}

function inviteStateFor(name) {
  return inviteStates.value[name] || { status: 'none' };
}

const hasInviteCards = computed(() => {
  return _.some(allSignNames.value, (name) => inviteStateFor(name).status !== 'none');
});

// 填寫 drawer footer 主按鈕：有簽名格的表在按鈕文案預告下一步是簽名（Phase 13，
// el-steps 退役後「後面還有簽名」的預告搬到這裡）
const submitButtonText = computed(() => {
  if (anyUploading.value) {
    return '檔案上傳中，請稍候';
  }
  return allSignNames.value.length > 0 ? '完成填寫，前往簽名' : '送出修改';
});

// 還在等受邀者簽的格（含過期）：送出前必須清空——重發、等對方簽完、或撤回改本機簽
const pendingInviteNames = computed(() => {
  return _.filter(allSignNames.value, (name) => {
    return /pending|expired/.test(inviteStateFor(name).status);
  });
});

// ===== 本機暫存：columnDB 一變動就加密寫回 localStorage（Phase 20 假名 key＋smd1 密文） =====
watch(
  columnDB,
  (newValue) => {
    if (sheetLoaded.value && draftKeys.value !== null) {
      let tempQueue = buildTempQueue(newValue);
      // saveQueue 內部序列化寫入，這裡 fire-and-forget 即可（落地順序＝觸發順序）
      saveQueue(draftKeys.value, tempQueue);
      // 有欄位的值與原始值（savedContent）不同才算有暫存
      tempFound.value = hasFilledData(tempQueue, newValue);
      // 「本機備份」tag 的時間（Phase 27）：tempStorage 的 queue 沒有時間戳，
      // 只有本次登入期間自己存的才知道時間（登入時載到的舊暫存留 0＝tag 只說「有」）
      if (tempFound.value) {
        localDraftAt.value = dayjs().valueOf();
      }
    }
  },
  { deep: true }
);

// 匯入會回寫欄位值，從工具列匯入時自動解鎖成修改模式，匯入完使用者才看得到值進了欄位
function importTempFromToolbar() {
  enableModify.value = true;
  tempTransfer.value.openImport();
}

async function clearTemp() {
  if (draftKeys.value !== null) {
    // 等移除真的落地（排在同一條寫入鏈尾）再整頁重載，避免還在路上的加密寫入蓋回來
    await removeQueue(draftKeys.value);
    reloadPage();
  } else {
    ElMessage('找不到你的暫存金鑰，確定這是從正常流程中呼叫的？');
  }
}

// ===== 一般工具 =====
function sendContact() {
  let element = document.createElement('a');
  element.setAttribute('href', 'mailto:' + contactEmail.value);
  element.setAttribute('target', '_blank');
  element.click();
}

function authtypeCheck() {
  if (authDB.value.length > 0) {
    return findGmailPrimary(authDB.value) === undefined;
  }
  return false;
}

function checkSend() {
  if (emailObj.enable) {
    if (emailObj.status === '') {
      return false;
    }
    return true;
  } else {
    return false;
  }
}

function valField(column) {
  validateColumn(column, columnDB.value);
}

// ===== 多選欄位 =====
function multiSelect(dataColumn) {
  if (formatDetector('U', 'F', dataColumn)) {
    multiDrawer.column = dataColumn;
    multiDrawer.show = true;
  }
}

function applyMultiSelection(selected) {
  if (multiDrawer.column) {
    multiDrawer.column.value = _.join(selected, ';');
    markUserInput(multiDrawer.column);
    valField(multiDrawer.column);
  }
}

// ===== 下載結果 =====
function downloadResult() {
  let result = [];
  for (let i = 0; i < lastSubmit.value.length; i++) {
    let data = lastSubmit.value[i];
    result.push({
      欄位名稱: data.name,
      你填寫的值: data.value,
    });
  }
  downloadCSV(result, '你填寫的結果', writeTick.value);
}

// ===== 問卷列表 =====
async function loadSheet() {
  // loading 進度交給遊戲卡的 label 顯示，不再另發 toast
  const endLoading = beginLoading('問卷列表載入中');
  try {
    const [list, announce] = await Promise.all([
      gasRun('getQList'),
      gasRun('getAnnouncement'),
    ]);
    announcement.value = typeof announce === 'string' ? announce : '';
    scriptError.value.message = '';
    for (let i = 0; i < list.length; i++) {
      let tags = list[i].name.match(/\[[^\]]+\]/g);
      list[i].tags = [];
      if (tags !== null) {
        for (let k = 0; k < tags.length; k++) {
          list[i].tags.push({
            name: tags[k].replace(/\[|\]/g, ''),
            color: tagPalette[(i * 10 + k) % tagPalette.length],
            id: uuidv4(),
          });
        }
      }
      list[i].name = list[i].name.match(/(?:.(?!\S*\]))+/)[0].replace(/\]/, '');
      list[i].id = uuidv4();
    }
    sheets.value = list;
    saveSuccessed.value = undefined;
    resetPdfState();
    submitTicket.value = '';
    requestCount.value.pkey = '';
    lastSubmit.value = [];
    authToken.value = '';
    resetSignatures();
    sheetsDialog.show = true;
    consumeSheetDeepLink(list);
  } catch (err) {
    scriptError.value = err;
  } finally {
    endLoading();
  }
}

// ===== 問卷深連結（?sheet=<referSSID>，由後端 doGet 驗證格式後注入）=====
// 一次性旗標：onMounted 填入，首次載入列表後比對消費
let pendingSheetRefer = '';

function consumeSheetDeepLink(list) {
  if (pendingSheetRefer === '') {
    return;
  }
  const refer = pendingSheetRefer;
  pendingSheetRefer = '';
  const match = _.find(list, (item) => item.refer === refer);
  if (match === undefined) {
    ElMessage.warning('找不到連結指定的問卷（可能已下架或連結有誤），請從列表選擇');
  } else if (!match.writeAllowed) {
    ElMessage.warning('連結指定的問卷目前關閉中，有問題請洽管理員');
  } else {
    openSheet(match.id);
  }
}

async function openSheet(sid) {
  let sheet = _.filter(sheets.value, (item) => {
    return item.id === sid;
  });
  ElMessage('載入問卷中，請稍後');
  if (sheet.length > 0) {
    try {
      const headers = await gasRun('publicHeader', sheet[0].refer);
      let now = dayjs().valueOf();
      // 換問卷＝填答率重來（同時讓在途的舊請求因世代對不上而被丟棄）
      resetRateBar();
      // 換問卷＝上一份問卷的 PDF 連結不能掛在這一份的登入頁上
      resetPdfState();
      // 沒有 P 型欄就沒有主鍵，compareSheets 認不出誰是誰，填答率按鈕整顆不顯示
      hasPkeyColumn.value = _.some(headers, (header) => /P/.test(header.type));
      enableModify.value = sheet[0].enableModify;
      scriptError.value.message = '';
      currentSID.value = sheet[0].id;
      currentDue.value = sheet[0].dueDate;
      viewDate.value = sheet[0].viewDate;
      currentQuery.value = sheet[0].name;
      loginTip.value = sheet[0].loginTip;
      alertWords.value = sheet[0].comment;
      submitTip.value = sheet[0].submitTip;
      writeAllowed.value = sheet[0].writeAllowed;
      contactEmail.value = sheet[0].email;
      addSignatures(sheet[0].signatures);
      if (expired.value <= 0 && now < viewDate.value) {
        viewOnly.value = true;
        enableModify.value = false;
      }
      for (let i = 0; i < headers.length; i++) {
        headers[i].tid = uuidv4();
        headers[i].status = '';
      }
      if (sheet[0].writeAllowed) {
        authDB.value = _.filter(headers, (header) => {
          return /A|P/.test(header.type);
        });
        let gmailPrimary = findGmailPrimary(authDB.value);
        if (gmailPrimary !== undefined) {
          authDB.value = [gmailPrimary];
        }
      }
      writeTick.value = 0;
      loginDialog.show = true;
      sheetsDialog.show = false;
    } catch (err) {
      scriptError.value = err;
    }
  }
}

// 條的填充比例：載入中滿版（配石墨灰，與真實數據的分級色區隔），其餘看實際填答率
const rateBarPercentage = computed(() => {
  if (rateState.value === 'loading') {
    return 100;
  }
  return rateStats.value ? rateStats.value.rate : 0;
});

const rateBarLabel = computed(() => {
  if (rateState.value === 'loading') {
    return '填答率計算中…';
  }
  if (rateState.value === 'error') {
    return '填答率載入失敗，點此重試';
  }
  if (rateStats.value) {
    // 一定要帶人數：filled 為 0 時條會縮到全空、外觀與 idle 相同，只能靠文字區分
    return (
      '查看填答率統計．已填 ' +
      rateStats.value.filled +
      '/' +
      rateStats.value.total +
      '（' +
      rateStats.value.rate +
      '%）'
    );
  }
  return '查看填答率統計';
});

// 條從 100% 縮回實際值的過場時間，與 RateBar 的 transition 對齊。
// drawer 是 btt 100% 全屏會把按鈕整個蓋掉，不等動畫跑完就開，使用者根本看不到那段動畫
const RATE_ANIMATION_MS = 600;

// 填答率統計的進入點。每次點都是一次全新的即時查詢（關掉 drawer 再點就是「重新整理」，
// 所以不做重新整理鈕）。載入中按鈕 disabled——唯一的 fetch 就是使用者自己按的，
// 意圖本來就明確，不必保留點擊意圖。
// 刻意不掛 loading 小遊戲：遊戲是全螢幕遮罩，會蓋住我們正在做的 bar 動畫，bar 本身就是回饋。
async function viewStat() {
  if (!currentSheet.value || rateState.value === 'loading') {
    return;
  }
  rateGeneration.value += 1;
  const generation = rateGeneration.value;
  rateState.value = 'loading';
  try {
    const payload = await gasRun('compareSheets', currentSheet.value.refer, currentSheet.value.record);
    if (rateGeneration.value !== generation) {
      return; // 使用者已經換到別份問卷，這包是上一份的，丟掉
    }
    rateStats.value = payload;
    rateTick.value = dayjs().valueOf();
    rateState.value = 'ready';
    // 先讓條縮回實際值，動畫跑完才開 drawer
    await new Promise((resolve) => setTimeout(resolve, RATE_ANIMATION_MS));
    if (rateGeneration.value !== generation) {
      return;
    }
    statDialogRef.value.open(payload, rateTick.value);
  } catch (err) {
    if (rateGeneration.value !== generation) {
      return;
    }
    rateState.value = 'error';
    scriptError.value = err;
  }
}

// 換問卷時把填答率整組歸零——不然新問卷的按鈕上會掛著上一份的數字
function resetRateBar() {
  rateGeneration.value += 1; // 讓在途的請求世代對不上而被丟棄
  rateState.value = 'idle';
  rateStats.value = null;
  rateTick.value = 0;
}

// 「查詢我填答了沒」的進入點：沿用登入頁上方已填的認證欄位（與 loginView 傳給 readRecord
// 同一份 plainClone），只查自己的送出統計、不進填寫問卷的 drawer
function viewMyStatus() {
  myStatusDrawerRef.value.open(plainClone(authDB.value));
}

// 「取得我的 PDF」：吃上方同一組認證欄位。後端 myRecordPdf 與登入共用認證骨架（冷卻＋_logins），
// 被冷卻時沿用登入的倒數說法；已是最新版就直接回連結，沒有或過期才產生（這時會等比較久，掛 loading 遊戲）
async function fetchMyPdf() {
  const sheet = currentSheet.value;
  if (sheet === null || checkAuth()) {
    return;
  }
  myPdf.value = null;
  const endLoading = beginLoading('準備你的 PDF 中');
  try {
    const res = await gasRun('myRecordPdf', sheet.refer, sheet.record, plainClone(authDB.value));
    const kind = pdfResultKind(res);
    if (kind === 'throttled') {
      startLoginCooldown(res.cooldownSeconds);
    } else if (kind === 'authFailed') {
      scriptError.value.message = sheet.loginfailTip;
    } else if (kind === 'ready') {
      stopLoginCooldown();
      scriptError.value.message = '';
      myPdf.value = { url: res.url, lastTick: res.lastTick };
    } else if (kind === 'tooFrequent') {
      ElMessage.warning(pdfTooFrequentMessage(res.retryMinutes));
    } else {
      ElMessage.warning(PDF_MESSAGES[kind]);
    }
  } catch (err) {
    scriptError.value = err;
  } finally {
    endLoading();
  }
}

// ===== 驗證與流程控制 =====
// 送出鈕的 disable 故意只看已寫入的 status、不對 value 做即時驗證：
// el-input 系的 change 要 blur/Enter 才觸發、檔案上傳與郵遞區號的值是程式塞入不走 change，
// Element Plus 給不了可靠的即時驗證時機。所以流程是「按一次送出→authMod 預檢全標紅
// →自動捲到第一個錯→按鈕才 disable」，不要改成對 value 即時檢測。
function checkData() {
  let ignoreCDB = _.filter(columnDB.value, (column) => {
    return !/C|G/.test(column.type);
  });
  return checkStatus(ignoreCDB, true);
}

// 沒有任何認證欄位（送出成功後 authDB 清空）＝無從認證，一律當「還沒填好」
function checkAuth() {
  return authDB.value.length === 0 || checkStatus(authDB.value, false);
}

function checkStatus(DB, allowEmpty) {
  let proceed = true;
  if (!allowEmpty) {
    let valueMap = _.map(DB, 'value');
    proceed = _.every(valueMap, (value) => {
      return value !== '';
    });
  }
  if (proceed) {
    let statusMap = _.map(DB, 'status');
    return _.some(statusMap, (status) => {
      return status !== '';
    });
  }
  return true;
}

function reverseBody() {
  confirmDialog.show = false;
  signatureDialog.show = false;
  diffDrawer.show = false;
  columnDialog.show = true;
}

async function authMod() {
  if (submitChecking.value || anyUploading.value) {
    return;
  }
  let ignoreCDB = _.filter(columnDB.value, (column) => {
    return !/C|G/.test(column.type);
  });
  for (let i = 0; i < ignoreCDB.length; i++) {
    valField(ignoreCDB[i]);
  }
  if (!checkData()) {
    // 簽名欄位模式（Phase 32）：每一關都要簽好才能送出。先更新一次狀態（遠端關主可能剛簽完）
    if (fieldSignMode.value) {
      if (draftEnabled.value) {
        submitChecking.value = true;
        const endLoading = beginLoading('查詢簽名狀態中');
        try {
          await refreshInvites();
        } finally {
          submitChecking.value = false;
          endLoading();
        }
      }
      const unsigned = unsignedColumns(columnDB.value, inviteStates.value);
      if (unsigned.length > 0) {
        ElMessage.error(
          '還有' +
            unsigned.length +
            '關沒簽好：' +
            unsigned.map((column) => '「' + column.name + '」').join('') +
            '，每一關都簽好才能送出，自動滑到第一關'
        );
        scrollToColumn(unsigned[0]);
        return;
      }
    }
    // Phase 23：驗證過了先看一眼差異——與上次送出（沒送過就跟系統值）比，有差異才彈 drawer；
    // 零差異不打擾，直接進原本的簽名／確認流程
    if (hasAnyDiff(ignoreCDB, 'last')) {
      columnDialog.show = false;
      diffDrawer.show = true;
    } else {
      await proceedAfterDiff();
    }
  } else {
    // ignoreCDB 從 columnDB 過濾而來，順序即畫面順序，第一個 status 非空的就是最上方的錯誤欄位
    let errorColumns = _.filter(ignoreCDB, (column) => {
      return column.status !== '';
    });
    ElMessage.error(
      '你有' + errorColumns.length + '個欄位格式有誤，自動滑到第一個錯誤的欄位，請仔細檢查'
    );
    if (errorColumns.length > 0) {
      let target = document.getElementById('formfield-' + errorColumns[0].tid);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }
}

// 差異確認之後的原有流程（無簽名格 → 確認 drawer；有簽名格 → 先撈邀請狀態再進簽名 drawer）。
// 從 authMod 抽出來，讓 SubmitDiffDrawer 的「確認繼續」與零差異路徑共用同一條路
async function proceedAfterDiff() {
  diffDrawer.show = false;
  if (allSignNames.value.length === 0) {
    columnDialog.show = false;
    confirmDialog.show = true;
  } else {
    enableSignature.value = true;
    emptySignatures.value = [];
    // 有啟用線上暫存才有邀請功能：進簽名步驟前先抓各格邀請狀態，
    // 已邀請的格不建 canvas（rebuildSignatureUI 只放未邀請的格）。
    // RPC 要在填寫 drawer 還開著時等完（按鈕轉 loading）——先關 drawer 再等，
    // 使用者會盯著兩個 drawer 都關閉的空白畫面好幾秒
    if (draftEnabled.value && !viewOnly.value) {
      submitChecking.value = true;
      const endLoading = beginLoading('查詢簽名邀請狀態中');
      try {
        await refreshInvites();
      } finally {
        submitChecking.value = false;
        endLoading();
      }
    }
    columnDialog.show = false;
    rebuildSignatureUI(false);
    signatureDialog.show = true;
    nextTick(() => {
      if (signatures.length > 0) {
        initSignaturePads();
      }
    });
  }
}

function nextSignature() {
  switchToNextSignature(signaturePad.value);
}

// 依邀請狀態重建本機簽名板：只有「未邀請」的格用 canvas 親簽。
// 不動 useSignatures 內部——canvas 數量與 signatures.length 恆等，iPadOS 13 的時機處理不碰。
// reinit=true 時（邀請狀態變化）重跑 initSignaturePads，已畫的簽名會被清掉需重簽
function rebuildSignatureUI(reinit) {
  let localNames = _.filter(allSignNames.value, (name) => {
    return inviteStateFor(name).status === 'none';
  });
  resetSignatures();
  addSignatures(localNames);
  if (reinit && signatureDialog.show && localNames.length > 0) {
    nextTick(() => {
      initSignaturePads();
    });
  }
}

// ===== 簽名邀請的格別操作 =====
async function inviteSlot(signName) {
  let email;
  try {
    const answer = await drawerPrompt(
      '受邀者會收到含邀請碼的 Email（信裡不附網址，請自行把本表單網址告知對方）。' +
        '發出後這一格改由對方簽，你要等對方簽完才能送出；且會重建簽名板，其他已畫的簽名需重簽。',
      '邀請他人遠端簽「' + signName + '」',
      {
        confirmButtonText: '寄出邀請信',
        cancelButtonText: '取消',
        inputPlaceholder: '受邀者的 Email',
        inputPattern: /^\S+@\S+\.\S+$/,
        inputErrorMessage: 'Email 格式錯誤',
        size: '60%',
      }
    );
    email = answer.value;
  } catch {
    return; // 取消
  }
  const ok = await sendInviteRpc(signName, email.toString().trim());
  if (ok) {
    rebuildSignatureUI(true);
  }
}

async function resendSlot(signName) {
  // 同 email 重發：換新 token、舊邀請碼立即失效。pending 格直接重發；
  // signed 格（簽名有問題請對方重簽）會在 useInvites 內二段確認後作廢舊簽名。
  // 兩種來源狀態都不在本機 canvas 清單裡，簽名板不用重建
  await sendInviteRpc(signName, inviteStateFor(signName).email);
}

async function changeSlotEmail(signName) {
  let email;
  try {
    const answer = await drawerPrompt(
      '輸入新的受邀者 Email；舊的邀請碼會立即失效',
      '更換「' + signName + '」的簽名者',
      {
        confirmButtonText: '寄出新邀請信',
        cancelButtonText: '取消',
        inputPlaceholder: '新受邀者的 Email',
        inputPattern: /^\S+@\S+\.\S+$/,
        inputErrorMessage: 'Email 格式錯誤',
      }
    );
    email = answer.value;
  } catch {
    return;
  }
  await sendInviteRpc(signName, email.toString().trim());
}

// 撤回授權，在這個裝置簽名（簽好的簽名要撤會有二段確認，在 useInvites 內）
async function revokeSlot(signName) {
  const ok = await revokeInviteRpc(signName);
  if (ok) {
    rebuildSignatureUI(true);
  }
}

// 邀請卡 header「更多 ▾」dropdown 的 command 分發（pending/expired 才有此 dropdown，
// 主行動「重發授權信」已攤平成獨立按鈕，這裡只處理次要的換 email／撤回）
function onInviteCommand(command, signName) {
  if (command === 'change') {
    changeSlotEmail(signName);
  } else if (command === 'revoke') {
    revokeSlot(signName);
  }
}

async function refreshInviteStates() {
  await refreshInvites();
  rebuildSignatureUI(true);
}

function endSignature() {
  if (pendingInviteNames.value.length > 0) {
    ElMessage.error(
      '「' +
        pendingInviteNames.value.join('、') +
        '」還在等待受邀者簽名，等對方簽完（按「重新整理邀請狀態」確認）或撤回授權改在本機簽，才能繼續送出'
    );
    return;
  }
  if (signatures.length === 0) {
    // 全部簽名格都已由受邀者遠端完成
    confirmDialog.show = true;
    return;
  }
  emptySignatures.value = findEmptySignatures();
  if (emptySignatures.value.length === 0) {
    confirmDialog.show = true;
  }
}

function endView() {
  authToken.value = '';
  myPdf.value = null;
  for (let i = 0; i < authDB.value.length; i++) {
    authDB.value[i].value = '';
    authDB.value[i].status = '';
  }
  columnDialog.show = false;
  loginDialog.show = true;
}

// ===== 後端互動 =====
async function queryPC(pColumn) {
  ElMessage('查詢郵遞區號中，請稍後');
  let pConfig = pColumn.content.split(';');
  let assocates = pConfig[1].split(',');
  let address = '';
  for (let i = 0; i < assocates.length; i++) {
    let aColumn = _.filter(columnDB.value, (column) => {
      return column.id === assocates[i];
    });
    if (aColumn.length > 0) {
      address += aColumn[0].value;
    }
  }
  try {
    const pStr = await gasRun('queryPC', address);
    scriptError.value.message = '';
    if (pStr !== '') {
      let postCode = JSON.parse(pStr);
      if (postCode !== undefined && postCode.zipcode !== undefined && postCode.zipcode !== '') {
        if (parseInt(pConfig[0]) === 6) {
          pColumn.value = postCode.zipcode6;
        } else {
          pColumn.value = postCode.zipcode.substring(0, parseInt(pConfig[0]));
        }
        pColumn.status = '';
        markUserInput(pColumn); // 按鈕查回來的郵遞區號也算「你現在填的」
      } else {
        pColumn.value = '';
        pColumn.status =
          '找不到你提供的地址所屬的郵遞區號，請修正地址或者自己輸入（手動輸入後去點其他的欄位，本訊息即會消失）';
      }
    } else {
      pColumn.value = '';
      pColumn.status =
        '自動查詢郵遞區號服務異常或者是找不到你的地址，請自己上網查郵遞區號吧（手動輸入後去點其他的欄位，本訊息即會消失）';
    }
  } catch (err) {
    scriptError.value = err;
  }
}

async function loginGmail(column) {
  googleStatus.value = undefined;
  try {
    const googleAcc = await gasRun('getGoogleID');
    if (googleAcc !== '') {
      googleStatus.value = googleAcc;
      column.value = googleAcc;
      column.status = '';
      nextTick(() => {
        loginView();
      });
    } else {
      column.status =
        '你根本沒有登入Google帳號，或者是你不是用本單位發的Google帳號，可以開一個新分頁登入Google之後再回來這裡，重新整理網頁即可';
    }
  } catch (err) {
    loginStatus.value = false;
    googleStatus.value = undefined;
    scriptError.value = err;
  }
}

async function loginView() {
  // 進入填寫流程：登入頁上的 PDF 連結不再留著（見 myPdf 的 watch）
  myPdf.value = null;
  if (!checkAuth()) {
    let sheet = _.filter(sheets.value, (item) => {
      return item.id === currentSID.value;
    });
    loginStatus.value = true;
    if (sheet.length > 0) {
      const endLoading = beginLoading('確認身分中');
      try {
        const sheetConfig = await gasRun(
          'readRecord',
          sheet[0].refer,
          sheet[0].record,
          plainClone(authDB.value)
        );
        scriptError.value.message = '';
        if (sheetConfig && sheetConfig.throttled) {
          // Phase 21：被冷卻——顯示倒數，不區分被鎖與一般失敗（不洩漏存在性）
          loginStatus.value = false;
          startLoginCooldown(sheetConfig.cooldownSeconds);
        } else if (sheetConfig && sheetConfig.ticketRequired) {
          // Phase 33 連鎖問卷：身分正確，但還沒完成前一份問卷拿到號碼
          stopLoginCooldown();
          scriptError.value.message = ticketRequiredMessage(sheetConfig.sourceName);
          loginStatus.value = false;
        } else if (!sheetConfig) {
          scriptError.value.message = sheet[0].loginfailTip;
          loginStatus.value = false;
        } else {
          // 登入成功：停掉殘留的冷卻倒數（避免 timer 之後又蓋回錯誤訊息）
          stopLoginCooldown();
          // 改持有 token 與暫存金鑰對，清掉認證欄位值（身分證等個資不再駐留記憶體）。
          // 主鍵欄位值保留（Phase 5 決策）——一次性搬家與舊版匯出檔 fallback 都還用得到
          authToken.value = sheetConfig.token || '';
          draftKeys.value = sheetConfig.draftKeys || null;
          for (let i = 0; i < authDB.value.length; i++) {
            if (!/P/.test(authDB.value[i].type)) {
              authDB.value[i].value = '';
            }
          }
          // 本機暫存（Phase 20）：先清掉舊版留在瀏覽器的明文條目（明文個資），
          // 再載入加密暫存。清除不依賴暫存功能開關，沒開線上暫存的問卷照樣清
          let primaryKey = findPrimaryKey(authDB.value);
          if (primaryKey !== undefined) {
            purgeLegacyEntry(primaryKey.value);
          }
          let storedQueue = [];
          if (draftKeys.value !== null) {
            storedQueue = (await loadQueue(draftKeys.value)) || [];
          }
          remainEmail.value = sheetConfig.emailQuota;
          savedSignatures.value = sheetConfig.signatures;
          requestCount.value = sheetConfig.status;
          if (sheetConfig.status.lastTick !== '') {
            writeTick.value = sheetConfig.status.lastTick;
            lastSubmit.value = plainClone(
              _.filter(sheetConfig.headers, (data) => {
                return /F/.test(data.type);
              })
            );
            for (let i = 0; i < lastSubmit.value.length; i++) {
              lastSubmit.value[i].value = lastSubmit.value[i].lastInput;
            }
          }
          let columns = sheetConfig.headers;
          columnDB.value = _.filter(columns, (column) => {
            return /F|C|G/.test(column.type);
          });
          // 亂數欄位；簽名欄位模式（Phase 32）不亂數——簽名欄的位置就是它擔保哪一段的依據
          if (sheet[0].randomQ && !isFieldSignMode(sheet[0].signMode)) {
            columnDB.value = _.shuffle(columnDB.value);
          }
          prepareColumnsForDisplay(columnDB.value, storedQueue);
          clearUploadErrors(); // 上一輪留下的上傳錯誤訊息不帶進這次填寫
          loginDialog.show = false;
          loginStatus.value = false;
          googleStatus.value = undefined;
          columnDialog.show = true;
          // 檢查是否有有意義的暫存資料（值不為空且與原始值不同）
          if (storedQueue.length > 0) {
            tempFound.value = hasFilledData(storedQueue, columnDB.value);
          }
          sheetLoaded.value = true;
          // 線上暫存：問卷有啟用且非檢視模式時，查雲端有沒有暫存可還原
          draftEnabled.value = sheet[0].draftEnabled === true;
          if (draftEnabled.value && !viewOnly.value) {
            checkOnlineDraft(sheet[0]);
          }
          // 簽名欄位（Phase 32）：一登入就要知道哪幾關簽了（決定哪些題目鎖住）
          resetInvites();
          if (isFieldSignMode(sheet[0].signMode) && draftEnabled.value) {
            refreshInvites();
          }
        }
      } catch (err) {
        loginStatus.value = false;
        googleStatus.value = undefined;
        scriptError.value = err;
      } finally {
        endLoading();
      }
    }
  }
}

// token 逾時（倒數歸零或後端回 tokenExpired）：導回身分確認重新登入。
// 已填內容不動——columnDB 與 localStorage 暫存都在，重新登入後會自動載回
function handleTokenExpired() {
  authToken.value = '';
  columnDialog.show = false;
  signatureDialog.show = false;
  fieldSignColumn.value = null;
  confirmDialog.show = false;
  diffDrawer.show = false;
  loginDialog.show = true;
  loginStatus.value = false;
  scriptError.value.message =
    '登入已逾時，請重新驗證身分。你已填的內容都還在，重新登入後會自動載回（簽名需重簽）';
}

// 點倒數條手動續約：拿仍有效的 token 跟後端換一顆新的（重新計時 1 小時）
async function renewAuthToken() {
  let sheet = currentSheet.value;
  if (sheet === null || authToken.value === '') {
    return false;
  }
  try {
    const result = await gasRun('renewToken', sheet.refer, sheet.record, authToken.value);
    if (result && result.renewed && result.token) {
      authToken.value = result.token;
      ElMessage.success('已延長登入時間 1 小時');
      return true;
    }
    if (result && result.tokenExpired) {
      handleTokenExpired();
      return false;
    }
    ElMessage.error(result && result.message ? result.message : '延長登入時間失敗');
    return false;
  } catch (err) {
    console.error('renewToken failed', err);
    ElMessage.error('延長登入時間失敗，請稍後再試');
    return false;
  }
}

async function sendMod() {
  if (!uploadingSheet.value) {
    uploadingSheet.value = true;
    emailObj.value = emailObj.enable ? emailObj.value : '';
    let currentSheet = _.filter(sheets.value, (sheet) => {
      return sheet.id === currentSID.value;
    });
    if (currentSheet.length > 0) {
      // 簽名欄位模式的簽名早就存在後端了，送出不帶任何簽名圖
      let signatureBlobs = fieldSignMode.value ? [] : collectSignatures();
      uploadStatus.value = true;
      const endLoading = beginLoading('資料上傳中');
      try {
        const report = await gasRun(
          'writeRecord',
          currentSheet[0].refer,
          currentSheet[0].record,
          authToken.value,
          plainClone(columnDB.value),
          enableModify.value,
          signatureBlobs,
          emailObj.value
        );
        uploadingSheet.value = false;
        if (report.tokenExpired) {
          uploadStatus.value = false;
          handleTokenExpired();
          return;
        }
        saveSuccessed.value = report.status;
        submitPdf.value = submitPdfState(report);
        submitTicket.value = submitTicketOf(report);
        requestCount.value.pkey = '';
        scriptError.value.message = report.errorLog.length > 0 ? report.errorLog.join(',') : '';
        lastSubmit.value = _.filter(report.data, (data) => {
          return /F/.test(data.type);
        });
        columnDialog.show = false;
        confirmDialog.show = false;
        if (saveSuccessed.value) {
          if (draftKeys.value !== null) {
            removeQueue(draftKeys.value);
          }
          // 純 append 模型（Phase 17）：雲端草稿永不刪除，送出後重新登入仍會跳暫存提示
          // （文案已註明「線上暫存不代表最終結果」），由使用者自行選擇忽略
          columnDB.value = [];
          authDB.value = [];
          authToken.value = '';
          enableModify.value = false;
        }
        writeTick.value = report.tick;
        loginDialog.show = true;
        nextTick(() => {
          uploadStatus.value = false;
        });
      } catch (err) {
        uploadingSheet.value = false;
        scriptError.value = err;
        uploadStatus.value = false;
      } finally {
        endLoading();
      }
    }
  }
}

function reloadPage() {
  gasRun('getScriptURL').then((url) => {
    window.open(url, '_top');
  });
}

// ===== 檔案上傳 =====
// 檔案欄就地上傳（2026-10-12 起取代 FileUploadDrawer）：FormField 選到檔案就 emit 過來。
// 上傳期間送出鈕停用（anyUploading）；刻意不叫 beginLoading——loading 遊戲卡會蓋住題目下方的進度條。
async function uploadFile({ column, file }) {
  const sheet = currentSheet.value;
  if (sheet === null || authToken.value === '') {
    return;
  }
  // 送出鈕文案在上傳中會暫時換掉，提示要講的是平常那顆鈕的名字
  const submitLabel = allSignNames.value.length > 0 ? '完成填寫，前往簽名' : '送出修改';
  const result = await uploadColumnFile({
    column: column,
    file: file,
    sheet: sheet,
    authToken: authToken.value,
    onStart: () => {
      ElMessage({
        message: '「' + column.name + '」檔案上傳中，上傳完成前暫時不能送出，請不要關閉視窗',
        duration: 5000,
      });
    },
  });
  if (result.status === 'expired') {
    handleTokenExpired();
  } else if (result.status === 'ok') {
    // 上傳要好幾秒，這期間使用者可能已離開或重新載入問卷——欄位物件不在目前的 columnDB 裡
    // 就不採用，否則 A 問卷的檔案會掛到 B 問卷同 id 的欄位上
    if (columnDB.value.includes(column)) {
      applyFileUpload({ columnId: column.id, fileID: result.fileID, fileURL: result.fileURL });
      ElMessage({
        type: 'success',
        message:
          '「' + column.name + '」檔案已附上。問卷還沒送出，填完請按最下方的「' + submitLabel + '」',
        duration: 8000,
        showClose: true,
      });
    } else {
      ElMessage({
        type: 'warning',
        message: '檔案傳完時你已離開原本的問卷，這次上傳不會被採用，請回問卷重新選擇檔案',
        duration: 8000,
        showClose: true,
      });
    }
  } else {
    ElMessage({
      type: 'error',
      message: '「' + column.name + '」' + result.message,
      duration: 8000,
      showClose: true,
    });
  }
}

// 上傳成功後回寫 columnDB
function applyFileUpload({ columnId, fileID, fileURL }) {
  let column = _.filter(columnDB.value, (column) => {
    return column.id === columnId;
  });
  if (column.length > 0) {
    column[0].value = fileID;
    // 這次上傳的連結放 uploadUrl，**不可蓋掉 lastInput**——lastInput 是「上次送出的檔案」，
    // 蓋掉它送出前的 diff 就會拿新檔當成舊檔比（前後一模一樣，Phase 23 實機回報的 bug）
    column[0].uploadUrl = fileURL;
    column[0].status = '';
    markUserInput(column[0]); // 這次新上傳的檔案＝「你現在填的」
  } else {
    ElMessage('無法對應檔案！');
  }
}

// ===== 受邀簽名者入口（邀請碼 + email OTP 二段驗證）=====
const INVALID_INVITE_MESSAGE =
  '這個邀請碼無效，或邀請已過期／被撤回。請聯絡填寫者重新發送邀請，或確認你完整複製了邀請碼';

function startInviteCooldown(seconds) {
  stopInviteCooldown();
  inviteResendCooldown.value = Math.max(0, Math.ceil(seconds));
  if (inviteResendCooldown.value === 0) {
    return;
  }
  inviteCooldownTimer = setInterval(() => {
    inviteResendCooldown.value -= 1;
    if (inviteResendCooldown.value <= 0) {
      stopInviteCooldown();
    }
  }, 1000);
}

function stopInviteCooldown() {
  if (inviteCooldownTimer !== null) {
    clearInterval(inviteCooldownTimer);
    inviteCooldownTimer = null;
  }
  inviteResendCooldown.value = 0;
}

// 登入被冷卻：一致化訊息＋逐秒倒數（沿用 invite cooldown 模式）。歸零自動清訊息，
// 使用者可再試——不洩漏「被鎖」與其他失敗的差別
function loginCooldownMessage() {
  let s = loginCooldown.value;
  let mm = Math.floor(s / 60);
  let ss = s % 60;
  return '登入嘗試過於頻繁，請於 ' + (mm > 0 ? mm + ' 分 ' : '') + ss + ' 秒後再試';
}

function startLoginCooldown(seconds) {
  stopLoginCooldown();
  loginCooldown.value = Math.max(0, Math.ceil(seconds));
  if (loginCooldown.value === 0) {
    return;
  }
  scriptError.value.message = loginCooldownMessage();
  loginCooldownTimer = setInterval(() => {
    loginCooldown.value -= 1;
    if (loginCooldown.value <= 0) {
      stopLoginCooldown();
      scriptError.value.message = '';
    } else {
      scriptError.value.message = loginCooldownMessage();
    }
  }, 1000);
}

function stopLoginCooldown() {
  if (loginCooldownTimer !== null) {
    clearInterval(loginCooldownTimer);
    loginCooldownTimer = null;
  }
  loginCooldown.value = 0;
}

// 邀請碼 → 寄一次性驗證碼。首次確認與「重寄驗證碼」共用；後端有 60 秒節流兜底，
// 剛寄過（例如 ?token= 直連後 reload）回 cooldownSeconds，沿用上一組驗證碼繼續倒數
async function sendInviteOtp(isResend) {
  const busy = isResend ? inviteResending : inviteChecking;
  if (busy.value || (isResend && inviteResendCooldown.value > 0)) {
    return;
  }
  const code = inviteCodeInput.value.toString().trim().toLowerCase();
  busy.value = true;
  try {
    const result = await gasRun('requestInviteOtp', code);
    if (!result) {
      inviteOtpStep.value = false;
      ElMessage.error(INVALID_INVITE_MESSAGE);
      return;
    }
    if (result.success) {
      inviteMaskedEmail.value = result.maskedEmail;
      inviteOtpStep.value = true;
      startInviteCooldown(60);
      if (isResend) {
        ElMessage.success('驗證碼已重寄');
      }
    } else if (typeof result.cooldownSeconds === 'number') {
      inviteMaskedEmail.value = result.maskedEmail || inviteMaskedEmail.value;
      inviteOtpStep.value = true;
      startInviteCooldown(result.cooldownSeconds);
    } else {
      inviteOtpStep.value = false;
      ElMessage.error(result.message || '驗證碼寄送失敗，請稍後再試');
    }
  } catch (err) {
    ElMessage.error(err && err.message ? err.message : '驗證碼寄送失敗，請稍後再試');
  } finally {
    busy.value = false;
  }
}

function confirmInviteCode() {
  const code = inviteCodeInput.value.toString().trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(code)) {
    ElMessage.error('邀請碼格式不對——應該是邀請信裡的一長串英數字，請完整複製後貼上');
    return;
  }
  sendInviteOtp(false);
}

async function verifyInviteOtp() {
  if (inviteVerifying.value) {
    return;
  }
  const code = inviteCodeInput.value.toString().trim().toLowerCase();
  const otp = inviteOtpInput.value.toString().trim();
  if (!/^\d{6}$/.test(otp)) {
    ElMessage.error('請輸入 6 位數驗證碼');
    return;
  }
  inviteVerifying.value = true;
  try {
    const result = await gasRun('inviteeLogin', code, otp);
    if (!result) {
      // 輸入 OTP 期間邀請被撤回/重發（競態走後端現行防線）：退回貼碼步驟
      inviteOtpStep.value = false;
      inviteOtpInput.value = '';
      stopInviteCooldown();
      ElMessage.error(INVALID_INVITE_MESSAGE);
      return;
    }
    if (result.otpFailed) {
      ElMessage.error(result.message || '驗證碼錯誤或已逾時，請重新輸入或按重寄');
      inviteOtpInput.value = '';
      invitePinRef.value?.clear();
      return;
    }
    // OTP 通過：關掉入口 drawer、開簽名畫面（內容已就緒）
    enteringInvitee = true;
    sheetsDialog.show = false;
    inviteCodeDialog.show = false;
    inviteeDialogRef.value.open(result);
  } catch (err) {
    ElMessage.error(err && err.message ? err.message : '載入簽名邀請失敗，請稍後再試');
  } finally {
    inviteVerifying.value = false;
  }
}

// 邀請碼 drawer 關閉（取消/ESC/點遮罩/驗證通過轉場）統一收尾；非轉場關閉才導回列表
// （?token= 直連進入時列表還沒載過，補載）
function handleInviteCodeClosed() {
  stopInviteCooldown();
  inviteOtpStep.value = false;
  inviteOtpInput.value = '';
  inviteCodeInput.value = '';
  if (enteringInvitee) {
    enteringInvitee = false;
    return;
  }
  if (sheets.value.length === 0) {
    loadSheet();
  } else {
    sheetsDialog.show = true;
  }
}

// 受邀者關閉簽名對話框：回問卷列表（邀請連結直接進入時列表還沒載過，補載）
function handleInviteeClosed() {
  if (sheets.value.length === 0) {
    loadSheet();
  } else {
    sheetsDialog.show = true;
  }
}

// ===== 初始化 =====
onMounted(() => {
  // 邀請連結（?token=xxx，由後端 doGet 驗證格式後注入）：跳過問卷列表直接進簽名模式
  const inviteToken =
    typeof window.__SM_INVITE_TOKEN__ === 'string' ? window.__SM_INVITE_TOKEN__ : '';
  // 問卷深連結（?sheet=xxx）：邀請 token 優先，深連結留給首次 loadSheet 消費
  pendingSheetRefer =
    typeof window.__SM_SHEET_REFER__ === 'string' ? window.__SM_SHEET_REFER__ : '';
  if (inviteToken !== '') {
    // 洗掉網址列的 ?token=（不論後續成敗）：裸邀請碼不留在瀏覽器歷史（共用電腦）。
    // GAS 沙盒 iframe 改不了上層網址，要走 google.script.history 專用 API；dev 模式無此物件
    try {
      if (typeof google !== 'undefined' && google.script && google.script.history) {
        google.script.history.replace(null, {}, null);
      }
    } catch (err) {
      console.error('history.replace failed', err);
    }
    // 直連與手動貼碼同一條路：邀請碼 drawer 自動填碼並寄 OTP（reload 濫發由後端節流擋）
    sheetsDialog.show = false;
    inviteCodeInput.value = inviteToken;
    inviteCodeDialog.show = true;
    nextTick(() => {
      confirmInviteCode();
    });
  } else {
    loadSheet();
  }
  setupOrientationListener();
  // Vue 已 mount、首屏內容（正常路徑：LoadingGame 已因 loadSheet 的 beginLoading 掛上）就緒後，
  // 淡出移除 index.html 的靜態載入罩幕，交叉溶接到真正的遊戲，減少空白等待感
  nextTick(() => {
    if (typeof window.hideInitialLoading === 'function') {
      window.hideInitialLoading();
    }
  });
});
</script>

<style scoped>
/* 問卷列表：el-space 的 flex item 預設 min-width:auto 會被 SheetCard 內 nowrap
   看板串撐爆、整頁橫向溢出（手機超螢幕）。放行縮小，讓 .sc-flow 的 overflow-x
   自己接手橫捲，卡片不再撐寬 */
.sheet-card-list :deep(.el-space__item) {
  min-width: 0;
  max-width: 100%;
}

/* 填問卷/簽名確認 drawer 共用的固定 footer：主要動作（送出）靠後、次要動作靠前 */
.formFooter__hint {
  color: var(--el-color-danger);
  font-size: 0.95em;
  margin-bottom: 8px;
  text-align: center;
}

.formFooter__buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.formFooter__buttons .el-button {
  flex: 1 1 auto;
  margin-left: 0;
}

/* 登入頁的兩條路（登入後填寫／查詢是否填寫）：桌機並排各半，
   窄螢幕由 flex-wrap 疊成兩列（flex-basis 讓長文案按鈕先換行、不被壓扁）。
   填答率統計不在這一列，維持自己整寬一列 */
.login-action-row {
  display: flex;
  flex-wrap: wrap;
  width: 100%;
}

.login-action-row .el-button {
  flex: 1 1 240px;
  min-width: 0;
  margin-left: 0;
}

/* 簽名邀請卡 header：左邊「誰的簽名」＋狀態 tag，右邊「管理邀請 ▾」dropdown */
.inviteCardHeader {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.inviteCardHeader__title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.inviteCardHeader__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.inviteCardHeader__actions .el-button + .el-button {
  margin-left: 0;
}

/* 手機直式：header 動作按鈕撐滿避免擠成一團 */
@media (max-width: 768px) {
  .inviteCardHeader__actions {
    width: 100%;
  }

  .inviteCardHeader__actions > * {
    flex: 1 1 auto;
  }

  .inviteCardHeader__actions :deep(.el-button) {
    width: 100%;
  }
}

</style>
