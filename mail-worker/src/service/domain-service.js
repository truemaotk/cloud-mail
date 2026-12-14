import BizError from '../error/biz-error';
import KvConst from '../const/kv-const';
import { ensureReceiptTables } from '../entity/resend-receipt';

const pending = new WeakMap();
const fail = message => { throw new BizError(message, 400); };
const validLimit = value => Number.isInteger(value) && value >= 1 && value <= 99999;
export function normalizeDomain(value) {
  if (typeof value !== 'string') fail('请输入有效域名 / Invalid domain');
  const name = value.trim().toLowerCase();
  if (name.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) fail('请输入域名，不含 @、协议或路径 / Invalid domain');
  return name;
}
const schema = [
  `CREATE TABLE IF NOT EXISTS sending_account (id TEXT PRIMARY KEY, name TEXT NOT NULL, api_key TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS mail_domain (name TEXT PRIMARY KEY, provider_id TEXT REFERENCES sending_account(id), mode TEXT NOT NULL DEFAULT 'auto', receive_enabled INTEGER NOT NULL DEFAULT 1, is_default INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS domain_send_quota (scope TEXT PRIMARY KEY, daily_limit INTEGER NOT NULL DEFAULT 100, usage_day TEXT NOT NULL DEFAULT '', sent INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TRIGGER IF NOT EXISTS domain_quota_guard BEFORE UPDATE OF reserved ON domain_send_quota
   WHEN NEW.reserved > CASE WHEN OLD.usage_day = NEW.usage_day THEN OLD.reserved ELSE 0 END AND NEW.sent + NEW.reserved > NEW.daily_limit
   BEGIN SELECT RAISE(ABORT, 'domain_send_limit'); END`,
];
async function initialize(env) {
  if (!pending.has(env.db)) pending.set(env.db, (async () => {
    const raw = typeof env.domain === 'string' ? JSON.parse(env.domain) : env.domain || [];
    const setting = await env.kv.get(KvConst.SETTING, { type: 'json' });
    const tokens = typeof setting?.resendTokens === 'string' ? JSON.parse(setting.resendTokens) : setting?.resendTokens || {};
    const statements = schema.map(sql => env.db.prepare(sql));
    const tokenIds = new Map();
    for (const [i, name] of raw.entries()) {
      const domain = normalizeDomain(name);
      let id = null;
      if (tokens[domain]) {
        id = tokenIds.get(tokens[domain]);
        if (!id) {
          // Stable IDs make concurrent legacy upgrades idempotent without exposing the key.
          const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(tokens[domain]));
          id = 'legacy-' + Array.from(new Uint8Array(hash)).map(x => x.toString(16).padStart(2, '0')).join('');
          tokenIds.set(tokens[domain], id);
          statements.push(env.db.prepare('INSERT OR IGNORE INTO sending_account VALUES (?, ?, ?)').bind(id, domain + ' Resend', tokens[domain]));
          statements.push(env.db.prepare('INSERT OR IGNORE INTO domain_send_quota(scope) VALUES (?)').bind('provider:' + id));
        }
      }
      statements.push(env.db.prepare('INSERT OR IGNORE INTO mail_domain(name, provider_id, is_default) VALUES (?, ?, ?)').bind(domain, id, i === 0 ? 1 : 0));
      statements.push(env.db.prepare('INSERT OR IGNORE INTO domain_send_quota(scope) VALUES (?)').bind('domain:' + domain));
    }
    await env.db.batch(statements);
  })().finally(() => pending.delete(env.db)));
  return pending.get(env.db);
}
async function query(env, work) {
  try { return await work(); } catch (e) {
    if (!e.message?.includes('no such table: mail_domain')) throw e;
    await initialize(env);
    return work();
  }
}
const domainService = {
  async domains(env) {
    return query(env, async () => (await env.db.prepare('SELECT * FROM mail_domain ORDER BY is_default DESC, name').all()).results);
  },
  async has(env, name) { return (await this.domains(env)).some(d => d.name === name.toLowerCase()); },
  async list(env) {
    const domains = await this.domains(env);
    await ensureReceiptTables(env.db);
    const providers = (await env.db.prepare('SELECT id, name, EXISTS (SELECT 1 FROM resend_webhook_key k WHERE k.account = p.id) AS webhookConfigured FROM sending_account p ORDER BY name').all()).results;
    const openDomains = new Set((await env.db.prepare('SELECT domain FROM resend_open_domain').all()).results.map(d => d.domain));
    const quotas = (await env.db.prepare(`SELECT scope, daily_limit AS dailyLimit, CASE WHEN usage_day = DATE('now') THEN sent ELSE 0 END AS sent, CASE WHEN usage_day = DATE('now') THEN reserved ELSE 0 END AS reserved FROM domain_send_quota`).all()).results;
    const quota = scope => quotas.find(q => q.scope === scope) || { dailyLimit: 100, sent: 0, reserved: 0 };
    return { domains: domains.map(d => ({ ...d, trackOpens: openDomains.has(d.name), ...quota('domain:' + d.name) })), providers: providers.map(p => ({ ...p, configured: true, ...quota('provider:' + p.id) })), hasCloudflare: !!env.email };
  },
  async saveProvider(env, data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail('发信账号配置无效 / Invalid sending account');
    await this.domains(env);
    const previous = data.id ? await env.db.prepare('SELECT * FROM sending_account WHERE id = ?').bind(data.id).first() : null;
    if (data.id && !previous) fail('发信账号不存在 / Account not found');
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 80 || !validLimit(data.dailyLimit)) fail('账号名称或额度无效 / Invalid name or quota');
    const key = data.apiKey === undefined || data.apiKey === '' ? previous?.api_key : data.apiKey;
    if (typeof key !== 'string' || !/^re_[A-Za-z0-9_-]{8,200}$/.test(key)) fail('请输入有效的 Resend API Key');
    const duplicate = await env.db.prepare('SELECT id FROM sending_account WHERE api_key = ? AND id != ?').bind(key, previous?.id || '').first();
    if (duplicate) fail('该密钥已配置，请选择已有发信账号 / Key already configured');
    const id = previous?.id || crypto.randomUUID();
    const webhook = [];
    if (data.webhookSecret !== undefined) {
      const value = data.webhookSecret;
      if (typeof value !== 'string' || (value && !/^whsec_[A-Za-z0-9+/]{20,200}={0,2}$/.test(value))) fail('Webhook 签名密钥无效 / Invalid webhook signing secret');
      await ensureReceiptTables(env.db);
      webhook.push(value ? env.db.prepare('INSERT OR REPLACE INTO resend_webhook_key(account,secret) VALUES (?,?)').bind(id,value)
        : env.db.prepare('DELETE FROM resend_webhook_key WHERE account=?').bind(id));
    }
    await env.db.batch([
      env.db.prepare('INSERT INTO sending_account VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, api_key=excluded.api_key').bind(id, data.name.trim(), key),
      env.db.prepare('INSERT INTO domain_send_quota(scope,daily_limit) VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET daily_limit=excluded.daily_limit').bind('provider:' + id, data.dailyLimit),
      ...webhook,
    ]);
    return { id };
  },
  async saveDomain(env, data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail('域名配置无效 / Invalid domain configuration');
    await this.domains(env);
    const name = normalizeDomain(data.name);
    if (!['auto', 'resend', 'cloudflare', 'off'].includes(data.mode) || typeof data.receiveEnabled !== 'boolean' || typeof data.isDefault !== 'boolean' || !validLimit(data.dailyLimit)) fail('域名配置无效 / Invalid domain configuration');
    const providerId = data.providerId || null;
    if (providerId && !await env.db.prepare('SELECT id FROM sending_account WHERE id=?').bind(providerId).first()) fail('发信账号不存在 / Account not found');
    if (data.mode === 'resend' && !providerId) fail('请选择 Resend 发信账号 / Select a sending account');
    if (data.mode === 'cloudflare' && !env.email) fail('Worker 尚未配置 Cloudflare 发信绑定');
    const statements = [];
    if (data.trackOpens !== undefined) {
      if (typeof data.trackOpens !== 'boolean') fail('打开事件设置无效 / Invalid open tracking option');
      await ensureReceiptTables(env.db);
      statements.push(data.trackOpens ? env.db.prepare('INSERT OR IGNORE INTO resend_open_domain VALUES (?)').bind(name)
        : env.db.prepare('DELETE FROM resend_open_domain WHERE domain=?').bind(name));
    }
    if (data.isDefault) statements.push(env.db.prepare('UPDATE mail_domain SET is_default=0'));
    statements.push(env.db.prepare(`INSERT INTO mail_domain(name, provider_id, mode, receive_enabled, is_default) VALUES (?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET provider_id=excluded.provider_id, mode=excluded.mode, receive_enabled=excluded.receive_enabled, is_default=CASE WHEN excluded.is_default=1 THEN 1 ELSE mail_domain.is_default END`).bind(name, providerId, data.mode, +data.receiveEnabled, +data.isDefault));
    statements.push(env.db.prepare('INSERT INTO domain_send_quota(scope,daily_limit) VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET daily_limit=excluded.daily_limit').bind('domain:' + name, data.dailyLimit));
    await env.db.batch(statements);
  },
  async sender(env, name, legacyToken) {
    const domain = (await this.domains(env)).find(d => d.name === name);
    if (!domain || domain.mode === 'off') throw new BizError('该域名已暂停发信 / Sending disabled for this domain', 403);
    const useCloudflareEmail = domain.mode === 'cloudflare' || domain.mode === 'auto' && !!env.email;
    const provider = domain.provider_id ? await env.db.prepare('SELECT * FROM sending_account WHERE id=?').bind(domain.provider_id).first() : null;
    return { useCloudflareEmail, resendToken: provider?.api_key || (domain.mode === 'auto' ? legacyToken : null), providerId: useCloudflareEmail ? null : provider?.id, domain: name };
  },
  async reserve(env, sender, count, external) {
    const scopes = ['domain:' + sender.domain];
    if (external && sender.providerId) scopes.push('provider:' + sender.providerId);
    const day = new Date().toISOString().slice(0, 10);
    try {
      await env.db.batch(scopes.map(scope => env.db.prepare(`UPDATE domain_send_quota SET reserved=(CASE WHEN usage_day=? THEN reserved ELSE 0 END)+?, sent=CASE WHEN usage_day=? THEN sent ELSE 0 END, usage_day=? WHERE scope=?`).bind(day, count, day, day, scope)));
    } catch (e) {
      if (e.message?.includes('domain_send_limit')) throw new BizError('域名或发信账号的今日额度不足 / Domain or sending account daily quota exceeded', 403);
      throw e;
    }
    return { day, scopes, count };
  },
  async settle(env, reservation, accepted) {
    await env.db.batch(reservation.scopes.map(scope => env.db.prepare('UPDATE domain_send_quota SET reserved=reserved-?, sent=sent+? WHERE scope=? AND usage_day=?').bind(reservation.count, accepted, scope, reservation.day)));
  },
};
export default domainService;
