/**
 * @file designNotifications.ts
 * @description Centralized notification triggers for the Design Module.
 *
 * All 16 notification events are defined here as individual, named async functions.
 * Each function corresponds to one POST endpoint on the NotifyProject microservice
 * (https://notify.hubinterior.com / NOTIFY_API_URL env var).
 *
 * Usage in server.ts:
 *   import * as notify from "./routes/designNotifications.js";
 *   void notify.leadPre10({ projectId, leadName, ... });
 *
 * All functions are fire-and-forget (never throw) — call them with `void`.
 * Toggle entire system: set HUB_NOTIFY_ENABLED=true|false in .env
 *
 * ─────────────────────────────────────────────────────────────────
 *  #  | Function                   | Notify Endpoint
 * ────|────────────────────────────|────────────────────────────────
 *  01 | leadPre10()                | /v1/design/notifications/lead/pre-10
 *  02 | leadEntered1020()          | /v1/design/notifications/lead/10-20
 *  03 | milestoneCompleted()       | /v1/design/notifications/milestone
 *  04 | paymentRequested()         | /v1/design/notifications/payment/request
 *  05 | paymentStatus()            | /v1/design/notifications/payment/status
 *  06 | dqcRequested()             | /v1/design/notifications/dqc/request
 *  07 | dqcStatus()                | /v1/design/notifications/dqc/status
 *  08 | mmtRequested()             | /v1/design/notifications/mmt/request
 *  09 | mmtAssigned()              | /v1/design/notifications/mmt/assign
 *  10 | mmtDocReady()              | /v1/design/notifications/mmt/doc-ready
 *  11 | meetingScheduled()         | /v1/design/notifications/meeting
 *  12 | designerAssigned()         | /v1/design/notifications/assign/designer
 *  13 | pmAssigned()               | /v1/design/notifications/assign/pm
 *  14 | quoteSaved()               | /v1/design/notifications/quote
 *  15 | p2pCompleted()             | /v1/design/notifications/p2p
 *  16 | pmApprovalStatus()         | /v1/design/notifications/pm/status
 * ─────────────────────────────────────────────────────────────────
 */

import type { Pool } from "mysql2/promise";
import type { Request, Response, Application } from "express";
import type { Server as HttpServer } from "http";
import { WebSocket, WebSocketServer } from "ws";

// ── Database & Audience Configuration ──────────────────────────────────────────

let pool: Pool | null = null;

export function initPool(p: Pool): void {
  pool = p;
}

interface InboxRecipient {
  user_id: number;
  role: string;
}

function parseLeadId(projectId: string): number {
  if (!projectId) return 0;
  if (projectId.startsWith("HUB-")) {
    const idStr = projectId.substring(4);
    const id = Number(idStr);
    return Number.isFinite(id) && id > 0 ? id : 0;
  }
  const id = Number(projectId);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

async function resolveLeadId(projectId: string): Promise<number> {
  const direct = parseLeadId(projectId);
  if (direct > 0) return direct;
  if (!pool || !projectId.trim()) return 0;
  const [rows] = await pool.query(
    "SELECT id FROM leads WHERE pid = ? LIMIT 1",
    [projectId.trim()],
  ) as any[];
  const id = rows?.[0]?.id;
  return id ? Number(id) : 0;
}

function parsePayloadRecord(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* ignore */
    }
  }
  return {};
}

