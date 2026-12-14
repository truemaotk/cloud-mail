<template>
  <div class="header" :class="{ 'workspace-header': folder }">
    <div class="header-btn">
      <span class="sidebar-toggle-wrap">
      <ToolbarButton
        icon="panel-left"
        class="sidebar-toggle"
        :label="$t('toggleMailNavigation')"
        :aria-expanded="uiStore.asideShow"
        aria-controls="mail-sidebar"
        :aria-description="!uiStore.asideShow && emailStore.allUnreadTotal
          ? $t('unreadMessages', { count: emailStore.allUnreadTotal }) : undefined"
        @click="changeAside"
      />
      <UnreadBadge v-if="!uiStore.asideShow" class="sidebar-toggle-badge" :count="emailStore.allUnreadTotal"
                   :arrival="emailStore.newMail?.id" />
      </span>
      <h1 class="breadcrumb-item">{{ labelTitle || $t(currentFolder ? currentFolder.label : route.meta.title) }}</h1>
    </div>
    <div v-perm="'email:send'" class="writer-box">
      <ToolbarButton class="mail-compose-trigger" icon="compose" :label="$t('compose')" @click="openSend" />
    </div>
    <div v-if="currentFolder" class="workspace-tools">
      <div class="layout-switch" role="group" :aria-label="$t('readingAppearance')">
        <button type="button" class="glass-square layout-option" :aria-pressed="!uiStore.wideReading"
                :aria-label="$t('mailSplitReading')" :data-tooltip="$t('mailSplitReading')" @click="setReadingLayout('split')">
          <NavigationIcon name="split-view" :size="18" />
        </button>
        <button type="button" class="glass-square layout-option" :aria-pressed="uiStore.wideReading"
                :aria-label="$t('mailWideReading')" :data-tooltip="$t('mailWideReading')" @click="setReadingLayout('wide')">
          <NavigationIcon name="list-view" :size="18" />
        </button>
        <span class="appearance-divider" aria-hidden="true" />
        <AppearanceMenu />
      </div>
      <email-search
        :store="searchStore"
        :search-options="searchOptions"
        :hide-dates="folder === 'admin-mail'"
        shortcut
        @search="returnToList"
        @reset="returnToList"
      />
    </div>
  </div>
</template>

<script setup>
import router from "@/router";
import ToolbarButton from '@/components/toolbar-button/index.vue'
import AppearanceMenu from './AppearanceMenu.vue'
import NavigationIcon from '@/components/navigation-icon/index.vue'
import UnreadBadge from '@/components/unread-badge/index.vue'
import {useUiStore} from "@/store/ui.js";
import {useRoute} from "vue-router";
import {computed} from "vue";
import { workspaceFolders, workspaceFolder } from '@/utils/mail-workspace.js'
import {useI18n} from "vue-i18n";
import emailSearch from '@/components/email-search/index.vue'
import {useEmailStore} from '@/store/email.js'
import {useSendStore} from '@/store/send.js'
import { useLabelsStore } from '@/store/labels.js'

const {t} = useI18n();
const route = useRoute();
const folder = computed(() => workspaceFolder(route))
const currentFolder = computed(() => workspaceFolders.find(item => item.path === folder.value))
const labels = useLabelsStore()
const labelTitle = computed(() => folder.value === 'inbox' && labels.byId[Number(route.query.label)]?.name)
const uiStore = useUiStore();
const emailStore = useEmailStore()
const sendStore = useSendStore()
const inboxSearchOptions = computed(() => [
  {label: t('titleDesc'), type: 'subject'},
  {label: t('searchSummaryContent'), type: 'content'},
  {label: t('sender'), type: 'sender'},
  {label: t('searchSenderAddress'), type: 'senderAddress'},
])
const sentSearchOptions = computed(() => [
  {label: t('titleDesc'), type: 'subject'},
  {label: t('searchSummaryContent'), type: 'content'},
  {label: t('searchRecipientAddress'), type: 'recipientAddress'},
])
const allMailSearchOptions = computed(() => [...inboxSearchOptions.value,
  {label: t('searchRecipientAddress'), type: 'recipientAddress'},
])
const adminSearchOptions = computed(() => [
  {label: t('sender'), type: 'name'},
  {label: t('subject'), type: 'subject'},
  {label: t('user'), type: 'userEmail'},
  {label: t('selectEmail'), type: 'accountEmail'},
])
const searchStore = computed(() => {
  if (folder.value === 'admin-mail') {
    return { searchParams: emailStore.adminSearch, setSearchParams: emailStore.setAdminSearch }
  }
  if (folder.value === 'all-mail') {
    return { searchParams: emailStore.allMailSearch, setSearchParams: emailStore.setAllMailSearch }
  }
  return folder.value === 'sent' ? sendStore : emailStore
})
const searchOptions = computed(() => ({
  'admin-mail': adminSearchOptions.value,
  'all-mail': allMailSearchOptions.value,
  sent: sentSearchOptions.value,
})[folder.value] ?? inboxSearchOptions.value)
function returnToList() {
  if (route.meta.name !== 'content') return
  if (currentFolder.value) router.replace({ name: currentFolder.value.name, query: labelTitle.value ? { label: route.query.label } : undefined })
}

