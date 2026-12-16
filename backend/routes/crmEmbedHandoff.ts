import type { Express, Request, Response } from "express";

type SessionUser = {
  id: number;
  email: string;
  name: string;
  role: string;
};

type Deps = {
  getUserFromSession: (req: Request) => Promise<SessionUser | null>;
};

export type CrmEmbedHandoffPayload = {
  crm_token: string;
  crm_token_expires_at?: string;
  crm_role?: string;
  crm_user_name?: string;
  crm_login_username?: string;
  crm_user_id?: string | number;
  crm_active_module?: string;
  /** CRM may use this to lock edits when opened from Design Module. */
  design_module_embed?: boolean;
  design_module_access?: "view";
  design_module_chromeless?: boolean;
};

function normalizeCrmRole(raw: unknown): string {
  const role = String(raw || "ADMIN")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  return role || "ADMIN";
}

export function crmBookingTokenViewUrl(): string {
  const raw = (
    process.env.CRM_BOOKING_TOKEN_URL ||
    process.env.CRM_FRONTEND_URL ||
    `${DEFAULT_CRM_BOOKING_ORIGIN}/booking-token`
  ).trim();
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    url.searchParams.set("source", "design_module");
    url.searchParams.set("access", "view");
    url.searchParams.set("embed", "1");
    url.searchParams.set("chromeless", "1");
    return url.toString();
  } catch {
    return `${DEFAULT_CRM_BOOKING_ORIGIN}/booking-token?source=design_module&access=view&embed=1&chromeless=1`;
  }
}

let cachedServiceHandoff: CrmEmbedHandoffPayload | null = null;
let cachedServiceHandoffAt = 0;
const HANDOFF_CACHE_MS = 10 * 60 * 1000;

const DEFAULT_CRM_BOOKING_ORIGIN = "https://crm-inceneration.vercel.app";
const DEFAULT_HUB_API_BASE = "https://hows.hubinterior.com";

export function canRequestCrmEmbed(role: string) {
  const r = role.toLowerCase();
  return r === "admin" || r === "territorial_design_manager";
}

export function hubApiBaseUrl(): string {
  return String(process.env.HUB_API_BASE_URL || "https://hows.hubinterior.com").replace(/\/+$/, "");
}

/** Hub / CRM bearer token from ERP_USERNAME + ERP_PASSWORD (cached). */
export async function getHubCrmServiceToken(): Promise<string | null> {
  const handoff = await loginWithEnvErpCredentials();
  return handoff?.crm_token?.trim() || null;
}

export function crmBookingTokenOrigin(): string {
  const raw = (
    process.env.CRM_BOOKING_TOKEN_URL ||
    process.env.CRM_FRONTEND_URL ||
    process.env.NEXT_PUBLIC_CRM_BOOKING_TOKEN_URL ||
    `${DEFAULT_CRM_BOOKING_ORIGIN}/booking-token`
  ).trim();
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return url.origin;
  } catch {
    return DEFAULT_CRM_BOOKING_ORIGIN;
  }
}

function hubAuthBases(): string[] {
  const configured = String(
    process.env.HUB_API_BASE_URL || process.env.CRM_HUB_API_BASE_URL || DEFAULT_HUB_API_BASE,
  )
    .trim()
    .replace(/\/+$/, "");

  const extras = [process.env.ERP_BASE_URL, process.env.CRM_CALLBACK_BASE_URL]
    .map((b) => String(b || "").trim().replace(/\/+$/, ""))
    .filter((b) => b && !b.includes("localhost"));

  return Array.from(
    new Set([configured, DEFAULT_HUB_API_BASE, "https://api.hubinterior.com", ...extras]),
  );
}

function authPathsForBase(base: string): string[] {
  if (base.includes("hows.hubinterior.com")) {
    return ["/api/auth/login"];
  }
  return ["/api/auth/login", "/api/auth/signin"];
}

function pickCrmTokenFromJson(data: Record<string, unknown>): string | null {
  const nested =
    data.data && typeof data.data === "object" && !Array.isArray(data.data)
      ? (data.data as Record<string, unknown>)
      : null;
  const sources = [data, nested].filter(Boolean) as Record<string, unknown>[];
  for (const src of sources) {
    for (const key of ["crm_token", "crmToken", "token", "accessToken", "jwt"] as const) {
      const s = String(src[key] ?? "").trim();
      if (s) return s;
    }
  }
  return null;
}

function pickExpiresFromJson(data: Record<string, unknown>): string | undefined {
  const nested =
    data.data && typeof data.data === "object" && !Array.isArray(data.data)
      ? (data.data as Record<string, unknown>)
      : null;
  const sources = [data, nested].filter(Boolean) as Record<string, unknown>[];
  for (const src of sources) {
    for (const key of ["crm_token_expires_at", "crmTokenExpiresAt", "expiresAt", "expiry"] as const) {
      const s = String(src[key] ?? "").trim();
      if (s) return s;
    }
  }
  return undefined;
}

