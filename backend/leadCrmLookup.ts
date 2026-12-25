import type { Pool, PoolConnection } from "mysql2/promise";

function pickTrimmed(...values: unknown[]): string | null {
  for (const value of values) {
    const text = String(value ?? "").trim();
    if (text) return text;
  }
  return null;
}

export function extractCrmLookupFromPayload(payload: Record<string, unknown> | null | undefined): {
  crmLeadId: number | null;
  crmLeadType: string | null;
  externalReferenceId: string | null;
} {
  const root = payload && typeof payload === "object" ? payload : {};
  const fetched =
    root.fetchedData && typeof root.fetchedData === "object"
      ? (root.fetchedData as Record<string, unknown>)
      : {};
  const crmLeadId = Number(
    root.crmLeadId ?? root.crm_lead_id ?? root.CRMLeadId ?? root.leadId ?? root.hubLeadId ?? root.erpLeadId,
  );
  const crmLeadType = pickTrimmed(root.crmLeadType, root.crm_lead_type, root.leadType, root.lead_type);
  const externalReferenceId = pickTrimmed(
    fetched.externalReferenceId,
    root.externalReferenceId,
    root.externalLeadId,
    root.leadIdentifier,
    root.uniqueId,
  );
  return {
    crmLeadId: Number.isFinite(crmLeadId) && crmLeadId > 0 ? Math.floor(crmLeadId) : null,
    crmLeadType: crmLeadType ? crmLeadType.toLowerCase() : null,
    externalReferenceId,
  };
}

export async function ensureLeadCrmLookupColumns(conn: Pool | PoolConnection): Promise<void> {
  const addColumn = async (name: string, ddl: string) => {
    const [cols] = await conn.query(
      "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND COLUMN_NAME = ?",
      [name],
    );
    if ((cols as unknown[]).length === 0) {
      await conn.query(ddl);
    }
  };
  await addColumn("crm_lead_id", "ALTER TABLE leads ADD COLUMN crm_lead_id INT NULL");
  await addColumn("crm_lead_type", "ALTER TABLE leads ADD COLUMN crm_lead_type VARCHAR(32) NULL");
  await addColumn(
    "external_reference_id",
    "ALTER TABLE leads ADD COLUMN external_reference_id VARCHAR(128) NULL",
  );
  const addIndex = async (name: string, ddl: string) => {
    const [idx] = await conn.query(
      "SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leads' AND INDEX_NAME = ?",
      [name],
    );
    if ((idx as unknown[]).length === 0) {
      await conn.query(ddl);
    }
  };
  await addIndex("idx_leads_pid", "ALTER TABLE leads ADD INDEX idx_leads_pid (pid)");
  await addIndex("idx_leads_crm_lead", "ALTER TABLE leads ADD INDEX idx_leads_crm_lead (crm_lead_id, crm_lead_type)");
  await addIndex(
    "idx_leads_external_ref",
    "ALTER TABLE leads ADD INDEX idx_leads_external_ref (external_reference_id)",
  );
}

export async function persistCrmLookupColumns(
  pool: Pool,
  leadId: number,
  payload: Record<string, unknown> | null | undefined,
  extra?: { pid?: string | null; crmLeadId?: number | null; crmLeadType?: string | null; externalReferenceId?: string | null },
): Promise<void> {
  const fromPayload = extractCrmLookupFromPayload(payload);
  const crmLeadId = extra?.crmLeadId ?? fromPayload.crmLeadId;
  const crmLeadType = (extra?.crmLeadType || fromPayload.crmLeadType || "").toLowerCase() || null;
  const externalReferenceId =
    extra?.externalReferenceId || fromPayload.externalReferenceId || extra?.pid || null;
  try {
    await pool.query(
      `UPDATE leads
       SET crm_lead_id = COALESCE(?, crm_lead_id),
           crm_lead_type = COALESCE(?, crm_lead_type),
           external_reference_id = COALESCE(?, external_reference_id)
       WHERE id = ?`,
      [crmLeadId, crmLeadType, externalReferenceId ? String(externalReferenceId).slice(0, 128) : null, leadId],
    );
  } catch (err) {
    console.warn("[crm-lookup] persist columns skipped", err);
  }
}

