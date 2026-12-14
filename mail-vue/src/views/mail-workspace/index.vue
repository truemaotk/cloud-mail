<template>
  <section ref="workspace" class="mail-workspace"
           :class="{ 'has-message': messageId, 'wide-reading': uiStore.wideReading, 'split-reading': !uiStore.wideReading }"
           :style="{ '--list-width': listWidth ? listWidth + 'px' : undefined }">
    <section ref="listPane" id="mail-message-list" class="message-list-pane" :aria-label="$t('mailReadingList')">
      <div class="message-list-toolbar">
        <el-checkbox v-model="allSelected" :indeterminate="!!selected.length && !allSelected"
                     :disabled="!rows.length" :aria-label="$t('selectAllMail')" />
        <span v-if="selected.length" class="list-range">{{ $t('mailSelected', { count: selected.length }) }}</span>
        <span v-else class="list-range" aria-live="polite" :aria-label="range">
          <span class="list-range-full">{{ range }}</span>
          <span class="list-range-compact" aria-hidden="true">{{ $t('mailTotalCompact', { count: total }) }}</span>
        </span>
        <ToolbarButton v-if="selected.length && isDraft" icon="delete" :label="$t('mailDiscardDraft')"
                       @click="discardDrafts" />
        <template v-else-if="selected.length && isAdmin">
          <ToolbarButton v-if="canDeleteAdmin" icon="delete" :label="$t('mailPurge')" :busy="deleting"
                         @click="deleteAdmin(selected)" />
          <MessageActions v-if="selectedReadable.length" class="list-bulk-actions" :folder="folder"
                          :ids="selectedReadable.map(rowId)" :read-state="selectionReadState"
                          :read-busy="selectionReadBusy" read-actions-only @mark="markRead" />
        </template>
        <MessageActions v-else-if="selected.length" class="list-bulk-actions" :folder="folder" :ids="selected"
                        :can-file="selectionCanFile" :label-items="selectedLabelItems"
                        :read-state="selectionReadState" :read-busy="selectionReadBusy"
                        @change="handleAction" @mark="markSelection" />
        <template v-else-if="!selected.length">
          <span class="toolbar-group">
          <ToolbarButton icon="chevron" class="page-back" :label="$t('mailPreviousPage')"
                         :disabled="offset === 0" @click="changePage(-1)" />
          <ToolbarButton icon="chevron" :label="$t('mailNextPage')"
                         :disabled="offset + pageSize >= total" @click="changePage(1)" />
          </span>
          <span class="toolbar-group">
          <el-dropdown v-if="isAdmin" trigger="click" placement="bottom-end" :show-arrow="false"
                       @command="handleAdminFilter">
            <ToolbarButton icon="filter" :label="$t('mailFilter')" />
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-for="(label, value) in adminTypes" :key="value" :command="value">
                  <NavigationIcon :name="value === adminType ? 'mail-delivered' : 'mail'" :size="15" />
                  {{ $t(label) }}
                </el-dropdown-item>
                <el-dropdown-item command="sort" divided>
                  <NavigationIcon :name="adminSort ? 'sort-old' : 'sort-new'" :size="15" />
                  {{ $t(adminSort ? 'sortOldest' : 'sortNewest') }}
                </el-dropdown-item>
                <el-dropdown-item v-if="canDeleteAdmin" command="cleanup">
                  <NavigationIcon name="clear" :size="15" />{{ $t('clearEmail') }}
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-dropdown v-else-if="!isDraft && folder !== 'sent' && folder !== 'trash'" trigger="click" placement="bottom-end" :show-arrow="false"
                       @command="setUnreadOnly">
            <ToolbarButton icon="filter" :label="$t('mailFilter')" :aria-pressed="unreadOnly" />
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item :command="false">{{ $t('mailFilterAll') }}</el-dropdown-item>
                <el-dropdown-item :command="true">{{ $t('mailUnreadOnly') }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <ToolbarButton icon="refresh" :label="$t('refreshMail')" :busy="refreshing" @click="refresh" />
          </span>
        </template>
        <ToolbarButton v-else icon="refresh" :label="$t('refreshMail')" :busy="refreshing" @click="refresh" />
        <PaneGrip class="message-resize" controls="mail-message-list" :label="$t('mailResizeList')" :value="paneSize"
               :min="minListWidth" :max="maxListWidth" @resize="resizeList" @commit="saveListWidth" @reset="resetWidth" />
      </div>
      <el-scrollbar ref="listBody" class="message-list-body" :aria-busy="loading">
        <el-skeleton v-if="loading && !rows.length" animated aria-hidden="true">
          <template #template>
            <div v-for="row in 6" :key="row" class="list-placeholder">
              <el-skeleton-item variant="text" class="placeholder-icon" />
              <el-skeleton-item variant="text" class="placeholder-sender" />
              <el-skeleton-item variant="text" class="placeholder-subject" />
              <el-skeleton-item variant="text" class="placeholder-snippet" />
            </div>
          </template>
        </el-skeleton>
        <div v-else-if="failed && !rows.length" class="workspace-empty" role="status">
          <NavigationIcon name="mail-alert" :size="28" />
          <p>{{ $t('mailListFailed') }}</p>
        </div>
        <div v-else-if="!rows.length" class="workspace-empty">
          <NavigationIcon :name="currentFolder?.icon || 'inbox'" :size="30" />
          <p>{{ $t(search.text || unreadOnly ? 'noMessagesFound' : 'mailFolderEmpty') }}</p>
        </div>
        <div v-for="row in rows" :key="rowId(row)" class="message-row"
             :class="{ 'message-current': messageId === rowId(row), 'message-selected': selected.includes(rowId(row)), unread: isUnread(row), 'draft-row': isDraft }">
          <el-checkbox class="row-check" :model-value="selected.includes(rowId(row))"
                       :aria-label="$t('selectMail', { subject: row.subject || $t('noSubject') })"
                       @change="toggleSelected(rowId(row), $event)" />
          <span class="row-status">
            <ToolbarButton v-if="!isAdmin && !isDraft && folder !== 'trash'" class="row-star" :icon="row.isStar ? 'star-fill' : 'star'"
                           :label="$t('star')" :aria-pressed="!!row.isStar"
                           :disabled="starring.has(row.emailId)" @click="toggleStar(row)" />
            <span v-else class="row-kind"><NavigationIcon :name="isAdmin ? 'mail' : currentFolder.icon" :size="14" /></span>
          </span>
          <button type="button" class="message-summary" :aria-current="messageId === rowId(row) ? 'true' : undefined"
                  @click="open(row)">
            <span v-if="isUnread(row)" class="visually-hidden">{{ $t('mailUnreadStatus') }}</span>
            <span class="message-sender" :title="isDraft ? row.receiveEmail?.join(', ') : sender(row)">{{ sender(row) }}</span>
            <span class="message-copy">
              <span class="message-subject-line">
                <span class="message-subject" :title="row.subject">{{ row.subject || $t('noSubject') }}</span>
                <span v-if="isAllMail && row.mailboxAddress" class="message-mailbox" :title="row.mailboxAddress">{{ row.mailboxAddress }}</span>
                <LabelChips :ids="row.labelIds" />
              </span>
              <span v-if="row.listText || row.text" class="message-snippet">{{ row.listText || row.text }}</span>
            </span>
            <time>{{ rowTime(row) }}</time>
          </button>
        </div>
      </el-scrollbar>
    </section>

    <section class="message-reading-pane" :aria-label="$t('mailReadingPane')" :aria-busy="!!messageId && !activeMessage">
      <MailReader v-if="activeMessage" :key="activeMessage.emailId" class="message-loaded" embedded
                  :receipt-busy="receiptBusy" @refresh-receipt="refreshReceipt"
                  :read-state="activeReadState" :read-busy="updatingRead.has(activeMessage.emailId)"
                  @toggle-star="toggleStar(activeMessage)" @mark="markRead([activeMessage.emailId], $event)">
        <template #toolbar>
          <ToolbarButton icon="back" class="reader-back" :label="$t('goBack')" @click="closeReader" />
          <MessageActions v-if="actionFolder" :folder="actionFolder" :ids="[activeMessage.emailId]"
                          :can-reply="false" :can-file="activeMessage.type === 0" :label-items="isAdmin ? [] : [labelItem(activeMessage)]" reader
                          :read-state="activeReadState" :read-busy="updatingRead.has(activeMessage.emailId)"
                          @change="handleAction" @mark="markRead" @reply="uiStore.writerRef.openReply(activeMessage)"
                          @forward="uiStore.writerRef.openForward(activeMessage)" />
          <div v-if="isAdmin" class="admin-reader-actions">
            <ToolbarButton v-if="canDeleteAdmin && !actionFolder" icon="delete" :label="$t('mailPurge')" :busy="deleting"
                           @click="deleteAdmin([activeMessage.emailId])" />
            <el-dropdown trigger="click" placement="bottom-start" :show-arrow="false" @command="searchAdmin">
              <ToolbarButton :icon="actionFolder ? 'admin' : 'more'" :label="$t('navAdmin')" />
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item v-if="activeMessage.name" command="name">
                    <NavigationIcon name="user" :size="15" />{{ $t('sender') }} · {{ activeMessage.name }}
                  </el-dropdown-item>
                  <el-dropdown-item v-if="activeMessage.toEmail || activeMessage.sendEmail" command="accountEmail">
                    <NavigationIcon name="mail" :size="15" />{{ $t('selectEmail') }} · {{ adminAddress(activeMessage) }}
                  </el-dropdown-item>
                  <el-dropdown-item v-if="activeMessage.userEmail" command="userEmail">
                    <NavigationIcon name="search" :size="15" />{{ $t('user') }} · {{ activeMessage.userEmail }}
                  </el-dropdown-item>
                  <el-dropdown-item v-if="canDeleteAdmin && actionFolder" command="purge" divided :disabled="deleting">
                    <NavigationIcon name="delete" :size="15" />{{ $t('mailPurge') }}
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
          <div class="reader-page-actions">
            <span v-if="activeIndex >= 0" class="reader-position">{{ $t('mailPositionOf', { index: offset + activeIndex + 1, total }) }}</span>
            <ToolbarButton icon="chevron" class="page-back" :label="$t('mailPreviousMessage')" :disabled="!previousMessage"
                           @click="open(previousMessage)" />
            <ToolbarButton icon="chevron" :label="$t('mailNextMessage')" :disabled="!nextMessage" @click="open(nextMessage)" />
          </div>
        </template>
      </MailReader>
      <template v-else-if="messageId">
        <div class="reader-placeholder-toolbar">
          <ToolbarButton icon="back" class="reader-back" :label="$t('goBack')" @click="closeReader" />
        </div>
        <el-skeleton class="reader-placeholder" animated aria-hidden="true">
          <template #template>
            <el-skeleton-item variant="h1" class="placeholder-heading" />
            <div class="placeholder-envelope">
              <el-skeleton-item variant="circle" class="placeholder-avatar" />
              <el-skeleton-item variant="text" class="placeholder-sender" />
            </div>
            <el-skeleton-item v-for="line in 3" :key="line" variant="text" class="placeholder-paragraph" />
          </template>
        </el-skeleton>
      </template>
      <div v-else class="workspace-empty">
        <span class="reading-empty-icon"><NavigationIcon name="mail" :size="28" /></span>
        <h2>{{ $t('mailSelectToRead') }}</h2>
        <p>{{ $t('mailSelectToReadHint') }}</p>
      </div>
    </section>
    <AdminCleanup v-if="isAdmin && canDeleteAdmin" v-model="cleanupOpen" @change="afterAdminCleanup" />
  </section>
</template>

<script setup>
import PaneGrip from '@/components/pane-grip/index.vue'
import { useElementSize } from '@vueuse/core'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { isEqual } from 'lodash-es'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessage, ElMessageBox } from 'element-plus'
import { emailRead, workspaceDetail, workspaceList } from '@/request/email.js'
import { allEmailDelete, allEmailDetail, allEmailList } from '@/request/all-email.js'
import { starAdd, starCancel } from '@/request/star.js'
import { useAccountStore } from '@/store/account.js'
import { useLabelsStore } from '@/store/labels.js'
import { useEmailStore } from '@/store/email.js'
import { useUserStore } from '@/store/user.js'
import { useSendStore } from '@/store/send.js'
import { useUiStore } from '@/store/ui.js'
import { useSettingStore } from '@/store/setting.js'
import { userDraftStore } from '@/store/draft.js'
import { fromNow } from '@/utils/day.js'
import { workspaceFolders } from '@/utils/mail-workspace.js'
import { EmailUnreadEnum } from '@/enums/email-enum.js'
import { hasPerm } from '@/perm/perm.js'
import db from '@/db/db.js'
import { removeDrafts } from '@/db/drafts.js'
import MailReader from '@/views/content/index.vue'
import NavigationIcon from '@/components/navigation-icon/index.vue'
import ToolbarButton from '@/components/toolbar-button/index.vue'
import LabelChips from '@/components/label-chips/index.vue'
import MessageActions from './MessageActions.vue'
import AdminCleanup from './AdminCleanup.vue'

