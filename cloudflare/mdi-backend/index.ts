import { AsyncLocalStorage } from "node:async_hooks";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { GoogleGenAI } from "@google/genai";
import { evaluateIdea, researchMarket, normalizeIdeaInput, IdeaValidationError, PROMPT_VERSION as IDEA_PROMPT_VERSION, RUBRIC as IDEA_RUBRIC } from "./idea-validation";

type WorkerEnv = Record<string, string | undefined>;
type RequestContext = { env: WorkerEnv; origin: string };
const requestContext = new AsyncLocalStorage<RequestContext>();
function envValue(name: string) { return requestContext.getStore()?.env[name] || ""; }
function allowedOrigins() {
  const configured = envValue("MDI_ALLOWED_ORIGINS").split(",").map((value) => value.trim()).filter(Boolean);
  return new Set(configured.length ? configured : [
    "https://milliondollaridea.online",
    "https://www.milliondollaridea.online",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3101",
    "http://127.0.0.1:3101",
  ]);
}
const JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const OAUTH_URL = "https://oauth2.googleapis.com/token";
const OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/firebase.database",
  "https://www.googleapis.com/auth/identitytoolkit",
  "https://www.googleapis.com/auth/userinfo.email",
];
const PLANS: Record<string, { name: string; founderOnly?: boolean; listPriceInr: number; billingCycle: "once" | "monthly" }> = {
  starter: { name: "Starter", founderOnly: true, listPriceInr: 100, billingCycle: "once" },
  builder: { name: "Builder", founderOnly: true, listPriceInr: 500, billingCycle: "monthly" },
  "builder-pro": { name: "Builder Pro", founderOnly: true, listPriceInr: 700, billingCycle: "monthly" },
  startup: { name: "Startup", founderOnly: true, listPriceInr: 2000, billingCycle: "monthly" },
  "startup-pro": { name: "Startup Pro", founderOnly: true, listPriceInr: 3000, billingCycle: "monthly" },
};
const PLAN_ORDER = ["starter", "builder", "builder-pro", "startup", "startup-pro"];
const TEAM_SEATS: Record<string, number> = { builder: 5, "builder-pro": 7, startup: 8, "startup-pro": 10 };
const STARTUP_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function addCalendarMonth(timestamp: number) {
  const date = new Date(timestamp);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 1);
  const finalDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, finalDay));
  return date.getTime();
}
function planClaims(claims: Record<string, unknown>, planCode: string, deadlineAt: number | null, provider?: string) {
  const next = { ...claims, mdiPaidMember: true, mdiPaidPlan: planCode };
  if (deadlineAt) next.mdiPaidUntil = deadlineAt;
  else delete next.mdiPaidUntil;
  if (provider) next.mdiPaymentProvider = provider;
  else delete next.mdiPaymentProvider;
  return next;
}
function hasPlanAccess(claims: Record<string, any> | null | undefined) {
  const deadline = Number(claims?.mdiPaidUntil) || 0;
  return claims?.mdiPaidMember === true && (!deadline || deadline > Date.now());
}
function membershipIsCurrent(membership: any) {
  const deadline = Number(membership?.currentPeriodEnd || membership?.deadlineAt) || 0;
  return membership?.status === "active" && (!deadline || deadline > Date.now());
}
function teamPlanIsCurrent(team: any) {
  const deadline = Number(team?.planExpiresAt) || 0;
  return team?.status === "active" && (!deadline || deadline > Date.now());
}
function corsHeaders() {
  const origin = requestContext.getStore()?.origin || "";
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
  if (origin && allowedOrigins().has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

class BackendError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

class FirebaseHttpError extends BackendError {
  upstreamStatus: number;
  constructor(upstreamStatus: number, status: number, message: string) {
    super(status, message);
    this.upstreamStatus = upstreamStatus;
  }
}

let serviceAccount: { client_email: string; private_key: string } | null = null;
let googleAccessToken = "";
let googleAccessTokenExpiresAt = 0;

async function handleRequest(request: Request) {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders() });
  const pathname = new URL(request.url).pathname;
  const publicEventPath = /^\/public\/events\/([a-z0-9-]+)$/.exec(pathname);
  if (request.method === "GET" && publicEventPath) {
    try {
      assertConfigured();
      return json(await publicEventDetails(request, publicEventPath[1]));
    } catch (error) {
      const status = error instanceof BackendError ? error.status : 500;
      return json({ error: status === 500 ? "The event could not be loaded." : (error as Error).message }, status);
    }
  }
  if (request.method === "GET" && pathname === "/public/talent") {
    try {
      assertConfigured();
      return json(await publicTalentList());
    } catch (error) {
      const status = error instanceof BackendError ? error.status : 500;
      return json({ error: status === 500 ? "Talent listings could not be loaded." : (error as Error).message }, status);
    }
  }
  if (pathname === "/public/event-action") {
    if (request.method !== "POST") return json({ error: "Use POST for event registration." }, 405);
    try {
      assertConfigured();
      return json({ data: await guestEventAction(request) });
    } catch (error) {
      const status = error instanceof BackendError ? error.status : 500;
      if (!(error instanceof BackendError)) console.error("Guest event action failed:", error instanceof Error ? error.message : "unknown error");
      return json({ error: status === 500 ? "Registration could not be completed. Please try again." : (error as Error).message }, status);
    }
  }
  if (pathname === "/razorpay/webhook") {
    if (request.method !== "POST") return json({ error: "Use POST for payment notifications." }, 405);
    try {
      assertConfigured();
      return await handleRazorpayWebhook(request);
    } catch (error) {
      const status = error instanceof BackendError ? error.status : 500;
      if (!(error instanceof BackendError)) console.error("Razorpay webhook processing failed:", error instanceof Error ? error.message : "unknown error");
      return json({ error: status === 500 ? "Payment notification could not be processed." : (error as Error).message }, status);
    }
  }
  if (request.method !== "POST") return json({ error: "Use POST for MDI backend actions." }, 405);
  try {
    assertConfigured();
    const identity = await authenticate(request);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new BackendError(400, "A valid action is required.");
    const data = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : {};
    const result = await dispatch(String(body.action || ""), identity, data);
    return json({ data: result });
  } catch (error) {
    const status = error instanceof BackendError ? error.status : 500;
    if (!(error instanceof BackendError)) console.error("MDI backend action failed:", error instanceof Error ? error.message : "unknown error");
    const message = error instanceof Error ? error.message : "The request could not be completed.";
    return json({ error: status === 500 ? "The MDI service could not complete that action. Please try again." : message }, status);
  }
}

export default {
  fetch(request: Request, env: WorkerEnv) {
    const origin = request.headers.get("Origin") || "";
    return requestContext.run({ env, origin }, () => handleRequest(request));
  },
  scheduled(_controller: ScheduledController, env: WorkerEnv, context: ExecutionContext) {
    context.waitUntil(requestContext.run({ env, origin: "" }, async () => {
      await Promise.allSettled([expireDuePlanMemberships(), purgeExpiredStartupSnapshots(), sendDueEventReminders(), sendScheduledEventEmails()]);
    }));
  },
};

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...corsHeaders(), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function assertConfigured() {
  if (!envValue("FIREBASE_PROJECT_ID") || !envValue("FIREBASE_DATABASE_URL") || !envValue("FIREBASE_SERVICE_ACCOUNT_JSON")) {
    throw new BackendError(503, "The MDI backend is not configured yet. Complete the Cloudflare Worker secrets setup.");
  }
}

async function authenticate(request: Request) {
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new BackendError(401, "Sign in before using this MDI feature.");
  try {
    const { payload } = await jwtVerify(token, JWKS, {
      algorithms: ["RS256"],
      issuer: "https://securetoken.google.com/" + envValue("FIREBASE_PROJECT_ID"),
      audience: envValue("FIREBASE_PROJECT_ID"),
    });
    const uid = String(payload.sub || "");
    if (!uid || uid.length > 128) throw new Error("invalid uid");
    return { uid, token, claims: payload };
  } catch {
    throw new BackendError(401, "Your sign-in session expired. Sign in again and retry.");
  }
}

function getServiceAccount() {
  if (serviceAccount) return serviceAccount;
  try {
    const parsed = JSON.parse(envValue("FIREBASE_SERVICE_ACCOUNT_JSON"));
    if (!parsed.client_email || !parsed.private_key) throw new Error("missing fields");
    serviceAccount = { client_email: parsed.client_email, private_key: parsed.private_key };
    return serviceAccount;
  } catch {
    throw new BackendError(503, "The Firebase service credential is not configured correctly in Cloudflare.");
  }
}

function base64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function pemBytes(pem: string) {
  const encoded = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  return Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
}

async function getGoogleAccessToken() {
  if (googleAccessToken && googleAccessTokenExpiresAt > Date.now() + 60_000) return googleAccessToken;
  const account = getServiceAccount();
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = base64Url(new TextEncoder().encode(JSON.stringify({
    iss: account.client_email,
    scope: OAUTH_SCOPES.join(" "),
    aud: OAUTH_URL,
    iat: now,
    exp: now + 3600,
  })));
  const unsigned = header + "." + claims;
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(account.private_key), {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
  }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const assertion = unsigned + "." + base64Url(new Uint8Array(signature));
  const response = await fetch(OAUTH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.access_token) throw new BackendError(503, "Cloudflare could not authenticate with Firebase. Check the Firebase service account permissions.");
  googleAccessToken = result.access_token;
  googleAccessTokenExpiresAt = Date.now() + Number(result.expires_in || 3600) * 1000;
  return googleAccessToken;
}

function databasePath(path: string) {
  const clean = path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  const databaseUrl = envValue("FIREBASE_DATABASE_URL").replace(/\/$/, "");
  return databaseUrl + (clean ? "/" + clean : "") + ".json";
}

async function dbRequest(path: string, method = "GET", value?: unknown, query?: Record<string, string>, etag = false, ifMatch?: string | null) {
  const url = new URL(databasePath(path));
  for (const [key, item] of Object.entries(query || {})) url.searchParams.set(key, item);
  const headers: Record<string, string> = { Authorization: "Bearer " + await getGoogleAccessToken() };
  if (etag) headers["X-Firebase-ETag"] = "true";
  if (ifMatch) headers["If-Match"] = ifMatch;
  if (value !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(url, {
    method,
    headers,
    ...(value !== undefined ? { body: JSON.stringify(value) } : {}),
  });
  if (response.status === 412) return { conflict: true, etag: response.headers.get("ETag"), value: null };
  const responseText = response.status === 204 ? "" : await response.text();
  let parsed: any = null;
  try { parsed = responseText ? JSON.parse(responseText) : null; } catch { parsed = null; }
  if (!response.ok) {
    // Keep request diagnostics useful without exposing user IDs, query values, or payloads.
    const safePath = path.split("/").filter(Boolean)[0] || "(root)";
    const firebaseError = parsed && typeof parsed === "object" && typeof parsed.error === "string"
      ? parsed.error.slice(0, 180)
      : responseText.slice(0, 180).replace(/\s+/g, " ") || "unavailable";
    console.error("Firebase Realtime Database request failed:", JSON.stringify({ method, path: safePath, status: response.status, error: firebaseError }));
    throw new FirebaseHttpError(response.status, response.status === 401 || response.status === 403 ? 503 : 502, "The MDI data service could not complete that action. Check the Firebase service account access.");
  }
  return { conflict: false, etag: response.headers.get("ETag"), value: parsed };
}

async function read(path: string, query?: Record<string, string>) {
  return (await dbRequest(path, "GET", undefined, query)).value;
}
async function write(path: string, value: unknown) {
  await dbRequest(path, value === null ? "DELETE" : "PUT", value === null ? undefined : value);
}
async function patch(updates: Record<string, unknown>) {
  try {
    await dbRequest("", "PATCH", updates);
    return;
  } catch (error) {
    // The Firebase endpoint can return Cloudflare's 530 for multi-location PATCHes
    // sent to the database root. Narrow the update to each top-level collection.
    if (!(error instanceof FirebaseHttpError) || error.upstreamStatus !== 530) throw error;
  }

  const groups = new Map<string, Record<string, unknown>>();
  for (const [fullPath, value] of Object.entries(updates)) {
    const parts = fullPath.split("/").filter(Boolean);
    const root = parts.shift();
    if (!root) throw new BackendError(400, "A database update path is required.");
    if (parts.length === 0) {
      await write(root, value);
      continue;
    }
    const group = groups.get(root) || {};
    group[parts.join("/")] = value;
    groups.set(root, group);
  }
  for (const [root, group] of groups) {
    await dbRequest(root, "PATCH", group);
  }
}
async function transaction(path: string, transform: (current: any) => any) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const loaded = await dbRequest(path, "GET", undefined, undefined, true);
    if (!loaded.etag) throw new BackendError(502, "Firebase could not safely lock this update. Please retry.");
    const next = transform(loaded.value);
    if (next === undefined) return { committed: false, value: loaded.value };
    const saved = await dbRequest(path, next === null ? "DELETE" : "PUT", next === null ? undefined : next, undefined, false, loaded.etag);
    if (saved.conflict) continue;
    return { committed: true, value: next };
  }
  throw new BackendError(409, "This record is being updated. Please retry in a moment.");
}

async function lookupUser(uid: string) {
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/projects/" + encodeURIComponent(envValue("FIREBASE_PROJECT_ID")) + "/accounts:lookup", {
    method: "POST",
    headers: { Authorization: "Bearer " + await getGoogleAccessToken(), "Content-Type": "application/json" },
    body: JSON.stringify({ localId: [uid] }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.users?.[0]) throw new BackendError(401, "Your MDI account could not be verified.");
  const user = result.users[0];
  if (user.disabled === true) throw new BackendError(401, "This MDI account is disabled.");
  let customClaims: Record<string, unknown> = {};
  try { customClaims = user.customAttributes ? JSON.parse(user.customAttributes) : {}; } catch { customClaims = {}; }
  return { ...user, customClaims };
}

async function setCustomClaims(uid: string, claims: Record<string, unknown>) {
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/projects/" + encodeURIComponent(envValue("FIREBASE_PROJECT_ID")) + "/accounts:update", {
    method: "POST",
    headers: { Authorization: "Bearer " + await getGoogleAccessToken(), "Content-Type": "application/json" },
    body: JSON.stringify({ localId: uid, customAttributes: JSON.stringify(claims) }),
  });
  if (!response.ok) {
    console.error("Firebase Auth custom claims update failed:", response.status);
    throw new BackendError(503, "Firebase could not update your plan access. No plan activation was saved.");
  }
}

function razorpayApiCredentials() {
  const keyId = envValue("RAZORPAY_KEY_ID");
  const keySecret = envValue("RAZORPAY_KEY_SECRET");
  if (!keyId || !keySecret) {
    throw new BackendError(503, "Razorpay checkout is not configured yet. Add the API key ID and API key secret to Cloudflare Worker secrets.");
  }
  return { keyId, keySecret };
}

function razorpayCredentials() {
  const { keyId, keySecret } = razorpayApiCredentials();
  const webhookSecret = envValue("RAZORPAY_WEBHOOK_SECRET");
  if (!webhookSecret) throw new BackendError(503, "Razorpay subscription webhooks are not configured yet. Add the webhook secret to Cloudflare Worker secrets.");
  return { keyId, keySecret, webhookSecret };
}

