// Vipps MobilePay client: access token cache, ePayment, recurring (Faste betalinger) and webhook signatures.
// All settings come from environment variables. No SDK: the API is plain JSON over HTTPS.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const env = () => ({
  base: (process.env.VIPPS_API_BASE || '').replace(/\/+$/, ''),
  clientId: process.env.VIPPS_CLIENT_ID || '',
  clientSecret: process.env.VIPPS_CLIENT_SECRET || '',
  subKey: process.env.VIPPS_SUBSCRIPTION_KEY || '',
  msn: process.env.VIPPS_MSN || '',
  system: process.env.VIPPS_SYSTEM_NAME || 'vipps-example',
});

export function assertConfigured() {
  const v = env();
  const missing = Object.entries({ VIPPS_API_BASE: v.base, VIPPS_CLIENT_ID: v.clientId, VIPPS_CLIENT_SECRET: v.clientSecret, VIPPS_SUBSCRIPTION_KEY: v.subKey, VIPPS_MSN: v.msn })
    .filter(([, x]) => !x).map(([k]) => k);
  if (missing.length) throw new Error(`Missing settings: ${missing.join(', ')}`);
  return v;
}

let cached = { token: null, until: 0 };

async function accessToken(v) {
  if (cached.token && cached.until > Date.now() + 120_000) return cached.token;       // renew 2 minutes early
  const res = await fetch(`${v.base}/accesstoken/get`, {
    method: 'POST',
    headers: { client_id: v.clientId, client_secret: v.clientSecret, 'Ocp-Apim-Subscription-Key': v.subKey, 'Merchant-Serial-Number': v.msn },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Vipps accesstoken ${res.status}: check client id, secret, subscription key and MSN (and that the API address matches test or live keys)`);
  const j = await res.json();
  cached = { token: j.access_token, until: Date.now() + Number(j.expires_in || 3000) * 1000 };
  return cached.token;
}

/** One call to Vipps. Every POST/PATCH/DELETE carries an Idempotency-Key: the same key never does the work twice. */
export async function vipps(method, path, body, { idempotencyKey } = {}) {
  const v = assertConfigured();
  const headers = {
    Authorization: `Bearer ${await accessToken(v)}`,
    'Ocp-Apim-Subscription-Key': v.subKey,
    'Merchant-Serial-Number': v.msn,
    'Vipps-System-Name': v.system,
    'Vipps-System-Version': '1.0.0',
    'Content-Type': 'application/json',
  };
  if (method !== 'GET') headers['Idempotency-Key'] = idempotencyKey || randomUUID();
  const res = await fetch(v.base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    // RFC 7807 problem details: log the title, detail and the NAMES of bad fields, never the values.
    const fields = (json?.extraDetails || []).slice(0, 6).map((d) => `${d.name}: ${d.reason}`).join('; ');
    const err = new Error(`Vipps ${res.status} ${method} ${path.split('?')[0]}: ${json?.title || ''} ${json?.detail || ''} ${fields} trace=${json?.traceId || '-'}`.trim());
    err.status = res.status;
    throw err;
  }
  return json;
}

// ---- One-time payment (ePayment) --------------------------------------------------------------

export async function createPayment({ amountNok, reference, returnUrl, description, phone }) {
  const body = {
    amount: { currency: 'NOK', value: Math.round(amountNok * 100) },        // minor units (øre)
    paymentMethod: { type: 'WALLET' },
    reference,                                                              // yours, 8 to 50 letters, digits and hyphens
    userFlow: 'WEB_REDIRECT',
    returnUrl,
    paymentDescription: String(description).slice(0, 100),
  };
  const msisdn = toMsisdn(phone);
  if (msisdn) body.customer = { phoneNumber: msisdn };
  return vipps('POST', '/epayment/v1/payments', body, { idempotencyKey: `create-${reference}` });   // { reference, redirectUrl }
}

export const getPayment = (reference) => vipps('GET', `/epayment/v1/payments/${encodeURIComponent(reference)}`);

export function capturePayment(reference, value, currency = 'NOK') {
  return vipps('POST', `/epayment/v1/payments/${encodeURIComponent(reference)}/capture`,
    { modificationAmount: { currency, value } }, { idempotencyKey: `capture-${reference}` });
}

// ---- Recurring (Faste betalinger) --------------------------------------------------------------

export async function createAgreement({ amountNok, interval = 'MONTH', productName, returnUrl, agreementUrl, externalId, phone, initialCharge = true }) {
  const body = {
    pricing: { type: 'LEGACY', amount: Math.round(amountNok * 100), currency: 'NOK' },
    interval: { unit: interval, count: 1 },
    productName: String(productName).slice(0, 45),
    merchantRedirectUrl: returnUrl,       // where the customer lands after confirming in Vipps
    merchantAgreementUrl: agreementUrl,   // page where the customer can see and manage the agreement, opened without a login
    externalId,
  };
  if (initialCharge) {
    body.initialCharge = {
      amount: Math.round(amountNok * 100),
      description: String(productName).slice(0, 45),
      transactionType: 'DIRECT_CAPTURE',
      orderId: `${externalId}-init`,
    };
  }
  const msisdn = toMsisdn(phone);
  if (msisdn) body.phoneNumber = msisdn;
  return vipps('POST', '/recurring/v3/agreements', body, { idempotencyKey: `agreement-${externalId}` });  // { agreementId, vippsConfirmationUrl }
}

export const getAgreement = (id) => vipps('GET', `/recurring/v3/agreements/${encodeURIComponent(id)}`);
export const listCharges = (id) => vipps('GET', `/recurring/v3/agreements/${encodeURIComponent(id)}/charges`);

/** A later charge. due is a date (yyyy-mm-dd) at least 2 days ahead for the first charge after the customer confirmed. */
export function createCharge(agreementId, { amountNok, description, due, orderId }) {
  return vipps('POST', `/recurring/v3/agreements/${encodeURIComponent(agreementId)}/charges`,
    { amount: Math.round(amountNok * 100), description: String(description).slice(0, 45), due, retryDays: 5, orderId },
    { idempotencyKey: `charge-${orderId || agreementId}-${due}` });
}

export const stopAgreement = (id) =>
  vipps('PATCH', `/recurring/v3/agreements/${encodeURIComponent(id)}`, { status: 'STOPPED' }, { idempotencyKey: `stop-${id}` });

/**
 * Refunds what is left of the latest charge, then stops the agreement. Meant for a person to trigger
 * (an admin button), never to run by itself. The idempotency key is built from the charge id and the
 * amount, so a double click cannot refund twice.
 */
export async function refundLastChargeAndStop(agreementId) {
  const list = await listCharges(agreementId);
  const charges = (Array.isArray(list) ? list : []).map((c) => {
    const captured = Number(c.summary?.captured ?? (c.status === 'CHARGED' ? c.amount : 0)) || 0;
    const refunded = Number(c.summary?.refunded || 0);
    return { id: c.id, captured, left: captured - refunded, due: c.due || '' };
  }).filter((c) => c.captured > 0).sort((a, b) => String(b.due).localeCompare(String(a.due)));
  const charge = charges.find((c) => c.left > 0) || charges[0];
  if (!charge) return { ok: false, error: 'nothing_charged' };
  let refunded = 0;
  if (charge.left > 0) {
    const key = createHash('sha1').update(`${charge.id}:${charge.left}`).digest('hex').slice(0, 28);   // max 40 characters
    await vipps('POST', `/recurring/v3/agreements/${encodeURIComponent(agreementId)}/charges/${encodeURIComponent(charge.id)}/refund`,
      { amount: charge.left, description: 'Refund' }, { idempotencyKey: `refund-${key}` });
    refunded = charge.left;
  }
  let stopped = true;
  try { await stopAgreement(agreementId); } catch { stopped = false; }   // an already stopped agreement answers with an error; not a blocker
  return { ok: true, refundedMinor: refunded, alreadyRefunded: charge.left <= 0, stopped };
}

/** Phone number for Vipps: digits only. 8 digits is a Norwegian number (+47), 10 to 15 digits are taken as they are. */
export function toMsisdn(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 8) return `47${d}`;
  return d.length >= 10 && d.length <= 15 ? d : null;
}

// ---- Webhooks ---------------------------------------------------------------------------------

export const WEBHOOK_EVENTS = [
  'recurring.agreement-activated.v1', 'recurring.agreement-rejected.v1', 'recurring.agreement-stopped.v1', 'recurring.agreement-expired.v1',
  'recurring.charge-reserved.v1', 'recurring.charge-captured.v1', 'recurring.charge-canceled.v1', 'recurring.charge-failed.v1',
  'epayments.payment.authorized.v1', 'epayments.payment.aborted.v1', 'epayments.payment.expired.v1',
  'epayments.payment.captured.v1', 'epayments.payment.cancelled.v1', 'epayments.payment.terminated.v1',
];

export const registerWebhook = (url) => vipps('POST', '/webhooks/v1/webhooks', { url, events: WEBHOOK_EVENTS });   // { id, secret }: the secret is shown only now

const same = (a, b) => {
  const A = Buffer.from(a), B = Buffer.from(b);
  return A.length === B.length && timingSafeEqual(A, B);
};

/**
 * Checks the signature of a webhook. Three places where this usually breaks, all handled here:
 *  1. Use the RAW body bytes. Parsing and re-serialising changes them and breaks the hash.
 *  2. The secret is used as a plain UTF-8 string, even though it looks like base64. Do not decode it.
 *  3. Host and path come from the address you REGISTERED (webhookUrl), not from the request headers:
 *     behind a proxy the Host header can differ from what Vipps signed.
 * Vipps repeats failed deliveries for days, so this does not check how old x-ms-date is. Replays are
 * handled by remembering event ids instead (see server.js).
 */
export function verifyWebhook(rawBody, headers, { secret, webhookUrl }) {
  if (!secret) return false;                    // no secret set: refuse everything, an empty HMAC key can be forged by anyone
  const sentHash = headers['x-ms-content-sha256'], sentDate = headers['x-ms-date'], sentAuth = headers['authorization'];
  if (!sentHash || !sentDate || !sentAuth) return false;
  const ourHash = createHash('sha256').update(rawBody).digest('base64');
  if (!same(ourHash, sentHash)) return false;
  const u = new URL(webhookUrl);
  const toSign = `POST\n${u.pathname}${u.search}\n${sentDate};${u.host};${sentHash}`;
  const sig = createHmac('sha256', secret).update(toSign).digest('base64');
  return same(`HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${sig}`, sentAuth);
}