const props = defineProps({ folder: { type: String, required: true } })
const { t, locale } = useI18n()
const route = useRoute()
const router = useRouter()
const accountStore = useAccountStore()
const labelStore = useLabelsStore()
const emailStore = useEmailStore()
const userStore = useUserStore()
const sendStore = useSendStore()
const uiStore = useUiStore()
const settingStore = useSettingStore()
const drafts = userDraftStore()
const currentFolder = computed(() => workspaceFolders.find(folder => folder.path === props.folder))
const labelId = computed(() => {
  const id = Number(route.query.label)
  return props.folder === 'inbox' && Number.isSafeInteger(id) && id > 0 ? id : undefined
})
const labelQuery = computed(() => labelId.value ? { label: labelId.value } : undefined)
const labelItem = row => ({ id: row.emailId, labelIds: row.labelIds ?? [] })
const selectedLabelItems = computed(() => rows.value.filter(row => selected.value.includes(row.emailId)).map(labelItem))
const isAdmin = computed(() => props.folder === 'admin-mail')
const isAllMail = computed(() => props.folder === 'all-mail')
const scopedAccountId = computed(() => isAdmin.value || isAllMail.value ? undefined : accountStore.currentAccountId)
const canDeleteAdmin = computed(() => hasPerm('all-email:delete'))
const search = computed(() => isAdmin.value ? emailStore.adminSearch
  : isAllMail.value ? emailStore.allMailSearch : (props.folder === 'sent' ? sendStore : emailStore).searchParams)
