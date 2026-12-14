import { env, createExecutionContext, waitOnExecutionContext, fetchMock } from 'cloudflare:test';
import { expect, it, afterEach, beforeEach, vi } from 'vitest';
import worker from '../src/index.js';
import email from '../src/service/email-service.js';
import storage from '../src/service/r2-service.js';
import domains from '../src/service/domain-service.js';

const bindings = { ...env, CATCH_ALL_TO_ADMIN: true };
let token, id, uid;
async function api(path, body, method = body ? 'PUT' : 'GET') {
	const ctx = createExecutionContext();
	const r = await worker.fetch(
		new Request('http://notify.test/api/' + path, {
			method,
			headers: {
				'content-type': 'application/json',
				'accept-language': 'en',
				...(token ? { authorization: token } : {}),
			},
			body: body && JSON.stringify(body),
		}),
		bindings,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	const res = await r.json();
	return res;
}
async function ok(...args) {
	const r = await api(...args);
	expect(r.code, r.message).toBe(200);
	return r.data;
}
const inbox = async (folder = 'inbox', q = '') =>
	ok('email/workspace/list?folder=' + folder + '&accountId=' + id + q);
const add = async (address) => (await ok('account/add', { email: address }, 'POST')).accountId;
async function deliver(address, body = 'Content-Type: text/plain\r\n\r\nSample', header = address) {
	const raw = new Response(
		'Message-ID: <' +
			crypto.randomUUID() +
			'@example.test>\r\nFrom: sender@example.test\r\nTo: ' +
			header +
			'\r\nSubject: test\r\nMIME-Version: 1.0\r\n' +
			body,
	).body;
	const ctx = createExecutionContext();
	let rejected = '';
	await worker.email(
		{ from: 'sender@example.test', to: address, raw, setReject: (r) => (rejected = r) },
		bindings,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	expect(rejected).toBe('');
}
const send = (addresses) =>
	api(
		'email/send',
		{ accountId: id, receiveEmail: addresses, text: 'Hello', subject: 'Subject', content: '<p>Hello</p>' },
		'POST',
	);
beforeEach(async () => {
	// Miniflare resets the database between tests. Scope per-binding schema caches the same way.
	bindings.db = new Proxy(env.db, {
		get(target, k) {
			const v = target[k];
			return typeof v === 'function' ? v.bind(target) : v;
		},
	});
	token = undefined;
	fetchMock.activate();
	fetchMock.disableNetConnect();
	const credentials = { email: 'admin@notify.test', password: 'ExampleTestOnly72' };
	expect(
		await (
			await worker.fetch(
				new Request('http://test/api/init/' + env.jwt_secret),
				bindings,
				createExecutionContext(),
			)
		).text(),
	).toBe('success');
	await ok('register', credentials, 'POST');
	token = (await ok('login', credentials, 'POST')).token;
	const me = await ok('my/loginUserInfo');
	id = me.account.accountId;
	uid = me.userId;
	await ok('setting/set', {
		noRecipient: 0,
		send: 0,
		receive: 0,
		syncDelete: 1,
		register: 1,
		addEmail: 0,
		manyEmail: 0,
	});
	await ok('account/setAllReceive', { accountId: id });
});
afterEach(() => {
	vi.restoreAllMocks();
	fetchMock.deactivate();
});
it('aggregated detail supplies the original mailbox even for a plus address', async () => {
	const box = await add('sales@notify.test');
	await deliver('sales+promo@notify.test');
	const [row] = (await inbox()).list;
	const detail = await ok(`email/workspace/detail?folder=inbox&accountId=${id}&emailId=${row.emailId}`);
	expect(detail.ownedMailbox).toMatchObject({ accountId: box, email: 'sales@notify.test' });
	expect(detail.userId).toBe(uid);
	expect(detail.toEmail).toBe('sales+promo@notify.test');
});
it('batch deletion never expands underscores into wildcards', async () => {
	await deliver('sales_uk@notify.test');
	await deliver('sales-uk@notify.test');
	await email.batchDelete({ env: bindings }, { type: 'left', toEmail: 'sales_uk' });
	expect((await inbox()).list.map((row) => row.toEmail)).toEqual(['sales-uk@notify.test']);
});
it('active and unknown prefixes in aggregate mailbox', async () => {
	await add('sales@notify.test');
	for (const a of ['sales@notify.test', 'sales+tag@notify.test', 'other@notify.test']) await deliver(a);
	expect((await inbox()).total).toBe(3);
	expect((await inbox('all-mail')).total).toBe(3);
});
it('soft-deleted prefix still visible to catch-all owner', async () => {
	const alias = 'former@notify.test',
		box = await add(alias);
	await ok('account/delete?accountId=' + box, undefined, 'DELETE');
	await deliver(alias);
	await deliver('former+tag@notify.test');
	const rows = (
		await env.db
			.prepare('SELECT a.is_del,e.status,e.to_email FROM email e JOIN account a ON a.account_id=e.account_id')
			.all()
	).results;
	const counts = [
		(await inbox()).total,
		(await inbox('all-mail')).total,
		(await ok('email/unreadCounts')).length,
	];
	expect(counts).toEqual([2, 2, 1]);
	expect(rows.every((row) => row.is_del === 0 && row.status === 0)).toBe(true);
});
it('hourly recovery restores a pending message into inbox', async () => {
	await env.db
		.prepare(
			"INSERT INTO email(account_id,user_id,type,status,is_del,create_time) VALUES(?,?,0,6,1,datetime('now','-2 hours'))",
		)
		.bind(id, uid)
		.run();
	await email.completeReceiveAll({ env: bindings });
	const row = await env.db.prepare('SELECT status,is_del FROM email').first();
	const counts = [(await inbox()).total, (await inbox('trash')).total];
	expect(counts).toEqual([1, 0]);
	expect(row).toEqual({ status: 0, is_del: 0 });
});
it('mixed case recipient domain is local', async () => {
	const lower = await send(['help@notify.test']),
		upper = await send(['help@NOTIFY.TEST']);
	expect([lower.code, upper.code]).toEqual([200, 200]);
	expect((await inbox()).total).toBe(2);
});
it('search for the second recipient of a sent message', async () => {
	const first = 'one@notify.test',
		second = 'two@notify.test';
	expect((await send([first, second])).code).toBe(200);
	const hits = await Promise.all(
		[first, second].map(
			async (a) => (await inbox('sent', '&searchType=recipientAddress&text=' + encodeURIComponent(a))).total,
		),
	);
	expect(hits).toEqual([1, 1]);
});
it('attachment store failure is not silently reported as successful', async () => {
	const spy = vi.spyOn(storage, 'putObj').mockRejectedValue(new Error('Simulated unavailability'));
	const mime =
		'Content-Type: multipart/mixed; boundary=abc\r\n\r\n--abc\r\nContent-Type: text/plain\r\n\r\nText\r\n--abc\r\nContent-Type: text/plain; name=a.txt\r\nContent-Disposition: attachment; filename=a.txt\r\nContent-Transfer-Encoding: base64\r\n\r\nYWJj\r\n--abc--\r\n';
	await deliver('store@notify.test', mime);
	expect(spy).toHaveBeenCalled();
	const row = await env.db
		.prepare('SELECT status,is_del,message,(SELECT COUNT(*) FROM attachments) AS attachments FROM email')
		.first();

	expect(row.attachments).toBe(0);
	expect(JSON.parse(row.message)).toMatchObject({ attachmentWarning: true, expected: 1 });
	expect((await inbox()).total).toBe(1);
	spy.mockRestore();
	await email.completeReceiveAll({ env: bindings });
	await email.completeReceiveAll({ env: bindings });
	const after = await env.db
		.prepare('SELECT message, (SELECT count(*) FROM attachments) AS attachments FROM email')
		.all();
	expect(after.results).toEqual([{ message: null, attachments: 1 }]);
	const { key } = await env.db.prepare('SELECT key FROM attachments').first();
	expect(await env.kv.get(key)).toBe('abc');
	expect((await env.kv.list({ prefix: 'mail-repair:' })).keys).toHaveLength(0);
});
it('search literal underscore', async () => {
	await deliver('sales_uk@notify.test');
	await deliver('sales-uk@notify.test');
	const result = await inbox('all-mail', '&searchType=recipientAddress&text=sales_uk');
	expect(result.total).toBe(1);
});
it('unmatched envelope address and display address may differ', async () => {
	await deliver('delivery@notify.test', undefined, 'list@example.test');
	const row = (await inbox('all-mail')).list[0];
	expect(row.toEmail).toBe('delivery@notify.test');
});
it('current sync-delete mode returns deleted addresses to catch-all', async () => {
	await ok('setting/set', { syncDelete: 0 });
	const alias = 'former@notify.test',
		box = await add(alias);
	await ok('account/delete?accountId=' + box, undefined, 'DELETE');
	await deliver(alias);
	await deliver('former+tag@notify.test');
	expect((await inbox()).total).toBe(2);
});
it('provider acceptance survives a failure to archive an attachment', async () => {
	const provider = await ok('setting/sendingAccounts/save', {
		name: 'Lab',
		apiKey: 're_local_only_1234',
		dailyLimit: 100,
	});
	await domains.saveDomain(bindings, {
		name: 'notify.test',
		mode: 'resend',
		providerId: provider.id,
		dailyLimit: 100,
		receiveEnabled: true,
		isDefault: true,
	});
	const submitted = vi
		.spyOn(email, 'sendByResend')
		.mockImplementation(async () => ({ data: { id: crypto.randomUUID() } }));
	vi.spyOn(storage, 'putObj').mockRejectedValueOnce(new Error('Simulated archive failure'));
	const requestId = crypto.randomUUID();
	const submit = () =>
		api(
			'email/send',
			{
				accountId: id,
				requestId,
				receiveEmail: ['client@example.test'],
				subject: 'sample',
				content: '<p>sample</p>',
				text: 'sample',
				attachments: [{ filename: 'a.txt', content: 'YWJj', type: 'text/plain' }],
			},
			'POST',
		);
	const r = await submit();
	expect(submitted).toHaveBeenCalledTimes(1);
	expect(r.code).toBe(200);
	expect(r.data[0].archiveWarning).toBeFalsy();
	const again = await submit();
	expect(again.code).toBe(200);
	expect(again.data[0].emailId).toBe(r.data[0].emailId);
	const row = await env.db
		.prepare('SELECT COUNT(*) AS copies, (SELECT sent FROM daily_send_quota) AS quota FROM email WHERE type=1')
		.first();
	expect(row).toEqual({ copies: 1, quota: 1 });
	expect(submitted).toHaveBeenCalledTimes(1);
});
it('a bounced internal message reports its final status', async () => {
	await ok('setting/set', { noRecipient: 1 });
	const r = await send(['unassigned@notify.test']);
	const saved = await env.db.prepare('SELECT status FROM email WHERE type=1').first();
	expect(saved.status).toBe(3);
	expect(r.data?.[0]?.status).toBe(saved.status);
	expect(JSON.parse(r.data[0].message).failedRecipients).toEqual(['unassigned@notify.test']);
});
it('site receive switch is honored for internal delivery', async () => {
	await ok('setting/set', { receive: 1 });
	const r = await send(['admin@notify.test']);
	const row = await env.db.prepare('SELECT COUNT(*) AS received FROM email WHERE type=0 AND status=0').first();
	expect(r.code).toBe(403);
	expect(row.received).toBe(0);
});

it('does not restore fresh writes, trash, or unrelated outgoing messages', async () => {
	for (const [type, status, age] of [
		[0, 6, '-1 minute'],
		[0, 0, '-1 day'],
		[1, 6, '-1 day'],
	]) {
		await env.db
			.prepare(
				"INSERT INTO email(account_id,user_id,type,status,is_del,create_time) VALUES(?,?,?,?,1,datetime('now',?))",
			)
			.bind(id, uid, type, status, age)
			.run();
	}
	await email.completeReceiveAll({ env: bindings });
	expect((await env.db.prepare('SELECT status, is_del FROM email ORDER BY email_id').all()).results).toEqual([
		{ status: 6, is_del: 1 },
		{ status: 0, is_del: 1 },
		{ status: 6, is_del: 1 },
	]);
});
it('resolves removed aliases for internal mail without taking another owner’s address', async () => {
	const box = await add('old@notify.test');
	await ok('account/delete?accountId=' + box, undefined, 'DELETE');
	expect((await send(['old@notify.test', 'old+tag@notify.test'])).data[0].status).toBe(2);
	expect((await inbox()).total).toBe(2);
	await env.db.prepare("UPDATE account SET user_id=12345 WHERE email='old@notify.test'").run();
	expect((await send(['old@notify.test'])).data[0].status).toBe(3);
	expect((await inbox()).total).toBe(2);
});
it('escapes percent and escape characters even for a malformed To header', async () => {
	await deliver('info@notify.test');
	await deliver('staff@notify.test');
	await env.db
		.prepare(
			"UPDATE email SET recipient='malformed', subject=CASE WHEN to_email='info@notify.test' THEN '50%!_off' ELSE '50abc!xoff' END",
		)
		.run();
	expect((await inbox('all-mail', '&searchType=subject&text=50%25!_')).total).toBe(1);
	expect((await inbox('all-mail', '&searchType=recipientAddress&text=INFO')).total).toBe(1);
});
it('keeps failed addresses on the sender copy only when some recipients bounce', async () => {
	await ok('setting/set', { noRecipient: 1 });
	const r = await api(
		'email/send',
		{
			accountId: id,
			receiveEmail: ['admin@notify.test', 'none@notify.test'],
			bcc: ['hidden@notify.test'],
			text: 'Hello',
			subject: 'Subject',
			content: '<p>Hello</p>',
		},
		'POST',
	);
	expect(JSON.parse(r.data[0].message).failedRecipients).toEqual(['none@notify.test', 'hidden@notify.test']);
	const received = await env.db.prepare('SELECT bcc,message FROM email WHERE type=0').first();
	expect(received.bcc).toBe('[]');
	expect(received.message).toBeFalsy();
});
it('passes a stable key to the Resend SDK and replays a batch without resending it', async () => {
	const provider = await ok('setting/sendingAccounts/save', {
		name: 'Lab',
		apiKey: 're_local_only_1234',
		dailyLimit: 100,
	});
	await domains.saveDomain(bindings, {
		name: 'notify.test',
		mode: 'resend',
		providerId: provider.id,
		dailyLimit: 100,
		receiveEnabled: true,
		isDefault: true,
	});
	const receiveEmail = ['a@example.test', 'b@example.test'];
	fetchMock
		.get('https://api.resend.com')
		.intercept({
			method: 'POST',
			path: '/emails/batch',
			headers: { 'idempotency-key': /^[a-f0-9]{32}$/ },
		})
		.reply(200, { data: receiveEmail.map(() => ({ id: crypto.randomUUID() })) });
	const form = {
		requestId: crypto.randomUUID(),
		accountId: id,
		receiveEmail,
		subject: 'sample',
		text: 'hello',
		content: '<p>hello</p>',
		manyType: 'divide',
	};
	const sent = await ok('email/send', form, 'POST');
	const replay = await ok('email/send', form, 'POST');
	expect(replay.emails.map((item) => item.emailId)).toEqual(sent.emails.map((item) => item.emailId));
	expect(replay.failedRecipients).toEqual([]);
	expect(replay.emails.map((item) => item.toEmail)).toEqual(receiveEmail);
	expect((await env.db.prepare('SELECT sent FROM daily_send_quota').first()).sent).toBe(2);
});
it('does not turn a permanent archive failure into a second provider send', async () => {
	const provider = await ok('setting/sendingAccounts/save', {
		name: 'Lab',
		apiKey: 're_local_only_1234',
		dailyLimit: 100,
	});
	await domains.saveDomain(bindings, {
		name: 'notify.test',
		mode: 'resend',
		providerId: provider.id,
		dailyLimit: 100,
		receiveEnabled: true,
		isDefault: true,
	});
	const submitted = vi
		.spyOn(email, 'sendByResend')
		.mockImplementation(async () => ({ data: { id: crypto.randomUUID() } }));
	vi.spyOn(storage, 'putObj').mockRejectedValue(new Error('Unavailable'));
	const requestId = crypto.randomUUID();
	const submit = (operation, subject = 'sample') =>
		api(
			'email/send',
			{
				requestId: operation,
				accountId: id,
				receiveEmail: ['client@example.test'],
				subject,
				content: '<p>sample</p>',
				text: 'sample',
				attachments: [{ filename: 'a.txt', content: 'YWJj', type: 'text/plain' }],
			},
			'POST',
		);
	for (let i = 0; i < 2; i++) {
		const result = await submit(requestId);
		expect(result.code).toBe(200);
		expect(result.data[0].archiveWarning).toBe(true);
	}
	expect(submitted).toHaveBeenCalledTimes(1);
	expect((await env.db.prepare('SELECT COUNT(*) n FROM attachments').first()).n).toBe(0);
	expect(
		JSON.parse((await env.db.prepare('SELECT message FROM email').first()).message).attachmentWarning,
	).toBe(true);
	await submit(crypto.randomUUID());
	await submit(requestId, 'edited');
	expect(new Set(submitted.mock.calls.map(([, params]) => params.idempotencyKey)).size).toBe(3);
});