async function razorpayApi(path: string, method: "GET" | "POST", body?: Record<string, unknown>) {
  const { keyId, keySecret } = razorpayApiCredentials();
  const response = await fetch("https://api.razorpay.com/v1" + path, {
    method,
    headers: {
      Authorization: "Basic " + btoa(keyId + ":" + keySecret),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("Razorpay API request failed:", method, path, response.status);
    throw new BackendError(502, "Razorpay could not start or verify the subscription. Check the payment account setup and try again.");
  }
  return result;
}

const EARLY_ACCESS_FEATURES = new Set(["founder-connect", "team-applications", "messaging", "workspace", "events-mentoring", "mvp-support", "mentor-sessions", "funding-resources"]);
const EARLY_ACCESS_OPTIONALS = new Set(["notion-workspace", "coworking-space"]);

async function createMdiEarlyAccessOrder(uid: string, data: any) {
  const name = text(data.name, 100);
  const email = text(data.email, 254).toLowerCase();
  const phone = text(data.phone, 24);
  const startupCategory = text(data.startupCategory, 60);
  const stage = text(data.stage, 40);
  const features = Array.isArray(data.features) ? [...new Set(data.features.map((item: unknown) => text(item, 40)))].filter((item: string) => EARLY_ACCESS_FEATURES.has(item)).slice(0, 8) : [];
  const optionalFeatures = Array.isArray(data.optionalFeatures) ? [...new Set(data.optionalFeatures.map((item: unknown) => text(item, 40)))].filter((item: string) => EARLY_ACCESS_OPTIONALS.has(item)).slice(0, 2) : [];
  if (name.length < 2 || !/^\+?[0-9 ().-]{8,24}$/.test(phone) || !/^\S+@\S+\.\S+$/.test(email) || !startupCategory || !stage || !features.length) {
    throw new BackendError(400, "Enter your contact details and startup context, then choose at least one MDI feature.");
  }
  if (stage !== "idea" && stage !== "building" && stage !== "launched") throw new BackendError(400, "Choose a valid startup stage.");
  const registrationId = uid;
  const recordPath = "mdiEarlyAccessRegistrations/" + registrationId;
  const existing = await read(recordPath);
  if (existing?.paymentStatus === "paid") throw new BackendError(409, "This early-access registration has already been paid.");
  const now = Date.now();
  const record = {
    uid, name, email, phone, startupCategory, stage, features, optionalFeatures,
    extraFeatures: text(data.extraFeatures, 1600), amountPaise: 200, amountInr: 2, currency: "INR",
    paymentStatus: "feedback_saved", createdAt: Number(existing?.createdAt || now), updatedAt: now,
  };
  await write(recordPath, record);
  const { keyId } = razorpayApiCredentials();
  const order = await razorpayApi("/orders", "POST", {
    amount: 200, currency: "INR", receipt: "mdi-early-" + uid.slice(0, 20),
    notes: { mdi_purpose: "optional_early_access", firebase_uid: uid },
  });
  if (!order?.id) throw new BackendError(502, "Razorpay did not return an order for the ₹2 payment.");
  await write(recordPath, { ...record, razorpayOrderId: String(order.id), paymentStatus: "awaiting_payment", updatedAt: Date.now() });
  return { registrationId, orderId: String(order.id), amount: 200, currency: "INR", keyId, name, email };
}

async function verifyMdiEarlyAccessPayment(uid: string, data: any) {
  const registrationId = requireId(data.registrationId, "registration");
  const orderId = text(data.orderId, 100);
  const paymentId = text(data.paymentId, 100);
  const signature = text(data.signature, 256).toLowerCase();
  const recordPath = "mdiEarlyAccessRegistrations/" + registrationId;
  const record = await read(recordPath);
  if (!record || record.uid !== uid || record.razorpayOrderId !== orderId || !paymentId) throw new BackendError(403, "This payment does not match your saved registration.");
  if (record.paymentStatus === "paid") return { paid: true, message: "Your ₹2 early-access registration is saved." };
  const { keySecret } = razorpayApiCredentials();
  const expectedSignature = await hmacHex(keySecret, orderId + "|" + paymentId);
  if (!constantTimeEqual(expectedSignature, signature)) throw new BackendError(400, "Razorpay could not verify this payment. Your feedback remains saved.");
  const payment = await razorpayApi("/payments/" + encodeURIComponent(paymentId), "GET");
  if (payment.order_id !== orderId || Number(payment.amount) !== 200 || payment.currency !== "INR") throw new BackendError(400, "The payment details did not match the ₹2 early-access order.");
  if (payment.status !== "captured") throw new BackendError(409, "Payment is still being confirmed. Your feedback is saved; refresh and retry shortly.");
  await write(recordPath, { ...record, paymentStatus: "paid", razorpayPaymentId: paymentId, discountPercent: 20, paidAt: Date.now(), updatedAt: Date.now() });
  await sendMdiEmail(record.email, "You're pre-registered: 20% off MDI", `Hi ${record.name},\n\nThanks for pre-registering with MILLION DOLLAR IDEA. Your ₹2 payment is confirmed (payment ID ${paymentId}).\n\nYou've locked in 20% off your first MDI subscription. We'll email you when plans open, and the discount will be applied to this account (${record.email}).`, "https://milliondollaridea.online/pre-register.html", "View your pre-registration");
  return { paid: true, message: "Your ₹2 pre-registration is complete. You’ve locked in 20% off your first MDI subscription when plans launch." };
}

async function getMdiEarlyAccessStatus(uid: string) {
  const record = await read("mdiEarlyAccessRegistrations/" + uid);
  if (!record) return { status: "none" };
  return { status: record.paymentStatus === "paid" ? "paid" : "pending", name: text(record.name, 100), email: text(record.email, 254), paidAt: Number(record.paidAt) || null, discountPercent: record.paymentStatus === "paid" ? Number(record.discountPercent) || 20 : 20 };
}

// ── Funding applications: ₹500 non-refundable fee → application form → screening meet → MDI decision ──
// Records live at mdiFundingApplications/{uid}; database rules deny all client access, so only this Worker reads or writes them.
const FUNDING_FEE_PAISE = 50000;
const FUNDING_MONEY_RANGES = new Set(["under-5l", "5-10l", "10-25l", "25-50l", "50l-1cr", "1cr-plus"]);
const FUNDING_SECTORS = new Set(["AI & data", "Software & SaaS", "Finance & fintech", "Healthcare & biotech", "Education & learning", "Consumer & retail", "Climate & energy", "Food & agriculture", "Media & entertainment", "Mobility & logistics", "Manufacturing & hardware", "Real estate & construction", "Professional services", "Other"]);
const FUNDING_STAGES = new Set(["idea", "mvp", "early-revenue", "growing"]);
const FUNDING_LINK = "https://milliondollaridea.online/funding-apply.html";

function fundingHttpsUrl(value: unknown) {
  const raw = text(value, 500);
  if (!raw) return "";
  try { const url = new URL(raw); return url.protocol === "https:" ? url.href : ""; } catch { return ""; }
}

function fundingPublicView(record: any) {
  if (!record) return { status: "none" };
  return {
    status: text(record.status, 40) || "none",
    founderName: text(record.founderName, 100), email: text(record.email, 254), startupName: text(record.startupName, 120),
    phone: text(record.phone, 24), paidAt: Number(record.paidAt) || null, submittedAt: Number(record.submittedAt) || null,
    meetAt: Number(record.meetAt) || null, meetLink: text(record.meetLink, 500), decision: text(record.decision, 20) || null,
    decisionNote: text(record.decisionNote, 1200), application: record.application || null,
  };
}

async function createMdiFundingApplicationOrder(uid: string, data: any) {
  const founderName = text(data.founderName, 100);
  const email = text(data.email, 254).toLowerCase();
  const phone = text(data.phone, 24);
  const startupName = text(data.startupName, 120);
  if (founderName.length < 2 || !/^\S+@\S+\.\S+$/.test(email) || !/^\+?[0-9 ().-]{8,24}$/.test(phone) || startupName.length < 2) {
    throw new BackendError(400, "Enter your name, email, phone number and startup name.");
  }
  if (data.acceptFee !== true) throw new BackendError(400, "Confirm that the ₹500 application fee is non-refundable.");
  const recordPath = "mdiFundingApplications/" + uid;
  const existing = await read(recordPath);
  if (existing && existing.status !== "awaiting_payment") return fundingPublicView(existing);
  const { keyId } = razorpayApiCredentials();
  if (existing?.razorpayOrderId) {
    const recovered = await recoverFundingPayment(uid, existing);
    if (recovered.status !== "awaiting_payment") return fundingPublicView(recovered);
  }
  const now = Date.now();
  let orderId = existing?.razorpayOrderId;
  if (!orderId) {
    const order = await razorpayApi("/orders", "POST", {
      amount: FUNDING_FEE_PAISE, currency: "INR", receipt: "mdi-fund-" + uid.slice(0, 20),
      notes: { mdi_purpose: "funding_application_fee", firebase_uid: uid },
    });
    if (!order?.id) throw new BackendError(502, "Razorpay did not return an application order.");
    orderId = String(order.id);
  }
  const saved = await transaction(recordPath, current => {
    if (current && current.status !== "awaiting_payment") return undefined;
    return {
      ...current, uid, founderName, email, phone, startupName, amountPaise: FUNDING_FEE_PAISE, currency: "INR", feeRefundable: false,
      status: "awaiting_payment", razorpayOrderId: current?.razorpayOrderId || orderId, createdAt: Number(current?.createdAt || now), updatedAt: now,
    };
  });
  const record = saved.value;
  if (record.status !== "awaiting_payment") return fundingPublicView(record);
  return { orderId: record.razorpayOrderId, amount: FUNDING_FEE_PAISE, currency: "INR", keyId, founderName: record.founderName, email: record.email };
}

function matchesFundingPayment(payment: any, orderId: string) {
  return payment?.order_id === orderId && Number(payment.amount) === FUNDING_FEE_PAISE && payment.currency === "INR";
}

async function settleFundingPayment(uid: string, orderId: string, paymentId: string) {
  const now = Date.now();
  const settled = await transaction("mdiFundingApplications/" + uid, current => {
    if (!current || current.uid !== uid || current.razorpayOrderId !== orderId || current.status !== "awaiting_payment") return undefined;
    return { ...current, status: "form_pending", razorpayPaymentId: paymentId, paidAt: now, updatedAt: now };
  });
  const record = settled.value;
  if (!record || record.razorpayOrderId !== orderId) throw new BackendError(409, "Your application changed. Refresh and check your payment status.");
  if (settled.committed) {
    await sendMdiEmail(record.email, "MDI funding: payment received, finish your application", `Hi ${record.founderName},\n\nYour ₹500 MDI funding application fee is confirmed (payment ID ${paymentId}). This fee is non-refundable.\n\nComplete your application for ${record.startupName} to receive a screening meet date.`, FUNDING_LINK, "Finish your application");
  }
  return record;
}

async function recoverFundingPayment(uid: string, record: any) {
  if (record?.status !== "awaiting_payment" || !record.razorpayOrderId) return record;
  const orderId = record.razorpayOrderId;
  const result = await razorpayApi("/orders/" + encodeURIComponent(orderId) + "/payments", "GET");
  const captured = (result.items || []).find((payment: any) => payment.status === "captured" && matchesFundingPayment(payment, orderId));
  return captured ? settleFundingPayment(uid, orderId, String(captured.id)) : record;
}

async function verifyMdiFundingApplicationPayment(uid: string, data: any) {
  const orderId = text(data.orderId, 100);
  const paymentId = text(data.paymentId, 100);
  const signature = text(data.signature, 256).toLowerCase();
  const recordPath = "mdiFundingApplications/" + uid;
  const record = await read(recordPath);
  if (!record || record.uid !== uid || record.razorpayOrderId !== orderId || !paymentId) throw new BackendError(403, "This payment does not match your funding application.");
  if (record.status !== "awaiting_payment") return fundingPublicView(record);
  const { keySecret } = razorpayApiCredentials();
  const expectedSignature = await hmacHex(keySecret, orderId + "|" + paymentId);
  if (!constantTimeEqual(expectedSignature, signature)) throw new BackendError(400, "Razorpay could not verify this payment.");
  const payment = await razorpayApi("/payments/" + encodeURIComponent(paymentId), "GET");
  if (!matchesFundingPayment(payment, orderId)) throw new BackendError(400, "The payment details did not match the ₹500 application order.");
  if (payment.status !== "captured") throw new BackendError(409, "Payment is still being confirmed. Refresh and retry shortly.");
  return fundingPublicView(await settleFundingPayment(uid, orderId, paymentId));
}

async function submitMdiFundingApplication(uid: string, data: any) {
  const recordPath = "mdiFundingApplications/" + uid;
  const record = await read(recordPath);
  if (!record || record.status === "awaiting_payment") throw new BackendError(402, "Pay the ₹500 application fee before submitting the form.");
  if (record.status !== "form_pending") return fundingPublicView(record);
  const application = {
    startupName: text(data.startupName, 120),
    oneLiner: text(data.oneLiner, 160),
    sector: text(data.sector, 60),
    stage: text(data.stage, 30),
    raiseRange: text(data.raiseRange, 20),
    city: text(data.city, 80),
    problem: text(data.problem, 800),
    traction: text(data.traction, 800),
    team: text(data.team, 800),
    useOfFunds: text(data.useOfFunds, 800),
    solution: text(data.solution, 1200),
    customer: text(data.customer, 800),
    founderFit: text(data.founderFit, 1200),
    commitment: text(data.commitment, 120),
    companyStatus: text(data.companyStatus, 120),
    ownership: text(data.ownership, 800),
    market: text(data.market, 1200),
    competitors: text(data.competitors, 1000),
    businessModel: text(data.businessModel, 1000),
    metrics: text(data.metrics, 800),
    priorFunding: text(data.priorFunding, 800),
    milestones: text(data.milestones, 1000),
    demoUrl: fundingHttpsUrl(data.demoUrl),
    founderVideoUrl: fundingHttpsUrl(data.founderVideoUrl),
    deckUrl: fundingHttpsUrl(data.deckUrl),
    websiteUrl: fundingHttpsUrl(data.websiteUrl),
  };
  if (application.startupName.length < 2 || application.oneLiner.length < 10) throw new BackendError(400, "Add your startup name and a one-line description (at least 10 characters).");
  if (!FUNDING_SECTORS.has(application.sector)) throw new BackendError(400, "Choose your startup's sector.");
  if (!FUNDING_STAGES.has(application.stage)) throw new BackendError(400, "Choose your startup's stage.");
  if (!FUNDING_MONEY_RANGES.has(application.raiseRange)) throw new BackendError(400, "Choose how much you are raising.");
  if (application.problem.length < 30 || application.team.length < 20 || application.useOfFunds.length < 20) throw new BackendError(400, "Describe the problem, your team and how you'll use the funds.");
  if (text(data.deckUrl, 500) && !application.deckUrl) throw new BackendError(400, "The pitch deck link must start with https://.");
  if (text(data.websiteUrl, 500) && !application.websiteUrl) throw new BackendError(400, "The website link must start with https://.");
  if (text(data.demoUrl, 500) && !application.demoUrl) throw new BackendError(400, "The demo link must start with https://.");
  if (text(data.founderVideoUrl, 500) && !application.founderVideoUrl) throw new BackendError(400, "The founder video link must start with https://.");
  if (data.consentShare !== true) throw new BackendError(400, "Agree that MDI may share your startup profile with partner VC firms.");
  const now = Date.now();
  const saved = await transaction(recordPath, current => current?.status === "form_pending"
    ? { ...current, startupName: application.startupName, application, consentShareWithVcs: true, consentAt: now, status: "awaiting_meet", submittedAt: now, updatedAt: now }
    : undefined);
  const updated = saved.value;
  if (!updated || updated.status === "awaiting_payment") throw new BackendError(402, "Your payment is not confirmed.");
  if (!saved.committed) return fundingPublicView(updated);
  await sendMdiEmail(record.email, "MDI funding: application received", `Hi ${record.founderName},\n\nWe've received the funding application for ${application.startupName}.\n\nWe'll email you a date and video link for your screening meet. After the meet, we'll tell you whether your startup was selected for introductions to VC firms.`, FUNDING_LINK, "View your application");
  return fundingPublicView(updated);
}

async function getMdiFundingApplication(uid: string) {
  const record = await read("mdiFundingApplications/" + uid);
  return fundingPublicView(await recoverFundingPayment(uid, record));
}

async function adminListFundingApplications(admin: { uid: string; email: string }) {
  const records = await read("mdiFundingApplications") || {};
  const applications = Object.entries(records)
    .map(([id, record]: [string, any]) => ({ id, ...fundingPublicView(record), phone: text(record?.phone, 24), createdAt: Number(record?.createdAt) || 0 }))
    .filter((item) => item.status !== "awaiting_payment")
    .sort((a, b) => (b.submittedAt || b.paidAt || 0) - (a.submittedAt || a.paidAt || 0));
  return { applications, viewer: admin.email };
}

async function adminFundingApplicationAction(admin: { uid: string; email: string }, data: any) {
  const applicantUid = requireId(data.applicantUid, "applicant");
  const operation = text(data.operation, 20);
  const recordPath = "mdiFundingApplications/" + applicantUid;
  const record = await read(recordPath);
  if (!record) throw new BackendError(404, "Funding application not found.");
  const now = Date.now();
  if (operation === "schedule_meet") {
    if (!["awaiting_meet", "meet_scheduled"].includes(record.status)) throw new BackendError(409, "Only submitted applications can be scheduled.");
    const meetAt = Number(data.meetAt);
    const meetLink = fundingHttpsUrl(data.meetLink);
    if (!Number.isFinite(meetAt) || meetAt < now) throw new BackendError(400, "Choose a meet date and time in the future.");
    if (!meetLink) throw new BackendError(400, "Add an https:// video call link for the meet.");
    const updated = { ...record, status: "meet_scheduled", meetAt, meetLink, updatedAt: now };
    await write(recordPath, updated);
    await writeAdminAudit(admin, "funding_schedule_meet", "funding_application", applicantUid, { meetAt });
    const when = new Intl.DateTimeFormat("en-IN", { dateStyle: "full", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(meetAt));
    await sendMdiEmail(record.email, "MDI funding: your screening meet is scheduled", `Hi ${record.founderName},\n\nYour screening meet for ${record.startupName} is on ${when} (India time).\n\nJoin here: ${meetLink}\n\nBring a short walkthrough of the problem, your traction and what you're raising.`, FUNDING_LINK, "View your application");
    return fundingPublicView(updated);
  }
  if (operation === "decide") {
    if (record.status !== "meet_scheduled") throw new BackendError(409, "Record a decision only after the meet is scheduled.");
    const decision = text(data.decision, 20);
    if (decision !== "selected" && decision !== "not_selected") throw new BackendError(400, "Choose selected or not selected.");
    const decisionNote = text(data.decisionNote, 1200);
    const updated = { ...record, status: "decided", decision, decisionNote, decidedAt: now, decidedBy: admin.uid, updatedAt: now };
    await write(recordPath, updated);
    await writeAdminAudit(admin, "funding_decision", "funding_application", applicantUid, { decision });
    const body = decision === "selected"
      ? `Hi ${record.founderName},\n\nGood news: ${record.startupName} has been selected. We'll introduce your startup to VC firms that match your sector, stage and raise, and we'll keep you posted on every introduction.${decisionNote ? "\n\nNotes from the meet: " + decisionNote : ""}`
      : `Hi ${record.founderName},\n\nThank you for joining the screening meet. ${record.startupName} was not selected for direct introductions this time.\n\nAs promised when you applied, we'll still share a short profile of your startup with the VC firms in MDI's network, so it stays visible to them.${decisionNote ? "\n\nNotes from the meet: " + decisionNote : ""}`;
    await sendMdiEmail(record.email, decision === "selected" ? "MDI funding: you've been selected" : "MDI funding: your application result", body, FUNDING_LINK, "View your application");
    return fundingPublicView(updated);
  }
  throw new BackendError(400, "Unknown funding application action.");
}

async function hmacHex(secret: string, value: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left: string, right: string) {
  if (!left || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

async function razorpayPlanId(planCode: string, priceInr: number) {
  const catalogPath = "mdiRazorpayPlanCatalog/" + planCode;
  const existing = await read(catalogPath);
  if (existing?.planId && Number(existing.priceInr) === priceInr) return String(existing.planId);
  const lockPath = "mdiRazorpayPlanLocks/" + planCode;
  const lockId = crypto.randomUUID();
  const lock = await transaction(lockPath, (current) => !current || Date.now() - Number(current.createdAt || 0) > 120000
    ? { lockId, createdAt: Date.now() }
    : undefined);
  if (!lock.committed) {
    const plan = await read(catalogPath);
    if (plan?.planId) return String(plan.planId);
    throw new BackendError(409, "The plan is being prepared for checkout. Wait a moment and try again.");
  }
  try {
    const latest = await read(catalogPath);
    if (latest?.planId && Number(latest.priceInr) === priceInr) return String(latest.planId);
    const plan = PLANS[planCode];
    const created = await razorpayApi("/plans", "POST", {
      period: "monthly",
      interval: 1,
      item: {
        name: "MDI " + plan.name,
        description: plan.name + " monthly team subscription",
        amount: priceInr * 100,
        currency: "INR",
      },
      notes: { mdi_plan_code: planCode },
    });
    if (!created.id) throw new BackendError(502, "Razorpay did not return a plan ID.");
    await write(catalogPath, { planId: String(created.id), planCode, priceInr, currency: "INR", createdAt: Date.now() });
    return String(created.id);
  } finally {
    await transaction(lockPath, (current) => current?.lockId === lockId ? null : current).catch(() => {});
  }
}

async function startRazorpaySubscription(uid: string, data: any) {
  const planCode = text(data.planCode, 32).toLowerCase();
  if (!Object.hasOwn(TEAM_SEATS, planCode)) throw new BackendError(400, "Choose one of the four monthly team plans.");
  razorpayCredentials();
  const [user, profile, membership, catalogPlan] = await Promise.all([
    lookupUser(uid), read("mdiProfiles/" + uid), read("mdiMemberships/" + uid), read("mdiPlanCatalog/" + planCode),
  ]);
  if (profile?.isFounder !== true || !profile?.onboardingComplete) {
    throw new BackendError(403, "Only founders with a completed profile can subscribe to a team plan.");
  }
  if (hasPlanAccess(user.customClaims) && membershipIsCurrent(membership) && membership.planCode === planCode) {
    return { alreadyActive: true, planCode };
  }
  if (membership?.paymentProvider === "razorpay" && membershipIsCurrent(membership) && membership.planCode !== planCode) {
    throw new BackendError(409, "A paid Razorpay subscription is already active. Cancel or finish that subscription before changing plans; overlapping subscriptions are not allowed.");
  }
  const existingPlan = hasPlanAccess(user.customClaims) ? user.customClaims.mdiPaidPlan : membershipIsCurrent(membership) ? membership.planCode : null;
  if (PLAN_ORDER.indexOf(existingPlan) > PLAN_ORDER.indexOf(planCode) && PLAN_ORDER.includes(existingPlan)) {
    throw new BackendError(409, "MDI plans can only be upgraded, not downgraded.");
  }
  if (catalogPlan?.enabled === false) throw new BackendError(409, "This plan is currently unavailable. Choose another MDI plan.");
  const priceInr = Number.isSafeInteger(Number(catalogPlan?.priceInr)) ? Number(catalogPlan.priceInr) : PLANS[planCode].listPriceInr;
  if (priceInr < 1 || priceInr > 10000000) throw new BackendError(409, "This plan is not configured with a billable monthly price.");
  const pending = await read("mdiRazorpayPendingSubscriptions/" + uid);
  if (pending?.status === "created" && Date.now() - Number(pending.createdAt || 0) < 30 * 60 * 1000) {
    throw new BackendError(409, "You already have a checkout in progress. Finish it or wait 30 minutes before starting another.");
  }
  const planId = await razorpayPlanId(planCode, priceInr);
  const subscription = await razorpayApi("/subscriptions", "POST", {
    plan_id: planId,
    total_count: 120,
    quantity: 1,
    customer_notify: false,
    notes: { mdi_uid: uid, mdi_plan_code: planCode },
  });
  if (!subscription.id) throw new BackendError(502, "Razorpay did not return a subscription ID.");
  const record = {
    subscriptionId: String(subscription.id),
    subscriberUid: uid,
    planCode,
    planName: PLANS[planCode].name,
    planId,
    listPriceInr: priceInr,
    currency: "INR",
    billingCycle: "monthly",
    teamSeatLimit: TEAM_SEATS[planCode],
    seatLimitIncludesFounder: true,
    paymentProvider: "razorpay",
    paymentStatus: "pending",
    status: "created",
    renewalStatus: "pending_authorization",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await patch({
    ["mdiRazorpaySubscriptionIndex/" + subscription.id]: record,
    ["mdiRazorpayPendingSubscriptions/" + uid]: record,
  });
  const { keyId } = razorpayCredentials();
  return {
    subscriptionId: String(subscription.id),
    keyId,
    name: "MILLION DOLLAR IDEA",
    description: PLANS[planCode].name + " · monthly team subscription",
    planCode,
    amountInr: priceInr,
    prefill: { name: text(profile.displayName || user.displayName || "", 80), email: text(user.email || "", 254) },
  };
}

async function verifyRazorpaySubscription(uid: string, data: any) {
  const subscriptionId = requireId(data.subscriptionId, "subscription");
  const paymentId = requireId(data.paymentId, "payment");
  const signature = text(data.signature, 256).toLowerCase();
  const record = await read("mdiRazorpaySubscriptionIndex/" + subscriptionId);
  if (!record || record.subscriberUid !== uid) throw new BackendError(403, "This checkout does not belong to your account.");
  const { keySecret } = razorpayCredentials();
  const expected = await hmacHex(keySecret, paymentId + "|" + subscriptionId);
  if (!constantTimeEqual(expected, signature)) throw new BackendError(403, "Razorpay could not verify this payment confirmation.");
  const payment = await razorpayApi("/payments/" + encodeURIComponent(paymentId), "GET");
  const subscription = await razorpayApi("/subscriptions/" + encodeURIComponent(subscriptionId), "GET");
  if (payment.subscription_id !== subscriptionId || subscription.id !== subscriptionId || subscription.plan_id !== record.planId) {
    throw new BackendError(409, "This payment does not match the selected MDI plan.");
  }
  const current = await read("mdiRazorpaySubscriptionIndex/" + subscriptionId);
  await write("mdiRazorpaySubscriptionIndex/" + subscriptionId, {
    ...current,
    checkoutPaymentId: paymentId,
    checkoutVerifiedAt: Date.now(),
    checkoutPaymentStatus: text(payment.status, 32),
    status: current?.status === "active" ? "active" : text(subscription.status || "pending", 32),
    updatedAt: Date.now(),
  });
  const latest = await read("mdiMemberships/" + uid);
  const active = latest?.paymentProvider === "razorpay" && latest?.subscriptionId === subscriptionId && membershipIsCurrent(latest);
  return { verified: true, active, planCode: record.planCode, planName: record.planName };
}

async function getRazorpaySubscriptionStatus(uid: string, data: any) {
  const subscriptionId = requireId(data.subscriptionId, "subscription");
  const record = await read("mdiRazorpaySubscriptionIndex/" + subscriptionId);
  if (!record || record.subscriberUid !== uid) throw new BackendError(403, "This subscription does not belong to your account.");
  return { status: record.status, paymentStatus: record.paymentStatus, planCode: record.planCode, planName: record.planName };
}

function getRazorpayReadiness() {
  try {
    razorpayCredentials();
    return { configured: true };
  } catch {
    return { configured: false };
  }
}

async function getMdiBillingStatus(uid: string) {
  let membership = await read("mdiMemberships/" + uid);
  if (!membership) return { membership: null };
  if (membership.status === "active" && membership.billingCycle === "monthly" && membership.activationSource === "coupon"
      && !Number(membership.currentPeriodEnd || membership.deadlineAt)) {
    const start = Number(membership.currentPeriodStart || membership.startedAt || membership.createdAt) || Date.now();
    const deadlineAt = addCalendarMonth(start);
    membership = { ...membership, currentPeriodStart: start, currentPeriodEnd: deadlineAt, deadlineAt, updatedAt: Date.now() };
    await write("mdiMemberships/" + uid, membership);
    const account = await lookupUser(uid);
    if (account.customClaims.mdiPaidMember === true && account.customClaims.mdiPaidPlan === membership.planCode) {
      await setCustomClaims(uid, planClaims(account.customClaims, membership.planCode, deadlineAt, "coupon"));
    }
  }
  const membershipStatus = membershipIsCurrent(membership) ? membership.status
    : membership.status === "active" && Number(membership.currentPeriodEnd || membership.deadlineAt) <= Date.now() ? "expired" : membership.status;
  return { membership: {
    planCode: membership.planCode,
    planName: membership.planName,
    status: membershipStatus,
    renewalStatus: membership.renewalStatus,
    billingCycle: membership.billingCycle,
    listPriceInr: membership.listPriceInr,
    currentPeriodEnd: membership.currentPeriodEnd || null,
    deadlineAt: membership.deadlineAt || membership.currentPeriodEnd || null,
    cancelAt: membership.cancelAt || null,
    subscriptionId: membership.subscriptionId,
    paymentProvider: membership.paymentProvider || membership.activationSource || "unknown",
  } };
}

async function expireDuePlanMemberships() {
  const now = Date.now();
  const due = await read("mdiMemberships", {
    orderBy: JSON.stringify("currentPeriodEnd"),
    endAt: JSON.stringify(now),
    limitToFirst: "500",
  });
  for (const [uid, sourceMembership] of Object.entries(due || {}) as [string, any][]) {
    let membership = sourceMembership;
    if (membership?.status === "active" && membership.billingCycle === "monthly" && membership.activationSource === "coupon"
        && !Number(membership.currentPeriodEnd || membership.deadlineAt)) {
      const start = Number(membership.currentPeriodStart || membership.startedAt || membership.createdAt) || now;
      const deadlineAt = addCalendarMonth(start);
      membership = { ...membership, currentPeriodStart: start, currentPeriodEnd: deadlineAt, deadlineAt, updatedAt: now };
      await write("mdiMemberships/" + uid, membership);
      const account = await lookupUser(uid);
      if (account.customClaims.mdiPaidMember === true && account.customClaims.mdiPaidPlan === membership.planCode) {
        await setCustomClaims(uid, planClaims(account.customClaims, membership.planCode, deadlineAt, "coupon"));
      }
    }
    if (!uid || membership?.status !== "active" || !Number(membership.currentPeriodEnd || membership.deadlineAt) || Number(membership.currentPeriodEnd || membership.deadlineAt) > now) continue;
    try {
      const subscriptionId = text(membership.subscriptionId, 128);
      if (membership.paymentProvider === "razorpay" && subscriptionId) {
        // Confirm the provider's latest period before expiring. A delayed webhook
        // must never cut off a renewal that Razorpay has already extended.
        let subscription: any;
        try {
          subscription = await razorpayApi("/subscriptions/" + encodeURIComponent(subscriptionId), "GET");
        } catch (error) {
          console.error("Plan expiry check deferred because Razorpay could not be reached:", error instanceof Error ? error.message : "unknown error");
          continue;
        }
        const providerEnd = Number(subscription?.current_end || 0) * 1000;
        if (providerEnd > now) {
          const updated = { ...membership, currentPeriodEnd: providerEnd, deadlineAt: providerEnd, providerStatus: text(subscription.status || membership.providerStatus || "active", 32), updatedAt: now };
          const account = await lookupUser(uid);
          await setCustomClaims(uid, planClaims(account.customClaims, membership.planCode, providerEnd, "razorpay"));
          const teams = await read("mdiTeams", { orderBy: JSON.stringify("ownerUid"), equalTo: JSON.stringify(uid) });
          const updates: Record<string, unknown> = {
            ["mdiMemberships/" + uid]: updated,
            ["mdiRazorpaySubscriptionIndex/" + subscriptionId]: updated,
            ["mdiRazorpayPendingSubscriptions/" + uid]: updated,
          };
          for (const [teamId, team] of Object.entries(teams || {}) as [string, any][]) {
            if (team.planCode === membership.planCode && team.status !== "cancelled") updates["mdiTeams/" + teamId + "/planExpiresAt"] = providerEnd;
          }
          await patch(updates);
          continue;
        }
      }

      const account = await lookupUser(uid);
      const accountClaims = account.customClaims || {};
      const claimsStillMatch = accountClaims.mdiPaidMember === true && accountClaims.mdiPaidPlan === membership.planCode
        && (!Number(accountClaims.mdiPaidUntil) || Number(accountClaims.mdiPaidUntil) <= now);
      if (claimsStillMatch) {
        const claims = { ...accountClaims };
        delete claims.mdiPaidMember;
        delete claims.mdiPaidPlan;
        delete claims.mdiPaidUntil;
        delete claims.mdiPaymentProvider;
        await setCustomClaims(uid, claims);
      }
      const expired = { ...membership, status: "expired", renewalStatus: "expired", expiredAt: now, updatedAt: now };
      const updates: Record<string, unknown> = { ["mdiMemberships/" + uid]: expired };
      const historyPath = "mdiPlanHistory/" + uid + "/" + text(membership.subscriptionId, 128);
      if (membership.paymentProvider === "razorpay") {
        updates["mdiRazorpaySubscriptionIndex/" + membership.subscriptionId] = expired;
        updates["mdiRazorpayPendingSubscriptions/" + uid] = expired;
        updates[historyPath + "/expired"] = { ...expired, eventType: "expired" };
      } else {
        updates["mdiCouponRedemptions/" + uid] = expired;
        updates[historyPath] = { ...expired, eventType: "expired" };
      }
      const teams = await read("mdiTeams", { orderBy: JSON.stringify("ownerUid"), equalTo: JSON.stringify(uid) });
      for (const [teamId, team] of Object.entries(teams || {}) as [string, any][]) {
        if (team.planCode === membership.planCode && team.status === "active") {
          updates["mdiTeams/" + teamId + "/status"] = "inactive";
          updates["mdiTeams/" + teamId + "/expiredAt"] = now;
          updates["mdiTeams/" + teamId + "/updatedAt"] = now;
        }
      }
      await patch(updates);
    } catch (error) {
      console.error("A plan reached its deadline but could not be finalized:", JSON.stringify({ planCode: text(membership?.planCode, 32), error: error instanceof Error ? error.message : "unknown error" }));
    }
  }
}

async function cancelMdiRazorpaySubscription(uid: string) {
  const membership = await read("mdiMemberships/" + uid);
  if (!membership || membership.paymentProvider !== "razorpay" || !membershipIsCurrent(membership)) {
    throw new BackendError(409, "There is no active Razorpay subscription to cancel.");
  }
  if (membership.renewalStatus === "cancel_at_period_end") {
    return { requested: true, currentPeriodEnd: membership.currentPeriodEnd || null };
  }
  const subscriptionId = requireId(membership.subscriptionId, "subscription");
  const result = await razorpayApi("/subscriptions/" + encodeURIComponent(subscriptionId) + "/cancel", "POST", { cancel_at_cycle_end: true });
  const now = Date.now();
  const updated = {
    ...membership,
    renewalStatus: "cancel_at_period_end",
    cancelAt: Number(result?.ended_at || result?.current_end || membership.currentPeriodEnd || 0) * 1000 || membership.currentPeriodEnd || null,
    cancelRequestedAt: now,
    providerStatus: text(result?.status || membership.providerStatus || "active", 32),
    updatedAt: now,
  };
  await patch({
    ["mdiMemberships/" + uid]: updated,
    ["mdiRazorpaySubscriptionIndex/" + subscriptionId]: updated,
    ["mdiRazorpayPendingSubscriptions/" + uid]: updated,
  });
  return { requested: true, currentPeriodEnd: updated.currentPeriodEnd };
}

async function activateRazorpaySubscription(record: any, subscription: any, payment: any, eventId: string) {
  const uid = String(record.subscriberUid || "");
  const planCode = String(record.planCode || "");
  if (!uid || !Object.hasOwn(TEAM_SEATS, planCode) || subscription?.plan_id !== record.planId) return;
  const now = Date.now();
  const previousMembership = await read("mdiMemberships/" + uid);
  if (previousMembership?.paymentProvider === "razorpay" && membershipIsCurrent(previousMembership)
      && previousMembership.subscriptionId !== record.subscriptionId
      && Number(previousMembership.currentPeriodEnd || 0) > now) {
    console.warn("Ignoring an older Razorpay subscription event while another subscription remains active.");
    return;
  }
  const periodEnd = Number(subscription.current_end || 0) * 1000 || addCalendarMonth(now);
  const membership = {
    ...record,
    status: "active",
    paymentStatus: "paid",
    renewalStatus: "active",
    providerStatus: text(subscription.status || "active", 32),
    currentPeriodStart: Number(subscription.current_start || 0) * 1000 || null,
    currentPeriodEnd: periodEnd,
    deadlineAt: periodEnd,
    paidCount: Number(subscription.paid_count || 0),
    latestPaymentId: text(payment?.id || "", 128),
    amountPaidInr: Number(payment?.amount || 0) / 100,
    currency: text(payment?.currency || "INR", 3),
    startedAt: Number(subscription.start_at || 0) * 1000 || Number(record.createdAt) || now,
    updatedAt: now,
  };
  const user = await lookupUser(uid);
  await setCustomClaims(uid, planClaims(user.customClaims, planCode, periodEnd, "razorpay"));
  const ownedTeams = await read("mdiTeams", { orderBy: JSON.stringify("ownerUid"), equalTo: JSON.stringify(uid) });
  const updates: Record<string, unknown> = {
    ["mdiMemberships/" + uid]: membership,
    ["mdiRazorpaySubscriptionIndex/" + record.subscriptionId]: membership,
    ["mdiRazorpayPendingSubscriptions/" + uid]: membership,
    ["mdiPlanHistory/" + uid + "/" + record.subscriptionId + "/" + (eventId || "activated")]: {
      ...membership,
      eventType: previousMembership?.status === "active" ? "renewed_or_upgraded" : "activated",
      providerEventId: eventId,
    },
  };
  for (const [teamId, team] of Object.entries(ownedTeams || {}) as [string, any][]) {
    if (team.status !== "cancelled") {
      updates["mdiTeams/" + teamId + "/planCode"] = planCode;
      updates["mdiTeams/" + teamId + "/status"] = "active";
      updates["mdiTeams/" + teamId + "/planExpiresAt"] = periodEnd;
      updates["mdiTeams/" + teamId + "/updatedAt"] = now;
    }
  }
  await patch(updates);
  // A successful payment webhook is not marked processed until the founder's
  // unique startup code and team roster have been provisioned successfully.
  await createMdiTeam(uid, { planCode });
}

async function revokeRazorpayAccess(record: any, status: string, eventId: string) {
  const uid = String(record.subscriberUid || "");
  const membership = await read("mdiMemberships/" + uid);
  if (!uid || membership?.paymentProvider !== "razorpay" || membership?.subscriptionId !== record.subscriptionId) return;
  const user = await lookupUser(uid);
  const claims = { ...user.customClaims };
  delete claims.mdiPaidMember;
  delete claims.mdiPaidPlan;
  delete claims.mdiPaidUntil;
  delete claims.mdiPaymentProvider;
  const now = Date.now();
  await setCustomClaims(uid, claims);
  const inactive = { ...membership, status, providerStatus: status, renewalStatus: status, updatedAt: now };
  const ownedTeams = await read("mdiTeams", { orderBy: JSON.stringify("ownerUid"), equalTo: JSON.stringify(uid) });
  const updates: Record<string, unknown> = {
    ["mdiMemberships/" + uid]: inactive,
    ["mdiRazorpaySubscriptionIndex/" + record.subscriptionId]: inactive,
    ["mdiRazorpayPendingSubscriptions/" + uid]: inactive,
    ["mdiPlanHistory/" + uid + "/" + record.subscriptionId + "/" + (eventId || status)]: { ...inactive, eventType: status, providerEventId: eventId },
  };
  for (const [teamId, team] of Object.entries(ownedTeams || {}) as [string, any][]) {
    if (team.status !== "cancelled") {
      updates["mdiTeams/" + teamId + "/status"] = "inactive";
      updates["mdiTeams/" + teamId + "/updatedAt"] = now;
    }
  }
  await patch(updates);
}

async function handleRazorpayWebhook(request: Request) {
  const { webhookSecret } = razorpayCredentials();
  const raw = await request.text();
  const signature = request.headers.get("X-Razorpay-Signature") || "";
  const expected = await hmacHex(webhookSecret, raw);
  if (!constantTimeEqual(expected, signature.toLowerCase())) throw new BackendError(401, "Payment notification signature is invalid.");
  const body = JSON.parse(raw);
  const eventId = text(request.headers.get("X-Razorpay-Event-Id") || body.id || "", 128);
  const event = text(body.event, 80);
  const subscription = body.payload?.subscription?.entity;
  const payment = body.payload?.payment?.entity;
  const subscriptionId = text(subscription?.id || payment?.subscription_id || "", 128);
  if (!eventId || !subscriptionId) return json({ received: true, ignored: true });
  const eventPath = "mdiRazorpayWebhookEvents/" + eventId;
  const reserved = await transaction(eventPath, (current) => {
    const now = Date.now();
    if (current?.status === "processed" || current?.status === "ignored") return undefined;
    if (current?.status === "processing" && now - Number(current.receivedAt || 0) < 120000) return undefined;
    return { status: "processing", event, subscriptionId, receivedAt: now };
  });
  if (!reserved.committed) return json({ received: true, duplicate: true });
  try {
    const record = await read("mdiRazorpaySubscriptionIndex/" + subscriptionId);
    if (!record) {
      await write(eventPath, { status: "ignored", event, subscriptionId, receivedAt: Date.now() });
      return json({ received: true, ignored: true });
    }
    if (subscription?.plan_id && subscription.plan_id !== record.planId) throw new BackendError(409, "The payment event plan does not match its MDI subscription.");
    if (["subscription.activated", "subscription.charged", "subscription.resumed"].includes(event)) {
      await activateRazorpaySubscription(record, subscription, payment, eventId);
    } else if (event === "subscription.cancelled" && Number(subscription?.current_end || 0) * 1000 > Date.now()) {
      const membership = await read("mdiMemberships/" + record.subscriberUid);
      if (membership?.subscriptionId === subscriptionId && membership.status === "active") {
        const updated = { ...membership, renewalStatus: "cancel_at_period_end", providerStatus: "cancelled", cancelAt: Number(subscription.current_end) * 1000, updatedAt: Date.now() };
        await patch({
          ["mdiMemberships/" + record.subscriberUid]: updated,
          ["mdiRazorpaySubscriptionIndex/" + subscriptionId]: updated,
          ["mdiRazorpayPendingSubscriptions/" + record.subscriberUid]: updated,
        });
      }
    } else if (["subscription.halted", "subscription.cancelled", "subscription.completed", "subscription.paused"].includes(event)) {
      await revokeRazorpayAccess(record, event.split(".")[1], eventId);
    }
    await write(eventPath, { status: "processed", event, subscriptionId, processedAt: Date.now() });
    return json({ received: true });
  } catch (error) {
    await write(eventPath, { status: "failed", event, subscriptionId, failedAt: Date.now() }).catch(() => {});
    throw error;
  }
}

function text(value: unknown, max: number) {
  return String(value ?? "").trim().slice(0, max);
}
function requireId(value: unknown, noun: string) {
  const id = text(value, 128);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new BackendError(400, "Choose a valid " + noun + ".");
  return id;
}
function planName(planCode: string) {
  return PLANS[planCode]?.name || planCode;
}
function memberFromProfile(profile: any, teamId: string, joinedAt: number, extra: Record<string, unknown> = {}) {
  const jobTitle = [...(Array.isArray(profile.skills) ? profile.skills : []), profile.otherSkill || ""]
    .map((value) => String(value).trim()).filter(Boolean).join(", ").slice(0, 300);
  return {
    teamId,
    role: "member",
    username: text(profile.username, 20),
    displayName: text(profile.displayName || profile.username || "MDI member", 80),
    jobTitle,
    joinedAt,
    ...extra,
  };
}

function makeStartupCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const value = [...bytes].map((byte) => STARTUP_CODE_ALPHABET[byte % STARTUP_CODE_ALPHABET.length]).join("");
  return "MDI-" + value.slice(0, 4) + "-" + value.slice(4);
}

function makeFounderCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const value = [...bytes].map((byte) => STARTUP_CODE_ALPHABET[byte % STARTUP_CODE_ALPHABET.length]).join("");
  return "MDI-" + value;
}

async function reserveMdiFounderCode(uid: string, data: any) {
  const ownerPath = "mdiFounderStartupCodes/" + uid;
  const current = await read(ownerPath);
  const profile = await read("mdiProfiles/" + uid);
  if (profile?.adminStartupStatus === "removed") {
    return { founderCode: current?.founderCode || profile.founderCode || "" };
  }
  if (current?.founderCode) {
    const index = await read("mdiFounderCodes/" + current.founderCode);
    if (index?.ownerUid === uid) return { founderCode: current.founderCode };
  }
  const previousCode = current?.founderCode || "";
  const preferred = text(data.preferred, 32).toUpperCase().replace(/[^A-Z0-9-]/g, "");
  const valid = /^MDI-[A-HJ-NP-Z2-9]{10}$/.test(preferred);
  const candidates = valid ? [preferred, ...Array.from({ length: 8 }, makeFounderCode)] : Array.from({ length: 9 }, makeFounderCode);
  for (const code of candidates) {
    const saved = await transaction("mdiFounderCodes/" + code, (existing) =>
      existing && existing.ownerUid !== uid ? undefined : existing || { ownerUid: uid, createdAt: Date.now() }
    );
    if (!saved.committed) continue;
    const ownerSaved = await transaction(ownerPath, (owner) => {
      if (owner?.founderCode && owner.founderCode !== previousCode) return undefined;
      return { founderCode: code, updatedAt: Date.now() };
    });
    if (ownerSaved.committed) return { founderCode: code };
    await transaction("mdiFounderCodes/" + code, (index) => index?.ownerUid === uid ? null : undefined);
    const winningCode = ownerSaved.value?.founderCode;
    if (winningCode) {
      const winningIndex = await read("mdiFounderCodes/" + winningCode);
      if (winningIndex?.ownerUid === uid) return { founderCode: winningCode };
    }
  }
  throw new BackendError(503, "We could not reserve a unique startup code. Please retry.");
}

function normalizeStartupCode(value: unknown) {
  const compact = text(value, 32).toUpperCase().replace(/[\s-]/g, "");
  const body = compact.startsWith("MDI") ? compact.slice(3) : compact;
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(body)) throw new BackendError(400, "Enter a valid MDI startup code, such as MDI-ABCD-EFGH.");
  return "MDI-" + body.slice(0, 4) + "-" + body.slice(4);
}

async function reserveStartupCode(teamId: string, ownerUid: string, preferred = "") {
  if (/^MDI-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(preferred)) {
    const path = "mdiStartupCodes/" + preferred;
    const saved = await transaction(path, (current) => !current || (current.teamId === teamId && current.ownerUid === ownerUid)
      ? current || { teamId, ownerUid, createdAt: Date.now() }
      : undefined);
    if (saved.committed) return preferred;
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = makeStartupCode();
    const saved = await transaction("mdiStartupCodes/" + code, (current) => current ? undefined : { teamId, ownerUid, createdAt: Date.now() });
    if (saved.committed) return code;
  }
  throw new BackendError(503, "We could not reserve a unique startup code. Please retry.");
}

async function joinMdiStartupWithCode(uid: string, data: any) {
  const code = normalizeStartupCode(data.startupCode);
  const index = await read("mdiStartupCodes/" + code);
  if (!index?.teamId || !index?.ownerUid) throw new BackendError(404, "That startup code was not found. Check it and try again.");
  const teamId = requireId(index.teamId, "startup");
  const [profile, team] = await Promise.all([read("mdiProfiles/" + uid), read("mdiTeams/" + teamId)]);
  if (!profile?.onboardingComplete || !profile.username) throw new BackendError(409, "Complete your MDI profile before joining a startup.");
  if (profile.isFounder === true) throw new BackendError(403, "Founder accounts create and manage startups. A contributor profile is needed to join by code.");
  if (!team || team.ownerUid !== index.ownerUid || !teamPlanIsCurrent(team) || !TEAM_SEATS[team.planCode]) {
    throw new BackendError(409, "This startup does not have an active team plan yet.");
  }
  const owner = await lookupUser(team.ownerUid);
  if (!hasPlanAccess(owner.customClaims) || owner.customClaims.mdiPaidPlan !== team.planCode) {
    throw new BackendError(409, "This startup does not have an active team plan yet.");
  }
  const existingLinks = await read("mdiUserTeams/" + uid) || {};
  for (const linkedTeamId of Object.keys(existingLinks)) {
    const [linkedTeam, linkedMember] = await Promise.all([
      read("mdiTeams/" + linkedTeamId), read("mdiTeamMembers/" + linkedTeamId + "/" + uid),
    ]);
    if (teamPlanIsCurrent(linkedTeam) && linkedMember?.teamId === linkedTeamId) {
      if (linkedTeamId === teamId) return { status: "joined", teamId, teamName: team.name };
      throw new BackendError(409, "Your profile is already enrolled in another active startup.");
    }
  }
  const lockPath = "mdiTeamJoinLocks/user_" + uid;
  const lockId = crypto.randomUUID();
  const now = Date.now();
  const lock = await transaction(lockPath, (current) => !current || now - Number(current.createdAt || 0) > 120000 ? { uid, lockId, createdAt: now } : undefined);
  if (!lock.committed) throw new BackendError(409, "A team join is already being processed for your account. Try again shortly.");
  let addedAt = 0;
  try {
    const latestLinks = await read("mdiUserTeams/" + uid) || {};
    for (const linkedTeamId of Object.keys(latestLinks)) {
      const [linkedTeam, linkedMember] = await Promise.all([
        read("mdiTeams/" + linkedTeamId), read("mdiTeamMembers/" + linkedTeamId + "/" + uid),
      ]);
      if (teamPlanIsCurrent(linkedTeam) && linkedMember?.teamId === linkedTeamId) {
        if (linkedTeamId === teamId) return { status: "joined", teamId, teamName: linkedTeam.name };
        throw new BackendError(409, "Your profile is already enrolled in another active startup.");
      }
    }
    const [latestTeam, latestOwner] = await Promise.all([read("mdiTeams/" + teamId), lookupUser(index.ownerUid)]);
    if (!latestTeam || latestTeam.ownerUid !== index.ownerUid || !teamPlanIsCurrent(latestTeam) || latestTeam.planCode !== team.planCode || !hasPlanAccess(latestOwner.customClaims) || latestOwner.customClaims.mdiPaidPlan !== latestTeam.planCode) {
      throw new BackendError(409, "This startup does not have an active team plan yet.");
    }
    const member = memberFromProfile(profile, teamId, Date.now());
    addedAt = member.joinedAt;
    await addTeamMember(latestTeam, teamId, uid, member);
    try {
      await patch({ ["mdiUserTeams/" + uid + "/" + teamId]: { teamId, role: "member", joinedAt: member.joinedAt } });
    } catch (error) {
      await transaction("mdiTeamMembers/" + teamId + "/" + uid, (current) => current?.joinedAt === addedAt ? null : current).catch(() => {});
      throw error;
    }
    return { status: "joined", teamId, teamName: latestTeam.name };
  } finally {
    await transaction(lockPath, (current) => current?.lockId === lockId ? null : current).catch(() => {});
  }
}

async function addTeamMember(team: any, teamId: string, uid: string, member: any) {
  const limit = TEAM_SEATS[team.planCode];
  if (!limit) throw new BackendError(409, "This team does not have an active member plan.");
  const result = await transaction("mdiTeamMembers/" + teamId, (current) => {
    const roster = current && typeof current === "object" ? current : {};
    if (roster[uid]) return roster;
    if (Object.keys(roster).length >= limit) return undefined;
    return { ...roster, [uid]: member };
  });
  if (!result.committed) throw new BackendError(409, "This plan allows up to " + limit + " people, including the founder.");
  const current = result.value || {};
  return { added: Boolean(current[uid]?.joinedAt === member.joinedAt) };
}

async function finishTeamJoin(team: any, teamId: string, memberUid: string, member: any, requestPath: string, record: any) {
  const existing = await read("mdiTeamMembers/" + teamId + "/" + memberUid);
  try {
    await addTeamMember(team, teamId, memberUid, member);
    const now = Date.now();
    await patch({
      ["mdiUserTeams/" + memberUid + "/" + teamId]: { teamId, role: "member", joinedAt: member.joinedAt },
      [requestPath]: { ...record, status: "accepted", updatedAt: now },
    });
  } catch (error) {
    if (!existing) {
      await transaction("mdiTeamMembers/" + teamId + "/" + memberUid, (current) => current?.joinedAt === member.joinedAt ? null : current).catch(() => {});
    }
    throw error;
  }
  await createMdiConversation(memberUid, { teamId }).catch((error) => {
    console.error("Could not refresh startup conversation after membership approval:", error instanceof Error ? error.message : "unknown error");
  });
  return { status: "accepted", teamId, teamName: team.name };
}

async function createMdiTeam(uid: string, data: any) {
  const planCode = text(data.planCode, 32).toLowerCase();
  if (!Object.hasOwn(TEAM_SEATS, planCode)) throw new BackendError(400, "Choose a valid team plan.");
  const lockPath = "mdiTeamCreateLocks/" + uid;
  const lockId = crypto.randomUUID();
  const now = Date.now();
  const lock = await transaction(lockPath, (current) => !current || now - Number(current.createdAt || 0) > 120000 ? { uid, lockId, createdAt: now } : undefined);
  if (!lock.committed) throw new BackendError(409, "Your startup team is already being set up. Try again shortly.");
  try {
  const [user, profile] = await Promise.all([
    lookupUser(uid), read("mdiProfiles/" + uid),
  ]);
  if (!hasPlanAccess(user.customClaims) || user.customClaims.mdiPaidPlan !== planCode) {
    throw new BackendError(403, "Activate this team plan before creating its startup workspace.");
  }
  if (!profile?.onboardingComplete || profile.isFounder !== true || !profile.username) {
    throw new BackendError(409, "Only founders with a complete MDI profile can create a startup team.");
  }
  if (profile.adminStartupStatus === "removed") throw new BackendError(403, "This startup was removed by MDI administration and must be restored before it can be listed or shared.");
  const ownedTeams = await read("mdiTeams", { orderBy: JSON.stringify("ownerUid"), equalTo: JSON.stringify(uid) });
  const rows = Object.entries(ownedTeams || {}).map(([id, value]: [string, any]) => ({ id, ...value }));
  const existing = rows.find((team: any) => team.status !== "cancelled");
  if (existing && PLAN_ORDER.indexOf(existing.planCode) > PLAN_ORDER.indexOf(planCode)) {
    throw new BackendError(409, "MDI plans can only be upgraded, not downgraded.");
  }
  const teamId = existing?.id || crypto.randomUUID().replace(/-/g, "");
  const now = Date.now();
  const createdAt = Number(existing?.createdAt) || now;
  const ownerName = text(profile.displayName || user.displayName || "Founder", 80);
  const privateCodeRecord = await read("mdiFounderStartupCodes/" + uid);
  const previousCode = existing?.startupCode || (privateCodeRecord?.teamId === teamId ? privateCodeRecord.startupCode : "");
  const startupCode = await reserveStartupCode(teamId, uid, previousCode);
  const team = {
    id: teamId,
    ownerUid: uid,
    ownerName,
    ownerUsername: profile.username,
    founderStage: profile.founderStage || "",
    name: profile.startupName || ownerName + " startup",
    planCode,
    status: "active",
    planExpiresAt: Number(user.customClaims.mdiPaidUntil) || null,
    createdAt,
    updatedAt: now,
  };
  const ownerMember = { teamId, role: "owner", username: profile.username, displayName: ownerName, joinedAt: createdAt };
  const updates: Record<string, unknown> = {
    ["mdiTeams/" + teamId]: team,
    // A team record is readable by every member. Keep the join code in a
    // founder-only record instead, and clean up codes from older team records.
    ["mdiFounderStartupCodes/" + uid]: { teamId, startupCode, updatedAt: now },
    ["mdiTeamMembers/" + teamId + "/" + uid]: ownerMember,
    ["mdiUserTeams/" + uid + "/" + teamId]: { teamId, role: "owner", joinedAt: createdAt },
  };
  if (profile.listedInFounderConnect === true && profile.founderAttested === true) {
    const listing = await read("mdiFounderDirectory/" + profile.username);
    if (listing) updates["mdiFounderDirectory/" + profile.username] = {
      username: profile.username,
      displayName: ownerName,
      startupName: team.name,
      founderStage: team.founderStage,
      lookingFor: profile.lookingFor || "",
      sector: profile.sector || "",
      summary: profile.summary || "",
      customerProblem: profile.customerProblem || "",
      currentNeed: profile.currentNeed || "",
      location: profile.location || "",
      commitment: profile.commitment || "",
      teamId,
      updatedAt: now,
    };
  }
  const savedApplications = await read("mdiConnectionRequests", {
    orderBy: JSON.stringify("recipientUid"),
    equalTo: JSON.stringify(uid),
  });
  for (const [requestId, request] of Object.entries(savedApplications || {}) as [string, any][]) {
    if (request?.status === "pending" && request.requestType === "team_interest" && request.toUsername === profile.username) {
      updates["mdiConnectionRequests/" + requestId + "/requestType"] = "team_join";
      updates["mdiConnectionRequests/" + requestId + "/teamId"] = teamId;
      updates["mdiConnectionRequests/" + requestId + "/updatedAt"] = now;
    }
  }
  try {
    await patch(updates);
  } catch (error) {
    if (!previousCode) {
      await transaction("mdiStartupCodes/" + startupCode, (current) => current?.teamId === teamId && current?.ownerUid === uid ? null : current).catch(() => {});
    }
    throw error;
  }
  return { team: { ...team, startupCode } };
  } finally {
    await transaction(lockPath, (current) => current?.lockId === lockId ? null : current).catch(() => {});
  }
}

async function getMdiFounderStartupCode(uid: string, data: any) {
  const teamId = requireId(data.teamId, "startup");
  const [user, profile, team, privateRecord] = await Promise.all([
    lookupUser(uid),
    read("mdiProfiles/" + uid),
    read("mdiTeams/" + teamId),
    read("mdiFounderStartupCodes/" + uid),
  ]);
  if (profile?.adminStartupStatus === "removed") throw new BackendError(403, "This startup was removed by MDI administration and must be restored before its code can be shared.");
  if (!profile?.onboardingComplete || profile.isFounder !== true || !team || team.ownerUid !== uid || !teamPlanIsCurrent(team) || !TEAM_SEATS[team.planCode]) {
    throw new BackendError(403, "Only the founder of an active startup plan can view its startup code.");
  }
  if (!hasPlanAccess(user.customClaims) || user.customClaims.mdiPaidPlan !== team.planCode || (Number(team.planExpiresAt || 0) > 0 && Number(team.planExpiresAt) <= Date.now())) {
    throw new BackendError(403, "Activate the startup plan to view its join code.");
  }
  let startupCode = privateRecord?.teamId === teamId ? privateRecord.startupCode : "";
  // Migrate codes made by the previous version, which stored the code in the
  // team record that collaborators can read.
  if (!startupCode && team.startupCode) {
    startupCode = normalizeStartupCode(team.startupCode);
    const index = await read("mdiStartupCodes/" + startupCode);
    if (index?.teamId !== teamId || index?.ownerUid !== uid) {
      throw new BackendError(409, "The startup code needs to be refreshed. Reopen your active plan to create a new one.");
    }
    await patch({
      ["mdiFounderStartupCodes/" + uid]: { teamId, startupCode, updatedAt: Date.now() },
      ["mdiTeams/" + teamId + "/startupCode"]: null,
    });
  }
  if (!startupCode) throw new BackendError(404, "A startup code has not been created yet. Reopen your active plan to generate one.");
  startupCode = normalizeStartupCode(startupCode);
  const codeIndex = await read("mdiStartupCodes/" + startupCode);
  if (codeIndex?.teamId !== teamId || codeIndex?.ownerUid !== uid) {
    throw new BackendError(409, "The startup code is not active. Reopen your active plan to refresh it.");
  }
  return { teamId, startupCode };
}

async function acceptTeamInvitation(uid: string, data: any) {
  const invitationId = requireId(data.invitationId, "team invitation");
  const invitation = await read("mdiTeamInvitations/" + invitationId);
  if (!invitation || invitation.recipientUid !== uid) throw new BackendError(404, "That team invitation could not be found.");
  if (invitation.status === "accepted") return { status: "accepted", teamId: invitation.teamId, teamName: invitation.startupName || "" };
  if (invitation.status !== "pending") throw new BackendError(409, "This invitation has already been answered.");
  const [team, profile] = await Promise.all([
    read("mdiTeams/" + invitation.teamId),
    read("mdiProfiles/" + uid),
  ]);
  if (!teamPlanIsCurrent(team) || team.planCode !== invitation.planCode || team.ownerUid !== invitation.senderUid) {
    throw new BackendError(409, "This startup no longer has an active team plan.");
  }
  if (!profile?.onboardingComplete) throw new BackendError(409, "Complete your MDI profile before joining a team.");
  const lockPath = "mdiTeamJoinLocks/user_" + uid;
  const lockId = crypto.randomUUID();
  const now = Date.now();
  const lock = await transaction(lockPath, (current) => !current || now - Number(current.createdAt || 0) > 120000 ? { uid, lockId, createdAt: now } : undefined);
  if (!lock.committed) throw new BackendError(409, "This invitation is already being processed.");
  try {
    const current = await read("mdiTeamInvitations/" + invitationId);
    if (current?.status === "accepted") return { status: "accepted", teamId: team.id || invitation.teamId, teamName: team.name };
    if (!current || current.status !== "pending" || current.recipientUid !== uid) throw new BackendError(409, "This invitation has already been answered.");
    return await finishTeamJoin(team, invitation.teamId, uid, memberFromProfile(profile, invitation.teamId, Date.now(), { invitationId }), "mdiTeamInvitations/" + invitationId, current);
  } finally {
    await transaction(lockPath, (current) => current?.lockId === lockId ? null : current).catch(() => {});
  }
}

async function approveTeamJoin(uid: string, data: any) {
  const requestId = requireId(data.requestId, "join request");
  const requestPath = "mdiConnectionRequests/" + requestId;
  const joinRequest = await read(requestPath);
  if (!joinRequest || joinRequest.requestType !== "team_join") {
    throw new BackendError(404, "That startup join request could not be found.");
  }
  const [team, profile] = await Promise.all([
    read("mdiTeams/" + joinRequest.teamId),
    read("mdiProfiles/" + joinRequest.senderUid),
  ]);
  const approver = await read("mdiTeamMembers/" + joinRequest.teamId + "/" + uid);
  if (!teamPlanIsCurrent(team) || !approver || approver.teamId !== joinRequest.teamId) throw new BackendError(403, "Only a current member of this startup can review applications.");
  await requireVerifiedFounder(team.ownerUid);
  if (joinRequest.status === "accepted") return { status: "accepted", teamId: joinRequest.teamId, teamName: team.name };
  if (joinRequest.status !== "pending") throw new BackendError(409, "This request has already been answered.");
  if (!profile?.onboardingComplete) throw new BackendError(409, "The applicant must complete their MDI profile first.");
  const lockPath = "mdiTeamJoinLocks/user_" + joinRequest.senderUid;
  const lockId = crypto.randomUUID();
  const now = Date.now();
  const lock = await transaction(lockPath, (current) => !current || now - Number(current.createdAt || 0) > 120000 ? { uid: joinRequest.senderUid, approvedBy: uid, lockId, createdAt: now } : undefined);
  if (!lock.committed) throw new BackendError(409, "This join request is already being processed.");
  try {
    const current = await read(requestPath);
    if (current?.status === "accepted") return { status: "accepted", teamId: joinRequest.teamId };
    const currentApprover = await read("mdiTeamMembers/" + joinRequest.teamId + "/" + uid);
    if (!current || current.status !== "pending" || !currentApprover) throw new BackendError(409, "This request has already been answered or you no longer belong to this startup.");
    const requestedSkills = Array.isArray(current.applicationSkills) ? current.applicationSkills.map((skill: unknown) => text(skill, 80)).filter(Boolean).slice(0, 8) : [];
    const jobTitle = text(current.applicationRole || current.application?.role, 120) || (requestedSkills.length ? requestedSkills.join(", ") : [...(Array.isArray(profile.skills) ? profile.skills : []), profile.otherSkill || ""].map((value) => String(value).trim()).filter(Boolean).join(", ").slice(0, 300));
    return await finishTeamJoin(team, joinRequest.teamId, joinRequest.senderUid, memberFromProfile(profile, joinRequest.teamId, Date.now(), { joinRequestId: requestId, jobTitle, applicationSkills: requestedSkills, experienceYears: Number(current.experienceYears) || 0 }), requestPath, current);
  } finally {
    await transaction(lockPath, (current) => current?.lockId === lockId ? null : current).catch(() => {});
  }
}

async function listTeamJoinRequests(uid: string, data: any) {
  const teamId = requireId(data.teamId, "startup team");
  const [team, member] = await Promise.all([read("mdiTeams/" + teamId), read("mdiTeamMembers/" + teamId + "/" + uid)]);
  if (!teamPlanIsCurrent(team) || !member) throw new BackendError(403, "Only current members of this startup can view its applications.");
  const rows = await read("mdiConnectionRequests", { orderBy: JSON.stringify("teamId"), equalTo: JSON.stringify(teamId) });
  return { requests: Object.entries(rows || {}).map(([id, value]: [string, any]) => ({ id, ...value, direction: "incoming" }))
    .filter((row: any) => row.requestType === "team_join")
    .sort((a: any, b: any) => Number(b.createdAt || 0) - Number(a.createdAt || 0)) };
}

async function respondTeamJoin(uid: string, data: any) {
  const requestId = requireId(data.requestId, "join request");
  const status = data.status;
  if (!['accepted', 'declined'].includes(status)) throw new BackendError(400, "Choose accept or reject.");
  const requestPath = "mdiConnectionRequests/" + requestId;
  const request = await read(requestPath);
  if (!request || request.requestType !== "team_join") throw new BackendError(404, "That startup application could not be found.");
  if (request.status !== "pending") throw new BackendError(409, "This application has already been reviewed.");
  const [team, member] = await Promise.all([read("mdiTeams/" + request.teamId), read("mdiTeamMembers/" + request.teamId + "/" + uid)]);
  if (!teamPlanIsCurrent(team) || !member) throw new BackendError(403, "Only current members of this startup can review applications.");
  if (status === "accepted") {
    await requireVerifiedFounder(team.ownerUid);
    return approveTeamJoin(uid, { requestId });
  }
  const saved = await transaction(requestPath, (current) => current?.status === "pending" && current?.teamId === request.teamId
    ? { ...current, status: "declined", reviewedBy: uid, updatedAt: Date.now() }
    : undefined);
  if (!saved.committed) throw new BackendError(409, "This application has already been reviewed.");
  return { status: "declined", teamId: request.teamId, teamName: team.name };
}

function adminAllowlist() {
  const allowlist = envValue("ADMIN_EMAILS") || envValue("MDI_ADMIN_EMAILS") || "milliondollaridea.leosandal@gmail.com";
  return new Set(allowlist.split(",").map(value => value.trim().toLowerCase()).filter(Boolean));
}

// Bootstrap: an account whose verified email is on the server-side ADMIN_EMAILS list is
// given the admin claim and allowlist record here, by the trusted backend. The browser
// can never grant this; it only asks, and the Worker checks its own configuration.
async function claimMdiAdminAccess(uid: string, tokenClaims: Record<string, unknown>) {
  const email = text(tokenClaims?.email, 254).toLowerCase();
  if (!email || tokenClaims?.email_verified !== true || !adminAllowlist().has(email)) throw new BackendError(404, "This page could not be found.");
  const user = await lookupUser(uid);
  if (text(user.email, 254).toLowerCase() !== email || user.emailVerified !== true) throw new BackendError(404, "This page could not be found.");
  let granted = false;
  if (user.customClaims?.mdiAdmin !== true) { await setCustomClaims(uid, { ...user.customClaims, mdiAdmin: true }); granted = true; }
  if ((await read("mdiAdmins/" + uid)) !== true) { await write("mdiAdmins/" + uid, true); granted = true; }
  if (granted) await write("mdiAdminAudit/" + adminAuditId(), { actorUid: uid, actorEmail: email, action: "grant_admin", entity: "admin", entityId: uid, details: { source: "ADMIN_EMAILS" }, at: Date.now() });
  return { admin: true, granted };
}

async function requireMdiAdmin(identity: { uid: string; claims?: Record<string, unknown> }, recent = false) {
  const email = text(identity.claims?.email, 254).toLowerCase();
  const admins = adminAllowlist();
  const emailVerified = identity.claims?.email_verified === true;
  const claim = identity.claims?.mdiAdmin === true;
  const allowlistRecord = await read(`mdiAdmins/${identity.uid}`);
  if (!email || !admins.has(email) || !emailVerified || !claim || allowlistRecord !== true) {
    throw new BackendError(404, "This page could not be found.");
  }
  if (recent && Date.now() / 1000 - Number(identity.claims?.auth_time || 0) > 300) {
    throw new BackendError(401, "Please sign in again before confirming this change.");
  }
  return { uid: identity.uid, email };
}

function adminAuditId() { return crypto.randomUUID().replaceAll("-", ""); }
async function writeAdminAudit(admin: { uid: string; email: string }, action: string, entity: string, entityId: string, details: Record<string, unknown> = {}) {
  await write("mdiAdminAudit/" + adminAuditId(), {
    actorUid: admin.uid, actorEmail: admin.email, action, entity, entityId,
    details, at: Date.now()
  });
}

function escapeEmailHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] || character);
}

