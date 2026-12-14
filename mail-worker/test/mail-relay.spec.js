import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import main from '../src/index.js';
import relay from '../src/relay/worker.js';
import { digest, relayPath, signedRequest } from '../src/relay/protocol.js';

const origin = 'https://main.example.test';
const relayId = 'secondary-account';
const secret = 'ab'.repeat(32);
const from = 'sender@inbound.test';
const to = 'team+label@second.test';
const password = 'FakeRelayTestPassword';
const source = {
	MAIL_RELAY_ORIGIN: origin, MAIL_RELAY_ID: relayId, MAIL_RELAY_SECRET: secret,
	relay_outbox: env.relay_outbox,
};
const target = {
	...env, r2: env.relay_test_storage,
	MAIL_RELAY_CLIENTS: JSON.stringify({ [relayId]: { secret, domains: ['second.test'] } }),
};

async function mainFetch(request, bindings = target) {
	const ctx = createExecutionContext();
	const response = await main.fetch(request, bindings, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

async function api(path, token, body, method = 'PUT') {
	const headers = { 'accept-language': 'en', 'content-type': 'application/json' };
	if (token) headers.authorization = token;
	const request = new Request(`${origin}/api/${path}`, { method, headers, body: JSON.stringify(body) });
	return (await mainFetch(request)).json();
}

let token;
beforeEach(async () => {
	const init = await mainFetch(new Request(`${origin}/api/init/${env.jwt_secret}`));
	expect(await init.text()).toBe('success');
	const credentials = { email: 'admin@notify.test', password };
	expect((await api('register', null, credentials, 'POST')).code).toBe(200);
	token = (await api('login', null, credentials, 'POST')).data.token;
	expect((await api('setting/domains/save', token, {
		name: 'second.test', mode: 'off', isDefault: false, receiveEnabled: true, dailyLimit: 100,
	})).code).toBe(200);
	expect((await api('account/add', token, { email: 'team@second.test' }, 'POST')).code).toBe(200);
});
afterEach(() => vi.unstubAllGlobals());

function mime() {
	return new TextEncoder().encode([
		`From: Sender <${from}>`, 'To: Visible recipient <elsewhere@example.test>',
		'Subject: Cross-account relay', 'Message-ID: <relay@example.test>',
		'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="test-boundary"', '',
		'--test-boundary', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '',
		'跨账号测试正文 ✅', '--test-boundary', 'Content-Type: application/octet-stream; name="payload.bin"',
		'Content-Disposition: attachment; filename="payload.bin"', 'Content-Transfer-Encoding: base64', '',
		'AP8QgA==', '--test-boundary--', '',
	].join('\r\n'));
}

async function signed(bytes, options = {}, key = secret) {
	return signedRequest(origin, {
		relayId, deliveryId: crypto.randomUUID(), from, to,
		time: Math.floor(Date.now() / 1000), size: bytes.length, hash: await digest(bytes), ...options,
	}, bytes, key);
}

it('authenticates envelope and content, rejects stale signatures and denies domains outside the relay grant', async () => {
	const bytes = mime();
	const valid = await signed(bytes);
	expect((await mainFetch(valid.clone(), env)).status).toBe(404);
	expect((await mainFetch(new Request(origin + relayPath))).status).toBe(405);
	expect((await mainFetch(await signed(bytes, {}, 'cd'.repeat(32)))).status).toBe(401);
	expect((await mainFetch(await signed(bytes, { time: 1 }))).status).toBe(401);
	expect((await mainFetch(await signed(bytes, { to: 'admin@notify.test' }))).status).toBe(403);
	const forged = new Request(valid.clone(), { headers: valid.headers });
	forged.headers.set('x-mail-relay-envelope', encodeURIComponent(JSON.stringify([from, 'elsewhere@second.test'])));
	expect((await mainFetch(forged)).status).toBe(401);
	const modified = bytes.slice();
	modified[0] ^= 1;
	expect((await mainFetch(new Request(valid.url, { method: 'POST', headers: valid.headers, body: modified }))).status).toBe(400);
	expect((await mainFetch(new Request(valid.url, { method: 'POST', headers: valid.headers, body: modified.slice(1) }))).status).toBe(400);
	expect(await env.db.prepare('SELECT COUNT(*) AS n FROM email').first('n')).toBe(0);
});

it('stores the SMTP recipient and attachment once, and sends one notification per bot on concurrent retries', async () => {
	expect((await api('setting/set', token, { ruleType: 1, ruleEmail: to })).code).toBe(200);
	for (const [channel, url] of [
		['feishu', 'https://open.feishu.cn/open-apis/bot/v2/hook/local-relay-test'],
		['wecom', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=local-relay-test'],
	]) {
		expect((await api('setting/chatBots/save/' + channel, token, { url, enabled: true })).code).toBe(200);
	}
	const calls = [];
	vi.stubGlobal('fetch', async (url, init) => {
		const host = new URL(url).hostname;
		expect(['open.feishu.cn', 'qyapi.weixin.qq.com']).toContain(host);
		calls.push({ host, payload: JSON.parse(init.body) });
		return Response.json(host === 'open.feishu.cn' ? { code: 0 } : { errcode: 0 });
	});
	const req = await signed(mime());
	const responses = await Promise.all([mainFetch(req.clone()), mainFetch(req.clone())]);
	expect(responses.map(r => r.status)).toEqual([204, 204]);
	expect((await mainFetch(req.clone())).status).toBe(204);
	const replayId = req.headers.get('x-mail-relay-delivery');
	expect((await mainFetch(await signed(mime(), { deliveryId: replayId, from: 'other@inbound.test' }))).status).toBe(409);
	const rows = (await env.db.prepare('SELECT email_id, to_email, text, account_id FROM email').all()).results;
	expect(rows).toHaveLength(1);
	const [mail] = rows;
	expect(mail).toMatchObject({ to_email: to, text: expect.stringContaining('跨账号测试正文 ✅') });
	expect(await env.db.prepare('SELECT email FROM account WHERE account_id=?').bind(mail.account_id).first('email')).toBe('team@second.test');
	const attachment = await env.db.prepare('SELECT key, email_id, filename FROM attachments').first();
	expect(attachment).toMatchObject({ email_id: mail.email_id, filename: 'payload.bin' });
	expect(Array.from(new Uint8Array(await (await target.r2.get(attachment.key)).arrayBuffer()))).toEqual([0, 255, 16, 128]);
	expect(calls.map(call => call.host).sort()).toEqual(['open.feishu.cn', 'qyapi.weixin.qq.com']);
	for (const { payload } of calls) {
		const text = payload.content?.text || payload.text.content;
		expect(text).toContain(to);
		expect(text).toContain('跨账号测试正文 ✅');
	}
});

it('retains the original in R2 through an outage and a lost receipt, then clears it after a successful retry', async () => {
	const ids = [];
	let attempt = 0;
	vi.stubGlobal('fetch', async request => {
		expect(request.url).toBe(origin + relayPath);
		ids.push(request.headers.get('x-mail-relay-delivery'));
		attempt++;
		if (attempt === 1) return new Response(null, { status: 503 });
		const response = await mainFetch(request);
		expect(response.status).toBe(204);
		if (attempt === 2) throw new TypeError('Simulated lost response');
		return response;
	});
	const bytes = mime();
	const ctx = createExecutionContext();
	await relay.email({ from, to, raw: new Response(bytes).body, rawSize: bytes.length, setReject: vi.fn() }, source, ctx);
	await waitOnExecutionContext(ctx);
	const pending = () => source.relay_outbox.list({ prefix: 'pending/' });
	const [object] = (await pending()).objects;
	expect(Array.from(new Uint8Array(await (await source.relay_outbox.get(object.key)).arrayBuffer()))).toEqual(Array.from(bytes));
	await relay.scheduled({}, source);
	expect((await pending()).objects).toHaveLength(1);
	expect(await env.db.prepare('SELECT COUNT(*) AS n FROM email').first('n')).toBe(1);
	await relay.scheduled({}, source);
	expect((await pending()).objects).toHaveLength(0);
	expect(ids).toHaveLength(3);
	expect(new Set(ids).size).toBe(1);
	expect(await env.db.prepare('SELECT COUNT(*) AS n FROM email').first('n')).toBe(1);
});

it('rolls back a partial write and retries, then honors a disabled receiving domain', async () => {
	await env.db.prepare(`CREATE TRIGGER simulated_attachment_failure BEFORE INSERT ON attachments
		BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END`).run();
	const request = await signed(mime());
	expect((await mainFetch(request.clone())).status).toBe(503);
	expect(await env.db.prepare('SELECT COUNT(*) AS n FROM email').first('n')).toBe(0);
	expect(await env.db.prepare('SELECT COUNT(*) AS n FROM inbound_relay_delivery').first('n')).toBe(0);
	await env.db.prepare('DROP TRIGGER simulated_attachment_failure').run();
	expect((await mainFetch(request.clone())).status).toBe(204);
	expect((await api('setting/domains/save', token, {
		name: 'second.test', mode: 'off', isDefault: false, receiveEnabled: false, dailyLimit: 100,
	})).code).toBe(200);
	const blocked = await mainFetch(await signed(mime()));
	expect(blocked.status).toBe(422);
	expect(blocked.headers.get('x-mail-relay-result')).toBe('rejected');
	expect(await env.db.prepare('SELECT COUNT(*) AS n FROM email').first('n')).toBe(1);
});