const adminTypes = { all: 'all', receive: 'received', send: 'sent', delete: 'selectDeleted', noone: 'noRecipientTitle' }
const adminType = ref('receive')
const adminSort = ref(0)
const cleanupOpen = ref(false)
try {
  const saved = JSON.parse(localStorage.getItem('all-email-params'))
  if (saved?.type && Object.hasOwn(adminTypes, saved.type)) adminType.value = saved.type
  adminSort.value = Number(saved?.timeSort) === 1 ? 1 : 0
} catch {
  // An invalid local preference is ignored.
}
watch([adminType, adminSort], ([type, timeSort]) => localStorage.setItem('all-email-params', JSON.stringify({ type, timeSort })))
const isDraft = computed(() => props.folder === 'drafts')
const canReply = computed(() => emailStore.contentData.showReply && hasPerm('email:send'))
const messageId = computed(() => Number(route.params.messageId) || 0)
const loadedMessageId = ref(null)
const activeMessage = computed(() => {
  const entry = emailStore.contentData
  return messageId.value && loadedMessageId.value === messageId.value
    && entry.mailbox === props.folder && entry.viewerId === userStore.user.userId
    && entry.email?.emailId === messageId.value ? entry.email : null
})
const actionFolder = computed(() => isAdmin.value || isAllMail.value ? activeMessage.value?.personalFolder : props.folder)

const rows = ref([])
const selected = ref([])
const loading = ref(false)
const refreshing = ref(false)
const receiptBusy = ref(false)
const deleting = ref(false)
const failed = ref(false)
const unreadOnly = ref(false)
const starring = reactive(new Set())
const updatingRead = reactive(new Set())
const total = ref(0)
const offset = ref(0)
const listBody = ref(null)
const listPane = ref(null)
const { width: paneSize } = useElementSize(listPane, { width: 352, height: 0 }, { box: 'border-box' })
const workspace = ref(null)
const minListWidth = 280
const { width: workspaceWidth } = useElementSize(workspace)
const maxListWidth = computed(() => Math.min(560, Math.max(minListWidth, workspaceWidth.value - 360)))
const savedWidth = Number(localStorage.getItem('mail-list-px'))
const listWidth = ref(savedWidth >= minListWidth && savedWidth <= 560 ? savedWidth : 0)
const pageSize = 25
let listVersion = 0
let backgroundVersion = 0
let readerVersion = 0
let timer
let wakeTimer

