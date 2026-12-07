# Razorpay subscriptions setup

The Worker creates the four monthly plans from the current Firebase plan catalog, creates subscriptions, verifies Checkout signatures, and grants Firebase plan access only after a signed Razorpay activation/charge webhook. Subscription limits include the founder: Builder 5, Builder Pro 7, Startup 8, Startup Pro 10.

## Add encrypted Worker secrets

In Cloudflare Dashboard, open **Workers & Pages → mdi-backend → Settings → Variables and Secrets** and add these as secrets (never as plaintext variables):

- `RAZORPAY_KEY_ID` — API key ID from the Razorpay account, using the same mode as the webhook.
- `RAZORPAY_KEY_SECRET` — matching API key secret.
- `RAZORPAY_WEBHOOK_SECRET` — a new signing secret you choose in Razorpay when creating the webhook.

Use test-mode keys and a test-mode webhook first. Do not paste secrets into chat, source files, or this repository. Deploy the Worker again after adding secrets if the dashboard does not apply them immediately.

## Configure Razorpay webhook

Create a webhook in the same Razorpay mode as the API keys:

`https://mdi-backend.poosalapati-leosandal.workers.dev/razorpay/webhook`

Enter the exact same value as `RAZORPAY_WEBHOOK_SECRET`. Subscribe to:

- `subscription.activated`
- `subscription.charged`
- `subscription.halted`
- `subscription.cancelled`
- `subscription.completed`
- `subscription.paused`
- `subscription.resumed`

The webhook handler checks Razorpay's HMAC signature and event ID. Payment access is not granted from the browser's Checkout callback alone. Checkout's successful callback is verified against Razorpay, then the UI waits for the signed activation webhook before showing the plan as active.

## Important billing behavior

- The four team plans are monthly recurring INR subscriptions. The Starter plan is not part of Razorpay subscription checkout.
- Razorpay requires a finite subscription cycle count. The Worker currently sets 120 monthly cycles (10 years); the customer can cancel renewal from **My profile**, and access remains through the paid period.
- A successful plan activation provisions the founder's unique startup code and applies the selected team-member limit.
- Before live mode, complete a successful test subscription, verify the activation webhook appears as processed in the Worker logs, and confirm the Firebase membership, founder team code, and member cap. Then replace test API keys and create a separate live-mode webhook with its own secret.
