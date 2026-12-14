import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { verifyWebhook, toMsisdn } from '../lib/vipps.js';

const secret = 'plain-text-secret-not-decoded';
const webhookUrl = 'https://example.com/webhooks/vipps';
const raw = Buffer.from(JSON.stringify({ name: 'EPAYMENTS_PAYMENT_CAPTURED', reference: 'pay-0123456789' }));

function signed(body = raw, date = 'Mon, 01 Jan 2024 10:00:00 GMT') {
  const hash = createHash('sha256').update(body).digest('base64');
  const toSign = `POST\n/webhooks/vipps\n${date};example.com;${hash}`;
  const sig = createHmac('sha256', secret).update(toSign).digest('base64');
  return { 'x-ms-date': date, 'x-ms-content-sha256': hash, authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${sig}` };
}

test('accepts a signed webhook', () => assert.equal(verifyWebhook(raw, signed(), { secret, webhookUrl }), true));
test('rejects a changed body', () => assert.equal(verifyWebhook(Buffer.from('{}'), signed(), { secret, webhookUrl }), false));
test('rejects a wrong secret', () => assert.equal(verifyWebhook(raw, signed(), { secret: 'other', webhookUrl }), false));
test('rejects everything when no secret is set', () => assert.equal(verifyWebhook(raw, signed(), { secret: '', webhookUrl }), false));
test('rejects missing headers', () => assert.equal(verifyWebhook(raw, {}, { secret, webhookUrl }), false));
test('phone numbers', () => {
  assert.equal(toMsisdn('12 34 56 78'), '4712345678');
  assert.equal(toMsisdn('+4511223344556'), '4511223344556');
  assert.equal(toMsisdn('123'), null);
});