export async function findLeadIdByCrmLookup(
  pool: Pool,
  externalLeadId: string,
): Promise<number | null> {
  const id = String(externalLeadId || "").trim();
  if (!id) return null;

  const [byPid] = await pool.query(
    `SELECT id FROM leads WHERE pid = ? ORDER BY id DESC LIMIT 1`,
    [id],
  );
  const pidRow = (byPid as { id?: number }[])[0];
  if (pidRow?.id) return Number(pidRow.id);

  const typed = id.match(/^([a-zA-Z][a-zA-Z0-9_]*)[-#](\d+)$/);
  if (typed) {
    const leadType = typed[1].toLowerCase();
    const leadIdNum = Number(typed[2]);
    if (Number.isFinite(leadIdNum) && leadIdNum > 0) {
      const [byCrm] = await pool.query(
        `SELECT id FROM leads
         WHERE crm_lead_id = ? AND LOWER(TRIM(COALESCE(crm_lead_type, ''))) = ?
         ORDER BY id DESC LIMIT 1`,
        [leadIdNum, leadType],
      );
      const row = (byCrm as { id?: number }[])[0];
      if (row?.id) return Number(row.id);
    }
  }

  const [byRef] = await pool.query(
    `SELECT id FROM leads WHERE external_reference_id = ? ORDER BY id DESC LIMIT 1`,
    [id],
  );
  const refRow = (byRef as { id?: number }[])[0];
  if (refRow?.id) return Number(refRow.id);

  const asNum = Number(id);
  if (Number.isFinite(asNum) && asNum > 0) {
    const [byCrmId] = await pool.query(
      `SELECT id FROM leads WHERE crm_lead_id = ? ORDER BY id DESC LIMIT 1`,
      [Math.floor(asNum)],
    );
    const crmRow = (byCrmId as { id?: number }[])[0];
    if (crmRow?.id) return Number(crmRow.id);
    const [byDesignId] = await pool.query(`SELECT id FROM leads WHERE id = ? LIMIT 1`, [Math.floor(asNum)]);
    const designRow = (byDesignId as { id?: number }[])[0];
    if (designRow?.id) return Number(designRow.id);
  }

  return null;
}

export function startCrmLookupBackfill(pool: Pool): void {
  void (async () => {
    try {
      await ensureLeadCrmLookupColumns(pool);
      for (let i = 0; i < 80; i++) {
        const [result] = await pool.query(
          `UPDATE leads
           SET
             crm_lead_id = NULLIF(CAST(JSON_UNQUOTE(JSON_EXTRACT(
               IF(JSON_VALID(payload), payload, '{}'), '$.crmLeadId')) AS UNSIGNED), 0),
             crm_lead_type = NULLIF(LOWER(TRIM(JSON_UNQUOTE(JSON_EXTRACT(
               IF(JSON_VALID(payload), payload, '{}'), '$.crmLeadType')))), ''),
             external_reference_id = NULLIF(SUBSTRING(TRIM(COALESCE(
               NULLIF(JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.fetchedData.externalReferenceId')), ''),
               NULLIF(JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.externalReferenceId')), ''),
               NULLIF(JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.externalLeadId')), ''),
               NULLIF(pid, '')
             )), 1, 128), '')
           WHERE (crm_lead_id IS NULL OR crm_lead_id = 0)
             AND (external_reference_id IS NULL OR external_reference_id = '')
           LIMIT 40`,
        );
        const affected = Number((result as { affectedRows?: number }).affectedRows || 0);
        if (affected === 0) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      console.log("[crm-lookup] indexed crm_lead_id / external_reference_id backfill finished");
    } catch (err) {
      console.warn("[crm-lookup] backfill skipped", err);
    }
  })();
}
