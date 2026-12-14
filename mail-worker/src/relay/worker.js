import { digest, InvalidRelayMail, readMail, relayIdPattern, secretPattern, signedRequest } from './protocol';

const prefix = 'pending/';
const cursorKey = 'retry-cursor';

function config(env) {
	const origin = new URL(env.MAIL_RELAY_ORIGIN);
	if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/'
		|| !relayIdPattern.test(env.MAIL_RELAY_ID || '') || !secretPattern.test(env.MAIL_RELAY_SECRET || '')
		|| !env.relay_outbox) throw new Error('Invalid mail relay configuration');
	return { origin, relayId: env.MAIL_RELAY_ID, secret: env.MAIL_RELAY_SECRET };
}

async function deliver(env, settings, objectKey) {
	const object = await env.relay_outbox.get(objectKey);
	if (!object) return;
	const deliveryId = objectKey.slice(prefix.length, -4);
	const { from, to, hash } = object.customMetadata;
	const metadata = {
		relayId: settings.relayId, deliveryId, from, to, hash,
		size: object.size, time: Math.floor(Date.now() / 1000),
	};
	const bytes = await readMail(object.body, object.size);
	const request = await signedRequest(settings.origin, metadata, bytes, settings.secret);
	const response = await fetch(new Request(request, { signal: AbortSignal.timeout(20000) }));
	const outcome = response.headers.get('x-mail-relay-result');
	const matches = response.headers.get('x-mail-relay-delivery') === deliveryId;
	if (matches && response.status === 204 && outcome === 'stored') {
		await env.relay_outbox.delete(objectKey);
	} else if (matches && response.status === 422 && outcome === 'rejected') {
		console.warn('Mail relay: rejected by Cloud Mail', deliveryId);
		await env.relay_outbox.delete(objectKey);
	} else {
		console.warn('Mail relay: retained for retry', deliveryId, response.status);
	}
	await response.body?.cancel();
}

function attempt(env, settings, objectKey) {
	return deliver(env, settings, objectKey).catch(() => {
		console.warn('Mail relay: delivery unavailable, retained for retry', objectKey);
	});
}

export default {
	async email(message, env, ctx) {
		let settings;
		try {
			settings = config(env);
		} catch {
			throw new Error('Mail relay configuration unavailable');
		}
		let bytes;
		try {
			bytes = await readMail(message.raw, message.rawSize);
		} catch (error) {
			if (!(error instanceof InvalidRelayMail)) throw error;
			message.setReject('Invalid message size');
			return;
		}
		const objectKey = prefix + crypto.randomUUID() + '.eml';
		await env.relay_outbox.put(objectKey, bytes, {
			customMetadata: { from: message.from, to: message.to, hash: await digest(bytes) },
		});
		ctx.waitUntil(attempt(env, settings, objectKey));
	},

	async scheduled(_controller, env) {
		const settings = config(env);
		const deadline = Date.now() + 35000;
		const cursor = await env.relay_outbox.get(cursorKey);
		const startAfter = await cursor?.text();
		const page = await env.relay_outbox.list({ prefix, limit: 10, startAfter });
		let processed = 0;
		for (const object of page.objects) {
			if (processed && Date.now() >= deadline) break;
			await attempt(env, settings, object.key);
			processed++;
		}
		// Advance even when an older delivery fails, so it cannot block later mail.
		if (processed && (page.truncated || processed < page.objects.length)) {
			await env.relay_outbox.put(cursorKey, page.objects[processed - 1].key);
		} else if (cursor) {
			await env.relay_outbox.delete(cursorKey);
		}
	},
};