async function sendAdminNoticeEmail(to: string, subject: string, message: string) {
  const apiKey = envValue("RESEND_API_KEY");
  if (!apiKey || !to.includes("@")) return false;
  const from = envValue("RESEND_FROM_EMAIL") || "MILLION DOLLAR IDEA <notifications@milliondollaridea.online>";
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text: message, html: `<div style="font-family:Arial,sans-serif;line-height:1.6"><p>${escapeEmailHtml(message)}</p><p><a href="https://milliondollaridea.online/events.html">Open MILLION DOLLAR IDEA</a></p></div>` }),
    });
    if (!response.ok) console.error("MDI admin notice email was not accepted by the mail provider.", response.status);
    return response.ok;
  } catch (error) {
    console.error("MDI admin notice email could not be sent.", error instanceof Error ? error.message : "unknown error");
    return false;
  }
}

function workerEventObject(event: any, includePrivate = false) {
  const { googleMeetUrl, instructions, createdBy, updatedBy, ...safe } = event || {};
  return includePrivate ? event : safe;
}

async function publicEventDetails(request: Request, slug: string) {
  const matches = await read("mdiPublicEvents", { orderBy: JSON.stringify("slug"), equalTo: JSON.stringify(slug) }) || {};
  const [id, publicEvent] = Object.entries(matches)[0] || [];
  if (!id || !publicEvent || (publicEvent as any).status === "draft") throw new BackendError(404, "This event is not available.");
  let identity: { uid: string } | null = null;
  if (request.headers.has("Authorization")) identity = await authenticate(request);
  const query = new URL(request.url).searchParams;
  if (query.get("view") === "1") {
    const visitorId = /^[a-z0-9]{16,32}$/.test(query.get("vid") || "") ? String(query.get("vid")) : "";
    await trackEventView(id, identity?.uid || null, visitorId).catch((error) => console.error("Event view could not be counted.", error instanceof Error ? error.message : "unknown"));
  }
  const [registration, pending] = identity ? await Promise.all([read(`mdiEventRegistrations/${identity.uid}/${id}`), read(`mdiEventPendingOrders/${identity.uid}/${id}`)]) : [null, null];
  const registered = registration?.status === "registered";
  const privateEvent = registered ? await read("mdiEvents/" + id) : null;
  const count = await read("mdiEventCounts/" + id);
  const event = { ...(publicEvent as any), ...(registered && privateEvent ? { googleMeetUrl: privateEvent.googleMeetUrl, instructions: privateEvent.instructions } : {}), registrationCount: Number(count?.count ?? count) || 0 };
  event.isFull = event.capacity != null && event.registrationCount >= Number(event.capacity);
  event.registered = registered;
  if (registered) event.myRegistration = { planName: text(registration.planName, 60) || "General entry", amountInr: Number(registration.amountInr) || 0, paymentStatus: text(registration.paymentStatus, 20) || "free", email: text(registration.email, 254) };
  else if (registration?.status === "refunded") event.refundedTicket = { planName: text(registration.planName, 60), amountInr: Number(registration.amountInr) || 0 };
  if (registered && event.myRegistration) { event.myRegistration.refundStatus = text(registration.refundStatus, 20); event.myRegistration.refundNote = text(registration.refundNote, 500); }
  if (!registered && pending?.orderId) event.pendingPayment = { orderId: text(pending.orderId, 100), planName: text(pending.planName, 60), amountInr: Number(pending.amountInr) || 0 };
  return { event, registered };
}