function setReadingLayout(layout) {
  uiStore.wideReading = layout === 'wide'
}

function openSend(event) {
  uiStore.writerRef.open(event.currentTarget)
}

function changeAside() {
  uiStore.asideShow = !uiStore.asideShow
}

</script>

<style scoped>
.header {
  display: flex;
  align-items: center;
  height: 100%;
  gap: 12px;
  padding-inline: var(--mail-shell-gutter);
  position: relative;
}

.header-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.workspace-header {
  --title-inset: 8px;
  margin-inline: var(--mail-shell-gutter);
  padding-inline: var(--workspace-padding);
}
.workspace-header::before {
  content: '';
  position: absolute;
  inset: var(--title-inset) 0 0;
  border-radius: var(--r-panel) var(--r-panel) 0 0;
  corner-shape: var(--mac-corner);
  background: linear-gradient(to bottom, var(--mac-surface), var(--workspace-bar-start));
  pointer-events: none;
  z-index: -1;
}
.workspace-header .header-btn { gap: 6px; }
.workspace-header :deep(.search-bar) { height: 40px; }

@media (min-width: 1025px) {
  .header { padding-block-start: calc(var(--mail-titlebar-center) * 2 - var(--mail-shell-header)); }
  .workspace-header { --title-inset: 12px; }
}

.sidebar-toggle.toolbar-button {
  margin-inline-start: -4px;
}
.sidebar-toggle-wrap { position: relative; display: inline-flex; flex: none; }
.sidebar-toggle-badge { display: none; }
@media (max-width: 1024px) {
  .sidebar-toggle-badge {
    position: absolute;
    display: inline-grid;
    inset-block-start: -5px;
    inset-inline-end: -6px;
    height: 15px;
    min-width: 16px;
    padding-inline: 3px;
    z-index: 1;
    background: var(--mac-accent);
    color: var(--mac-accent-text);
    font-size: 10px;
    pointer-events: none;
  }
}

.breadcrumb-item {
  color: var(--el-text-color-primary);
  font-size: var(--mac-fs-title);
  line-height: var(--mac-lh-title);
  font-weight: 600;
  letter-spacing: -.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.writer-box {
  display: none;
}

.workspace-tools {
  display: flex;
  flex: 1 1 auto;
  justify-content: flex-end;
  gap: 16px;
  align-items: center;
  min-width: 0;
}

.layout-switch {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--mac-line);
  border-radius: 999px;
  background: var(--glass-bg);
  -webkit-backdrop-filter: var(--glass-blur);
  backdrop-filter: var(--glass-blur);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 12%), 0 2px 6px rgb(0 0 0 / 5%);
  flex: none;
}
.appearance-divider { width: 1px; height: 16px; margin-inline: 2px; background: var(--mac-line-strong); }
@media (min-width: 1025px) { .sidebar-toggle-wrap { display: none; } }
@media (max-width: 1024px) { .layout-option, .appearance-divider { display: none; } }

@media (max-width: 767px) {
  .header { gap: 8px; }
  .header-btn { flex: 1; }
  .writer-box { display: flex; flex-shrink: 0; }
  .workspace-header .header-btn { flex: none; }
  .workspace-header .breadcrumb-item { display: none; }
  .workspace-header { padding: 6px 6px 0; }
  .workspace-header :deep(.search-bar) { height: 36px; }
  .workspace-tools { gap: 6px; }
  .workspace-tools :deep(.email-search) { min-width: 0; }
}


</style>
