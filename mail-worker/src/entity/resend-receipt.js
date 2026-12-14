import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const resendReceipt = sqliteTable('resend_receipt', {
	emailId: integer('email_id').primaryKey(),
	account: text('sending_account').notNull(),
	trackOpens: integer('track_opens').notNull(),
});

const ready = new WeakMap();
export function ensureReceiptTables(db) {
	if (!ready.has(db)) {
		const statements = [
			'CREATE TABLE IF NOT EXISTS resend_webhook_key (account TEXT PRIMARY KEY, secret TEXT NOT NULL)',
			'CREATE TABLE IF NOT EXISTS resend_open_domain (domain TEXT PRIMARY KEY)',
			`CREATE TABLE IF NOT EXISTS resend_receipt (
				email_id INTEGER PRIMARY KEY REFERENCES email(email_id) ON DELETE CASCADE,
				sending_account TEXT NOT NULL, track_opens INTEGER NOT NULL DEFAULT 0,
				delivered_at TEXT, opened_at TEXT, status_at TEXT)`,
			'CREATE INDEX IF NOT EXISTS idx_email_provider_message ON email(resend_email_id) WHERE resend_email_id IS NOT NULL',
		];
		const check = db.prepare('SELECT 1 FROM resend_receipt, resend_webhook_key, resend_open_domain LIMIT 0').all();
		ready.set(db, check.catch(error => {
			if (!error.message.includes('no such table')) throw error;
			return db.batch(statements.map(s => db.prepare(s)));
		}).finally(() => ready.delete(db)));
	}
	return ready.get(db);
}

export async function attachReceipt(db, email) {
	if (email.type !== 1) return;
	await ensureReceiptTables(db);
	email.receipt = await db.prepare(`SELECT delivered_at AS deliveredAt, opened_at AS openedAt,
		track_opens AS trackOpens FROM resend_receipt WHERE email_id = ?`).bind(email.emailId).first()
		|| { deliveredAt: null, openedAt: null, trackOpens: null };
}
