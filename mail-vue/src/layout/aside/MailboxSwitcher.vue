<template>
  <div class="mailbox-switcher" :class="{ 'is-compact': compact }">
    <el-tooltip
      v-model:visible="open"
      trigger="click"
      role="dialog"
      :aria-label="$t('domainMailboxSwitcher')"
      :placement="compact ? 'right-start' : 'bottom-start'"
      :offset="compact ? 10 : -1"
      :show-arrow="false"
      :teleported="false"
      persistent
      effect="light"
      popper-class="mailbox-switch-popover"
      :popper-style="!compact && triggerWidth ? { width: triggerWidth + 'px' } : undefined"
      @show="focusMailbox"
      @hide="openPendingDialog"
    >
      <button ref="trigger" type="button" class="mailbox-switch-trigger sidebar-identity"
              :data-tooltip="$t('domainMailboxSwitcher')"
              :aria-label="$t('domainMailboxSwitcher') + ' · ' + currentAddress"
              :data-rail-label="compact ? $t('domainMailboxSwitcher') : undefined"
              aria-controls="sidebar-mailbox-picker" :aria-expanded="open" aria-haspopup="dialog"
              @keydown="rememberKeyboard" @keydown.esc.stop="closeFromKeyboard"
              @pointerdown="keyboardOpening = false">
        <span class="mailbox-switch-icon identity-symbol"><NavigationIcon name="mail" :size="17" /></span>
        <span class="mailbox-switch-label">
          <span class="mailbox-domain-line">
            <strong>{{ currentDomain || $t('domainMailboxes') }}</strong>
            <small v-if="domainCount > 1">{{ $t('mailboxDomainCount', { count: domainCount }) }}</small>
          </span>
          <span class="mailbox-current-address">{{ currentAddress }}</span>
        </span>
        <NavigationIcon class="switch-indicator" name="switch" :size="15" />
      </button>
      <template #content>
        <section id="sidebar-mailbox-picker" ref="panel" @keydown.esc.stop="closeFromKeyboard">
          <MailboxPanel compact :picker-open="open" @domain-count="domainCount = $event"
                        @select="closeFromKeyboard" @dialog-open="queueDialog"
                        @mailbox-added="showAddedMailbox" />
        </section>
      </template>
    </el-tooltip>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import { useUiStore } from '@/store/ui.js'
import { useAccountStore } from '@/store/account.js'
import { useUserStore } from '@/store/user.js'
import NavigationIcon from '@/components/navigation-icon/index.vue'
import MailboxPanel from '@/layout/account/index.vue'

defineProps({ compact: Boolean })

const uiStore = useUiStore()
const accountStore = useAccountStore()
const userStore = useUserStore()
const open = ref(false)
const domainCount = ref(0)
const trigger = ref(null)
const { width: triggerWidth } = useElementSize(trigger, undefined, { box: 'border-box' })
const panel = ref(null)
let keyboardOpening = false
let pendingDialog
let addedMailboxId
const currentAddress = computed(() => accountStore.currentAccount?.email || userStore.user?.email || '')
const currentDomain = computed(() => currentAddress.value.split('@')[1])

watch(() => uiStore.asideShow, () => {
  open.value = false
})

function rememberKeyboard(event) {
  if (!open.value && (event.key === 'Enter' || event.key === ' ')) keyboardOpening = true
}

async function focusMailbox() {
  if (addedMailboxId !== undefined) {
    const id = addedMailboxId
    addedMailboxId = undefined
    await nextTick()
    const added = panel.value?.querySelector(`button[data-mailbox-id="${id}"]`)
    added?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    added?.focus({ preventScroll: true })
    return
  }
  if (!keyboardOpening) return
  keyboardOpening = false
  const selected = panel.value?.querySelector('.account[aria-pressed="true"]')
  const fallback = panel.value?.querySelector('.head-opt button')
  const target = selected || fallback
  target?.focus()
}

function showAddedMailbox(id) {
  addedMailboxId = id
  open.value = true
}

function closeFromKeyboard() {
  if (!open.value) return
  open.value = false
  nextTick(() => trigger.value?.focus())
}

function queueDialog(show) {
  pendingDialog = show
  open.value = false
}

function openPendingDialog() {
  if (!pendingDialog) return
  const show = pendingDialog
  pendingDialog = undefined
  trigger.value?.focus({ preventScroll: true })
  show()
}
</script>

<style scoped>
.mailbox-switcher {
  position: relative;
  z-index: 2;
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  margin: 8px 12px 12px;
}