function validateAdminEvent(value: any) {
  const str = (key: string) => text(value?.[key], key === "fullDescription" || key === "agenda" || key === "instructions" ? 1600 : 2000);
  const event = {
    title: str("title"), slug: str("slug").toLowerCase(), shortDescription: str("shortDescription"), fullDescription: str("fullDescription"),
    eventType: str("eventType"), category: str("category"), startDatetime: str("startDatetime"), endDatetime: str("endDatetime"), timezone: str("timezone"),
    venueName: str("venueName"), venueAddress: str("venueAddress"), googleMapsUrl: str("googleMapsUrl"), googleMeetUrl: str("googleMeetUrl"),
    registrationUrl: str("registrationUrl"), hostName: str("hostName"), coverPath: str("coverPath"),
    capacity: value?.capacity === "" || value?.capacity == null ? null : Number(value.capacity),
    registrationDeadline: str("registrationDeadline"), cost: str("cost") || "Free", agenda: str("agenda"), instructions: str("instructions"),
    autoEmails: value?.autoEmails !== false,
    contactName: text(value?.contactName, 100), contactEmail: text(value?.contactEmail, 254).toLowerCase(), contactPhone: text(value?.contactPhone, 24),
    plans: validateEventPlans(value?.plans),
    status: str("status") || "draft"
  };
  event.cost = eventCostLabel(event.plans);
  if (event.title.length < 2 || event.title.length > 120) throw new BackendError(400, "Event title must be 2–120 characters.");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(event.slug) || event.slug.length > 150) throw new BackendError(400, "Use a URL slug with lowercase letters, numbers, and hyphens.");
  if (!event.shortDescription || event.shortDescription.length > 160 || !event.fullDescription || event.fullDescription.length > 1600) throw new BackendError(400, "Add a short description under 160 characters and full details under 1,600 characters.");
  if (!["online", "offline", "hybrid"].includes(event.eventType)) throw new BackendError(400, "Choose online, in-person, or hybrid.");
  if (!["draft", "published", "cancelled", "completed"].includes(event.status)) throw new BackendError(400, "Choose a valid event status.");
  if (!["networking", "workshop", "showcase", "mentorship", "demo-day", "investor", "community", "other"].includes(event.category)) throw new BackendError(400, "Choose a valid event category.");
  const start = Date.parse(event.startDatetime), end = Date.parse(event.endDatetime);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new BackendError(400, "Event end must be after its start.");
  const deadline = event.registrationDeadline ? Date.parse(event.registrationDeadline) : null;
  if (deadline !== null && (!Number.isFinite(deadline) || deadline >= start)) throw new BackendError(400, "The registration deadline must be before the event starts.");
  if (!event.timezone || event.timezone.length > 80 || event.hostName.length > 120) throw new BackendError(400, "Add a valid time zone and host name.");
  if (event.capacity !== null && (!Number.isInteger(event.capacity) || event.capacity < 1 || event.capacity > 100000)) throw new BackendError(400, "Capacity must be a positive whole number.");
  for (const key of ["googleMapsUrl", "registrationUrl"]) if (event[key] && !/^https:\/\//i.test(event[key])) throw new BackendError(400, "Event links must use HTTPS.");
  if (event.googleMeetUrl && !/^https:\/\/meet\.google\.com\//i.test(event.googleMeetUrl)) throw new BackendError(400, "Use a Google Meet link over HTTPS.");
  if (event.coverPath && (!/^https:\/\//i.test(event.coverPath) || event.coverPath.length > 1200)) throw new BackendError(400, "Event cover images must use a secure HTTPS link.");
  if (event.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(event.contactEmail)) throw new BackendError(400, "Enter a valid contact email.");
  if (event.contactPhone && !/^\+?[0-9 ().-]{8,24}$/.test(event.contactPhone)) throw new BackendError(400, "Enter a valid contact phone number.");
  if (event.status === "published" && !event.hostName) throw new BackendError(400, "Add an event host before publishing.");
  if (event.status === "published" && !event.contactEmail && !event.contactPhone) throw new BackendError(400, "Add a contact email or phone number before publishing.");
  if (event.status === "published" && ["offline", "hybrid"].includes(event.eventType) && (!event.venueName || !event.venueAddress)) throw new BackendError(400, "Add the venue name and address before publishing.");
  if (event.status === "published" && ["online", "hybrid"].includes(event.eventType) && !event.googleMeetUrl) throw new BackendError(400, "Add the Google Meet link before publishing.");
  return event;
}

const EVENT_STAGES: Record<string, string> = { exploring: "Exploring, no idea yet", idea: "Has an idea", building: "Building the product", launched: "Launched with users", growing: "Growing / raising funds" };
const MAX_EVENT_PRICE_INR = 500000;

function validateEventPlans(value: unknown) {
  const rows = Array.isArray(value) ? value : [];
  if (rows.length > 10) throw new BackendError(400, "Add up to 10 ticket plans.");
  const seen = new Set<string>();
  const plans = rows.map((row: any, index: number) => {
    const name = text(row?.name, 60);
    const priceInr = Number(row?.priceInr);
    if (name.length < 2) throw new BackendError(400, `Ticket plan ${index + 1} needs a name.`);
    if (!Number.isInteger(priceInr) || priceInr < 0 || priceInr > MAX_EVENT_PRICE_INR) throw new BackendError(400, `Ticket plan “${name}” needs a whole-rupee price between ₹0 and ₹5,00,000.`);
    let id = text(row?.id, 40).toLowerCase();
    if (!/^[a-z0-9-]{3,40}$/.test(id) || seen.has(id)) id = "plan-" + crypto.randomUUID().slice(0, 8);
    seen.add(id);
    return { id, name, priceInr, description: text(row?.description, 200) };
  });
  return plans.length ? plans : [{ id: "general", name: "General entry", priceInr: 0, description: "" }];
}

function eventPlans(event: any) {
  return Array.isArray(event?.plans) && event.plans.length ? event.plans : [{ id: "general", name: "General entry", priceInr: 0, description: "" }];
}

function inr(amount: number) { return "₹" + Number(amount).toLocaleString("en-IN"); }

function eventCostLabel(plans: any[]) {
  const prices = plans.map((plan) => Number(plan.priceInr) || 0);
  const paid = prices.filter((price) => price > 0);
  if (!paid.length) return "Free";
  if (prices.length === 1) return inr(prices[0]);
  return prices.includes(0) ? "Free · paid plans from " + inr(Math.min(...paid)) : "From " + inr(Math.min(...paid));
}

function eventWhen(event: any) {
  try {
    const zone = event.timezone || "Asia/Kolkata";
    const day = new Intl.DateTimeFormat("en-IN", { dateStyle: "full", timeZone: zone }).format(new Date(event.startDatetime));
    const time = (value: string) => new Intl.DateTimeFormat("en-IN", { timeStyle: "short", timeZone: zone }).format(new Date(value));
    return `${day}, ${time(event.startDatetime)} – ${time(event.endDatetime)} (${zone})`;
  } catch { return String(event.startDatetime || ""); }
}

function eventLink(event: any) { return "https://milliondollaridea.online/events.html?event=" + encodeURIComponent(event.slug || ""); }

function eventContactLine(event: any) {
  const parts = [event.contactName, event.contactEmail, event.contactPhone].map((part) => text(part, 254)).filter(Boolean);
  return parts.length ? "Questions? Contact " + parts.join(" · ") : "";
}

function readRegistrant(data: any, user: any) {
  const name = text(data.name || user?.displayName || "", 100);
  const email = text(data.email || user?.email || "", 254).toLowerCase();
  const phone = text(data.phone, 24);
  const stage = text(data.stage, 20);
  const ideaSummary = text(data.ideaSummary, 400);
  if (name.length < 2) throw new BackendError(400, "Enter your full name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BackendError(400, "Enter a valid email address for your registration.");
  if (!/^\+?[0-9 ().-]{8,24}$/.test(phone)) throw new BackendError(400, "Enter a valid phone number.");
  if (!EVENT_STAGES[stage]) throw new BackendError(400, "Choose where you are with your startup.");
  return { name, email, phone, stage, ideaSummary };
}

async function openEventForRegistration(id: string, uid: string) {
  const [privateEvent, publicEvent, existing] = await Promise.all([read("mdiEvents/" + id), read("mdiPublicEvents/" + id), read(`mdiEventRegistrations/${uid}/${id}`)]);
  const event = privateEvent || publicEvent;
  if (!event || event.status !== "published") throw new BackendError(409, "This event is not open for registration.");
  if (event.registrationDeadline && Date.parse(event.registrationDeadline) < Date.now()) throw new BackendError(409, "The registration deadline has passed.");
  if (Date.parse(event.endDatetime || "") < Date.now()) throw new BackendError(409, "This event has already ended.");
  if (existing?.status === "registered") throw new BackendError(409, "You are already registered for this event.");
  return event;
}

function pickPlan(event: any, planId: unknown) {
  const plan = eventPlans(event).find((row: any) => row.id === text(planId, 40));
  if (!plan) throw new BackendError(400, "Choose a ticket plan for this event.");
  return plan;
}

// Short, readable ticket code shown in the confirmation email and checked at the door.
function makeTicketCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return "MDI-" + [...bytes].map((b) => STARTUP_CODE_ALPHABET[b % STARTUP_CODE_ALPHABET.length]).join("");
}

async function seatRegistrant(eventId: string, uid: string, event: any, record: Record<string, unknown>) {
  const { state, changed } = await changeEventCapacity(eventId, uid, "register", event.capacity == null ? null : Number(event.capacity));
  try {
    await patch({ ["mdiEventRegistrations/" + uid + "/" + eventId]: record, ["mdiEventRegistrationsByEvent/" + eventId + "/" + uid]: record });
  } catch (error) {
    if (changed) await changeEventCapacity(eventId, uid, "cancel").catch(() => {});
    throw error;
  }
  return Number(state.count) || 0;
}

// "today" / "tomorrow" / "on Monday, 24 November" in the event's own time zone.
function eventDayPhrase(event: any, now = Date.now()) {
  try {
    const zone = event.timezone || "Asia/Kolkata";
    const dayKey = (value: number) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
    const start = Date.parse(event.startDatetime);
    const days = Math.round((Date.parse(dayKey(start)) - Date.parse(dayKey(now))) / 86400000);
    if (days === 0) return "today";
    if (days === 1) return "tomorrow";
    return "on " + new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: zone }).format(new Date(start));
  } catch { return "on the event day"; }
}

function eventStartTime(event: any) {
  try { return new Intl.DateTimeFormat("en-IN", { timeStyle: "short", timeZone: event.timezone || "Asia/Kolkata" }).format(new Date(event.startDatetime)); }
  catch { return ""; }
}

function eventMeetUrl(event: any) {
  const url = text(event?.googleMeetUrl, 300);
  return event?.eventType !== "offline" && /^https:\/\/meet\.google\.com\//i.test(url) ? url : "";
}

function eventPlaceLines(event: any) {
  const meetUrl = eventMeetUrl(event);
  return [
    `Mode: ${event.eventType === "offline" ? "In person" : event.eventType === "hybrid" ? "Hybrid (in person + online)" : "Online"}`,
    ...(event.eventType !== "online" && event.venueName ? [`Venue: ${event.venueName}${event.venueAddress ? ", " + event.venueAddress : ""}`] : []),
    ...(meetUrl ? [`Meeting link: ${meetUrl}`] : event.eventType !== "offline" ? ["Meeting link: open the event page to see it. We'll also email it to you before the event starts."] : []),
  ];
}

async function sendRegistrationEmail(event: any, record: any) {
  const meetUrl = eventMeetUrl(event);
  const lines = [
    `Hi ${record.name},`,
    "",
    `You're confirmed for ${event.title}. See you ${eventDayPhrase(event)} at ${eventStartTime(event)}.`,
    "",
    `When: ${eventWhen(event)}`,
    ...eventPlaceLines(event),
    ...(meetUrl ? ["", `Please join a few minutes early using the meeting link above. We'll send you a reminder 1 hour before it starts.`] : ["", "We'll send you a reminder 1 hour before it starts."]),
    "",
    `Ticket: ${record.planName}${record.amountInr ? ` · ${inr(record.amountInr)} paid` : " · Free"}`,
    ...(record.ticketCode ? [`Your ticket code: ${record.ticketCode} (show this at check-in)`] : []),
    ...(record.paymentId ? [`Payment ID: ${record.paymentId}`] : []),
    "",
    eventContactLine(event),
  ].filter((line, index, all) => line !== "" || all[index - 1] !== "");
  return sendMdiEmail(record.email, `You're confirmed: ${event.title}`, lines.join("\n"), meetUrl || eventLink(event), meetUrl ? "Join the meeting" : "Open the event");
}

// ---- 1-hour event reminders (run by the 5-minute cron) ----
const REMINDER_WINDOW_MS = 60 * 60 * 1000;

async function sendDueEventReminders(now = Date.now()) {
  const published = await read("mdiPublicEvents", { orderBy: JSON.stringify("status"), equalTo: JSON.stringify("published") }) || {};
  for (const [id, publicEvent] of Object.entries(published) as [string, any][]) {
    const start = Date.parse(publicEvent?.startDatetime || "");
    if (!Number.isFinite(start) || start <= now || start - now > REMINDER_WINDOW_MS) continue;
    if (!envValue("RESEND_API_KEY")) continue; // Wait until email is configured instead of marking it sent.
    const previous = await read("mdiEventReminders/" + id);
    // Skip if already handled for this start time; a rescheduled event gets a fresh reminder.
    if (previous && previous.startDatetime === publicEvent.startDatetime && (previous.status === "sent" || now - Number(previous.startedAt || 0) < 10 * 60 * 1000)) continue;
    // Claim the reminder before sending so overlapping cron runs never email twice.
    await write("mdiEventReminders/" + id, { status: "sending", startedAt: now, startDatetime: publicEvent.startDatetime });
    try {
      const event = { ...publicEvent, ...(await read("mdiEvents/" + id) || {}) };
      if (event.autoEmails === false) { await write("mdiEventReminders/" + id, { status: "sent", skipped: "auto emails off", sentAt: Date.now(), startDatetime: publicEvent.startDatetime }); continue; }
      const attendees = Object.values(await read("mdiEventRegistrationsByEvent/" + id) || {}).filter((row: any) => row?.status === "registered" && row?.email) as any[];
      const meetUrl = eventMeetUrl(event);
      const minutes = Math.max(1, Math.round((start - now) / 60000));
      const messages = attendees.map((attendee) => ({
        to: text(attendee.email, 254),
        subject: `Starting in ${minutes} minutes: ${event.title}`,
        message: [
          `Hi ${text(attendee.name, 120) || "there"},`,
          "",
          `${event.title} starts soon, at ${eventStartTime(event)} today (in about ${minutes} minutes).`,
          "",
          `When: ${eventWhen(event)}`,
          ...eventPlaceLines(event),
          ...(meetUrl ? ["", "Use the meeting link above to join. Please join a few minutes early."] : []),
          ...(attendee.ticketCode ? ["", `Your ticket code: ${attendee.ticketCode}`] : []),
          "",
          eventContactLine(event),
        ].filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n").trim(),
      }));
      const delivered = messages.length ? await sendMdiEmailBatch(messages, meetUrl || eventLink(event), meetUrl ? "Join the meeting" : "Open the event") : 0;
      await write("mdiEventReminders/" + id, { status: "sent", sentAt: Date.now(), startDatetime: publicEvent.startDatetime, recipients: messages.length, delivered });
    } catch (error) {
      console.error("Event reminder failed.", id, error instanceof Error ? error.message : "unknown error");
      await write("mdiEventReminders/" + id, null);
    }
  }
}

// ---- Day-before reminders and thank-you emails (same 5-minute cron) ----
const DAY_MS = 24 * 60 * 60 * 1000;

async function claimScheduledEmail(path: string, startDatetime: string, now: number) {
  const previous = await read(path);
  if (previous && previous.startDatetime === startDatetime && (previous.status === "sent" || now - Number(previous.startedAt || 0) < 10 * 60 * 1000)) return false;
  await write(path, { status: "sending", startedAt: now, startDatetime });
  return true;
}

async function sendScheduledEventEmails(now = Date.now()) {
  if (!envValue("RESEND_API_KEY")) return; // Wait until email is configured instead of marking anything sent.
  const [published, completed] = await Promise.all(["published", "completed"].map((status) => read("mdiPublicEvents", { orderBy: JSON.stringify("status"), equalTo: JSON.stringify(status) }).then((rows) => rows || {})));
  for (const [id, publicEvent] of [...Object.entries(published), ...Object.entries(completed)] as [string, any][]) {
    const start = Date.parse(publicEvent?.startDatetime || "");
    const end = Date.parse(publicEvent?.endDatetime || "");
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (publicEvent.status === "completed" && end > now) continue;
    const dayBefore = publicEvent.status === "published" && start - now <= DAY_MS && start - now > 2 * 60 * 60 * 1000;
    const afterwards = end < now && now - end < DAY_MS;
    if (!dayBefore && !afterwards) continue;
    const kind = dayBefore ? "day" : "thanks";
    const path = (kind === "day" ? "mdiEventDayReminders/" : "mdiEventThankYous/") + id;
    if (!(await claimScheduledEmail(path, publicEvent.startDatetime, now))) continue;
    try {
      const event = { ...publicEvent, ...(await read("mdiEvents/" + id) || {}) };
      if (event.autoEmails === false) { await write(path, { status: "sent", skipped: "auto emails off", sentAt: Date.now(), startDatetime: publicEvent.startDatetime }); continue; }
      const attendees = Object.values(await read("mdiEventRegistrationsByEvent/" + id) || {}).filter((row: any) => row?.status === "registered" && row?.email) as any[];
      const meetUrl = eventMeetUrl(event);
      const checkInUsed = attendees.some((attendee) => attendee.attendance === "present");
      const messages = attendees.map((attendee) => {
        const name = text(attendee.name, 120) || "there";
        const lines = kind === "day" ? [
          `Hi ${name},`, "",
          `A reminder that ${event.title} is ${eventDayPhrase(event, now)} at ${eventStartTime(event)}.`, "",
          `When: ${eventWhen(event)}`, ...eventPlaceLines(event),
          ...(attendee.ticketCode ? ["", `Your ticket code: ${attendee.ticketCode} (show this at check-in)`] : []),
          "", "Can't make it any more? Reply to this email so someone else can take your seat.", "",
          eventContactLine(event),
        ] : [
          `Hi ${name},`, "",
          !checkInUsed || attendee.attendance === "present" ? `Thank you for coming to ${event.title}. We hope it was useful.` : `We're sorry we missed you at ${event.title}.`,
          "", "We'd love to hear how it went, or what you'd like at the next one. Just reply to this email.",
          "", "See what's coming up next: https://milliondollaridea.online/events.html", "",
          eventContactLine(event),
        ];
        return {
          to: text(attendee.email, 254),
          subject: kind === "day" ? `${eventDayPhrase(event, now) === "today" ? "Today" : "Tomorrow"}: ${event.title}` : (!checkInUsed || attendee.attendance === "present" ? `Thanks for joining ${event.title}` : `We missed you at ${event.title}`),
          message: lines.filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n").trim(),
        };
      });
      const delivered = messages.length ? await sendMdiEmailBatch(messages, kind === "day" ? (meetUrl || eventLink(event)) : "https://milliondollaridea.online/events.html", kind === "day" ? (meetUrl ? "Meeting link" : "Open the event") : "See upcoming events") : 0;
      await write(path, { status: "sent", sentAt: Date.now(), startDatetime: publicEvent.startDatetime, recipients: messages.length, delivered });
    } catch (error) {
      console.error("Scheduled event email failed.", kind, id, error instanceof Error ? error.message : "unknown error");
      await write(path, null);
    }
  }
}

// ---- Guest event registration (no MDI account needed) ----
// A guest is identified per email address: the same email always maps to the same key, so one
// person can't take two seats with one email, and they can confirm their own payment later.
function isGuestKey(uid: string) { return uid.startsWith("g_"); }

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function guestKeyFor(email: string) {
  const clean = text(email, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw new BackendError(400, "Enter a valid email address for your registration.");
  return "g_" + (await sha256Hex("mdi-guest:" + clean)).slice(0, 30);
}

// Simple fixed-window limit per visitor address, stored in the database.
async function rateLimit(request: Request, bucket: string, limit: number, windowSeconds: number) {
  const ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
  const key = bucket + "_" + (await sha256Hex("mdi-rate:" + ip)).slice(0, 24);
  const now = Date.now();
  let blocked = false;
  await transaction("mdiRateLimits/" + key, (current) => {
    blocked = false;
    if (!current || Number(current.resetAt) <= now) return { count: 1, resetAt: now + windowSeconds * 1000 };
    if (Number(current.count) >= limit) { blocked = true; return undefined; }
    return { count: Number(current.count) + 1, resetAt: Number(current.resetAt) };
  });
  if (blocked) throw new BackendError(429, "Too many attempts from this connection. Please wait a few minutes and try again.");
}

async function guestEventAction(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BackendError(400, "A valid request is required.");
  const action = text(body.action, 20);
  const data = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : {};
  if (!["register", "order", "payment"].includes(action)) throw new BackendError(404, "This event action is not available.");
  // Signed-in visitors keep their tickets on their account; everyone else registers as a guest.
  let uid = "";
  if (request.headers.has("Authorization")) uid = (await authenticate(request)).uid;
  else uid = await guestKeyFor(data.email);
  if (action === "payment") await rateLimit(request, "evpay", 30, 600);
  else await rateLimit(request, "evreg", 12, 600);
  if (action === "register") return registerMdiEvent(uid, data);
  if (action === "order") return createMdiEventOrder(uid, data);
  return verifyMdiEventPayment(uid, data);
}

// ---- Founder Connect talent listings (people who want to join a startup) ----
const TALENT_AREAS = ["Engineering", "Design", "Product", "Marketing", "Sales", "Operations", "Finance", "Content", "Data & AI", "Other"];
const TALENT_EXPERIENCE: Record<string, string> = { student: "Student", early: "0–2 years", mid: "3–6 years", senior: "7+ years" };
const TALENT_AVAILABILITY: Record<string, string> = { "full-time": "Full-time", "part-time": "Part-time", weekends: "Evenings & weekends", freelance: "Project / freelance" };
const TALENT_LOOKING: Record<string, string> = { cofounder: "Co-founder role", "early-team": "Early team member", freelance: "Freelance work", internship: "Internship" };

function optionalHttps(value: unknown, label: string) {
  const raw = text(value, 300);
  if (!raw) return "";
  let url: URL;
  try { url = new URL(raw); } catch { throw new BackendError(400, `Enter a full ${label} link starting with https://.`); }
  if (url.protocol !== "https:") throw new BackendError(400, `${label} links must start with https://.`);
  return url.href;
}

function talentPublic(uid: string, row: any) {
  return {
    username: text(row.username, 20), displayName: text(row.displayName, 80), headline: text(row.headline, 80),
    areas: Array.isArray(row.areas) ? row.areas.slice(0, 3) : [], skills: Array.isArray(row.skills) ? row.skills.slice(0, 8) : [],
    experience: text(row.experience, 20), availability: text(row.availability, 20), lookingFor: Array.isArray(row.lookingFor) ? row.lookingFor.slice(0, 3) : [],
    location: text(row.location, 60), remote: row.remote === true, about: text(row.about, 400),
    portfolioUrl: text(row.portfolioUrl, 300), linkedinUrl: text(row.linkedinUrl, 300), githubUrl: text(row.githubUrl, 300),
    updatedAt: Number(row.updatedAt) || 0,
  };
}

function talentModeration(row: any) {
  const m = row?.moderation;
  return m?.status === "hidden" ? { status: "hidden", reason: text(m.reason, 300), hiddenAt: Number(m.hiddenAt) || 0, editedSince: Number(m.editedAt) > Number(m.hiddenAt) } : null;
}

async function saveMdiTalentListing(uid: string, data: any) {
  const [profile, existing] = await Promise.all([read("mdiProfiles/" + uid), read("mdiTalentDirectory/" + uid)]);
  if (!profile?.onboardingComplete || !profile.username) throw new BackendError(403, "Finish setting up your MDI profile first.");
  if (profile.isFounder === true) throw new BackendError(403, "Founder accounts list their startup instead. Talent listings are for people who want to join a team.");
  const listed = data.listed === true;
  const headline = text(data.headline, 80);
  const areas = [...new Set((Array.isArray(data.areas) ? data.areas : []).map((a: unknown) => text(a, 30)))].filter((a) => TALENT_AREAS.includes(a)).slice(0, 3);
  const skills = [...new Set((Array.isArray(data.skills) ? data.skills : []).map((v: unknown) => text(v, 30)).filter(Boolean))].slice(0, 8);
  const experience = text(data.experience, 20);
  const availability = text(data.availability, 20);
  const lookingFor = [...new Set((Array.isArray(data.lookingFor) ? data.lookingFor : []).map((v: unknown) => text(v, 20)))].filter((v) => TALENT_LOOKING[v]).slice(0, 3);
  const location = text(data.location, 60);
  const about = text(data.about, 400);
  if (listed) {
    if (headline.length < 3) throw new BackendError(400, "Add a headline, like “Full-stack developer” or “Growth marketer”.");
    if (!areas.length) throw new BackendError(400, "Choose at least one area you work in.");
    if (!skills.length) throw new BackendError(400, "Add at least one skill.");
    if (!TALENT_EXPERIENCE[experience]) throw new BackendError(400, "Choose your experience level.");
    if (!TALENT_AVAILABILITY[availability]) throw new BackendError(400, "Choose how much time you can give.");
    if (!lookingFor.length) throw new BackendError(400, "Choose what kind of role you're looking for.");
    if (about.length < 20) throw new BackendError(400, "Write a short line about yourself (at least 20 characters).");
  }
  const record = {
    uid, listed, username: text(profile.username, 20).toLowerCase(), displayName: text(profile.displayName || profile.username, 80),
    headline, areas, skills, experience, availability, lookingFor, location, remote: data.remote === true, about,
    portfolioUrl: optionalHttps(data.portfolioUrl, "portfolio"), linkedinUrl: optionalHttps(data.linkedinUrl, "LinkedIn"), githubUrl: optionalHttps(data.githubUrl, "GitHub"),
    updatedAt: Date.now(),
    // Only an admin can lift a moderation hide; editing just flags the listing for another look.
    moderation: existing?.moderation?.status === "hidden" ? { ...existing.moderation, editedAt: Date.now() } : null,
  };
  await write("mdiTalentDirectory/" + uid, record);
  return { listing: { ...talentPublic(uid, record), listed, moderation: talentModeration(record) } };
}

async function getMyTalentListing(uid: string) {
  const row = await read("mdiTalentDirectory/" + uid);
  return { listing: row ? { ...talentPublic(uid, row), listed: row.listed === true, moderation: talentModeration(row) } : null };
}

async function publicTalentList() {
  const rows = Object.entries(await read("mdiTalentDirectory") || {}) as [string, any][];
  const talent = rows.filter(([, row]) => row?.listed === true && row?.username && row?.moderation?.status !== "hidden").map(([uid, row]) => talentPublic(uid, row))
    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 300);
  return { talent };
}

// ---- Founder → talent intros ----
// A verified founder sends a short note to someone listed on Founder Connect. Nobody's email is shared
// until the talent accepts; then both sides get each other's email. Stored only for these two people.
const INTRO_DAILY_LIMIT = 10;
const INTRO_ROLES: Record<string, string> = { cofounder: "Co-founder", "early-team": "Early team member", freelance: "Freelance project", internship: "Internship" };

function introView(id: string, row: any, viewerUid: string) {
  const isFounder = row.founderUid === viewerUid;
  const accepted = row.status === "accepted";
  return {
    id, status: text(row.status, 20), role: text(row.role, 20), roleLabel: INTRO_ROLES[row.role] || "",
    message: text(row.message, 600), reply: text(row.reply, 300), createdAt: Number(row.createdAt) || 0, respondedAt: Number(row.respondedAt) || 0,
    direction: isFounder ? "sent" : "received",
    founder: { name: text(row.founderName, 80), username: text(row.founderUsername, 20), startupName: text(row.startupName, 100), email: accepted && !isFounder ? text(row.founderEmail, 254) : "" },
    talent: { name: text(row.talentName, 80), username: text(row.talentUsername, 20), headline: text(row.talentHeadline, 80), email: accepted && isFounder ? text(row.talentEmail, 254) : "" },
  };
}

async function sendTalentIntro(uid: string, data: any) {
  const username = text(data.username, 20).toLowerCase().replace(/^@/, "");
  const message = text(data.message, 600);
  const role = text(data.role, 20);
  if (!INTRO_ROLES[role]) throw new BackendError(400, "Choose what kind of role you're offering.");
  if (message.length < 30) throw new BackendError(400, "Write a little more about your startup and why you're reaching out (at least 30 characters).");
  const [profile, verification] = await Promise.all([read("mdiProfiles/" + uid), read("mdiFounderVerifications/" + uid)]);
  if (profile?.isFounder !== true || !profile.onboardingComplete) throw new BackendError(403, "Only founders can send intros to talent.");
  if (verification?.status !== "approved") throw new BackendError(403, "Get your founder profile verified first. Verified founders can send intros.");
  const directory = Object.entries(await read("mdiTalentDirectory") || {}) as [string, any][];
  const match = directory.find(([, row]) => text(row?.username, 20).toLowerCase() === username);
  if (!match) throw new BackendError(404, "That person is no longer listed on Founder Connect.");
  const [talentUid, listing] = match;
  if (talentUid === uid) throw new BackendError(400, "You can't send an intro to yourself.");
  if (listing.listed !== true || listing.moderation?.status === "hidden") throw new BackendError(404, "That person is no longer listed on Founder Connect.");
  const pairPath = `mdiTalentIntroPairs/${uid}_${talentUid}`;
  const pair = await read(pairPath);
  if (pair?.introId) {
    const prior = await read("mdiTalentIntros/" + pair.introId);
    if (prior?.status === "pending") throw new BackendError(409, `You already sent ${text(listing.displayName, 80)} an intro. Wait for their reply.`);
    if (prior?.status === "accepted") throw new BackendError(409, `${text(listing.displayName, 80)} already accepted your intro. Check your email for their contact.`);
    if (prior?.status === "declined" && Date.now() - Number(prior.respondedAt || 0) < 30 * 24 * 60 * 60 * 1000) throw new BackendError(409, `${text(listing.displayName, 80)} passed on your last intro. You can reach out again 30 days after that.`);
  }
  const today = istDay(Date.now());
  const quota = await transaction(`mdiTalentIntroQuota/${uid}/${today}`, (current) => (Number(current) || 0) >= INTRO_DAILY_LIMIT ? undefined : (Number(current) || 0) + 1);
  if (!quota.committed) throw new BackendError(429, `You can send up to ${INTRO_DAILY_LIMIT} intros a day. Try again tomorrow.`);
  const [founderUser, talentUser] = await Promise.all([lookupUser(uid).catch(() => null), lookupUser(talentUid).catch(() => null)]);
  const now = Date.now();
  const introId = adminAuditId();
  const record = {
    founderUid: uid, talentUid, status: "pending", role, message, createdAt: now, updatedAt: now,
    founderName: text(profile.displayName || profile.username, 80), founderUsername: text(profile.username, 20), startupName: text(profile.startupName, 100) || "an early-stage startup",
    founderEmail: text(founderUser?.email, 254),
    talentName: text(listing.displayName, 80), talentUsername: text(listing.username, 20), talentHeadline: text(listing.headline, 80), talentEmail: text(talentUser?.email, 254),
  };
  await patch({
    ["mdiTalentIntros/" + introId]: record,
    [`mdiTalentIntroIndex/${uid}/${introId}`]: now,
    [`mdiTalentIntroIndex/${talentUid}/${introId}`]: now,
    [pairPath]: { introId, at: now },
    [`mdiNotifications/${talentUid}/${adminAuditId()}`]: { type: "talent_intro", title: `${record.founderName} wants to talk`, message: `${record.founderName} from ${record.startupName} sent you an intro about a ${INTRO_ROLES[role].toLowerCase()} role.`, createdAt: now, read: false },
  });
  if (record.talentEmail) {
    await sendMdiEmail(record.talentEmail, `${record.founderName} from ${record.startupName} wants to talk`, [
      `Hi ${record.talentName},`, "",
      `${record.founderName}, a verified founder on MILLION DOLLAR IDEA, saw your Founder Connect listing and sent you an intro.`, "",
      `Startup: ${record.startupName}`, `Role: ${INTRO_ROLES[role]}`, "", `Their note:`, message, "",
      "Open your profile to accept or pass. Your email is only shared with them if you accept.",
    ].join("\n"), "https://milliondollaridea.online/profile.html#intros", "Reply to the intro").catch(() => false);
  }
  await writeAdminAudit({ uid, email: record.founderEmail }, "send", "talent_intro", introId, { talent: record.talentUsername });
  return { intro: introView(introId, record, uid) };
}

async function listTalentIntros(uid: string) {
  const index = await read("mdiTalentIntroIndex/" + uid) || {};
  const ids = Object.entries(index).sort((a: any, b: any) => Number(b[1]) - Number(a[1])).slice(0, 100).map(([id]) => id);
  const rows = await Promise.all(ids.map(async (id) => [id, await read("mdiTalentIntros/" + id)] as [string, any]));
  const intros = rows.filter(([, row]) => row && (row.founderUid === uid || row.talentUid === uid)).map(([id, row]) => introView(id, row, uid));
  return { received: intros.filter((row) => row.direction === "received"), sent: intros.filter((row) => row.direction === "sent") };
}

async function respondTalentIntro(uid: string, data: any) {
  const introId = requireId(data.introId, "intro");
  const accept = data.accept === true;
  const reply = text(data.reply, 300);
  const path = "mdiTalentIntros/" + introId;
  const now = Date.now();
  const result = await transaction(path, (current) => {
    if (!current || current.talentUid !== uid) throw new BackendError(404, "That intro could not be found.");
    if (current.status !== "pending") return undefined;
    return { ...current, status: accept ? "accepted" : "declined", reply, respondedAt: now, updatedAt: now };
  });
  const row = result.value || await read(path);
  if (!result.committed) return { intro: introView(introId, row, uid), alreadyAnswered: true };
  await write(`mdiNotifications/${row.founderUid}/${adminAuditId()}`, accept
    ? { type: "talent_intro_accepted", title: `${row.talentName} accepted your intro`, message: `You can now email ${row.talentName} at ${row.talentEmail}.`, createdAt: now, read: false }
    : { type: "talent_intro_declined", title: `${row.talentName} passed on your intro`, message: reply || "They're not looking for this right now.", createdAt: now, read: false });
  if (row.founderEmail) {
    const lines = accept ? [
      `Hi ${row.founderName},`, "", `Good news: ${row.talentName} (@${row.talentUsername}, ${row.talentHeadline}) accepted your intro.`, "",
      `Their email: ${row.talentEmail}`, ...(reply ? ["", `Their note: ${reply}`] : []), "",
      `They also have your email (${row.founderEmail}), so either of you can start the conversation. If it's a fit, invite them to your team from your workspace using their username @${row.talentUsername}.`,
    ] : [
      `Hi ${row.founderName},`, "", `${row.talentName} passed on your intro for now.`, ...(reply ? ["", `Their note: ${reply}`] : []), "",
      "There are more people on Founder Connect who are ready to join a startup.",
    ];
    await sendMdiEmail(row.founderEmail, accept ? `${row.talentName} accepted your intro` : `${row.talentName} passed on your intro`, lines.join("\n"),
      accept ? "https://milliondollaridea.online/workspace.html?view=Team&invite=" + encodeURIComponent(row.talentUsername) : "https://milliondollaridea.online/founder-connect.html#talent",
      accept ? "Invite them to your team" : "Browse Founder Connect").catch(() => false);
  }
  if (accept && row.talentEmail) {
    await sendMdiEmail(row.talentEmail, `You're connected with ${row.founderName}`, [
      `Hi ${row.talentName},`, "", `You accepted ${row.founderName}'s intro. Here's how to reach them:`, "",
      `${row.founderName} · ${row.startupName}`, `Email: ${row.founderEmail}`, "", "They have your email too. Good luck!",
    ].join("\n"), "https://milliondollaridea.online/profile.html#intros", "See your intros").catch(() => false);
  }
  return { intro: introView(introId, row, uid) };
}

// Admin review of talent listings: list everything, hide with a reason, or restore.
async function adminTalentAction(admin: { uid: string; email: string }, data: any) {
  const op = text(data.operation, 20);
  if (op === "list") {
    const rows = Object.entries(await read("mdiTalentDirectory") || {}) as [string, any][];
    const talent = rows.filter(([, row]) => row?.username).map(([uid, row]) => ({
      ...talentPublic(uid, row), uid, listed: row.listed === true, moderation: talentModeration(row),
    })).sort((a, b) => b.updatedAt - a.updatedAt);
    await writeAdminAudit(admin, "list", "talent", "all", { count: talent.length });
    return { talent };
  }
  const uid = requireId(data.uid, "listing");
  const row = await read("mdiTalentDirectory/" + uid);
  if (!row) throw new BackendError(404, "That listing no longer exists.");
  const now = Date.now();
  if (op === "hide") {
    const reason = text(data.reason, 300);
    if (reason.length < 5) throw new BackendError(400, "Tell the person why their listing is hidden (at least 5 characters).");
    await patch({
      [`mdiTalentDirectory/${uid}/moderation`]: { status: "hidden", reason, hiddenAt: now, hiddenBy: admin.uid },
      [`mdiNotifications/${uid}/${adminAuditId()}`]: { type: "talent_hidden", title: "Your Founder Connect listing is hidden", message: `MDI hid your talent listing: ${reason} Edit your listing and we'll take another look.`, createdAt: now, read: false },
    });
    await writeAdminAudit(admin, "hide", "talent", uid, { reason });
    return { uid, moderation: talentModeration({ moderation: { status: "hidden", reason, hiddenAt: now } }) };
  }
  if (op === "restore") {
    await patch({
      [`mdiTalentDirectory/${uid}/moderation`]: null,
      ...(row.moderation ? { [`mdiNotifications/${uid}/${adminAuditId()}`]: { type: "talent_restored", title: "Your Founder Connect listing is visible again", message: "Founders can find you on Founder Connect again.", createdAt: now, read: false } } : {}),
    });
    await writeAdminAudit(admin, "restore", "talent", uid);
    return { uid, moderation: null };
  }
  throw new BackendError(404, "Admin talent action not found.");
}

async function createMdiEventOrder(uid: string, data: any) {
  const id = requireId(data.eventId, "MDI event");
  const event = await openEventForRegistration(id, uid);
  const plan = pickPlan(event, data.planId);
  if (!(Number(plan.priceInr) > 0)) throw new BackendError(400, "This plan is free. Register without payment.");
  const user = isGuestKey(uid) ? null : await lookupUser(uid);
  const registrant = readRegistrant(data, user);
  const capacity = await read("mdiEventCounts/" + id);
  if (event.capacity != null && (Number(capacity?.count ?? capacity) || 0) >= Number(event.capacity)) throw new BackendError(409, "This event is full.");
  const amountPaise = Number(plan.priceInr) * 100;
  const { keyId } = razorpayApiCredentials();
  const order = await razorpayApi("/orders", "POST", {
    amount: amountPaise, currency: "INR", receipt: ("mdi-ev-" + id.slice(0, 12) + "-" + Date.now().toString(36)).slice(0, 40),
    notes: { mdi_purpose: "event_registration", event_id: id, plan_id: plan.id, firebase_uid: uid },
  });
  if (!order?.id) throw new BackendError(502, "Razorpay did not return an order for this ticket.");
  const orderId = String(order.id);
  const now = Date.now();
  await patch({
    [`mdiEventPayments/${id}/${orderId}`]: { uid, eventId: id, orderId, planId: plan.id, planName: plan.name, amountPaise, currency: "INR", ...registrant, status: "awaiting_payment", createdAt: now, updatedAt: now },
    [`mdiEventPendingOrders/${uid}/${id}`]: { orderId, planName: plan.name, amountInr: Number(plan.priceInr), createdAt: now },
  });
  return { orderId, amount: amountPaise, currency: "INR", keyId, eventTitle: event.title, planName: plan.name, prefill: { name: registrant.name, email: registrant.email, contact: registrant.phone } };
}

async function verifyMdiEventPayment(uid: string, data: any) {
  const id = requireId(data.eventId, "MDI event");
  const orderId = text(data.orderId, 100);
  if (!/^order_[A-Za-z0-9]+$/.test(orderId)) throw new BackendError(400, "This payment could not be found.");
  const path = `mdiEventPayments/${id}/${orderId}`;
  const record = await read(path);
  if (!record || record.uid !== uid) throw new BackendError(403, "This payment does not match your registration.");
  if (record.status === "paid") return { registered: true, alreadyConfirmed: true };
  if (record.status === "paid_event_full") throw new BackendError(409, "Your payment was received, but the event filled up first. MDI will contact you about a refund.");
  const paymentId = text(data.paymentId, 100);
  const signature = text(data.signature, 256).toLowerCase();
  if (paymentId && signature) {
    const { keySecret } = razorpayApiCredentials();
    if (!constantTimeEqual(await hmacHex(keySecret, orderId + "|" + paymentId), signature)) throw new BackendError(400, "Razorpay could not verify this payment.");
  }
  // Trust only what Razorpay reports for this order, never the browser.
  const payments = await razorpayApi("/orders/" + encodeURIComponent(orderId) + "/payments", "GET");
  const items: any[] = Array.isArray(payments?.items) ? payments.items : [];
  const captured = items.find((item) => item.status === "captured" && item.order_id === orderId && Number(item.amount) === Number(record.amountPaise) && item.currency === "INR");
  if (!captured) {
    if (items.some((item) => item.status === "authorized")) throw new BackendError(409, "Razorpay is still confirming your payment. Try again in a minute.");
    throw new BackendError(402, "No completed payment was found for this ticket yet.");
  }
  const claim = await transaction(path, (current) => current && current.status === "awaiting_payment" ? { ...current, status: "processing", updatedAt: Date.now() } : undefined);
  if (!claim.committed) {
    const latest = await read(path);
    if (latest?.status === "paid") return { registered: true, alreadyConfirmed: true };
    throw new BackendError(409, "Your payment is being confirmed. Refresh in a moment.");
  }
  const event = await read("mdiEvents/" + id);
  const registration = {
    name: record.name, email: record.email, phone: record.phone, stage: record.stage, ideaSummary: record.ideaSummary || "",
    planId: record.planId, planName: record.planName, amountInr: Number(record.amountPaise) / 100,
    paymentStatus: "paid", paymentId: String(captured.id), orderId, status: "registered", attendance: "unknown", ticketCode: makeTicketCode(), registeredAt: Date.now(),
  };
  try {
    await seatRegistrant(id, uid, event || {}, registration);
  } catch (error) {
    const full = error instanceof BackendError && error.status === 409 && /full/i.test(error.message);
    await write(path, { ...record, status: full ? "paid_event_full" : "awaiting_payment", paymentId: String(captured.id), updatedAt: Date.now() });
    if (full) throw new BackendError(409, "Your payment was received, but the event filled up first. MDI will contact you about a refund.");
    throw error;
  }
  await patch({ [path]: { ...record, status: "paid", paymentId: String(captured.id), paidAt: Date.now(), updatedAt: Date.now() }, [`mdiEventPendingOrders/${uid}/${id}`]: null });
  const emailed = event ? await sendRegistrationEmail(event, registration) : false;
  return { registered: true, emailed };
}

async function sendMdiEmail(to: string, subject: string, message: string, link = "https://milliondollaridea.online/events.html", linkLabel = "Open MILLION DOLLAR IDEA") {
  return (await sendMdiEmailBatch([{ to, subject, message }], link, linkLabel)) === 1;
}

async function sendMdiEmailBatch(messages: { to: string; subject: string; message: string }[], link: string, linkLabel: string) {
  const apiKey = envValue("RESEND_API_KEY");
  const valid = messages.filter((item) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.to));
  if (!apiKey || !valid.length) return 0;
  const from = envValue("RESEND_FROM_EMAIL") || "MILLION DOLLAR IDEA <notifications@milliondollaridea.online>";
  const html = (message: string) => `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#151812">${escapeEmailHtml(message).replace(/\n/g, "<br>")}<p><a href="${escapeEmailHtml(link)}">${escapeEmailHtml(linkLabel)}</a></p></div>`;
  let accepted = 0;
  for (let start = 0; start < valid.length; start += 100) {
    const chunk = valid.slice(start, start + 100).map((item) => ({ from, to: [item.to], subject: item.subject, text: item.message + "\n\n" + link, html: html(item.message) }));
    try {
      const response = await fetch(chunk.length === 1 ? "https://api.resend.com/emails" : "https://api.resend.com/emails/batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(chunk.length === 1 ? chunk[0] : chunk),
      });
      if (response.ok) accepted += chunk.length;
      else console.error("MDI email batch was not accepted by the mail provider.", response.status);
    } catch (error) {
      console.error("MDI email batch could not be sent.", error instanceof Error ? error.message : "unknown error");
    }
  }
  return accepted;
}

