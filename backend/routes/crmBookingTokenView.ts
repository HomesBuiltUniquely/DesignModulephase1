import type { Express, Request, Response } from "express";
import {
  canRequestCrmEmbed,
  getHubCrmServiceToken,
  hubApiBaseUrl,
} from "./crmEmbedHandoff";

type Deps = {
  getUserFromSession: (req: Request) => Promise<{ role: string } | null>;
};

const ALLOWED_QUERY_KEYS = new Set([
  "page",
  "size",
  "search",
  "listingType",
  "dateRange",
  "sort",
  "dateMode",
  "assigneeFilter",
  "assignee",
  "submittedByRole",
  "submittedFrom",
  "submittedTo",
  "salesManagerId",
  "cancellationStatus",
]);

function buildHubDealsQuery(req: Request): string {
  const params = new URLSearchParams();
  for (const [key, raw] of Object.entries(req.query)) {
    if (!ALLOWED_QUERY_KEYS.has(key)) continue;
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value == null || value === "") continue;
    params.set(key, String(value));
  }
  if (!params.has("page")) params.set("page", "0");
  if (!params.has("size")) params.set("size", "50");
  return params.toString();
}

export function registerCrmBookingTokenViewRoutes(app: Express, deps: Deps) {
  app.get("/api/crm/booking-token/view/deals", async (req: Request, res: Response) => {
    const user = await deps.getUserFromSession(req);
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    if (!canRequestCrmEmbed(user.role)) {
      return res.status(403).json({ message: "Only Admin or TDM can view Booking & Token" });
    }

    try {
      const token = await getHubCrmServiceToken();
      if (!token) {
        return res.status(502).json({
          message:
            "Could not load Booking & Token data. Check ERP_USERNAME, ERP_PASSWORD, and HUB_API_BASE_URL in backend/.env.",
        });
      }

      const qs = buildHubDealsQuery(req);
      const hubUrl = `${hubApiBaseUrl()}/api/crm/booking-token/deals?${qs}`;
      const upstream = await fetch(hubUrl, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(30_000),
      });
      const text = await upstream.text();
      if (!upstream.ok) {
        return res.status(upstream.status).json({
          message: "Hub Booking & Token API error",
          detail: text.slice(0, 500),
        });
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        return res.status(502).json({ message: "Invalid JSON from Hub Booking & Token API" });
      }
      return res.status(200).json(payload);
    } catch (err) {
      console.error("[crm-booking-token-view]", err);
      return res.status(500).json({ message: "Failed to load Booking & Token deals" });
    }
  });

  app.get("/api/crm/booking-token/view/team-roster", async (req: Request, res: Response) => {
    const user = await deps.getUserFromSession(req);
    if (!user) return res.status(401).json({ message: "Unauthorized" });
    if (!canRequestCrmEmbed(user.role)) {
      return res.status(403).json({ message: "Only Admin or TDM can view Booking & Token" });
    }

    try {
      const token = await getHubCrmServiceToken();
      if (!token) {
        return res.status(502).json({
          message: "Could not load team roster. Check ERP_USERNAME / ERP_PASSWORD in backend/.env.",
        });
      }
      const base = hubApiBaseUrl();
      const auth = { Authorization: `Bearer ${token}`, Accept: "application/json" };
      const fetchRole = async (role: string) => {
        const upstream = await fetch(
          `${base}/api/auth/users-by-role?role=${encodeURIComponent(role)}`,
          { headers: auth, signal: AbortSignal.timeout(30_000) },
        );
        if (!upstream.ok) return [];
        const payload = await upstream.json().catch(() => []);
        return Array.isArray(payload) ? payload : [];
      };

      const [managersRaw, executivesRaw] = await Promise.all([
        fetchRole("SALES_MANAGER"),
        fetchRole("SALES_EXECUTIVE"),
      ]);

      const mapUser = (row: Record<string, unknown>) => ({
        id: Number(row.id ?? 0),
        name: String(row.name ?? row.username ?? "").trim() || "User",
        managerId: row.managerId != null ? Number(row.managerId) : null,
      });

      const managers = managersRaw
        .map((row: Record<string, unknown>) => mapUser(row))
        .filter((u: { id: number }) => u.id > 0)
        .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));

      const executives = executivesRaw
        .map((row: Record<string, unknown>) => mapUser(row))
        .filter((u: { id: number }) => u.id > 0)
        .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));

      return res.status(200).json({ managers, executives });
    } catch (err) {
      console.error("[crm-booking-token-view] team-roster", err);
      return res.status(500).json({ message: "Failed to load sales team roster" });
    }
  });
}