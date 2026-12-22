import type { Pool } from "mysql2/promise";

/**
 * Leads visible to a Design Manager: assignee is the DM user or a designer with design_manager_id = DM.
 * Bound params: [dmUserId, dmUserId] — same pattern as hallwayFeedRoutes and /api/designers/assignable.
 */
export function designManagerTeamAssigneeInClause(columnSql: string): string {
  return `${columnSql} IN (
    SELECT id FROM users
    WHERE id = ? OR (role = 'designer' AND design_manager_id = ?)
  )`;
}

/** Pure visibility check when assignee user row is already known (tests / inlined logic). */
export function assigneeVisibleToDesignManager(
  assigneeUserId: number | null | undefined,
  dmUserId: number,
  assignee: { role: string; design_manager_id: number | null } | null,
): boolean {
  if (assigneeUserId == null || !Number.isFinite(Number(assigneeUserId))) return false;
  const aid = Number(assigneeUserId);
  const dmId = Number(dmUserId);
  if (aid === dmId) return true;
  if (!assignee || assignee.role !== "designer") return false;
  return Number(assignee.design_manager_id) === dmId;
}

export async function isLeadAssigneeVisibleToDesignManager(
  pool: Pool,
  assigneeUserId: number | null | undefined,
  dmUserId: number,
): Promise<boolean> {
  if (assigneeUserId == null || !Number.isFinite(Number(assigneeUserId))) return false;
  const aid = Number(assigneeUserId);
  const dmId = Number(dmUserId);
  if (aid === dmId) return true;
  const [rows] = await pool.query(
    `SELECT role, design_manager_id AS designManagerId
     FROM users WHERE id = ? LIMIT 1`,
    [aid],
  );
  const assignee = (rows as { role?: string; designManagerId?: number | null }[])[0];
  if (!assignee) return false;
  return assigneeVisibleToDesignManager(aid, dmId, {
    role: String(assignee.role || ""),
    design_manager_id:
      assignee.designManagerId == null ? null : Number(assignee.designManagerId),
  });
}