const BROADCAST_PRESETS = new Set(["date_change", "time_change", "cancelled", "custom"]);

async function broadcastEventMessage(admin: { uid: string; email: string }, id: string, prior: any, data: any) {
  const preset = text(data.preset, 20);
  const subject = text(data.subject, 150);
  const message = text(data.message, 2000);
  if (!BROADCAST_PRESETS.has(preset)) throw new BackendError(400, "Choose a message type.");
  if (subject.length < 3 || message.length < 10) throw new BackendError(400, "Add a subject and a message of at least 10 characters.");
  const last = await read("mdiEventBroadcastLocks/" + id);
  if (Number(last?.at) > Date.now() - 60_000) throw new BackendError(429, "A message was just sent for this event. Wait a minute before sending another.");
  await write("mdiEventBroadcastLocks/" + id, { at: Date.now(), by: admin.uid });
  let event = prior;
  if (preset === "cancelled" && data.alsoCancel === true && prior.status !== "cancelled") {
    event = { ...prior, status: "cancelled", updatedAt: Date.now(), updatedBy: admin.uid };
    await write("mdiEvents/" + id, event); await write("mdiPublicEvents/" + id, workerEventObject(event));
    await writeAdminAudit(admin, "cancel", "event", id, { title: event.title, via: "broadcast" });
  }
  const attendees = Object.entries(await read("mdiEventRegistrationsByEvent/" + id) || {}).filter(([, row]: [string, any]) => row?.status === "registered") as [string, any][];
  const now = Date.now();
  const changes: Record<string, unknown> = {};
  for (const [attendeeUid] of attendees) {
    if (isGuestKey(attendeeUid)) continue; // guests have no account; they get the email only
    changes[`mdiNotifications/${attendeeUid}/${adminAuditId()}`] = { type: "event_" + preset, title: subject, message: message.slice(0, 500), eventId: id, eventTitle: event.title, createdAt: now, read: false };
  }
  if (Object.keys(changes).length) await patch(changes);
  const footer = eventContactLine(event);
  const delivered = await sendMdiEmailBatch(attendees.map(([, row]) => ({ to: text(row.email, 254), subject, message: `Hi ${text(row.name, 100) || "there"},\n\n${message}${footer ? "\n\n" + footer : ""}` })), eventLink(event), "Open the event");
  const broadcastId = adminAuditId();
  await write(`mdiEventBroadcasts/${id}/${broadcastId}`, { preset, subject, message, sentBy: admin.email, sentAt: now, recipients: attendees.length, delivered });
  await writeAdminAudit(admin, "broadcast", "event", id, { preset, recipients: attendees.length, delivered });
  return { recipients: attendees.length, delivered, emailConfigured: Boolean(envValue("RESEND_API_KEY")), event: workerEventObject(event, true) };
}

