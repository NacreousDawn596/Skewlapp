/**
 * SkewlApp browser proxy Cloudflare Worker.
 *
 * The SchoolApp portal (https://schoolapp.ensam-umi.ac.ma) blocks browser CORS
 * and sets HttpOnly JSESSIONID cookies, so the browser cannot talk to it
 * directly. This Worker authenticates with the portal using a vendored copy of
 * the fetch-based schoolapp client (./vendor/schoolapp), keeps the portal
 * cookies inside an AES-GCM encrypted session token held by the browser in
 * localStorage, and serves a small JSON API the web build can call.
 *
 * "Don't spam": every upstream portal call goes through
 *   - a TTL cache (isolate memory + the Cache API) so repeated requests do not
 *     hit the portal while data is fresh,
 *   - in-flight request coalescing for identical concurrent requests,
 *   - a per-session/per-IP token-bucket rate limit,
 *   - session reuse: one portal login mints a token; data requests rebuild the
 *     SchoolApp client from that token's cookies instead of re-logging in.
 *
 * Required Worker secret:
 *   - SESSION_SECRET : derives the AES-GCM key for the session token.
 *     Set with: npx wrangler secret put SESSION_SECRET
 *
 * Env vars (see wrangler.toml): ALLOWED_ORIGIN, SESSION_TTL_SECONDS,
 * CACHE_TTL_SECONDS, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_SECONDS.
 */

import { SchoolAppClient } from "./vendor/schoolapp/src/school_app_client.js";
import { BASE_URL } from "./vendor/schoolapp/src/constants.js";

const DEFAULT_TTL_SECONDS = 600;
const SESSION_TTL_DEFAULT = 7200;
const MAX_ISOLATE_CACHE_ENTRIES = 400;
const CACHE_NAME = "skewl-web-v1";
const MIN_UPSTREAM_INTERVAL_MS = 1500;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function b64urlEncode(bytes) {
  let bin = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function randomHex(byteCount = 16) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(String(input)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function getCorsOrigin(request, env) {
  const configured = String(env.ALLOWED_ORIGIN || "*").trim();
  if (configured !== "*") {
    const allowed = configured.split(",").map((s) => s.trim()).filter(Boolean);
    const origin = request.headers.get("Origin") || "";
    if (allowed.includes(origin)) return origin;
    return allowed[0] || "*";
  }
  return request.headers.get("Origin") || "*";
}

function corsHeaders(request, env) {
  const origin = getCorsOrigin(request, env);
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Session-Token",
    "Access-Control-Expose-Headers": "X-Session-Token, Retry-After",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(request, env, body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
      ...corsHeaders(request, env),
      ...extraHeaders,
    },
  });
}

function portalBase() {
  return BASE_URL;
}

