import { createExecutionContext, env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import worker from '../src/index';
import { ensureMailboxMessageState } from '../src/entity/mailbox-message-state';

const sender = 'admin@notify.test';
const credentials = { email: sender, password: 'LocalReceiptTest24' };
const bytes = new TextEncoder().encode('local-only-webhook-test-signing-key');
const secret = 'whsec_' + btoa(String.fromCharCode(...bytes));
let token, mailboxId, provider, providerMessage;
const request = (path, options) => worker.fetch(new Request('https://local.test/api/' + path, options), env, createExecutionContext());
async function api(path, method = 'GET', body, auth = token) {
	const response = await request(path, { method, headers: { authorization: auth || '', 'content-type': 'application/json' },
		body: body && JSON.stringify(body) });
	return response.json();
}
const config = trackOpens => api('setting/domains/save', 'PUT', { name:'notify.test', providerId:provider, mode:'resend',
	isDefault:true, receiveEnabled:true, dailyLimit:100, ...(trackOpens === undefined ? {} : { trackOpens }) });
async function send(to = ['recipient@example.test']) {
	fetchMock.get('https://api.resend.com').intercept({ path:'/emails', method:'POST' })
		.reply(200, JSON.stringify({ id:providerMessage }));
	const result = await api('email/send','POST',{ accountId:mailboxId, subject:'Status test', text:'Local fixture', content:'<p>Local fixture</p>', receiveEmail:to });
	expect(result.code, result.message).toBe(200);
	return result.data[0].emailId;
}
async function detail(id, auth = token) {
	return api('email/workspace/detail?folder=sent&accountId=' + mailboxId + '&emailId=' + id,'GET',undefined,auth);
}
async function delivery(type, time, options = {}) {
	const id = options.id || crypto.randomUUID();
	const timestamp = String(options.timestamp ?? Math.floor(Date.now()/1000));
	const body = JSON.stringify({ type, created_at:time, data:{ email_id:providerMessage, created_at:new Date().toISOString(),
		from:'Mail <' + sender + '>', to:['recipient@example.test'], ...options.data } });
	const key = await crypto.subtle.importKey('raw', options.bytes || bytes, { name:'HMAC',hash:'SHA-256' },false,['sign']);
	const sig = await crypto.subtle.sign('HMAC',key,new TextEncoder().encode([id,timestamp,body].join('.')));
	return (await request('webhooks' + (options.unscoped ? '' : '?account=' + (options.account || provider)), { method:'POST',body,
		headers:{ 'svix-id':id, 'svix-timestamp':timestamp, 'svix-signature':'v1,' + btoa(String.fromCharCode(...new Uint8Array(sig))) } })).status;
}
// The Worker caches this schema per binding. Include it in Vitest's base D1 snapshot.
beforeAll(() => ensureMailboxMessageState(env.db));
beforeEach(async () => {
	expect(await (await request('init/' + env.jwt_secret)).text()).toBe('success');
	await api('register','POST',credentials);
	token = (await api('login','POST',credentials)).data.token;
	mailboxId = await env.db.prepare('SELECT account_id FROM account WHERE email=?').bind(sender).first('account_id');
	provider = (await api('setting/sendingAccounts/save','PUT',{name:'Local Resend',apiKey:'re_local_test_key',webhookSecret:secret,dailyLimit:100})).data.id;
	providerMessage = crypto.randomUUID();
	fetchMock.activate(); fetchMock.disableNetConnect();
});
afterEach(() => fetchMock.deactivate());

it('keeps first verified delivery and open times across duplicate and out-of-order callbacks', async () => {
	expect((await config(true)).code).toBe(200);
	const id = await send(['recipient@example.test','second@example.test']);
	const at = n => new Date(Date.now() - 60000 + n * 1000).toISOString();
	const [early, delivered, opened, later] = [0,1,3,5].map(at);
	expect((await detail(id)).data.receipt).toMatchObject({ deliveredAt:null, openedAt:null });
	expect(await delivery('email.opened',later)).toBe(204);
	expect((await detail(id)).data).toMatchObject({ status:1, receipt:{ deliveredAt:null, openedAt:later } });
	expect(await delivery('email.delivered',delivered,{ unscoped:true })).toBe(204);
	for (let i=0;i<2;i++) expect(await delivery('email.opened',opened,{ id:'duplicate-message' })).toBe(204);
	expect(await delivery('email.delivery_delayed',early)).toBe(204);
	expect(await delivery('email.clicked',later)).toBe(204);
	expect((await detail(id)).data).toMatchObject({ status:2, receipt:{ deliveredAt:delivered, openedAt:opened } });
	expect(await delivery('email.bounced',later,{ data:{ bounce:{ message:'Mailbox unavailable' } } })).toBe(204);
	expect((await detail(id)).data).toMatchObject({status:3,receipt:{deliveredAt:delivered,openedAt:opened}});
});

it('rejects invalid signatures and stale timestamps and isolates sending accounts and mailbox owners', async () => {
	await config(true);
	const id = await send(), now = new Date().toISOString();
	expect(await delivery('email.opened',now,{timestamp:1})).toBe(401);
	expect(await delivery('email.delivered',now,{bytes:new Uint8Array(32)})).toBe(401);
	const second = (await api('setting/sendingAccounts/save','PUT',{name:'Second',apiKey:'re_other_test_key',webhookSecret:secret,dailyLimit:100})).data.id;
	expect(await delivery('email.opened',now,{account:second})).toBe(204);
	expect((await detail(id)).data.receipt.openedAt).toBeNull();
	const other = {...credentials,email:'other@notify.test'};
	await api('register','POST',other);
	const otherToken=(await api('login','POST',other)).data.token;
	expect((await detail(id,otherToken)).code).toBe(404);
	expect(JSON.stringify(await api('setting/domains'))).not.toContain(secret);
	expect((await request('webhooks',{method:'POST',body:'{}'})).status).toBe(401);
});

it('defaults opens off without losing delivery, honors opt-out and retries a callback racing the send', async () => {
	await config();
	const at = new Date().toISOString();
	expect(await delivery('email.delivered',at)).toBe(503);
	const id = await send();
	await config(true);
	expect(await delivery('email.delivered',at)).toBe(204);
	expect(await delivery('email.opened',at)).toBe(204);
	expect((await detail(id)).data.receipt).toEqual({ deliveredAt:at, openedAt:null, trackOpens:0 });
	providerMessage=crypto.randomUUID();
	const second=await send();
	await config(false);
	await delivery('email.opened',at);
	expect((await detail(second)).data.receipt.openedAt).toBeNull();
});

it('leaves historical times unknown until a signed event and does not backfill opens', async () => {
	await config(true);
	const id=await send(), at=new Date().toISOString();
	await env.db.prepare('DELETE FROM resend_receipt WHERE email_id=?').bind(id).run();
	expect((await detail(id)).data.receipt).toEqual({ deliveredAt:null, openedAt:null, trackOpens:null });
	await delivery('email.opened',at);
	await delivery('email.delivered',at);
	expect((await detail(id)).data.receipt).toMatchObject({deliveredAt:at,openedAt:null});
	await env.db.prepare('DELETE FROM email WHERE email_id=?').bind(id).run();
	expect(await env.db.prepare('SELECT count(*) AS n FROM resend_receipt').first('n')).toBe(0);
});
