import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import dotenv from "dotenv";

const { Pool } = pg;

function arg(name, fallback = undefined) {
  const prefix = `--${name}=`;
  const found = process.argv.find((value) => value.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function loadEnv() {
  const explicit = arg("env-file");
  const mode = process.env.APP_ENV || process.env.NODE_ENV || "development";
  const candidate = explicit || (mode === "production" ? ".env.production" : ".env.local");
  const envPath = path.resolve(process.cwd(), candidate);
  if (fs.existsSync(envPath)) dotenv.config({ path: envPath, override: false });
  else dotenv.config({ override: false });
  return envPath;
}

const envPath = loadEnv();

if (process.env.QA_LOAD_CONFIRM !== "YES") {
  throw new Error("Refusing DB mutation. Set QA_LOAD_CONFIRM=YES.");
}

const mode = process.env.APP_ENV || process.env.NODE_ENV || "development";
if (mode === "production" && process.env.QA_LOAD_ALLOW_PROD !== "YES") {
  throw new Error("Production mode detected. Refusing unless QA_LOAD_ALLOW_PROD=YES is explicitly set.");
}

const filePath = path.resolve(process.cwd(), arg("file", "../qa/load/auth-users.multi.local.json"));
const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
const parsed = JSON.parse(raw);
const users = Array.isArray(parsed) ? parsed : [parsed];

if (!users.length) throw new Error("[qa-load] fixture is empty");

for (const user of users) {
  if (
    typeof user.userId !== "string" ||
    typeof user.email !== "string" ||
    !user.email.endsWith("@loadtest.invalid") ||
    !String(user.runId || "").startsWith("qa500-")
  ) {
    throw new Error("[qa-load] safety check failed: fixture is not a V7 QA load fixture");
  }
}

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) throw new Error("[qa-load] DATABASE_URL is required");

const ids = [...new Set(users.map((u) => u.userId))];
const pool = new Pool({ connectionString: databaseUrl, max: 3 });
const client = await pool.connect();

try {
  const result = await client.query(
    `WITH load_users AS (
       SELECT id FROM users WHERE id::text = ANY($1::text[]) AND email LIKE '%@loadtest.invalid'
     ), granted AS (
       INSERT INTO billing_subscriptions (id, subject_kind, user_id, tier, status, current_period_start, current_period_end)
       SELECT 'qa-load-' || id::text, 'user', id, 'PAID', 'active', now(), now() + interval '30 days' FROM load_users
       ON CONFLICT (id) DO UPDATE
         SET status = 'active', current_period_start = EXCLUDED.current_period_start,
             current_period_end = EXCLUDED.current_period_end, updated_at = now()
     )
     SELECT id FROM load_users`,
    [ids]
  );

  if ((result.rowCount ?? 0) !== ids.length) {
    throw new Error(`[qa-load] safety mismatch: expected ${ids.length} QA users, found ${result.rowCount ?? 0}`);
  }

  console.log(`[qa-load] paid subscription granted to ${result.rowCount} QA users`);
  console.log(`[qa-load] env=${envPath}`);
  console.log("[qa-load] No token refresh is required: billing access is read from DB per request.");
} finally {
  client.release();
  await pool.end();
}
