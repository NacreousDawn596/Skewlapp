import type {
  Annee,
  Element,
  Module,
  SchoolAppClient,
  Semestre,
} from "schoolapp";

/**
 * Browser client for the SkewlApp Cloudflare Worker (see worker/).
 *
 * The SchoolApp portal blocks browser CORS and sets HttpOnly cookies, so the
 * web build never talks to it directly. This client talks to the Worker,
 * keeps the encrypted session token + profile in localStorage, and mirrors
 * the shape of the native `SchoolAppClient` (including stats methods on
 * returned items) so the rest of the app needs no web-specific branches.
 *
 * Set EXPO_PUBLIC_WORKER_URL when the Worker is not served from the same
 * origin as this app (e.g. local `wrangler dev` on :8787 while Expo runs on
 * :19006). Empty means same origin (the default when the Worker serves the
 * exported SPA, or when you front both with one domain).
 */

const PORTAL_BASE = "https://schoolapp.ensam-umi.ac.ma";

const TOKEN_KEY = "skewl_web_session_token";
const EMAIL_KEY = "skewl_web_session_email";
const SESSION_ID_KEY = "skewl_web_session_id";
const PROFILE_KEY = "skewl_web_cached_profile";

const DATA_CACHE_PREFIX = "skewl_web_cache_";


function workerBase(): string {
  const env =
    typeof process !== "undefined" && process.env
      ? (process.env as Record<string, string | undefined>)
      : {};
  return String(env.EXPO_PUBLIC_WORKER_URL || "").replace(/\/$/, "");
}

