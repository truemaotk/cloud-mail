import { createExecutionContext, env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import worker from '../src/index.js';

it('counts unread received mail across owned mailboxes and updates the count in both directions', async () => {
	let token;
	const request = (path, method = 'GET', body) => worker.fetch(new Request(`http://notify.test/api/${path}`, {
		method,
		headers: { 'content-type': 'application/json', ...(token ? { authorization: token } : {}) },
		body: body && JSON.stringify(body),
	}), env, createExecutionContext());
	const json = async (...args) => (await request(...args)).json();
	const credentials = { email: 'admin@notify.test', password: 'LocalUnreadTestPassword' };
	await request(`init/${env.jwt_secret}`);
	expect((await json('register', 'POST', credentials)).code).toBe(200);
	token = (await json('login', 'POST', credentials)).data.token;
	const { userId, account: { accountId } } = (await json('my/loginUserInfo')).data;
	const { account_id: extraId } = await env.db.prepare(
		"INSERT INTO account (email, user_id) VALUES ('extra@second.test', ?) RETURNING account_id"
	).bind(userId).first();
	const otherUserId = userId + 100;
	const { account_id: foreignId } = await env.db.prepare(
		"INSERT INTO account (email, user_id) VALUES ('other@notify.test', ?) RETURNING account_id"
	).bind(otherUserId).first();
	const insert = env.db.prepare(`INSERT INTO email (account_id, user_id, type, unread, is_del)
		VALUES (?, ?, ?, ?, ?) RETURNING email_id`);
	const seeded = await env.db.batch([
		insert.bind(accountId, userId, 0, 0, 0),
		insert.bind(extraId, userId, 0, 0, 0),
		insert.bind(extraId, userId, 0, 0, 0),
		insert.bind(extraId, userId, 0, 0, 0),
		insert.bind(foreignId, otherUserId, 0, 0, 0),
		insert.bind(extraId, userId, 0, 0, 1),
		insert.bind(extraId, userId, 1, 0, 0),
	]);
	const [inboxId, archivedId, snoozedId, spamId, foreignMailId, , sentId] = seeded.map(row => row.results[0].email_id);
	const move = (id, action, until) => json('email/workspace/move', 'PUT', { emailIds: [id], action, until });
	expect((await move(archivedId, 'archived')).code).toBe(200);
	expect((await move(snoozedId, 'snoozed', Date.now() + 3600_000)).code).toBe(200);
	expect((await move(spamId, 'spam')).code).toBe(200);
	const allMail = 'email/workspace/list?folder=all-mail';
	const firstPage = await json(`${allMail}&size=2`);
	expect(firstPage.data).toMatchObject({ total: 4, list: [
		{ emailId: sentId, mailboxAddress: 'extra@second.test' },
		{ emailId: snoozedId, mailboxAddress: 'extra@second.test' },
	] });
	const secondPage = await json(`${allMail}&size=2&offset=2&accountId=${extraId}`);
	expect(secondPage.data).toMatchObject({ total: 4, list: [
		{ emailId: archivedId, mailboxAddress: 'extra@second.test' },
		{ emailId: inboxId, mailboxAddress: 'admin@notify.test' },
	] });
	const allMailDetail = emailId => json(`email/workspace/detail?folder=all-mail&emailId=${emailId}`);
	expect((await allMailDetail(archivedId)).data).toMatchObject({ emailId: archivedId, personalFolder: 'archived' });
	expect((await allMailDetail(sentId)).data).toMatchObject({ emailId: sentId, personalFolder: 'sent' });
	expect((await allMailDetail(foreignMailId)).code).toBe(404);
	const counts = async () => (await json('email/unreadCounts')).data.sort((a, b) => a.accountId - b.accountId);
	const archived = { accountId: extraId, unread: 0, allUnread: 2 };
	expect(await counts()).toEqual([{ accountId, unread: 1, allUnread: 1 }, archived]);

	const mark = unread => json('email/read', 'PUT', { emailIds: [inboxId, foreignMailId], unread });
	expect((await mark(false)).code).toBe(200);
	expect(await counts()).toEqual([archived]);
	const { list } = (await json('allEmail/list?full=0')).data;
	expect(list.find(row => row.emailId === inboxId)).toMatchObject({ userId, unread: 1 });
	expect(list.find(row => row.emailId === foreignMailId)).toMatchObject({ userId: otherUserId, unread: 0 });
	expect((await mark(true)).code).toBe(200);
	expect(await counts()).toEqual([{ accountId, unread: 1, allUnread: 1 }, archived]);
	const arrivals = async () => (await json('email/unreadCounts?withLatest=1')).data;
	const before = await arrivals();
	const older = before.counts.find(row => row.accountId === accountId);
	expect(older).toMatchObject({ latestUnreadId: inboxId, latestInboxUnreadId: inboxId });
	expect((await mark(false)).code).toBe(200);
	expect((await mark(true)).code).toBe(200);
	expect((await arrivals()).latestId).toBe(before.latestId);
	const { email_id: newId } = await insert.bind(extraId, userId, 0, 0, 0).first();
	const after = await arrivals();
	expect(after.latestId).toBe(newId);
	expect(after.counts.find(row => row.accountId === extraId)).toMatchObject({
		unread: 1, allUnread: 3, latestUnreadId: newId, latestInboxUnreadId: newId,
	});
});
