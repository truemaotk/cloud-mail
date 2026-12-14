import BizError from '../error/biz-error';
import fileUtils from '../utils/file-utils';

// Retries share a key only for the same user, composing operation and message.
// Hash the original form before inline images acquire generated Content-IDs.
export async function submissionKey(userId, form) {
	if (!form.requestId) return;
	if (!/^[a-f0-9-]{32,36}$/i.test(form.requestId)) throw new BizError('Invalid send request ID', 400);
	const encoder = new TextEncoder();
	const hash = value => fileUtils.getBuffHash(encoder.encode(value));
	const attachments = [];
	for (const file of form.attachments || []) {
		attachments.push([file.filename, file.type, await hash(file.content)]);
	}
	const { requestId, accountId, name, subject, text, content, receiveEmail, cc, bcc, manyType, sendType, emailId } = form;
	return hash(JSON.stringify([userId, requestId, accountId, name, subject, text, await hash(content),
		receiveEmail, cc, bcc, manyType, sendType, emailId, attachments]));
}

// Reserve before touching quotas. Only short-lived result IDs and flags are kept,
// never message bodies, credentials, recipients or binary data.
export async function submitOnce(db, key, params, separate, deliver) {
	if (!key) return deliver();
	await db.prepare(`CREATE TABLE IF NOT EXISTS resend_submission (
		id TEXT PRIMARY KEY, started INTEGER NOT NULL, result TEXT
	)`).run();
	await db.prepare("DELETE FROM resend_submission WHERE started < unixepoch()-86400").run();
	const lock = await db.prepare(`INSERT INTO resend_submission (id,started) VALUES (?,unixepoch())
		ON CONFLICT(id) DO UPDATE SET started=unixepoch()
		WHERE result IS NULL AND started < unixepoch()-600 RETURNING started`).bind(key).first();
	if (!lock) {
		const prior = await db.prepare('SELECT result FROM resend_submission WHERE id=?').bind(key).first();
		if (!prior?.result) throw new BizError('邮件正在发送，请勿重复提交 / Sending in progress', 409);
		const emails = JSON.parse(prior.result).map((item, i) => {
			const to = separate ? [params.receiveEmail[i]] : params.receiveEmail;
			return { ...item, subject: params.subject, toEmail: to[0],
				recipient: JSON.stringify(to.map(address => ({ address, name: '' }))) };
		});
		return separate ? { emails, failedRecipients: [], error: '' } : emails;
	}

	let result;
	try {
		result = await deliver();
	} finally {
		const rows = separate ? result?.emails : result;
		const finish = rows?.length
			? db.prepare('UPDATE resend_submission SET result=? WHERE id=? AND started=?').bind(
				JSON.stringify(rows.map(({ emailId, status, archiveWarning }) => ({ emailId, status, archiveWarning }))),
				key, lock.started)
			: db.prepare('DELETE FROM resend_submission WHERE id=? AND started=?').bind(key, lock.started);
		await finish.run().catch(() => console.error('Failed to finalize send request'));
	}
	return result;
}
