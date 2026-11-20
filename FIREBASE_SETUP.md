# Connect Firebase to MDI

MDI uses Firebase Authentication for sign-in and Firebase Realtime Database for all new application data. The website does not use the Raspberry Pi API.

## Project setup

1. In Firebase Console, open the MDI project and add or select the Web app.
2. Enable the Realtime Database and copy its exact database URL into `.env` as `FIREBASE_DATABASE_URL`. Copy the Firebase Web App values from Project settings → Your apps into the other `FIREBASE_*` fields in `.env.example`.
3. Enable the sign-in providers used by the app. Add `127.0.0.1` and `localhost` to Authentication → Settings → Authorized domains for local preview, and add the production domain before launch. Local login and signup pages opened with `file://` automatically redirect to the HTTP preview at `http://127.0.0.1:3000`; run `python3 dev_server.py` first. Firebase authentication cannot use a `file://` origin.
4. Review `database.rules.json` against the current project data and test rules in Firebase Emulator before deploying them to production.
5. Provision `milliondollaridea.leosandal@gmail.com` with the trusted Admin SDK steps below. Do not use the website to grant admin claims.
6. Run `python3 dev_server.py` and open the local MDI site over HTTP.

Firebase Web App configuration values are public client identifiers. Do not put a service-account JSON file or private key in `.env`, the website, or source control.

## Data access

Realtime Database rules scope private records to their owner or an authorized participant. Workspace access requires the trusted Firebase Auth custom claim `mdiPaidMember`; signing in or choosing a plan in the UI does not create that claim. Founder Connect listings are separate records that a founder explicitly opts into publishing. Funding drafts and attendee details remain private and require an admin database rule.

The site now reads and writes current data directly in Firebase. The previous Pi SQLite database is not automatically copied or erased. Existing Pi-only records require the Pi to be reachable before they can be exported and imported.
# Private MDI admin access

The website never grants its own admin claim. Admin requests are checked by the Cloudflare Worker against all of these values: a valid Firebase ID token, the verified email `milliondollaridea.leosandal@gmail.com`, the `mdiAdmin` custom claim, the `mdiAdmins/{uid}` RTDB allowlist record, and the Worker `ADMIN_EMAILS` setting.

To provision the admin from a trusted machine, install the Firebase Admin SDK as a local development dependency, authenticate Application Default Credentials for the intended Firebase project, then run:

```sh
cd functions && npm install
export FIREBASE_PROJECT_ID='your-firebase-project-id'
export FIREBASE_DATABASE_URL='https://your-database-url'
export GOOGLE_APPLICATION_CREDENTIALS='/secure/path/to/service-account.json'
node scripts/grant-mdi-admin.mjs
```

The service account file stays outside the repository. The script is restricted to `milliondollaridea.leosandal@gmail.com`, requires a verified Firebase Auth email, preserves existing custom claims, and creates the matching `mdiAdmins/{uid}` record. Sign out and back in afterward so Firebase issues a fresh ID token.

Set the Cloudflare Worker variable `ADMIN_EMAILS` to `milliondollaridea.leosandal@gmail.com`. Do not put the admin password in source code, a document, or a Worker variable. Set a strong, unique password in Firebase Auth and enable multi-factor sign-in for the account in the Firebase console. No admin credentials or service-account key belong in website files.

Destructive event and startup actions require an email/password reauthentication within five minutes. Admin actions are recorded in `mdiAdminAudit`; the admin startup list does not return founder phone numbers or email addresses.

Event cancellation, event time changes, and startup removal create in-app notifications. To send the matching emails, configure `RESEND_API_KEY` as a Cloudflare Worker secret and `RESEND_FROM_EMAIL` as a verified sender address. If the email provider is unavailable, the in-app notification still saves and the main admin action succeeds.
