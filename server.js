// Vipps MobilePay: one-time payment, recurring agreement, signed webhook. Node 22, no framework, no dependencies.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  createPayment, getPayment, capturePayment, createAgreement, getAgreement,
  refundLastChargeAndStop, verifyWebhook,
} from './lib/vipps.js';

const PORT = Number(process.env.PORT) || 8000;
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const NAME = process.env.PRODUCT_NAME || 'Example product';

// Events already handled. In memory only: store them in your database with a unique index for real use.
const seen = new Set();
// externalId -> agreementId, so the return page can ask for the status. Also in memory: use your database.
const agreements = new Map();

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
async function readBody(req, limit = 1_000_000) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('body too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}
const newReference = (prefix) => `${prefix}-${randomBytes(8).toString('hex')}`;   // 8 to 50 letters, digits and hyphens

async function pay(req, res) {
  const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
  const reference = newReference('pay');
  const made = await createPayment({
    amountNok: Number(process.env.PAYMENT_AMOUNT_NOK) || 100,    // the price comes from settings, never from the browser
    reference,
    returnUrl: `${PUBLIC_URL}/return.html?reference=${reference}`,
    description: NAME,
    phone: body.phone,
  });
  send(res, 200, { reference, url: made.redirectUrl });
}

async function subscribe(req, res) {
  const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
  const externalId = newReference('sub');
  const manageToken = randomBytes(24).toString('base64url');
  const made = await createAgreement({
    amountNok: Number(process.env.SUBSCRIPTION_AMOUNT_NOK) || 99,
    interval: process.env.SUBSCRIPTION_INTERVAL === 'YEAR' ? 'YEAR' : 'MONTH',
    productName: NAME,
    returnUrl: `${PUBLIC_URL}/return.html?sub=${externalId}`,
    agreementUrl: `${PUBLIC_URL}/manage.html?t=${manageToken}`,
    externalId,
    phone: body.phone,
  });
  agreements.set(externalId, made.agreementId);
  send(res, 200, { agreementId: made.agreementId, url: made.vippsConfirmationUrl });
}

async function status(url, res) {
  const reference = url.searchParams.get('reference');
  const sub = url.searchParams.get('sub');
  if (reference && /^[A-Za-z0-9-]{8,50}$/.test(reference)) {
    const p = await getPayment(reference);
    return send(res, 200, { state: p.state, paid: p.aggregate?.capturedAmount?.value > 0 });
  }
  if (sub && agreements.has(sub)) {
    const a = await getAgreement(agreements.get(sub));
    return send(res, 200, { status: a.status });
  }
  send(res, 400, { error: 'reference or sub is required' });
}

async function adminStopAndRefund(req, res) {
  const given = Buffer.from((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(process.env.ADMIN_TOKEN || '');
  if (want.length < 16 || given.length !== want.length || !timingSafeEqual(given, want)) return send(res, 401, { error: 'unauthorized' });
  const { agreementId } = JSON.parse((await readBody(req)).toString('utf8') || '{}');
  if (!agreementId) return send(res, 400, { error: 'agreementId is required' });
  send(res, 200, await refundLastChargeAndStop(agreementId));
}

// What your product does when Vipps reports something. Replace the logs with your own code.
async function handleEvent(ev) {
  const type = ev.eventType || ev.name || 'unknown';          // recurring uses eventType, ePayment uses name
  const reference = ev.reference || ev.agreementId || ev.chargeId;
  console.log('vipps event', type, reference);
  if (/authorized/i.test(type) && ev.reference) {
    // Reserved, not yet paid. Read the payment from Vipps (do not trust the event alone) and capture it.
    const p = await getPayment(ev.reference);
    const value = p.aggregate?.authorizedAmount?.value || 0;
    if (p.state === 'AUTHORIZED' && value > 0) await capturePayment(ev.reference, value, p.amount?.currency || 'NOK');
  }
  if (/captured/i.test(type)) {
    // Money is in. Grant access or ship here, and make it safe to run twice.
  }
  if (/agreement.*activated/i.test(type)) {
    // The customer confirmed the subscription in the Vipps app.
  }
  if (/agreement.*(stopped|expired)/i.test(type)) {
    // End access at the end of what was paid.
  }
}

async function webhook(req, res) {
  const raw = await readBody(req);
  const ok = verifyWebhook(raw, req.headers, { secret: process.env.VIPPS_WEBHOOK_SECRET || '', webhookUrl: `${PUBLIC_URL}/webhooks/vipps` });
  if (!ok) { console.warn('webhook rejected: bad signature'); return send(res, 401, { error: 'bad_signature' }); }
  let ev;
  try { ev = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'bad_json' }); }
  const key = [ev.eventType || ev.name, ev.reference || ev.agreementId || ev.chargeId, ev.occurred || ev.timestamp].join('|');
  if (seen.has(key)) return send(res, 200, { ok: true, duplicate: true });
  try {
    await handleEvent(ev);
    seen.add(key);
    send(res, 200, { ok: true });
  } catch (e) {
    console.error('webhook handler failed:', e.message);
    send(res, 500, { error: 'processing_failed' });        // Vipps will try again
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
    if (req.method === 'POST' && url.pathname === '/api/pay') return await pay(req, res);
    if (req.method === 'POST' && url.pathname === '/api/subscribe') return await subscribe(req, res);
    if (req.method === 'GET' && url.pathname === '/api/status') return await status(url, res);
    if (req.method === 'POST' && url.pathname === '/api/admin/stop-and-refund') return await adminStopAndRefund(req, res);
    if (req.method === 'POST' && url.pathname === '/webhooks/vipps') return await webhook(req, res);
    const pages = { '/': 'index.html', '/return.html': 'return.html', '/manage.html': 'manage.html' };
    if (req.method === 'GET' && pages[url.pathname]) {
      return send(res, 200, await readFile(new URL(`./public/${pages[url.pathname]}`, import.meta.url), 'utf8'), 'text/html; charset=utf-8');
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e.message);
    send(res, 500, { error: 'server error' });
  }
});
server.listen(PORT, () => console.log(`Listening on :${PORT}`));
