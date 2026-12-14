<template>
  <section class="domain-workspace">
    <header class="domain-toolbar">
      <p>{{ tr('所有域名共用当前收信服务；DNS 路由需在 Cloudflare 完成。', 'All domains share this inbox service. Configure DNS routing in Cloudflare.') }}</p>
      <ToolbarButton icon="refresh" :label="$t('refreshMail')" :busy="loading" @click="load" />
    </header>
    <p v-if="failed" role="alert">{{ tr('加载失败，请刷新重试。','Unable to load. Please retry.') }}</p>
    <el-skeleton v-if="!ready && loading" :rows="5" animated />
    <template v-if="ready">
      <div class="quota-note">
        <strong>{{ tr('全站今日发件','Site sends today') }} · {{ site.daySendTotal }} / {{ site.dailySendLimit }}</strong>
        <span>{{ tr('全站上限仍同时生效，可在「邮件收发」调整。每日额度按 UTC 重置（北京时间 08:00）。','The site limit also applies; edit it in Mail settings. Daily quotas reset at 00:00 UTC.') }}</span>
        <small>{{ tr('下方为启用域名管理后的本项目发送记录，不包含服务商账号在其他应用的用量。域名包含站内投递；Resend 账号仅计外部发送。','The figures below count this project since domain management was enabled, excluding other apps. Domain totals include internal mail; Resend totals count external sends only.') }}</small>
      </div>
      <section class="domain-card">
        <header><h3>{{ tr('邮箱域名','Mail domains') }}</h3><el-button @click="openDomain()">{{ tr('添加域名','Add domain') }}</el-button></header>
        <article v-for="domain in data.domains" :key="domain.name" class="domain-row">
          <div class="row-title"><NavigationIcon name="globe" /><div><strong>{{ domain.name }}</strong><small>{{ domain.is_default ? tr('默认域名 · ','Default · ') : '' }}{{ domain.receive_enabled ? tr('允许收信','Receiving enabled') : tr('收信暂停','Receiving paused') }} · {{ providerLabel(domain) }}</small></div></div>
          <div class="row-quota"><span>{{ domain.sent }} / {{ domain.dailyLimit }}</span><progress :value="domain.sent" :max="domain.dailyLimit" :aria-label="domain.name + tr('今日发送',' sent today')" /><small v-if="domain.reserved">{{ tr('处理中','In progress') }} {{ domain.reserved }}</small></div>
          <el-button size="small" :aria-label="tr('配置 ','Configure ') + domain.name" @click="openDomain(domain)">{{ $t('configure') }}</el-button>
        </article>
      </section>
      <section class="domain-card">
        <header><h3>{{ tr('Resend 发信账号','Resend sending accounts') }}</h3><el-button @click="openProvider()">{{ tr('添加账号','Add account') }}</el-button></header>
        <p class="empty-note" v-if="!data.providers.length">{{ tr('添加发信账号后，可将一个或多个域名绑定到该账号。','Add a sending account and assign one or more domains to it.') }}</p>
        <article v-for="provider in data.providers" :key="provider.id" class="domain-row">
          <div class="row-title"><NavigationIcon name="send" /><div><strong>{{ provider.name }}</strong><small>{{ assigned(provider.id) || tr('尚未绑定域名','No domains assigned') }}</small></div></div>
          <div class="row-quota"><span>{{ provider.sent }} / {{ provider.dailyLimit }}</span><progress :value="provider.sent" :max="provider.dailyLimit" :aria-label="provider.name + tr('今日发送',' sent today')" /><small v-if="provider.reserved">{{ tr('处理中','In progress') }} {{ provider.reserved }}</small></div>
          <el-button size="small" :aria-label="tr('编辑 ','Edit ') + provider.name" @click="openProvider(provider)">{{ tr('编辑','Edit') }}</el-button>
        </article>
        <p class="empty-note">{{ tr('同一个 Resend 账号的不同密钥应共用一条账号配置，才能合并限制额度。额度设置请与实际套餐一致。','Use one account entry for keys belonging to the same Resend account so its quota is shared. Match limits to your provider plan.') }}</p>
      </section>
    </template>
    <el-dialog v-model="visible" :title="kind === 'domain' ? tr('配置邮箱域名','Configure domain') : tr('配置发信账号','Configure sending account')" width="min(480px, calc(100vw - 32px))" append-to-body close-icon="MailCloseIcon" :close-on-click-modal="!saving" :show-close="!saving" :close-on-press-escape="!saving" @closed="form = {}">
      <form class="domain-form" @submit.prevent="save">
        <label>{{ kind === 'domain' ? tr('域名','Domain') : tr('账号名称','Account name') }}<el-input v-model="form.name" :disabled="kind === 'domain' && editing" :aria-label="kind === 'domain' ? tr('域名','Domain') : tr('账号名称','Account name')" :placeholder="kind === 'domain' ? 'example.com' : tr('例如：工作邮箱 Resend','e.g. Work Resend')" /></label>
        <template v-if="kind === 'domain'">
          <label>{{ tr('发信渠道','Sending channel') }}<el-select v-model="form.mode" :aria-label="tr('发信渠道','Sending channel')" suffix-icon="MailChevronDown"><el-option label="Resend" value="resend" /><el-option label="Cloudflare" value="cloudflare" :disabled="!data.hasCloudflare" /><el-option :label="tr('暂停发信','Pause sending')" value="off" /><el-option v-if="editing" :label="tr('沿用原配置','Use legacy configuration')" value="auto" /></el-select></label>
          <div v-if="form.mode === 'resend' || form.mode === 'auto'" class="provider-field">
            <label for="domain-resend-account">{{ tr('Resend 账号','Resend account') }}</label>
            <div class="provider-control">
              <el-select id="domain-resend-account" ref="providerSelect" v-model="form.providerId" suffix-icon="MailChevronDown">
                <el-option v-for="p in data.providers" :key="p.id" :label="p.name" :value="p.id" />
              </el-select>
              <button v-if="form.providerId" type="button" class="mail-field-clear"
                      :aria-label="tr('清除所选 Resend 账号','Clear selected Resend account')"
                      @click="clearProvider">
                <NavigationIcon name="close" :size="16" />
              </button>
            </div>
          </div>
          <div class="form-switch"><span>{{ tr('允许收信','Receiving enabled') }}</span><el-switch v-model="form.receiveEnabled" :aria-label="tr('允许收信','Receiving enabled')" /></div>
          <template v-if="form.mode === 'resend' || form.mode === 'auto' && !data.hasCloudflare">
            <div class="form-switch"><span>{{ tr('记录邮件打开事件','Record email opens') }}</span><el-switch v-model="form.trackOpens" :aria-label="tr('记录邮件打开事件','Record email opens')" /></div>
            <p class="form-note">{{ tr('仅对启用后通过 Resend 发出的邮件生效。请同时在 Resend 为这个域名启用 Open Tracking，并为发信账号配置回调。','Applies to new Resend messages. Enable Open Tracking for this domain in Resend and configure the sending account webhook.') }}</p>
          </template>
          <div class="form-switch"><span>{{ tr('设为默认域名','Default domain') }}</span><el-switch v-model="form.isDefault" :aria-label="tr('设为默认域名','Default domain')" :disabled="wasDefault" /></div>
          <p class="form-note">{{ tr('在 Cloudflare 为该域名配置 Email Routing，并将收信规则指向当前 Worker。允许收信不代表 DNS 已验证。Resend 域名需在对应账号验证。','Configure Email Routing for this domain in Cloudflare and route it to this Worker. Enabled is not a DNS verification status. Verify the sending domain in the assigned Resend account.') }}</p>
        </template>
        <template v-else>
          <label>Resend API Key<CredentialField v-model="form.apiKey" label="Resend API Key" :configured="editing" /></label>
          <label>{{ tr('Webhook 签名密钥','Webhook signing secret') }}<CredentialField v-model="form.webhookSecret" label="whsec_…" :configured="!!form.webhookConfigured" clearable /></label>
          <p class="form-note">{{ tr('在 Resend 将 email.delivered 和 email.opened 发送到此回调，填入该端点的签名密钥。','Subscribe to email.delivered and email.opened in Resend and enter the signing secret for this endpoint.') }}</p>
          <code v-if="form.id" class="webhook-address">{{ webhookURL(form.id) }}</code>
          <small v-else>{{ tr('首次保存后可查看该账号的回调地址。','Save the account to see its webhook URL.') }}</small>
        </template>
        <label>{{ tr('每日发送上限（收件人数）','Daily recipient limit') }}<el-input-number v-model="form.dailyLimit" :min="1" :max="99999" :precision="0" controls-position="right" :aria-label="tr('每日发送上限','Daily limit')" /></label>
      </form>
      <template #footer><el-button :disabled="saving" @click="visible = false">{{ $t('cancel') }}</el-button><el-button type="primary" :loading="saving" @click="save">{{ $t('save') }}</el-button></template>
    </el-dialog>
  </section>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import http from '@/axios'