/** Absolute URL for a Worker path (empty base = same origin). */
export function workerUrl(path: string): string {
  const base = workerBase();
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

type CachedEntry<T = unknown> = { at: number; data: T };

function readCache<T>(key: string): CachedEntry<T> | null {
  try {
    const raw = localStorage.getItem(DATA_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedEntry<T>;
    if (typeof parsed?.at !== "number" || !("data" in parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(key: string, data: unknown): void {
  try {
    localStorage.setItem(
      DATA_CACHE_PREFIX + key,
      JSON.stringify({ at: Date.now(), data } satisfies CachedEntry)
    );
  } catch {
    /* storage full / unavailable — the in-request result still works */
  }
}

function clearDataCache(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(DATA_CACHE_PREFIX)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

function getSessionId(): string | null {
  try {
    return localStorage.getItem(SESSION_ID_KEY);
  } catch {
    return null;
  }
}

function setSessionId(sessionId: string | null): void {
  try {
    if (sessionId) localStorage.setItem(SESSION_ID_KEY, sessionId);
    else localStorage.removeItem(SESSION_ID_KEY);
  } catch {
    /* ignore */
  }
}

function setSessionEmail(email: string | null): void {
  try {
    if (email) localStorage.setItem(EMAIL_KEY, email);
    else localStorage.removeItem(EMAIL_KEY);
  } catch {
    /* ignore */
  }
}

function storeProfile(profile: unknown): void {
  try {
    if (profile) localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    else localStorage.removeItem(PROFILE_KEY);
  } catch {
    /* ignore */
  }
}

function readCachedProfile(): Record<string, unknown> | null {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function requestWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 20000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

class WebUnauthorizedError extends Error {
  constructor() {
    super("UNAUTHORIZED");
    this.name = "UNAUTHORIZED";
  }
}

async function workerRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  const token = getToken();
  if (token) headers.set("X-Session-Token", token);
  if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await requestWithTimeout(workerUrl(path), { ...init, headers });

  // The Worker returns a refreshed token whenever the portal session
  // cookies/CSRF changed; keep the stored copy current.
  const refreshed = response.headers.get("X-Session-Token");
  if (refreshed) setToken(refreshed);

  return response;
}

async function fetchData<T = unknown>(name: string): Promise<T | null> {
  const cached = readCache<T>(name);
  // Only short-circuit when the browser is definitely offline: the Worker has
  // its own portal-side TTL cache, so letting requests through keeps data
  // fresh without spamming the portal (and React Query owns UI staleness).
  if (cached && typeof navigator !== "undefined" && navigator.onLine === false) {
    return cached.data;
  }

  try {
    const response = await workerRequest(`/data/${name}`);
    if (response.status === 401) throw new WebUnauthorizedError();
    if (!response.ok) {
      if (cached) return cached.data;
      throw new Error(`Worker request failed (${response.status})`);
    }
    const payload = (await response.json()) as { data: T };
    const data = payload?.data ?? null;
    writeCache(name, data);
    return data;
  } catch (error) {
    if (error instanceof WebUnauthorizedError) throw error;
    if (cached) return cached.data;
    throw error;
  }
}

function attachElementStats(
  item: Record<string, unknown>,
  scope?: "current" | "historical"
): Record<string, unknown> {
  const withStats = item as Record<string, unknown> & {
    ccStats?: () => Promise<Record<string, unknown> | null>;
    exStats?: () => Promise<Record<string, unknown> | null>;
    tpStats?: () => Promise<Record<string, unknown> | null>;
    ratStats?: () => Promise<Record<string, unknown> | null>;
    moyStats?: () => Promise<Record<string, unknown> | null>;
  };

  const fetchStats = async (
    evalType: "NoteCC" | "NoteEX" | "NoteTP" | "NoteRAT" | "MoyElem"
  ): Promise<Record<string, unknown> | null> => {
    const params = new URLSearchParams({
      kind: "element",
      eval: evalType,
      codeelem: String(item.CodeElem ?? ""),
      au: String(item.AU ?? ""),
    });
    if (scope) params.set("scope", scope);
    const response = await workerRequest(`/stats?${params.toString()}`);
    if (response.status === 401) throw new WebUnauthorizedError();
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      stats: Record<string, unknown> | null;
    };
    return payload?.stats ?? null;
  };

  withStats.ccStats = () => fetchStats("NoteCC");
  withStats.exStats = () => fetchStats("NoteEX");
  withStats.tpStats = () => fetchStats("NoteTP");
  withStats.ratStats = () => fetchStats("NoteRAT");
  withStats.moyStats = () => fetchStats("MoyElem");
  return item;
}

function attachModuleStats(
  item: Record<string, unknown>,
  scope?: "current" | "historical"
): Record<string, unknown> {
  const withStats = item as Record<string, unknown> & {
    stats?: () => Promise<Record<string, unknown> | null>;
  };
  withStats.stats = async () => {
    const params = new URLSearchParams({
      kind: "module",
      codemod: String(item.CodeMod ?? ""),
      au: String(item.AU ?? ""),
    });
    if (scope) params.set("scope", scope);
    const response = await workerRequest(`/stats?${params.toString()}`);
    if (response.status === 401) throw new WebUnauthorizedError();
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      stats: Record<string, unknown> | null;
    };
    return payload?.stats ?? null;
  };
  return item;
}

function attachSemesterStats(item: Record<string, unknown>): Record<string, unknown> {
  const withStats = item as Record<string, unknown> & {
    stats?: () => Promise<Record<string, unknown> | null>;
  };
  withStats.stats = async () => {
    const params = new URLSearchParams({
      kind: "semester",
      semestre: String(item.Semestre ?? ""),
      niveau: String(item.Niveau ?? ""),
      filiere: String(item.Filiere ?? ""),
      au: String(item.AU ?? ""),
    });
    const response = await workerRequest(`/stats?${params.toString()}`);
    if (response.status === 401) throw new WebUnauthorizedError();
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      stats: Record<string, unknown> | null;
    };
    return payload?.stats ?? null;
  };
  return item;
}

function attachYearStats(item: Record<string, unknown>): Record<string, unknown> {
  const withStats = item as Record<string, unknown> & {
    stats?: () => Promise<Record<string, unknown> | null>;
  };
  withStats.stats = async () => {
    const params = new URLSearchParams({
      kind: "year",
      niveau: String(item.Niveau ?? ""),
      filiere: String(item.Filiere ?? ""),
      au: String(item.AU ?? ""),
    });
    const response = await workerRequest(`/stats?${params.toString()}`);
    if (response.status === 401) throw new WebUnauthorizedError();
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      stats: Record<string, unknown> | null;
    };
    return payload?.stats ?? null;
  };
  return item;
}

function asElements(
  data: unknown,
  scope?: "current" | "historical"
): Element[] {
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[]).map(
    (item) => attachElementStats(item, scope) as unknown as Element
  );
}

function asModules(
  data: unknown,
  scope?: "current" | "historical"
): Module[] {
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[]).map(
    (item) => attachModuleStats(item, scope) as unknown as Module
  );
}

function asSemestres(data: unknown): Semestre[] {
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[]).map(
    (item) => attachSemesterStats(item) as unknown as Semestre
  );
}

function asAnnees(data: unknown): Annee[] {
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[]).map(
    (item) => attachYearStats(item) as unknown as Annee
  );
}

/**
 * Fetch a student photo through the Worker as a data URL.
 * Returns null when there is no session/photo (callers fall back gracefully).
 */