function leadIdFromEventId(eventId: unknown): number {
  const match = String(eventId || "").match(/^design:(\d+):/i);
  if (!match) return 0;
  const id = Number(match[1]);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

/** Ensure inbox rows always carry lead_id for bell → /Leads/:id navigation. */
async function enrichInboxNotification(item: Record<string, unknown>): Promise<void> {
  if (!item || typeof item !== "object") return;

  let leadId = Number(item.lead_id);
  if (Number.isFinite(leadId) && leadId > 0) {
    item.lead_id = leadId;
    return;
  }

  const payload = parsePayloadRecord(item.payload);
  leadId = Number(payload.lead_id ?? payload.leadId ?? payload.design_lead_id);
  if (Number.isFinite(leadId) && leadId > 0) {
    item.lead_id = leadId;
    item.payload = { ...payload, lead_id: leadId };
    return;
  }

  const projectId = String(
    item.project_id || payload.project_id || payload.projectId || payload.pid || "",
  ).trim();
  if (projectId) {
    const resolved = await resolveLeadId(projectId);
    if (resolved > 0) {
      item.lead_id = resolved;
      item.payload = { ...payload, lead_id: resolved };
      return;
    }
  }

  const fromEvent = leadIdFromEventId(item.event_id);
  if (fromEvent > 0) {
    item.lead_id = fromEvent;
    item.payload = { ...payload, lead_id: fromEvent };
  }
}

async function enrichInboxResponse(json: unknown): Promise<void> {
  const list = Array.isArray((json as { data?: unknown })?.data)
    ? ((json as { data: Record<string, unknown>[] }).data)
    : Array.isArray(json)
      ? (json as Record<string, unknown>[])
      : null;
  if (!list?.length) return;
  await Promise.all(list.map((row) => enrichInboxNotification(row)));
}

function buildEventId(type: string, action: string, leadId: number, payload: any): string {
  let suffix = "";
  if (payload) {
    if (payload.slot?.date && payload.slot?.slot_time) {
      suffix = `:${payload.slot.date}:${payload.slot.slot_time}`;
    } else if (payload.meeting_type && payload.slot?.date) {
      suffix = `:${payload.meeting_type}:${payload.slot.date}`;
    } else if (payload.payment_type) {
      suffix = `:${payload.payment_type}`;
    } else if (payload.dqc_round) {
      suffix = `:${payload.dqc_round}`;
    } else if (payload.assignment_type && payload.to_id) {
      suffix = `:${payload.assignment_type}:${payload.to_id}`;
    } else if (payload.quote_id) {
      suffix = `:${payload.quote_id}`;
    } else if (payload.milestone_name) {
      suffix = `:${payload.milestone_name}`;
    }
  }
  const base = `design:${leadId}:${type || ""}:${action || ""}${suffix}`;
  return base.substring(0, 250);
}

function pickPayloadStr(payload: Record<string, unknown>, key: string): string {
  const v = payload?.[key];
  if (v == null || v === "") return "";
  return String(v).trim();
}

function isDqc2Round(type: string, payload: Record<string, unknown>): boolean {
  if (type !== "DQC") return false;
  const round = pickPayloadStr(payload, "dqc_round").toUpperCase();
  return round.includes("2") || round.includes("ROUND_2") || round === "DQC2";
}

function isMmtAssignment(action: string, payload: Record<string, unknown>): boolean {
  const assignmentType = pickPayloadStr(payload, "assignment_type").toUpperCase();
  const kind = pickPayloadStr(payload, "kind").toUpperCase();
  return (
    assignmentType.includes("MMT") ||
    kind.includes("MMT") ||
    kind.includes("D1_MMT") ||
    action === "ASSIGNED"
  );
}

/** D2 milestone onward (index 3+) or D2/MMT/sign-off related payloads. */
function isD2Related(type: string, action: string, payload: Record<string, unknown>): boolean {
  const mmtScope = pickPayloadStr(payload, "mmt_scope").toUpperCase();
  const kind = pickPayloadStr(payload, "kind").toUpperCase();
  const milestoneName = pickPayloadStr(payload, "milestone_name").toUpperCase();
  const milestoneIndex = Number(payload.milestone_index ?? payload.milestoneIndex);
  if (type === "MMT") {
    return mmtScope.includes("D2") || mmtScope.includes("MASKING") || kind.includes("D2");
  }
  if (type === "MILESTONE") {
    return Number.isFinite(milestoneIndex) && milestoneIndex >= 3 || milestoneName.includes("D2");
  }
  if (type === "MEETING") {
    const meetingType = pickPayloadStr(payload, "meeting_type").toLowerCase();
    return (
      meetingType.includes("sign") ||
      meetingType.includes("dqc2") ||
      meetingType.includes("d2") ||
      meetingType.includes("masking") ||
      meetingType.includes("sign-off") ||
      meetingType.includes("signoff") ||
      meetingType.includes("design sign")
    );
  }
  if (type === "PAYMENT") {
    const pt = pickPayloadStr(payload, "payment_type").toUpperCase();
    return pt.includes("40");
  }
  return false;
}

function shouldNotifyPmSpm(
  type: string,
  action: string,
  payload: Record<string, unknown>,
): boolean {
  // SPM/PM do not want meeting notifications
  if (type === "MEETING") return false;
  if (type === "PM" || type === "P2P") return true;
  if (type === "DQC" && isDqc2Round(type, payload)) return true;
  if (type === "ASSIGNMENT" && action === "PM_ASSIGNED") return true;
  return isD2Related(type, action, payload);
}

/** Friendly meeting titles for inbox (First Cut / Material Selection / Sign-Off). */
export function meetingDisplayLabel(meetingType: string): string {
  const t = String(meetingType || "").toLowerCase().replace(/-/g, "_");
  if (t.includes("first_cut") || t.includes("dqc1_first")) {
    return "First Cut Meeting (DQC1)";
  }
  if (t.includes("material") || t.includes("dqc2_material")) {
    return "Material Selection Meeting (DQC2)";
  }
  if (t.includes("signoff") || t.includes("sign_off") || t.includes("design_sign")) {
    return "Design Sign-Off Meeting (40%)";
  }
  return String(meetingType || "Meeting")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function meetingMilestoneContext(meetingType: string): string {
  const t = String(meetingType || "").toLowerCase().replace(/-/g, "_");
  if (t.includes("first_cut") || t.includes("dqc1")) return "DQC1";
  if (t.includes("material") || t.includes("dqc2")) return "DQC2";
  if (t.includes("sign")) return "40_PERCENT";
  return "";
}

export async function resolveNotificationRecipients(args: {
  leadId: number;
  designerId: number | null;
  pmId: number | null;
  notificationType: string;
  notificationAction: string;
  payload: any;
}): Promise<InboxRecipient[]> {
  const recipientsMap = new Map<number, string>();

  if (!pool) {
    console.warn("[notify] database pool not initialized, returning empty recipients");
    return [];
  }

  const payload: Record<string, unknown> =
    args.payload && typeof args.payload === "object" ? args.payload : {};

  const [roleRows] = await pool.query(
    `SELECT id, role FROM users
     WHERE role IN (
       'admin','deputy_general_manager','dgm','territorial_design_manager','design_manager',
       'finance','dqc_manager','dqe','mmt_manager','mmt_executive',
       'project_manager','senior_project_manager','operation_manager'
     )`,
  ) as [{ id: number; role: string }[], unknown];

  const byRole = new Map<string, number[]>();
  for (const row of roleRows) {
    const role = String(row.role || "").toLowerCase();
    if (role === "dgm") {
      const list = byRole.get("deputy_general_manager") || [];
      list.push(Number(row.id));
      byRole.set("deputy_general_manager", list);
    } else {
      const list = byRole.get(role) || [];
      list.push(Number(row.id));
      byRole.set(role, list);
    }
  }

  const add = (userId: number, role: string) => {
    if (!Number.isFinite(userId) || userId <= 0) return;
    if (!recipientsMap.has(userId)) recipientsMap.set(userId, role);
  };

  const allOf = (...roles: string[]) => {
    for (const role of roles) {
      for (const id of byRole.get(role) || []) add(id, role);
    }
  };

  let assignedDesignerId: number | null = args.designerId;
  let assignedPmId: number | null = args.pmId;
  let designManagerId: number | null = null;
  let territorialDesignManagerId: number | null = null;

  if (args.leadId > 0) {
    const [leadRows] = await pool.query(
      `SELECT l.assigned_designer_id, l.assigned_project_manager_id,
              d.design_manager_id, dm.territorial_design_manager_id
       FROM leads l
       LEFT JOIN users d ON d.id = l.assigned_designer_id
       LEFT JOIN users dm ON dm.id = d.design_manager_id
       WHERE l.id = ? LIMIT 1`,
      [args.leadId],
    ) as [Record<string, unknown>[], unknown];

    if (leadRows?.[0]) {
      const row = leadRows[0];
      if (row.assigned_designer_id) assignedDesignerId = Number(row.assigned_designer_id);
      if (row.assigned_project_manager_id) assignedPmId = Number(row.assigned_project_manager_id);
      if (row.design_manager_id) designManagerId = Number(row.design_manager_id);
      if (row.territorial_design_manager_id) {
        territorialDesignManagerId = Number(row.territorial_design_manager_id);
      }
    }
  }

  if (!designManagerId && assignedDesignerId) {
    const [userRows] = await pool.query(
      `SELECT d.design_manager_id, dm.territorial_design_manager_id
       FROM users d
       LEFT JOIN users dm ON dm.id = d.design_manager_id
       WHERE d.id = ? LIMIT 1`,
      [assignedDesignerId],
    ) as [Record<string, unknown>[], unknown];

    if (userRows?.[0]) {
      designManagerId = Number(userRows[0].design_manager_id) || null;
      territorialDesignManagerId =
        Number(userRows[0].territorial_design_manager_id) || territorialDesignManagerId;
    }
  }

  const extraTo = Number(payload.to_id) || 0;
  const mmtManagerId = Number(payload.mmt_manager_id) || 0;
  const requestedSpmId = Number(payload.requested_spm_id) || 0;

  const type = (args.notificationType || "").toUpperCase();
  const action = (args.notificationAction || "").toUpperCase();

  const addDesignerLine = () => {
    if (assignedDesignerId) add(assignedDesignerId, "designer");
    if (designManagerId) add(designManagerId, "design_manager");
  };

  const addTdms = () => allOf("territorial_design_manager");

  /** Admin/DGM scoped categories — TDM gets the same lead/payment/quote/assign set, all TDMs (not hierarchy-only). */
  const addAdminsScoped = () => {
    if (type === "PAYMENT" || type === "LEAD" || type === "PHASE" || type === "QUOTE" || type === "QUOTATION") {
      allOf("admin", "deputy_general_manager", "territorial_design_manager");
    } else if (type === "DQC" && isDqc2Round(type, payload)) {
      allOf("admin", "deputy_general_manager");
    } else if (type === "ASSIGNMENT" && !isMmtAssignment(action, payload)) {
      allOf("admin", "deputy_general_manager", "territorial_design_manager");
    }
    // MILESTONE: Admin/DGM do not receive — TDM handled via addTdms()
  };

  const addPmSpm = () => {
    if (assignedPmId) add(assignedPmId, "project_manager");
    allOf("senior_project_manager", "operation_manager");
    if (requestedSpmId) add(requestedSpmId, "senior_project_manager");
  };

  // ── Role-scoped fan-out ─────────────────────────────────────────────────────
  // TDM = all territorial_design_manager users (org-wide), same as admin for lead/payment/quote/assign.
  // DM/Designer = hierarchy only (assigned designer + their DM).

  if (type === "PAYMENT") {
    allOf("finance");
    addAdminsScoped();
    addDesignerLine();
    if (shouldNotifyPmSpm(type, action, payload)) addPmSpm();
  } else if (type === "LEAD" || type === "PHASE") {
    // Every Admin + every TDM (not hierarchy-limited), plus designer line
    addAdminsScoped();
    addDesignerLine();
  } else if (type === "QUOTE" || type === "QUOTATION") {
    addAdminsScoped();
    addDesignerLine();
  } else if (type === "DQC") {
    allOf("dqc_manager", "dqe");
    if (extraTo) add(extraTo, "dqe");
    addTdms();
    addDesignerLine();
    if (isDqc2Round(type, payload)) {
      addAdminsScoped();
      addPmSpm();
    }
  } else if (type === "MMT") {
    allOf("mmt_manager");
    if (mmtManagerId) add(mmtManagerId, "mmt_manager");
    if (extraTo) add(extraTo, "mmt_executive");
    addDesignerLine();
    if (isD2Related(type, action, payload)) {
      addPmSpm();
      if (requestedSpmId) add(requestedSpmId, "senior_project_manager");
    }
  } else if (type === "ASSIGNMENT") {
    if (extraTo) {
      add(extraTo, action === "PM_ASSIGNED" ? "project_manager" : "designer");
    }
    addDesignerLine();
    if (isMmtAssignment(action, payload)) {
      allOf("mmt_manager");
      if (extraTo) add(extraTo, "mmt_executive");
    } else {
      addAdminsScoped();
    }
    if (action === "PM_ASSIGNED") {
      addPmSpm();
    }
  } else if (type === "MILESTONE") {
    // TDM + designer line — Admin/DGM do not want milestone notifications
    addTdms();
    addDesignerLine();
    if (shouldNotifyPmSpm(type, action, payload)) addPmSpm();
  } else if (type === "P2P") {
    // Congratulate designer — broadcast to every active user
    const [everyone] = await pool.query(
      `SELECT id, role FROM users WHERE id IS NOT NULL`,
    ) as [{ id: number; role: string }[], unknown];
    for (const r of everyone) {
      add(Number(r.id), String(r.role || "user").toLowerCase() || "user");
    }
  } else if (type === "PM") {
    addDesignerLine();
    addPmSpm();
  } else if (type === "MEETING") {
    // Designer line + TDM only — admin and SPM/PM do not want meeting notifications
    addTdms();
    addDesignerLine();
  } else {
    addDesignerLine();
    if (shouldNotifyPmSpm(type, action, payload)) addPmSpm();
  }

  const list: InboxRecipient[] = [];
  recipientsMap.forEach((role, user_id) => {
    list.push({ user_id, role });
  });

  return list;
}

// ── NotifyProject HTTP helpers ─────────────────────────────────────────────────

function notifyApiBase(): string {
  return (process.env.NOTIFY_API_URL || "https://notify.hubinterior.com").replace(/\/$/, "");
}

/** Socket URL used server-side to reach NotifyProject (HTTP on notify.hubinterior.com). */
function notifyUpstreamWebSocketBase(): string {
  const explicit = (process.env.NOTIFY_WS_URL || "").trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const http = notifyApiBase();
  // notify.hubinterior.com has no TLS listener; wss:// there fails handshake.
  if (/notify\.hubinterior\.com/i.test(http)) {
    return http.replace(/^https:/i, "http:").replace(/^http:/i, "ws:");
  }
  if (http.startsWith("https://")) return `wss://${http.slice(8)}`;
  if (http.startsWith("http://")) return `ws://${http.slice(7)}`;
  return `ws://${http}`;
}

function inboxBrowserWebSocketUrl(req: Request, ticket: string): string {
  const xfProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim();
  const proto = xfProto === "https" || Boolean(req.secure) ? "wss" : "ws";
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "")
    .split(",")[0]
    .trim();
  const path = `/v1/design/inbox/ws?ticket=${encodeURIComponent(ticket)}`;
  if (!host) return `${notifyUpstreamWebSocketBase()}${path}`;
  return `${proto}://${host}${path}`;
}

let inboxUpstreamFailUntil = 0;
let inboxUpstreamFailCount = 0;
const INBOX_UPSTREAM_COOLDOWN_MS = 60_000;

function noteInboxUpstreamFailure(err: unknown): void {
  const msg = String((err as Error)?.message || err || "");
  if (!msg.includes("400") && !msg.includes("Unexpected server response")) return;
  inboxUpstreamFailCount += 1;
  if (inboxUpstreamFailCount >= 3) {
    inboxUpstreamFailUntil = Date.now() + INBOX_UPSTREAM_COOLDOWN_MS;
    inboxUpstreamFailCount = 0;
    console.warn("[notify] inbox upstream cooling down 60s after repeated 400s");
  }
}

function inboxUpstreamIsCoolingDown(): boolean {
  return Date.now() < inboxUpstreamFailUntil;
}

/** Browser talks to this API over WSS; we forward to NotifyProject over ws://. */
export function attachInboxWebSocketProxy(server: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const pathname = String(req.url || "").split("?")[0].replace(/\/$/, "");
    if (pathname !== "/v1/design/inbox/ws") return;
    wss.handleUpgrade(req, socket, head, (client: WebSocket) => {
      const url = new URL(req.url || "", "http://localhost");
      const ticket = url.searchParams.get("ticket") || "";
      const target = `${notifyUpstreamWebSocketBase()}/v1/design/inbox/ws?ticket=${encodeURIComponent(ticket)}`;
      const upstream = new WebSocket(target);
      const closeBoth = () => {
        try {
          if (client.readyState === WebSocket.OPEN) client.close();
        } catch {
          /* ignore */
        }
        try {
          if (upstream.readyState === WebSocket.OPEN) upstream.close();
        } catch {
          /* ignore */
        }
      };
      upstream.on("open", () => {
        client.on("message", (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
          if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
        });
        upstream.on("message", (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
          if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
        });
      });
      upstream.on("error", (err) => {
        console.warn("[notify] upstream inbox ws error", (err as Error)?.message || err);
        closeBoth();
      });
      client.on("error", closeBoth);
      upstream.on("close", closeBoth);
      client.on("close", closeBoth);
    });
  });
}

function notifyApiHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const key = (process.env.HUB_NOTIFY_API_KEY || "").trim();
  if (key) headers["x-external-api-key"] = key;
  return headers;
}

function inboxActionResponse(json: Record<string, unknown>): Record<string, unknown> {
  if (json.ok === true || json.success === true) {
    json.success = true;
    json.ok = true;
  }
  return json;
}

// ── Route Proxying for Bell/Inbox API ──────────────────────────────────────────

export type InboxAuthResolver = (req: Request) => Promise<{ id: number } | null>;

export function registerInboxRoutes(app: Application, authResolver?: InboxAuthResolver): void {
  async function resolveInboxUserId(req: Request, res: Response): Promise<number | null> {
    if (authResolver) {
      const sessionUser = await authResolver(req);
      if (!sessionUser?.id) {
        res.status(401).json({ error: "Unauthorized" });
        return null;
      }
      return Number(sessionUser.id);
    }
    const raw = req.query.user_id || req.body?.user_id;
    const userId = Number(raw);
    if (!userId || userId <= 0) {
      res.status(400).json({ error: "Missing user_id" });
      return null;
    }
    return userId;
  }

  app.get("/v1/design/inbox", async (req: Request, res: Response) => {
    try {
      const userId = await resolveInboxUserId(req, res);
      if (!userId) return;
      let targetUrl = `${notifyApiBase()}/v1/design/inbox?user_id=${userId}`;
      if (req.query.since) targetUrl += `&since=${req.query.since}`;
      if (req.query.project_id) targetUrl += `&project_id=${req.query.project_id}`;
      if (req.query.limit) targetUrl += `&limit=${req.query.limit}`;

      const resp = await fetch(targetUrl, { headers: notifyApiHeaders() });
      const json = await resp.json();
      if (resp.ok) {
        try {
          await enrichInboxResponse(json);
        } catch (enrichErr) {
          console.warn("[notify] inbox enrich skipped", enrichErr);
        }
      }
      return res.status(resp.status).json(json);
    } catch (err: any) {
      console.error("[notify] inbox proxy error", err);
      return res.status(500).json({ error: err.message });
    }
  });

  app.get("/v1/design/inbox/counts", async (req: Request, res: Response) => {
    try {
      const userId = await resolveInboxUserId(req, res);
      if (!userId) return;
      let targetUrl = `${notifyApiBase()}/v1/design/inbox/counts?user_id=${userId}`;
      if (req.query.since) targetUrl += `&since=${req.query.since}`;

      const resp = await fetch(targetUrl, { headers: notifyApiHeaders() });
      const json = await resp.json();
      return res.status(resp.status).json(json);
    } catch (err: any) {
      console.error("[notify] inbox counts proxy error", err);
      return res.status(500).json({ error: err.message });
    }
  });

  app.post("/v1/design/inbox/:id/read", async (req: Request, res: Response) => {
    try {
      const userId = await resolveInboxUserId(req, res);
      if (!userId) return;
      const targetUrl = `${notifyApiBase()}/v1/design/inbox/${req.params.id}/read?user_id=${userId}`;

      const resp = await fetch(targetUrl, {
        method: "POST",
        headers: notifyApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ id: Number(req.params.id), user_id: userId }),
      });
      const json = await resp.json();
      return res.status(resp.status).json(inboxActionResponse(json));
    } catch (err: any) {
      console.error("[notify] inbox read proxy error", err);
      return res.status(500).json({ error: err.message });
    }
  });

  app.post("/v1/design/inbox/read-all", async (req: Request, res: Response) => {
    try {
      const userId = await resolveInboxUserId(req, res);
      if (!userId) return;
      const targetUrl = `${notifyApiBase()}/v1/design/inbox/read-all?user_id=${userId}`;

      const resp = await fetch(targetUrl, {
        method: "POST",
        headers: notifyApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ user_id: userId }),
      });
      const json = await resp.json();
      return res.status(resp.status).json(inboxActionResponse(json));
    } catch (err: any) {
      console.error("[notify] inbox read-all proxy error", err);
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * Live inbox over plain HTTP. Nginx on api.hubinterior.com does not upgrade
   * /v1/design/inbox/ws (browser sees handshake 404). This route opens that
   * socket on the server and streams events to the browser as SSE.
   */
  app.get("/v1/design/inbox/stream", async (req: Request, res: Response) => {
    try {
      const userId = await resolveInboxUserId(req, res);
      if (!userId) return;

      const ticketResp = await fetch(`${notifyApiBase()}/v1/design/inbox/ws-ticket`, {
        method: "POST",
        headers: notifyApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ user_id: userId }),
        signal: AbortSignal.timeout(8_000),
      });
      const ticketJson = (await ticketResp.json().catch(() => ({}))) as { ticket?: string };
      if (!ticketResp.ok || !ticketJson.ticket) {
        return res.status(ticketResp.ok ? 502 : ticketResp.status).json({
          error: "Inbox live updates unavailable",
        });
      }

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      if (typeof res.flushHeaders === "function") res.flushHeaders();

      if (inboxUpstreamIsCoolingDown()) {
        const heartbeat = setInterval(() => {
          if (!res.writableEnded) res.write(": ping\n\n");
        }, 20000);
        req.on("close", () => {
          clearInterval(heartbeat);
          if (!res.writableEnded) res.end();
        });
        return;
      }

      const target = `${notifyUpstreamWebSocketBase()}/v1/design/inbox/ws?ticket=${encodeURIComponent(ticketJson.ticket)}`;
      const upstream = new WebSocket(target);
      let closed = false;
      const writeEvent = (payload: string) => {
        if (closed || res.writableEnded) return;
        res.write(`data: ${payload.replace(/\r?\n/g, " ")}\n\n`);
      };
      const heartbeat = setInterval(() => {
        if (!closed && !res.writableEnded) res.write(": ping\n\n");
      }, 20000);
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        try {
          if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
            upstream.close();
          }
        } catch {
          /* ignore */
        }
        if (!res.writableEnded) res.end();
      };

      upstream.on("open", () => {
        inboxUpstreamFailCount = 0;
        writeEvent(JSON.stringify({ type: "inbox_stream_open" }));
      });
      upstream.on("message", (data) => {
        const text = typeof data === "string" ? data : Buffer.from(data as Buffer).toString("utf8");
        writeEvent(text);
      });
      upstream.on("error", (err) => {
        noteInboxUpstreamFailure(err);
        console.warn("[notify] inbox stream upstream error", (err as Error)?.message || err);
        cleanup();
      });
      upstream.on("close", cleanup);
      req.on("close", cleanup);
      res.on("error", cleanup);
    } catch (err: any) {
      console.error("[notify] inbox stream error", err);
      if (!res.headersSent) return res.status(500).json({ error: err.message });
      res.end();
    }
  });

  app.post("/v1/design/inbox/ws-ticket", async (req: Request, res: Response) => {
    try {
      const userId = await resolveInboxUserId(req, res);
      if (!userId) return;
      const targetUrl = `${notifyApiBase()}/v1/design/inbox/ws-ticket`;

      const resp = await fetch(targetUrl, {
        method: "POST",
        headers: notifyApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ user_id: userId }),
      });
      const json = await resp.json();
      if (resp.ok && json.ticket) {
        json.ws_url = inboxBrowserWebSocketUrl(req, String(json.ticket));
      }
      return res.status(resp.status).json(json);
    } catch (err: any) {
      console.error("[notify] inbox ws-ticket proxy error", err);
      return res.status(500).json({ error: err.message });
    }
  });
}

