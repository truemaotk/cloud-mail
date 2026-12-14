import { sql } from 'drizzle-orm';
import orm from '../entity/orm';
import email from '../entity/email';
import { att } from '../entity/att';
import { ensureChatBotSchema, mailNotice } from '../service/chat-bot-service';
import { putAttachmentObjects } from '../service/att-service';

const initializing = new WeakMap();

function ensureReceipts(db) {
	if (!initializing.has(db)) {
		const init = db.prepare(`CREATE TABLE IF NOT EXISTS inbound_relay_delivery (
			id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, email_id INTEGER NOT NULL
		)`).run().finally(() => initializing.delete(db));
		initializing.set(db, init);
	}
	return initializing.get(db);
}

export async function getReceipt(db, id) {
	const read = () => db.prepare('SELECT fingerprint FROM inbound_relay_delivery WHERE id = ?').bind(id).first('fingerprint');
	try {
		return await read();
	} catch (error) {
		if (!error.message?.includes('no such table: inbound_relay_delivery')) throw error;
		await ensureReceipts(db);
		return read();
	}
}

function prepare(db, query) {
	const { sql, params } = query.toSQL();
	return db.prepare(sql).bind(...params);
}

export async function storeRelayedMail(env, relay, mail, attachments, notify) {
	const db = env.db;
	if (notify) await ensureChatBotSchema(db);
	// Storage failures leave the relay copy available for another attempt.
	await putAttachmentObjects({ env }, attachments);
	const queries = orm({ env });
	const statements = [
		prepare(db, queries.insert(email).values(mail).returning()),
		db.prepare('INSERT INTO inbound_relay_delivery VALUES (?, ?, last_insert_rowid())').bind(relay.id, relay.fingerprint),
	];
	for (const attachment of attachments) {
		statements.push(prepare(db, queries.insert(att).values({
			...attachment, userId: mail.userId, accountId: mail.accountId,
			emailId: sql`(SELECT email_id FROM inbound_relay_delivery WHERE id = ${relay.id})`,
		})));
	}
	if (notify) {
		statements.push(db.prepare(`INSERT INTO chat_bot_delivery (channel, email_id, target_id, message, due_at)
			SELECT channel, (SELECT email_id FROM inbound_relay_delivery WHERE id = ?), target_id, ?, ?
			FROM chat_bot WHERE enabled = 1`).bind(relay.id, mailNotice(mail), Date.now()));
	}
	try {
		const [result] = await db.batch(statements);
		// This shape is also consumed by the existing Telegram and webhook paths.
		return { ...mail, emailId: result.results[0].email_id, createTime: result.results[0].create_time };
	} catch (error) {
		// A concurrent retry may have committed first. The entire competing batch rolls back.
		if (await getReceipt(db, relay.id) === relay.fingerprint) return null;
		throw error;
	}
}