const range = computed(() => t(messageId.value || !uiStore.wideReading ? 'mailListShortRange' : 'mailListRange', {
  first: total.value ? offset.value + 1 : 0, last: Math.min(total.value, offset.value + pageSize), total: total.value,
}))
const allSelected = computed({
  get: () => !!rows.value.length && rows.value.every(row => selected.value.includes(rowId(row))),
  set: value => { selected.value = value ? rows.value.map(rowId) : [] },
})
const selectionCanFile = computed(() => rows.value.every(row => !selected.value.includes(row.emailId) || row.type === 0))
const selectedReadable = computed(() => rows.value.filter(row => selected.value.includes(rowId(row)) && canMarkRead(row)))
const selectionReadState = computed(() => selectedReadable.value.length
  ? selectedReadable.value.some(isUnread) ? 'unread' : 'read' : undefined)
const selectionReadBusy = computed(() => selectedReadable.value.some(row => updatingRead.has(row.emailId)))
const activeReadState = computed(() => activeMessage.value && canMarkRead(activeMessage.value)
  ? isUnread(activeMessage.value) ? 'unread' : 'read' : undefined)
const activeIndex = computed(() => rows.value.findIndex(row => rowId(row) === messageId.value))
const previousMessage = computed(() => rows.value[activeIndex.value - 1])
const nextMessage = computed(() => activeIndex.value >= 0 ? rows.value[activeIndex.value + 1] : undefined)

function rowId(row) {
  return isDraft.value ? row.draftId : row.emailId
}

function isUnread(row) {
  return canMarkRead(row) && row.unread === EmailUnreadEnum.UNREAD
}

function canMarkRead(row) {
  return !isDraft.value && props.folder !== 'trash' && row.type === 0 && row.isDel === 0
    && (!isAdmin.value || row.userId === userStore.user.userId)
}

function sender(row) {
  if (isDraft.value) return t('mailDraftStatus')
  if (!isAdmin.value && row.type === 1) {
    if (row.toEmail) return row.toEmail
    try { return JSON.parse(row.recipient || '[]').map(recipient => recipient.address).filter(Boolean).join(', ') || '—' }
    catch { return '—' }
  }
  return row.name || row.sendEmail || '—'
}

function adminAddress(row) {
  return row.type === 1 ? row.sendEmail : row.toEmail || row.sendEmail
}

function searchAdmin(field) {
  const row = activeMessage.value
  if (!row) return
  if (field === 'purge') return deleteAdmin([row.emailId])
  emailStore.setAdminSearch({ type: field, text: field === 'accountEmail' ? adminAddress(row) : row[field] })
  closeReader()
}

function handleAdminFilter(command) {
  if (command === 'sort') adminSort.value = adminSort.value ? 0 : 1
  else if (command === 'cleanup') cleanupOpen.value = true
  else adminType.value = command
}

function rowTime(row) {
  if (props.folder === 'snoozed' && row.snoozedUntil) {
    return new Intl.DateTimeFormat(locale.value, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      .format(row.snoozedUntil)
  }
  return row.createTime ? fromNow(row.createTime) : ''
}

function toggleSelected(id, checked) {
  selected.value = checked ? [...selected.value, id] : selected.value.filter(item => item !== id)
}

function listIsInUse() {
  return selected.value.length || updatingRead.size || starring.size || deleting.value
}

// Preserve the visible message when new rows are prepended above a scrolled list.
function scrollAnchor() {
  const wrap = listBody.value?.wrapRef
  if (!wrap?.scrollTop) return
  const top = wrap.getBoundingClientRect().top
  const row = Array.from(wrap.querySelectorAll('.message-row')).find(el => el.getBoundingClientRect().bottom > top)
  if (!row) return
  const before = row.getBoundingClientRect().top
  return () => {
    if (wrap.contains(row)) wrap.scrollTop += row.getBoundingClientRect().top - before
  }
}

async function reload({ background = false, updateCounts = false } = {}) {
  if (background && (backgroundVersion || loading.value || refreshing.value || listIsInUse())) return
  const version = ++listVersion
  if (background) {
    backgroundVersion = version
  } else {
    loading.value = true
    failed.value = false
  }
  const folder = props.folder
  const accountId = scopedAccountId.value
  try {
    let result
    if (isAdmin.value) {
      if (!hasPerm('all-email:query')) return
      const { type, text } = search.value
      result = await allEmailList({
        offset: offset.value, size: pageSize, full: 0,
        type: adminType.value, timeSort: adminSort.value, [type]: text,
      }, background)
    } else if (isDraft.value) {
      const draftsList = await db.value.draft.orderBy('createTime').reverse().toArray()
      drafts.count = draftsList.length
      const term = search.value.text?.trim().toLowerCase()
      const { startDate, endDate, type } = search.value
      const found = draftsList.filter(row => {
        if (startDate && row.createTime < startDate || endDate && row.createTime > endDate) return false
        if (!term) return true
        const source = type === 'content' ? row.text
          : type === 'sender' || type === 'senderAddress' ? row.sendEmail : row.subject
        return String(source || '').toLowerCase().includes(term)
      })
      result = { total: found.length, list: found.slice(offset.value, offset.value + pageSize) }
    } else {
      if (!isAllMail.value && !accountId) return
      result = await workspaceList(folder, accountId, offset.value, pageSize, search.value, unreadOnly.value, labelId.value, background)
    }
    if (version !== listVersion || (background && listIsInUse())) return
    failed.value = false
    if (offset.value && offset.value >= result.total) {
      offset.value = Math.max(0, Math.floor((result.total - 1) / pageSize) * pageSize)
      return reload()
    }
    scheduleSnoozedRefresh(result.nextSnoozeAt)
    if (background && total.value === result.total && isEqual(rows.value, result.list)) return
    const restore = background && scrollAnchor()
    rows.value = result.list
    total.value = result.total
    if (background) {
      if (restore) await nextTick(() => { if (version === listVersion) restore() })
      if (updateCounts && version === listVersion && !isAdmin.value) await emailStore.refreshUnreadCounts()
    } else {
      selected.value = selected.value.filter(id => rows.value.some(row => rowId(row) === id))
    }
  } catch {
    if (!background && version === listVersion) failed.value = true
  } finally {
    if (background) backgroundVersion = 0
    else if (version === listVersion) loading.value = false
  }
}

function scheduleSnoozedRefresh(timestamp) {
  window.clearTimeout(wakeTimer)
  if (timestamp) {
    wakeTimer = window.setTimeout(() => {
      // Unlike the regular poll, a snooze deadline only fires once.
      if (loading.value || refreshing.value || backgroundVersion || listIsInUse()) {
        scheduleSnoozedRefresh(Date.now() + 1000)
        return
      }
      reload({ background: true })
      emailStore.refreshUnreadCounts()
    }, Math.min(2_147_483_647, Math.max(100, timestamp - Date.now() + 100)))
  }
}

async function refreshReceipt() {
  const message = activeMessage.value
  if (!message?.receipt || receiptBusy.value) return
  receiptBusy.value = true
  try {
    const detail = isAdmin.value ? await allEmailDetail(message.emailId)
      : await workspaceDetail(props.folder, scopedAccountId.value, message.emailId, labelId.value)
    if (activeMessage.value === message && detail) {
      Object.assign(message, { receipt: detail.receipt, status: detail.status, message: detail.message })
    }
  } catch { /* The request layer displays the error. */ }
  finally { receiptBusy.value = false }
}
async function refresh() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await Promise.all([
      reload(),
      refreshReceipt(),
      emailStore.refreshUnreadCounts(),
      new Promise(resolve => window.setTimeout(resolve, 300)),
    ])
  } finally {
    refreshing.value = false
  }
}