function istDay(value: number | string | Date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}

async function trackEventView(id: string, uid: string | null, visitorId: string) {
  const base = "mdiEventStats/" + id;
  const inc = { ".sv": { increment: 1 } };
  const updates: Record<string, unknown> = { [base + "/views"]: inc, [base + "/daily/" + istDay() + "/views"]: inc };
  const [seenVisitor, seenViewer, unique] = await Promise.all([
    visitorId ? read(base + "/visitors/" + visitorId) : Promise.resolve(null),
    uid ? read(base + "/viewers/" + uid) : Promise.resolve(null),
    read(base + "/uniqueVisitors"),
  ]);
  if (visitorId && !seenVisitor && Number(unique || 0) < 50000) { updates[base + "/visitors/" + visitorId] = true; updates[base + "/uniqueVisitors"] = inc; }
  if (uid && !seenViewer) { updates[base + "/viewers/" + uid] = Date.now(); updates[base + "/signedInViewers"] = inc; }
  await patch(updates);
}

async function requestMdiEventRefund(uid: string, data: any) {
  const id = requireId(data.eventId, "MDI event");
  const reason = text(data.reason, 500);
  if (reason.length < 10) throw new BackendError(400, "Tell us briefly why you need a refund (at least 10 characters).");
  const registration = await read(`mdiEventRegistrations/${uid}/${id}`);
  if (!registration || registration.status !== "registered") throw new BackendError(404, "You don't have a ticket for this event.");
  if (registration.paymentStatus !== "paid") throw new BackendError(400, "Only paid tickets can be refunded. Free tickets can be cancelled.");
  if (["requested", "processing", "refunded"].includes(registration.refundStatus)) throw new BackendError(409, "A refund request for this ticket is already being handled.");
  const now = Date.now();
  const updates: Record<string, unknown> = {};
  for (const path of [`mdiEventRegistrations/${uid}/${id}`, `mdiEventRegistrationsByEvent/${id}/${uid}`]) {
    updates[path + "/refundStatus"] = "requested"; updates[path + "/refundReason"] = reason; updates[path + "/refundRequestedAt"] = now;
    updates[path + "/refundNote"] = null;
  }
  await patch(updates);
  const event = await read("mdiEvents/" + id);
  if (event?.contactEmail) await sendMdiEmail(text(event.contactEmail, 254), `Refund request: ${event.title}`, `${registration.name} (${registration.email}) asked for a refund of ${inr(Number(registration.amountInr) || 0)} for ${event.title}.\n\nReason: ${reason}\n\nPayment ID: ${registration.paymentId || "—"}\n\nApprove or decline it in Admin → Events → Dashboard. Approving sends the money back through Razorpay.`, "https://milliondollaridea.online/admin-events.html", "Open event admin");
  return { refundStatus: "requested" };
}

async function decideEventRefund(admin: { uid: string; email: string }, id: string, prior: any, data: any) {
  const attendeeUid = requireId(data.uid, "attendee");
  const decision = text(data.decision, 20);
  const note = text(data.note, 500);
  if (!["refunded", "declined"].includes(decision)) throw new BackendError(400, "Choose refund or decline.");
  if (decision === "declined" && note.length < 5) throw new BackendError(400, "Tell the attendee why the refund was declined.");
  const eventPath = `mdiEventRegistrationsByEvent/${id}/${attendeeUid}`;
  const userPath = `mdiEventRegistrations/${attendeeUid}/${id}`;
  // Claim the request first so two admins can't refund the same ticket twice.
  const claim = await transaction(eventPath, (current) => current && current.refundStatus === "requested" ? { ...current, refundStatus: decision === "refunded" ? "processing" : "requested" } : undefined);
  if (!claim.committed) throw new BackendError(409, "This refund request is no longer waiting for a decision.");
  const registration = claim.value;
  const now = Date.now();
  const amountInr = Number(registration.amountInr) || 0;
  let refund: any = null;
  if (decision === "refunded") {
    const paymentId = text(registration.paymentId, 100);
    try {
      if (!/^pay_[A-Za-z0-9]+$/.test(paymentId) || amountInr <= 0) throw new BackendError(400, "This ticket has no Razorpay payment to refund.");
      refund = await razorpayApi("/payments/" + encodeURIComponent(paymentId) + "/refund", "POST", {
        amount: Math.round(amountInr * 100), speed: "normal",
        receipt: ("mdi-rf-" + id.slice(0, 12) + "-" + attendeeUid.slice(0, 10)).slice(0, 40),
        notes: { mdi_purpose: "event_refund", event_id: id, firebase_uid: attendeeUid },
      });
      if (!refund?.id) throw new BackendError(502, "Razorpay did not confirm the refund.");
    } catch (error) {
      await patch({ [eventPath + "/refundStatus"]: "requested", [userPath + "/refundStatus"]: "requested" });
      if (error instanceof BackendError && error.status === 400) throw error;
      throw new BackendError(502, "Razorpay could not start this refund. Check the payment in your Razorpay dashboard and try again. Nothing was refunded.");
    }
  }
  const updates: Record<string, unknown> = {};
  for (const path of [userPath, eventPath]) {
    updates[path + "/refundStatus"] = decision; updates[path + "/refundNote"] = note; updates[path + "/refundDecidedAt"] = now; updates[path + "/refundDecidedBy"] = admin.email;
    if (decision === "refunded") {
      updates[path + "/status"] = "refunded";
      updates[path + "/razorpayRefundId"] = String(refund.id);
      updates[path + "/razorpayRefundStatus"] = text(refund.status, 20) || "pending";
    }
  }
  if (decision === "refunded") await changeEventCapacity(id, attendeeUid, "cancel").catch(() => {});
  await patch(updates);
  const title = decision === "refunded" ? "Refund started" : "Refund request declined";
  const message = decision === "refunded"
    ? `Your refund of ${inr(amountInr)} for ${prior.title} has been sent through Razorpay (refund ID ${refund.id}). It goes back to your original payment method, usually within 5–7 working days.${note ? "\n\n" + note : ""}`
    : `Your refund request for ${prior.title} was declined.\n\n${note}\n\nYour ticket is still valid.`;
  await patch({ [`mdiNotifications/${attendeeUid}/${adminAuditId()}`]: { type: "event_refund_" + decision, title, message: message.slice(0, 500), eventId: id, eventTitle: prior.title, createdAt: now, read: false } });
  await sendMdiEmail(text(registration.email, 254), `${title}: ${prior.title}`, `Hi ${text(registration.name, 100)},\n\n${message}${eventContactLine(prior) ? "\n\n" + eventContactLine(prior) : ""}`, "https://milliondollaridea.online/my-tickets.html", "See your tickets");
  await writeAdminAudit(admin, "refund_" + decision, "event_registration", id, { attendeeUid, amountInr, razorpayRefundId: refund?.id || null });
  return { refundStatus: decision, razorpayRefundId: refund?.id || null, razorpayRefundStatus: refund?.status || null };
}

// Registrations made before ticket codes existed get one the first time they're read.
async function ensureTicketCodes(eventId: string, rows: [string, any][]) {
  const changes: Record<string, unknown> = {};
  for (const [uid, row] of rows) {
    if (!row || row.ticketCode || (row.status && row.status !== "registered")) continue;
    row.ticketCode = makeTicketCode();
    changes[`mdiEventRegistrations/${uid}/${eventId}/ticketCode`] = row.ticketCode;
    changes[`mdiEventRegistrationsByEvent/${eventId}/${uid}/ticketCode`] = row.ticketCode;
  }
  if (Object.keys(changes).length) await patch(changes);
}

async function listMyEventTickets(uid: string) {
  const rows = await read("mdiEventRegistrations/" + uid) || {};
  const tickets = await Promise.all(Object.entries(rows).map(async ([eventId, row]: [string, any]) => {
    const event = await read("mdiPublicEvents/" + eventId) || {};
    await ensureTicketCodes(eventId, [[uid, row]]).catch(() => undefined);
    let refundState = text(row.razorpayRefundStatus, 20);
    if (row.razorpayRefundId && refundState && refundState !== "processed" && refundState !== "failed") {
      try {
        const refund = await razorpayApi("/refunds/" + encodeURIComponent(String(row.razorpayRefundId)), "GET");
        if (refund?.status && refund.status !== refundState) {
          refundState = text(refund.status, 20);
          await patch({ [`mdiEventRegistrations/${uid}/${eventId}/razorpayRefundStatus`]: refundState, [`mdiEventRegistrationsByEvent/${eventId}/${uid}/razorpayRefundStatus`]: refundState });
        }
      } catch { /* show the last known status */ }
    }
    const ended = Date.parse(event.endDatetime || "") < Date.now();
    return {
      eventId, title: text(event.title || "MDI event", 160), slug: text(event.slug, 150), startDatetime: event.startDatetime || "", timezone: event.timezone || "Asia/Kolkata", eventStatus: text(event.status, 20),
      planName: text(row.planName, 60) || "General entry", amountInr: Number(row.amountInr) || 0, paymentStatus: text(row.paymentStatus, 20) || "free", paymentId: text(row.paymentId, 100),
      status: text(row.status, 20) || "registered", registeredAt: Number(row.registeredAt) || 0,
      ticketCode: row.status === undefined || row.status === "registered" ? text(row.ticketCode, 20) : "", attendance: text(row.attendance, 20), checkedInAt: Number(row.checkedInAt) || 0,
      refundStatus: text(row.refundStatus, 20), refundReason: text(row.refundReason, 500), refundNote: text(row.refundNote, 500),
      refundRequestedAt: Number(row.refundRequestedAt) || 0, refundDecidedAt: Number(row.refundDecidedAt) || 0,
      razorpayRefundId: text(row.razorpayRefundId, 100), razorpayRefundStatus: refundState,
      canRequestRefund: row.status === "registered" && row.paymentStatus === "paid" && !["requested", "processing", "refunded"].includes(row.refundStatus) && (!ended || event.status === "cancelled"),
    };
  }));
  return { tickets: tickets.sort((a, b) => Date.parse(b.startDatetime || "0") - Date.parse(a.startDatetime || "0")) };
}

async function eventStats(admin: { uid: string; email: string }, id: string, event: any) {
  const [stats, regRows, paymentRows, broadcastRows, count] = await Promise.all([
    Promise.all(["views", "uniqueVisitors", "signedInViewers", "daily"].map((key) => read("mdiEventStats/" + id + "/" + key)))
      .then(([views, uniqueVisitors, signedInViewers, dailyRows]) => ({ views, uniqueVisitors, signedInViewers, daily: dailyRows }))
      .catch(() => null) as Promise<any>,
    read("mdiEventRegistrationsByEvent/" + id), read("mdiEventPayments/" + id), read("mdiEventBroadcasts/" + id), read("mdiEventCounts/" + id),
  ]);
  await ensureTicketCodes(id, Object.entries(regRows || {}) as [string, any][]).catch(() => undefined);
  const all = Object.entries(regRows || {}).map(([uid, row]: [string, any]) => ({ uid, ...row }));
  const plans = eventPlans(event).map((plan: any) => ({ id: plan.id, name: plan.name, priceInr: Number(plan.priceInr) || 0, registrations: 0, paid: 0, revenueInr: 0, refunded: 0 }));
  const planFor = (row: any) => plans.find((plan) => plan.id === row.planId) || plans.find((plan) => plan.name === row.planName) || plans[0];
  for (const row of all) {
    const plan = planFor(row);
    if (row.status === "refunded") { plan.refunded += 1; continue; }
    plan.registrations += 1;
    if (row.paymentStatus === "paid") { plan.paid += 1; plan.revenueInr += Number(row.amountInr) || 0; }
  }
  const active = all.filter((row) => row.status === undefined || row.status === "registered");
  const refunds = all.filter((row) => row.refundStatus).map((row) => ({
    uid: row.uid, name: text(row.name, 100), email: text(row.email, 254), planName: text(row.planName, 60), amountInr: Number(row.amountInr) || 0,
    paymentId: text(row.paymentId, 100), reason: text(row.refundReason, 500), status: text(row.refundStatus, 20), note: text(row.refundNote, 500),
    razorpayRefundId: text(row.razorpayRefundId, 100), razorpayRefundStatus: text(row.razorpayRefundStatus, 20),
    requestedAt: Number(row.refundRequestedAt) || 0, decidedAt: Number(row.refundDecidedAt) || 0,
  })).sort((a, b) => b.requestedAt - a.requestedAt);
  const payments = Object.values(paymentRows || {}) as any[];
  const daily: Record<string, { views: number; registrations: number }> = {};
  for (const [day, row] of Object.entries(stats?.daily || {}) as [string, any][]) daily[day] = { views: Number(row?.views) || 0, registrations: 0 };
  for (const row of all) { if (!row.registeredAt) continue; const day = istDay(Number(row.registeredAt)); daily[day] = daily[day] || { views: 0, registrations: 0 }; daily[day].registrations += 1; }
  const registrations = active.map((row) => ({
    key: row.uid, ticketCode: text(row.ticketCode, 20), attendance: text(row.attendance, 20), checkedInAt: Number(row.checkedInAt) || 0,
    name: text(row.name, 100), email: text(row.email, 254), phone: text(row.phone, 24), stage: EVENT_STAGES[text(row.stage, 20)] || text(row.projectName, 120),
    planName: text(row.planName, 60) || "General entry", amountInr: Number(row.amountInr) || 0, paymentStatus: text(row.paymentStatus, 20) || "free",
    paymentId: text(row.paymentId, 100), refundStatus: text(row.refundStatus, 20), registeredAt: Number(row.registeredAt) || 0,
  })).sort((a, b) => b.registeredAt - a.registeredAt);
  await writeAdminAudit(admin, "view_stats", "event", id, { registrations: registrations.length });
  return {
    event: workerEventObject(event, true),
    totals: {
      views: Number(stats?.views) || 0, uniqueVisitors: Number(stats?.uniqueVisitors) || 0, signedInViewers: Number(stats?.signedInViewers) || 0,
      checkoutsStarted: payments.length, checkoutsAbandoned: payments.filter((row) => row?.status === "awaiting_payment").length,
      registrations: active.length, free: active.filter((row) => row.paymentStatus !== "paid").length, paid: active.filter((row) => row.paymentStatus === "paid").length,
      revenueInr: plans.reduce((sum, plan) => sum + plan.revenueInr, 0),
      refundsRequested: refunds.filter((row) => row.status === "requested").length, refundsApproved: refunds.filter((row) => row.status === "refunded").length,
      refundsDeclined: refunds.filter((row) => row.status === "declined").length, refundedInr: refunds.filter((row) => row.status === "refunded").reduce((sum, row) => sum + row.amountInr, 0),
      checkedIn: active.filter((row) => row.attendance === "present").length,
      paidNotSeated: payments.filter((row) => row?.status === "paid_event_full").length,
      capacity: event.capacity == null ? null : Number(event.capacity), seatsTaken: Number(count?.count ?? count) || active.length,
    },
    plans, refunds, registrations,
    daily: Object.entries(daily).map(([day, row]) => ({ day, ...row })).sort((a, b) => a.day.localeCompare(b.day)).slice(-60),
    broadcasts: Object.values(broadcastRows || {}).sort((a: any, b: any) => Number(b.sentAt) - Number(a.sentAt)).slice(0, 10),
  };
}

async function adminListEvents(admin: { uid: string; email: string }) {
  const records = await read("mdiEvents") || {};
  const events = await Promise.all(Object.entries(records).map(async ([id, event]: [string, any]) => {
    const count = await read("mdiEventCounts/" + id);
    return { ...workerEventObject(event, true), id, registrationCount: Number(count?.count ?? count) || 0 };
  }));
  await writeAdminAudit(admin, "list", "events", "all");
  return { events: events.sort((a, b) => Date.parse(a.startDatetime || "") - Date.parse(b.startDatetime || "")) };
}

async function adminSaveEvent(admin: { uid: string; email: string }, data: any, id = "") {
  const event = validateAdminEvent(data);
  const records = await read("mdiEvents") || {};
  if (Object.entries(records).some(([otherId, row]: [string, any]) => otherId !== id && row?.slug === event.slug)) throw new BackendError(409, "That event URL is already in use.");
  const prior = id ? records[id] : null;
  if (id && !prior) throw new BackendError(404, "Event not found.");
  if (prior && event.status !== prior.status) throw new BackendError(409, "Use the event action buttons to publish or cancel an event.");
  if (!prior) event.status = "draft";
  const now = Date.now();
  const savedId = id || adminAuditId();
  const saved = { ...prior, ...event, id: savedId, createdBy: prior?.createdBy || admin.uid, createdAt: prior?.createdAt || now, updatedBy: admin.uid, updatedAt: now };
  if (saved.status === "published") saved.publishedAt = prior?.publishedAt || now;
  await write("mdiEvents/" + savedId, saved);
  const publicEvent = workerEventObject(saved);
  if (["published", "cancelled", "completed"].includes(saved.status)) await write("mdiPublicEvents/" + savedId, publicEvent);
  else await write("mdiPublicEvents/" + savedId, null);
  const timeChanged = Boolean(prior && prior.status === "published" && (prior.startDatetime !== saved.startDatetime || prior.endDatetime !== saved.endDatetime));
  if (timeChanged) {
    // In-app notice only; the admin chooses the email wording in "Email registrants".
    await notifyEventRegistrants(savedId, { type: "event_updated", title: "Event time changed", message: `${saved.title} is now on ${eventWhen(saved)}.`, eventTitle: saved.title }, false);
  }
  await writeAdminAudit(admin, id ? "update" : "create", "event", savedId, { status: saved.status, slug: saved.slug });
  return { event: workerEventObject(saved, true), timeChanged, previousStart: timeChanged ? prior.startDatetime : null };
}

async function notifyEventRegistrants(eventId: string, notification: Record<string, unknown>, email = true) {
  const attendees = await read("mdiEventRegistrationsByEvent/" + eventId) || {};
  const now = Date.now();
  const changes: Record<string, unknown> = {};
  const emailJobs: Promise<boolean>[] = [];
  for (const [uid, attendee] of Object.entries(attendees) as [string, any][]) {
    if (!isGuestKey(uid)) changes[`mdiNotifications/${uid}/${adminAuditId()}`] = { ...notification, eventId, createdAt: now, read: false };
    if (email && attendee?.email) emailJobs.push(sendAdminNoticeEmail(text(attendee.email, 254), text(notification.title, 160), text(notification.message, 500)));
  }
  if (Object.keys(changes).length) await patch(changes);
  await Promise.allSettled(emailJobs);
}

// Mark a registered person as arrived (or undo it). Finds them by registration key or ticket code.
async function checkInRegistrant(admin: { uid: string; email: string }, eventId: string, data: any) {
  const regs = await read("mdiEventRegistrationsByEvent/" + eventId) || {};
  const code = text(data.ticketCode, 20).toUpperCase().replace(/\s+/g, "");
  const wanted = code && !code.startsWith("MDI-") ? "MDI-" + code : code;
  const key = text(data.key, 80);
  const entry = (Object.entries(regs) as [string, any][]).find(([uid, row]) => (key && uid === key) || (wanted && text(row?.ticketCode, 20) === wanted));
  if (!entry) throw new BackendError(404, code ? "No ticket matches that code for this event." : "That registration was not found.");
  const [uid, row] = entry;
  if (row.status && row.status !== "registered") throw new BackendError(409, `This ticket is ${row.status === "refunded" ? "refunded" : "no longer active"}, so it can't be checked in.`);
  const present = data.present !== false;
  const alreadyIn = row.attendance === "present";
  const now = Date.now();
  const fields = present ? { attendance: "present", checkedInAt: alreadyIn ? Number(row.checkedInAt) || now : now, checkedInBy: admin.uid } : { attendance: null, checkedInAt: null, checkedInBy: null };
  const changes: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(fields)) {
    changes[`mdiEventRegistrations/${uid}/${eventId}/${field}`] = value;
    changes[`mdiEventRegistrationsByEvent/${eventId}/${uid}/${field}`] = value;
  }
  await patch(changes);
  await writeAdminAudit(admin, present ? "check_in" : "undo_check_in", "event_registration", eventId, { key: uid });
  const checkedIn = Object.entries(regs).filter(([otherUid, other]: [string, any]) => (otherUid === uid ? present : other?.attendance === "present") && (!other?.status || other.status === "registered")).length;
  return {
    alreadyCheckedIn: present && alreadyIn, checkedIn,
    registrant: { key: uid, name: text(row.name, 100), email: text(row.email, 254), phone: text(row.phone, 24), planName: text(row.planName, 60) || "General entry", paymentStatus: text(row.paymentStatus, 20) || "free", ticketCode: text(row.ticketCode, 20), attendance: present ? "present" : "", checkedInAt: present ? Number(fields.checkedInAt) : 0 },
  };
}

async function adminEventAction(admin: { uid: string; email: string }, action: string, data: any) {
  const id = requireId(data.eventId, "event");
  const prior = await read("mdiEvents/" + id);
  if (!prior) throw new BackendError(404, "Event not found.");
  if (action === "registrations") {
    const regs = await read("mdiEventRegistrationsByEvent/" + id) || {};
    const registrations = Object.values(regs).filter((row: any) => row?.status === undefined || row?.status === "registered").map((row: any) => ({
      name: text(row?.name, 100), email: text(row?.email, 254), phone: text(row?.phone, 24),
      stage: EVENT_STAGES[text(row?.stage, 20)] || text(row?.projectName, 120), ideaSummary: text(row?.ideaSummary, 400),
      planName: text(row?.planName, 60) || "General entry", amountInr: Number(row?.amountInr) || 0,
      paymentStatus: text(row?.paymentStatus, 20) || "free", paymentId: text(row?.paymentId, 100), registeredAt: Number(row?.registeredAt) || 0,
    }));
    const payments = Object.values(await read("mdiEventPayments/" + id) || {}) as any[];
    const paymentIssues = payments.filter((row) => row?.status === "paid_event_full").map((row) => ({ name: text(row.name, 100), email: text(row.email, 254), phone: text(row.phone, 24), planName: text(row.planName, 60), amountInr: Number(row.amountPaise) / 100, paymentId: text(row.paymentId, 100) }));
    const broadcasts = Object.values(await read("mdiEventBroadcasts/" + id) || {}).sort((a: any, b: any) => Number(b.sentAt) - Number(a.sentAt)).slice(0, 10);
    await writeAdminAudit(admin, "export_view", "event_registrations", id, { count: registrations.length });
    return { registrations, paymentIssues, broadcasts, revenueInr: registrations.reduce((sum, row) => sum + (row.paymentStatus === "paid" ? row.amountInr : 0), 0) };
  }
  if (action === "broadcast") return broadcastEventMessage(admin, id, prior, data);
  if (action === "stats") return eventStats(admin, id, prior);
  if (action === "refund_decision") return decideEventRefund(admin, id, prior, data);
  if (action === "checkin") return checkInRegistrant(admin, id, data);
  if (action === "publish") {
    const event = validateAdminEvent({ ...prior, status: "published" });
    const now = Date.now();
    const saved = { ...prior, ...event, publishedAt: prior.publishedAt || now, updatedAt: now, updatedBy: admin.uid };
    await write("mdiEvents/" + id, saved); await write("mdiPublicEvents/" + id, workerEventObject(saved));
    await writeAdminAudit(admin, "publish", "event", id, { title: saved.title });
    return { event: workerEventObject(saved, true) };
  }
  if (action === "cancel") {
    const saved = { ...prior, status: "cancelled", updatedAt: Date.now(), updatedBy: admin.uid };
    await write("mdiEvents/" + id, saved); await write("mdiPublicEvents/" + id, workerEventObject(saved));
    await notifyEventRegistrants(id, { type: "event_cancelled", title: "Event cancelled", message: `${saved.title} has been cancelled.`, eventTitle: saved.title });
    await writeAdminAudit(admin, "cancel", "event", id, { title: saved.title });
    return { event: workerEventObject(saved, true) };
  }
  if (action === "complete") {
    if (prior.status !== "published" || Date.parse(prior.endDatetime || "") > Date.now()) throw new BackendError(409, "Only a published event that has ended can be marked complete.");
    const saved = { ...prior, status: "completed", updatedAt: Date.now(), updatedBy: admin.uid };
    await write("mdiEvents/" + id, saved); await write("mdiPublicEvents/" + id, workerEventObject(saved));
    await writeAdminAudit(admin, "complete", "event", id, { title: saved.title });
    return { event: workerEventObject(saved, true) };
  }
  if (action === "delete") {
    if (prior.status !== "draft") throw new BackendError(409, "Only draft events can be deleted.");
    const registrations = await read("mdiEventRegistrationsByEvent/" + id) || {};
    if (Object.keys(registrations).length) throw new BackendError(409, "This draft has registrations; cancel it instead.");
    await write("mdiEvents/" + id, null); await write("mdiPublicEvents/" + id, null);
    await writeAdminAudit(admin, "delete", "event", id, { title: prior.title });
    return { deleted: true };
  }
  throw new BackendError(404, "Admin event action not found.");
}