// ── Core Post Dispatcher with Fanout Resolution ───────────────────────────────

function fanoutPayload(body: Record<string, any>): Record<string, any> {
  const payload = { ...(body.payload || {}) };
  if (body.dqc_round && payload.dqc_round == null) payload.dqc_round = body.dqc_round;
  if (body.payment_type && payload.payment_type == null) payload.payment_type = body.payment_type;
  if (body.mmt_manager_id && payload.mmt_manager_id == null) payload.mmt_manager_id = body.mmt_manager_id;
  if (body.designer_name && payload.designer_name == null) payload.designer_name = body.designer_name;
  if (body.approver_name && payload.approver_name == null) payload.approver_name = body.approver_name;
  if (body.decision_type && payload.decision_type == null) payload.decision_type = body.decision_type;
  if (body.status && payload.status == null) payload.status = body.status;
  if (body.meeting_type && payload.meeting_type == null) payload.meeting_type = body.meeting_type;
  if (body.meeting_label && payload.meeting_label == null) payload.meeting_label = body.meeting_label;
  if (body.mod && payload.mod == null) payload.mod = body.mod;
  if (body.slot && payload.slot == null) payload.slot = body.slot;
  if (body.milestone_context && payload.milestone_context == null) {
    payload.milestone_context = body.milestone_context;
  }
  if (body.rejection_reason && payload.rejection_reason == null) {
    payload.rejection_reason = body.rejection_reason;
  }
  if (body.visit_date && payload.visit_date == null) payload.visit_date = body.visit_date;
  if (body.visit_time && payload.visit_time == null) payload.visit_time = body.visit_time;
  if (body.mmt_manager_name && payload.mmt_manager_name == null) {
    payload.mmt_manager_name = body.mmt_manager_name;
  }
  if (body.mmt_scope && payload.mmt_scope == null) payload.mmt_scope = body.mmt_scope;
  return payload;
}

