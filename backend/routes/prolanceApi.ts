import type { Express, Request, Response } from "express";
import type { Pool } from "mysql2/promise";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";

type SessionUser = { id: number; role: string };
type PartnerCredential = { loginId: string; password: string };

function envTrim(name: string): string {
  return (process.env[name] || "").trim();
}

function baseUrl(): string {
  return (envTrim("PROLANCE_API_BASE_URL") || "https://api.prolance.design").replace(/\/$/, "");
}

function canUseProlance(role: string | null | undefined): boolean {
  const r = (role || "").toLowerCase();
  return (
    r === "admin" ||
    r === "territorial_design_manager" ||
    r === "deputy_general_manager" ||
    r === "design_manager" ||
    r === "designer" ||
    r === "dqc_manager" ||
    r === "dqe"
  );
}

function asString(val: unknown): string | null {
  return typeof val === "string" && val.trim() ? val.trim() : null;
}

function pathSegment(param: string | string[] | undefined): string {
  const raw = Array.isArray(param) ? param[0] : param;
  return encodeURIComponent(String(raw ?? ""));
}

function readToken(req: Request): string | null {
  return asString(req.headers["x-prolance-token"]) || asString(req.body?.token) || asString(envTrim("PROLANCE_TOKEN"));
}

function readOriginSessionId(req: Request): string | null {
  return (
    asString(req.headers["originsessionid"]) ||
    asString(req.headers["x-prolance-origin-session"]) ||
    asString(req.body?.sessionId) ||
    asString(envTrim("PROLANCE_ORIGIN_SESSION_ID"))
  );
}

function readApiKey(req: Request): string | null {
  return asString(req.headers["x-prolance-api-key"]) || asString(envTrim("PROLANCE_API_KEY"));
}

function normalizeUserKey(input: string | null | undefined): string {
  return String(input || "")
    .trim()
    .toLowerCase();
}

function sanitizeJsonEnvString(s: string): string {
  return s
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");
}

function readPartnerCredentialsMap(): Record<string, unknown> {
  const fromJsonEnv = envTrim("PROLANCE_PARTNER_CREDENTIALS_JSON");
  if (fromJsonEnv) {
    try {
      const parsed = JSON.parse(sanitizeJsonEnvString(fromJsonEnv)) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch (err) {
      console.error("Invalid PROLANCE_PARTNER_CREDENTIALS_JSON", err);
    }
  }

  const filePathRaw = envTrim("PROLANCE_PARTNER_CREDENTIALS_FILE");
  if (!filePathRaw) return {};

  try {
    const absPath = path.isAbsolute(filePathRaw)
      ? filePathRaw
      : path.resolve(process.cwd(), filePathRaw);
    if (!fs.existsSync(absPath)) return {};
    const raw = fs.readFileSync(absPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch (err) {
    console.error("Failed to read Prolance partner credentials file", err);
  }
  return {};
}

function extractPartnerCredential(value: unknown, defaultLoginId: string): PartnerCredential | null {
  if (typeof value === "string" && value.trim()) {
    return { loginId: defaultLoginId, password: value.trim() };
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const row = value as Record<string, unknown>;
    const loginId = asString(row.loginId) || asString(row.LoginID) || defaultLoginId;
    const password = asString(row.password) || asString(row.Password);
    if (loginId && password) return { loginId, password };
  }
  return null;
}

function lookupPartnerCredentialInMap(
  credsMap: Record<string, unknown>,
  emailRaw: string | null,
  userId: number,
): PartnerCredential | null {
  const emailNorm = normalizeUserKey(emailRaw);
  const idKey = String(userId);

  if (emailNorm) {
    const direct = extractPartnerCredential(credsMap[emailNorm], emailRaw || emailNorm);
    if (direct) return direct;
    for (const [key, value] of Object.entries(credsMap)) {
      if (normalizeUserKey(key) === emailNorm) {
        const cred = extractPartnerCredential(value, emailRaw || key);
        if (cred) return cred;
      }
    }
  }

  return extractPartnerCredential(credsMap[idKey], emailRaw || emailNorm || idKey);
}

/** Normalize Prolance partner login payloads (array, object, or PascalCase fields). */
function extractPartnerLoginFields(data: unknown): { sessionID: string; partnerID: number } | null {
  if (!data || typeof data !== "object") return null;
  const root = data as Record<string, unknown>;

  const readRow = (row: unknown): { sessionID: string; partnerID: number } | null => {
    if (!row || typeof row !== "object") return null;
    const r = row as Record<string, unknown>;
    const sessionRaw =
      r.sessionID ?? r.sessionId ?? r.SessionID ?? r.SessionId ?? r.originSessionID ?? r.originSessionId;
    const partnerRaw = r.partnerID ?? r.partnerId ?? r.PartnerID ?? r.PartnerId;
    const sessionID = asString(sessionRaw);
    const partnerNum =
      typeof partnerRaw === "number"
        ? partnerRaw
        : typeof partnerRaw === "string" && partnerRaw.trim()
          ? Number(partnerRaw)
          : NaN;
    if (!sessionID || !Number.isFinite(partnerNum) || partnerNum < 1) return null;
    return { sessionID, partnerID: partnerNum };
  };

  const dataField = root.data ?? root.Data;
  if (Array.isArray(dataField) && dataField.length > 0) {
    const fromArr = readRow(dataField[0]);
    if (fromArr) return fromArr;
  }
  const fromRoot = readRow(root);
  if (fromRoot) return fromRoot;
  return readRow(dataField);
}

async function resolvePartnerCredentialForUser(pool: Pool, userId: number): Promise<PartnerCredential | null> {
  if (!Number.isFinite(userId) || userId < 1) return null;
  const [rows] = await pool.query(
    "SELECT id, email, prolance_partner_login, prolance_partner_password FROM users WHERE id = ? LIMIT 1",
    [userId],
  );
  const userRow = (rows as {
    id?: unknown;
    email?: unknown;
    prolance_partner_login?: unknown;
    prolance_partner_password?: unknown;
  }[])[0];
  const emailRaw = asString(userRow?.email);
  const dbLogin = asString(userRow?.prolance_partner_login);
  const dbPassword = asString(userRow?.prolance_partner_password);
  if (dbPassword) {
    return { loginId: dbLogin || emailRaw || String(userId), password: dbPassword };
  }
  const credsMap = readPartnerCredentialsMap();
  return lookupPartnerCredentialInMap(credsMap, emailRaw, userId);
}

/** Designers must use their own Prolance partner login so projects appear in their Prolance bucket. */
function requiresOwnProlancePartner(role: string | null | undefined): boolean {
  return (role || "").toLowerCase() !== "admin";
}

type PartnerCredSource = "body" | "per_user" | "env_fallback" | "org_shared";

/** Shared Hub OAuth token (`POST /token`) — reused until near expiry. */
type HubTokenCacheEntry = {
  token: string;
  expiresAtMs: number;
};

/** Per Design-user Prolance partner session — reused until near expiry. */
type PartnerSessionCacheEntry = {
  token: string;
  apiKey: string;
  originSessionId: string;
  partnerID: number;
  credSource: PartnerCredSource;
  loginId: string;
  expiresAtMs: number;
};

let hubTokenCache: HubTokenCacheEntry | null = null;
const partnerSessionCache = new Map<number, PartnerSessionCacheEntry>();

const DEFAULT_HUB_TOKEN_TTL_MS = 55 * 60 * 1000;
const DEFAULT_PARTNER_SESSION_TTL_MS = 45 * 60 * 1000;
const CACHE_SKEW_MS = 60_000;

function partnerCacheStillValid(entry: PartnerSessionCacheEntry | undefined): entry is PartnerSessionCacheEntry {
  return Boolean(entry && Date.now() < entry.expiresAtMs - CACHE_SKEW_MS);
}

function hubTokenStillValid(entry: HubTokenCacheEntry | null): entry is HubTokenCacheEntry {
  return Boolean(entry && Date.now() < entry.expiresAtMs - CACHE_SKEW_MS);
}

function invalidateProlanceAuthCache(userId?: number): void {
  hubTokenCache = null;
  if (userId != null) partnerSessionCache.delete(userId);
  else partnerSessionCache.clear();
}

function ttlFromTokenResponse(tokenObj: Record<string, unknown>, fallbackMs: number): number {
  const expiresInSec = Number(tokenObj.expires_in ?? tokenObj.expiresIn);
  if (Number.isFinite(expiresInSec) && expiresInSec > 60) {
    return Math.floor(expiresInSec * 1000);
  }
  return fallbackMs;
}

async function getCachedOrFreshHubToken(opts?: {
  forceRefresh?: boolean;
}): Promise<
  | { ok: true; token: string; expiresAtMs: number; fromCache: boolean }
  | { ok: false; message: string; status: number }
> {
  if (!opts?.forceRefresh && hubTokenStillValid(hubTokenCache)) {
    return {
      ok: true,
      token: hubTokenCache.token,
      expiresAtMs: hubTokenCache.expiresAtMs,
      fromCache: true,
    };
  }

  const username = asString(envTrim("PROLANCE_USERNAME"));
  const password = asString(envTrim("PROLANCE_PASSWORD"));
  if (!username || !password) {
    return { ok: false, message: "Prolance API credentials are not configured", status: 500 };
  }

  const tokenResp = await proxiedFetch({
    method: "POST",
    path: "/token",
    asForm: true,
    body: { grant_type: "password", username, password },
  });
  const tokenObj =
    tokenResp.data && typeof tokenResp.data === "object" ? (tokenResp.data as Record<string, unknown>) : {};
  const token =
    asString(tokenObj.access_token) || asString(tokenObj.accessToken) || asString(tokenObj.token);
  if (!token || tokenResp.status >= 400) {
    hubTokenCache = null;
    const detail = prolanceUpstreamErrorMessage(tokenResp.data);
    const message = detail
      ? `Failed to generate Prolance token: ${detail}`
      : `Failed to generate Prolance token (HTTP ${tokenResp.status || 500})`;
    console.error("[prolance-hub-token]", { status: tokenResp.status, detail: detail || tokenResp.data });
    return { ok: false, message, status: tokenResp.status || 500 };
  }

  const expiresAtMs = Date.now() + ttlFromTokenResponse(tokenObj, DEFAULT_HUB_TOKEN_TTL_MS);
  hubTokenCache = { token, expiresAtMs };
  return { ok: true, token, expiresAtMs, fromCache: false };
}

/**
 * Partner login for project create — same sequence as Postman:
 * hubapi token → CRM user's partner LoginAPI → create with that session's partnerID.
 * Reuses cached token + partner session until near expiry (or forceRefresh).
 */
async function resolvePartnerLoginForCreate(
  pool: Pool,
  userId: number,
  userRole: string,
  opts?: { forceRefresh?: boolean },
): Promise<
  | {
      ok: true;
      token: string;
      apiKey: string;
      originSessionId: string;
      partnerID: number;
      credSource: PartnerCredSource;
      loginId: string;
      fromCache?: boolean;
    }
  | { ok: false; message: string; status: number; credSource?: PartnerCredSource; code?: string }
> {
  return resolvePartnerLoginForUser(pool, userId, undefined, {
    strictPerUser: requiresOwnProlancePartner(userRole),
    forceRefresh: opts?.forceRefresh,
  });
}

async function resolvePartnerLoginForUser(
  pool: Pool,
  userId: number,
  bodyLogin?: { loginID?: string | null; password?: string | null },
  opts?: { strictPerUser?: boolean; forceRefresh?: boolean },
): Promise<
  | {
      ok: true;
      token: string;
      apiKey: string;
      originSessionId: string;
      partnerID: number;
      credSource: PartnerCredSource;
      loginId: string;
      fromCache?: boolean;
    }
  | { ok: false; message: string; status: number; credSource?: PartnerCredSource; code?: string }
> {
  const apiKey = envTrim("PROLANCE_API_KEY");
  if (!apiKey) {
    return {
      ok: false,
      message: "Origin API key is not configured. Set PROLANCE_API_KEY in backend/.env (or env.sh on EC2), then restart the server.",
      status: 500,
    };
  }

  let loginID = bodyLogin?.loginID ?? null;
  let partnerPassword = bodyLogin?.password ?? null;
  let credSource: PartnerCredSource = "body";

  if (!loginID || !partnerPassword) {
    const perUserCred = await resolvePartnerCredentialForUser(pool, userId);
    if (perUserCred) {
      loginID = perUserCred.loginId;
      partnerPassword = perUserCred.password;
      credSource = "per_user";
    }
  }

  if (!loginID || !partnerPassword) {
    if (opts?.strictPerUser) {
      const [userRows] = await pool.query("SELECT email FROM users WHERE id = ? LIMIT 1", [userId]);
      const emailRaw = asString((userRows as { email?: unknown }[])[0]?.email);
      return {
        ok: false,
        code: "PROLANCE_PARTNER_NOT_CONFIGURED",
        message: emailRaw
          ? `Your Prolance partner login is not configured for ${emailRaw}. Ask admin to add your Prolance LoginID and password in PROLANCE_PARTNER_CREDENTIALS_FILE (or on your user profile).`
          : "Your Prolance partner login is not configured. Ask admin to add your Prolance LoginID and password.",
        status: 403,
      };
    }
    loginID = asString(envTrim("PROLANCE_PARTNER_LOGIN_ID"));
    partnerPassword = asString(envTrim("PROLANCE_PARTNER_PASSWORD"));
    credSource = "env_fallback";
  }
  if (!loginID || !partnerPassword) {
    return { ok: false, message: "LoginID/password are required for partner login", status: 400 };
  }

  if (!opts?.forceRefresh) {
    const cached = partnerSessionCache.get(userId);
    if (
      partnerCacheStillValid(cached) &&
      cached.loginId.toLowerCase() === loginID.toLowerCase() &&
      cached.apiKey === apiKey
    ) {
      // Keep hub token fresh for downstream calls when partner session is still good.
      const hub = await getCachedOrFreshHubToken();
      const token = hub.ok ? hub.token : cached.token;
      if (hub.ok) {
        cached.token = hub.token;
        cached.expiresAtMs = Math.min(cached.expiresAtMs, hub.expiresAtMs);
        partnerSessionCache.set(userId, cached);
      }
      console.log("[prolance-partner-login] cache-hit", {
        userId,
        loginId: maskValue(loginID, 4, 8),
        partnerID: cached.partnerID,
      });
      return {
        ok: true,
        token,
        apiKey: cached.apiKey,
        originSessionId: cached.originSessionId,
        partnerID: cached.partnerID,
        credSource: cached.credSource,
        loginId: cached.loginId,
        fromCache: true,
      };
    }
  }

  const hub = await getCachedOrFreshHubToken({ forceRefresh: opts?.forceRefresh });
  if (!hub.ok) return hub;
  const token = hub.token;

  const partnerResp = await proxiedFetch({
    method: "POST",
    path: "/Origin/Partners/LoginAPI",
    token,
    includeOriginApiHeaders: true,
    apiKey,
    body: { LoginID: loginID, Password: partnerPassword, LoginFrom: 1 },
  });

  if (partnerResp.status >= 400) {
    const upstreamMsg =
      partnerResp.data && typeof partnerResp.data === "object"
        ? asString((partnerResp.data as Record<string, unknown>).message) ||
          asString((partnerResp.data as Record<string, unknown>).Message)
        : null;
    console.error("[prolance-partner-login]", {
      userId,
      credSource,
      loginId: maskValue(loginID, 4, 8),
      status: partnerResp.status,
      upstream: partnerResp.data,
    });
    invalidateProlanceAuthCache(userId);
    return {
      ok: false,
      message: upstreamMsg || "Prolance partner login failed",
      status: partnerResp.status,
      credSource,
    };
  }

  const partnerFields = extractPartnerLoginFields(partnerResp.data);
  if (!partnerFields) {
    return {
      ok: false,
      message: "Partner login did not return sessionID/partnerID",
      status: 502,
      credSource,
    };
  }

  const expiresAtMs = Math.min(
    hub.expiresAtMs,
    Date.now() + DEFAULT_PARTNER_SESSION_TTL_MS,
  );
  partnerSessionCache.set(userId, {
    token,
    apiKey,
    originSessionId: partnerFields.sessionID,
    partnerID: partnerFields.partnerID,
    credSource,
    loginId: loginID,
    expiresAtMs,
  });

  console.log("[prolance-partner-login]", {
    userId,
    credSource,
    loginId: maskValue(loginID, 4, 8),
    partnerID: partnerFields.partnerID,
    fromCache: false,
  });

  return {
    ok: true,
    token,
    apiKey,
    originSessionId: partnerFields.sessionID,
    partnerID: partnerFields.partnerID,
    credSource,
    loginId: loginID,
    fromCache: false,
  };
}

function isProlanceAuthDenied(upstream: { status: number; data: unknown }): boolean {
  if (upstream.status === 401 || upstream.status === 403) return true;
  const msg =
    upstream.data && typeof upstream.data === "object"
      ? String((upstream.data as Record<string, unknown>).message || "").toLowerCase()
      : String(upstream.data || "").toLowerCase();
  return msg.includes("authorization") && msg.includes("denied");
}

/** Prolance V2 create requires projectType (e.g. CYO). V1 /Origin/Projects/Create often returns 401. */
function buildProlanceCreateUpstreamBody(body: Record<string, unknown>): Record<string, unknown> {
  const projectType =
    asString(body.projectType) ||
    asString(body.ProjectType) ||
    envTrim("PROLANCE_DEFAULT_PROJECT_TYPE") ||
    "CYO";
  return { ...body, projectType };
}

async function prolanceCreateProjectUpstream(params: {
  token: string;
  originSessionId: string;
  apiKey: string;
  body: Record<string, unknown>;
}): Promise<{ status: number; data: unknown; path: string; attempt: string }> {
  const path = "/Origin/V2/Projects/Create";
  const payload = buildProlanceCreateUpstreamBody(params.body);

  let upstream = await proxiedFetch({
    method: "PUT",
    path,
    token: params.token,
    originSessionId: params.originSessionId,
    includeOriginApiHeaders: true,
    apiKey: params.apiKey,
    body: payload,
  });
  let attempt = "v2-create+bearer";
  if (upstream.status === 401 || isProlanceAuthDenied(upstream)) {
    upstream = await proxiedFetch({
      method: "PUT",
      path,
      token: null,
      originSessionId: params.originSessionId,
      includeOriginApiHeaders: true,
      apiKey: params.apiKey,
      body: payload,
    });
    attempt = "v2-create+sessionOnly";
  }
  return { ...upstream, path, attempt };
}

function extractCreatedProjectId(v: unknown): number | null {
  if (!v || typeof v !== "object") return null;
  const root = v as Record<string, unknown>;
  const direct = root.projectID ?? root.projectId;
  if (typeof direct === "number" && Number.isFinite(direct)) return direct;
  if (typeof direct === "string" && direct.trim() && Number.isFinite(Number(direct))) return Number(direct);
  const arr = root.data;
  if (Array.isArray(arr) && arr[0] && typeof arr[0] === "object") {
    const first = arr[0] as Record<string, unknown>;
    const nested = first.projectID ?? first.projectId;
    if (typeof nested === "number" && Number.isFinite(nested)) return nested;
    if (typeof nested === "string" && nested.trim() && Number.isFinite(Number(nested))) return Number(nested);
  }
  return null;
}

function prolancePartnerWarning(role: string, credSource: PartnerCredSource): string | null {
  if (credSource === "env_fallback" && requiresOwnProlancePartner(role)) {
    return "Project was created under the shared Prolance partner account, not your personal Prolance login.";
  }
  if (credSource === "env_fallback") {
    return "Project was created under the shared Prolance partner account (admin fallback).";
  }
  return null;
}

async function proxiedFetch(params: {
  method: "GET" | "POST" | "PUT";
  path: string;
  token?: string | null;
  originSessionId?: string | null;
  includeOriginApiHeaders?: boolean;
  body?: unknown;
  asForm?: boolean;
  apiKey?: string | null;
}): Promise<{ status: number; data: unknown }> {
  const url = `${baseUrl()}${params.path.startsWith("/") ? params.path : `/${params.path}`}`;
  const target = new URL(url);
  const headers: Record<string, string> = {};
  let body: string | undefined;

  if (params.token) headers.Authorization = `Bearer ${params.token}`;
  if (params.originSessionId) headers.OriginSessionID = params.originSessionId;
  if (params.includeOriginApiHeaders) {
    const apiKey = (params.apiKey || "").trim();
    if (!apiKey) throw new Error("PROLANCE_API_KEY is required");
    headers.OriginAPIKey = apiKey;
    headers.NoEncryption = envTrim("PROLANCE_NO_ENCRYPTION") || "1";
  }

  if (params.body != null) {
    if (params.asForm) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(params.body as Record<string, string>).toString();
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(params.body);
    }
  }

  const timeoutMs = Number(envTrim("PROLANCE_FETCH_TIMEOUT_MS") || 120000);
  const transport = target.protocol === "https:" ? https : http;

  const { status, responseText } = await new Promise<{ status: number; responseText: string }>((resolve, reject) => {
    const req = transport.request(
      target,
      {
        method: params.method,
        headers,
      },
      (resp) => {
        const statusCode = resp.statusCode || 500;
        const chunks: Buffer[] = [];
        resp.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        resp.on("end", () => resolve({ status: statusCode, responseText: Buffer.concat(chunks).toString("utf8") }));
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timeout after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });

  let data: unknown = responseText;
  try {
    data = responseText ? JSON.parse(responseText) : {};
  } catch {
    // keep text
  }

  return { status, data };
}

function prolanceUpstreamErrorMessage(data: unknown): string | null {
  if (!data || typeof data !== "object") {
    return typeof data === "string" && data.trim() ? data.trim().slice(0, 400) : null;
  }
  const o = data as Record<string, unknown>;
  return (
    asString(o.error_description) ||
    asString(o.errorDescription) ||
    asString(o.message) ||
    asString(o.Message) ||
    asString(o.error) ||
    null
  );
}

function asErrorMessage(err: unknown): string {
  if (err && typeof err === "object") {
    const msg = (err as { message?: unknown }).message;
    const cause = (err as { cause?: unknown }).cause;
    if (cause && typeof cause === "object") {
      const code = (cause as { code?: unknown }).code;
      if (code === "UND_ERR_HEADERS_TIMEOUT") return "Prolance API timeout while waiting for response headers";
      if (code === "ENOTFOUND") return "Prolance API host could not be resolved";
      const causeMsg = (cause as { message?: unknown }).message;
      if (typeof causeMsg === "string" && causeMsg.trim()) return causeMsg;
    }
    if (typeof msg === "string" && msg.trim()) return msg;
  }
  return "Prolance request failed";
}

function send(res: Response, status: number, data: unknown): void {
  if (typeof data === "string") res.status(status).type("text/plain").send(data);
  else res.status(status).json(data);
}

function extractQuoteIdFromResponse(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const root = data as Record<string, unknown>;

  const idFromQuoteList = (arr: unknown): string | null => {
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const objectRows = arr.filter((x) => x && typeof x === "object" && !Array.isArray(x));
    const pickRow =
      objectRows.length >= 2
        ? pickPreferredQuoteObjectFromList(arr)
        : arr[0] && typeof arr[0] === "object"
          ? (arr[0] as Record<string, unknown>)
          : null;
    if (!pickRow) return null;
    const nested = pickRow.quoteID ?? pickRow.quoteId ?? pickRow.quotationId ?? pickRow.quotationID;
    if (typeof nested === "number" && Number.isFinite(nested)) return String(nested);
    if (typeof nested === "string" && nested.trim()) return nested.trim();
    return null;
  };

  const fromList = idFromQuoteList(root.data) ?? idFromQuoteList(root.Data);
  if (fromList) return fromList;

  const direct = root.quoteID ?? root.quoteId ?? root.quotationId ?? root.quotationID;
  if (typeof direct === "number" && Number.isFinite(direct)) return String(direct);
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  return null;
}

function hasDetailedQuoteData(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const root = data as Record<string, unknown>;
  const direct = root.quoteOptionsData;
  if (Array.isArray(direct) && direct.length > 0) return true;
  const arr = root.data;
  if (Array.isArray(arr) && arr[0] && typeof arr[0] === "object") {
    const first = arr[0] as Record<string, unknown>;
    if (Array.isArray(first.quoteOptionsData) && first.quoteOptionsData.length > 0) return true;
    if (first.totalPayableAmount != null || first.finalTotalPrice != null || first.totalPrice != null) return true;
  }
  if (root.totalPayableAmount != null || root.finalTotalPrice != null || root.totalPrice != null) return true;
  return false;
}

/** Align with my-app `prolanceApiGetQuote.preferLatestProlanceQuotesEnvelope`: multi-quote payloads list draft/old first. */
function readPositiveIntQuote(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v >= 1) return Math.floor(v);
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.trim());
    if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  }
  return null;
}

function isLikelyDraftQuoteRow(row: Record<string, unknown>): boolean {
  if (row.isDraft === true) return true;
  const st =
    row.quoteStatus ??
    row.status ??
    row.quotationStatus ??
    row.stage ??
    row.quoteStage ??
    row.quoteState;
  if (typeof st === "string" && /\bdraft\b/i.test(st)) return true;
  return false;
}

function parseTrailingNumericSuffix(quoteNum: unknown): number {
  const s = String(quoteNum ?? "").trim();
  if (!s) return 0;
  const m = s.match(/(\d{1,9})\s*$/);
  return m ? Number(m[1]) : 0;
}

function rowCreatedMs(row: Record<string, unknown>): number {
  const d =
    row.createdOn ??
    row.createdAt ??
    row.createdDate ??
    row.createDate ??
    row.modifiedAt ??
    row.updatedAt;
  if (d == null) return 0;
  const t = new Date(String(d)).getTime();
  return Number.isFinite(t) ? t : 0;
}

function scoreQuoteRowForLatestPreference(row: Record<string, unknown>): number {
  let score = 0;
  if (!isLikelyDraftQuoteRow(row)) score += 1_000_000_000;
  const idPart = readPositiveIntQuote(row.quoteID ?? row.quoteId ?? row.quotationId ?? row.quotationID);
  if (idPart != null) score += idPart * 1_000;
  score += parseTrailingNumericSuffix(row.quoteNum ?? row.quoteNo ?? row.quotationNum) * 10;
  score += Math.floor(rowCreatedMs(row) / 86_400_000);
  return score;
}

function pickPreferredQuoteObjectFromList(items: unknown[]): Record<string, unknown> | null {
  const objects = items
    .map((item, i) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? { row: item as Record<string, unknown>, i }
        : null,
    )
    .filter(Boolean) as { row: Record<string, unknown>; i: number }[];
  if (objects.length === 0) return null;
  if (objects.length === 1) return objects[0].row;
  const sorted = [...objects].sort((a, b) => {
    const sb = scoreQuoteRowForLatestPreference(b.row);
    const sa = scoreQuoteRowForLatestPreference(a.row);
    if (sb !== sa) return sb - sa;
    return a.i - b.i;
  });
  return sorted[0].row;
}

function reorderQuoteRowsPreferredFirst(arr: unknown[]): unknown[] {
  const indexed = arr.map((item, i) => ({ item, i }));
  const objects = indexed.filter(
    (x) => x.item && typeof x.item === "object" && !Array.isArray(x.item),
  );
  if (objects.length < 2) return arr;
  const ranked = [...objects].sort((a, b) => {
    const sb = scoreQuoteRowForLatestPreference(b.item as Record<string, unknown>);
    const sa = scoreQuoteRowForLatestPreference(a.item as Record<string, unknown>);
    if (sb !== sa) return sb - sa;
    return a.i - b.i;
  });
  const preferredItems = ranked.map((r) => r.item);
  const rest = indexed
    .filter((x) => !x.item || typeof x.item !== "object" || Array.isArray(x.item))
    .map((x) => x.item);
  return [...preferredItems, ...rest];
}

function preferLatestProlanceQuotesEnvelope(envelope: unknown): unknown {
  if (!envelope || typeof envelope !== "object") return envelope;
  const root = envelope as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  const apply = (key: "data" | "Data") => {
    const arr = (out ?? root)[key];
    if (!Array.isArray(arr) || arr.length < 2) return;
    const nextArr = reorderQuoteRowsPreferredFirst(arr);
    if (nextArr !== arr) {
      if (!out) out = { ...root };
      out[key] = nextArr;
    }
  };
  apply("data");
  apply("Data");
  return out ?? envelope;
}

function maskValue(value: string | null | undefined, visibleStart = 6, visibleEnd = 4): string {
  const raw = String(value || "");
  if (!raw) return "(missing)";
  if (raw.length <= visibleStart + visibleEnd) return "*".repeat(raw.length);
  return `${raw.slice(0, visibleStart)}...${raw.slice(-visibleEnd)}`;
}

function parseFiniteNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function consultationFeeOnServices(rows: unknown): number {
  if (!Array.isArray(rows)) return 0;
  let sum = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const text = ["category", "description", "label", "name", "serviceName", "itemName", "title"]
      .map((key) => String(rec[key] ?? ""))
      .join(" ")
      .toLowerCase();
    if (!/design\s*consultation/.test(text) && !(/consultation/.test(text) && /\bfee\b/.test(text))) continue;
    const n = parseFiniteNum(rec.price) ?? parseFiniteNum(rec.totalPrice) ?? parseFiniteNum(rec.amount) ?? 0;
    if (n > 0) sum += n;
  }
  return sum;
}

function asQuoteRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

const QUOTE_LINE_PRICE_KEYS = [
  "price",
  "unitPrice",
  "netPrice",
  "finalPrice",
  "discountedPrice",
  "totalPrice",
  "amount",
  "payableAmount",
  "grossPrice",
  "priceAfterDiscount",
  "discountedAmount",
  "netAmount",
  "totalAmount",
  "finalAmount",
  "baseAmount",
] as const;

function extractQuoteLinePrice(o: Record<string, unknown>): number | null {
  for (const key of QUOTE_LINE_PRICE_KEYS) {
    const n = parseFiniteNum(o[key]);
    if (n != null && n > 0) return n;
  }
  return parseFiniteNum(o.price);
}

/** Match Prolance Excel BOQ: show woodWorkPrice when higher than discounted `price`. */
function extractUnitDisplayPrice(o: Record<string, unknown>): number | null {
  const linePrice = extractQuoteLinePrice(o);
  const wood = parseFiniteNum(o.woodWorkPrice);
  const acc = parseFiniteNum(o.accessoriesPrice) ?? 0;
  const hw = parseFiniteNum(o.hardwarePrice) ?? 0;
  const listKeys = ["priceOld", "oldPrice", "listPrice", "basePrice", "unitPriceOld", "grossPrice", "amountOld"];
  let listHint: number | null = null;
  for (const key of listKeys) {
    const n = parseFiniteNum(o[key]);
    if (n != null && n > 0) listHint = listHint == null ? n : Math.max(listHint, n);
  }

  if (wood != null && wood > 0 && linePrice != null && linePrice > 0 && wood > linePrice) {
    return Math.max(wood, listHint ?? 0) || wood;
  }

  if (linePrice != null && linePrice > 0) return linePrice;
  if (listHint != null && listHint > 0) return listHint;
  if (wood != null && wood > 0) return wood + acc + hw;
  return null;
}

function quoteLineMergeKey(o: Record<string, unknown>, idx: number): string {
  const itemId = asString(o.itemID ?? o.itemId);
  if (itemId) return `item-${itemId}`;
  const label = asString(o.label) || "";
  const desc = asString(o.description) || "";
  const dim = asString(o.dimensions) || "";
  const category = asString(o.category) || "";
  if (label || desc || dim) return `${label}|${desc}|${dim}|${category}`;
  return `idx-${idx}`;
}

function mergeQuoteLineItemArrays(a: unknown[], b: unknown[]): Record<string, unknown>[] {
  const map = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  const add = (arr: unknown[]) => {
    arr.forEach((item, idx) => {
      const o = asQuoteRecord(item);
      const key = quoteLineMergeKey(o, idx);
      if (!map.has(key)) order.push(key);
      const prev = map.get(key) || {};
      const merged = { ...prev, ...o };
      const display = extractUnitDisplayPrice(merged);
      if (display != null) merged.price = display;
      map.set(key, merged);
    });
  };
  add(Array.isArray(a) ? a : []);
  add(Array.isArray(b) ? b : []);
  return order.map((k) => map.get(k)!).filter(Boolean);
}

function quoteOptionKey(o: Record<string, unknown>, idx: number): string {
  const id = o.optionID ?? o.optionId ?? o.roomID ?? o.roomId;
  return id != null ? String(id) : `idx-${idx}`;
}

function preferGrossPrice(...vals: unknown[]): unknown {
  let best: number | null = null;
  let fallback: unknown = undefined;
  for (const v of vals) {
    if (fallback === undefined && v != null) fallback = v;
    const n = parseFiniteNum(v);
    if (n != null && n > 0) best = best == null ? n : Math.max(best, n);
  }
  return best ?? fallback;
}

function mergeQuoteOptionRow(summary: Record<string, unknown>, detail: Record<string, unknown>): Record<string, unknown> {
  return {
    ...detail,
    ...summary,
    totalPrice: preferGrossPrice(summary.totalPrice, detail.totalPrice),
    totalPriceOld: preferGrossPrice(summary.totalPriceOld, detail.totalPriceOld),
    unitsPrice: preferGrossPrice(summary.unitsPrice, detail.unitsPrice),
    loftsPrice: preferGrossPrice(summary.loftsPrice, detail.loftsPrice),
    woodWorkPrice: preferGrossPrice(summary.woodWorkPrice, detail.woodWorkPrice),
    accessoriesPrice: preferGrossPrice(summary.accessoriesPrice, detail.accessoriesPrice),
    consHardwarePrice: preferGrossPrice(summary.consHardwarePrice, detail.consHardwarePrice),
    hardwarePrice: preferGrossPrice(summary.hardwarePrice, detail.hardwarePrice),
    additionalHWPrice: preferGrossPrice(
      summary.additionalHWPrice,
      detail.additionalHWPrice,
      summary.additionalHardwarePrice,
      detail.additionalHardwarePrice,
      summary.addHardwarePrice,
      detail.addHardwarePrice,
    ),
    addHardwarePrice: preferGrossPrice(summary.addHardwarePrice, detail.addHardwarePrice),
    additionalHardwarePrice: preferGrossPrice(summary.additionalHardwarePrice, detail.additionalHardwarePrice),
    servicesPrice: preferGrossPrice(summary.servicesPrice, detail.servicesPrice),
    appliancesPrice: preferGrossPrice(summary.appliancesPrice, detail.appliancesPrice),
    skirtingsPrice: preferGrossPrice(summary.skirtingsPrice, detail.skirtingsPrice),
    worktopsPrice: preferGrossPrice(summary.worktopsPrice, detail.worktopsPrice, summary.worktopPrice, detail.worktopPrice),
    units: mergeQuoteLineItemArrays(
      Array.isArray(summary.units) ? summary.units : [],
      Array.isArray(detail.units) ? detail.units : [],
    ),
    lofts: mergeQuoteLineItemArrays(
      Array.isArray(summary.lofts) ? summary.lofts : [],
      Array.isArray(detail.lofts) ? detail.lofts : [],
    ),
    services: mergeQuoteLineItemArrays(
      Array.isArray(summary.services) ? summary.services : [],
      Array.isArray(detail.services) ? detail.services : [],
    ),
    worktops: mergeQuoteLineItemArrays(
      Array.isArray(summary.worktops) ? summary.worktops : [],
      Array.isArray(detail.worktops) ? detail.worktops : [],
    ),
    hardwares: mergeQuoteLineItemArrays(
      Array.isArray(summary.hardwares) ? summary.hardwares : [],
      Array.isArray(detail.hardwares) ? detail.hardwares : [],
    ),
  };
}

function mergeQuoteOptionsData(summaryRows: unknown[], detailRows: unknown[]): Record<string, unknown>[] {
  const detailList = detailRows.map((r) => asQuoteRecord(r));
  const summaryList = summaryRows.map((r) => asQuoteRecord(r));
  if (summaryList.length === 0) return detailList;
  if (detailList.length === 0) return summaryList;

  const detailByKey = new Map<string, Record<string, unknown>>();
  detailList.forEach((o, idx) => detailByKey.set(quoteOptionKey(o, idx), o));
  const used = new Set<string>();
  const merged = summaryList.map((summary, idx) => {
    const key = quoteOptionKey(summary, idx);
    used.add(key);
    const detail = detailByKey.get(key);
    if (!detail) return summary;
    return mergeQuoteOptionRow(summary, detail);
  });
  detailList.forEach((detail, idx) => {
    const key = quoteOptionKey(detail, idx);
    if (!used.has(key)) merged.push(detail);
  });
  return merged;
}

const CATEGORY_PRICE_KEYS = [
  "servicesPrice",
  "worktopsPrice",
  "worktopPrice",
  "woodWorkPrice",
  "accessoriesPrice",
  "consHardwarePrice",
  "hardwarePrice",
  "additionalHWPrice",
  "additionalHardwarePrice",
  "addHardwarePrice",
  "appliancesPrice",
  "decorPrice",
  "unitsPrice",
  "loftsPrice",
  "skirtingsPrice",
] as const;

function overlayGrossOnRecord(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const k of CATEGORY_PRICE_KEYS) {
    const next = preferGrossPrice(target[k], source[k]);
    if (next != null) target[k] = next;
  }
}

function quoteRoomArrays(obj: Record<string, unknown> | null | undefined): unknown[] {
  if (!obj) return [];
  const out: unknown[] = [];
  for (const key of ["optionDetails", "quoteOptionsData", "roomWiseSummary"] as const) {
    const arr = obj[key];
    if (Array.isArray(arr) && arr.length) out.push(...arr);
  }
  return out;
}

function overlayGrossOnRoomArrays(liveRooms: unknown[], snapRooms: unknown[]): Record<string, unknown>[] {
  const live = liveRooms.map((r) => asQuoteRecord(r));
  const snap = snapRooms.map((r) => asQuoteRecord(r));
  if (!snap.length) return live;
  if (!live.length) return snap;

  const snapByKey = new Map<string, Record<string, unknown>>();
  snap.forEach((row, idx) => {
    const key = quoteOptionKey(row, idx);
    const prev = snapByKey.get(key);
    if (!prev) {
      snapByKey.set(key, row);
      return;
    }
    const merged = { ...prev };
    overlayGrossOnRecord(merged, row);
    snapByKey.set(key, merged);
  });
  const used = new Set<string>();
  const out: Record<string, unknown>[] = live.map((row, idx) => {
    const key = quoteOptionKey(row, idx);
    used.add(key);
    const snapRow = snapByKey.get(key);
    if (!snapRow) return row;
    const merged = { ...row };
    overlayGrossOnRecord(merged, snapRow);
    if (snapRow.worktopsPrice != null || snapRow.worktopPrice != null) {
      merged.worktopsPrice = preferGrossPrice(merged.worktopsPrice, snapRow.worktopsPrice, snapRow.worktopPrice);
    }
    return merged;
  });
  snap.forEach((row, idx) => {
    const key = quoteOptionKey(row, idx);
    if (!used.has(key)) out.push(row);
  });
  return out;
}