// Headline numbers for the admin home page. Counts only; no personal details leave this function.
async function adminOverview(admin: { uid: string; email: string }) {
  const [profiles, verifications, talent, earlyAccess, events, regsByEvent] = await Promise.all([
    read("mdiProfiles"), read("mdiFounderVerifications"), read("mdiTalentDirectory"), read("mdiEarlyAccessRegistrations"), read("mdiEvents"), read("mdiEventRegistrationsByEvent"),
  ].map((job) => job.then((value) => value || {}).catch(() => ({}))));
  const now = Date.now();
  const week = now - 7 * 24 * 60 * 60 * 1000;
  const profileRows = Object.values(profiles) as any[];
  const createdAt = (row: any) => Number(row?.createdAt || row?.onboardedAt || 0);
  const verificationRows = Object.values(verifications) as any[];
  const earlyRows = Object.values(earlyAccess) as any[];
  const earlyPaid = earlyRows.filter((row) => row?.paymentStatus === "paid");
  let registrations = 0, eventRevenueInr = 0, refundsPending = 0, checkedIn = 0;
  const upcoming: any[] = [];
  let past = 0, drafts = 0;
  for (const [id, event] of Object.entries(events) as [string, any][]) {
    const rows = Object.values(regsByEvent[id] || {}) as any[];
    const active = rows.filter((row) => !row?.status || row.status === "registered");
    registrations += active.length;
    eventRevenueInr += active.filter((row) => row.paymentStatus === "paid").reduce((sum, row) => sum + (Number(row.amountInr) || 0), 0);
    refundsPending += rows.filter((row) => row?.refundStatus === "requested").length;
    checkedIn += active.filter((row) => row.attendance === "present").length;
    if (event?.status === "draft") { drafts += 1; continue; }
    const end = Date.parse(event?.endDatetime || "");
    if (event?.status === "published" && Number.isFinite(end) && end > now) {
      upcoming.push({ id, title: text(event.title, 160), startDatetime: event.startDatetime, timezone: event.timezone || "Asia/Kolkata", eventType: text(event.eventType, 20), registrations: active.length, capacity: event.capacity == null ? null : Number(event.capacity), refundsPending: rows.filter((row) => row?.refundStatus === "requested").length });
    } else past += 1;
  }
  upcoming.sort((a, b) => Date.parse(a.startDatetime) - Date.parse(b.startDatetime));
  const pendingVerifications = verificationRows.filter((row) => row?.status === "pending");
  await writeAdminAudit(admin, "view", "overview", "all");
  return {
    generatedAt: now,
    people: {
      total: profileRows.length, newThisWeek: profileRows.filter((row) => createdAt(row) > week).length,
      founders: profileRows.filter((row) => row?.isFounder === true).length, onboarded: profileRows.filter((row) => row?.onboardingComplete === true).length,
    },
    founders: {
      verified: verificationRows.filter((row) => row?.status === "approved").length, pending: pendingVerifications.length,
      rejected: verificationRows.filter((row) => row?.status === "rejected").length,
      oldestPendingAt: pendingVerifications.reduce((min, row) => Math.min(min, Number(row.submittedAt) || now), now),
    },
    talent: {
      listed: (Object.values(talent) as any[]).filter((row) => row?.listed === true && row?.moderation?.status !== "hidden").length,
      hidden: (Object.values(talent) as any[]).filter((row) => row?.moderation?.status === "hidden").length,
      editedSinceHidden: (Object.values(talent) as any[]).filter((row) => row?.moderation?.status === "hidden" && Number(row.moderation.editedAt) > Number(row.moderation.hiddenAt)).length,
    },
    earlyAccess: { paid: earlyPaid.length, started: earlyRows.length, revenueInr: earlyPaid.reduce((sum, row) => sum + (Number(row.amountInr) || 0), 0), newThisWeek: earlyPaid.filter((row) => Number(row.paidAt) > week).length },
    events: { upcoming: upcoming.length, past, drafts, registrations, revenueInr: eventRevenueInr, refundsPending, checkedIn },
    upcoming: upcoming.slice(0, 5),
  };
}

async function adminListStartups(admin: { uid: string; email: string }) {
  const [profiles, listings, removed, teams, requests] = await Promise.all([read("mdiProfiles"), read("mdiFounderDirectory"), read("mdiAdminStartupRemovals"), read("mdiTeams"), read("mdiConnectionRequests")]);
  const directory = listings || {};
  const removals = removed || {};
  const teamByOwner = new Map(Object.entries(teams || {}).map(([teamId, team]: [string, any]) => [team?.ownerUid, teamId]));
  const rows = Object.entries(profiles || {}).flatMap(([uid, profile]: [string, any]) => {
    if (profile?.isFounder !== true || profile?.onboardingComplete !== true) return [];
    const listing = directory[profile.username] || {};
    const removal = removals[uid];
    return [{
      id: uid, founderName: text(profile.displayName, 80), username: text(profile.username, 20),
      startupName: text(profile.startupName, 100), startupCode: text(profile.founderCode, 24),
      stage: text(profile.founderStage, 32), industry: text(profile.sector, 60),
      openApplications: Object.values(requests || {}).filter((request: any) => request?.status === "pending" && (request.recipientUid === uid || (teamByOwner.get(uid) && request.teamId === teamByOwner.get(uid)))).length,
      status: removal?.status === "removed" ? "removed" : (listing.username ? "live" : "unlisted"),
      removedAt: Number(removal?.removedAt) || null, removalReason: text(removal?.reason, 32)
    }];
  });
  await writeAdminAudit(admin, "list", "startups", "all");
  return { startups: rows.sort((a, b) => a.startupName.localeCompare(b.startupName)) };
}

async function adminRemoveStartup(admin: { uid: string; email: string }, data: any) {
  const uid = requireId(data.startupId, "startup");
  const reason = text(data.reason, 40);
  const note = text(data.note, 500);
  const typedCode = text(data.confirmCode, 24).toUpperCase();
  if (!["spam", "fake", "abuse", "founder_request", "other"].includes(reason)) throw new BackendError(400, "Choose a removal reason.");
  const profile = await read("mdiProfiles/" + uid);
  if (!profile?.isFounder) throw new BackendError(404, "Startup not found.");
  if (typedCode !== text(profile.founderCode, 24).toUpperCase()) throw new BackendError(400, "Type the startup code to confirm removal.");
  const existing = await read("mdiAdminStartupRemovals/" + uid);
  if (existing?.status === "removed") throw new BackendError(409, "This startup has already been removed.");
  const username = text(profile.username, 20);
  const listing = username ? await read("mdiFounderDirectory/" + username) : null;
  const teams = await read("mdiTeams") || {};
  const team = Object.entries(teams).find(([, row]: [string, any]) => row?.ownerUid === uid);
  const requests = await read("mdiConnectionRequests") || {};
  const now = Date.now();
  const saved = { status: "removed", removedAt: now, removedBy: admin.uid, reason, note, profileListing: listing || null, teamId: team?.[0] || "", teamStatus: team?.[1]?.status || "", startupCode: team?.[1]?.startupCode || "", founderCode: profile.founderCode || "" };
  const updates: Record<string, unknown> = {
    [`mdiAdminStartupRemovals/${uid}`]: saved,
    [`mdiProfiles/${uid}/adminStartupStatus`]: "removed",
    [`mdiProfiles/${uid}/adminStartupRemovedAt`]: now,
    [`mdiFounderDirectory/${username}`]: null
  };
  if (profile.founderCode) updates[`mdiFounderCodes/${profile.founderCode}`] = null;
  if (team?.[1]?.startupCode) updates[`mdiStartupCodes/${team[1].startupCode}`] = null;
  for (const [requestId, request] of Object.entries(requests) as [string, any][]) {
    if (request?.status === "pending" && ((team && request.teamId === team[0]) || request.recipientUid === uid)) {
      updates[`mdiConnectionRequests/${requestId}/status`] = "startup_removed";
      updates[`mdiConnectionRequests/${requestId}/updatedAt`] = now;
      updates[`mdiConnectionRequests/${requestId}/reviewedBy`] = admin.uid;
      if (request.senderUid) updates[`mdiNotifications/${request.senderUid}/${adminAuditId()}`] = { type: "application_closed", title: "Startup no longer listed", message: "An application was closed because the startup listing was removed.", createdAt: now, read: false };
    }
  }
  updates[`mdiNotifications/${uid}/${adminAuditId()}`] = { type: "startup_removed", title: "Startup listing removed", message: `Your startup listing was removed. Reason: ${reason.replaceAll("_", " ")}.`, createdAt: now, read: false };
  await patch(updates);
  const owner = await lookupUser(uid).catch(() => null);
  if (owner?.email) await sendAdminNoticeEmail(owner.email, "Your MDI startup listing was removed", `Your startup listing was removed from Founder Connect. Reason: ${reason.replaceAll("_", " ")}. Your MDI account remains active.`);
  await writeAdminAudit(admin, "remove", "startup", uid, { reason, note });
  return { removed: true, removedAt: now };
}

async function adminRestoreStartup(admin: { uid: string; email: string }, data: any) {
  const uid = requireId(data.startupId, "startup");
  const record = await read("mdiAdminStartupRemovals/" + uid);
  const profile = await read("mdiProfiles/" + uid);
  if (!record || record.status !== "removed" || !profile?.isFounder) throw new BackendError(404, "Removed startup not found.");
  if (Date.now() - Number(record.removedAt) > 30 * 24 * 60 * 60 * 1000) throw new BackendError(410, "The 30-day restoration period has ended.");
  const now = Date.now();
  const updates: Record<string, unknown> = {
    [`mdiAdminStartupRemovals/${uid}/status`]: "restored",
    [`mdiAdminStartupRemovals/${uid}/restoredAt`]: now,
    [`mdiAdminStartupRemovals/${uid}/restoredBy`]: admin.uid,
    [`mdiProfiles/${uid}/adminStartupStatus`]: null,
    [`mdiProfiles/${uid}/adminStartupRemovedAt`]: null
  };
  if (record.profileListing && profile.listedInFounderConnect && profile.founderAttested) updates[`mdiFounderDirectory/${profile.username}`] = record.profileListing;
  if (record.founderCode) updates[`mdiFounderCodes/${record.founderCode}`] = { ownerUid: uid, createdAt: now };
  if (record.teamId) {
    if (record.startupCode) updates[`mdiStartupCodes/${record.startupCode}`] = { teamId: record.teamId, ownerUid: uid, createdAt: now };
  }
  updates[`mdiNotifications/${uid}/${adminAuditId()}`] = { type: "startup_restored", title: "Startup listing restored", message: "Your startup listing is visible again.", createdAt: now, read: false };
  await patch(updates);
  await writeAdminAudit(admin, "restore", "startup", uid, { startupName: text(profile.startupName, 100) });
  return { restored: true, restoredAt: now };
}

async function adminListAudit(admin: { uid: string; email: string }, data: any) {
  const records = await read("mdiAdminAudit") || {};
  const limit = Math.min(Math.max(Number(data.limit) || 100, 1), 250);
  const entries = Object.entries(records).map(([id, row]: [string, any]) => ({ id, ...row }))
    .sort((a, b) => Number(b.at) - Number(a.at)).slice(0, limit);
  await writeAdminAudit(admin, "list", "audit_log", "recent", { count: entries.length });
  return { entries };
}

// ---- Founder verification (admin review) ----
// mdiFounderVerifications/{uid} is private (owner + admins) and only this Worker writes it.
// mdiVerifiedFounders/{uid} is the public index Founder Connect uses to list verified founders.
const FOUNDER_ROLES = ["Founder", "Co-founder", "Founder & CEO", "Founder & CTO", "Other founding role"];

function httpsLink(value: unknown, hosts?: string[]) {
  const raw = text(value, 300);
  if (!raw) return "";
  let url: URL;
  try { url = new URL(raw); } catch { throw new BackendError(400, "Enter a full link starting with https://."); }
  if (url.protocol !== "https:") throw new BackendError(400, "Links must start with https://.");
  if (hosts && !hosts.some((host) => url.hostname === host || url.hostname.endsWith("." + host))) throw new BackendError(400, "Enter a LinkedIn profile link (linkedin.com).");
  return url.href;
}

// Accepts "@handle", "handle" or an instagram.com link; returns the bare handle.
function instagramHandle(value: unknown) {
  let raw = text(value, 200).trim();
  if (!raw) return "";
  const fromUrl = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^/?#]+)/i.exec(raw);
  if (fromUrl) raw = fromUrl[1];
  raw = raw.replace(/^@+/, "");
  if (!/^[A-Za-z0-9._]{1,30}$/.test(raw) || /^\.|\.$|\.\./.test(raw)) throw new BackendError(400, "Enter your startup's Instagram handle, like @yourstartup.");
  return raw.toLowerCase();
}

async function requireVerifiedFounder(ownerUid: string) {
  const record = ownerUid ? await read("mdiFounderVerifications/" + ownerUid) : null;
  if (record?.status !== "approved") throw new BackendError(403, "The founder must be verified by MDI before adding applicants to the team.");
}

async function submitFounderVerification(uid: string, data: any) {
  const profile = await read("mdiProfiles/" + uid);
  if (!profile?.onboardingComplete || profile.isFounder !== true || !profile.username) throw new BackendError(403, "Only founder accounts with a completed MDI profile can request verification.");
  if (profile.adminStartupStatus === "removed") throw new BackendError(403, "This startup was removed by MDI. Contact MDI support.");
  const existing = await read("mdiFounderVerifications/" + uid);
  if (existing?.status === "approved") throw new BackendError(409, "You are already a verified founder.");
  const startupName = text(data.startupName, 100) || text(profile.startupName, 100);
  const role = text(data.role, 40);
  const websiteUrl = httpsLink(data.websiteUrl);
  const linkedinUrl = httpsLink(data.linkedinUrl, ["linkedin.com"]);
  const instagram = instagramHandle(data.instagramHandle);
  const registrationId = text(data.registrationId, 40).toUpperCase();
  const note = text(data.note, 800);
  if (startupName.length < 2) throw new BackendError(400, "Enter your startup name.");
  if (!FOUNDER_ROLES.includes(role)) throw new BackendError(400, "Choose your founding role.");
  if (!instagram) throw new BackendError(400, "Add your startup's Instagram handle so MDI can confirm the startup is real.");
  if (registrationId && !/^[A-Z0-9-]{4,40}$/.test(registrationId)) throw new BackendError(400, "Use only letters, numbers, and hyphens in the registration number.");
  if (note.length < 40) throw new BackendError(400, "Tell MDI how you started the company in at least 40 characters.");
  if (data.attested !== true) throw new BackendError(400, "Confirm that the details are true and that you are a founder of this startup.");
  const now = Date.now();
  const record = {
    uid, username: text(profile.username, 20), displayName: text(profile.displayName, 80), email: text(profile.email, 254),
    startupName, role, websiteUrl, linkedinUrl, instagramHandle: instagram, instagramUrl: "https://www.instagram.com/" + instagram + "/", registrationId, note,
    status: "pending", submittedAt: now, updatedAt: now,
    attempts: (Number(existing?.attempts) || 0) + 1,
    previousDecision: existing?.status === "rejected" ? { reviewNote: text(existing.reviewNote, 500), reviewedAt: Number(existing.reviewedAt) || null } : null
  };
  await write("mdiFounderVerifications/" + uid, record);
  return { status: "pending", submittedAt: now };
}

async function adminListFounderVerifications(admin: { uid: string; email: string }, data: any) {
  const filter = text(data.status, 20);
  const rows = Object.entries(await read("mdiFounderVerifications") || {})
    .map(([uid, row]: [string, any]) => ({ ...row, uid }))
    .filter((row: any) => !filter || filter === "all" || row.status === filter)
    .sort((a: any, b: any) => (a.status === "pending" ? -1 : 0) - (b.status === "pending" ? -1 : 0) || Number(b.submittedAt || 0) - Number(a.submittedAt || 0));
  await writeAdminAudit(admin, "list", "founder_verifications", filter || "all", { count: rows.length });
  return { verifications: rows };
}

async function adminReviewFounderVerification(admin: { uid: string; email: string }, data: any) {
  const uid = requireId(data.uid, "founder");
  const decision = text(data.decision, 20);
  const reviewNote = text(data.note, 500);
  if (!["approve", "reject", "revoke"].includes(decision)) throw new BackendError(400, "Choose approve, reject, or revoke.");
  if (decision !== "approve" && reviewNote.length < 10) throw new BackendError(400, "Explain the decision to the founder in at least 10 characters.");
  const [record, profile] = await Promise.all([read("mdiFounderVerifications/" + uid), read("mdiProfiles/" + uid)]);
  if (!record) throw new BackendError(404, "That verification request could not be found.");
  if (decision === "approve" && record.status !== "pending") throw new BackendError(409, "Only pending requests can be approved.");
  if (decision === "reject" && record.status !== "pending") throw new BackendError(409, "Only pending requests can be rejected.");
  if (decision === "revoke" && record.status !== "approved") throw new BackendError(409, "Only verified founders can be revoked.");
  if (decision === "approve" && (profile?.isFounder !== true || profile?.adminStartupStatus === "removed")) throw new BackendError(409, "This account is no longer an active founder profile.");
  const now = Date.now();
  const status = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "revoked";
  const updates: Record<string, unknown> = {
    [`mdiFounderVerifications/${uid}/status`]: status,
    [`mdiFounderVerifications/${uid}/reviewedAt`]: now,
    [`mdiFounderVerifications/${uid}/reviewedBy`]: admin.uid,
    [`mdiFounderVerifications/${uid}/reviewNote`]: reviewNote,
    [`mdiFounderVerifications/${uid}/updatedAt`]: now,
    [`mdiVerifiedFounders/${uid}`]: status === "approved" ? { username: text(profile?.username || record.username, 20), verifiedAt: now } : null
  };
  const messages: Record<string, [string, string]> = {
    approved: ["You are a verified founder", "MDI verified you as a founder. Your Founder Connect listing is now visible and you can add applicants to your team."],
    rejected: ["Founder verification needs more detail", `MDI could not verify you yet. ${reviewNote} You can update your details and submit again from your profile.`],
    revoked: ["Founder verification removed", `Your verified founder status was removed. ${reviewNote} Your listing is hidden from Founder Connect until you are verified again.`]
  };
  updates[`mdiNotifications/${uid}/${adminAuditId()}`] = { type: "founder_verification_" + status, title: messages[status][0], message: messages[status][1], createdAt: now, read: false };
  await patch(updates);
  const owner = await lookupUser(uid).catch(() => null);
  if (owner?.email) await sendAdminNoticeEmail(owner.email, messages[status][0], messages[status][1]);
  await writeAdminAudit(admin, decision, "founder_verification", uid, { startupName: text(record.startupName, 100), note: reviewNote });
  return { status, reviewedAt: now };
}

async function purgeExpiredStartupSnapshots() {
  const removed = await read("mdiAdminStartupRemovals") || {};
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const updates: Record<string, unknown> = {};
  for (const [uid, record] of Object.entries(removed) as [string, any][]) {
    if (record?.status !== "removed" || record.purgedAt || Number(record.removedAt) > cutoff) continue;
    updates[`mdiAdminStartupRemovals/${uid}/profileListing`] = null;
    updates[`mdiAdminStartupRemovals/${uid}/founderCode`] = null;
    updates[`mdiAdminStartupRemovals/${uid}/startupCode`] = null;
    updates[`mdiAdminStartupRemovals/${uid}/purgedAt`] = Date.now();
  }
  if (Object.keys(updates).length) await patch(updates);
}

async function redeemMdiCoupon(uid: string, data: any) {
  const planCode = text(data.planCode, 32).toLowerCase();
  const plan = PLANS[planCode];
  if (!plan) throw new BackendError(400, "Choose a valid MDI plan first.");
  const couponCode = text(data.couponCode, 32).toUpperCase();
  if (couponCode !== "MJ") throw new BackendError(400, "That coupon code is not valid.");
  const profile = await read("mdiProfiles/" + uid);
  if (plan.founderOnly && profile?.isFounder !== true) {
    throw new BackendError(403, "Only founder profiles can activate a plan. Contributors can join a startup with its code or apply through Founder Connect.");
  }
  if (!profile?.onboardingComplete) throw new BackendError(409, "Complete your MDI profile before applying a plan coupon.");
  const user = await lookupUser(uid);
  const existingMembership = await read("mdiMemberships/" + uid);
  const existingPlan = hasPlanAccess(user.customClaims) ? user.customClaims.mdiPaidPlan
    : membershipIsCurrent(existingMembership) ? existingMembership.planCode : null;
  if (PLAN_ORDER.indexOf(existingPlan) > PLAN_ORDER.indexOf(planCode) && PLAN_ORDER.includes(existingPlan)) {
    throw new BackendError(409, "MDI plans can only be upgraded, not downgraded.");
  }
  if (existingPlan === planCode && hasPlanAccess(user.customClaims)) {
    const teamResult = TEAM_SEATS[planCode] ? await createMdiTeam(uid, { planCode }) : null;
    return { planCode, planName: plan.name, price: 0, alreadyActive: true, startupCode: teamResult?.team?.startupCode || null };
  }
  const now = Date.now();
  const redemptionPath = "mdiCouponRedemptions/" + uid;
  const redemptionBefore = await read(redemptionPath);
  const attemptId = crypto.randomUUID();
  const reservation = await transaction(redemptionPath, (current) => {
    if (current === null) return { couponCode, planCode, status: "processing", attemptId, createdAt: now, updatedAt: now };
    if (current.status === "processing" && now - Number(current.updatedAt || 0) > 60000) {
      return { ...current, couponCode, planCode, attemptId, updatedAt: now };
    }
    return undefined;
  });
  if (!reservation.committed) {
    const prior = reservation.value;
    if (prior?.couponCode === couponCode && prior?.planCode === planCode && prior?.status === "active") {
      const teamResult = TEAM_SEATS[planCode] && hasPlanAccess(user.customClaims) ? await createMdiTeam(uid, { planCode }) : null;
      return { planCode, planName: plan.name, price: 0, alreadyActive: true, startupCode: teamResult?.team?.startupCode || null };
    }
    if (prior?.status === "processing") throw new BackendError(409, "Your plan activation is already being processed. Wait a moment, then try again.");
    throw new BackendError(409, "This account has already used its one free plan coupon.");
  }
  const previousClaims = user.customClaims || {};
  const teamsBefore: Record<string, any> = {};
  let claimsChanged = false;
  try {
    const ownedTeams = planCode === "starter" ? null : await read("mdiTeams", { orderBy: JSON.stringify("ownerUid"), equalTo: JSON.stringify(uid) });
    const changes: Record<string, unknown> = {};
    const currentPeriodEnd = plan.billingCycle === "monthly" ? addCalendarMonth(now) : null;
    const activeRecord = {
      subscriptionId: attemptId,
      subscriberUid: uid,
      couponCode,
      activationSource: "coupon",
      paymentStatus: "comped",
      planCode,
      planName: plan.name,
      listPriceInr: plan.listPriceInr,
      amountPaid: 0,
      amountPaidInr: 0,
      currency: "INR",
      billingCycle: plan.billingCycle,
      currentPeriodStart: now,
      currentPeriodEnd,
      deadlineAt: currentPeriodEnd,
      teamSeatLimit: TEAM_SEATS[planCode] || 1,
      seatLimitIncludesFounder: true,
      status: "active",
      renewalStatus: "not_configured",
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    const historyPath = "mdiPlanHistory/" + uid + "/" + attemptId;
    changes[redemptionPath] = activeRecord;
    changes["mdiMemberships/" + uid] = activeRecord;
    changes[historyPath] = { ...activeRecord, eventType: existingMembership?.status === "active" ? "upgraded" : "activated" };
    for (const [teamId, team] of Object.entries(ownedTeams || {}) as [string, any][]) {
      if (team.planCode === planCode && team.status === "pending") {
        teamsBefore[teamId] = team.status;
        changes["mdiTeams/" + teamId + "/status"] = "active";
        changes["mdiTeams/" + teamId + "/updatedAt"] = now;
      }
    }
    await patch(changes);
    await setCustomClaims(uid, planClaims(previousClaims, planCode, currentPeriodEnd, "coupon"));
    claimsChanged = true;
    const teamResult = TEAM_SEATS[planCode] ? await createMdiTeam(uid, { planCode }) : null;
    return { planCode, planName: plan.name, price: 0, alreadyActive: false, startupCode: teamResult?.team?.startupCode || null, deadlineAt: currentPeriodEnd };
  } catch (error) {
    const rollback: Record<string, unknown> = {
      [redemptionPath]: redemptionBefore ?? null,
      ["mdiMemberships/" + uid]: existingMembership ?? null,
      ["mdiPlanHistory/" + uid + "/" + attemptId]: null,
    };
    for (const [teamId, status] of Object.entries(teamsBefore)) rollback["mdiTeams/" + teamId + "/status"] = status;
    await patch(rollback).catch(() => {});
    if (claimsChanged) await setCustomClaims(uid, previousClaims).catch(() => {});
    if (error instanceof BackendError) throw error;
    throw new BackendError(500, "We could not activate this plan yet. Please try again.");
  }
}

async function eventCapacity(eventId: string, uid: string) {
  const [stored, oldCount, oldRoster, oldSelf] = await Promise.all([
    read("mdiEventCapacity/" + eventId),
    read("mdiEventCounts/" + eventId),
    read("mdiEventRegistrationsByEvent/" + eventId),
    read("mdiEventRegistrations/" + uid + "/" + eventId),
  ]);
  if (stored && typeof stored === "object" && stored.attendees && typeof stored.attendees === "object") return stored;
  const attendees: Record<string, boolean> = {};
  for (const [attendeeUid, value] of Object.entries(oldRoster || {}) as [string, any][]) {
    if (value?.status === undefined || value?.status === "registered") attendees[attendeeUid] = true;
  }
  if (oldSelf?.status === "registered") attendees[uid] = true;
  const count = typeof oldCount === "object" && oldCount !== null ? Number(oldCount.count) || 0 : Number(oldCount) || 0;
  return { count: Math.max(count, Object.keys(attendees).length), version: 0, attendees };
}

async function changeEventCapacity(eventId: string, uid: string, action: "register" | "cancel", maxCapacity: number | null = null) {
  const seed = await eventCapacity(eventId, uid);
  let full = false;
  const result = await transaction("mdiEventCapacity/" + eventId, (current) => {
    full = false;
    const stored = current && typeof current === "object" && current.attendees && typeof current.attendees === "object" ? current : seed;
    const attendees = { ...stored.attendees };
    const exists = attendees[uid] === true;
    if (action === "register") {
      if (exists) return stored;
      if (maxCapacity !== null && Number(stored.count) >= maxCapacity) { full = true; return undefined; }
      attendees[uid] = true;
      return { count: Number(stored.count || 0) + 1, version: Number(stored.version || 0) + 1, attendees };
    }
    if (!exists) return stored;
    delete attendees[uid];
    return { count: Math.max(0, Number(stored.count || 0) - 1), version: Number(stored.version || 0) + 1, attendees };
  });
  if (!result.committed) {
    if (full) throw new BackendError(409, "This event is full.");
    throw new BackendError(409, "Event capacity is being updated. Please retry.");
  }
  const state = result.value || { count: 0, version: 0, attendees: {} };
  await transaction("mdiEventCounts/" + eventId, (current) => {
    if (typeof current === "number" || current === null) return { count: Number(state.count) || 0, version: Number(state.version) || 0 };
    if (Number(current.version || 0) >= Number(state.version || 0)) return current;
    return { count: Number(state.count) || 0, version: Number(state.version) || 0 };
  });
  return { state, changed: seed.attendees?.[uid] !== state.attendees?.[uid] };
}

async function hasActiveTeamMembership(uid: string) {
  const userTeams = await read("mdiUserTeams/" + uid);
  for (const teamId of Object.keys(userTeams || {})) {
    const [team, member] = await Promise.all([
      read("mdiTeams/" + teamId),
      read("mdiTeamMembers/" + teamId + "/" + uid),
    ]);
    if (teamPlanIsCurrent(team) && member?.teamId === teamId && ["member", "owner"].includes(member?.role)) return true;
  }
  return false;
}

async function registerMdiEvent(uid: string, data: any) {
  const id = requireId(data.eventId, "MDI event");
  const event = await openEventForRegistration(id, uid);
  const plan = pickPlan(event, data.planId || eventPlans(event)[0].id);
  if (Number(plan.priceInr) > 0) throw new BackendError(402, "This ticket needs payment. Use the Pay button to continue.");
  const registrant = readRegistrant(data, isGuestKey(uid) ? null : await lookupUser(uid));
  const record = { ...registrant, planId: plan.id, planName: plan.name, amountInr: 0, paymentStatus: "free", status: "registered", attendance: "unknown", ticketCode: makeTicketCode(), registeredAt: Date.now() };
  const count = await seatRegistrant(id, uid, event, record);
  const emailed = await sendRegistrationEmail(event, record);
  return { registered: true, count, emailed };
}

async function cancelMdiEventRegistration(uid: string, data: any) {
  const id = requireId(data.eventId, "MDI event");
  const event = await read("mdiEvents/" + id);
  if (!event) throw new BackendError(404, "This event could not be found.");
  const existing = await read(`mdiEventRegistrations/${uid}/${id}`);
  if (existing?.paymentStatus === "paid") throw new BackendError(409, "Paid tickets can't be cancelled online. " + (eventContactLine(event) || "Contact MDI") + " about changes or refunds.");
  const { changed } = await changeEventCapacity(id, uid, "cancel");
  try {
    await patch({
      ["mdiEventRegistrations/" + uid + "/" + id]: null,
      ["mdiEventRegistrationsByEvent/" + id + "/" + uid]: null,
    });
  } catch (error) {
    if (changed) await changeEventCapacity(id, uid, "register").catch(() => {});
    throw error;
  }
  return { registered: false };
}

function conversationParticipant(member: any, uid: string) {
  return {
    uid,
    name: text(member?.displayName || member?.name || member?.username || "MDI member", 80),
    username: text(member?.username, 24),
    role: text(member?.role === "owner" ? "Founder" : member?.jobTitle || "Teammate", 80),
  };
}

async function createMdiConversation(uid: string, data: any) {
  const teamId = requireId(data.teamId, "startup team");
  const recipientUid = data.recipientUid ? requireId(data.recipientUid, "teammate") : "";
  const [team, teamMembers] = await Promise.all([
    read("mdiTeams/" + teamId),
    read("mdiTeamMembers/" + teamId),
  ]);
  if (!teamPlanIsCurrent(team)) throw new BackendError(403, "This startup workspace is not active.");
  if (!teamMembers?.[uid]) throw new BackendError(403, "You are not a member of this startup workspace.");

  const activeMembers = Object.entries(teamMembers)
    .filter(([, member]: [string, any]) => member?.teamId === teamId)
    .map(([memberUid, member]: [string, any]) => [memberUid, conversationParticipant(member, memberUid)] as const);
  let members: Record<string, any>;
  let type: "team" | "direct";
  let conversationId: string;
  if (recipientUid) {
    if (recipientUid === uid) throw new BackendError(400, "You cannot start a conversation with yourself.");
    const target = activeMembers.find(([memberUid]) => memberUid === recipientUid)?.[1];
    if (!target) throw new BackendError(403, "You can message only people in this startup workspace.");
    const own = activeMembers.find(([memberUid]) => memberUid === uid)?.[1];
    members = { [uid]: own, [recipientUid]: target };
    type = "direct";
    const identity = [uid, recipientUid].sort().join(":");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(teamId + ":" + identity));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 40);
    conversationId = "dm_" + hash;
  } else {
    members = Object.fromEntries(activeMembers);
    type = "team";
    conversationId = "team_" + teamId;
  }

  const now = Date.now();
  const title = type === "team" ? text(team.name || "Team chat", 100) : text(members[Object.keys(members).find((memberUid) => memberUid !== uid)!]?.name || "MDI teammate", 100);
  const record = {
    id: conversationId,
    teamId,
    teamName: text(team.name || "Startup workspace", 100),
    type,
    title,
    members,
    createdAt: now,
    updatedAt: now,
    lastMessageAt: 0,
    lastMessage: "",
    lastMessageId: "",
  };
  if (type === "direct" && !activeMembers.some(([memberUid]) => memberUid !== uid && memberUid === recipientUid)) {
    throw new BackendError(403, "You can message only people in this startup workspace.");
  }
  const created = await transaction("mdiConversations/" + conversationId, (current) => {
    if (!current) return record;
    if (current.teamId !== teamId || current.type !== type) throw new BackendError(409, "This conversation is no longer available.");
    if (type === "team") return { ...current, teamName: record.teamName, title: record.title, members };
    return current;
  });
  const saved = created.value || record;
  if (saved.teamId !== teamId || !saved.members?.[uid]) throw new BackendError(409, "This conversation is no longer available.");
  for (const [memberUid, participant] of Object.entries(saved.members) as [string, any][]) {
    const other = Object.values(saved.members).find((candidate: any) => candidate.uid !== memberUid) as any;
    const indexPath = "mdiUserConversations/" + memberUid + "/" + conversationId;
    const existing = await read(indexPath);
    await write(indexPath, {
      conversationId,
      teamId,
      type: saved.type,
      title: saved.type === "team" ? saved.teamName : text(other?.name || participant.name, 100),
      subtitle: saved.teamName,
      lastMessage: text(saved.lastMessage, 180),
      lastMessageAt: Number(saved.lastMessageAt) || 0,
      lastReadAt: Number(existing?.lastReadAt) || 0,
      unreadCount: Number(existing?.unreadCount) || 0,
      createdAt: Number(saved.createdAt) || now,
    });
  }
  return { conversationId, type: saved.type, title: saved.title };
}

