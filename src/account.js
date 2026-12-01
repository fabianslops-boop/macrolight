// Sign in with Google and keep the diary in Macrolight's own database (D1), per Google account.
//
// GET  /api/auth/login        starts the Google sign-in (authorization code flow with PKCE)
// GET  /api/auth/callback     Google sends the user back here; we get the ID token from Google directly
// GET  /api/me                who is signed in
// GET  /api/sync?since=<ms>   days and settings changed on the server since then
// POST /api/sync              upload changed days and settings (the newer change of a day wins)
// POST /api/logout            ends this device's session
// POST /api/account/delete    deletes everything stored for the account
//
// Needs the D1 binding DB and two secrets: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.
// The session is a random token in an HttpOnly cookie; only its hash is stored.

const SESSION_DAYS = 400;
const MAX_SYNC_BODY = 4_000_000;
const MAX_DAY_JSON = 300_000;
const MAX_SETTINGS_JSON = 600_000;
const enc = new TextEncoder();

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS users (sub TEXT PRIMARY KEY, email TEXT, name TEXT, picture TEXT, created INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, sub TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS sessions_sub ON sessions(sub)",
  "CREATE TABLE IF NOT EXISTS days (sub TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL, stamp INTEGER NOT NULL, PRIMARY KEY (sub, date))",
  "CREATE INDEX IF NOT EXISTS days_sub_stamp ON days(sub, stamp)",
  "CREATE TABLE IF NOT EXISTS settings (sub TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL, stamp INTEGER NOT NULL)",
];
let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
  schemaReady = true;
}

export const accountReady = env => !!(env.DB && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomToken = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async text => b64url(await crypto.subtle.digest("SHA-256", enc.encode(text)));
function readCookies(request) {
  const out = {};
  (request.headers.get("cookie") || "").split(/;\s*/).forEach(part => {
    const i = part.indexOf("=");
    if (i > 0) { try { out[part.slice(0, i)] = decodeURIComponent(part.slice(i + 1)); } catch { /* ignore broken cookie */ } }
  });
  return out;
}
const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
const SESSION_COOKIE = "__Host-ml_s", OAUTH_COOKIE = "__Host-ml_o";

const json = (body, status = 200, headers) => {
  const h = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  if (headers) for (const [k, v] of headers) h.append(k, v);
  return new Response(JSON.stringify(body), { status, headers: h });
};
function redirect(location, cookies = []) {
  const h = new Headers({ location, "cache-control": "no-store" });
  cookies.forEach(c => h.append("set-cookie", c));
  return new Response(null, { status: 302, headers: h });
}
function decodeJwtPayload(token) {
  try {
    const part = String(token).split(".")[1];
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0))));
  } catch { return null; }
}