const HUB_DISCOUNT_META_KEYS = [
  "hubFlatDiscountPct",
  "hubFlatDiscountAmount",
  "hubCategoryDiscountPct",
  "hubCategoryDiscountAmount",
  "hubAdditionalDiscountAmount",
] as const;

function parseSnapshotJson(raw: unknown): Record<string, unknown> | null {
  if (raw == null) return null;
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(raw)) {
    const s = raw.toString("utf8").trim();
    if (!s) return null;
    try {
      const parsed = JSON.parse(s) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    const s = raw.trim();
    if (!s || s === "[object Object]") return null;
    try {
      const parsed = JSON.parse(s) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return null;
}

function extractHubDiscountMeta(payload: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!payload || typeof payload !== "object") return {};
  const meta: Record<string, unknown> = {};
  const visit = (node: unknown, depth: number) => {
    if (node == null || depth > 4) return;
    const rec = Array.isArray(node)
      ? node[0] && typeof node[0] === "object"
        ? (node[0] as Record<string, unknown>)
        : null
      : typeof node === "object"
        ? (node as Record<string, unknown>)
        : null;
    if (!rec) return;
    for (const k of HUB_DISCOUNT_META_KEYS) {
      if (meta[k] == null && rec[k] != null) meta[k] = rec[k];
    }
    visit(rec.data, depth + 1);
    visit(rec.Data, depth + 1);
  };
  visit(payload, 0);
  return meta;
}

function payloadHasHubDiscount(meta: Record<string, unknown>): boolean {
  const amt = parseFiniteNum(meta.hubCategoryDiscountAmount);
  const add = parseFiniteNum(meta.hubAdditionalDiscountAmount) ?? 0;
  if (amt != null && amt > 0) return true;
  if (add > 0) return true;
  let pct: unknown = meta.hubCategoryDiscountPct;
  if (typeof pct === "string" && pct.trim()) {
    try {
      pct = JSON.parse(pct) as unknown;
    } catch {
      pct = null;
    }
  }
  if (pct && typeof pct === "object" && !Array.isArray(pct)) {
    for (const v of Object.values(pct as Record<string, unknown>)) {
      const n = parseFiniteNum(v);
      if (n != null && n > 0) return true;
    }
  }
  const flat = parseFiniteNum(meta.hubFlatDiscountAmount);
  return flat != null && flat > 0;
}

function quoteSnapshotHasLineItems(
  payload: Record<string, unknown> | null | undefined,
): payload is Record<string, unknown> {
  if (!payload) return false;
  const hosts: Record<string, unknown>[] = [payload];
  const data = payload.data ?? payload.Data;
  if (data && typeof data === "object") {
    if (Array.isArray(data) && data[0] && typeof data[0] === "object") {
      hosts.push(data[0] as Record<string, unknown>);
    } else if (!Array.isArray(data)) {
      hosts.push(data as Record<string, unknown>);
    }
  }
  for (const host of hosts) {
    for (const key of ["quoteOptionsData", "optionDetails", "roomWiseSummary"] as const) {
      const v = host[key];
      if (Array.isArray(v) && v.length > 0) return true;
    }
  }
  return false;
}

export function applyHubDiscountMetaToPayload(
  snapshotPayload: Record<string, unknown>,
  discountMeta: Record<string, unknown>,
): Record<string, unknown> {
  const nextPayload: Record<string, unknown> = {
    ...snapshotPayload,
    ...discountMeta,
  };
  const data = snapshotPayload.data ?? snapshotPayload.Data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    nextPayload.data = {
      ...(data as Record<string, unknown>),
      ...discountMeta,
    };
  } else if (Array.isArray(data) && data[0] && typeof data[0] === "object") {
    nextPayload.data = [
      {
        ...(data[0] as Record<string, unknown>),
        ...discountMeta,
      },
      ...data.slice(1),
    ];
  }
  return nextPayload;
}

function pickPctIfPresent(text: string, label: string): number | null {
  const m = text.match(new RegExp(`${label}:\\s*[\\d.]+%\\s*->\\s*([\\d.]+)%`, "i"));
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function pickAmountIfPresent(text: string, label: string): number | null {
  const m = text.match(new RegExp(`${label}:[^;]*->\\s*₹\\s*([\\d,]+)`, "i"));
  if (!m) return null;
  const n = Number(String(m[1]).replace(/,/g, ""));
  return Number.isFinite(n) ? Math.round(n) : null;
}

function accumulateHubMetaFromVersionRows(
  rows: { discount_snapshot?: unknown; updated_values?: unknown; changeSummary?: unknown }[],
): Record<string, unknown> {
  const pct: Record<string, number> = {
    woodwork: 0,
    accessories: 0,
    constructionHw: 0,
    additionalHardware: 0,
    services: 0,
  };
  let amount = 0;
  let additional = 0;
  let any = false;
  for (const ver of rows) {
    const ds = parseSnapshotJson(ver.discount_snapshot) || parseSnapshotJson(ver.updated_values);
    if (ds) {
      const nested = ds.hubCategoryDiscountPct;
      const src =
        nested && typeof nested === "object" && !Array.isArray(nested)
          ? (nested as Record<string, unknown>)
          : ds;
      for (const key of ["woodwork", "accessories", "constructionHw", "additionalHardware", "services"] as const) {
        if (src[key] == null) continue;
        const n = parseFiniteNum(src[key]);
        if (n != null) pct[key] = n;
      }
      const nextAmt = parseFiniteNum(ds.hubCategoryDiscountAmount) ?? parseFiniteNum(ds.amount);
      if (nextAmt != null) amount = Math.round(nextAmt);
      const nextAdd = parseFiniteNum(ds.hubAdditionalDiscountAmount) ?? parseFiniteNum(ds.additionalDiscount);
      if (nextAdd != null) additional = Math.round(nextAdd);
      any = true;
    }
    const summary = String(ver.changeSummary ?? "").trim();
    if (!summary || /^no changes$/i.test(summary)) continue;
    const woodwork = pickPctIfPresent(summary, "Woodwork");
    const accessories = pickPctIfPresent(summary, "Accessories");
    const constructionHw = pickPctIfPresent(summary, "Construction Hardware");
    const services = pickPctIfPresent(summary, "Services");
    const additionalHardware = pickPctIfPresent(summary, "Additional Hardware");
    const nextAmount = pickAmountIfPresent(summary, "Category discount amount");
    const nextAdditional = pickAmountIfPresent(summary, "Additional discount");
    if (woodwork != null) pct.woodwork = woodwork;
    if (accessories != null) pct.accessories = accessories;
    if (constructionHw != null) pct.constructionHw = constructionHw;
    if (services != null) pct.services = services;
    if (additionalHardware != null) pct.additionalHardware = additionalHardware;
    if (nextAmount != null) amount = nextAmount;
    if (nextAdditional != null) additional = nextAdditional;
    any = true;
  }
  if (!any) return {};
  const meta: Record<string, unknown> = {
    hubCategoryDiscountPct: pct,
    hubCategoryDiscountAmount: amount,
    hubAdditionalDiscountAmount: additional,
    hubFlatDiscountPct: 0,
    hubFlatDiscountAmount: 0,
  };
  return payloadHasHubDiscount(meta) ? meta : {};
}

export function parseCrmVisibleVersionNumbers(raw: unknown): number[] {
  if (raw == null) return [];
  let parsed: unknown = raw;
  if (Buffer.isBuffer(raw)) parsed = raw.toString("utf8");
  if (typeof parsed === "string") {
    const t = parsed.trim();
    if (!t) return [];
    try {
      parsed = JSON.parse(t);
    } catch {
      const n = Number(t);
      return Number.isFinite(n) && n > 0 ? [Math.trunc(n)] : [];
    }
  }
  if (typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0) {
    return [Math.trunc(parsed)];
  }
  if (!Array.isArray(parsed)) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const item of parsed) {
    const n = Number(item);
    if (!Number.isFinite(n) || n < 1) continue;
    const v = Math.trunc(n);
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out.sort((a, b) => a - b);
}

export function mergeCrmVisibleVersionNumbers(
  existing: unknown,
  ...add: Array<number | null | undefined>
): string {
  const set = new Set(parseCrmVisibleVersionNumbers(existing));
  for (const n of add) {
    if (n == null) continue;
    const v = Number(n);
    if (Number.isFinite(v) && v > 0) set.add(Math.trunc(v));
  }
  return JSON.stringify([...set].sort((a, b) => a - b));
}

export function filterQuoteVersionsForCrm<
  T extends { versionNumber?: unknown; quoteId?: unknown; sourceModule?: unknown },
>(
  versions: T[],
  opts: { quoteId?: number | null; latest?: number | null; visible?: number[] },
): T[] {
  const allowed = new Set((opts.visible ?? []).filter((n) => Number.isFinite(n) && n > 0));
  if (allowed.size === 0 && opts.latest != null && opts.latest > 0) allowed.add(opts.latest);
  if (allowed.size > 0) {
    const matched = versions.filter((v) => allowed.has(Number(v.versionNumber)));
    if (matched.length > 0) return matched;
  }
  const qid = opts.quoteId != null && opts.quoteId > 0 ? opts.quoteId : null;
  return versions.filter((v) => {
    if (qid != null && Number(v.quoteId) !== qid) return false;
    const src = String(v.sourceModule || "").toLowerCase();
    return src === "crm" || Number(v.versionNumber) === Number(opts.latest);
  });
}

function sliceVersionRowsThroughShared<T extends { versionNumber?: unknown }>(
  rows: T[],
  sharedVersion: number | null,
): T[] {
  if (sharedVersion == null || !Number.isFinite(sharedVersion) || sharedVersion < 1) return rows;
  let last = -1;
  rows.forEach((row, i) => {
    const n = Number(row.versionNumber);
    if (Number.isFinite(n) && n === sharedVersion) last = i;
  });
  if (last < 0 && sharedVersion <= rows.length) last = sharedVersion - 1;
  if (last < 0) return rows;
  return rows.slice(0, last + 1);
}

function hubDiscountMetaIsExplicit(meta: Record<string, unknown> | null | undefined): boolean {
  if (!meta || typeof meta !== "object") return false;
  return HUB_DISCOUNT_META_KEYS.some((k) => meta[k] != null);
}

async function hubMetaForQuoteVersionNumber(
  pool: Pool,
  quoteId: number,
  leadId: number | null,
  versionNumber: number,
): Promise<Record<string, unknown> | null> {
  if (!Number.isFinite(versionNumber) || versionNumber < 1) return null;
  try {
    const [rows] = await pool.query(
      `SELECT discount_snapshot, updated_values
       FROM lead_prolance_quote_versions
       WHERE quote_id = ? AND version_number = ?
       ORDER BY id DESC
       LIMIT 1`,
      [quoteId, versionNumber],
    );
    let row = (rows as { discount_snapshot?: unknown; updated_values?: unknown }[])[0];
    if (!row && leadId != null && Number.isFinite(leadId) && leadId > 0) {
      const [leadRows] = await pool.query(
        `SELECT discount_snapshot, updated_values
         FROM lead_prolance_quote_versions
         WHERE lead_id = ? AND version_number = ?
         ORDER BY id DESC
         LIMIT 1`,
        [leadId, versionNumber],
      );
      row = (leadRows as { discount_snapshot?: unknown; updated_values?: unknown }[])[0];
    }
    if (!row) return null;
    const ds = parseSnapshotJson(row.discount_snapshot) || parseSnapshotJson(row.updated_values);
    if (!ds || typeof ds !== "object" || Array.isArray(ds)) return null;
    return metaFromDiscountRow(ds as Record<string, unknown>);
  } catch {
    return null;
  }
}

export async function resolveQuoteViewVersion(
  pool: Pool,
  quoteId: number,
  query: {
    audience?: unknown;
    internal?: unknown;
    version?: unknown;
    leadId?: unknown;
  },
): Promise<number | undefined> {
  const audience = String(query.audience || "").trim().toLowerCase();
  const crmView = audience === "crm";
  const internalView = String(query.internal || "").trim() === "1" || audience === "internal";
  const viewVersionRaw = Number(query.version);
  const hasLeadContext = String(query.leadId || "").trim() !== "";
  if (internalView && !crmView && Number.isFinite(viewVersionRaw) && viewVersionRaw > 0) {
    return Math.trunc(viewVersionRaw);
  }
  if (crmView || (internalView && hasLeadContext)) {
    return resolveEffectiveCrmQuoteVersion(
      pool,
      quoteId,
      Number.isFinite(viewVersionRaw) && viewVersionRaw > 0 ? Math.trunc(viewVersionRaw) : undefined,
    );
  }
  return undefined;
}

function metaFromDiscountRow(ds: Record<string, unknown>): Record<string, unknown> {
  const nested = ds.hubCategoryDiscountPct;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    return {
      hubCategoryDiscountPct: nested,
      hubCategoryDiscountAmount:
        Math.round(parseFiniteNum(ds.hubCategoryDiscountAmount) ?? parseFiniteNum(ds.amount) ?? 0),
      hubAdditionalDiscountAmount:
        Math.round(parseFiniteNum(ds.hubAdditionalDiscountAmount) ?? parseFiniteNum(ds.additionalDiscount) ?? 0),
      hubFlatDiscountPct: 0,
      hubFlatDiscountAmount: 0,
    };
  }
  return {
    hubCategoryDiscountPct: {
      woodwork: parseFiniteNum(ds.woodwork) ?? 0,
      accessories: parseFiniteNum(ds.accessories) ?? 0,
      constructionHw: parseFiniteNum(ds.constructionHw) ?? 0,
      additionalHardware: parseFiniteNum(ds.additionalHardware) ?? 0,
      services: parseFiniteNum(ds.services) ?? 0,
    },
    hubCategoryDiscountAmount: Math.round(parseFiniteNum(ds.amount) ?? 0),
    hubAdditionalDiscountAmount: Math.round(parseFiniteNum(ds.additionalDiscount) ?? 0),
    hubFlatDiscountPct: 0,
    hubFlatDiscountAmount: 0,
  };
}

export async function latestQuoteDiscountVersionNumber(
  pool: Pool,
  quoteId: number,
): Promise<number | undefined> {
  if (!Number.isFinite(quoteId) || quoteId < 1) return undefined;
  try {
    const [rows] = await pool.query(
      `SELECT MAX(version_number) AS maxVer FROM lead_prolance_quote_versions WHERE quote_id = ?`,
      [quoteId],
    );
    const v = Number((rows as { maxVer?: unknown }[])[0]?.maxVer);
    return Number.isFinite(v) && v > 0 ? Math.trunc(v) : undefined;
  } catch {
    return undefined;
  }
}