function changePage(direction) {
  offset.value += direction * pageSize
  selected.value = []
  listBody.value?.setScrollTop(0)
  reload()
}

function setUnreadOnly(value) {
  unreadOnly.value = value
}

function resizeList(width) {
  listWidth.value = Math.round(Math.min(maxListWidth.value, Math.max(minListWidth, width)))
}

function saveListWidth() {
  localStorage.setItem('mail-list-px', String(listWidth.value))
}

function resetWidth() {
  listWidth.value = 0
  localStorage.removeItem('mail-list-px')
}

watch([() => props.folder, scopedAccountId,
  () => scopedAccountId.value ? accountStore.currentAccount?.allReceive : undefined, search, unreadOnly, adminType, adminSort, labelId],
  (values, previous) => {
    if (previous.length && values[0] !== previous[0]) unreadOnly.value = false
    if (!isAdmin.value && previous.length && values[0] === previous[0] && values[1] !== previous[1] && route.name === 'content') closeReader()
    offset.value = 0
    selected.value = []
    rows.value = []
    total.value = 0
    listBody.value?.setScrollTop(0)
    reload()
  }, { immediate: true })

watch(() => emailStore.workspaceRevision, () => reload())
watch(() => emailStore.newMail, arrival => {
  if (!arrival || refreshing.value || selected.value.length || offset.value) return
  if (isAllMail.value || (isAdmin.value && ['receive', 'all'].includes(adminType.value))) reload({ background: true })
  if (props.folder === 'inbox' && (accountStore.currentAccount?.allReceive ? arrival.inboxes.length
    : arrival.inboxes.includes(accountStore.currentAccountId))) reload({ background: true })
})
watch(() => labelStore.lastMessageChange, change => {
  if (!change || isAdmin.value || isDraft.value) return
  if (activeMessage.value && change.itemIds.includes(activeMessage.value.emailId)) {
    const ids = new Set(activeMessage.value.labelIds ?? [])
    for (const id of change.remove) ids.delete(id)
    for (const id of change.add) ids.add(id)
    activeMessage.value.labelIds = [...ids]
    if (labelId.value && !ids.has(labelId.value)) closeReader()
  }
  reload()
})
watch(() => drafts.refreshList, () => {
  if (isDraft.value) reload()
})

async function open(row) {
  if (!row) return
  if (isDraft.value) {
    const attachments = await db.value.att.get(row.draftId)
    uiStore.writerRef.openDraft({ ...row, attachments: attachments?.attachments ?? [] })
    return
  }
  const to = { name: 'content', params: { mailbox: props.folder, messageId: row.emailId }, query: labelQuery.value }
  if (route.name === 'content') await router.replace(to)
  else await router.push(to)
}

function closeReader() {
  if (currentFolder.value) return router.replace({ name: currentFolder.value.name, query: labelQuery.value })
}