export async function fetchPortalPhotoDataUrl(code: string): Promise<string | null> {
  if (!code || !getToken()) return null;
  try {
    const response = await workerRequest(`/photo/${encodeURIComponent(code)}`);
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** URL of a portal document proxied by the Worker (for window.open on web). */
export function portalDocumentUrl(docPath: string): string {
  return workerUrl(`/document?path=${encodeURIComponent(docPath)}`);
}

export function createWebSchoolAppClient(): SchoolAppClient {
  const auth = {
    isLoggedIn: () => !!getToken(),
    isAuthSuspect: () => false,
    checkSession: async (): Promise<boolean> => {
      if (!getToken()) return false;
      try {
        const response = await workerRequest("/session");
        if (!response.ok) return false;
        const payload = (await response.json()) as {
          valid?: boolean;
          session_id?: string | null;
          profile?: Record<string, unknown> | null;
        };
        if (payload.session_id) setSessionId(payload.session_id);
        if (payload.profile) storeProfile(payload.profile);
        return payload.valid === true;
      } catch {
        return false;
      }
    },
  };

  const httpClient = {
    cookieJar: {
      get: async () => {
        const sessionId = getSessionId();
        return sessionId ? `JSESSIONID=${sessionId}` : "";
      },
      set: async () => {},
      clear: async () => {
        setToken(null);
        setSessionId(null);
      },
    },
    resetSession: async () => {
      setToken(null);
      setSessionId(null);
    },
  };

  const client = {
    baseUrl: PORTAL_BASE,
    httpClient,
    auth,
    // Managers are not called directly by the app; keep harmless stubs.
    grades: {},
    attendance: {},
    profile: {},
    courses: {},

    login: async (email: string, password: string): Promise<boolean> => {
      // Reuse a still-valid Worker session instead of logging into the
      // portal again on every app start / silent re-auth.
      const storedEmail = (() => {
        try {
          return localStorage.getItem(EMAIL_KEY);
        } catch {
          return null;
        }
      })();
      if (getToken() && storedEmail === email && (await auth.checkSession())) {
        return true;
      }

      let response: Response;
      try {
        response = await workerRequest("/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
      } catch {
        return false;
      }
      if (response.status === 401) return false;
      if (!response.ok) return false;

      const payload = (await response.json()) as {
        token?: string;
        session_id?: string | null;
        profile?: Record<string, unknown> | null;
      };
      if (payload.token) setToken(payload.token);
      setSessionId(payload.session_id ?? null);
      setSessionEmail(email);
      storeProfile(payload.profile ?? null);
      clearDataCache();
      return true;
    },

    logout: async (): Promise<void> => {
      setToken(null);
      setSessionId(null);
      setSessionEmail(null);
      storeProfile(null);
      clearDataCache();
    },

    resetSession: async (): Promise<void> => {
      setToken(null);
      setSessionId(null);
    },

    getProfile: async () => {
      const cached = readCachedProfile();
      if (cached) return cached;
      const response = await workerRequest("/session");
      if (response.status === 401) throw new WebUnauthorizedError();
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        session_id?: string | null;
        profile?: Record<string, unknown> | null;
      };
      if (payload.session_id) setSessionId(payload.session_id);
      storeProfile(payload.profile ?? null);
      return payload.profile ?? null;
    },

    getFilieres: async () => (await fetchData("filieres")) as never,
    getAbsences: async () => (await fetchData("absences")) as never,
    getSanctions: async () => (await fetchData("sanctions")) as never,
    getElemNote: async () => asElements(await fetchData("elements"), "historical"),
    getCurrentElemNote: async () => asElements(await fetchData("current-elements"), "current"),
    getModNote: async () => asModules(await fetchData("modules"), "historical"),
    getCurrentModNote: async () => asModules(await fetchData("current-modules"), "current"),
    getAnnee: async () => asAnnees(await fetchData("annees")),
    getSemestre: async () => asSemestres(await fetchData("semestres")),

    getModules: async (
      niveau: string,
      filiere: string,
      semestre: string,
      refreshCsrf?: boolean
    ) => {
      const cacheKey = `modulesCatalog:${niveau}:${filiere}:${semestre}`;
      const cached = readCache(cacheKey);

      let response: Response;
      try {
        response = await workerRequest("/modules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ niveau, filiere, semestre, refreshCsrf: !!refreshCsrf }),
        });
      } catch (error) {
        if (cached) return cached.data as never;
        throw error;
      }
      if (response.status === 401) throw new WebUnauthorizedError();
      if (!response.ok) {
        if (cached) return cached.data as never;
        throw new Error(`Worker request failed (${response.status})`);
      }
      const payload = (await response.json()) as { data: unknown };
      const data = payload?.data ?? null;
      writeCache(cacheKey, data);
      return data as never;
    },
  };

  return client as unknown as SchoolAppClient;
}
