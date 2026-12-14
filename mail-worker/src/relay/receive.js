import { email } from '../email/email';
import { getReceipt } from './inbox';
import { digest, InvalidRelayMail, parseMetadata, readMail, secretPattern, verifySignature } from './protocol';
import verifyUtils from '../utils/verify-utils';

const encoder = new TextEncoder();
const reply = (status, headers) => new Response(null, { status, headers });

function acknowledge(id, rejected = false) {
	return reply(rejected ? 422 : 204, {
		'x-mail-relay-delivery': id,
		'x-mail-relay-result': rejected ? 'rejected' : 'stored',
	});
}

export async function receiveRelay(request, env, ctx) {
	if (!env.MAIL_RELAY_CLIENTS) return reply(404);
	if (request.method !== 'POST') return reply(405, { Allow: 'POST' });
	if (request.headers.get('content-type') !== 'message/rfc822') return reply(415);
	const metadata = parseMetadata(request.headers);
	if (!metadata || !verifyUtils.isEmail(metadata.to)) return reply(400);
	if (Math.abs(Math.floor(Date.now() / 1000) - metadata.time) > 300) return reply(401);
	const { relayId, deliveryId, from, to, size, hash } = metadata;
	try {
		const clients = JSON.parse(env.MAIL_RELAY_CLIENTS);
		const client = clients?.[relayId];
		if (!client || !secretPattern.test(client.secret || '') || !await verifySignature(metadata, client.secret)) return reply(401);
		const domain = to.slice(to.lastIndexOf('@') + 1).toLowerCase();
		if (!Array.isArray(client.domains) || !client.domains.includes(domain)) return reply(403);

		const raw = await readMail(request.body, size);
		if (await digest(raw) !== hash) return reply(400);
		const relay = {
			id: `${relayId}/${deliveryId}`,
			fingerprint: await digest(encoder.encode(JSON.stringify([from, to, hash]))),
		};
		const prior = await getReceipt(env.db, relay.id);
		if (prior) return prior === relay.fingerprint ? acknowledge(deliveryId) : reply(409);

		let rejected = false;
		await email({ from, to, raw, setReject() { rejected = true; } }, env, ctx, relay);
		return acknowledge(deliveryId, rejected);
	} catch (error) {
		if (error instanceof InvalidRelayMail) return reply(400);
		console.error('Mail relay: Cloud Mail intake failed', deliveryId);
		return reply(503);
	}
}