watch([() => route.fullPath, scopedAccountId], async () => {
  const version = ++readerVersion
  loadedMessageId.value = null
  if (route.name !== 'content') return
  if (isAdmin.value && !hasPerm('all-email:query')) return router.replace({ name: 'email' })
  if (!isAdmin.value && !isAllMail.value && !scopedAccountId.value) return
  if (!messageId.value) {
    const previous = emailStore.contentData
    if (previous.mailbox === props.folder && previous.viewerId === userStore.user.userId && previous.email?.emailId) {
      router.replace({ name: 'content', params: { mailbox: props.folder, messageId: previous.email.emailId }, query: labelQuery.value })
    } else closeReader()
    return
  }
  const folder = props.folder
  try {
    const detail = isAdmin.value ? await allEmailDetail(messageId.value)
      : await workspaceDetail(folder, scopedAccountId.value, messageId.value, labelId.value)
    if (version !== readerVersion) return
    if (!detail) return closeReader()
    emailStore.openMessage(detail, folder, true)
    loadedMessageId.value = detail.emailId
    if (isUnread(detail)) await markRead([detail.emailId], false, { automatic: true })
  } catch (error) {
    if (version === readerVersion && (!activeMessage.value || error?.code === 404)) closeReader()
  }
}, { immediate: true })

function applyRead(ids, unread) {
  const value = unread ? EmailUnreadEnum.UNREAD : EmailUnreadEnum.READ
  for (const row of rows.value) {
    if (ids.includes(row.emailId)) row.unread = value
  }
  if (activeMessage.value && ids.includes(activeMessage.value.emailId)) activeMessage.value.unread = value
  emailStore.refreshUnreadCounts()
}

function markSelection(ids, unread) {
  return markRead(selectedReadable.value.filter(row => ids.includes(row.emailId)).map(rowId), unread)
}

async function markRead(ids, unread, { automatic = false } = {}) {
  if (!ids.length || ids.some(id => updatingRead.has(id))) return
  const folder = props.folder
  for (const id of ids) updatingRead.add(id)
  try {
    await emailRead(ids, unread)
    if (backgroundVersion === listVersion) listVersion++
    applyRead(ids, unread)
    if (props.folder === folder && unread && ids.includes(messageId.value)) closeReader()
    if (loading.value || (!automatic && unreadOnly.value)) reload()
  } catch {
    // The request layer reports failures without changing the displayed state.
  } finally {
    for (const id of ids) updatingRead.delete(id)
  }
}

async function toggleStar(row) {
  const id = row.emailId
  if (starring.has(id)) return
  const value = row.isStar ? 0 : 1
  starring.add(id)
  try {
    await (value ? starAdd(id) : starCancel(id))
    if (backgroundVersion === listVersion) listVersion++
    const listRow = rows.value.find(item => item.emailId === id)
    if (listRow) listRow.isStar = value
    if (activeMessage.value?.emailId === id) activeMessage.value.isStar = value
    if (props.folder === 'starred' && !value) {
      if (messageId.value === id) closeReader()
      reload()
    }
  } catch {
    // The request layer shows the error.
  } finally {
    starring.delete(id)
  }
}

function handleAction({ ids, action }) {
  if (ids.includes(messageId.value)) closeReader()
  selected.value = []
  reload()
  emailStore.refreshUnreadCounts()
}

async function deleteAdmin(ids) {
  if (deleting.value || !canDeleteAdmin.value) return
  const targets = [...ids]
  deleting.value = true
  try {
    await ElMessageBox.confirm(t(targets.length > 1 ? 'delEmailsConfirm' : 'mailPurgeConfirm'), {
      confirmButtonText: t('mailPurge'), cancelButtonText: t('cancel'), type: 'warning',
    })
    await allEmailDelete(targets.join(','))
    ElMessage.success(t('delSuccessMsg'))
    handleAction({ ids: targets, action: 'purge' })
  } catch {
    // The request layer reports failures.
  } finally {
    deleting.value = false
  }
}

function afterAdminCleanup() {
  if (messageId.value) closeReader()
  reload()
  emailStore.refreshUnreadCounts()
}

async function discardDrafts() {
  const ids = [...selected.value]
  try {
    await ElMessageBox.confirm(t('mailDiscardDraftConfirm'), {
      confirmButtonText: t('mailDiscardDraft'), cancelButtonText: t('cancel'), type: 'warning',
    })
    await removeDrafts(ids)
    drafts.refreshList++
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(t('mailSaveDraftFailed'))
  }
}

function handleKeys(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || !messageId.value) return
  // 菜单、浮层打开时 Esc 只负责关闭它们，不关闭阅读区
  if (event.target?.closest?.('.el-popper, .el-dropdown-menu, [aria-expanded="true"]')
    || [...document.querySelectorAll('.el-popper')].some(popper => popper.getClientRects().length
      && getComputedStyle(popper).display !== 'none' && popper.getAttribute('aria-hidden') !== 'true')) return
  if (document.querySelector('.el-overlay:not([style*="display: none"]), .write-box:not([style*="display: none"])')
    && [...document.querySelectorAll('.el-overlay, .write-box')].some(element => element.getClientRects().length)) return
  closeReader()
}

onMounted(() => {
  document.addEventListener('keydown', handleKeys)
  let ticks = 0
  timer = window.setInterval(() => {
    ticks++
    const interval = Number(settingStore.settings.autoRefresh)
    const autoRefresh = isAllMail.value || props.folder === 'inbox' || (isAdmin.value && ['receive', 'all'].includes(adminType.value))
    if (autoRefresh && interval > 1 && ticks % interval === 0 && !loading.value
        && !refreshing.value && !document.hidden && !selected.value.length && !offset.value) {
      reload({ background: true, updateCounts: true })
    }
  }, 1000)
})

onBeforeUnmount(() => {
  listVersion++
  readerVersion++
  window.clearInterval(timer)
  window.clearTimeout(wakeTimer)
  document.removeEventListener('keydown', handleKeys)
})
</script>

<style scoped>
/*
 * 三栏：侧栏 232px（布局层）/ 列表 352px / 阅读区。
 * 行内对齐线（列表左缘起）：复选框 12px，状态列 36px，文本 62px，日期右对齐 16px。
 */
