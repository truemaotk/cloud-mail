import { Resend } from 'resend';
import { emailConst } from '../const/entity-const';
import { ensureReceiptTables } from '../entity/resend-receipt';
import domainService from './domain-service';

const statusFor = new Map([
	['email.delivered', emailConst.status.DELIVERED],
	['email.complained', emailConst.status.COMPLAINED],
	['email.bounced', emailConst.status.BOUNCED],
	['email.delivery_delayed', emailConst.status.DELAYED],
	['email.failed', emailConst.status.FAILED],
]);

function senderAddress(from) {
	if (typeof from !== 'string') return '';
	return (from.match(/<([^<>]+)>\s*$/)?.[1] || from).trim().toLowerCase();
}

export async function handleResendWebhook(c) {
	const id = c.req.header('svix-id'), timestamp = c.req.header('svix-timestamp'), signature = c.req.header('svix-signature');
	if (!id || !timestamp || !signature) return c.text('Invalid signature', 401);
	const raw = await c.req.text();
	let event;
	try { event = JSON.parse(raw); } catch { return c.text('Invalid event', 400); }
	const address = senderAddress(event?.data?.from);
	const domain = address.split('@')[1];
	const db = c.env.db;
	await ensureReceiptTables(db);
	const requestedAccount = c.req.query('account');
	// Existing endpoints without a query use the sender domain to select a verification key.
	const account = requestedAccount || (await domainService.domains(c.env)).find(d => d.name === domain)?.provider_id;
	if (!account) return c.text('No signing key configured', 403);
	const key = await db.prepare(`SELECT k.secret, p.api_key FROM resend_webhook_key k
		JOIN sending_account p ON p.id=k.account WHERE k.account=?`).bind(account).first();
	if (!key) return c.text('No signing key configured', 403);
	try {
		event = new Resend(key.api_key).webhooks.verify({ payload: raw, headers: { id, timestamp, signature }, webhookSecret: key.secret });
	} catch { return c.text('Invalid signature', 401); }
	const status = statusFor.get(event?.type);
	const opened = event?.type === 'email.opened';
	if (!opened && !status) return c.body(null, 204);
	const messageId = event.data?.email_id;
	const time = Date.parse(event.created_at);
	if (!address || !domain || typeof messageId !== 'string' || !messageId || !Number.isFinite(time)) return c.text('Invalid mail event', 400);
	const at = new Date(time).toISOString();
	const row = await db.prepare(`SELECT e.email_id, r.sending_account FROM email e
		LEFT JOIN resend_receipt r ON e.email_id=r.email_id
		WHERE e.resend_email_id=? AND e.send_email=? COLLATE NOCASE AND e.type=1`).bind(messageId, address).first();
	if (!row) {
		// A callback can arrive between provider acceptance and the local sent-mail transaction.
		const created = Date.parse(event.data.created_at || event.created_at);
		return Date.now() - created < 600000 ? c.text('Message not available yet', 503) : c.body(null, 204);
	}
	if (row.sending_account && row.sending_account !== account) return c.body(null, 204);
	const statements = [];
	if (!row.sending_account) {
		// Historical messages have no open-tracking consent. Only verified delivery updates apply.
		const bound = (await domainService.domains(c.env)).find(d => d.name === domain);
		if (opened || bound?.provider_id !== account) return c.body(null, 204);
		statements.push(db.prepare('INSERT OR IGNORE INTO resend_receipt(email_id,sending_account) VALUES (?,?)').bind(row.email_id, account));
	}
	const scope = 'email_id=? AND sending_account=?';
	if (opened) {
		statements.push(db.prepare(`UPDATE resend_receipt SET opened_at=min(coalesce(opened_at,?),?)
			WHERE ${scope} AND track_opens=1 AND EXISTS (SELECT 1 FROM resend_open_domain WHERE domain=?)`)
			.bind(at, at, row.email_id, account, domain));
	} else {
		if (event.type === 'email.delivered') {
			statements.push(db.prepare(`UPDATE resend_receipt SET delivered_at=min(coalesce(delivered_at,?),?) WHERE ${scope}`)
				.bind(at, at, row.email_id, account));
		}
		const message = event.type === 'email.bounced' ? JSON.stringify(event.data.bounce || {})
			: event.type === 'email.failed' ? event.data.failed?.reason || null : null;
		// Update the legacy delivery badge only for newer transport events, independently of opens.
		statements.push(db.prepare(`UPDATE email SET status=?, message=CASE
			WHEN message='{"attachmentWarning":true}' AND ? IS NULL THEN message ELSE ? END WHERE email_id IN
			(SELECT email_id FROM resend_receipt WHERE ${scope} AND (status_at IS NULL OR status_at < ?))`)
			.bind(status, message, message, row.email_id, account, at));
		statements.push(db.prepare(`UPDATE resend_receipt SET status_at=max(coalesce(status_at,?),?) WHERE ${scope}`)
			.bind(at, at, row.email_id, account));
	}
	await db.batch(statements);
	return c.body(null, 204);
}
