import "server-only";

import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { getPayload } from "payload";
import { ZodError } from "zod";

import config from "@payload-config";
import { requireServerEnv } from "@/lib/env";
import { adminIpAllowed } from "@/middleware";
import { validationMessage } from "@/payload/lib/validationMessage";
import { csvLine } from "./csv";
import { ADMIN_ROLES, isAdminRole, type AdminRole } from "./rolePolicy";

export { ADMIN_ROLES, type AdminRole } from "./rolePolicy";

export type AdminSession = {
  id: string | number;
  email: string;
  name: string;
  role: AdminRole;
};

let pool: Pool | undefined;

export function adminPool(): Pool {
  pool ??= new Pool({ connectionString: requireServerEnv("DATABASE_URL"), max: 8 });
  return pool;
}

export async function requireAdmin(
  headers: Headers,
  allowed: readonly AdminRole[] = ADMIN_ROLES,
): Promise<AdminSession> {
  if (!adminIpAllowed({ headers })) throw new AdminHttpError(403, "Доступ в админ-панель с этого адреса закрыт");
  const payload = await getPayload({ config });
  const { user } = await payload.auth({ headers });
  if (!user) throw new AdminHttpError(401, "Требуется вход в админ-панель");

  const adminUser = user as unknown as { email?: string; name?: string; role?: string };
  const rawRole = adminUser.role;
  if (!isAdminRole(rawRole) || !allowed.includes(rawRole)) {
    throw new AdminHttpError(403, "Недостаточно прав");
  }

  return {
    id: user.id,
    email: String(adminUser.email ?? ""),
    name: String(adminUser.name ?? "Администратор"),
    role: rawRole,
  };
}

export class AdminHttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

/** Multipart headers around the file itself. */
const FORM_OVERHEAD_BYTES = 64 * 1024;

export async function readUploadForm(req: Request, maxFileBytes: number): Promise<FormData> {
  if (Number(req.headers.get("content-length") ?? 0) > maxFileBytes + FORM_OVERHEAD_BYTES) {
    throw new AdminHttpError(413, `Файл слишком большой. Максимум ${Math.round(maxFileBytes / 1024 / 1024)} МБ.`);
  }
  try {
    return await req.formData();
  } catch {
    throw new AdminHttpError(400, "Файл получен не полностью. Повторите загрузку.");
  }
}

export async function withTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await adminPool().connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function writeAdminAudit(
  client: PoolClient,
  admin: AdminSession,
  action: string,
  resource: string,
  resourceId: string,
  beforeValue: QueryResultRow | null,
  afterValue: QueryResultRow | null,
): Promise<void> {
  await client.query(
    `INSERT INTO public.admin_audit_log
       (admin_id, admin_email, admin_role, action, resource, resource_id, before_json, after_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [
      String(admin.id),
      admin.email,
      admin.role,
      action,
      resource,
      resourceId,
      beforeValue ? JSON.stringify(beforeValue) : null,
      afterValue ? JSON.stringify(afterValue) : null,
    ],
  );
}

export async function writeAdminAuditEvent(
  admin: AdminSession,
  action: string,
  resource: string,
  resourceId: string,
  beforeValue: QueryResultRow | null,
  afterValue: QueryResultRow | null,
): Promise<void> {
  await adminPool().query(
    `INSERT INTO public.admin_audit_log
       (admin_id, admin_email, admin_role, action, resource, resource_id, before_json, after_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [
      String(admin.id),
      admin.email,
      admin.role,
      action,
      resource,
      resourceId,
      beforeValue ? JSON.stringify(beforeValue) : null,
      afterValue ? JSON.stringify(afterValue) : null,
    ],
  );
}

export function adminErrorResponse(error: unknown, fieldLabels?: Record<string, string>): Response {
  if (error instanceof AdminHttpError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof ZodError) {
    return Response.json({ error: validationMessage(error, fieldLabels) }, { status: 400 });
  }
  console.error("[admin-api]", error);
  return Response.json({ error: "Не удалось выполнить запрос" }, { status: 500 });
}

const CSV_CHUNK_ROWS = 1000;

/** Streams the whole result of a query: a cursor keeps the memory of a long export constant. */
export async function csvResponse(sql: string, params: unknown[], filename: string): Promise<Response> {
  const client = await adminPool().connect();
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await client.query("ROLLBACK").then(() => client.release(), (error: Error) => client.release(error));
  };
  const next = () => client.query<QueryResultRow>(`FETCH ${CSV_CHUNK_ROWS} FROM admin_export`);
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(`DECLARE admin_export NO SCROLL CURSOR FOR ${sql}`, params);
    let chunk = await next();
    const columns = chunk.fields.map((field) => field.name);
    const encoder = new TextEncoder();
    let header = `\uFEFF${csvLine(columns)}`;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const lines = chunk.rows.map((row) => `\n${csvLine(columns.map((column) => row[column]))}`);
          controller.enqueue(encoder.encode(header + lines.join("")));
          header = "";
          if (chunk.rows.length < CSV_CHUNK_ROWS) {
            await close();
            controller.close();
            return;
          }
          chunk = await next();
        } catch (error) {
          await close();
          controller.error(error);
        }
      },
      cancel: close,
    });
    return new Response(body, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` },
    });
  } catch (error) {
    await close();
    throw error;
  }
}
