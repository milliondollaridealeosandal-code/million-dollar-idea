// Run from a trusted administrator machine after installing firebase-admin.
// Never expose a service account file to the browser or commit it to this repo.
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getDatabase } from 'firebase-admin/database';

const email = String(process.argv[2] || 'milliondollaridea.leosandal@gmail.com').trim().toLowerCase();
const projectId = process.env.FIREBASE_PROJECT_ID;
const databaseURL = process.env.FIREBASE_DATABASE_URL;
if (email !== 'milliondollaridea.leosandal@gmail.com') throw new Error('This setup script is restricted to milliondollaridea.leosandal@gmail.com.');
if (!projectId || !databaseURL) throw new Error('Set FIREBASE_PROJECT_ID and FIREBASE_DATABASE_URL for the intended Firebase project.');

const app = initializeApp({ credential: applicationDefault(), projectId, databaseURL });
const auth = getAuth(app);
const user = await auth.getUserByEmail(email);
if (!user.emailVerified) throw new Error('Verify milliondollaridea.leosandal@gmail.com in Firebase Auth before granting admin access.');
await auth.setCustomUserClaims(user.uid, { ...(user.customClaims || {}), mdiAdmin: true });
await getDatabase(app).ref(`mdiAdmins/${user.uid}`).set(true);
console.log(`Granted the MDI admin claim and RTDB allowlist record to ${email}. Have the admin sign out and back in to refresh the token.`);
