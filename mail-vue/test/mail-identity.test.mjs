// Evaluate the existing pure view and composer logic with local stub stores. No DOM or network.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
function source(path, from, to) {
	const s = readFileSync(new URL('../src/' + path + '/index.vue', import.meta.url), 'utf8');
	const i = s.indexOf(from),
		j = s.indexOf(to, i + 1);
	assert.ok(i >= 0 && j > i, from);
	return s.slice(i, j);
}
const a = { accountId: 1, email: 'admin@notify.test', name: 'admin' };
const b = { accountId: 2, email: 'sales@notify.test', name: 'sales' };
function reply(current, original) {
	const context = {
		accountStore: { currentAccount: current, mailboxes: [a, b] },
		userStore: { user: { account: a, userId: 1 } },
		computed: (fn) => ({
			get value() {
				return fn();
			},
		}),
		form: {},
		backReply: {},
		show: { value: false },
		defValue: {},
		expanded: {},
		showCc: {},
		showBcc: {},
		settingStore: { settings: {} },
		editor: {
			value: {
				clearEditor() {},
				focus() {},
				getContent() {
					return '';
				},
			},
		},
		setTimeout: (fn) => fn(),
		nextTick: (fn) => fn(),
		t: (key) => key,
		toOssDomain: () => '',
		formatDetailDate: () => '',
		original,
	};
	const code =
		source('layout/write', 'const senderOptions =', 'function chooseSender') +
		source('layout/write', 'function resetForm()', 'function change(content') +
		source('layout/write', 'function openReply(email)', 'function openDraft(draft)');
	runInNewContext(code + '\nopenReply(original)', context);
	return context.form;
}
test('reply uses an owned mailbox outside the first page, never a foreign mailbox', () => {
	const mailbox = { accountId: 51, email: 'team@notify.test', name: 'team' };
	const original = { ...sample, accountId: mailbox.accountId, ownedMailbox: mailbox, userId: 1 };
	assert.equal(reply(a, original).sendEmail, mailbox.email);
	assert.equal(reply(a, { ...original, userId: 2 }).sendEmail, a.email);
});
const sample = {
	accountId: 2,
	type: 0,
	emailId: 123,
	subject: 'Demo',
	sendEmail: 'client@example.test',
	toEmail: b.email,
};
test('reply while viewing matching mailbox', () => {
	const result = reply(b, sample);
	assert.equal(result.receiveEmail[0], sample.sendEmail);
	assert.equal(result.sendEmail, b.email);
});
test('reply to sales from the aggregated admin inbox', () => {
	const result = reply(a, sample);
	assert.equal(result.receiveEmail[0], sample.sendEmail);
	assert.equal(result.sendEmail, b.email);
});
test('show actual envelope for a mailing-list or blind-copy delivery', () => {
	const email = {
		value: {
			type: 0,
			toEmail: 'delivery@notify.test',
			recipient: JSON.stringify([{ address: 'list@example.test' }]),
		},
	};
	const code =
		source('views/content', 'function addresses(value)', 'const multipleRecipients') +
		source('views/content', 'const recipientShort =', 'const headerDate =');
	const shown = runInNewContext(code + '\nrecipientShort.value', {
		email,
		computed: (fn) => ({ value: fn() }),
	});
	assert.ok(shown.includes(email.value.toEmail), 'Displayed: ' + shown);
});

test('reply to a sent message uses the original mailbox and recipient', () => {
	const result = reply(a, { ...sample, type: 1, sendEmail: b.email, toEmail: 'client@example.test' });
	assert.equal(result.receiveEmail[0], 'client@example.test');
	assert.equal(result.sendEmail, b.email);
});
test('a catch-all address is not invented as a sender', () => {
	const result = reply(b, { ...sample, accountId: 1, toEmail: 'unknown@notify.test' });
	assert.equal(result.sendEmail, a.email);
});