.mail-workspace {
  --row-pad-start: var(--workspace-padding);
  --row-pad-end: 16px;
  --row-check: 16px;
  --row-status: 24px;
  --row-gap: 6px;
  --row-text-start: calc(var(--row-pad-start) + var(--row-check) + var(--row-status) + var(--row-gap) * 2);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  margin-block-start: 0;
  overflow: hidden;
  border-radius: 0 0 var(--r-panel) var(--r-panel);
  background: var(--mac-surface);
}
.mail-workspace.split-reading { grid-template-columns: clamp(280px, var(--list-width, var(--mail-list-width, 352px)), 100% - 360px) minmax(0, 1fr); }
.message-list-pane, .message-reading-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--mac-surface);
}
.message-list-pane { position: relative; }
.split-reading .message-list-pane { border-inline-end: 1px solid var(--mac-line); }
.wide-reading:not(.has-message) .message-reading-pane,
.wide-reading .message-resize,
.wide-reading.has-message .message-list-pane { display: none; }
.split-reading .reader-back { display: none; }

/* 窗格工具栏：两栏同高，底边连成一条线 */
.message-list-toolbar {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  min-height: var(--workspace-toolbar);
  padding: 0 var(--row-pad-end) 0 var(--row-pad-start);
  border-bottom: 1px solid var(--mac-line);
  background: var(--workspace-bar-fill);
}
.split-reading .message-resize { right: -.5px; }
.message-reading-pane :deep(.mail-toolbar), .reader-placeholder-toolbar { background: var(--workspace-bar-fill); }
@media (min-width: 1025px) {
  .split-reading .message-reading-pane:has(> .workspace-empty)::before {
    content: '';
    flex: none;
    box-sizing: border-box;
    height: var(--workspace-toolbar);
    border-bottom: 1px solid var(--mac-line);
    background: var(--workspace-bar-fill);
  }
}
.message-list-toolbar > .el-checkbox { margin-inline-end: calc(var(--row-status)); height: 32px; }
.list-range {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--mac-text-2);
  font-size: var(--mac-fs-chrome);
  line-height: var(--mac-lh-chrome);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.list-bulk-actions { justify-content: flex-end; }
.list-range-compact { display: none; }
@media (max-width: 767px) {
  .list-range-full { display: none; }
  .list-range-compact { display: inline; }
  .message-list-toolbar { gap: 4px; }
}
.admin-reader-actions, .reader-page-actions { display: flex; align-items: center; gap: 4px; }
.reader-page-actions { margin-inline-start: auto; }
.reader-position { margin-inline-end: 8px; color: var(--mac-text-2); font-size: var(--mac-fs-caption); font-variant-numeric: tabular-nums; white-space: nowrap; }
.page-back :deep(svg) { rotate: 180deg; }
.message-list-body { flex: 1; min-height: 0; }
.message-list-body :deep(.el-scrollbar__view) { display: flex; flex-direction: column; min-height: 100%; width: 100%; }

/* 骨架屏与真实行同尺寸 */
.list-placeholder {
  display: grid;
  grid-template-columns: var(--row-check) minmax(0, 1fr) 56px;
  grid-template-areas: 'icon sender date' 'icon subject subject' 'icon snippet snippet';
  align-content: center;
  gap: 4px calc(var(--row-status) + var(--row-gap) * 2);
  height: 72px;
  padding: 0 var(--row-pad-end) 0 var(--row-pad-start);
  border-bottom: 1px solid var(--mac-line);
}
.list-placeholder .placeholder-icon { grid-area: icon; width: 14px; height: 14px; align-self: start; margin-top: 3px; }
.list-placeholder .placeholder-sender { grid-area: sender; width: 42%; height: 14px; }
.list-placeholder .placeholder-subject { grid-area: subject; width: 78%; height: 13px; }
.list-placeholder .placeholder-snippet { grid-area: snippet; width: 60%; height: 12px; }
.wide-reading .list-placeholder {
  height: 48px;
  grid-template-columns: var(--row-check) minmax(96px, 200px) minmax(0, 1fr);
  grid-template-areas: 'icon sender subject';
}
.wide-reading .list-placeholder .placeholder-sender { width: 70%; }
.wide-reading .list-placeholder .placeholder-snippet { display: none; }
.reader-placeholder-toolbar {
  display: flex;
  align-items: center;
  min-height: var(--workspace-toolbar);
  padding-inline: 16px;
  border-bottom: 1px solid var(--mac-line);
  background: var(--workspace-bar-fill);
}
.reader-placeholder {
  display: grid;
  align-content: start;
  gap: 14px;
  padding: 24px 32px;
}
.placeholder-heading { width: min(45%, 330px); height: 24px; }
.placeholder-envelope { display: flex; align-items: center; gap: 12px; }
.placeholder-avatar { width: 40px; height: 40px; }
.placeholder-envelope .placeholder-sender { width: min(50%, 230px); }
.placeholder-paragraph { width: min(66%, 550px); margin-inline-start: 52px; }
.placeholder-paragraph:last-child { width: min(50%, 400px); }
.message-loaded { animation: mail-content-in var(--mac-dur-3) var(--mac-ease-out); }