import { useSettingStore } from '@/store/setting'
import CredentialField from '@/components/credential-field/index.vue'
import NavigationIcon from '@/components/navigation-icon/index.vue'
import ToolbarButton from '@/components/toolbar-button/index.vue'
const { locale, t } = useI18n()
const tr = (zh, en) => locale.value === 'en' ? en : zh
const data = ref({ domains: [], providers: [] }), site = ref({}), ready = ref(false), loading = ref(false), failed = ref(false)
const visible = ref(false), saving = ref(false), kind = ref('domain'), editing = ref(false), wasDefault = ref(false), form = ref({})
const store = useSettingStore()
const providerSelect = ref(null)
function clearProvider() {
  form.value.providerId = ''
  providerSelect.value?.focus()
}
async function load() {
  if (loading.value) return
  loading.value = true; failed.value = false
  try { const [domains, settings] = await Promise.all([http.get('/setting/domains'), http.get('/setting/query')]); data.value = domains; site.value = settings; store.domainList = domains.domains.map(d => '@' + d.name); ready.value = true }
  catch { failed.value = true } finally { loading.value = false }
}
const assigned = id => data.value.domains.filter(d => d.provider_id === id).map(d => d.name).join(' · ')
function providerLabel(d) { return d.mode === 'off' ? tr('发信暂停','Sending paused') : d.mode === 'cloudflare' || d.mode === 'auto' && data.value.hasCloudflare ? 'Cloudflare' : data.value.providers.find(p => p.id === d.provider_id)?.name || tr('未配置外部发信','External sending not configured') }
const webhookURL = id => new URL('/api/webhooks?account=' + encodeURIComponent(id), window.location.origin).href
function openDomain(d) { kind.value = 'domain'; editing.value = !!d; wasDefault.value = !!d?.is_default; form.value = { name: d?.name || '', mode: d?.mode || 'resend', providerId: d?.provider_id || '', dailyLimit: d?.dailyLimit || 100, receiveEnabled: d ? !!d.receive_enabled : true, trackOpens: !!d?.trackOpens, isDefault: !!d?.is_default }; visible.value = true }
function openProvider(p) { kind.value = 'provider'; editing.value = !!p; form.value = { id:p?.id, name:p?.name || '', webhookConfigured: !!p?.webhookConfigured, dailyLimit:p?.dailyLimit || 100 }; visible.value = true }
async function save() { if (saving.value) return; saving.value = true; try { await http.put(kind.value === 'domain' ? '/setting/domains/save' : '/setting/sendingAccounts/save', form.value); visible.value = false; await load(); ElMessage.success(t('saveSuccessMsg')) } catch {} finally { saving.value = false } }
onMounted(load)
</script>