async function post(endpoint: string, body: Record<string, any>): Promise<void> {
  if (process.env.HUB_NOTIFY_ENABLED !== "true") return;

  const leadId = await resolveLeadId(body.project_id || "");
  const designerId = body.designer_id || null;
  const pmId = body.payload?.to_id || null;
  const resolutionPayload = fanoutPayload(body);
  // Always stamp lead_id so inbox rows + bell redirect can open /Leads/:id
  if (leadId > 0) {
    body.lead_id = leadId;
    resolutionPayload.lead_id = leadId;
    body.payload = { ...(body.payload || {}), lead_id: leadId };
  }

  // 1. Calculate deterministic idempotency event_id to prevent duplicates
  const eventId = buildEventId(body.notification_type || "", body.notification_action || "", leadId, resolutionPayload);
  body.event_id = eventId;

  // 2. Resolve audience list
  let recipients: InboxRecipient[] = [];
  try {
    recipients = await resolveNotificationRecipients({
      leadId,
      designerId: designerId ? Number(designerId) : null,
      pmId: pmId ? Number(pmId) : null,
      notificationType: body.notification_type || "",
      notificationAction: body.notification_action || "",
      payload: resolutionPayload,
    });
  } catch (err) {
    console.error("[notify] error resolving notification recipients", err);
    if (designerId) {
      recipients = [{ user_id: Number(designerId), role: "designer" }];
    }
  }
  body.recipients = recipients;

  const url = `${notifyApiBase()}${endpoint}`;

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      console.warn("[notify] call failed", { url, status: resp.status, body: text });
    } else {
      console.log("[notify] sent", { url, eventId, recipientsCount: recipients.length });
    }
  } catch (err) {
    console.warn("[notify] network error (non-fatal)", { url, err });
  }
}