function pickUserId(value: unknown): string | number | undefined {
  if (value == null) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const s = String(value).trim();
  return s || undefined;
}

/** CRM iframe session — Hub login via ERP_USERNAME / ERP_PASSWORD (same as CRM Sales login). */
async function loginWithEnvErpCredentials(): Promise<CrmEmbedHandoffPayload | null> {
  const now = Date.now();
  if (cachedServiceHandoff && now - cachedServiceHandoffAt < HANDOFF_CACHE_MS) {
    return cachedServiceHandoff;
  }

  const username = String(process.env.ERP_USERNAME || "").trim();
  const password = String(process.env.ERP_PASSWORD || "").trim();
  if (!username || !password) {
    console.warn("[crm-embed-handoff] ERP_USERNAME / ERP_PASSWORD missing in backend .env");
    return null;
  }

  const bodies = [{ username, password }];

  for (const base of hubAuthBases()) {
    for (const path of authPathsForBase(base)) {
      for (const body of bodies) {
        try {
          const res = await fetch(`${base}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(20_000),
          });
          const text = await res.text().catch(() => "");
          let data: Record<string, unknown> = {};
          try {
            data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            data = {};
          }

          if (!res.ok) {
            console.warn(
              `[crm-embed-handoff] ${base}${path} HTTP ${res.status}`,
              text.slice(0, 240),
            );
            continue;
          }

          if (data.success === false) {
            console.warn(`[crm-embed-handoff] ${base}${path} rejected:`, text.slice(0, 240));
            continue;
          }

          const crm_token = pickCrmTokenFromJson(data);
          if (!crm_token) {
            console.warn(`[crm-embed-handoff] ${base}${path} OK but no token in body`);
            continue;
          }

          const userObj =
            data.user && typeof data.user === "object"
              ? (data.user as Record<string, unknown>)
              : data.data &&
                  typeof data.data === "object" &&
                  (data.data as Record<string, unknown>).user &&
                  typeof (data.data as Record<string, unknown>).user === "object"
                ? ((data.data as Record<string, unknown>).user as Record<string, unknown>)
                : {};

          const handoff: CrmEmbedHandoffPayload = {
            crm_token,
            crm_token_expires_at: pickExpiresFromJson(data) || String(data.expiresAt || "").trim() || undefined,
            crm_role: normalizeCrmRole(userObj.role),
            crm_user_name:
              String(userObj.username || userObj.name || username).trim() || username,
            crm_login_username:
              String(userObj.email || userObj.username || username).trim() || username,
            crm_user_id: pickUserId(userObj.id ?? data.userId),
            crm_active_module: "crm",
            design_module_embed: true,
            design_module_access: "view",
            design_module_chromeless: true,
          };

          cachedServiceHandoff = handoff;
          cachedServiceHandoffAt = now;
          console.info(`[crm-embed-handoff] CRM session ready via ${base}${path}`);
          return handoff;
        } catch (err) {
          console.warn(
            `[crm-embed-handoff] ${base}${path} failed:`,
            (err as Error)?.message || err,
          );
        }
      }
    }
  }

  cachedServiceHandoff = null;
  cachedServiceHandoffAt = 0;
  return null;
}

export async function buildCrmEmbedHandoff(): Promise<CrmEmbedHandoffPayload | null> {
  return loginWithEnvErpCredentials();
}

export function registerCrmEmbedHandoffRoutes(app: Express, deps: Deps) {
  app.get("/api/crm/booking-token-embed-handoff", async (req: Request, res: Response) => {
    const user = await deps.getUserFromSession(req);
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    if (!canRequestCrmEmbed(user.role)) {
      return res.status(403).json({ message: "Only Admin or TDM can open CRM Booking Token embed" });
    }

    try {
      const handoff = await buildCrmEmbedHandoff();
      const crmOrigin = crmBookingTokenOrigin();
      if (!handoff?.crm_token) {
        return res.status(502).json({
          message:
            "Could not sign into CRM for the embed. Set HUB_API_BASE_URL=https://hows.hubinterior.com and valid ERP_USERNAME / ERP_PASSWORD (same CRM Sales login) in backend/.env.",
          crmOrigin,
          bookingTokenUrl: crmBookingTokenViewUrl(),
        });
      }
      return res.status(200).json({
        handoff,
        crmOrigin,
        bookingTokenUrl: crmBookingTokenViewUrl(),
      });
    } catch (err) {
      console.error("[crm-embed-handoff]", err);
      return res.status(500).json({ message: "Failed to build CRM embed handoff" });
    }
  });
}