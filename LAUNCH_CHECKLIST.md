# MDI launch checklist

Last reviewed: 20 November 2026 (rechecked live services the same day). ✅ = done in the code, ⬜ = still to do.

---

## 1. Everything on the website

### Public pages (anyone can open)
| Page | What it does | Status |
|---|---|---|
| `index.html` Home | Hero, founder journey, MDI groups, 3D animated Relay feature tour (7 features, real Relay screens), 3D events preview, 20%-off pass (no prices), principles | ✅ Built |
| `founder-connect.html` | Browse verified founders' startups and apply to join | ✅ Built. Stays empty until the new database rules are deployed and you approve founders |
| `events.html` | Calendar and list, next-event card, plans, registration with Razorpay | ✅ Built. No events published yet |
| `pre-register.html` | Pay ₹2 to lock in 20% off the first subscription | ✅ Built. Needs Razorpay keys |
| `resources.html` | 6 resources (2 PDFs + links to MDI features) | ✅ Built. See item 2.6 |
| `about.html`, `team.html` | The MDI team | ⬜ See item 2.5 |
| `terms.html`, `privacy.html`, `refunds.html`, `contact.html` | Policies (required by Razorpay) | ⬜ See items 2.1–2.2 |
| `login.html`, `signup.html` | Email, Google, GitHub and Apple sign-in | ✅ Built. See item 3.3 |

### Signed-in pages
| Page | What it does |
|---|---|
| `onboarding.html` | First-time profile setup |
| `profile.html` | Profile, founder verification request, Founder Connect listing |
| `my-tickets.html` | Event tickets, refund requests and refund status |
| `dashboard.html`, `workspace.html` | Team workspace, team page, messages (team members) |
| `funding.html` | Private funding draft. Investor introductions are not connected yet |

### Admin pages (your Gmail only)
`admin.html` overview · `admin-events.html` events, plans and emailing registrants · `admin-event-dashboard.html` per-event numbers and refunds · `admin-founders.html` founder verification · `admin-startups.html` Founder Connect moderation · `admin-funding.html` · `admin-audit.html` audit log

### Backend
New Cloudflare Worker: `https://mdi-backend.mdi-cloudflare-backend.workers.dev` (account `adbb740b…`).
- ✅ Deployed, with `FIREBASE_SERVICE_ACCOUNT_JSON` set.
- ✅ Admin email is `milliondollaridea.leosandal@gmail.com`. You become an admin automatically the first time you open `/admin.html`.

---

## 2. Content you need to fill in

- ⬜ **2.1 Business details on `contact.html`.** Add the registered business name and full address under "Business details". Razorpay asks for these during KYC.
- ⬜ **2.2 Public contact email.** `mdi@mdi.online` appears on Contact, Terms, Privacy and Refunds. Confirm someone reads it, or tell me the address to use.
- ⬜ **2.3 Legal review.** Read Terms, Privacy and Refunds, ideally with a lawyer. Confirm the refund rules: full refund if requested 48 hours before the event, 7 days to ask after a date change, and the ₹2 pre-registration is non-refundable. There is no age limit (as you asked). India's DPDP Act expects parental consent for users under 18.
- ⬜ **2.4 First events.** Create your real events in Admin → Events, with date, time, mode, contact, plans and a cover image, then publish them. Until then, the home page shows labelled example events.
- ⬜ **2.5 Team.** `team.html` lists 5 people (including Abhinav Kumar); `about.html` lists 4. Decide the correct list. Team photos are still initials, so send the photos.
- ⬜ **2.6 Resources.** "MDI Pricing Meeting — v2" (an internal pricing document) is public on `resources.html`. Confirm that's intended, or I'll remove it.
- ⬜ **2.7 Share image.** Link previews use `social-preview.svg`, which WhatsApp, LinkedIn and Facebook don't display. A 1200×630 PNG or JPG is needed. I can make one from the brand.
- ⬜ **2.8 Founder approvals.** After the rules deploy, approve existing founders in Admin → Founders, so Founder Connect isn't empty.

## 3. Accounts and keys (only you can do these)

- ✅ 3.0 `FIREBASE_SERVICE_ACCOUNT_JSON` on the new Worker.
- ⬜ **3.1 Razorpay on the new Worker.** Add `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` (test keys first, then live). Without them, ticket payments, the ₹2 pre-registration and refunds don't work.
  ```bash
  cd "/Users/leosandal/Documents/MILLION DOLLAR IDEA/cloudflare/mdi-backend" && PATH="$HOME/.local/node/bin:$PATH" npx wrangler secret put RAZORPAY_KEY_ID
  ```
  Repeat for each key name; it asks you to paste the value.
- ⬜ **3.2 Razorpay webhook.** Point it to `https://mdi-backend.mdi-cloudflare-backend.workers.dev/razorpay/webhook`, with the subscription events listed in `cloudflare/mdi-backend/RAZORPAY_SETUP.md`. Submit the four policy URLs to Razorpay. Keep automatic capture on, and keep a balance for refunds.
- ⬜ **3.3 Email (Resend).** Add `RESEND_API_KEY` and verify `milliondollaridea.online` as a sending domain. Without it, no confirmation, refund or event-change emails are sent.
- ⬜ **3.4 Firebase Authentication.** Check that Google, GitHub and Apple are switched on (or I'll hide any that aren't), and set the sender name on the verification and password-reset emails.

## 4. Deploy (in this order)

- ⬜ **4.1 Database and storage rules.** Run `firebase deploy --only database,storage`. Founder Connect shows "listings are being updated" until this runs. Needs the Firebase CLI (`npm i -g firebase-tools`, then `firebase login`).
- ✅ 4.2 Worker deployed.
- ⬜ **4.3 Website.** Run `python3 build_public.py`, then deploy the site. Note that `firebase.json` hosting points at `simple-site/dist`, not `public/`, so check which folder your live host serves. The live site keeps using the old backend until this is done.
- ⬜ **4.4 Save the work.** 23 changed files and many new ones aren't committed yet. `index.html` also contains another session's "Your idea. Your people." section; decide whether to keep it.

## 5. Test before announcing

- ⬜ Sign up with email → verification email → onboarding → profile.
- ⬜ Reset a password. Sign in with Google on a phone.
- ⬜ Open `/admin.html` with your Gmail → admin panel opens.
- ⬜ Create an event with a free plan and a ₹1 plan; register for both in Razorpay test mode; check the confirmation emails.
- ⬜ Request a refund from My tickets & refunds → approve it on the event dashboard → refund appears in Razorpay.
- ⬜ Send "Date change" from Email registrants. Pre-register for ₹2.
- ⬜ Switch to live Razorpay keys; make one real ₹1 payment and refund it.

## 6. Good to fix soon (not blockers)

- ⬜ No 404 page: a mistyped address shows the host's default error.
- ⬜ The new pages (pre-register, policies) have no share-preview tags.
- ⬜ There's no pricing section on the home page. Plans can't be bought yet, only pre-registered for, which matches "launching soon". Plan checkout code in `script.js` is waiting for one.
- ⬜ Funding: investor introductions aren't connected (the page says so).
- ⬜ No visitor analytics (events have their own counts in the admin dashboard).
- ⬜ Clean-up: the old Worker in the old Cloudflare account and the old `mdi@mdi.online` admin record (`mdiAdmins/<id>`) can be removed after launch.