async function login(request, env, url) {
  if (!accountReady(env)) return redirect("/?konto=aus");
  const state = randomToken(16), verifier = randomToken(32);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", enc.encode(verifier)));
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: url.origin + "/api/auth/callback", response_type: "code",
    scope: "openid email profile", state, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account",
  });
  return redirect((env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth") + "?" + q, [cookie(OAUTH_COOKIE, state + "." + verifier, 600)]);
}

async function callback(request, env, url, allowed) {
  const clear = cookie(OAUTH_COOKIE, "", 0);
  if (!accountReady(env)) return redirect("/?konto=aus", [clear]);
  if (url.searchParams.get("error")) return redirect("/?konto=abgebrochen", [clear]);
  const [state, verifier] = (readCookies(request)[OAUTH_COOKIE] || "").split(".");
  const code = url.searchParams.get("code");
  if (!code || !state || !verifier || url.searchParams.get("state") !== state) return redirect("/?konto=fehler", [clear]);
  if (!(await allowed(env.CODE_FAIL_LIMIT, "auth:" + (request.headers.get("cf-connecting-ip") || "")))) return redirect("/?konto=fehler", [clear]);

  // the ID token comes straight from Google over TLS, so its signature does not need checking here (OpenID Connect Core 3.1.3.7)
  let token;
  try {
    const r = await fetch(env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: url.origin + "/api/auth/callback", grant_type: "authorization_code", code_verifier: verifier }),
      signal: AbortSignal.timeout(15000),
    });
    token = await r.json();
    if (!r.ok) throw new Error("token " + r.status);
  } catch (e) {
    console.log(JSON.stringify({ auth: "token_failed", error: String(e && e.message || e) }));
    return redirect("/?konto=fehler", [clear]);
  }
  const c = decodeJwtPayload(token.id_token);
  const aud = c && (Array.isArray(c.aud) ? c.aud : [c.aud]);
  if (!c || !["accounts.google.com", "https://accounts.google.com"].includes(c.iss) || !aud.includes(env.GOOGLE_CLIENT_ID) || !(c.exp * 1000 > Date.now()) || !c.sub)
    return redirect("/?konto=fehler", [clear]);

  await ensureSchema(env);
  const now = Date.now(), session = randomToken(32);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (sub, email, name, picture, created) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(sub) DO UPDATE SET email = ?2, name = ?3, picture = ?4")
      .bind(String(c.sub), String(c.email || "").slice(0, 200), String(c.name || "").slice(0, 200), String(c.picture || "").slice(0, 500), now),
    env.DB.prepare("INSERT INTO sessions (hash, sub, created, expires) VALUES (?1, ?2, ?3, ?4)").bind(await sha256(session), String(c.sub), now, now + SESSION_DAYS * 864e5),
    env.DB.prepare("DELETE FROM sessions WHERE sub = ?1 AND expires < ?2").bind(String(c.sub), now),
  ]);
  return redirect("/?konto=1", [clear, cookie(SESSION_COOKIE, session, SESSION_DAYS * 86400)]);
}