// ── Shared input types ────────────────────────────────────────────────────────

/** Base fields present on every notification payload */
interface NotifyBase {
  projectId: string;
  leadName: string;
  designerId: number;
}

// ─────────────────────────────────────────────────────────────────────────────
//  01  leadPre10
//  Trigger: external-intake — new lead created
// ─────────────────────────────────────────────────────────────────────────────
export interface LeadPre10Params extends NotifyBase {
  designerName: string;
  salesExecutiveName: string;
  appointmentDate: string;
  appointmentSlot: string;
}

export async function leadPre10(p: LeadPre10Params): Promise<void> {
  return post("/v1/design/notifications/lead/pre-10", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "LEAD",
    notification_action: "CREATED",
    payload: {
      current_phase: "PRE_10",
      designer_name: p.designerName,
      sales_executive_name: p.salesExecutiveName,
      slot: {
        date: p.appointmentDate,
        slot_time: p.appointmentSlot,
      },
      meeting_type: "SHOWROOM_VISIT",
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  02  leadEntered1020
//  Trigger: approve-10p-payment — lead transitions from PRE_10 → 10-20%
// ─────────────────────────────────────────────────────────────────────────────
export interface LeadEntered1020Params extends NotifyBase {
  designerName?: string;
}

export async function leadEntered1020(p: LeadEntered1020Params): Promise<void> {
  return post("/v1/design/notifications/lead/10-20", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "PHASE",
    notification_action: "PHASE_ENTERED",
    payload: {
      previous_phase: "PRE_10",
      current_phase: "PHASE_10_20",
      trigger: "PHASE_ENTERED",
      message: "Lead entered 10-20% phase",
      designer_name: p.designerName ?? "",
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  03  milestoneCompleted
//  Trigger: when every task in a milestone is done —
//    complete-task, MMT D1/D2 upload approve (or auto-approve), finance 10%/40% approve
// ─────────────────────────────────────────────────────────────────────────────
export interface MilestoneCompletedParams extends NotifyBase {
  milestoneName: string;
  taskName: string;
  milestoneIndex: number;
  designerName: string;
}

export async function milestoneCompleted(p: MilestoneCompletedParams): Promise<void> {
  return post("/v1/design/notifications/milestone", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "MILESTONE",
    notification_action: "COMPLETED",
    payload: {
      milestone_name: p.milestoneName,
      task_name: p.taskName,
      milestone_index: p.milestoneIndex,
      designer_name: p.designerName,
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  04  paymentRequested
//  Trigger: complete-task → "10% payment collection" (milestone 2)
//  Meaning: designer has uploaded proof and is requesting Finance review.
// ─────────────────────────────────────────────────────────────────────────────
export interface PaymentRequestedParams extends NotifyBase {
  /** SALES_CLOSURE = CRM booking token; PRE_10 / 40 = design-module milestone payments */
  paymentType: "SALES_CLOSURE" | "PRE_10_PERCENT" | "40_PERCENT";
  uploadName?: string;
  amount?: number;
  designerName?: string;
  milestoneContext?: string;
}

export async function paymentRequested(p: PaymentRequestedParams): Promise<void> {
  const amountNum = Number(p.amount);
  const amount = Number.isFinite(amountNum) && amountNum > 0 ? amountNum : 0;
  return post("/v1/design/notifications/payment/request", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "PAYMENT",
    notification_action: "REQUESTED",
    payload: {
      payment_type: p.paymentType,
      milestone_context: p.milestoneContext ?? p.paymentType,
      upload_name: p.uploadName ?? "Payment Collection",
      amount,
      designer_name: p.designerName ?? "",
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  05  paymentStatus
//  CRM/Sales closure: approve-10p (crm_booking path) / approve-sales-closure / reject-sales-closure
//  Design 10%: approve-10p (design path after DQC1) / reject-10p
//  Design 40%: approve-40p-payment
// ─────────────────────────────────────────────────────────────────────────────
export interface PaymentStatusParams extends NotifyBase {
  status: "SUCCESS" | "FAILED";
  decision: "APPROVED" | "REJECTED";
  paymentType: "SALES_CLOSURE" | "PRE_10_PERCENT" | "40_PERCENT";
  milestoneContext: string;
  approverName: string;
  amount?: number;
  rejectionReason?: string;
  designerName?: string;
}

export async function paymentStatus(p: PaymentStatusParams): Promise<void> {
  return post("/v1/design/notifications/payment/status", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "PAYMENT",
    notification_action: "STATUS_UPDATED",
    status: p.status,
    decision_type: p.decision,
    payment_type: p.paymentType,
    milestone_context: p.milestoneContext,
    approver_name: p.approverName,
    amount: p.amount ?? 0,
    created_at: new Date().toISOString(),
    rejection_reason: p.rejectionReason ?? "",
    designer_name: p.designerName ?? "",
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  06  dqcRequested
//  Trigger: dqc-submission/complete (S3) + dqc-submission (legacy multipart)
// ─────────────────────────────────────────────────────────────────────────────
export interface DqcRequestedParams extends NotifyBase {
  dqcRound: "DQC1" | "DQC2";
  designerName: string;
  reviewId?: number;
}

export async function dqcRequested(p: DqcRequestedParams): Promise<void> {
  return post("/v1/design/notifications/dqc/request", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "DQC",
    notification_action: "REQUESTED",
    dqc_round: p.dqcRound,
    review_id: p.reviewId ?? 0,
    designer_name: p.designerName,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  07  dqcStatus
//  Trigger: dqc-review POST — after DQC manager saves verdict
// ─────────────────────────────────────────────────────────────────────────────
export interface DqcStatusParams extends NotifyBase {
  status: "APPROVED" | "REJECTED";
  dqcRound: "DQC1" | "DQC2";
  designerName: string;
  rejectionReason?: string;
}

export async function dqcStatus(p: DqcStatusParams): Promise<void> {
  return post("/v1/design/notifications/dqc/status", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "DQC",
    notification_action: "STATUS_UPDATED",
    status: p.status,
    decision_type: p.status,
    dqc_round: p.dqcRound,
    designer_name: p.designerName,
    created_at: new Date().toISOString(),
    rejection_reason: p.status === "REJECTED" ? (p.rejectionReason ?? "") : "",
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  08  mmtRequested
//  Trigger: d1-request POST — designer requests D1 site measurement
// ─────────────────────────────────────────────────────────────────────────────
export interface MmtRequestedParams extends NotifyBase {
  designerName: string;
  mmtManagerId: number;
  mmtManagerName: string;
  visitDate?: string;
  visitTime?: string;
}

export async function mmtRequested(p: MmtRequestedParams): Promise<void> {
  return post("/v1/design/notifications/mmt/request", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "MMT",
    notification_action: "REQUESTED",
    mmt_scope: "SITE_VISIT",
    visit_date: p.visitDate ?? "",
    visit_time: p.visitTime ?? "",
    mmt_manager_id: p.mmtManagerId,
    designer_name: p.designerName,
    mmt_manager_name: p.mmtManagerName,
    created_at: new Date().toISOString(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  09  mmtAssigned
//  Trigger: assign-d1-executive POST — MMT manager assigns an executive
// ─────────────────────────────────────────────────────────────────────────────
export interface MmtAssignedParams extends NotifyBase {
  executiveId: number;
  executiveName: string;
}

export async function mmtAssigned(p: MmtAssignedParams): Promise<void> {
  return post("/v1/design/notifications/mmt/assign", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "MMT",
    notification_action: "ASSIGNED",
    payload: {
      assignment_type: "MMT_EXECUTIVE",
      to_name: p.executiveName,
      to_id: p.executiveId,
    },
    created_at: new Date().toISOString(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  10  mmtDocReady
//  Trigger: D1/D2 upload approved by MMT manager/admin, OR auto-approved when
//           manager/admin (D1) or SPM/PM/admin (D2) uploads directly.
//  Message for designer: "D1/D2 docs uploaded — you can check now"
// ─────────────────────────────────────────────────────────────────────────────
export interface MmtDocReadyParams extends NotifyBase {
  designerName: string;
  uploadName?: string;
  /** D1 site measurement files or D2 masking files */
  docKind?: "D1" | "D2";
  approvedBy?: string;
}

export async function mmtDocReady(p: MmtDocReadyParams): Promise<void> {
  const kind = p.docKind === "D2" ? "D2" : "D1";
  return post("/v1/design/notifications/mmt/doc-ready", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "MMT",
    notification_action: "DOC_READY",
    payload: {
      mmt_scope: kind === "D2" ? "D2_MASKING" : "SITE_VISIT",
      doc_kind: kind,
      via: "UPLOAD",
      upload_name: p.uploadName ?? `${kind} Document`,
      approved_by: p.approvedBy || p.designerName,
      message: `${kind} documents uploaded — you can check them now`,
      designer_name: p.designerName,
    },
    created_at: new Date().toISOString(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  11  meetingScheduled
//  Trigger: schedule-meeting-invite POST — any meeting invite sent
// ─────────────────────────────────────────────────────────────────────────────
export interface MeetingScheduledParams extends NotifyBase {
  meetingType: string;
  meetingMode?: string;
  meetingDate: string;
  meetingTime: string;
  designerName?: string;
}

export async function meetingScheduled(p: MeetingScheduledParams): Promise<void> {
  const rawType = String(p.meetingType || "").trim();
  const label = meetingDisplayLabel(rawType);
  const milestoneContext = meetingMilestoneContext(rawType);
  return post("/v1/design/notifications/meeting", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "MEETING",
    notification_action: "SCHEDULED",
    meeting_type: rawType.toUpperCase().replace(/\s+/g, "_"),
    meeting_label: label,
    milestone_context: milestoneContext,
    mod: (p.meetingMode ?? "IN_PERSON").toUpperCase().replace(/\s+/g, "_"),
    slot: {
      date: p.meetingDate,
      time_slot: p.meetingTime,
    },
    designer_name: p.designerName ?? "",
    created_at: new Date().toISOString(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  12  designerAssigned
//  Trigger: assign-designer POST — designer is assigned or reassigned
// ─────────────────────────────────────────────────────────────────────────────
export interface DesignerAssignedParams extends NotifyBase {
  fromDesignerId?: number;
  fromDesignerName?: string;
  toDesignerId: number;
  toDesignerName: string;
}

export async function designerAssigned(p: DesignerAssignedParams): Promise<void> {
  return post("/v1/design/notifications/assign/designer", {
    project_id: p.projectId,
    lead_name: p.leadName,
    notification_type: "ASSIGNMENT",
    notification_action: "DESIGNER_REASSIGNED",
    payload: {
      assignment_type: "DESIGNER",
      from_id: p.fromDesignerId ?? 0,
      to_id: p.toDesignerId,
      from_name: p.fromDesignerName ?? "",
      to_name: p.toDesignerName,
    },
    created_at: new Date().toISOString(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  13  pmAssigned
//  Trigger: assign-project-manager PATCH — PM assigned to lead
// ─────────────────────────────────────────────────────────────────────────────
export interface PmAssignedParams extends NotifyBase {
  pmId: number;
  pmName: string;
}

export async function pmAssigned(p: PmAssignedParams): Promise<void> {
  return post("/v1/design/notifications/assign/pm", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "ASSIGNMENT",
    notification_action: "PM_ASSIGNED",
    payload: {
      assignment_type: "PROJECT_MANAGER",
      to_id: p.pmId,
      to_name: p.pmName,
    },
    created_at: new Date().toISOString(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  14  quoteSaved
//  Trigger: prolance-quote-snapshots POST — Prolance quote saved or updated
// ─────────────────────────────────────────────────────────────────────────────
export interface QuoteSavedParams extends NotifyBase {
  quoteId: number;
  isNewQuote: boolean;  // true = INSERT, false = UPDATE
}

export async function quoteSaved(p: QuoteSavedParams): Promise<void> {
  const quoteId = String(p.quoteId || "").trim();
  const frontendBase = (process.env.FRONTEND_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
  const quoteLink = quoteId ? `${frontendBase}/quote/${encodeURIComponent(quoteId)}` : "";
  return post("/v1/design/notifications/quote", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "QUOTE",
    notification_action: p.isNewQuote ? "CREATED" : "UPDATED",
    payload: {
      quote_id: quoteId ? `QT-${quoteId}` : "",
      quotation_name: quoteId ? `Quote #${quoteId}` : "Quotation",
      quote_link: quoteLink,
      link: quoteLink,
    },
    created_at: new Date().toISOString(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  15  p2pCompleted
//  Trigger: complete-task — when PUSH TO PRODUCTION milestone (index 6) is fully done
//  Broadcast congratulation to all users for the designer who completed the lead.
// ─────────────────────────────────────────────────────────────────────────────
export interface P2pCompletedParams extends NotifyBase {
  designerName: string;
}

export async function p2pCompleted(p: P2pCompletedParams): Promise<void> {
  return post("/v1/design/notifications/p2p", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "P2P",
    notification_action: "COMPLETED",
    designer_name: p.designerName,
    payload: {
      designer_name: p.designerName,
      message: p.designerName
        ? `Congratulate ${p.designerName} — push to production completed`
        : "Push to production completed — congratulations",
    },
    created_at: new Date().toISOString(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  16  pmApprovalStatus
//  Trigger (APPROVED): complete-task → milestone 4 "Project manager approval"
//  Trigger (REJECTED): reject-pm-approval POST
// ─────────────────────────────────────────────────────────────────────────────
export interface PmApprovalStatusParams extends NotifyBase {
  status: "APPROVED" | "REJECTED";
  dqcRound: "DQC2";
  designerName: string;
  approverName: string;
  rejectionReason?: string;
}

export async function pmApprovalStatus(p: PmApprovalStatusParams): Promise<void> {
  return post("/v1/design/notifications/pm/status", {
    project_id: p.projectId,
    lead_name: p.leadName,
    designer_id: p.designerId,
    notification_type: "PM",
    notification_action: "STATUS_UPDATED",
    status: p.status,
    decision_type: p.status,
    dqc_round: p.dqcRound,
    designer_name: p.designerName,
    approver_name: p.approverName,
    created_at: new Date().toISOString(),
    rejection_reason: p.status === "REJECTED" ? (p.rejectionReason ?? "") : "",
  });
}