/* 邮件行：三栏 72px，三行文本。复选框和星标与发件人同一行 */
.message-row {
  position: relative;
  display: grid;
  grid-template-columns: var(--row-check) var(--row-status) minmax(0, 1fr);
  align-items: start;
  column-gap: var(--row-gap);
  min-height: 72px;
  padding: 10px var(--row-pad-end) 10px var(--row-pad-start);
  color: var(--mac-text);
  transition: background-color var(--mac-dur-1) ease;
}
/* 分隔线贯穿整行 */
.message-row::after {
  position: absolute;
  inset: auto 0 0 0;
  height: 1px;
  background: var(--mac-line);
  content: '';
}
.message-row:hover { background: color-mix(in srgb, var(--mac-surface) 96%, var(--mac-text)); }
.message-row.unread::before {
  position: absolute;
  inset-block: 10px;
  inset-inline-start: 0;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--mac-accent-ink);
  pointer-events: none;
  content: '';
}
.message-row.message-current, .message-row.message-selected { background: var(--mac-selected-solid); }
.message-row:is(.message-current, .message-selected)::after,
.message-row:has(+ :is(.message-current, .message-selected))::after { background: transparent; }
.message-row > :is(.el-checkbox, .row-status) { height: 20px; margin: 0; align-self: start; }
.row-status { display: grid; place-items: center; }
.row-kind { display: grid; place-items: center; color: var(--mac-text-2); }
.toolbar-button.row-star {
  flex-basis: 24px;
  width: 24px;
  height: 24px;
  margin-top: -2px;
  border-radius: 6px;
  color: var(--mac-text-3);
  opacity: 1;
  transition: opacity var(--mac-dur-1) ease, color var(--mac-dur-1) ease, transform var(--mac-dur-2) var(--mac-spring);
}
.message-row:is(:hover, :focus-within) .row-star, .row-star[aria-pressed='true'] { opacity: 1; }
.row-star[aria-pressed='true'] { color: var(--mac-star); }
.row-star:active { transform: scale(.85); }
.row-star :deep(svg) { width: 15px; height: 15px; }
.message-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-areas: 'sender date' 'copy copy';
  width: 100%;
  column-gap: 12px;
  min-width: 0;
  padding: 0;
  text-align: start;
  color: inherit;
  cursor: pointer;
}
.message-summary::before { position: absolute; inset: 0; content: ''; }

.message-subject-line { display: flex; align-items: center; gap: 5px; min-width: 0; }
.message-subject-line .message-subject { min-width: 0; }
.message-mailbox {
  flex: 0 1 auto;
  min-width: 0;
  max-inline-size: 50%;
  overflow: hidden;
  color: var(--mac-text-2);
  font-size: var(--mac-fs-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.message-row > .el-checkbox, .row-status > * { position: relative; z-index: 1; }
.message-summary:focus-visible { outline: none; }
.message-row:has(.message-summary:focus-visible) { box-shadow: inset 0 0 0 2px var(--mac-focus); border-radius: 6px; }
.message-copy { grid-area: copy; display: grid; min-width: 0; }
.message-sender, .message-subject, .message-snippet {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.message-sender { grid-area: sender; font-size: var(--mac-fs-body); line-height: 20px; font-weight: 400; }
.message-subject { font-size: var(--mac-fs-chrome); line-height: 18px; }
.message-snippet { color: var(--mac-text-2); font-size: var(--mac-fs-caption); line-height: 16px; }
.unread :is(.message-sender, .message-subject) { font-weight: 650; }
.message-summary time {
  grid-area: date;
  color: var(--mac-text-2);
  font-size: var(--mac-fs-caption);
  line-height: 18px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}


/* Desktop wide reading uses one line; phones retain the readable stacked row. */
@media (min-width: 768px) {
.wide-reading .message-row {
  align-items: center;
  min-height: 48px;
  padding-block: 0;
}
.wide-reading .message-row > :is(.el-checkbox, .row-status) { align-self: center; height: 20px; }
.wide-reading .message-summary {
  grid-template-columns: clamp(120px, 14vw, 200px) minmax(0, 1fr) auto;
  grid-template-areas: 'sender copy date';
  align-items: baseline;
  column-gap: 16px;
  min-height: 48px;
  align-content: center;
}
.wide-reading .message-copy { display: flex; align-items: baseline; gap: 0; }
.wide-reading .message-subject { flex: 0 1 auto; max-width: 70%; font-size: var(--mac-fs-body); line-height: 20px; }
.wide-reading .message-snippet { flex: 1 1 0; min-width: 0; font-size: var(--mac-fs-chrome); line-height: 20px; }
.wide-reading .message-snippet::before { content: '  —  '; white-space: pre; }
}
.draft-row .message-sender { color: var(--mac-text-2); font-weight: 500; }

.workspace-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 170px;
  align-items: center;
  justify-content: center;
  padding: 24px;
  gap: 8px;
  text-align: center;
  color: var(--mac-text-2);
  font-size: var(--mac-fs-chrome);
  line-height: var(--mac-lh-chrome);
}
.workspace-empty h2 { color: var(--mac-text); font-size: 17px; line-height: 24px; font-weight: 600; }
.workspace-empty p { margin: 0; }
.reading-empty-icon {
  display: grid;
  width: 56px;
  height: 56px;
  place-items: center;
  margin-bottom: 4px;
  border-radius: 14px;
  background: var(--mac-chrome);
  box-shadow: 0 0 0 1px var(--mac-line);
  color: var(--mac-text-2);
}

@media (max-width: 1024px) {
  .mail-workspace.split-reading { grid-template-columns: minmax(0, 1fr); }
  .split-reading .message-list-pane { border-inline-end: 0; }
  .message-resize { display: none; }
  .mail-workspace:not(.has-message) .message-reading-pane, .has-message .message-list-pane { display: none; }
  .split-reading .reader-back { display: grid; }
}
@media (pointer: coarse) {
  .toolbar-button.row-star { opacity: 1; }
}
@media (max-width: 620px) {
  .message-list-toolbar { gap: 4px; }
  .message-list-toolbar > .el-checkbox { margin-inline-end: 0; }
}
</style>