export async function loadCustomerSharedVersionForQuote(
  pool: Pool,
  quoteId: number,
): Promise<number | undefined> {
  try {
    const [rows] = await pool.query(
      `SELECT customer_shared_version_number AS v FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1`,
      [quoteId],
    );
    const v = Number((rows as { v?: unknown }[])[0]?.v);
    return Number.isFinite(v) && v > 0 ? Math.trunc(v) : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveEffectiveCrmQuoteVersion(
  pool: Pool,
  quoteId: number,
  requested?: number,
): Promise<number | undefined> {
  const [shareRows] = await pool.query(
    `SELECT crm_shared_version_number AS crmV, crm_visible_version_numbers AS visible,
            customer_shared_version_number AS customerV
     FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1`,
    [quoteId],
  );
  const share = (shareRows as {
    crmV?: unknown;
    visible?: unknown;
    customerV?: unknown;
  }[])[0];
  let crmV = share?.crmV != null && Number(share.crmV) > 0 ? Math.trunc(Number(share.crmV)) : 0;
  const customerV =
    share?.customerV != null && Number(share.customerV) > 0 ? Math.trunc(Number(share.customerV)) : 0;
  let visible = parseCrmVisibleVersionNumbers(share?.visible);
  if (visible.length === 0 && crmV > 0) visible = [crmV];

  if (Number.isFinite(requested) && requested != null && requested > 0) {
    const req = Math.trunc(requested);
    if (visible.includes(req)) return req;
    const newest = await latestQuoteDiscountVersionNumber(pool, quoteId);
    if (newest != null && req === newest) return req;
    if (customerV > 0 && req === customerV) return req;
  }

  const newestDiscount = (await latestQuoteDiscountVersionNumber(pool, quoteId)) ?? 0;
  const effective = Math.max(crmV, customerV, newestDiscount);
  return effective > 0 ? effective : crmV > 0 ? crmV : customerV > 0 ? customerV : undefined;
}

export async function loadHubDiscountMetaForQuote(
  pool: Pool,
  quoteId: number,
  opts?: { applySharedVersion?: boolean; forceSharedVersion?: number },
): Promise<Record<string, unknown>> {
  const applyShared = opts?.applySharedVersion !== false;
  let sharedVersion: number | null =
    opts?.forceSharedVersion != null && Number.isFinite(opts.forceSharedVersion) && opts.forceSharedVersion > 0
      ? opts.forceSharedVersion
      : null;
  try {
    const [snapRows] = await pool.query(
      `SELECT payload_json, lead_id AS leadId,
              customer_shared_version_number AS customerSharedVersion,
              crm_shared_version_number AS crmSharedVersion
       FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1`,
      [quoteId],
    );
    const snap = (snapRows as {
      payload_json?: unknown;
      leadId?: unknown;
      customerSharedVersion?: unknown;
      crmSharedVersion?: unknown;
    }[])[0];
    const customerShared =
      snap?.customerSharedVersion != null && Number.isFinite(Number(snap.customerSharedVersion))
        ? Number(snap.customerSharedVersion)
        : null;
    const crmShared =
      snap?.crmSharedVersion != null && Number.isFinite(Number(snap.crmSharedVersion))
        ? Number(snap.crmSharedVersion)
        : null;
    if (sharedVersion == null) {
      sharedVersion =
        applyShared && customerShared != null && customerShared > 0 ? customerShared : null;
    }
    const parsed = parseSnapshotJson(snap?.payload_json);
    const leadId = snap?.leadId != null ? Number(snap.leadId) : null;
    const forcedVersion =
      opts?.forceSharedVersion != null &&
      Number.isFinite(opts.forceSharedVersion) &&
      opts.forceSharedVersion > 0
        ? opts.forceSharedVersion
        : null;
    if (forcedVersion != null) {
      const exact = await hubMetaForQuoteVersionNumber(pool, quoteId, leadId, forcedVersion);
      if (exact != null) return exact;
      const pinnedToCurrent =
        (crmShared != null && crmShared > 0 && forcedVersion === crmShared) ||
        (customerShared != null && customerShared > 0 && forcedVersion === customerShared);
      if (pinnedToCurrent && parsed) {
        const meta = extractHubDiscountMeta(parsed);
        if (hubDiscountMetaIsExplicit(meta)) return meta;
      }
    }
    if (parsed && sharedVersion == null) {
      const meta = extractHubDiscountMeta(parsed);
      if (payloadHasHubDiscount(meta)) return meta;
      // Snapshot already stores hub discount keys at 0 after a clear — do not
      // resurrect an older discount from version history.
      if (HUB_DISCOUNT_META_KEYS.some((k) => meta[k] != null)) return {};
    }
    const [verRows] = await pool.query(
      `SELECT discount_snapshot, updated_values, change_summary AS changeSummary,
              version_number AS versionNumber
       FROM lead_prolance_quote_versions
       WHERE quote_id = ?
       ORDER BY id ASC
       LIMIT 80`,
      [quoteId],
    );
    const fromQuote = accumulateHubMetaFromVersionRows(
      sliceVersionRowsThroughShared(
        verRows as {
          discount_snapshot?: unknown;
          updated_values?: unknown;
          changeSummary?: unknown;
          versionNumber?: unknown;
        }[],
        sharedVersion,
      ),
    );
    if (payloadHasHubDiscount(fromQuote)) return fromQuote;
    if (leadId != null && Number.isFinite(leadId) && leadId > 0) {
      const [leadVers] = await pool.query(
        `SELECT discount_snapshot, updated_values, change_summary AS changeSummary,
                version_number AS versionNumber
         FROM lead_prolance_quote_versions
         WHERE lead_id = ?${sharedVersion != null ? "" : " AND quote_id = ?"}
         ORDER BY id ASC
         LIMIT 80`,
        sharedVersion != null ? [leadId] : [leadId, quoteId],
      );
      const fromLeadQuote = accumulateHubMetaFromVersionRows(
        sliceVersionRowsThroughShared(
          leadVers as {
            discount_snapshot?: unknown;
            updated_values?: unknown;
            changeSummary?: unknown;
            versionNumber?: unknown;
          }[],
          sharedVersion,
        ),
      );
      if (payloadHasHubDiscount(fromLeadQuote)) return fromLeadQuote;
    }
  } catch {
    /* fall through */
  }
  try {
    const [verRows] = await pool.query(
      `SELECT discount_snapshot, updated_values, change_summary AS changeSummary,
              version_number AS versionNumber
       FROM lead_prolance_quote_versions
       WHERE quote_id = ?
       ORDER BY id ASC
       LIMIT 80`,
      [quoteId],
    );
    return accumulateHubMetaFromVersionRows(
      sliceVersionRowsThroughShared(
        verRows as {
          discount_snapshot?: unknown;
          updated_values?: unknown;
          changeSummary?: unknown;
          versionNumber?: unknown;
        }[],
        sharedVersion,
      ),
    );
  } catch {
    /* ignore */
  }
  return {};
}

function applyHubDiscountOverlay(
  live: Record<string, unknown>,
  snapshot: Record<string, unknown>,
): Record<string, unknown> {
  const overlay: Record<string, unknown> = {};
  const keys = HUB_DISCOUNT_META_KEYS;
  for (const k of keys) {
    if (snapshot[k] != null) overlay[k] = snapshot[k];
  }
  const snapData = snapshot.data ?? snapshot.Data;
  const snapRow =
    snapData && typeof snapData === "object" && !Array.isArray(snapData)
      ? (snapData as Record<string, unknown>)
      : Array.isArray(snapData) && snapData[0] && typeof snapData[0] === "object"
        ? (snapData[0] as Record<string, unknown>)
        : null;
  if (snapRow) {
    for (const k of keys) {
      if (overlay[k] == null && snapRow[k] != null) overlay[k] = snapRow[k];
    }
  }

  const out: Record<string, unknown> = { ...live, ...overlay };
  overlayGrossOnRecord(out, snapshot);
  if (snapRow) overlayGrossOnRecord(out, snapRow);

  const data = out.data ?? out.Data;
  const snapRooms = [
    ...quoteRoomArrays(snapRow ?? undefined),
    ...quoteRoomArrays(snapshot),
  ];
  const applyRooms = (host: Record<string, unknown>) => {
    if (Array.isArray(host.optionDetails)) {
      host.optionDetails = overlayGrossOnRoomArrays(host.optionDetails, snapRooms);
    }
    if (Array.isArray(host.quoteOptionsData)) {
      host.quoteOptionsData = overlayGrossOnRoomArrays(host.quoteOptionsData, snapRooms);
    }
    if (Array.isArray(host.roomWiseSummary)) {
      host.roomWiseSummary = overlayGrossOnRoomArrays(host.roomWiseSummary, snapRooms);
    }
  };

  if (data && typeof data === "object" && !Array.isArray(data)) {
    const dataObj = { ...(data as Record<string, unknown>), ...overlay };
    overlayGrossOnRecord(dataObj, snapshot);
    if (snapRow) overlayGrossOnRecord(dataObj, snapRow);
    applyRooms(dataObj);
    out.data = dataObj;
  } else if (Array.isArray(data) && data[0] && typeof data[0] === "object") {
    const row0 = { ...(data[0] as Record<string, unknown>), ...overlay };
    overlayGrossOnRecord(row0, snapshot);
    if (snapRow) overlayGrossOnRecord(row0, snapRow);
    applyRooms(row0);
    out.data = [row0, ...data.slice(1)];
  } else {
    applyRooms(out);
  }
  applyRooms(out);
  const hubMeta = extractHubDiscountMeta(snapshot);
  if (payloadHasHubDiscount(hubMeta)) {
    return applyHubDiscountMetaToPayload(out, hubMeta);
  }
  return out;
}

function mergeFullDetailsWithSummaryQuote(
  fullRoot: Record<string, unknown>,
  fullData: Record<string, unknown>,
  matched: Record<string, unknown>,
): Record<string, unknown> {
  const summaryOptionsData = Array.isArray(matched.quoteOptionsData) ? matched.quoteOptionsData : [];
  const fullOptionsData = Array.isArray(fullData.quoteOptionsData)
    ? fullData.quoteOptionsData
    : Array.isArray(fullData.optionDetails)
      ? fullData.optionDetails
      : [];
  const mergedOptionsData = mergeQuoteOptionsData(summaryOptionsData, fullOptionsData);

  return {
    ...fullRoot,
    data: {
      ...fullData,
      totalPrice: matched.totalPrice ?? fullData.totalPrice,
      finalTotalPrice: matched.finalTotalPrice ?? fullData.finalTotalPrice,
      discount: matched.discount ?? fullData.discount,
      quoteNum: matched.quoteNum ?? fullData.quoteNum,
      servicesPrice: preferGrossPrice(matched.servicesPrice, fullData.servicesPrice),
      worktopsPrice: preferGrossPrice(matched.worktopsPrice, fullData.worktopsPrice, matched.worktopPrice, fullData.worktopPrice),
      quoteOptionsData:
        mergedOptionsData.length > 0
          ? mergedOptionsData
          : summaryOptionsData.length > 0
            ? summaryOptionsData
            : fullData.quoteOptionsData ?? fullData.optionDetails,
      optionDetails: mergedOptionsData.length > 0 ? mergedOptionsData : fullData.optionDetails,
    },
  };
}


function normalizeQuotePricingRow(data: unknown): Record<string, unknown> | null {
  if (!data || typeof data !== "object") return null;
  let v: unknown = data;
  if (Array.isArray(v)) {
    const flat = v.flatMap((x) => (Array.isArray(x) ? x : [x]));
    const objects = flat.filter((x) => x != null && typeof x === "object" && !Array.isArray(x)) as Record<
      string,
      unknown
    >[];
    const chosen = objects.length >= 2 ? pickPreferredQuoteObjectFromList(flat) : objects[0] ?? null;
    if (chosen == null) return null;
    v = chosen;
  }
  if (typeof v !== "object" || v === null) return null;
  const root = v as Record<string, unknown>;
  const inner = root.data ?? root.Data;
  if (inner != null && typeof inner === "object") {
    if (Array.isArray(inner)) {
      const flat = inner.flatMap((x) => (Array.isArray(x) ? x : [x]));
      const objects = flat.filter((x) => x != null && typeof x === "object" && !Array.isArray(x)) as Record<
        string,
        unknown
      >[];
      const row = objects.length >= 2 ? pickPreferredQuoteObjectFromList(flat) : objects[0] ?? null;
      if (row && typeof row === "object") return row;
      return root;
    }
    return inner as Record<string, unknown>;
  }
  return root;
}

function readHubCategoryPct(
  row: Record<string, unknown>,
  root: Record<string, unknown> | null,
  key: string,
): number | null {
  for (const src of [row, root]) {
    if (!src) continue;
    let raw: unknown = src.hubCategoryDiscountPct;
    if (typeof raw === "string" && raw.trim()) {
      try {
        raw = JSON.parse(raw) as unknown;
      } catch {
        raw = null;
      }
    }
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const n = parseFiniteNum((raw as Record<string, unknown>)[key]);
      if (n != null) return n;
    }
  }
  return null;
}

function firstQuoteOptionRows(
  row: Record<string, unknown>,
  root: Record<string, unknown> | null,
): Record<string, unknown>[] {
  for (const src of [row, root]) {
    if (!src) continue;
    for (const key of ["quoteOptionsData", "optionDetails", "roomWiseSummary"] as const) {
      const list = src[key];
      if (!Array.isArray(list) || list.length === 0) continue;
      return list.filter((item) => item && typeof item === "object") as Record<string, unknown>[];
    }
  }
  return [];
}

function optionLineTotal(option: Record<string, unknown>): number | null {
  const direct = parseFiniteNum(option.totalPrice) ?? parseFiniteNum(option.totalPriceOld);
  if (direct != null && direct > 0) {
    return Math.max(0, direct - consultationFeeOnServices(option.services));
  }
  const rooms = Array.isArray(option.rooms) ? option.rooms : [];
  let nested = 0;
  let found = false;
  for (const room of rooms) {
    if (!room || typeof room !== "object") continue;
    const r = room as Record<string, unknown>;
    const n = parseFiniteNum(r.totalPrice) ?? parseFiniteNum(r.totalPriceOld);
    if (n != null) {
      nested += n;
      found = true;
    }
  }
  if (found && nested > 0) return nested;
  return direct;
}

/** Category % on this quote's prices, plus additional. Matches the quotation page. */
function hubPayableDiscountForQuote(
  row: Record<string, unknown>,
  root: Record<string, unknown> | null,
  options: Record<string, unknown>[],
): number {
  const pick = (key: string): number => {
    const n = parseFiniteNum(row[key]) ?? (root ? parseFiniteNum(root[key]) : null);
    return n != null && n > 0 ? n : 0;
  };
  const additional = pick("hubAdditionalDiscountAmount");
  const storedCategory = pick("hubCategoryDiscountAmount");
  const categories: { hubKey: string; prolanceKeys: string[]; price: (o: Record<string, unknown>) => number }[] = [
    {
      hubKey: "woodwork",
      prolanceKeys: ["woodWorkDiscount"],
      price: (o) =>
        parseFiniteNum(o.woodWorkPrice) ??
        (parseFiniteNum(o.unitsPrice) ?? 0) + (parseFiniteNum(o.loftsPrice) ?? 0),
    },
    {
      hubKey: "accessories",
      prolanceKeys: ["accessoriesDiscount"],
      price: (o) => parseFiniteNum(o.accessoriesPrice) ?? 0,
    },
    {
      hubKey: "services",
      prolanceKeys: ["servicesDiscount"],
      price: (o) => Math.max(0, (parseFiniteNum(o.servicesPrice) ?? 0) - consultationFeeOnServices(o.services)),
    },
  ];
  let computed = 0;
  let anyPct = false;
  let allPriced = true;
  for (const cat of categories) {
    const hubPct = readHubCategoryPct(row, root, cat.hubKey);
    let pct = hubPct;
    if (pct == null) {
      for (const key of cat.prolanceKeys) {
        const n = parseFiniteNum(row[key]) ?? (root ? parseFiniteNum(root[key]) : null);
        if (n != null) {
          pct = n;
          break;
        }
      }
    }
    if (pct == null || pct <= 0) continue;
    anyPct = true;
    const price = options.reduce((sum, option) => sum + Math.max(0, cat.price(option)), 0);
    if (!(price > 0)) {
      allPriced = false;
      continue;
    }
    computed += Math.round((price * pct) / 100);
  }
  if (anyPct && allPriced) return computed + additional;
  return Math.max(storedCategory + additional, computed + additional);
}

/** Aligns with quote UI total extraction (room prices minus hub discount). */
export function extractTotalPayableAmount(data: unknown): number | null {
  const row = normalizeQuotePricingRow(data);
  if (!row) return null;
  const root = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  const pick = (...keys: string[]): number | null => {
    for (const k of keys) {
      const n = parseFiniteNum(row[k]) ?? (root ? parseFiniteNum(root[k]) : null);
      if (n != null) return n;
    }
    return null;
  };
  const pickedPayable = pick("totalPayableAmount", "finalTotalPrice", "finalPrice");
  const discount = pick("discount", "discountAmount") ?? 0;
  const options = firstQuoteOptionRows(row, root);
  const hubDisc = hubPayableDiscountForQuote(row, root, options);
  let sumRoomTotals = 0;
  for (const option of options) {
    const n = optionLineTotal(option);
    if (n != null && n > 0) sumRoomTotals += n;
  }
  if (sumRoomTotals > 0) {
    const tolerance = Math.max(500, sumRoomTotals * 0.02);
    const fees = pick("designAndManagementFees") ?? 0;
    const grossFromRooms = sumRoomTotals + fees;
    if (hubDisc > 0) {
      if (pickedPayable != null && pickedPayable > 0) {
        const looksNet =
          Math.abs(pickedPayable - (grossFromRooms - hubDisc)) <= Math.max(500, hubDisc * 0.08);
        const looksGross =
          Math.abs(pickedPayable - grossFromRooms) <= Math.max(500, grossFromRooms * 0.02);
        return looksNet && !looksGross ? pickedPayable : Math.max(0, pickedPayable - hubDisc);
      }
      return Math.max(0, grossFromRooms - hubDisc);
    }
    const apiPlausible =
      pickedPayable != null &&
      pickedPayable >= sumRoomTotals - discount - tolerance &&
      (Math.abs(pickedPayable - sumRoomTotals) <= tolerance || pickedPayable >= sumRoomTotals - discount);
    if (apiPlausible) return pickedPayable;
    return Math.max(0, sumRoomTotals + fees - discount);
  }
  const fallback =
    pickedPayable ?? pick("interiorProjectAmount", "projectAmount", "subTotal", "totalPrice");
  if (fallback == null) return null;
  return hubDisc > 0 ? Math.max(0, fallback - hubDisc) : fallback;
}

type ProlanceServerSession = { token: string; originSessionId: string; apiKey: string };

async function createProlanceServerSession(): Promise<ProlanceServerSession | { error: string; status: number }> {
  const apiKey = envTrim("PROLANCE_API_KEY");
  if (!apiKey) return { error: "Origin API key is not configured", status: 500 };

  const username = asString(envTrim("PROLANCE_USERNAME"));
  const password = asString(envTrim("PROLANCE_PASSWORD"));
  if (!username || !password) return { error: "Prolance API credentials are not configured", status: 500 };

  const tokenResp = await proxiedFetch({
    method: "POST",
    path: "/token",
    asForm: true,
    body: { grant_type: "password", username, password },
  });
  if (tokenResp.status < 200 || tokenResp.status >= 300 || !tokenResp.data || typeof tokenResp.data !== "object") {
    const detail = prolanceUpstreamErrorMessage(tokenResp.data);
    return {
      error: detail
        ? `Failed to generate Prolance token: ${detail}`
        : `Failed to generate Prolance token (HTTP ${tokenResp.status || 500})`,
      status: tokenResp.status || 500,
    };
  }
  const tokenObj = tokenResp.data as Record<string, unknown>;
  const token =
    asString(tokenObj.access_token) || asString(tokenObj.accessToken) || asString(tokenObj.token);
  if (!token) {
    const detail = prolanceUpstreamErrorMessage(tokenResp.data);
    return {
      error: detail ? `Failed to generate Prolance token: ${detail}` : "Failed to generate Prolance token (no access_token in response)",
      status: 500,
    };
  }

  const loginID = asString(envTrim("PROLANCE_PARTNER_LOGIN_ID"));
  const partnerPassword = asString(envTrim("PROLANCE_PARTNER_PASSWORD"));
  if (!loginID || !partnerPassword) {
    return { error: "Partner login credentials are not configured", status: 500 };
  }

  const partnerResp = await proxiedFetch({
    method: "POST",
    path: "/Origin/Partners/LoginAPI",
    token,
    includeOriginApiHeaders: true,
    apiKey,
    body: { LoginID: loginID, Password: partnerPassword, LoginFrom: 1 },
  });
  if (partnerResp.status < 200 || partnerResp.status >= 300 || !partnerResp.data || typeof partnerResp.data !== "object") {
    return { error: "Prolance partner login failed", status: partnerResp.status || 500 };
  }
  const partnerRoot = partnerResp.data as Record<string, unknown>;
  const partnerData =
    Array.isArray(partnerRoot.data) && partnerRoot.data[0] && typeof partnerRoot.data[0] === "object"
      ? (partnerRoot.data[0] as Record<string, unknown>)
      : {};
  const originSessionId =
    asString(partnerData.sessionID) ||
    asString(partnerData.sessionId) ||
    asString(partnerData.originSessionID) ||
    asString(partnerData.originSessionId);
  if (!originSessionId) return { error: "Failed to get OriginSessionID from Prolance partner login", status: 500 };

  return { token, originSessionId, apiKey };
}

async function prolanceFetchWithRetry(params: {
  method: "GET" | "POST" | "PUT";
  path: string;
  session: ProlanceServerSession;
  body?: unknown;
}): Promise<{ status: number; data: unknown }> {
  let upstream = await proxiedFetch({
    method: params.method,
    path: params.path,
    token: params.session.token,
    originSessionId: params.session.originSessionId,
    includeOriginApiHeaders: true,
    apiKey: params.session.apiKey,
    body: params.body,
  });
  if (upstream.status === 401) {
    upstream = await proxiedFetch({
      method: params.method,
      path: params.path,
      token: null,
      originSessionId: params.session.originSessionId,
      includeOriginApiHeaders: true,
      apiKey: params.session.apiKey,
      body: params.body,
    });
  }
  return upstream;
}

async function fetchLatestQuoteBodyForProject(
  projectId: number,
  session: ProlanceServerSession,
): Promise<unknown | null> {
  let quotesResp = await prolanceFetchWithRetry({
    method: "GET",
    path: `/Origin/Quotes/${pathSegment(String(projectId))}`,
    session,
  });
  if (quotesResp.status < 200 || quotesResp.status >= 300 || !quotesResp.data) return null;

  let envelope = preferLatestProlanceQuotesEnvelope(quotesResp.data);
  if (hasDetailedQuoteData(envelope)) return envelope;

  const quoteId = extractQuoteIdFromResponse(envelope);
  if (!quoteId) return envelope;

  const fullDetails = await prolanceFetchWithRetry({
    method: "GET",
    path: `/Origin/Quotes/FullDetails/${pathSegment(quoteId)}`,
    session,
  });
  if (fullDetails.status >= 200 && fullDetails.status < 300 && fullDetails.data) {
    return fullDetails.data;
  }
  return envelope;
}

async function fetchQuoteBodyByQuoteId(
  quoteId: number,
  session: ProlanceServerSession,
): Promise<unknown | null> {
  const fullDetails = await prolanceFetchWithRetry({
    method: "GET",
    path: `/Origin/Quotes/FullDetails/${pathSegment(String(quoteId))}`,
    session,
  });
  if (fullDetails.status >= 200 && fullDetails.status < 300 && fullDetails.data) {
    return fullDetails.data;
  }
  return null;
}

export type LeadQuotePaymentSummary = {
  quoteId: number | null;
  quoteNum: string | null;
  totalPayableAmount: number;
  tenPercentAmount: number;
  fortyPercentAmount: number;
  /** prolance/snapshot = live or DB quote; local = only when Prolance failed (case/payload/history). */
  quoteDataSource: "prolance" | "snapshot" | "local";
};

export function formatQuoteInrAmount(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

/** Latest quotation total + milestone amounts (10% / 40%) for payment emails and sales closure. */
export async function resolveLeadQuotePaymentSummary(
  pool: Pool,
  leadId: number,
): Promise<LeadQuotePaymentSummary | null> {
  const [leadRows] = await pool.query(
    `SELECT id, prolance_project_id AS prolanceProjectId, prolance_quote_id AS prolanceQuoteId, payload
     FROM leads WHERE id = ? LIMIT 1`,
    [leadId],
  );
  const lead = (leadRows as { prolanceProjectId?: unknown; prolanceQuoteId?: unknown; payload?: unknown }[])[0];
  if (!lead) return null;

  const prolanceProjectId =
    lead.prolanceProjectId != null && Number.isFinite(Number(lead.prolanceProjectId))
      ? Number(lead.prolanceProjectId)
      : null;
  let quoteId =
    lead.prolanceQuoteId != null && Number.isFinite(Number(lead.prolanceQuoteId))
      ? Number(lead.prolanceQuoteId)
      : null;

  let quoteBody: unknown | null = null;
  let quoteDataSource: "prolance" | "snapshot" | "local" = "prolance";

  const usableTotal = (body: unknown | null): number | null => {
    const n = extractTotalPayableAmount(body);
    return n != null && Number.isFinite(n) && n > 0 ? n : null;
  };

  // 1) Live Prolance: latest quote for project, then by stored quote id.
  const session = await createProlanceServerSession();
  if (!("error" in session)) {
    if (prolanceProjectId != null && prolanceProjectId >= 1) {
      const live = await fetchLatestQuoteBodyForProject(prolanceProjectId, session);
      const resolved = extractQuoteIdFromResponse(live);
      if (resolved) quoteId = Number(resolved);
      if (usableTotal(live) != null) {
        quoteBody = live;
        quoteDataSource = "prolance";
      }
    }
    if (quoteBody == null && quoteId != null && quoteId >= 1) {
      const byId = await fetchQuoteBodyByQuoteId(quoteId, session);
      if (usableTotal(byId) != null) {
        quoteBody = byId;
        quoteDataSource = "prolance";
      }
    }
  }

  // 2) Hub snapshot. The quotation page totals rooms minus hub discount.
  //    When this is the same quote Prolance returned, that page total wins over
  //    a raw Prolance or case amount that does not include the discount.
  let snapshotBody: unknown | null = null;
  let snapshotQuoteId: number | null = null;
  try {
    const [snapRows] = await pool.query(
      `SELECT quote_id AS quoteId, payload_json AS payloadJson
       FROM lead_prolance_quote_snapshots
       WHERE lead_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [leadId],
    );
    const snap = (snapRows as { quoteId?: unknown; payloadJson?: unknown }[])[0];
    if (snap?.quoteId != null && Number.isFinite(Number(snap.quoteId))) {
      snapshotQuoteId = Number(snap.quoteId);
    }
    if (snap?.payloadJson != null) {
      const raw = String(snap.payloadJson);
      if (raw.length > 0) snapshotBody = JSON.parse(raw) as unknown;
    }
  } catch {
    snapshotBody = null;
  }
  const snapshotRecord =
    snapshotBody && typeof snapshotBody === "object" && !Array.isArray(snapshotBody)
      ? (snapshotBody as Record<string, unknown>)
      : null;
  const snapshotPayable =
    snapshotRecord && quoteSnapshotHasLineItems(snapshotRecord) ? usableTotal(snapshotRecord) : null;
  const livePayable = usableTotal(quoteBody);
  const sameQuote = snapshotQuoteId != null && quoteId != null && snapshotQuoteId === quoteId;
  if (snapshotPayable != null && (livePayable == null || sameQuote || quoteBody == null)) {
    quoteBody = snapshotBody;
    if (snapshotQuoteId != null) quoteId = snapshotQuoteId;
    quoteDataSource = "snapshot";
  } else if (quoteBody == null && snapshotQuoteId != null) {
    quoteId = snapshotQuoteId;
  }

  const totalPayableAmount = usableTotal(quoteBody);
  if (totalPayableAmount == null) {
    // 3) ONLY if Prolance + snapshot failed — use local case / payload / history.
    const caseTotals = await readDesignCaseBucketTotals(pool, leadId);
    const payload = readLeadPayloadRecord(lead.payload);
    const nested =
      payload.formData && typeof payload.formData === "object"
        ? (payload.formData as Record<string, unknown>)
        : payload.form_data && typeof payload.form_data === "object"
          ? (payload.form_data as Record<string, unknown>)
          : {};
    const fromPayload =
      parseLeadPayloadAmount(payload.quotation_total ?? nested.quotation_total) ??
      parseLeadPayloadAmount(payload.total_payable_amount ?? nested.total_payable_amount) ??
      parseLeadPayloadAmount(payload.quote_amount ?? nested.quote_amount);
    const fromHistoryQuote = await readLatestDesignHistoryQuoteAmount(pool, leadId);
    const fallbackTotal =
      caseTotals.quoteAmount > 0
        ? caseTotals.quoteAmount
        : fromPayload != null && fromPayload > 0
          ? fromPayload
          : fromHistoryQuote > 0
            ? fromHistoryQuote
            : 0;
    if (!(fallbackTotal > 0)) {
      return null;
    }
    return {
      quoteId: quoteId != null && quoteId >= 1 ? quoteId : null,
      quoteNum: null,
      totalPayableAmount: fallbackTotal,
      tenPercentAmount:
        caseTotals.d10Target > 0 ? caseTotals.d10Target : Math.round(fallbackTotal * 0.1),
      fortyPercentAmount:
        caseTotals.d40Target > 0 ? caseTotals.d40Target : Math.round(fallbackTotal * 0.4),
      quoteDataSource: "local",
    };
  }

  const row = normalizeQuotePricingRow(quoteBody);
  const quoteNum =
    row &&
    (asString(row.quoteNum) ||
      asString(row.quoteNo) ||
      asString(row.quotationNum) ||
      asString(row.quoteID) ||
      asString(row.quoteId));

  return {
    quoteId: quoteId != null && quoteId >= 1 ? quoteId : null,
    quoteNum,
    totalPayableAmount,
    tenPercentAmount: Math.round(totalPayableAmount * 0.1),
    fortyPercentAmount: Math.round(totalPayableAmount * 0.4),
    quoteDataSource,
  };
}

function parseLeadPayloadAmount(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
    const n = Number(v);
    return n >= 0 ? n : null;
  }
  return null;
}

function readLeadPayloadRecord(raw: unknown): Record<string, unknown> {
  if (raw == null) return {};
  try {
    const v = typeof raw === "string" ? JSON.parse(raw) : raw;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export type LeadMilestonePaymentBreakdown = LeadQuotePaymentSummary & {
  /** Cumulative paid so far (sales 10% + any design payments). */
  totalPaidCumulative: number;
  totalPaidToward10Percent: number;
  totalPaidToward40Percent: number;
  /** Design 10% milestone = reach 20% cumulative (sales 10% + design 10%). */
  twentyPercentTarget: number;
  /** Design 40% payment milestone = reach 60% cumulative (sales 10% + design 10% + design 40%). */
  sixtyPercentTarget: number;
  previousTenPercentTarget: number | null;
  previousTwentyPercentTarget: number | null;
  previousSixtyPercentTarget: number | null;
  previousFortyPercentTarget: number | null;
  quotationTotalAtLastPayment: number | null;
  /** Collect now at design 10% milestone → 20% of latest quote minus already paid. */
  amountToCollect10: number;
  /** Collect now at 40% payment milestone → 60% of latest quote minus already paid. */
  amountToCollect40: number;
  /** Easebuzz / design-case collected toward Design 10% bucket. */
  design10Collected: number;
  design10Target: number;
  /** 0–100 progress of Design 10% bucket (partial payments). */
  design10PercentPaid: number;
  design40Collected: number;
  design40Target: number;
  design40PercentPaid: number;
  /** True when Design 10% bucket is fully collected / auto-approved. */
  design10Complete: boolean;
  design40Complete: boolean;
  quoteRevisionTopUp10: number;
  quoteRevisionTopUp40: number;
  remainingAfterTwentyPercent: number;
  /** Balance remaining after 60% cumulative is reached. */
  remainingAfterSixtyPercent: number;
};

async function readLatestDesignHistoryQuoteAmount(pool: Pool, leadId: number): Promise<number> {
  try {
    const [rows] = await pool.query(
      `SELECT quote_amount AS quoteAmount
       FROM design_payment_history
       WHERE lead_id = ? AND quote_amount IS NOT NULL AND quote_amount > 0
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [leadId],
    );
    return Math.max(0, Number((rows as { quoteAmount?: unknown }[])[0]?.quoteAmount) || 0);
  } catch {
    return 0;
  }
}

async function sumDesignBucketCollectedFromHistory(
  pool: Pool,
  leadId: number,
  bucket: "DESIGN_10" | "DESIGN_40",
): Promise<number> {
  try {
    const [rows] = await pool.query(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM design_payment_history
       WHERE lead_id = ? AND UPPER(bucket) = ?`,
      [leadId, bucket],
    );
    return Math.max(0, Number((rows as { total?: unknown }[])[0]?.total) || 0);
  } catch {
    return 0;
  }
}

async function readDesignCaseBucketTotals(
  pool: Pool,
  leadId: number,
): Promise<{
  d10Collected: number;
  d10Target: number;
  d40Collected: number;
  d40Target: number;
  quoteAmount: number;
  d10FinanceMode: string;
  d40FinanceMode: string;
}> {
  try {
    const [rows] = await pool.query(
      `SELECT quote_amount, design_10_collected, design_10_target, design_40_collected, design_40_target,
              design_10_finance_mode, design_40_finance_mode
       FROM design_payment_case_summary WHERE lead_id = ? LIMIT 1`,
      [leadId],
    );
    const row = (rows as {
      quote_amount?: unknown;
      design_10_collected?: unknown;
      design_10_target?: unknown;
      design_40_collected?: unknown;
      design_40_target?: unknown;
      design_10_finance_mode?: unknown;
      design_40_finance_mode?: unknown;
    }[])[0];
    if (!row) {
      return {
        d10Collected: 0,
        d10Target: 0,
        d40Collected: 0,
        d40Target: 0,
        quoteAmount: 0,
        d10FinanceMode: "",
        d40FinanceMode: "",
      };
    }
    // Collected must match payment history (source of truth), not a stale column.
    const history10 = await sumDesignBucketCollectedFromHistory(pool, leadId, "DESIGN_10");
    const history40 = await sumDesignBucketCollectedFromHistory(pool, leadId, "DESIGN_40");
    const stored10 = Math.max(0, Number(row.design_10_collected) || 0);
    const stored40 = Math.max(0, Number(row.design_40_collected) || 0);
    return {
      d10Collected: Math.max(stored10, history10),
      d10Target: Math.max(0, Number(row.design_10_target) || 0),
      d40Collected: Math.max(stored40, history40),
      d40Target: Math.max(0, Number(row.design_40_target) || 0),
      quoteAmount: Math.max(0, Number(row.quote_amount) || 0),
      d10FinanceMode: String(row.design_10_finance_mode || "").toUpperCase(),
      d40FinanceMode: String(row.design_40_finance_mode || "").toUpperCase(),
    };
  } catch {
    return {
      d10Collected: 0,
      d10Target: 0,
      d40Collected: 0,
      d40Target: 0,
      quoteAmount: 0,
      d10FinanceMode: "",
      d40FinanceMode: "",
    };
  }
}

function readPaidFromFinanceHistory(payload: Record<string, unknown>): number {
  const raw = payload.finance_submission_history;
  if (!Array.isArray(raw)) return 0;
  let max = 0;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const cum = parseLeadPayloadAmount(o.cumulativeTotal ?? o.cumulative_total);
    if (cum != null && cum > max) max = cum;
  }
  return max;
}

async function readHubBookingAmountReceived(pool: Pool, leadId: number): Promise<number> {
  try {
    const [rows] = await pool.query(
      `SELECT amount_received as amountReceived
       FROM lead_hub_booking_sync WHERE lead_id = ? ORDER BY synced_at DESC LIMIT 1`,
      [leadId],
    );
    const n = parseLeadPayloadAmount((rows as { amountReceived?: unknown }[])[0]?.amountReceived);
    return n != null && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Latest quote + sales/design payments → amounts designers must collect now. */
export async function resolveLeadMilestonePaymentBreakdown(
  pool: Pool,
  leadId: number,
): Promise<LeadMilestonePaymentBreakdown | null> {
  const caseTotals = await readDesignCaseBucketTotals(pool, leadId);
  let summary = await resolveLeadQuotePaymentSummary(pool, leadId);

  // Local case quote ONLY when Prolance + snapshot already failed inside resolveLeadQuotePaymentSummary.
  if (!summary && caseTotals.quoteAmount > 0) {
    summary = {
      quoteId: null,
      quoteNum: null,
      totalPayableAmount: caseTotals.quoteAmount,
      tenPercentAmount:
        caseTotals.d10Target > 0
          ? caseTotals.d10Target
          : Math.round(caseTotals.quoteAmount * 0.1),
      fortyPercentAmount:
        caseTotals.d40Target > 0
          ? caseTotals.d40Target
          : Math.round(caseTotals.quoteAmount * 0.4),
      quoteDataSource: "local",
    };
  }
  if (!summary) return null;

  const usedLocalQuote = summary.quoteDataSource === "local";

  const [leadRows] = await pool.query(`SELECT payload FROM leads WHERE id = ? LIMIT 1`, [leadId]);
  const payload = readLeadPayloadRecord((leadRows as { payload?: unknown }[])[0]?.payload);
  const nested =
    payload.formData && typeof payload.formData === "object"
      ? (payload.formData as Record<string, unknown>)
      : payload.form_data && typeof payload.form_data === "object"
        ? (payload.form_data as Record<string, unknown>)
        : {};

  const readPaid = (keys: string[]): number => {
    for (const k of keys) {
      const n = parseLeadPayloadAmount(payload[k] ?? nested[k]);
      if (n != null && n > 0) return n;
    }
    return 0;
  };

  const totalPaidCumulative = Math.max(
    readPaid([
      "total_paid_cumulative",
      "total_paid_toward_10_percent",
      "amount_paid",
    ]),
    readPaidFromFinanceHistory(payload),
    await readHubBookingAmountReceived(pool, leadId),
  );
  const totalPaidToward10Percent = totalPaidCumulative;
  const totalPaidToward40Percent = readPaid(["total_paid_toward_40_percent"]);

  const twentyPercentTarget = Math.round(summary.totalPayableAmount * 0.2);
  const sixtyPercentTarget = Math.round(summary.totalPayableAmount * 0.6);

  const design10Collected = caseTotals.d10Collected;
  const design40Collected = caseTotals.d40Collected;

  // Prolance/snapshot: targets from quote %. Local fallback only: prefer stamped case targets.
  // If Design payments already recorded, keep stamped case target so remaining stays exact.
  const design10Target =
    usedLocalQuote && caseTotals.d10Target > 0
      ? caseTotals.d10Target
      : design10Collected > 0 && caseTotals.d10Target > 0
        ? caseTotals.d10Target
        : Math.round(summary.totalPayableAmount * 0.1);
  const design40Target =
    usedLocalQuote && caseTotals.d40Target > 0
      ? caseTotals.d40Target
      : design40Collected > 0 && caseTotals.d40Target > 0
        ? caseTotals.d40Target
        : Math.round(summary.totalPayableAmount * 0.4);

  const previousTenPercentTarget = parseLeadPayloadAmount(
    payload.ten_percent_target ?? nested.ten_percent_target,
  );
  const previousFortyPercentTarget = parseLeadPayloadAmount(
    payload.forty_percent_target ?? nested.forty_percent_target,
  );
  const quotationTotalAtLastPayment = parseLeadPayloadAmount(
    payload.quotation_total ?? nested.quotation_total,
  );
  const previousTwentyPercentTarget =
    quotationTotalAtLastPayment != null && quotationTotalAtLastPayment > 0
      ? Math.round(quotationTotalAtLastPayment * 0.2)
      : previousTenPercentTarget != null && previousTenPercentTarget > 0
        ? Math.round(previousTenPercentTarget * 2)
        : null;
  const previousSixtyPercentTarget =
    quotationTotalAtLastPayment != null && quotationTotalAtLastPayment > 0
      ? Math.round(quotationTotalAtLastPayment * 0.6)
      : parseLeadPayloadAmount(payload.sixty_percent_target ?? nested.sixty_percent_target);
  const previousSixtyFromOldQuote = previousSixtyPercentTarget;

  const fromCase10 = Math.max(0, design10Target - design10Collected);
  const fromCase40 = Math.max(0, design40Target - design40Collected);
  const fromQuote10 = Math.max(0, twentyPercentTarget - totalPaidCumulative);
  const fromQuote40 = Math.max(0, sixtyPercentTarget - totalPaidCumulative);

  // Prolance OK → quote remaining, tightened by case collected for partials.
  // Prolance failed (local) → exact case remaining only.
  const amountToCollect10 = usedLocalQuote
    ? fromCase10
    : design10Collected > 0 || caseTotals.d10Target > 0
      ? Math.min(fromQuote10, fromCase10)
      : fromQuote10;
  const amountToCollect40 = usedLocalQuote
    ? fromCase40
    : design40Collected > 0 || caseTotals.d40Target > 0
      ? Math.min(fromQuote40, fromCase40)
      : fromQuote40;

  const design10PercentPaid =
    design10Target > 0 ? Math.min(100, Math.round((design10Collected / design10Target) * 100)) : 0;
  const design40PercentPaid =
    design40Target > 0 ? Math.min(100, Math.round((design40Collected / design40Target) * 100)) : 0;

  const design10Done =
    caseTotals.d10FinanceMode === "AUTO_APPROVED" ||
    (design10Target > 0 && design10Collected + 0.009 >= design10Target);
  const design40Done =
    caseTotals.d40FinanceMode === "AUTO_APPROVED" ||
    (design40Target > 0 && design40Collected + 0.009 >= design40Target);

  const quoteRevisionTopUp10 =
    previousTwentyPercentTarget != null && previousTwentyPercentTarget > 0
      ? Math.max(0, twentyPercentTarget - previousTwentyPercentTarget)
      : 0;
  const quoteRevisionTopUp40 =
    previousSixtyFromOldQuote != null && previousSixtyFromOldQuote > 0
      ? Math.max(0, sixtyPercentTarget - previousSixtyFromOldQuote)
      : 0;

  return {
    ...summary,
    totalPayableAmount: summary.totalPayableAmount,
    tenPercentAmount: summary.tenPercentAmount,
    fortyPercentAmount: summary.fortyPercentAmount,
    totalPaidCumulative,
    totalPaidToward10Percent,
    totalPaidToward40Percent,
    twentyPercentTarget,
    sixtyPercentTarget,
    previousTenPercentTarget,
    previousTwentyPercentTarget,
    previousSixtyPercentTarget,
    previousFortyPercentTarget,
    quotationTotalAtLastPayment,
    amountToCollect10: design10Done ? 0 : amountToCollect10,
    amountToCollect40: design40Done ? 0 : amountToCollect40,
    design10Collected,
    design10Target,
    design10PercentPaid: design10Done ? 100 : design10PercentPaid,
    design40Collected,
    design40Target,
    design40PercentPaid: design40Done ? 100 : design40PercentPaid,
    design10Complete: design10Done,
    design40Complete: design40Done,
    quoteRevisionTopUp10,
    quoteRevisionTopUp40,
    remainingAfterTwentyPercent: Math.max(0, summary.totalPayableAmount - twentyPercentTarget),
    remainingAfterSixtyPercent: Math.max(0, summary.totalPayableAmount - sixtyPercentTarget),
  };
}

export function registerProlanceRoutes(
  app: Express,
  getUserFromSession: (req: Request) => Promise<SessionUser | null>,
  pool: Pool,
): void {
  const credsMap = readPartnerCredentialsMap();
  console.log("[prolance] partner credentials loaded:", {
    keyCount: Object.keys(credsMap).length,
    hasApiKey: Boolean(envTrim("PROLANCE_API_KEY")),
    hasHubapiUser: Boolean(envTrim("PROLANCE_USERNAME")),
    hasHubapiPassword: Boolean(envTrim("PROLANCE_PASSWORD")),
    credentialsFromJson: Boolean(envTrim("PROLANCE_PARTNER_CREDENTIALS_JSON")),
    credentialsFromFile: Boolean(envTrim("PROLANCE_PARTNER_CREDENTIALS_FILE")),
  });

  const TEST_PREFIX = "/api/prolance-test";

  const loadCrmShareMetaForQuote = async (
    quoteId: number,
  ): Promise<{ latest?: number; visible: number[] }> => {
    try {
      const [rows] = await pool.query(
        `SELECT crm_shared_version_number AS v, crm_visible_version_numbers AS visible, lead_id AS leadId
         FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1`,
        [quoteId],
      );
      let row = (rows as { v?: unknown; visible?: unknown; leadId?: unknown }[])[0];
      const leadId = row?.leadId != null ? Number(row.leadId) : NaN;
      if (
        (!(row?.v != null && Number(row.v) > 0) || parseCrmVisibleVersionNumbers(row?.visible).length === 0) &&
        Number.isFinite(leadId) &&
        leadId > 0
      ) {
        const [leadRows] = await pool.query(
          `SELECT crm_shared_version_number AS v, crm_visible_version_numbers AS visible
           FROM lead_prolance_quote_snapshots
           WHERE lead_id = ? AND crm_shared_quote_id IS NOT NULL AND crm_shared_quote_id > 0
           ORDER BY id DESC LIMIT 1`,
          [leadId],
        );
        const leadRow = (leadRows as { v?: unknown; visible?: unknown }[])[0];
        if (leadRow) row = { ...row, ...leadRow };
      }
      const latest = row?.v != null && Number(row.v) > 0 ? Number(row.v) : undefined;
      const visible = parseCrmVisibleVersionNumbers(row?.visible);
      return { latest, visible: visible.length > 0 ? visible : latest != null ? [latest] : [] };
    } catch {
      return { visible: [] };
    }
  };

  const loadCrmSharedVersionForQuote = async (quoteId: number): Promise<number | undefined> => {
    const meta = await loadCrmShareMetaForQuote(quoteId);
    return meta.latest;
  };

  const resolveCrmForceVersion = async (
    quoteId: number,
    requested: number,
  ): Promise<number | undefined> => {
    const resolved = await resolveEffectiveCrmQuoteVersion(
      pool,
      quoteId,
      Number.isFinite(requested) && requested > 0 ? requested : undefined,
    );
    return resolved;
  };

  /** Pre-10 customer links must open the version selected for CRM, not a later quote id. */
  const resolvePre10CustomerQuote = async (
    quoteId: number,
  ): Promise<{ quoteId: number; versionNumber: number } | null> => {
    try {
      let leadId: number | null = null;
      const [snapRows] = await pool.query(
        `SELECT lead_id AS leadId FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1`,
        [quoteId],
      );
      const snapLead = (snapRows as { leadId?: unknown }[])[0]?.leadId;
      if (snapLead != null && Number(snapLead) > 0) leadId = Number(snapLead);
      if (leadId == null) {
        const [verRows] = await pool.query(
          `SELECT lead_id AS leadId FROM lead_prolance_quote_versions WHERE quote_id = ? LIMIT 1`,
          [quoteId],
        );
        const verLead = (verRows as { leadId?: unknown }[])[0]?.leadId;
        if (verLead != null && Number(verLead) > 0) leadId = Number(verLead);
      }
      if (leadId == null) {
        const [leadRows] = await pool.query(
          `SELECT id AS leadId FROM leads WHERE prolance_quote_id = ? LIMIT 1`,
          [quoteId],
        );
        const fromLead = (leadRows as { leadId?: unknown }[])[0]?.leadId;
        if (fromLead != null && Number(fromLead) > 0) leadId = Number(fromLead);
      }
      if (leadId == null) return null;

      const [stageRows] = await pool.query(
        `SELECT project_stage AS projectStage FROM leads WHERE id = ? LIMIT 1`,
        [leadId],
      );
      const stage = String((stageRows as { projectStage?: unknown }[])[0]?.projectStage || "").trim();
      if (/^cancelled$/i.test(stage)) return null;
      if (
        stage === "Active" ||
        stage === "10-20%" ||
        stage === "20-60%" ||
        stage === "20" ||
        stage === "20-60" ||
        (stage.startsWith("10") && stage.includes("20")) ||
        stage.startsWith("20") ||
        stage.includes("60")
      ) {
        return null;
      }

      const [shareRows] = await pool.query(
        `SELECT crm_shared_quote_id AS quoteId, crm_shared_version_number AS versionNumber
         FROM lead_prolance_quote_snapshots
         WHERE lead_id = ? AND crm_shared_quote_id IS NOT NULL AND crm_shared_quote_id > 0
         ORDER BY id DESC LIMIT 1`,
        [leadId],
      );
      const share = (shareRows as { quoteId?: unknown; versionNumber?: unknown }[])[0];
      const selectedId = share?.quoteId != null ? Number(share.quoteId) : NaN;
      const versionNumber = share?.versionNumber != null ? Number(share.versionNumber) : NaN;
      if (!Number.isFinite(selectedId) || selectedId < 1) return null;
      return {
        quoteId: selectedId,
        versionNumber: Number.isFinite(versionNumber) && versionNumber > 0 ? versionNumber : 1,
      };
    } catch {
      return null;
    }
  };

  const buildCustomerQuotePayload = async (
    quoteId: number,
    opts?: { applySharedVersion?: boolean; forceSharedVersion?: number },
  ): Promise<Record<string, unknown> | null> => {
    const [rows] = await pool.query(
      "SELECT payload_json FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1",
      [quoteId],
    );
    const snapshotPayload = parseSnapshotJson(
      (rows as { payload_json?: unknown }[])[0]?.payload_json,
    );
    const hubMeta = await loadHubDiscountMetaForQuote(pool, quoteId, opts);
    if (!quoteSnapshotHasLineItems(snapshotPayload)) return null;
    const applyHubMeta = payloadHasHubDiscount(hubMeta) || hubDiscountMetaIsExplicit(hubMeta);
    if (!applyHubMeta) return snapshotPayload;
    const withHub = applyHubDiscountMetaToPayload(snapshotPayload, hubMeta);
    const payable = extractTotalPayableAmount(withHub);
    if (payable == null) return withHub;
    return applyHubDiscountMetaToPayload(
      { ...withHub, totalPayableAmount: payable, finalTotalPrice: payable },
      hubMeta,
    );
  };

  app.get("/api/public/quote/:quoteId", async (req: Request, res: Response): Promise<void> => {
    const quoteId = Number(String(req.params.quoteId || "").trim());
    if (!Number.isFinite(quoteId) || quoteId < 1) {
      res.status(400).json({ message: "Invalid quoteId" });
      return;
    }
    try {
      const audience = String(req.query.audience || "").trim().toLowerCase();
      const crmView = audience === "crm";
      const internalView =
        String(req.query.internal || "").trim() === "1" ||
        audience === "internal";
      const viewVersionRaw = Number(req.query.version);
      const pre10Selected = !internalView && !crmView ? await resolvePre10CustomerQuote(quoteId) : null;
      const payloadQuoteId = pre10Selected?.quoteId ?? quoteId;
      const resolvedViewVer = await resolveQuoteViewVersion(pool, payloadQuoteId, {
        audience: req.query.audience,
        internal: req.query.internal,
        version: req.query.version,
        leadId: req.query.leadId,
      });
      const payload = await buildCustomerQuotePayload(payloadQuoteId, {
        applySharedVersion: !internalView && !crmView && pre10Selected == null,
        forceSharedVersion: resolvedViewVer ?? pre10Selected?.versionNumber,
      });
      if (!payload) {
        res.status(404).json({ message: "Quote snapshot not found" });
        return;
      }
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.setHeader("X-Quote-Data-Source", "hub-snapshot");
      send(res, 200, payload);
    } catch (err) {
      console.error("public quote snapshot error", err);
      res.status(500).json({ message: asErrorMessage(err) });
    }
  });
  const requireUser = async (req: Request, res: Response): Promise<SessionUser | null> => {
    const user = await getUserFromSession(req);
    if (!user) {
      res.status(401).json({ message: "Unauthorized" });
      return null;
    }
    if (!canUseProlance(user.role)) {
      res.status(403).json({ message: "You do not have access to Prolance integration" });
      return null;
    }
    return user;
  };

  app.get(`${TEST_PREFIX}/status`, async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const credsMap = readPartnerCredentialsMap();
    const [userRows] = await pool.query("SELECT email FROM users WHERE id = ? LIMIT 1", [user.id]);
    const emailRaw = asString((userRows as { email?: unknown }[])[0]?.email);
    const userEmail = normalizeUserKey(emailRaw);
    const yourCred = lookupPartnerCredentialInMap(credsMap, emailRaw, user.id);
    return res.json({
      baseUrl: baseUrl(),
      hasApiKey: Boolean(envTrim("PROLANCE_API_KEY")),
      hasProlanceUsername: Boolean(envTrim("PROLANCE_USERNAME")),
      hasProlancePassword: Boolean(envTrim("PROLANCE_PASSWORD")),
      hasPartnerCredentialsJson: Boolean(envTrim("PROLANCE_PARTNER_CREDENTIALS_JSON")),
      hasPartnerCredentialsFile: Boolean(envTrim("PROLANCE_PARTNER_CREDENTIALS_FILE")),
      partnerCredentialsKeyCount: Object.keys(credsMap).length,
      partnerCredentialConfiguredForYou: Boolean(yourCred),
      yourEmail: emailRaw || null,
      yourProlanceLoginId: yourCred?.loginId || null,
    });
  });

  // Collection: POST https://api.prolance.design/token
  app.post(`${TEST_PREFIX}/token`, async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      const forceRefresh =
        req.body?.forceRefresh === true ||
        req.body?.force === true ||
        String(req.query.force || "").toLowerCase() === "1" ||
        String(req.query.force || "").toLowerCase() === "true";

      // Prefer shared env credentials + cache (same token Create Project / Get Quote reuse).
      const cached = await getCachedOrFreshHubToken({ forceRefresh });
      if (cached.ok) {
        return res.json({
          access_token: cached.token,
          token: cached.token,
          expires_at: new Date(cached.expiresAtMs).toISOString(),
          fromCache: cached.fromCache,
        });
      }

      // Fallback: allow explicit body username/password (legacy / testing).
      const username = asString(req.body?.username) || asString(envTrim("PROLANCE_USERNAME"));
      const password = asString(req.body?.password) || asString(envTrim("PROLANCE_PASSWORD"));
      if (!username || !password) {
        return res.status(400).json({ message: "username and password are required" });
      }
      const upstream = await proxiedFetch({
        method: "POST",
        path: "/token",
        asForm: true,
        body: { grant_type: "password", username, password },
      });
      if (
        upstream.status < 400 &&
        upstream.data &&
        typeof upstream.data === "object"
      ) {
        const tokenObj = upstream.data as Record<string, unknown>;
        const token =
          asString(tokenObj.access_token) || asString(tokenObj.accessToken) || asString(tokenObj.token);
        if (token) {
          hubTokenCache = {
            token,
            expiresAtMs: Date.now() + ttlFromTokenResponse(tokenObj, DEFAULT_HUB_TOKEN_TTL_MS),
          };
        }
      }
      return send(res, upstream.status, upstream.data);
    } catch (err) {
      console.error("prolance token error", err);
      return res.status(500).json({ message: asErrorMessage(err) });
    }
  });

  // Collection: POST {{base_url}}/Origin/Partners/LoginAPI
  app.post(`${TEST_PREFIX}/partners/login`, async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      const forceRefresh =
        req.body?.forceRefresh === true ||
        req.body?.force === true ||
        String(req.query.force || "").toLowerCase() === "1" ||
        String(req.query.force || "").toLowerCase() === "true";

      const login = await resolvePartnerLoginForUser(
        pool,
        user.id,
        {
          loginID: asString(req.body?.loginID) || asString(req.body?.LoginID),
          password: asString(req.body?.password) || asString(req.body?.Password),
        },
        {
          strictPerUser: requiresOwnProlancePartner(user.role),
          forceRefresh,
        },
      );

      if (!login.ok) {
        return res.status(login.status).json({
          message: login.message,
          code: login.code,
          credSource: login.credSource,
        });
      }

      return res.json({
        data: [
          {
            sessionID: login.originSessionId,
            sessionId: login.originSessionId,
            partnerID: login.partnerID,
            partnerId: login.partnerID,
          },
        ],
        sessionID: login.originSessionId,
        partnerID: login.partnerID,
        credSource: login.credSource,
        fromCache: login.fromCache === true,
        access_token: login.token,
        token: login.token,
      });
    } catch (err) {
      console.error("prolance partners login error", err);
      return res.status(500).json({ message: asErrorMessage(err) });
    }
  });

  // Collection: GET {{base_url}}/Origin/Projects/{{partner_id}}
  app.get(`${TEST_PREFIX}/projects/:partnerId`, async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      const token = readToken(req);
      const originSessionId = readOriginSessionId(req);
      const apiKey = readApiKey(req);
      if (!token) return res.status(400).json({ message: "token is required" });
      if (!originSessionId) return res.status(400).json({ message: "OriginSessionID is required" });
      if (!apiKey) return res.status(400).json({ message: "Origin API key is required" });

      const upstream = await proxiedFetch({
        method: "GET",
        path: `/Origin/Projects/${pathSegment(req.params.partnerId)}`,
        token,
        originSessionId,
        includeOriginApiHeaders: true,
        apiKey,
      });
      return send(res, upstream.status, upstream.data);
    } catch (err) {
      console.error("prolance projects list error", err);
      return res.status(500).json({ message: asErrorMessage(err) });
    }
  });

  /**
   * Create a Prolance project as the logged-in CRM user (per-user partner creds from env/file).
   * partnerID always comes from the partner LoginAPI response for that user (Postman parity).
   */
function formatProlancePName(
  pName: string,
  pid?: string | null,
  leadId?: string | number | null,
): string {
  const name = pName.trim() || "Untitled Project";
  // Prefer Design lead id → HUB-1970; never CRM refs like HUB-AL-...
  let hubRef = "";
  if (leadId != null && Number.isFinite(Number(leadId)) && Number(leadId) > 0) {
    hubRef = `HUB-${Number(leadId)}`;
  } else if (pid?.trim()) {
    let clean = pid.trim();
    while (/^HUB[\s-]*/i.test(clean)) {
      clean = clean.replace(/^HUB[\s-]*/i, "").trim();
    }
    if (/^\d+$/.test(clean)) hubRef = `HUB-${clean}`;
  }
  if (!hubRef) return name;
  if (name.toUpperCase().includes(hubRef.toUpperCase())) return name;
  return `${hubRef} - ${name}`;
}

  app.post(`${TEST_PREFIX}/projects/create-as-user`, async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;

    const body =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const leadIdRaw = body.leadId ?? body.designLeadId ?? body.id;
    const leadIdForName =
      typeof leadIdRaw === "number" || typeof leadIdRaw === "string" ? leadIdRaw : null;
    const createBody: Record<string, unknown> = {
      pName: formatProlancePName(
        asString(body.pName) || "Untitled Project",
        asString(body.pid) || asString(body.leadPid),
        leadIdForName,
      ),
      customer: asString(body.customer) || "Customer",
      city: asString(body.city) || "Bengaluru",
      state: asString(body.state) || "Karnataka",
      projectType: asString(body.projectType) || asString(body.ProjectType) || undefined,
    };

    try {
      let login = await resolvePartnerLoginForCreate(pool, user.id, user.role);
      if (!login.ok) {
        return res.status(login.status).json({
          message: login.message,
          code: login.code,
          credSource: login.credSource,
        });
      }

      createBody.partnerID = login.partnerID;

      let upstream = await prolanceCreateProjectUpstream({
        token: login.token,
        originSessionId: login.originSessionId,
        apiKey: login.apiKey,
        body: createBody,
      });

      // Expired Prolance session → clear cache, re-login once, retry create.
      if (isProlanceAuthDenied(upstream) && login.fromCache) {
        invalidateProlanceAuthCache(user.id);
        const relogin = await resolvePartnerLoginForCreate(pool, user.id, user.role, {
          forceRefresh: true,
        });
        if (relogin.ok) {
          login = relogin;
          createBody.partnerID = login.partnerID;
          upstream = await prolanceCreateProjectUpstream({
            token: login.token,
            originSessionId: login.originSessionId,
            apiKey: login.apiKey,
            body: createBody,
          });
        }
      }

      const warning = prolancePartnerWarning(user.role, login.credSource);
      if (!upstream.status || upstream.status >= 400) {
        if (isProlanceAuthDenied(upstream)) invalidateProlanceAuthCache(user.id);
        console.error("[prolance-create-as-user] failed", {
          userId: user.id,
          loginId: maskValue(login.loginId, 4, 8),
          credSource: login.credSource,
          partnerID: login.partnerID,
          httpStatus: upstream.status,
          attempt: upstream.attempt,
          path: upstream.path,
          requestBody: createBody,
          upstream: upstream.data,
        });
        const payload =
          upstream.data && typeof upstream.data === "object"
            ? { ...(upstream.data as Record<string, unknown>) }
            : { message: "Create project failed" };
        return res.status(upstream.status || 500).json({
          ...payload,
          credSource: login.credSource,
          partnerID: login.partnerID,
          warning,
        });
      }

      const createdProjectId = extractCreatedProjectId(upstream.data);
      return res.status(upstream.status).json({
        ...(upstream.data && typeof upstream.data === "object" ? (upstream.data as Record<string, unknown>) : {}),
        ok: true,
        createdProjectId,
        credSource: login.credSource,
        partnerID: login.partnerID,
        prolanceLoginId: login.loginId,
        warning,
      });
    } catch (err) {
      console.error("prolance create-as-user error", err);
      return res.status(500).json({ message: asErrorMessage(err) });
    }
  });

  // Collection: PUT {{base_url}}/Origin/V2/Projects/Create (V2 + projectType required by Prolance)
  app.put(`${TEST_PREFIX}/projects/create`, async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      const raw =
        req.body && typeof req.body === "object" && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : {};
      const createBody: Record<string, unknown> = {
        pName: asString(raw.pName) || "Untitled Project",
        customer: asString(raw.customer) || "Customer",
        city: asString(raw.city) || "Bengaluru",
        state: asString(raw.state) || "Karnataka",
        projectType: asString(raw.projectType) || asString(raw.ProjectType) || undefined,
      };

      const login = await resolvePartnerLoginForCreate(pool, user.id, user.role);
      if (!login.ok) {
        return res.status(login.status).json({
          message: login.message,
          code: login.code,
          credSource: login.credSource,
          hint: "Partner login failed. Map the CRM user's email in PROLANCE_PARTNER_CREDENTIALS_FILE (same LoginID/password as Postman).",
        });
      }

      createBody.partnerID = login.partnerID;

      const upstream = await prolanceCreateProjectUpstream({
        token: login.token,
        originSessionId: login.originSessionId,
        apiKey: login.apiKey,
        body: createBody,
      });

      const warning = prolancePartnerWarning(user.role, login.credSource);
      if (upstream.status >= 400) {
        console.error("[prolance-create] upstream failed", {
          userId: user.id,
          loginId: maskValue(login.loginId, 4, 8),
          credSource: login.credSource,
          partnerID: login.partnerID,
          httpStatus: upstream.status,
          attempt: upstream.attempt,
          path: upstream.path,
          requestBody: createBody,
          upstream: upstream.data,
        });
      }

      const basePayload =
        upstream.data && typeof upstream.data === "object"
          ? (upstream.data as Record<string, unknown>)
          : { message: upstream.data ?? "Create project failed" };

      if (upstream.status >= 400) {
        return res.status(upstream.status).json({
          ...basePayload,
          credSource: login.credSource,
          partnerID: login.partnerID,
          warning,
        });
      }

      return res.status(upstream.status).json({
        ...basePayload,
        createdProjectId: extractCreatedProjectId(upstream.data),
        credSource: login.credSource,
        partnerID: login.partnerID,
        warning,
      });
    } catch (err) {
      console.error("prolance projects create error", err);
      return res.status(500).json({ message: asErrorMessage(err) });
    }
  });

  async function loadQuoteVersionsForLeadPublic(leadId: number): Promise<Array<{ id?: number; quoteId: number; createdAt: string; createdBy?: string; sourceModule?: string; changeSummary?: string; versionNumber?: number; internalNote?: string }>> {
    const [rows] = await pool.query(
      `SELECT id, quote_id AS quoteId, created_at AS createdAt, created_by AS createdBy,
              source_module AS sourceModule, change_summary AS changeSummary, version_number AS versionNumber,
              internal_note AS internalNote
       FROM lead_prolance_quote_versions
       WHERE lead_id = ?
       ORDER BY created_at ASC, id ASC`,
      [leadId],
    );
    const toIso = (d: unknown) =>
      d instanceof Date ? d.toISOString() : typeof d === "string" ? d : new Date().toISOString();
    const raw = (rows as { id?: unknown; quoteId: unknown; createdAt: unknown; createdBy?: unknown; sourceModule?: unknown; changeSummary?: unknown; versionNumber?: unknown; internalNote?: unknown }[]).map((r) => ({
      id: r.id != null && Number(r.id) > 0 ? Number(r.id) : undefined,
      quoteId: Number(r.quoteId),
      createdAt: toIso(r.createdAt),
      createdBy: r.createdBy ? String(r.createdBy) : undefined,
      sourceModule: r.sourceModule ? String(r.sourceModule) : undefined,
      changeSummary: r.changeSummary ? String(r.changeSummary) : undefined,
      versionNumber: r.versionNumber ? Number(r.versionNumber) : undefined,
      internalNote: r.internalNote != null && String(r.internalNote).trim() ? String(r.internalNote) : undefined,
    }));
    const quoteIdsWithRows = new Set(raw.map((r) => r.quoteId));
    try {
    const [snapRows] = await pool.query(
      `SELECT quote_id AS quoteId, MIN(created_at) AS createdAt
       FROM lead_prolance_quote_snapshots WHERE lead_id = ?
       GROUP BY quote_id ORDER BY MIN(created_at) ASC`,
      [leadId],
    );
    for (const snap of snapRows as { quoteId?: unknown; createdAt?: unknown }[]) {
      const qid = Number(snap.quoteId);
      if (!Number.isFinite(qid) || qid < 1 || quoteIdsWithRows.has(qid)) continue;
      quoteIdsWithRows.add(qid);
      raw.push({
        id: undefined,
        quoteId: qid,
        createdAt: toIso(snap.createdAt),
        createdBy: undefined,
        sourceModule: "Design Module",
        changeSummary: "Quote generated",
        versionNumber: undefined,
        internalNote: undefined,
      });
    }
    raw.sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
        Number(a.id ?? 0) - Number(b.id ?? 0),
    );
    } catch {
      /* optional */
    }
    const seen = new Set<string>();
    const list: typeof raw = [];
    for (const item of raw) {
      const summary = String(item.changeSummary || "").trim();
      if (/^no changes$/i.test(summary)) continue;
      const key =
        item.id != null && Number(item.id) > 0
          ? `id:${item.id}`
          : item.versionNumber && item.versionNumber > 0
            ? `${item.quoteId}:v${item.versionNumber}`
            : /^quote generated$/i.test(summary)
              ? `${item.quoteId}|generated`
              : summary
                ? `${item.quoteId}|${summary.toLowerCase()}`
                : `${item.quoteId}:base`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(item);
    }
    return list.map((item, idx) => ({
      ...item,
      versionNumber: item.versionNumber && item.versionNumber > 0 ? item.versionNumber : idx + 1,
    }));
  }

  // Public: quotation revisions for the same lead (customers can open older quote links). No login.
  app.get(`${TEST_PREFIX}/public/quote-revisions/:quoteId`, async (req: Request, res: Response): Promise<void> => {
    const seed = Number(String(req.params.quoteId || "").trim());
    if (!Number.isFinite(seed) || seed < 1) {
      res.status(400).json({ message: "Invalid quoteId" });
      return;
    }
    try {
      let leadId: number | null = null;
      const [v1] = await pool.query(
        `SELECT lead_id AS lid FROM lead_prolance_quote_versions WHERE quote_id = ? LIMIT 1`,
        [seed],
      );
      const lid1 = (v1 as { lid?: unknown }[])[0]?.lid;
      leadId = lid1 != null && Number.isFinite(Number(lid1)) ? Number(lid1) : null;
      if (leadId == null || leadId < 1) {
        const [s1] = await pool.query(`SELECT lead_id AS lid FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1`, [
          seed,
        ]);
        const lid2 = (s1 as { lid?: unknown }[])[0]?.lid;
        leadId = lid2 != null && Number.isFinite(Number(lid2)) ? Number(lid2) : null;
      }
      if (leadId == null || leadId < 1) {
        const [l1] = await pool.query(`SELECT id AS lid FROM leads WHERE prolance_quote_id = ? LIMIT 1`, [seed]);
        const lid3 = (l1 as { lid?: unknown }[])[0]?.lid;
        leadId = lid3 != null && Number.isFinite(Number(lid3)) ? Number(lid3) : null;
      }
      if (leadId == null || leadId < 1) {
        res.json({
          leadId: null,
          versions: [{ quoteId: seed, createdAt: new Date().toISOString() }],
        });
        return;
      }
      let versions = await loadQuoteVersionsForLeadPublic(leadId);
      let sharedVersionNumber: number | null = null;
      let crmSharedVersionNumber: number | null = null;
      let crmSharedQuoteId: number | null = null;
      let crmVisibleVersionNumbers: number[] = [];
      try {
        const [shareRows] = await pool.query(
          `SELECT customer_shared_version_number AS sharedVersion,
                  crm_shared_version_number AS crmSharedVersion,
                  crm_shared_quote_id AS crmSharedQuoteId,
                  crm_visible_version_numbers AS crmVisibleVersions
           FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1`,
          [seed],
        );
        const share = (shareRows as {
          sharedVersion?: unknown;
          crmSharedVersion?: unknown;
          crmSharedQuoteId?: unknown;
          crmVisibleVersions?: unknown;
        }[])[0];
        const sv = share?.sharedVersion;
        if (sv != null && Number.isFinite(Number(sv)) && Number(sv) > 0) {
          sharedVersionNumber = Number(sv);
        }
        const csv = share?.crmSharedVersion;
        if (csv != null && Number.isFinite(Number(csv)) && Number(csv) > 0) {
          crmSharedVersionNumber = Number(csv);
        }
        const csq = share?.crmSharedQuoteId;
        if (csq != null && Number.isFinite(Number(csq)) && Number(csq) > 0) {
          crmSharedQuoteId = Number(csq);
        }
        crmVisibleVersionNumbers = parseCrmVisibleVersionNumbers(share?.crmVisibleVersions);
      } catch {
        /* optional columns */
      }
      if (crmSharedQuoteId == null) {
        try {
          const [leadShare] = await pool.query(
            `SELECT crm_shared_version_number AS crmSharedVersion, crm_shared_quote_id AS crmSharedQuoteId,
                    crm_visible_version_numbers AS crmVisibleVersions
             FROM lead_prolance_quote_snapshots
             WHERE lead_id = ? AND crm_shared_quote_id IS NOT NULL AND crm_shared_quote_id > 0
             ORDER BY id DESC LIMIT 1`,
            [leadId],
          );
          const row = (leadShare as {
            crmSharedVersion?: unknown;
            crmSharedQuoteId?: unknown;
            crmVisibleVersions?: unknown;
          }[])[0];
          if (row?.crmSharedQuoteId != null && Number(row.crmSharedQuoteId) > 0) {
            crmSharedQuoteId = Number(row.crmSharedQuoteId);
            crmSharedVersionNumber =
              row.crmSharedVersion != null && Number(row.crmSharedVersion) > 0
                ? Number(row.crmSharedVersion)
                : crmSharedVersionNumber;
            const fromLead = parseCrmVisibleVersionNumbers(row?.crmVisibleVersions);
            if (fromLead.length > 0) crmVisibleVersionNumbers = fromLead;
          }
        } catch {
          /* ignore */
        }
      }
      let isPre10 = true;
      try {
        const [leadRows] = await pool.query(
          `SELECT project_stage AS projectStage FROM leads WHERE id = ? LIMIT 1`,
          [leadId],
        );
        const stage = String((leadRows as { projectStage?: unknown }[])[0]?.projectStage || "").trim();
        if (!stage) isPre10 = true;
        else if (/^cancelled$/i.test(stage)) isPre10 = false;
        else if (stage === "Inactive" || ["SUBMITTED", "PAYMENT_PENDING", "D1_ACTIVATED", "CONDITIONAL_D1", "Pre 10%"].includes(stage)) {
          isPre10 = true;
        } else if (
          stage === "Active" ||
          stage === "10-20%" ||
          stage === "20-60%" ||
          stage === "20" ||
          stage === "20-60" ||
          (stage.startsWith("10") && stage.includes("20")) ||
          stage.startsWith("20") ||
          stage.includes("60")
        ) {
          isPre10 = false;
        } else {
          isPre10 = true;
        }
      } catch {
        /* default Pre 10 */
      }
      const audience = String(req.query.audience || "").trim().toLowerCase();
      const forCustomer = audience === "customer" || String(req.query.internal || "").trim() === "0";
      const forCrm = audience === "crm";
      const noteViewer = await getUserFromSession(req);
      const includeInternalNotes = !forCustomer && noteViewer != null;
      const presentVersions = <T extends { id?: number; internalNote?: string }>(rows: T[]) =>
        includeInternalNotes
          ? rows
          : rows.map(({ internalNote: _note, id: _id, ...rest }) => rest as T);
      if (forCustomer && versions.length > 0) {
        const sameQuote = versions.filter((v) => Number(v.quoteId) === seed);
        const poolRows = sameQuote.length > 0 ? sameQuote : versions;
        if (sharedVersionNumber != null) {
          const match = poolRows.filter((v) => Number(v.versionNumber) === sharedVersionNumber);
          versions = match.length > 0 ? [match[match.length - 1]] : [poolRows[poolRows.length - 1]];
        } else {
          versions = [poolRows[poolRows.length - 1]];
        }
      }
      if (forCrm) {
        const qid = crmSharedQuoteId ?? seed;
        const newestDiscountVer = await latestQuoteDiscountVersionNumber(pool, qid);
        const allVerNums = versions
          .map((v) => Number(v.versionNumber))
          .filter((n) => Number.isFinite(n) && n > 0);
        crmVisibleVersionNumbers = parseCrmVisibleVersionNumbers(
          mergeCrmVisibleVersionNumbers(
            crmVisibleVersionNumbers,
            crmSharedVersionNumber,
            sharedVersionNumber,
            newestDiscountVer,
            ...allVerNums,
          ),
        );
        versions.sort(
          (a, b) =>
            Number(a.versionNumber ?? 0) - Number(b.versionNumber ?? 0) ||
            new Date(String(a.createdAt)).getTime() - new Date(String(b.createdAt)).getTime(),
        );
      }
      if (versions.length === 0) {
        res.json({
          leadId,
          versions: forCrm ? [] : [{ quoteId: seed, createdAt: new Date().toISOString() }],
          sharedVersionNumber,
          crmSharedVersionNumber,
          crmSharedQuoteId,
          crmVisibleVersionNumbers,
          isPre10,
        });
        return;
      }
      const activeQuoteId = crmSharedQuoteId ?? seed;
      const newestDiscountVer = await latestQuoteDiscountVersionNumber(pool, activeQuoteId);
      const crmActiveVersionNumber = Math.max(
        crmSharedVersionNumber ?? 0,
        sharedVersionNumber ?? 0,
        newestDiscountVer ?? 0,
      );
      const crmPinned =
        crmSharedVersionNumber != null && crmSharedVersionNumber > 0 ? crmSharedVersionNumber : null;
      res.json({
        leadId,
        versions: presentVersions(versions),
        sharedVersionNumber,
        crmSharedVersionNumber: crmPinned,
        crmActiveVersionNumber: crmActiveVersionNumber > 0 ? crmActiveVersionNumber : null,
        crmSharedVersionPinned: crmPinned,
        crmSharedQuoteId,
        crmVisibleVersionNumbers,
        isPre10,
      });
    } catch (err) {
      console.error("public quote-revisions error", err);
      res.status(500).json({ message: asErrorMessage(err) });
    }
  });

  // Public share: quote by ID (no app-session auth). Must be registered BEFORE `/quotes/:projectId`
  // or Express will treat "share" as a project id.
  const handlePublicQuoteView = async (req: Request, res: Response): Promise<void> => {
    try {
      const quoteId = String(req.params.quoteId || "").trim();
      if (!quoteId) {
        res.status(400).json({ message: "quoteId is required" });
        return;
      }

      let snapshotPayload: Record<string, unknown> | null = null;
      let hubMetaForQuote: Record<string, unknown> = {};
      let liveQuoteKey = quoteId;
      const snapshotQid = Number(quoteId);
      const audience = String(req.query.audience || "").trim().toLowerCase();
      const crmAudience = audience === "crm";
      const internalView =
        String(req.query.internal || "").trim() === "1" ||
        audience === "internal";
      if (Number.isFinite(snapshotQid) && snapshotQid > 0) {
        let resolvedQid = snapshotQid;
        let pre10CustomerVersion: number | undefined;
        if (!internalView && !crmAudience) {
          const pre10Selected = await resolvePre10CustomerQuote(snapshotQid);
          if (pre10Selected) {
            resolvedQid = pre10Selected.quoteId;
            pre10CustomerVersion = pre10Selected.versionNumber;
            liveQuoteKey = String(pre10Selected.quoteId);
          }
        }
        if (crmAudience) {
          try {
            const [crmRows] = await pool.query(
              `SELECT lead_id AS leadId, crm_shared_quote_id AS crmQuoteId, crm_shared_version_number AS crmVersion
               FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1`,
              [snapshotQid],
            );
            let crm = (crmRows as { leadId?: unknown; crmQuoteId?: unknown; crmVersion?: unknown }[])[0];
            if (!crm?.crmQuoteId) {
              const [byLead] = await pool.query(
                `SELECT s.lead_id AS leadId, s.crm_shared_quote_id AS crmQuoteId, s.crm_shared_version_number AS crmVersion
                 FROM lead_prolance_quote_snapshots s
                 WHERE s.lead_id = (SELECT lead_id FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1)
                   AND s.crm_shared_quote_id IS NOT NULL AND s.crm_shared_quote_id > 0
                 ORDER BY s.id DESC LIMIT 1`,
                [snapshotQid],
              );
              crm = (byLead as { leadId?: unknown; crmQuoteId?: unknown; crmVersion?: unknown }[])[0];
            }
            const crmQid = crm?.crmQuoteId != null ? Number(crm.crmQuoteId) : NaN;
            if (Number.isFinite(crmQid) && crmQid > 0) {
              resolvedQid = crmQid;
            } else {
              const leadIdForStage = crm?.leadId != null ? Number(crm.leadId) : NaN;
              let pre10 = true;
              if (Number.isFinite(leadIdForStage) && leadIdForStage > 0) {
                try {
                  const [st] = await pool.query(
                    `SELECT project_stage AS projectStage FROM leads WHERE id = ? LIMIT 1`,
                    [leadIdForStage],
                  );
                  const stage = String((st as { projectStage?: unknown }[])[0]?.projectStage || "").trim();
                  pre10 = !(
                    stage === "Active" ||
                    stage === "10-20%" ||
                    stage === "20-60%" ||
                    (stage.startsWith("10") && stage.includes("20")) ||
                    stage.startsWith("20") ||
                    stage.includes("60")
                  );
                  if (!stage || stage === "Inactive" || stage === "Pre 10%") pre10 = true;
                } catch {
                  pre10 = true;
                }
              }
              if (pre10) {
                res.status(404).json({ message: "Designer has not selected a quote version for CRM yet" });
                return;
              }
            }
          } catch (crmErr) {
            console.error("crm audience quote resolve error", crmErr);
            res.status(404).json({ message: "Designer has not selected a quote version for CRM yet" });
            return;
          }
        }
        try {
          const [rows] = await pool.query(
            "SELECT payload_json FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1",
            [resolvedQid],
          );
          const row = (rows as { payload_json?: unknown }[])[0];
          snapshotPayload = parseSnapshotJson(row?.payload_json);
        } catch (snapErr) {
          console.error("quote snapshot read error", snapErr);
        }
        const resolvedViewVer = await resolveQuoteViewVersion(pool, resolvedQid, {
          audience: req.query.audience,
          internal: req.query.internal,
          version: req.query.version,
          leadId: req.query.leadId,
        });
        hubMetaForQuote = await loadHubDiscountMetaForQuote(pool, resolvedQid, {
          applySharedVersion: !internalView && !crmAudience && pre10CustomerVersion == null,
          forceSharedVersion: resolvedViewVer ?? pre10CustomerVersion,
        });
        if (!payloadHasHubDiscount(hubMetaForQuote) && !hubDiscountMetaIsExplicit(hubMetaForQuote) && snapshotPayload) {
          const snapMeta = extractHubDiscountMeta(snapshotPayload);
          if (payloadHasHubDiscount(snapMeta)) hubMetaForQuote = snapMeta;
        }
      }

      const finalizePublicQuotePayload = (base: Record<string, unknown>): Record<string, unknown> => {
        if (!payloadHasHubDiscount(hubMetaForQuote) && !hubDiscountMetaIsExplicit(hubMetaForQuote)) return base;
        const snapForOverlay =
          snapshotPayload != null
            ? applyHubDiscountMetaToPayload(snapshotPayload, hubMetaForQuote)
            : applyHubDiscountMetaToPayload(base, hubMetaForQuote);
        const withHub = applyHubDiscountMetaToPayload(
          snapshotPayload != null ? applyHubDiscountOverlay(base, snapForOverlay) : base,
          hubMetaForQuote,
        );
        const payable = extractTotalPayableAmount(withHub);
        if (payable == null) return withHub;
        return applyHubDiscountMetaToPayload(
          { ...withHub, totalPayableAmount: payable, finalTotalPrice: payable },
          hubMetaForQuote,
        );
      };

      // Prefer a full Hub snapshot (rooms + saved discount). A hub-only / empty
      // snapshot must not hide live Prolance rooms on refresh.
      if (
        snapshotPayload &&
        quoteSnapshotHasLineItems(snapshotPayload) &&
        (payloadHasHubDiscount(hubMetaForQuote) || hubDiscountMetaIsExplicit(hubMetaForQuote))
      ) {
        const response = finalizePublicQuotePayload(snapshotPayload);
        res.setHeader("X-Quote-Data-Source", "snapshot-hub-discount");
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        send(res, 200, response);
        return;
      }

      const apiKey = readApiKey(req);
      if (!apiKey) {
        if (snapshotPayload) {
          send(res, 200, finalizePublicQuotePayload(snapshotPayload));
          return;
        }
        res.status(500).json({ message: "Origin API key is not configured" });
        return;
      }

      const username = asString(envTrim("PROLANCE_USERNAME"));
      const password = asString(envTrim("PROLANCE_PASSWORD"));
      if (!username || !password) {
        if (snapshotPayload) {
          send(res, 200, finalizePublicQuotePayload(snapshotPayload));
          return;
        }
        res.status(500).json({ message: "Prolance API credentials are not configured" });
        return;
      }

      let livePayload: Record<string, unknown> | null = null;

      try {
        const tokenResp = await proxiedFetch({
          method: "POST",
          path: "/token",
          asForm: true,
          body: { grant_type: "password", username, password },
        });
        if (tokenResp.status >= 200 && tokenResp.status < 300 && tokenResp.data && typeof tokenResp.data === "object") {
          const tokenObj = tokenResp.data as Record<string, unknown>;
          const token = asString(tokenObj.access_token) || asString(tokenObj.accessToken) || asString(tokenObj.token);
          const loginID = asString(envTrim("PROLANCE_PARTNER_LOGIN_ID"));
          const partnerPassword = asString(envTrim("PROLANCE_PARTNER_PASSWORD"));

          if (token && loginID && partnerPassword) {
            const partnerResp = await proxiedFetch({
              method: "POST",
              path: "/Origin/Partners/LoginAPI",
              token,
              includeOriginApiHeaders: true,
              apiKey,
              body: { LoginID: loginID, Password: partnerPassword, LoginFrom: 1 },
            });
            if (
              partnerResp.status >= 200 &&
              partnerResp.status < 300 &&
              partnerResp.data &&
              typeof partnerResp.data === "object"
            ) {
              const partnerRoot = partnerResp.data as Record<string, unknown>;
              const partnerData =
                Array.isArray(partnerRoot.data) && partnerRoot.data[0] && typeof partnerRoot.data[0] === "object"
                  ? (partnerRoot.data[0] as Record<string, unknown>)
                  : {};
              const originSessionId =
                asString(partnerData.sessionID) ||
                asString(partnerData.sessionId) ||
                asString(partnerData.originSessionID) ||
                asString(partnerData.originSessionId);

              if (originSessionId) {
                let fullDetails = await proxiedFetch({
                  method: "GET",
                  path: `/Origin/Quotes/FullDetails/${pathSegment(liveQuoteKey)}`,
                  token,
                  originSessionId,
                  includeOriginApiHeaders: true,
                  apiKey,
                });
                if (fullDetails.status === 401) {
                  fullDetails = await proxiedFetch({
                    method: "GET",
                    path: `/Origin/Quotes/FullDetails/${pathSegment(liveQuoteKey)}`,
                    token: null,
                    originSessionId,
                    includeOriginApiHeaders: true,
                    apiKey,
                  });
                }

                if (
                  fullDetails.status >= 200 &&
                  fullDetails.status < 300 &&
                  fullDetails.data &&
                  typeof fullDetails.data === "object"
                ) {
                  const fullRoot = fullDetails.data as Record<string, unknown>;
                  const fullData =
                    fullRoot.data && typeof fullRoot.data === "object"
                      ? (fullRoot.data as Record<string, unknown>)
                      : fullRoot;
                  const projectIdRaw = fullData.projectID ?? fullData.projectId;
                  const projectId =
                    typeof projectIdRaw === "number" && Number.isFinite(projectIdRaw)
                      ? String(projectIdRaw)
                      : asString(projectIdRaw);

                  if (projectId) {
                    let quotesResp = await proxiedFetch({
                      method: "GET",
                      path: `/Origin/Quotes/${pathSegment(projectId)}`,
                      token,
                      originSessionId,
                      includeOriginApiHeaders: true,
                      apiKey,
                    });
                    if (quotesResp.status === 401) {
                      quotesResp = await proxiedFetch({
                        method: "GET",
                        path: `/Origin/Quotes/${pathSegment(projectId)}`,
                        token: null,
                        originSessionId,
                        includeOriginApiHeaders: true,
                        apiKey,
                      });
                    }
                    if (
                      quotesResp.status >= 200 &&
                      quotesResp.status < 300 &&
                      quotesResp.data &&
                      typeof quotesResp.data === "object"
                    ) {
                      const quotesRoot = quotesResp.data as Record<string, unknown>;
                      const quoteList = Array.isArray(quotesRoot.data) ? quotesRoot.data : [];
                      const matchedQuote = quoteList.find((q) => {
                        if (!q || typeof q !== "object") return false;
                        const qo = q as Record<string, unknown>;
                        const qid = qo.quoteID ?? qo.quoteId ?? qo.quotationId ?? qo.quotationID;
                        return String(qid ?? "") === String(liveQuoteKey);
                      });
                      if (matchedQuote && typeof matchedQuote === "object") {
                        livePayload = mergeFullDetailsWithSummaryQuote(
                          fullRoot,
                          fullData,
                          matchedQuote as Record<string, unknown>,
                        );
                      } else {
                        livePayload = fullRoot;
                      }
                    } else {
                      livePayload = fullRoot;
                    }
                  } else {
                    livePayload = fullRoot;
                  }
                }
              }
            }
          }
        }
      } catch (liveErr) {
        console.error("live prolance quote fetch error", liveErr);
      }

      if (livePayload) {
        const response = finalizePublicQuotePayload(livePayload);
        res.setHeader("X-Quote-Data-Source", "prolance-live");
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        send(res, 200, response);
        return;
      }

      if (snapshotPayload) {
        const response = finalizePublicQuotePayload(snapshotPayload);
        res.setHeader("X-Quote-Data-Source", "snapshot-fallback");
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        send(res, 200, response);
        return;
      }

      res.status(404).json({ message: "Quote not found" });
    } catch (err) {
      console.error("prolance public quote view fetch error", err);
      res.status(500).json({ message: asErrorMessage(err) });
    }
  };

  app.get(`${TEST_PREFIX}/quotes/share/:quoteId`, handlePublicQuoteView);
  app.get(`${TEST_PREFIX}/public/quotes/view/:quoteId`, handlePublicQuoteView);

  app.get(`${TEST_PREFIX}/public/quotes/:quoteId/hub-discount`, async (req: Request, res: Response): Promise<void> => {
    const quoteId = Number(String(req.params.quoteId || "").trim());
    if (!Number.isFinite(quoteId) || quoteId < 1) {
      res.status(400).json({ message: "Invalid quoteId" });
      return;
    }
    try {
      const audience = String(req.query.audience || "").trim().toLowerCase();
      const crmView = audience === "crm";
      const internalView =
        String(req.query.internal || "").trim() === "1" ||
        audience === "internal";
      const pre10Selected = !internalView && !crmView ? await resolvePre10CustomerQuote(quoteId) : null;
      const resolvedQid = pre10Selected?.quoteId ?? quoteId;
      const resolvedViewVer = await resolveQuoteViewVersion(pool, resolvedQid, {
        audience: req.query.audience,
        internal: req.query.internal,
        version: req.query.version,
        leadId: req.query.leadId,
      });
      let snapshotPayload: Record<string, unknown> | null = null;
      try {
        const [rows] = await pool.query(
          "SELECT payload_json FROM lead_prolance_quote_snapshots WHERE quote_id = ? LIMIT 1",
          [resolvedQid],
        );
        snapshotPayload = parseSnapshotJson((rows as { payload_json?: unknown }[])[0]?.payload_json);
      } catch {
        snapshotPayload = null;
      }
      let discount = await loadHubDiscountMetaForQuote(pool, resolvedQid, {
        applySharedVersion: !internalView && !crmView && pre10Selected == null,
        forceSharedVersion: resolvedViewVer ?? pre10Selected?.versionNumber,
      });
      if (!payloadHasHubDiscount(discount) && !hubDiscountMetaIsExplicit(discount) && snapshotPayload) {
        const snapMeta = extractHubDiscountMeta(snapshotPayload);
        if (payloadHasHubDiscount(snapMeta)) discount = snapMeta;
      }
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.json({ ok: true, discount });
    } catch (err) {
      console.error("public hub-discount error", err);
      res.status(500).json({ message: asErrorMessage(err) });
    }
  });

  // Collection: GET {{base_url}}/Origin/Quotes/{{project_id}}
  app.get(`${TEST_PREFIX}/quotes/:projectId`, async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      const token = readToken(req);
      const originSessionId = readOriginSessionId(req);
      const apiKey = readApiKey(req);
      if (!token) return res.status(400).json({ message: "token is required" });
      if (!originSessionId) return res.status(400).json({ message: "OriginSessionID is required" });
      if (!apiKey) return res.status(400).json({ message: "Origin API key is required" });

      let upstream = await proxiedFetch({
        method: "GET",
        path: `/Origin/Quotes/${pathSegment(req.params.projectId)}`,
        token,
        originSessionId,
        includeOriginApiHeaders: true,
        apiKey,
      });
      if (upstream.status === 401) {
        upstream = await proxiedFetch({
          method: "GET",
          path: `/Origin/Quotes/${pathSegment(req.params.projectId)}`,
          token: null,
          originSessionId,
          includeOriginApiHeaders: true,
          apiKey,
        });
      }
      if (upstream && upstream.status >= 200 && upstream.status < 300 && upstream.data) {
        upstream = { status: upstream.status, data: preferLatestProlanceQuotesEnvelope(upstream.data) };
      }
      if (!upstream || upstream.status < 200 || upstream.status >= 300) {
        if (upstream?.status === 401) {
          const debug = {
            upstreamUrl: `${baseUrl()}/Origin/Quotes/${pathSegment(req.params.projectId)}`,
            projectId: String(req.params.projectId || ""),
            sentHeaders: {
              Authorization: token ? `Bearer ${maskValue(token, 8, 6)}` : "(missing)",
              OriginSessionID: maskValue(originSessionId, 10, 8),
              OriginAPIKey: maskValue(apiKey, 8, 6),
              NoEncryption: envTrim("PROLANCE_NO_ENCRYPTION") || "1",
            },
            retries: ["with_bearer", "without_bearer"],
          };
          if (upstream.data && typeof upstream.data === "object") {
            return res.status(401).json({ ...(upstream.data as Record<string, unknown>), debug });
          }
          return res.status(401).json({ message: "Authorization has been denied for this request.", upstream: upstream.data, debug });
        }
        return send(res, upstream.status, upstream.data);
      }

      // If this response has only quote metadata, auto-hydrate with FullDetails.
      if (!hasDetailedQuoteData(upstream.data)) {
        const quoteId = extractQuoteIdFromResponse(upstream.data);
        if (quoteId) {
          let fullDetails = await proxiedFetch({
            method: "GET",
            path: `/Origin/Quotes/FullDetails/${pathSegment(quoteId)}`,
            token,
            originSessionId,
            includeOriginApiHeaders: true,
            apiKey,
          });
          if (fullDetails.status === 401) {
            fullDetails = await proxiedFetch({
              method: "GET",
              path: `/Origin/Quotes/FullDetails/${pathSegment(quoteId)}`,
              token: null,
              originSessionId,
              includeOriginApiHeaders: true,
              apiKey,
            });
          }
          if (fullDetails.status >= 200 && fullDetails.status < 300) {
            return send(res, fullDetails.status, fullDetails.data);
          }
          if (fullDetails.status === 401) {
            const debug = {
              upstreamUrl: `${baseUrl()}/Origin/Quotes/FullDetails/${pathSegment(quoteId)}`,
              quoteId: String(quoteId),
              sentHeaders: {
                Authorization: token ? `Bearer ${maskValue(token, 8, 6)}` : "(missing)",
                OriginSessionID: maskValue(originSessionId, 10, 8),
                OriginAPIKey: maskValue(apiKey, 8, 6),
                NoEncryption: envTrim("PROLANCE_NO_ENCRYPTION") || "1",
              },
              retries: ["with_bearer", "without_bearer"],
            };
            if (fullDetails.data && typeof fullDetails.data === "object") {
              return res.status(401).json({ ...(fullDetails.data as Record<string, unknown>), debug });
            }
            return res.status(401).json({ message: "Authorization has been denied for this request.", upstream: fullDetails.data, debug });
          }
        }
      }

      return send(res, upstream.status, upstream.data);
    } catch (err) {
      console.error("prolance quotes fetch error", err);
      return res.status(500).json({ message: asErrorMessage(err) });
    }
  });

  // Collection: GET {{base_url}}/Origin/Quotes/FullDetails/{{quote_id}}
  app.get(`${TEST_PREFIX}/quotes/full-details/:quoteId`, async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      const token = readToken(req);
      const originSessionId = readOriginSessionId(req);
      const apiKey = readApiKey(req);
      if (!token) return res.status(400).json({ message: "token is required" });
      if (!originSessionId) return res.status(400).json({ message: "OriginSessionID is required" });
      if (!apiKey) return res.status(400).json({ message: "Origin API key is required" });

      let upstream = await proxiedFetch({
        method: "GET",
        path: `/Origin/Quotes/FullDetails/${pathSegment(req.params.quoteId)}`,
        token,
        originSessionId,
        includeOriginApiHeaders: true,
        apiKey,
      });
      if (upstream.status === 401) {
        upstream = await proxiedFetch({
          method: "GET",
          path: `/Origin/Quotes/FullDetails/${pathSegment(req.params.quoteId)}`,
          token: null,
          originSessionId,
          includeOriginApiHeaders: true,
          apiKey,
        });
      }
      if (upstream.status === 401) {
        const debug = {
          upstreamUrl: `${baseUrl()}/Origin/Quotes/FullDetails/${pathSegment(req.params.quoteId)}`,
          quoteId: String(req.params.quoteId || ""),
          sentHeaders: {
            Authorization: token ? `Bearer ${maskValue(token, 8, 6)}` : "(missing)",
            OriginSessionID: maskValue(originSessionId, 10, 8),
            OriginAPIKey: maskValue(apiKey, 8, 6),
            NoEncryption: envTrim("PROLANCE_NO_ENCRYPTION") || "1",
          },
          retries: ["with_bearer", "without_bearer"],
        };
        if (upstream.data && typeof upstream.data === "object") {
          return res.status(401).json({ ...(upstream.data as Record<string, unknown>), debug });
        }
        return res.status(401).json({ message: "Authorization has been denied for this request.", upstream: upstream.data, debug });
      }
      return send(res, upstream.status, upstream.data);
    } catch (err) {
      console.error("prolance quote full-details fetch error", err);
      return res.status(500).json({ message: asErrorMessage(err) });
    }
  });

  // Sales closure / design module: latest quotation + milestone collection amounts.
  app.get("/api/sales-closure/lead/:leadId/quote-payment-summary", async (req: Request, res: Response) => {
    const leadId = Number(req.params.leadId);
    if (!Number.isFinite(leadId) || leadId < 1) {
      return res.status(400).json({ message: "Invalid leadId" });
    }

    try {
      const [leadRows] = await pool.query(`SELECT payload FROM leads WHERE id = ? LIMIT 1`, [leadId]);
      const lead = (leadRows as { payload?: unknown }[])[0];
      if (!lead) return res.status(404).json({ message: "Lead not found" });

      const breakdown = await resolveLeadMilestonePaymentBreakdown(pool, leadId);
      if (!breakdown) {
        // Soft empty response — Pre 10% leads often have no quote yet; avoid noisy 404s in the browser.
        return res.json({
          ok: false,
          leadId,
          message: "No Prolance project or quotation found for this lead yet",
        });
      }

      const remainingFor10Percent = breakdown.amountToCollect10;

      return res.json({
        ok: true,
        leadId,
        quoteId: breakdown.quoteId,
        quoteNum: breakdown.quoteNum,
        totalPayableAmount: breakdown.totalPayableAmount,
        tenPercentAmount: breakdown.tenPercentAmount,
        twentyPercentTarget: breakdown.twentyPercentTarget,
        sixtyPercentTarget: breakdown.sixtyPercentTarget,
        fortyPercentAmount: breakdown.fortyPercentAmount,
        totalPaidCumulative: breakdown.totalPaidCumulative,
        totalPaidToward10Percent: breakdown.totalPaidToward10Percent,
        totalPaidToward40Percent: breakdown.totalPaidToward40Percent,
        previousTenPercentTarget: breakdown.previousTenPercentTarget,
        previousTwentyPercentTarget: breakdown.previousTwentyPercentTarget,
        previousSixtyPercentTarget: breakdown.previousSixtyPercentTarget,
        previousFortyPercentTarget: breakdown.previousFortyPercentTarget,
        quotationTotalAtLastPayment: breakdown.quotationTotalAtLastPayment,
        amountToCollect10: breakdown.amountToCollect10,
        amountToCollect40: breakdown.amountToCollect40,
        design10Collected: breakdown.design10Collected,
        design10Target: breakdown.design10Target,
        design10PercentPaid: breakdown.design10PercentPaid,
        design40Collected: breakdown.design40Collected,
        design40Target: breakdown.design40Target,
        design40PercentPaid: breakdown.design40PercentPaid,
        design10Complete: breakdown.design10Complete,
        design40Complete: breakdown.design40Complete,
        quoteRevisionTopUp10: breakdown.quoteRevisionTopUp10,
        quoteRevisionTopUp40: breakdown.quoteRevisionTopUp40,
        remainingAfterTwentyPercent: breakdown.remainingAfterTwentyPercent,
        remainingAfterSixtyPercent: breakdown.remainingAfterSixtyPercent,
        remainingFor10Percent,
      });
    } catch (err) {
      console.error("sales-closure quote-payment-summary error", err);
      return res.status(500).json({ message: asErrorMessage(err) });
    }
  });
}
