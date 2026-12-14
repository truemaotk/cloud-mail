import { handleResendWebhook } from '../service/resend-service';
import app from '../hono/hono';
app.post('/webhooks', async c => {
	try { return await handleResendWebhook(c); }
	catch (error) {
		console.error('Could not process Resend webhook', error.name);
		return c.text('Webhook temporarily unavailable', 503);
	}
});
