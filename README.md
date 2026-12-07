# MILLION DOLLAR IDEA

## New Next.js early access MVP

The full-stack early access MVP is in [`mdi-next/`](mdi-next/README.md). It adds Supabase Auth/PostgreSQL, a private customer dashboard, feedback submission, secure ₹2 Razorpay test checkout, Resend notifications, and its SQL migration. Its public directory carries forward the existing multi-page site and liquid-glass visual assets. Use the setup and provider configuration steps in `mdi-next/README.md`; the existing root app and its Firebase/Cloudflare-backed features remain available through their current local workflow.

MDI is a multi-page HTML, CSS, and JavaScript application for startup founders and contributors.

## Current data services

- Firebase Authentication handles sign-in.
- Firebase Realtime Database stores workspace state, profiles, usernames, Founder Connect listings and requests, teams and invitations, events and registrations, and funding drafts.
- Cloudflare Workers runs privileged plan, team, event, and messaging actions. Firebase remains the source of user identity and app records.
- The website no longer calls the Raspberry Pi API. `workspace-api/` is retained only as legacy source for a future, user-authorized data export; it is not part of the app runtime.
- Admin accounts are listed under `mdiAdmins/{uid}` in Realtime Database. Those records are read-only to the website and must be set by a trusted Firebase project administrator.

## Local setup

Requirements: Python 3.9 or later and a Firebase project with Authentication and Realtime Database enabled.

1. Copy `.env.example` to `.env` and fill in the Firebase Web App values from Firebase Console → Project settings → Your apps, including the Realtime Database URL.
2. Enable the sign-in providers used by MDI and add the local preview host to Authentication → Settings → Authorized domains.
3. Keep the Realtime Database rules in Firebase synchronized with `database.rules.json`. Deploy the Cloudflare Worker and store its Firebase service credential as a Worker secret by following [CLOUDFLARE_MIGRATION.md](CLOUDFLARE_MIGRATION.md). Set the deployed Worker URL in `cloudflare-config.js` before using privileged actions.
4. Start `python3 dev_server.py` and open `http://127.0.0.1:3000/`.

## Static site build

Run `python3 build_public.py` to create the complete static site in `public/`. The build copies every first-party page and its top-level frontend assets, regenerates `public/manus-routes.json`, and fails if a local asset or module referenced by a published page is missing. Do not copy `.env`, Firebase Admin credentials, or the `functions/` source into the public directory. The Firebase Web App config is public client configuration.

Firebase Hosting serves `public/`. Its predeploy step runs `python3 build_public.py` automatically and stops deployment if the site build fails. Deploy the canonical root site with `firebase deploy --only hosting`; `simple-site/dist` is not the root site's output.

Do not open HTML files through `file://`; browser modules, Firebase Auth, and app routes require HTTP or HTTPS. Firebase Web App values are public identifiers. Never put service-account credentials in browser code or the local website configuration.

## Data and migration

New and edited MDI records go to Firebase. Workspace startup can import a valid same-account legacy Firestore workspace; old browser-local samples are not promoted into live shared workspaces. It no longer reads from the Pi. Records that exist only in Pi SQLite have not been migrated or deleted; the Pi must be reachable to export them safely.

See [FIREBASE_SETUP.md](FIREBASE_SETUP.md), [DATABASE_SETUP.md](DATABASE_SETUP.md), [CLOUDFLARE_MIGRATION.md](CLOUDFLARE_MIGRATION.md), and [ARCHITECTURE.md](ARCHITECTURE.md). `PI_WORKSPACE_SERVER.md` records the retired Pi setup and migration boundary.

## Development notes

- Local preview: `python3 dev_server.py`
- The app loads Firebase's modular SDK from Google's CDN, so preview and sign-in need internet access.
- Paid access is determined by the trusted `mdiPaidMember` Firebase Auth custom claim. The Cloudflare `mdi-backend` Worker grants that claim after a valid coupon is checked; selecting a plan alone does not grant access.
- Team creation, join approval, invitation acceptance, coupon redemption, event capacity, and messaging use the authenticated Cloudflare Worker. Supabase is no longer called by the website.
- Real paid checkout, payment verification/webhooks, renewals, cancellations, and subscription expiry are not connected yet. Until those are implemented with a payment provider, users cannot buy and retain a genuinely paid subscription through the site.
