import mysql from "mysql2/promise";

const pool = mysql.createPool({
  host: "database-1.cl002gu0o5ft.ap-south-2.rds.amazonaws.com",
  user: "admin",
  password: "Hubinterior2019",
  database: "DesignMod",
  connectTimeout: 60000,
});

const [leads] = await pool.query(`
  SELECT id, pid, project_name, project_stage, assigned_designer_id, update_at,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.crmLeadId')) crmLeadId,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.crmAppointmentId')) crmAppt,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.appointmentId')) appt,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.crmDrrRevisit')) drr,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.meetingLabel')) label,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.subStage')) sub,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.milestoneSubStage')) mile,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.crmLeadType')) leadType,
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(payload), payload, '{}'), '$.crmSchedule.appointmentId')) schedAppt
  FROM leads
  WHERE project_name LIKE '%test-h%' OR project_name LIKE '%test h%' OR pid LIKE '%test-h%'
     OR project_name LIKE '%Test-H%' OR project_name LIKE '%Test H%'
  ORDER BY id DESC LIMIT 15
`);
console.log("LEADS", JSON.stringify(leads, null, 2));
const ids = leads.map((l) => l.id);
if (ids.length) {
  const [mtgs] = await pool.query(
    `SELECT id, lead_id, DATE_FORMAT(meeting_date,'%Y-%m-%d') d, meeting_time t,
            meeting_status, progress, source, is_drr_revisit drr, crm_appointment_id appt,
            feedback_designer fb, meeting_type, updated_at, ended_at
     FROM lead_meetings WHERE lead_id IN (?) ORDER BY id DESC`,
    [ids],
  );
  console.log("MEETINGS", JSON.stringify(mtgs, null, 2));

  const [hist] = await pool.query(
    `SELECT id, lead_id, title, detail, created_at, meta
     FROM lead_activity_history
     WHERE lead_id IN (?)
     ORDER BY id DESC LIMIT 30`,
    [ids],
  ).catch(async () => {
    const [rows] = await pool.query("SHOW TABLES LIKE '%histor%'");
    console.log("HIST TABLES", rows);
    return [[]];
  });
  console.log("HIST", JSON.stringify(hist, null, 2).slice(0, 8000));
}
await pool.end();