.mailbox-switch-trigger {
  display: grid;
  width: 100%;
  min-height: 48px;
  border: 0;
  box-shadow: inset 0 0 0 1px var(--mac-line);
  border-radius: var(--r-card);
  background: var(--mac-surface);
  color: var(--mac-text);
  text-align: start;
  cursor: pointer;
}

.mailbox-switch-trigger:hover {
  background: color-mix(in srgb, var(--mac-surface) 94%, var(--mac-text));
}

.mailbox-switch-trigger:focus-visible { outline: 2px solid var(--mac-focus); outline-offset: -2px; }

.mailbox-switch-label { display: grid; min-width: 0; }
.mailbox-domain-line { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.mailbox-domain-line small { flex: none; color: var(--mac-text-2); font-size: var(--mac-fs-caption); }
.mailbox-switch-label strong { font-size: var(--mac-fs-chrome); line-height: var(--mac-lh-chrome); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mailbox-current-address {
  overflow: hidden;
  color: var(--mac-text-2);
  font-size: var(--mac-fs-caption);
  line-height: var(--mac-lh-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mailbox-switch-trigger .switch-indicator { justify-self: center; color: var(--mac-text-2); }
.mailbox-switcher:not(.is-compact) .mailbox-switch-icon {
  border-radius: 8px;
  background: var(--mac-accent);
  color: var(--mac-accent-text);
}

/* 展开后与触发器连成一个整体：同底色、同边框，触发器底角与面板顶角变直 */
.mailbox-switcher :deep(.mailbox-switch-popover.el-popper) {
  width: calc(var(--mail-sidebar-width) - 24px);
  max-width: calc(100vw - 49px);
  padding: 4px 6px 6px;
  border: 1px solid var(--mac-line) !important;
  border-top: 0 !important;
  border-radius: 0 0 var(--r-card) var(--r-card);
  background: var(--mac-surface) !important;
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  box-shadow: 0 10px 24px rgb(0 0 0 / 10%) !important;
  transform-origin: top center;
  clip-path: none;
}
.mailbox-switcher:not(.is-compact) .mailbox-switch-trigger[aria-expanded='true'] {
  border-bottom-color: transparent;
  border-radius: var(--r-card) var(--r-card) 0 0;
  background: var(--mac-surface);
}
.mailbox-switcher:not(.is-compact) .mailbox-switch-trigger[aria-expanded='true']::after {
  position: absolute;
  inset: auto 10px -1px;
  height: 1px;
  background: var(--mac-line);
  content: '';
}
.mailbox-switch-trigger { position: relative; transition: background-color var(--mac-dur-1) ease, border-radius var(--mac-dur-1) ease, padding var(--mac-slide-duration) var(--mac-slide-ease); }
/* 面板像卷帘一样从触发器下沿展开 */
.mailbox-switcher :deep(.mailbox-switch-popover.el-fade-in-linear-enter-active),
.mailbox-switcher :deep(.mailbox-switch-popover.el-fade-in-linear-leave-active) {
  clip-path: inset(-36px);
  transition: clip-path var(--mac-slide-duration) var(--mac-slide-ease), opacity var(--mac-slide-duration) ease !important;
}
.mailbox-switcher:not(.is-compact) :deep(.mailbox-switch-popover.el-fade-in-linear-enter-from),
.mailbox-switcher:not(.is-compact) :deep(.mailbox-switch-popover.el-fade-in-linear-leave-to) {
  opacity: 0;
  clip-path: inset(0 0 100% 0 round 0 0 12px 12px);
}
.mailbox-switcher.is-compact :deep(.mailbox-switch-popover.el-popper) {
  width: 232px;
  border-top: 1px solid var(--mac-line) !important;
  border-radius: var(--r-card);
  box-shadow: var(--mac-shadow-pop) !important;
}

.mailbox-switcher.is-compact { margin-inline: 12px; }
.is-compact .mailbox-switch-trigger {
  grid-template-columns: 1fr;
  justify-items: center;
  width: 36px;
  min-height: 36px;
  padding: 0;
  border-color: transparent;
  background: transparent;
}
.is-compact .mailbox-switch-trigger:hover { background: var(--mac-hover); }
.is-compact :is(.mailbox-switch-label, .switch-indicator) { display: none; }
@media (min-width: 1025px) {
  .mailbox-switcher, .mailbox-switcher.is-compact {
    height: 48px;
    margin-top: calc(var(--mail-titlebar-center) - var(--mail-sidebar-inset) - 24px);
    margin-bottom: 9px;
  }
}
</style>