<style scoped>
.provider-field { display: grid; gap: 8px; }
.provider-control { position: relative; }
.provider-control:has(.mail-field-clear) :deep(.el-select__selection) { margin-inline-end: 26px; }
.provider-control .mail-field-clear { position: absolute; inset-inline-end: 26px; top: 50%; transform: translateY(-50%); }
.webhook-address { overflow-wrap:anywhere; color:var(--mac-text-2); user-select:all; font-size:12px; }
.domain-workspace { display:grid; gap:16px; min-width:0; color:var(--mac-text); }
.domain-toolbar,.domain-card>header { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.domain-toolbar p,.quota-note span,.quota-note small,.form-note,.empty-note { color:var(--mac-text-2); font-size:13px; line-height:1.6; }
.quota-note { display:grid; gap:5px; padding:16px; background:var(--mac-chrome); border:1px solid var(--mac-line); border-radius:var(--mail-radius-control); }
.domain-card { border:1px solid var(--mac-line); border-radius:var(--mail-radius-surface); overflow:hidden; }
.domain-card>header { padding:16px; border-bottom:1px solid var(--mac-line); }
h3 { font-size:15px; font-weight:600; }
.domain-row { display:grid; grid-template-columns:minmax(120px,1fr) 110px auto; align-items:center; gap:16px; padding:16px; }
.domain-row+.domain-row { border-top:1px solid var(--mac-line); }
.row-title { display:flex; align-items:center; gap:10px; min-width:0; }.row-title>svg { flex-shrink:0; color:var(--mac-accent-ink); }
.row-title>div { min-width:0; }.row-title strong,.row-title small { display:block; overflow-wrap:anywhere; }.row-title strong {font-weight:600;}.row-title small { color:var(--mac-text-2); margin-top:4px; font-size:12px; }
.row-quota { display:grid; gap:6px; font-size:12px; font-variant-numeric:tabular-nums; }
progress { appearance:none; border:0; width:100%; height:5px; border-radius:4px; overflow:hidden; background:var(--mac-line); }progress::-webkit-progress-bar {background:var(--mac-line);}progress::-webkit-progress-value {background:var(--mac-accent);}progress::-moz-progress-bar {background:var(--mac-accent);}
.empty-note {padding:16px;}.domain-form {display:grid;gap:18px;}.domain-form label {display:grid;gap:8px;font-weight:500;}.domain-form :deep(.el-select) {width:100%;}.form-switch {display:flex;justify-content:space-between;align-items:center;}
@media(max-width:640px) {.domain-row {grid-template-columns:minmax(0,1fr) auto;gap:12px;}.row-quota {grid-column:1;grid-row:2;width:100%;}.domain-row>.el-button {grid-column:2;grid-row:1 / span 2;}.domain-card>header {flex-wrap:wrap;}.domain-toolbar p {font-size:12px;}}
</style>