function numberVar(env, name, fallback) {
  const n = Number(env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/* -------------------------------------------------------------------------- */
/* Session token (AES-GCM encrypted cookie jar + CSRF, held by the browser)   */
/* -------------------------------------------------------------------------- */

async function getSessionKey(env) {
  const secret = env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET secret is not configured");
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function sealSession(payload, env) {
  const key = await getSessionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = textEncoder.encode(JSON.stringify(payload));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return b64urlEncode(combined);
}

async function openSession(token, env) {
  if (!token || typeof token !== "string") return null;
  try {
    const key = await getSessionKey(env);
    const bytes = b64urlDecode(token);
    if (bytes.length < 29) return null;
    const iv = bytes.slice(0, 12);
    const ct = bytes.slice(12);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    const payload = JSON.parse(textDecoder.decode(plain));
    if (!payload || !Array.isArray(payload.cookies) || !payload.exp) return null;
    if (payload.exp <= Date.now()) return null;
    if (!payload.kid) {
      if (!payload.sid && !payload.cookies.length && !payload.csrf) return null;
      payload.kid = `legacy:${await shortHash(JSON.stringify({
        sid: payload.sid,
        cookies: payload.cookies,
        csrf: payload.csrf,
      }))}`;
    }
    return payload;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Cookie jar <-> token payload                                               */
/* -------------------------------------------------------------------------- */

function serializeJar(jar) {
  const out = [];
  for (const [domain, byName] of jar.cookies) {
    for (const [name, record] of byName) {
      out.push({
        d: domain,
        n: name,
        v: record.value,
        p: record.path,
        s: record.secure ? 1 : 0,
        h: record.hostOnly ? 1 : 0,
        e: record.expires,
      });
    }
  }
  return out;
}

function restoreJar(jar, cookies) {
  jar.cookies.clear();
  for (const c of cookies || []) {
    let byName = jar.cookies.get(c.d);
    if (!byName) {
      byName = new Map();
      jar.cookies.set(c.d, byName);
    }
    byName.set(c.n, {
      domain: c.d,
      hostOnly: !!c.h,
      name: c.n,
      value: c.v,
      path: c.p || "/",
      secure: !!c.s,
      expires: c.e != null ? c.e : null,
      delete: false,
    });
  }
}

function sessionIdOf(jar) {
  for (const byName of jar.cookies.values()) {
    const record = byName.get("JSESSIONID");
    if (record) return record.value;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Sanitising portal data (strips client/_stats circular refs)               */
/* -------------------------------------------------------------------------- */

function sanitize(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return typeof value === "function" ? undefined : value;
  if (seen.has(value)) return undefined;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, seen));
  }
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (key === "client" || key === "_stats") continue;
    const cleaned = sanitize(v, seen);
    if (cleaned !== undefined) out[key] = cleaned;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* TTL cache + in-flight coalescing + rate limiting (don't spam the portal)   */
/* -------------------------------------------------------------------------- */

const isolateCache = new Map(); // key -> { value, expires }
const inflight = new Map(); // key -> Promise
const buckets = new Map(); // bucketId -> { tokens, last }
const lastUpstream = new Map(); // cacheKey -> timestamp

function pruneMap(map) {
  if (map.size > 2000) {
    const now = Date.now();
    for (const [k, v] of map) {
      if (!v || (v.expires != null && v.expires < now)) map.delete(k);
    }
  }
}

function isolateGet(key) {
  const entry = isolateCache.get(key);
  if (!entry) return undefined;
  if (entry.expires <= Date.now()) {
    isolateCache.delete(key);
    return undefined;
  }
  return entry.value;
}

function isolateSet(key, value, ttlSeconds) {
  if (isolateCache.size >= MAX_ISOLATE_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of isolateCache) {
      if (v.expires <= now) isolateCache.delete(k);
      if (isolateCache.size < MAX_ISOLATE_CACHE_ENTRIES) break;
    }
    if (isolateCache.size >= MAX_ISOLATE_CACHE_ENTRIES) {
      isolateCache.delete(isolateCache.keys().next().value);
    }
  }
  isolateCache.set(key, { value, expires: Date.now() + ttlSeconds * 1000 });
}

async function cacheGet(key, ttlSeconds) {
  const local = isolateGet(key);
  if (local !== undefined) return local;
  try {
    const cache = await caches.open(CACHE_NAME);
    const res = await cache.match(new Request(cacheUrl(key)));
    if (!res) return undefined;
    const at = Number(res.headers.get("X-Cached-At") || 0);
    if (!at || Date.now() - at > ttlSeconds * 1000) {
      await cache.delete(new Request(cacheUrl(key)));
      return undefined;
    }
    const value = await res.json();
    isolateSet(key, value, ttlSeconds);
    return value;
  } catch {
    return undefined;
  }
}

function cacheUrl(key) {
  return `https://skewl-cache.internal/${encodeURIComponent(key)}`;
}

async function cacheSet(key, value, ttlSeconds) {
  isolateSet(key, value, ttlSeconds);
  try {
    const cache = await caches.open(CACHE_NAME);
    const response = new Response(JSON.stringify(value), {
      headers: {
        "Content-Type": "application/json",
        "X-Cached-At": String(Date.now()),
        "Cache-Control": `private, max-age=${ttlSeconds}`,
      },
    });
    await cache.put(new Request(cacheUrl(key)), response);
  } catch {
    /* best-effort */
  }
}

function takeToken(bucketId, capacity, windowSeconds) {
  const now = Date.now();
  const refillMs = (windowSeconds * 1000) / capacity;
  let b = buckets.get(bucketId);
  if (!b) {
    b = { tokens: capacity, last: now };
    buckets.set(bucketId, b);
  }
  const added = Math.floor((now - b.last) / refillMs);
  if (added > 0) {
    b.tokens = Math.min(capacity, b.tokens + added);
    b.last = now;
  }
  pruneMap(buckets);
  if (b.tokens < 1) {
    const retryAfter = Math.ceil((b.last + refillMs - now) / 1000) || 1;
    return { ok: false, retryAfter };
  }
  b.tokens -= 1;
  return { ok: true };
}

async function withCache(key, ttlSeconds, loader) {
  const cached = await cacheGet(key, ttlSeconds);
  if (cached !== undefined) return cached;

  const pending = inflight.get(key);
  if (pending) return pending;

  // Gentle cooldown so a burst of identical requests cannot hammer upstream
  // even when they arrive on different isolates shortly after a failed load.
  const last = lastUpstream.get(key) || 0;
  if (Date.now() - last < MIN_UPSTREAM_INTERVAL_MS) {
    await new Promise((r) => setTimeout(r, MIN_UPSTREAM_INTERVAL_MS - (Date.now() - last)));
    const retryCached = await cacheGet(key, ttlSeconds);
    if (retryCached !== undefined) return retryCached;
  }

  const promise = (async () => {
    lastUpstream.set(key, Date.now());
    const value = await loader();
    if (value !== undefined && value !== null) {
      await cacheSet(key, value, ttlSeconds);
    }
    return value;
  })();

  inflight.set(key, promise);
  try {
    return await promise;
  } finally {
    inflight.delete(key);
  }
}

/* -------------------------------------------------------------------------- */
/* Client construction                                                        */
/* -------------------------------------------------------------------------- */

function buildClient(env, sessionPayload) {
  const base = portalBase();
  const client = new SchoolAppClient(base);
  if (sessionPayload) {
    restoreJar(client.httpClient.cookieJar, sessionPayload.cookies);
    if (sessionPayload.csrf) client.auth.csrfToken = sessionPayload.csrf;
    client.auth.setLoginState(true);
  }
  return client;
}

async function mintToken(client, env, existingPayload) {
  const ttlSeconds = numberVar(env, "SESSION_TTL_SECONDS", SESSION_TTL_DEFAULT);
  const sid = sessionIdOf(client.httpClient.cookieJar) || existingPayload?.sid || null;
  const payload = {
    v: 1,
    exp: Date.now() + ttlSeconds * 1000,
    sid,
    // Per-session cache/rate-limit identity. Never shared between tokens,
    // even if the portal ever reuses a JSESSIONID or omits one.
    kid: existingPayload?.kid || randomHex(16),
    cookies: serializeJar(client.httpClient.cookieJar),
    csrf: client.auth.csrfToken || existingPayload?.csrf || null,
  };
  return { token: await sealSession(payload, env), payload };
}

async function refreshTokenHeader(client, inputPayload, env, headers) {
  try {
    const cookies = serializeJar(client.httpClient.cookieJar);
    if (!cookies.length) return null;
    const { token, payload } = await mintToken(client, env, inputPayload);
    headers["X-Session-Token"] = token;
    return payload;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Endpoint helpers                                                           */
/* -------------------------------------------------------------------------- */

const DATA_ENDPOINTS = {
  profile: { method: "getProfile", ttl: 600 },
  filieres: { method: "getFilieres", ttl: 3600 },
  absences: { method: "getAbsences", ttl: 120 },
  sanctions: { method: "getSanctions", ttl: 120 },
  "current-elements": { method: "getCurrentElemNote", ttl: 120 },
  "current-modules": { method: "getCurrentModNote", ttl: 120 },
  elements: { method: "getElemNote", ttl: 600 },
  modules: { method: "getModNote", ttl: 600 },
  semestres: { method: "getSemestre", ttl: 600 },
  annees: { method: "getAnnee", ttl: 600 },
};

const STAT_LIST_METHODS = {
  element: ["getElemNote", "getCurrentElemNote"],
  module: ["getModNote", "getCurrentModNote"],
  semester: ["getSemestre"],
  year: ["getAnnee"],
};

const ELEM_EVAL_METHODS = {
  NoteCC: "ccStats",
  NoteEX: "exStats",
  NoteTP: "tpStats",
  NoteRAT: "ratStats",
  MoyElem: "moyStats",
};

function evalNoteFor(evalKey, item) {
  if (!item) return null;
  if (evalKey === "NoteCC") return item.CC ?? null;
  if (evalKey === "NoteEX") return item.EX ?? null;
  if (evalKey === "NoteTP") return item.TP ?? null;
  if (evalKey === "NoteRAT") return item.RAT ?? null;
  if (evalKey === "MoyElem" || evalKey === "MOYMOD") return item.Moy ?? null;
  return item.Moy ?? null;
}

function listMatchesItem(list, fields, item) {
  if (!Array.isArray(list) || !item) return null;
  return (
    list.find((entry) =>
      fields.every(
        (field) =>
          item[field] === undefined ||
          item[field] === null ||
          String(entry[field]) === String(item[field])
      )
    ) || null
  );
}

function fieldName(item, name) {
  if (!item) return "";
  for (const [key, value] of Object.entries(item)) {
    if (key.replace(/_/g, " ").toLowerCase() === name.toLowerCase()) {
      return value == null ? "" : String(value);
    }
  }
  return "";
}

function clientIp(request) {
  return (
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

async function sessionFromRequest(request, env) {
  return openSession(request.headers.get("X-Session-Token"), env);
}

function unauthenticatedResponse(request, env) {
  return jsonResponse(request, env, { error: "UNAUTHORIZED" }, 401);
}

/* -------------------------------------------------------------------------- */
/* Worker                                                                     */
/* -------------------------------------------------------------------------- */

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // NetInfo (and other browser health probes) HEAD the app root; ASSETS only
    // handles GET, so answer HEAD for non-API paths with 200.
    if (request.method === "HEAD" && !API_PREFIXES.some((p) => path === p || path.startsWith(p + "/"))) {
      return new Response(null, { status: 200, headers: corsHeaders(request, env) });
    }

    try {
      const out = await route(request, env, url, path);
      if (out) return out;
      if (env.ASSETS && request.method === "GET") {
        return serveStatic(request, env, url, path);
      }
      return jsonResponse(request, env, { error: "Not found" }, 404);
    } catch (err) {
      // Portal-side auth failures surface as UNAUTHORIZED from the library.
      if (String(err?.message || err).includes("UNAUTHORIZED")) {
        return unauthenticatedResponse(request, env);
      }
      return jsonResponse(
        request,
        env,
        { error: String(err?.message || err) },
        err?.status || 500
      );
    }
  },
};

async function route(request, env, url, path) {
  if (path === "/portal-status" && request.method === "GET") {
    return handlePortalStatus(request, env);
  }
  if (path === "/auth" && request.method === "POST") {
    return handleAuth(request, env);
  }
  if (path === "/logout" && request.method === "POST") {
    return jsonResponse(request, env, { ok: true }, 200);
  }
  if (path === "/session" && request.method === "GET") {
    return handleSession(request, env);
  }
  if (path === "/modules" && request.method === "POST") {
    return handleModules(request, env);
  }
  if (path === "/stats" && request.method === "GET") {
    return handleStats(request, env, url);
  }
  const dataMatch = path.match(/^\/data\/([a-z-]+)$/);
  if (dataMatch && request.method === "GET") {
    return handleData(request, env, dataMatch[1], url);
  }
  const photoMatch = path.match(/^\/photo\/([^/]+)$/);
  if (photoMatch && request.method === "GET") {
    return handlePhoto(request, env, decodeURIComponent(photoMatch[1]));
  }
  if (path === "/document" && request.method === "GET") {
    return handleDocument(request, env, url);
  }
  return null;
}

const API_PREFIXES = ["/auth", "/logout", "/session", "/modules", "/stats"];

/**
 * Serve the exported web app (see `wrangler.toml` `[assets]`) when the Worker
 * is deployed standalone. Unknown non-API GET paths fall back to index.html so
 * expo-router routes work on direct visits and refreshes.
 */
async function serveStatic(request, env, url, path) {
  if (API_PREFIXES.some((p) => path === p || path.startsWith(p + "/"))) {
    return jsonResponse(request, env, { error: "Not found" }, 404);
  }
  const asset = await env.ASSETS.fetch(request);
  if (asset.status !== 404) {
    return withCors(asset, request, env);
  }
  const index = await env.ASSETS.fetch(new Request(new URL("/index.html", request.url)));
  return withCors(index, request, env);
}

/* -------------------------------------------------------------------------- */
/* Handlers                                                                   */
/* -------------------------------------------------------------------------- */

async function handlePortalStatus(request, env) {
  const cacheKey = "portal-status";
  const cached = await cacheGet(cacheKey, 15);
  if (cached !== undefined) return jsonResponse(request, env, cached, 200);

  const start = Date.now();
  let online = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(portalBase(), {
      method: "HEAD",
      signal: controller.signal,
    });
    clearTimeout(timer);
    online = res.status < 500;
  } catch {
    online = false;
  }
  const payload = { online, latency: Date.now() - start };
  await cacheSet(cacheKey, payload, 15);
  return jsonResponse(request, env, payload, 200);
}

async function handleAuth(request, env) {
  // Login attempts are the most expensive upstream calls: rate-limit strictly.
  const loginLimit = takeToken(`login:${clientIp(request)}`, 10, 600);
  if (!loginLimit.ok) {
    return jsonResponse(
      request,
      env,
      { error: "RATE_LIMITED", retry_after: loginLimit.retryAfter },
      429,
      { "Retry-After": String(loginLimit.retryAfter) }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(request, env, { error: "Invalid JSON body" }, 400);
  }
  const email = body?.email;
  const password = body?.password;
  if (typeof email !== "string" || typeof password !== "string" || !email || !password) {
    return jsonResponse(request, env, { error: "email and password are required" }, 400);
  }

  const client = buildClient(env);
  const loggedIn = await client.login(email, password);
  if (!loggedIn) {
    return jsonResponse(request, env, { error: "Invalid credentials" }, 401);
  }

  const profile = sanitize(await client.getProfile());
  const { token, payload } = await mintToken(client, env);
  if (profile) {
    await cacheSet(sessionCacheKey(payload, "profile"), profile, DATA_ENDPOINTS.profile.ttl);
  }

  return jsonResponse(request, env, { token, session_id: payload.sid, profile }, 200);
}

async function handleSession(request, env) {
  const { payload, response } = await requireSessionRateLimited(request, env);
  if (response) return response;

  const client = buildClient(env, payload);
  const valid = await client.auth.checkSession();
  if (!valid) return unauthenticatedResponse(request, env);

  const profile = sanitize(
    await withCache(sessionCacheKey(payload, "profile"), DATA_ENDPOINTS.profile.ttl, async () => {
      return sanitize(await client.getProfile());
    })
  );

  const headers = {};
  await refreshTokenHeader(client, payload, env, headers);
  return jsonResponse(
    request,
    env,
    { valid: true, session_id: payload.sid, profile },
    200,
    headers
  );
}

function sessionCacheKey(payload, suffix) {
  return `session:${payload.sid || "nosid"}:${payload.kid}:${suffix}`;
}

async function shortHash(input) {
  return (await sha256Hex(input)).slice(0, 32);
}

async function requireSessionRateLimited(request, env) {
  const payload = await sessionFromRequest(request, env);
  if (!payload) return { payload: null, response: unauthenticatedResponse(request, env) };
  const limit = takeToken(
    `session:${payload.kid}`,
    numberVar(env, "RATE_LIMIT_MAX", 45),
    numberVar(env, "RATE_LIMIT_WINDOW_SECONDS", 60)
  );
  if (!limit.ok) {
    return {
      payload,
      response: jsonResponse(
        request,
        env,
        { error: "RATE_LIMITED", retry_after: limit.retryAfter },
        429,
        { "Retry-After": String(limit.retryAfter) }
      ),
    };
  }
  return { payload, response: null };
}

async function handleData(request, env, name, url) {
  const spec = DATA_ENDPOINTS[name];
  if (!spec) return jsonResponse(request, env, { error: "Not found" }, 404);

  const { payload, response } = await requireSessionRateLimited(request, env);
  if (response) return response;

  const ttl = numberVar(env, "CACHE_TTL_SECONDS", spec.ttl);
  const force = url.searchParams.get("force") === "1";
  const cacheKey = sessionCacheKey(payload, `data:${name}`);
  let data = force ? undefined : await cacheGet(cacheKey, ttl);

  if (data === undefined) {
    const client = buildClient(env, payload);
    data = await withCache(cacheKey, ttl, async () => sanitize(await client[spec.method]()));
    if (data == null) {
      // A null result means the portal refused the session (or returned nothing).
      if (!client.auth.isLoggedIn()) return unauthenticatedResponse(request, env);
      data = null;
    }
  }

  const headers = {};
  await refreshTokenHeader(buildClient(env, payload), payload, env, headers);
  return jsonResponse(request, env, { data }, 200, headers);
}

async function handleModules(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(request, env, { error: "Invalid JSON body" }, 400);
  }
  const niveau = String(body?.niveau || "");
  const filiere = String(body?.filiere || "");
  const semestre = String(body?.semestre || "");
  if (!niveau || !filiere || !semestre) {
    return jsonResponse(request, env, { error: "niveau, filiere and semestre are required" }, 400);
  }

  const { payload, response } = await requireSessionRateLimited(request, env);
  if (response) return response;

  const ttl = numberVar(env, "CACHE_TTL_SECONDS", 3600);
  const cacheKey = sessionCacheKey(payload, `modules:${niveau}:${filiere}:${semestre}:${body?.refreshCsrf ? 1 : 0}`);
  const data = await withCache(cacheKey, ttl, async () => {
    const client = buildClient(env, payload);
    return sanitize(await client.getModules(niveau, filiere, semestre, !!body?.refreshCsrf));
  });

  const headers = {};
  await refreshTokenHeader(buildClient(env, payload), payload, env, headers);
  return jsonResponse(request, env, { data }, 200, headers);
}

async function handleStats(request, env, url) {
  const { payload, response } = await requireSessionRateLimited(request, env);
  if (response) return response;

  const kind = url.searchParams.get("kind") || "";
  const kinds = STAT_LIST_METHODS[kind];
  if (!kinds) return jsonResponse(request, env, { error: "Unknown stats kind" }, 400);

  const item = {
    CodeElem: url.searchParams.get("codeelem") || undefined,
    CodeMod: url.searchParams.get("codemod") || undefined,
    AU: url.searchParams.get("au") || undefined,
    Semestre: url.searchParams.get("semestre") || undefined,
    Niveau: url.searchParams.get("niveau") || undefined,
    Filiere: url.searchParams.get("filiere") || undefined,
  };

  const ttl = numberVar(env, "CACHE_TTL_SECONDS", DEFAULT_TTL_SECONDS);
  const evalKey = url.searchParams.get("eval") || "";
  const scope = url.searchParams.get("scope") || "";
  const cacheKey = sessionCacheKey(
    payload,
    `stats:${kind}:${evalKey}:${scope}:${JSON.stringify(item)}`
  );

  const stats = await withCache(cacheKey, ttl, async () => {
    const client = buildClient(env, payload);
    // The portal stats endpoint needs the student's grade and only appears in
    // the list that contains the item's AU (historical or current semester).
    const methods = STAT_LIST_METHODS[kind];
    const ordered = scope === "current" ? [...methods].reverse() : methods;

    for (const methodName of ordered) {
      const list = await client[methodName]();
      if (!Array.isArray(list)) continue;

      let target = null;
      let result = null;
      if (kind === "element") {
        const evalType = ELEM_EVAL_METHODS[evalKey] || "moyStats";
        target = listMatchesItem(list, ["CodeElem", "AU"], item);
        if (evalNoteFor(evalKey, target) === null) continue;
        result = target && typeof target[evalType] === "function"
          ? await target[evalType]()
          : null;
      } else if (kind === "module") {
        target = listMatchesItem(list, ["CodeMod", "AU"], item);
        if (evalNoteFor("MOYMOD", target) === null) continue;
        result = target && typeof target.stats === "function" ? await target.stats() : null;
      } else if (kind === "semester") {
        target = listMatchesItem(list, ["Semestre", "Niveau", "Filiere", "AU"], item);
        result = target && typeof target.stats === "function" ? await target.stats() : null;
      } else if (kind === "year") {
        target = listMatchesItem(list, ["Niveau", "Filiere", "AU"], item);
        result = target && typeof target.stats === "function" ? await target.stats() : null;
      }
      if (result && Object.keys(result).length > 0) return sanitize(result);
    }
    return null;
  });

  return jsonResponse(request, env, { stats: stats || null }, 200);
}

async function handlePhoto(request, env, code) {
  const { payload, response } = await requireSessionRateLimited(request, env);
  if (response) return response;

  const safeCode = encodeURIComponent(String(code));
  const cacheKey = sessionCacheKey(payload, `photo:${safeCode}`);
  try {
    const cache = await caches.open(CACHE_NAME);
    const cacheReq = new Request(`https://skewl-photo.internal/${cacheKey}`);
    const cached = await cache.match(cacheReq);
    if (cached) return withCors(cached.clone(), request, env);
    const res = await fetchPhoto(env, payload, safeCode);
    if (res) {
      await cache.put(cacheReq, res.clone());
      return withCors(res, request, env);
    }
  } catch {
    /* fall through to streamed response */
  }

  const res = await fetchPhoto(env, payload, safeCode);
  return res ? withCors(res, request, env) : unauthenticatedResponse(request, env);
}

async function fetchPhoto(env, payload, safeCode) {
  const client = buildClient(env, payload);
  const jar = client.httpClient.cookieJar;
  const cookie = await jar.get(`${portalBase()}/`);
  const res = await fetch(`${portalBase()}/getphoto/${safeCode}`, {
    headers: {
      Cookie: cookie,
      Referer: `${portalBase()}/index`,
    },
  });
  if (!res.ok) return null;
  const body = await res.arrayBuffer();
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": res.headers.get("content-type") || "image/jpeg",
      "Cache-Control": "private, max-age=86400",
    },
  });
}

async function handleDocument(request, env, url) {
  const { payload, response } = await requireSessionRateLimited(request, env);
  if (response) return response;

  const rawPath = url.searchParams.get("path") || "";
  let docPath;
  try {
    docPath = decodeURIComponent(rawPath);
  } catch {
    return jsonResponse(request, env, { error: "Invalid path" }, 400);
  }
  if (!docPath.startsWith("/") || docPath.startsWith("//")) {
    return jsonResponse(request, env, { error: "Invalid path" }, 400);
  }

  const client = buildClient(env, payload);
  const cookie = await client.httpClient.cookieJar.get(portalBase() + docPath);
  const res = await fetch(portalBase() + docPath, {
    headers: { Cookie: cookie, Referer: `${portalBase()}/index` },
  });

  const headers = {
    "Content-Type": res.headers.get("content-type") || "application/octet-stream",
  };
  const disposition = res.headers.get("content-disposition");
  if (disposition) headers["Content-Disposition"] = disposition;

  const body = res.body ? await res.arrayBuffer() : new ArrayBuffer(0);
  return withCors(new Response(body, { status: res.status, headers }), request, env);
}

function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders(request, env))) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}
