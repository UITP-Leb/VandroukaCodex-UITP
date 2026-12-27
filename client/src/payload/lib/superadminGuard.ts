import type { PostgresAdapter } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres";
import { APIError, type PayloadRequest } from "payload";

const LEAVING_KEY = "superadminsLeaving";

/**
 * Only a superadmin can create accounts and change roles, so one must remain.
 * The rows are locked until the change commits: two parallel requests cannot
 * each count on the other account. A bulk operation runs its documents side by
 * side in one transaction; the shared set makes them see each other.
 */
export async function keepOneSuperadmin(req: PayloadRequest, id: string | number): Promise<void> {
  const leaving = (req.context[LEAVING_KEY] ??= new Set<string>()) as Set<string>;
  leaving.add(String(id));

  const adapter = req.payload.db as unknown as PostgresAdapter;
  const transactionId = await req.transactionID;
  const db = (transactionId ? adapter.sessions[String(transactionId)]?.db : undefined) ?? adapter.drizzle;
  const { rows } = await db.execute<{ id: string | number }>(
    sql`SELECT id FROM cms.admin_users WHERE role = 'superadmin' ORDER BY id FOR UPDATE`,
  );
  if (rows.some((row) => !leaving.has(String(row.id)))) return;
  leaving.delete(String(id));
  throw new APIError(
    "Это последний суперадминистратор. Сначала назначьте суперадминистратором другого сотрудника.",
    409,
    null,
    true,
  );
}
