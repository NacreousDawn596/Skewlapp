# SkewlApp Web — Cloudflare Worker

Live: https://skewlapp-web.nacreousdawn596.workers.dev

The SchoolApp portal sets `HttpOnly` session cookies and blocks browser CORS, so the web build cannot call it directly. This Worker sits between the browser and the portal, using the vendored fetch-only `schoolapp` client in `vendor/schoolapp/src/`.

## How it works

1. `POST /auth` logs into the portal once and returns an AES-GCM–encrypted session `token` (`X-Session-Token` header and JSON body). The browser keeps it in `localStorage` along with cached profile/data.
2. Every subsequent request decrypts the token, rebuilds the portal cookie jar, and calls the portal with that session — no server-side session state, so any Worker isolate can serve any request.
3. Responses are cached per session in the isolate + Cloudflare Cache API, with in-flight deduplication and a minimum upstream interval, plus per-session and per-login token-bucket rate limits. This keeps polling from spamming the portal. Cache keys include both the portal `JSESSIONID` and a random per-token `kid`, so no two sessions (or two logins of the same account) ever share a cache entry; API JSON responses are sent with `Cache-Control: private, no-store`.

On web, `api/client.ts` selects `api/webClient.ts` instead of the native `schoolapp` client; it mirrors the same interface (including `stats()` methods on returned items) so the rest of the app is unchanged.

## Endpoints

| Route | Description |
| --- | --- |
| `GET /portal-status` | Cheap HEAD probe of the portal (`{online, latency}`), cached 15s |
| `POST /auth` | `{email, password}` → `{token, session_id, profile}` |
| `POST /logout` | Clears the browser session |
| `GET /session` | Validates the token/session and returns `{valid, session_id, profile}` |
| `GET /data/:name` | `filieres`, `absences`, `sanctions`, `elements`, `current-elements`, `modules`, `current-modules`, `semestres`, `annees` → `{data}` |
| `POST /modules` | `{niveau, filiere, semestre, refreshCsrf}` → `{data}` (study plan catalog) |
| `GET /stats` | `kind=element\|module\|semester\|year` + item identifiers → `{stats}` |
| `GET /photo/:code` | Student photo bytes (proxied with session cookie) |
| `GET /document?path=` | Portal document/PDF (proxied with session cookie) |

All API routes handle `OPTIONS` with permissive CORS (configure `ALLOWED_ORIGIN` to restrict). Invalid/expired tokens get `401 {"error":"UNAUTHORIZED"}`; rate-limited callers get `429` with `Retry-After`.

## Configuration (`wrangler.toml`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `SESSION_SECRET` | **required secret** | AES-GCM key for session tokens (SHA-256 of this value) |
| `ALLOWED_ORIGIN` | `*` | CORS origin allowlist (comma-separated or `*`) |
| `SESSION_TTL_SECONDS` | `7200` | Session token lifetime |
| `CACHE_TTL_SECONDS` | `600` | Max age of cached portal responses |
| `RATE_LIMIT_MAX` | `45` | Upstream requests allowed per session per window |
| `RATE_LIMIT_WINDOW_SECONDS` | `60` | Rate-limit window |

`[assets]` serves the exported SPA from `../dist` with SPA fallback, with the Worker taking priority on API paths.

## Deploy

```bash
# 1. Set the encryption secret once (per Worker environment)
cd worker
npx wrangler secret put SESSION_SECRET

# 2. Export the web app from the repo root
cd ..
npx expo export --platform web

# 3. Deploy Worker + static assets together
cd worker
npx wrangler deploy
```

For local development, put `SESSION_SECRET="..."` in `worker/.dev.vars` (gitignored), run `npx wrangler dev` in `worker/`, and run `EXPO_PUBLIC_WORKER_URL=http://localhost:8787 npm run start-web` from the repo root. Set `EXPO_PUBLIC_WORKER_URL` at build time if the exported web app is hosted on a different origin from the Worker; leaving it empty uses same-origin relative paths.
