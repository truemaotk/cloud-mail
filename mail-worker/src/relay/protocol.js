export const relayPath = '/api/relay/inbound';
export const maxMailBytes = 25 * 1024 * 1024;
export const relayIdPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const secretPattern = /^[a-f0-9]{64}$/;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hexPattern = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();

export class InvalidRelayMail extends Error {}

export async function readMail(stream, size) {
	if (!stream || !Number.isInteger(size) || size < 1 || size > maxMailBytes) {
		throw new InvalidRelayMail('Invalid mail size');
	}
	const bytes = new Uint8Array(size);
	const reader = stream.getReader();
	let offset = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (offset + value.byteLength > size) {
				await reader.cancel();
				throw new InvalidRelayMail('Mail exceeds declared size');
			}
			bytes.set(value, offset);
			offset += value.byteLength;
		}
	} finally {
		reader.releaseLock();
	}
	if (offset !== size) throw new InvalidRelayMail('Incomplete mail');
	return bytes;
}

const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
export async function digest(bytes) {
	return hex(await crypto.subtle.digest('SHA-256', bytes));
}

function payload({ relayId, deliveryId, time, from, to, size, hash }) {
	return encoder.encode(JSON.stringify(['cloud-mail-relay-v1', relayId, deliveryId, time, from, to, size, hash]));
}

function key(secret, usage) {
	return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

export async function signedRequest(origin, metadata, bytes, secret) {
	const { relayId, deliveryId, time, from, to, size, hash } = metadata;
	const signature = hex(await crypto.subtle.sign('HMAC', await key(secret, 'sign'), payload(metadata)));
	return new Request(new URL(relayPath, origin), {
		method: 'POST', redirect: 'manual',
		headers: {
			'content-type': 'message/rfc822',
			'x-mail-relay-id': relayId,
			'x-mail-relay-delivery': deliveryId,
			'x-mail-relay-time': String(time),
			'x-mail-relay-envelope': encodeURIComponent(JSON.stringify([from, to])),
			'x-mail-relay-size': String(size),
			'x-mail-relay-sha256': hash,
			'x-mail-relay-signature': signature,
		},
		body: bytes,
	});
}

export function parseMetadata(headers) {
	const relayId = headers.get('x-mail-relay-id') || '';
	const deliveryId = headers.get('x-mail-relay-delivery') || '';
	const time = Number(headers.get('x-mail-relay-time'));
	const size = Number(headers.get('x-mail-relay-size'));
	const hash = headers.get('x-mail-relay-sha256') || '';
	const signature = headers.get('x-mail-relay-signature') || '';
	const envelope = headers.get('x-mail-relay-envelope');
	if (!relayIdPattern.test(relayId) || !uuidPattern.test(deliveryId) || !Number.isSafeInteger(time)
		|| !Number.isInteger(size) || size < 1 || size > maxMailBytes || !hexPattern.test(hash)
		|| !hexPattern.test(signature) || !envelope || envelope.length > 4096) return null;
	try {
		const addresses = JSON.parse(decodeURIComponent(envelope));
		if (!Array.isArray(addresses) || addresses.length !== 2 || addresses.some(address =>
			typeof address !== 'string' || address.length > 320 || /[\u0000-\u001f\u007f]/.test(address))) return null;
		const [from, to] = addresses;
		return { relayId, deliveryId, time, from, to, size, hash, signature };
	} catch {
		return null;
	}
}

export async function verifySignature(metadata, secret) {
	const signature = Uint8Array.from(metadata.signature.match(/../g), byte => parseInt(byte, 16));
	return crypto.subtle.verify('HMAC', await key(secret, 'verify'), signature, payload(metadata));
}