async function currentSession(request, env) {
  const token = readCookies(request)[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  await ensureSchema(env);
  const hash = await sha256(token);
  const row = await env.DB.prepare("SELECT s.sub, s.expires, u.email, u.name FROM sessions s JOIN users u ON u.sub = s.sub WHERE s.hash = ?1").bind(hash).first();
  if (!row || row.expires < Date.now()) return null;
  return { ...row, hash, token };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const okStamp = v => Number.isFinite(v) && v > 1.6e12 && v < Date.now() + 864e5;

async function syncGet(env, s, url) {
  const since = Math.max(0, Number(url.searchParams.get("since")) || 0);
  // a little overlap, so a write that lands while this query runs is picked up next time
  const now = Date.now() - 5000;
  const [days, settings] = await env.DB.batch([
    env.DB.prepare("SELECT date, data, updated FROM days WHERE sub = ?1 AND stamp > ?2").bind(s.sub, since),
    env.DB.prepare("SELECT data, updated FROM settings WHERE sub = ?1 AND stamp > ?2").bind(s.sub, since),
  ]);
  const st = settings.results[0];
  return json({
    now,
    days: days.results.map(r => ({ date: r.date, data: JSON.parse(r.data), updated: r.updated })),
    settings: st ? { data: JSON.parse(st.data), updated: st.updated } : null,
  });
}

async function syncPost(request, env, s) {
  if (Number(request.headers.get("content-length") || 0) > MAX_SYNC_BODY) return json({ error: "too_large" }, 413);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
  const days = Array.isArray(body && body.days) ? body.days : [];
  if (days.length > 400) return json({ error: "too_many" }, 400);
  const now = Date.now(), stmts = [], sent = {};
  for (const d of days) {
    const data = d && d.data && typeof d.data === "object" ? JSON.stringify(d.data) : null;
    if (!d || !DATE.test(d.date) || !data || data.length > MAX_DAY_JSON || !okStamp(d.updated)) return json({ error: "bad_day", date: d && d.date }, 400);
    sent[d.date] = d.updated;
    stmts.push(env.DB.prepare("INSERT INTO days (sub, date, data, updated, stamp) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(sub, date) DO UPDATE SET data = excluded.data, updated = excluded.updated, stamp = excluded.stamp WHERE excluded.updated > days.updated")
      .bind(s.sub, d.date, data, d.updated, now));
  }
  let sentSettings = null;
  if (body.settings) {
    const data = body.settings.data && typeof body.settings.data === "object" ? JSON.stringify(body.settings.data) : null;
    if (!data || data.length > MAX_SETTINGS_JSON || !okStamp(body.settings.updated)) return json({ error: "bad_settings" }, 400);
    sentSettings = body.settings.updated;
    stmts.push(env.DB.prepare("INSERT INTO settings (sub, data, updated, stamp) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(sub) DO UPDATE SET data = excluded.data, updated = excluded.updated, stamp = excluded.stamp WHERE excluded.updated > settings.updated")
      .bind(s.sub, data, sentSettings, now));
  }
  if (stmts.length) await env.DB.batch(stmts);
  // tell the device which of its days lost against a newer change from another device
  const dates = Object.keys(sent), newer = [];
  for (let i = 0; i < dates.length; i += 90) {
    const part = dates.slice(i, i + 90);
    const rows = await env.DB.prepare(`SELECT date, data, updated FROM days WHERE sub = ?1 AND date IN (${part.map((_, j) => "?" + (j + 2)).join(",")})`).bind(s.sub, ...part).all();
    rows.results.forEach(r => { if (r.updated > sent[r.date]) newer.push({ date: r.date, data: JSON.parse(r.data), updated: r.updated }); });
  }
  let settings = null;
  if (sentSettings != null) {
    const r = await env.DB.prepare("SELECT data, updated FROM settings WHERE sub = ?1").bind(s.sub).first();
    if (r && r.updated > sentSettings) settings = { data: JSON.parse(r.data), updated: r.updated };
  }
  return json({ ok: true, newer, settings });
}

export async function account(request, env, url, allowed) {
  const path = url.pathname;
  if (path === "/api/auth/login") return login(request, env, url);
  if (path === "/api/auth/callback") return callback(request, env, url, allowed);
  if (!accountReady(env)) return json({ error: "not_configured" }, 503);
  // state-changing calls need our own header: a page on another site cannot send it without a CORS preflight, which we never allow
  if (request.method !== "GET" && request.headers.get("x-ml") !== "1") return json({ error: "forbidden" }, 403);
  const s = await currentSession(request, env);
  if (!s) return json({ error: "signed_out" }, 401, [["set-cookie", cookie(SESSION_COOKIE, "", 0)]]);

  if (path === "/api/me" && request.method === "GET") {
    const extra = [];
    // the session stays alive as long as the app is used: renew it once it is a month old
    if (s.expires - Date.now() < (SESSION_DAYS - 30) * 864e5) {
      await env.DB.prepare("UPDATE sessions SET expires = ?1 WHERE hash = ?2").bind(Date.now() + SESSION_DAYS * 864e5, s.hash).run();
      extra.push(["set-cookie", cookie(SESSION_COOKIE, s.token, SESSION_DAYS * 86400)]);
    }
    return json({ user: { email: s.email, name: s.name } }, 200, extra);
  }
  if (path === "/api/sync" && request.method === "GET") return syncGet(env, s, url);
  if (path === "/api/sync" && request.method === "POST") return syncPost(request, env, s);
  if (path === "/api/logout" && request.method === "POST") {
    await env.DB.prepare("DELETE FROM sessions WHERE hash = ?1").bind(s.hash).run();
    return json({ ok: true }, 200, [["set-cookie", cookie(SESSION_COOKIE, "", 0)]]);
  }
  if (path === "/api/account/delete" && request.method === "POST") {
    await env.DB.batch(["days", "settings", "sessions", "users"].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE sub = ?1`).bind(s.sub)));
    return json({ ok: true }, 200, [["set-cookie", cookie(SESSION_COOKIE, "", 0)]]);
  }
  return json({ error: "not_found" }, 404);
}
