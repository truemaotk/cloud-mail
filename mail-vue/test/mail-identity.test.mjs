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

function receiptView(receipt) {
	const code = source('views/content', 'const receiptEvents =', 'const recipientShort =');
	return runInNewContext(code + '\n;({ events: receiptEvents.value, hint: receiptEvents.value.length && receiptHint.value })', {
		email: { value: { receipt, createTime: '2026-12-14 10:59:58' } },
		computed: (fn) => ({ get value() { return fn(); } }),
		tzDayjs: (time) => ({ format: (fmt) => fmt === 'HH:mm:ss' ? time.slice(11) : time.slice(0, fmt.length) }),
	});
}
test('delivery alone does not imply a read or an open', () => {
	const { events, hint } = receiptView({ deliveredAt: '2026-12-14 11:00:03', trackOpens: 1 });
	assert.equal(events[0].label, 'receiptDelivered');
	assert.equal(events[0].short, '11:00:03');
	assert.equal(events[1].label, 'receiptNoOpen');
	assert.equal(events[1].time, undefined);
	assert.equal(hint, 'receiptNoOpenHint');
});
test('disabled tracking differs from pending events and messages without provider data', () => {
	const { events, hint } = receiptView({ trackOpens: 0 });
	assert.equal(events[0].icon, 'mail-delay');
	assert.equal(events[1].label, 'receiptTrackingOff');
	assert.equal(hint, 'receiptOffHint');
	assert.equal(receiptView({ trackOpens: null }).events.length, 0);
	assert.equal(receiptView(null).events.length, 0);
});
test('show the date for a later open, even if delivery has not been reported yet', () => {
	const openedAt = '2026-12-15 10:05:23';
	const { events, hint } = receiptView({ trackOpens: 1, openedAt });
	assert.equal(events[0].label, 'receiptNoDelivery');
	assert.equal(events[1].label, 'receiptOpened');
	assert.equal(events[1].short, openedAt);
	assert.equal(hint, 'receiptOpenHint');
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
