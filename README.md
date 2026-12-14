# Vipps MobilePay: payments, subscriptions and webhooks

Takes one-time payments (ePayment) and recurring subscriptions (Faste betalinger) with Vipps MobilePay, and receives Vipps webhooks with a checked signature.
It also has an admin call that stops a subscription and refunds its last charge. Plain Node.js 22, no framework and no dependencies.

Built by CMO Partners. **Used in:** [CMO Studio](https://studio.cmopartners.co/), [Badstueshop](https://badstueshop.no/).

## When to use it

- Your customers are in Norway and want to pay with Vipps.
- You want monthly or yearly subscriptions that Vipps charges for you.
- You need to refund and cancel by hand when something goes wrong, for example a customer who started two subscriptions.

## What is in it

| File | What it does |
|---|---|
| `server.js` | `POST /api/pay`, `POST /api/subscribe`, `GET /api/status`, `POST /webhooks/vipps`, `POST /api/admin/stop-and-refund`. |
| `lib/vipps.js` | The Vipps client: token cache, payments, agreements, charges, refund, webhook signature check. |
| `server.js` > `handleEvent` | **Your code goes here.** What happens when money arrives or a subscription changes. |
| `scripts/register-webhook.js` | Registers the webhook address with Vipps and prints the signing secret once. |
| `public/` | A test page with two buttons and a status page. |
| `test/webhook.test.js` | Tests for the signature check. |

## Setup

1. Create a sales unit in the Vipps Portal (portal.vippsmobilepay.com) and read the API keys: client id, client secret, subscription key and the merchant serial number. Turn on the Recurring product if you want subscriptions.
2. Copy `.env.example` to `.env` and fill it in. Keep `VIPPS_API_BASE` on `https://apitest.vipps.no` until you have tested everything. Test keys do not work on the live address and the other way round.
3. Vipps cannot call `localhost`. Deploy the app (or use a tunnel), set `PUBLIC_URL` to its https address, then run `npm run register-webhook`. Copy the printed secret into `VIPPS_WEBHOOK_SECRET`. It is shown only once.

## Run it locally

```
export $(grep -v '^#' .env | xargs)
npm start
```

Open http://localhost:8000. Log in to the Vipps test app with a test user from the Vipps Portal. Run the tests with `npm test`.

To stop a subscription and refund its last charge (this moves money, so it is a person's decision):

```
curl -X POST $PUBLIC_URL/api/admin/stop-and-refund \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"agreementId":"agr_xxxxxxxx"}'
```

## Deploy on CMO Studio

Open the template catalog at https://studio.cmopartners.co/templates/ and deploy from there. If an AI agent is connected to your CMO Studio, you can also ask it to deploy this folder and set the variables for you.

## For AI agents

- **Adapt:** `handleEvent` in `server.js` (what happens on captured payments and on agreement changes), the amounts and names in `pay` and `subscribe`, and the return pages in `public/`. Keep the price in settings, never take it from the browser.
- **Variables to set** with `request_env_values` in CMO Studio: `VIPPS_CLIENT_ID`, `VIPPS_CLIENT_SECRET`, `VIPPS_SUBSCRIPTION_KEY`, `VIPPS_MSN`, `VIPPS_API_BASE`, `PUBLIC_URL`, then `VIPPS_WEBHOOK_SECRET` after registering the webhook. `ADMIN_TOKEN` can be generated. Never ask for secrets in chat. Check with `list_env`.
- **Pitfalls:**
  - Webhook signature: use the raw body, use the secret as a plain string (do not decode it), and take host and path from the registered address, not from request headers. All three are already done in `verifyWebhook`.
  - Do not reject old `x-ms-date` values. Vipps repeats deliveries for up to a week. Remember event ids instead.
  - Save the raw event before you process it, so a failure in your code does not lose it. Answer 500 on failure so Vipps retries, and 200 for a repeat that is already done.
  - The webhook secret is returned only when the webhook is created. If you lose it, delete the webhook and register it again.
  - Every POST and PATCH needs an `Idempotency-Key`. Build it from your own ids so a retry never makes a second payment or refund.
  - An agreement is only active after the customer confirms in the app. A started agreement can end as rejected or expired.
  - The stop-and-refund call moves money. Do not run it from automation, only from a person's action.
  - The seen-events set and the agreement map are in memory. Use a database for real use.

## License

MIT, CMO Partners AS.
