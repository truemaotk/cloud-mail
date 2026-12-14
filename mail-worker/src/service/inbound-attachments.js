import { putAttachmentObjects } from './att-service';

// Store only failed deliveries. Binary parts stay out of the email API and expire
// even if a Worker stops halfway through writing or removing a repair job.
const jobs = 'mail-repair:queue:';
const part = (id, index) => `mail-repair:part:${id}:${index}`;
const ttl = { expirationTtl: 48 * 3600 };

export function pendingAttachments(files) {
	return JSON.stringify({ attachmentWarning: true, expected: files.length, id: crypto.randomUUID() });
}

function metadata(files) {
	return files.map(({ key, filename, mimeType, size, disposition, related, contentId, encoding }) =>
		({ key, filename, mimeType, size, disposition, related, contentId, encoding }));
}

async function save(env, row, files) {
	await putAttachmentObjects({ env }, files);
	// Both statements see the original marker or neither does. A repeated job
	// cannot add duplicate attachments or attach data to a replaced mailbox.
	const guard = 'email_id=? AND user_id=? AND account_id=? AND email.type=0 AND message=?';
	const args = [row.emailId, row.userId, row.accountId, row.message];
	await env.db.batch([
		env.db.prepare(`INSERT INTO attachments
			(email_id,user_id,account_id,key,filename,mime_type,size,disposition,related,content_id,encoding)
			SELECT email_id,user_id,account_id,json_extract(j.value,'$.key'),json_extract(j.value,'$.filename'),
				json_extract(j.value,'$.mimeType'),json_extract(j.value,'$.size'),json_extract(j.value,'$.disposition'),
				json_extract(j.value,'$.related'),json_extract(j.value,'$.contentId'),json_extract(j.value,'$.encoding')
			FROM email, json_each(?) AS j WHERE ${guard}`).bind(JSON.stringify(metadata(files)), ...args),
		env.db.prepare(`UPDATE email SET message=NULL WHERE ${guard}`).bind(...args),
	]);
}

export async function saveInboundAttachments(env, { emailId, userId, accountId, message }, files) {
	const row = { emailId, userId, accountId, message };
	try {
		await save(env, row, files);
	} catch {
		console.error('Attachment archive failed for message', emailId);
		const { id } = JSON.parse(message);
		try {
			for (const [i, file] of files.entries()) {
				await env.kv.put(part(id, i), file.content, ttl);
			}
			await env.kv.put(jobs + id, JSON.stringify({ row, files: metadata(files) }), ttl);
		} catch {
			// A simultaneous storage and KV outage must leave a visible warning.
			console.error('Could not stage attachment recovery for message', emailId);
		}
	}
}

export async function repairInboundAttachments(env) {
	const { keys } = await env.kv.list({ prefix: jobs, limit: 5 });
	for (const { name } of keys) {
		try {
			const job = await env.kv.get(name, 'json');
			if (!job) continue;
			const { row, files } = job;
			const id = name.slice(jobs.length);
			const pending = await env.db.prepare('SELECT is_del FROM email WHERE email_id=? AND message=?')
				.bind(row.emailId, row.message).first();
			// A job can become visible just before the initial receive transaction finishes.
			if (pending?.is_del) continue;
			if (pending) {
				for (const [i, file] of files.entries()) {
					file.content = await env.kv.get(part(id, i), 'arrayBuffer');
					if (file.content?.byteLength !== file.size) throw new Error('Incomplete attachment');
				}
				await save(env, row, files);
			}
			await env.kv.delete(name);
			for (const i of files.keys()) await env.kv.delete(part(id, i));
		} catch {
			console.error('Attachment recovery deferred');
		}
	}
}
