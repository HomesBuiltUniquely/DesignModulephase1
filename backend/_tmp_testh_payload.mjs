import mysql from "mysql2/promise";

const pool = mysql.createPool({
  host: "database-1.cl002gu0o5ft.ap-south-2.rds.amazonaws.com",
  user: "admin",
  password: "Hubinterior2019",
  database: "DesignMod",
  connectTimeout: 60000,
});

const [rows] = await pool.query("SELECT payload FROM leads WHERE id = 100311");
const payload = JSON.parse(rows[0].payload);
const keys = Object.keys(payload);
console.log("PAYLOAD KEYS", keys);
const interesting = {};
for (const k of keys) {
  const v = payload[k];
  if (v && typeof v === "object") {
    interesting[k] = Array.isArray(v) ? `array(${v.length})` : Object.keys(v).slice(0, 40);
  } else {
    interesting[k] = v;
  }
}
console.log("PAYLOAD SHALLOW", JSON.stringify(interesting, null, 2));

const raw = payload.rawPayload || payload.rawHubPayload || null;
if (raw && typeof raw === "object") {
  console.log("RAW KEYS", Object.keys(raw));
  console.log("RAW SHALLOW", JSON.stringify(raw, (k, v) => {
    if (typeof v === "string" && v.length > 200) return v.slice(0, 200);
    return v;
  }, 2).slice(0, 12000));
}

const [histCols] = await pool.query("SHOW COLUMNS FROM lead_history");
console.log("HIST COLS", histCols.map((c) => c.Field).join(","));

const [hist] = await pool.query(
  "SELECT * FROM lead_history WHERE lead_id = 100311 ORDER BY id DESC LIMIT 15",
);
for (const h of hist) {
  const meta = h.meta || h.details || h.detail || h.note || "";
  console.log("--- HIST", h.id, h.created_at || h.create_at, h.title || h.action || h.event, String(meta).slice(0, 500));
}

await pool.end();
