// Registers https://<PUBLIC_URL>/webhooks/vipps with Vipps. Run once per environment:  npm run register-webhook
// Vipps shows the signing secret only in this answer. Put it into VIPPS_WEBHOOK_SECRET straight away.
import { registerWebhook } from '../lib/vipps.js';

const base = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
if (!base.startsWith('https://')) {
  console.error('Set PUBLIC_URL to the public https address of this app first. Vipps does not call localhost.');
  process.exit(1);
}
const url = `${base}/webhooks/vipps`;
const made = await registerWebhook(url);
console.log(`Webhook ${made.id} registered for ${url}`);
console.log(`VIPPS_WEBHOOK_SECRET=${made.secret}`);
console.log('This secret is not shown again. Store it as a secret variable, not in the repository.');