async function sendMdiMessage(uid: string, data: any) {
  const conversationId = requireId(data.conversationId, "conversation");
  const messageId = requireId(data.messageId, "message");
  const rawBody = String(data.body ?? "").trim();
  if (rawBody.length > 4000) throw new BackendError(400, "Messages can be up to 4,000 characters.");
  const body = text(rawBody, 4000);
  if (!body) throw new BackendError(400, "Write a message before sending.");
  const conversationPath = "mdiConversations/" + conversationId;
  const conversation = await read(conversationPath);
  if (!conversation?.members?.[uid]) throw new BackendError(403, "You do not have access to this conversation.");
  const [team, teamMembers] = await Promise.all([
    read("mdiTeams/" + conversation.teamId),
    read("mdiTeamMembers/" + conversation.teamId),
  ]);
  if (!teamPlanIsCurrent(team) || !teamMembers?.[uid]) throw new BackendError(403, "Your access to this startup workspace has ended.");
  if (conversation.type === "direct" && Object.keys(conversation.members).some((memberUid) => !teamMembers[memberUid])) {
    throw new BackendError(409, "This conversation is unavailable because a participant is no longer on the startup team.");
  }
  if (conversation.type === "team") {
    const currentMembers = Object.fromEntries(Object.entries(teamMembers)
      .filter(([, member]: [string, any]) => member?.teamId === conversation.teamId)
      .map(([memberUid, member]: [string, any]) => [memberUid, conversationParticipant(member, memberUid)]));
    await transaction(conversationPath, (current) => current?.members?.[uid] ? { ...current, members: currentMembers } : undefined);
  }

  const sender = conversation.members[uid];
  const createdAt = Date.now();
  const message = {
    id: messageId,
    conversationId,
    senderUid: uid,
    senderName: text(sender.name || "MDI member", 80),
    body,
    createdAt,
    status: "sent",
  };
  const messagePath = "mdiConversationMessages/" + conversationId + "/" + messageId;
  const stored = await transaction(messagePath, (current) => {
    if (!current) return message;
    if (current.senderUid === uid && current.body === body) return undefined;
    throw new BackendError(409, "That message ID was already used. Please send again.");
  });
  const savedMessage = stored.value || message;
  await transaction(conversationPath, (current) => {
    if (!current?.members?.[uid]) throw new BackendError(403, "You do not have access to this conversation.");
    if (Number(current.lastMessageAt) > Number(savedMessage.createdAt)) return undefined;
    return {
      ...current,
      lastMessage: body.slice(0, 180),
      lastMessageAt: Number(savedMessage.createdAt),
      lastMessageId: messageId,
      updatedAt: Number(savedMessage.createdAt),
    };
  });
  const latest = await read(conversationPath);
  for (const [memberUid, participant] of Object.entries(latest.members || {}) as [string, any][]) {
    const other = Object.values(latest.members || {}).find((candidate: any) => candidate.uid !== memberUid) as any;
    const indexPath = "mdiUserConversations/" + memberUid + "/" + conversationId;
    await transaction(indexPath, (existing) => {
      const lastMessageAt = Math.max(Number(existing?.lastMessageAt) || 0, Number(latest.lastMessageAt) || Number(savedMessage.createdAt));
      return {
        ...(existing || {}),
        conversationId,
        teamId: latest.teamId,
        type: latest.type,
        title: latest.type === "team" ? latest.teamName : text(other?.name || participant.name, 100),
        subtitle: latest.teamName,
        lastMessage: lastMessageAt === Number(latest.lastMessageAt) ? text(latest.lastMessage, 180) : text(existing?.lastMessage, 180),
        lastMessageAt,
        lastReadAt: memberUid === uid ? Math.max(Number(existing?.lastReadAt) || 0, Number(savedMessage.createdAt)) : Number(existing?.lastReadAt) || 0,
        unreadCount: memberUid === uid ? 0 : (Number(existing?.unreadCount) || 0) + (stored.committed ? 1 : 0),
        createdAt: Number(existing?.createdAt) || Number(latest.createdAt) || Number(savedMessage.createdAt),
      };
    });
  }
  return { message: savedMessage };
}

async function markMdiConversationRead(uid: string, data: any) {
  const conversationId = requireId(data.conversationId, "conversation");
  const conversation = await read("mdiConversations/" + conversationId);
  if (!conversation?.members?.[uid]) throw new BackendError(403, "You do not have access to this conversation.");
  const [team, member] = await Promise.all([
    read("mdiTeams/" + conversation.teamId),
    read("mdiTeamMembers/" + conversation.teamId + "/" + uid),
  ]);
  if (!teamPlanIsCurrent(team) || !member || member.teamId !== conversation.teamId) {
    throw new BackendError(403, "Your access to this startup workspace has ended.");
  }
  const indexPath = "mdiUserConversations/" + uid + "/" + conversationId;
  const updated = await transaction(indexPath, (existing) => {
    if (!existing) throw new BackendError(404, "This conversation could not be found in your inbox.");
    return { ...existing, unreadCount: 0, lastReadAt: Date.now() };
  });
  if (!updated.value) throw new BackendError(404, "This conversation could not be found in your inbox.");
  return { markedRead: true };
}

// ---------- Idea validation ----------
// Every signed-in member gets IDEA_VALIDATION_DAILY_LIMIT free reviews per India day (default 1).
// After that each review uses one paid credit. Credits are sold in packs (5 for ₹100).

const IDEA_DEFAULT_DAILY_LIMIT = 1;
const IDEA_CREDIT_PACK = { credits: 5, priceInr: 100 };

function ideaDailyLimit() {
  const configured = Number(envValue("IDEA_VALIDATION_DAILY_LIMIT"));
  return Number.isFinite(configured) && configured >= 0 ? Math.floor(configured) : IDEA_DEFAULT_DAILY_LIMIT;
}

/** Today's date in India (UTC+5:30), so the free review resets at midnight IST. */
function ideaDay() {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

async function ideaAllowance(uid: string) {
  const [usage, credits] = await Promise.all([read("mdiIdeaValidationUsage/" + uid), read("mdiIdeaValidationCredits/" + uid)]);
  const used = usage?.day === ideaDay() ? Number(usage.count) || 0 : 0;
  return { freeRemainingToday: Math.max(0, ideaDailyLimit() - used), credits: Math.max(0, Number(credits?.balance) || 0) };
}

/** Reserve today's free review, else one credit. Returns how to give it back if the review fails. */
async function reserveIdeaReview(uid: string): Promise<"free" | "credit"> {
  const day = ideaDay();
  const limit = ideaDailyLimit();
  let freeUsed = false;
  await transaction("mdiIdeaValidationUsage/" + uid, (current) => {
    freeUsed = false;
    const used = current?.day === day ? Number(current.count) || 0 : 0;
    if (used >= limit) return undefined;
    freeUsed = true;
    return { day, count: used + 1, updatedAt: Date.now() };
  });
  if (freeUsed) return "free";
  let creditUsed = false;
  await transaction("mdiIdeaValidationCredits/" + uid, (current) => {
    creditUsed = false;
    const balance = Number(current?.balance) || 0;
    if (balance < 1) return undefined;
    creditUsed = true;
    return { ...current, balance: balance - 1, updatedAt: Date.now() };
  });
  if (creditUsed) return "credit";
  throw new BackendError(402, "You've used today's free review. Buy " + IDEA_CREDIT_PACK.credits + " reviews for ₹" + IDEA_CREDIT_PACK.priceInr + ", or come back tomorrow.");
}

async function releaseIdeaReview(uid: string, kind: "free" | "credit") {
  if (kind === "free") {
    const day = ideaDay();
    await transaction("mdiIdeaValidationUsage/" + uid, (current) => (current?.day === day && Number(current.count) > 0 ? { ...current, count: Number(current.count) - 1 } : undefined));
  } else {
    await transaction("mdiIdeaValidationCredits/" + uid, (current) => ({ ...current, balance: (Number(current?.balance) || 0) + 1, updatedAt: Date.now() }));
  }
}

/** Score a founder's idea with Gemini against the approved rubric and save the result. */
async function evaluateMdiIdea(uid: string, data: any) {
  const apiKey = envValue("GEMINI_API_KEY");
  if (!apiKey) throw new BackendError(503, "Idea validation is not configured yet. Add the Gemini API key to Cloudflare Worker secrets.");
  let input;
  try {
    input = normalizeIdeaInput(data);
  } catch (error) {
    if (error instanceof IdeaValidationError) throw new BackendError(error.status, error.message);
    throw error;
  }

  // Reserve the review before calling the model; give it back if no review is produced.
  const paidWith = await reserveIdeaReview(uid);
  let evaluation;
  let research: Awaited<ReturnType<typeof researchMarket>> | undefined;
  try {
    const ai = new GoogleGenAI({ apiKey });
    const model = envValue("GEMINI_MODEL") || undefined;
    // Market research never blocks a review: if search fails the review runs without it.
    research = await researchMarket(ai, input, { model });
    evaluation = await evaluateIdea(ai, input, { model, research });
  } catch (error) {
    await releaseIdeaReview(uid, paidWith).catch(() => undefined);
    if (error instanceof IdeaValidationError) throw new BackendError(error.status, error.message);
    throw error;
  }

  const id = crypto.randomUUID().replaceAll("-", "");
  const record = {
    id,
    mode: research?.status === "done" ? "market-research" : "submission",
    rubricVersion: IDEA_RUBRIC.version,
    promptVersion: IDEA_PROMPT_VERSION,
    model: evaluation.model,
    paidWith,
    input,
    result: evaluation.result,
    research,
    usage: evaluation.usage,
    createdAt: Date.now(),
  };
  // JSON round-trip drops undefined values, which Firebase rejects.
  await write("mdiIdeaValidations/" + uid + "/" + id, JSON.parse(JSON.stringify(record)));
  const { usage: _usage, ...publicRecord } = record;
  return { ...publicRecord, ...(await ideaAllowance(uid)) };
}

/** The signed-in member's saved idea reviews (newest first), free reviews left today and paid credits. */
async function listMdiIdeaValidations(uid: string) {
  await settlePendingIdeaCreditOrders(uid).catch((error) => console.error("Idea credit settle failed:", error instanceof Error ? error.message : error));
  const saved = (await read("mdiIdeaValidations/" + uid)) || {};
  const reviews = Object.values(saved as Record<string, any>)
    .map(({ usage: _usage, ...review }) => review)
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
    .slice(0, 50);
  return { reviews, ...(await ideaAllowance(uid)), pack: IDEA_CREDIT_PACK };
}

/** Start a Razorpay order for one credit pack. */
async function createMdiIdeaCreditOrder(uid: string) {
  const amountPaise = IDEA_CREDIT_PACK.priceInr * 100;
  const { keyId } = razorpayApiCredentials();
  const order = await razorpayApi("/orders", "POST", {
    amount: amountPaise, currency: "INR", receipt: ("mdi-idea-" + uid.slice(0, 10) + "-" + Date.now().toString(36)).slice(0, 40),
    notes: { mdi_purpose: "idea_validation_credits", credits: String(IDEA_CREDIT_PACK.credits), firebase_uid: uid },
  });
  if (!order?.id) throw new BackendError(502, "Razorpay did not return an order for the review pack.");
  const orderId = String(order.id);
  const now = Date.now();
  await write(`mdiIdeaCreditOrders/${uid}/${orderId}`, { uid, orderId, credits: IDEA_CREDIT_PACK.credits, amountPaise, currency: "INR", status: "awaiting_payment", createdAt: now, updatedAt: now });
  const user = await lookupUser(uid).catch(() => null);
  return { orderId, amount: amountPaise, currency: "INR", keyId, credits: IDEA_CREDIT_PACK.credits, prefill: { name: user?.displayName || "", email: user?.email || "" } };
}

/** Add the pack's credits once Razorpay reports a captured payment for this order. Safe to call repeatedly. */
async function grantIdeaCredits(uid: string, orderId: string) {
  const path = `mdiIdeaCreditOrders/${uid}/${orderId}`;
  const record = await read(path);
  if (!record || record.uid !== uid) throw new BackendError(403, "This payment does not match your account.");
  if (record.status === "paid") return { granted: false, alreadyConfirmed: true };
  // Trust only what Razorpay reports for this order, never the browser.
  const payments = await razorpayApi("/orders/" + encodeURIComponent(orderId) + "/payments", "GET");
  const items: any[] = Array.isArray(payments?.items) ? payments.items : [];
  const captured = items.find((item) => item.status === "captured" && item.order_id === orderId && Number(item.amount) === Number(record.amountPaise) && item.currency === "INR");
  if (!captured) {
    if (items.some((item) => item.status === "authorized")) throw new BackendError(409, "Razorpay is still confirming your payment. Try again in a minute.");
    throw new BackendError(402, "No completed payment was found for this pack yet.");
  }
  const claim = await transaction(path, (current) => current && current.status === "awaiting_payment" ? { ...current, status: "paid", paymentId: String(captured.id), paidAt: Date.now(), updatedAt: Date.now() } : undefined);
  if (!claim.committed) return { granted: false, alreadyConfirmed: true };
  await transaction("mdiIdeaValidationCredits/" + uid, (current) => ({ ...current, balance: (Number(current?.balance) || 0) + Number(record.credits), purchased: (Number(current?.purchased) || 0) + Number(record.credits), updatedAt: Date.now() }));
  return { granted: true };
}

async function verifyMdiIdeaCreditPayment(uid: string, data: any) {
  const orderId = text(data.orderId, 100);
  if (!/^order_[A-Za-z0-9]+$/.test(orderId)) throw new BackendError(400, "This payment could not be found.");
  const paymentId = text(data.paymentId, 100);
  const signature = text(data.signature, 256).toLowerCase();
  if (paymentId && signature) {
    const { keySecret } = razorpayApiCredentials();
    if (!constantTimeEqual(await hmacHex(keySecret, orderId + "|" + paymentId), signature)) throw new BackendError(400, "Razorpay could not verify this payment.");
  }
  const outcome = await grantIdeaCredits(uid, orderId);
  return { ...outcome, ...(await ideaAllowance(uid)) };
}

/** Catch payments whose confirmation step never ran (closed tab, lost connection) in the last 2 days. */
async function settlePendingIdeaCreditOrders(uid: string) {
  const orders = (await read("mdiIdeaCreditOrders/" + uid)) || {};
  const cutoff = Date.now() - 2 * 24 * 60 * 60 * 1000;
  for (const order of Object.values(orders as Record<string, any>)) {
    if (order?.status !== "awaiting_payment" || Number(order.createdAt) < cutoff) continue;
    await grantIdeaCredits(uid, String(order.orderId)).catch(() => undefined);
  }
}

async function dispatch(action: string, identity: { uid: string; claims?: Record<string, unknown> }, data: any) {
  switch (action) {
    case "claimMdiAdminAccess": return claimMdiAdminAccess(identity.uid, identity.claims || {});
    case "adminListEvents": return adminListEvents(await requireMdiAdmin(identity));
    case "adminSaveEvent": return adminSaveEvent(await requireMdiAdmin(identity), data, text(data.eventId, 128));
    case "adminEventAction": return adminEventAction(await requireMdiAdmin(identity, ["delete", "cancel", "broadcast", "refund_decision"].includes(text(data.operation, 20))), text(data.operation, 20), data);
    case "adminListStartups": return adminListStartups(await requireMdiAdmin(identity));
    case "adminOverview": return adminOverview(await requireMdiAdmin(identity));
    case "adminTalentAction": return adminTalentAction(await requireMdiAdmin(identity), data);
    case "sendMdiTalentIntro": return sendTalentIntro(identity.uid, data);
    case "listMdiTalentIntros": return listTalentIntros(identity.uid);
    case "respondMdiTalentIntro": return respondTalentIntro(identity.uid, data);
    case "adminRemoveStartup": return adminRemoveStartup(await requireMdiAdmin(identity, true), data);
    case "adminRestoreStartup": return adminRestoreStartup(await requireMdiAdmin(identity, true), data);
    case "adminListAudit": return adminListAudit(await requireMdiAdmin(identity), data);
    case "adminListFounderVerifications": return adminListFounderVerifications(await requireMdiAdmin(identity), data);
    case "adminReviewFounderVerification": return adminReviewFounderVerification(await requireMdiAdmin(identity, true), data);
    case "submitMdiFounderVerification": return submitFounderVerification(identity.uid, data);
    case "redeemMdiCoupon": return redeemMdiCoupon(identity.uid, data);
    case "startMdiRazorpaySubscription": return startRazorpaySubscription(identity.uid, data);
    case "verifyMdiRazorpaySubscription": return verifyRazorpaySubscription(identity.uid, data);
    case "getMdiRazorpaySubscriptionStatus": return getRazorpaySubscriptionStatus(identity.uid, data);
    case "getMdiRazorpayReadiness": return getRazorpayReadiness();
    case "createMdiEarlyAccessOrder": return createMdiEarlyAccessOrder(identity.uid, data);
    case "verifyMdiEarlyAccessPayment": return verifyMdiEarlyAccessPayment(identity.uid, data);
    case "getMdiEarlyAccessStatus": return getMdiEarlyAccessStatus(identity.uid);
    case "createMdiFundingApplicationOrder": return createMdiFundingApplicationOrder(identity.uid, data);
    case "verifyMdiFundingApplicationPayment": return verifyMdiFundingApplicationPayment(identity.uid, data);
    case "submitMdiFundingApplication": return submitMdiFundingApplication(identity.uid, data);
    case "getMdiFundingApplication": return getMdiFundingApplication(identity.uid);
    case "adminListFundingApplications": return adminListFundingApplications(await requireMdiAdmin(identity));
    case "adminFundingApplicationAction": return adminFundingApplicationAction(await requireMdiAdmin(identity, true), data);
    case "getMdiBillingStatus": return getMdiBillingStatus(identity.uid);
    case "cancelMdiRazorpaySubscription": return cancelMdiRazorpaySubscription(identity.uid);
    case "createMdiTeam": return createMdiTeam(identity.uid, data);
    case "getMdiFounderStartupCode": return getMdiFounderStartupCode(identity.uid, data);
    case "reserveMdiFounderCode": return reserveMdiFounderCode(identity.uid, data);
    case "joinMdiStartupWithCode": return joinMdiStartupWithCode(identity.uid, data);
    case "acceptMdiTeamInvitation": return acceptTeamInvitation(identity.uid, data);
    case "approveMdiTeamJoinRequest": return approveTeamJoin(identity.uid, data);
    case "listMdiTeamJoinRequests": return listTeamJoinRequests(identity.uid, data);
    case "respondMdiTeamJoinRequest": return respondTeamJoin(identity.uid, data);
    case "registerMdiEvent": return registerMdiEvent(identity.uid, data);
    case "cancelMdiEventRegistration": return cancelMdiEventRegistration(identity.uid, data);
    case "createMdiEventOrder": return createMdiEventOrder(identity.uid, data);
    case "verifyMdiEventPayment": return verifyMdiEventPayment(identity.uid, data);
    case "requestMdiEventRefund": return requestMdiEventRefund(identity.uid, data);
    case "saveMdiTalentListing": return saveMdiTalentListing(identity.uid, data);
    case "getMyTalentListing": return getMyTalentListing(identity.uid);
    case "listMyEventTickets": return listMyEventTickets(identity.uid);
    case "createMdiConversation": return createMdiConversation(identity.uid, data);
    case "sendMdiMessage": return sendMdiMessage(identity.uid, data);
    case "markMdiConversationRead": return markMdiConversationRead(identity.uid, data);
    case "evaluateMdiIdea": return evaluateMdiIdea(identity.uid, data);
    case "listMdiIdeaValidations": return listMdiIdeaValidations(identity.uid);
    case "createMdiIdeaCreditOrder": return createMdiIdeaCreditOrder(identity.uid);
    case "verifyMdiIdeaCreditPayment": return verifyMdiIdeaCreditPayment(identity.uid, data);
    default: throw new BackendError(404, "This MDI backend action is not available.");
  }
}
