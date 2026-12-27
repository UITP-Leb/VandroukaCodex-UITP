import { NextRequest } from "next/server";
import { z } from "zod";

import { ROLE_SETS } from "@/admin/rolePolicy";
import { AdminHttpError, adminErrorResponse, adminPool, requireAdmin } from "@/admin/server";
import { changedTripFields, tripRefusalText, type StoredTripFields } from "@/admin/tripChange";
import { getBackendApiUrl } from "@/lib/backendUrl";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((text) => {
  const [year, month, day] = text.split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}, "Некорректная календарная дата").nullable();
const schema = z.object({
  name: z.string().trim().min(1).max(1000).optional(),
  startDate: dateSchema.optional(),
  endDate: dateSchema.optional(),
  totalBudget: z.number().min(0).max(100_000_000).optional(),
  currency: z.enum(["BYN", "RUB", "USD", "EUR"]).optional(),
  workspaceMode: z.enum(["solo", "group"]).optional(),
}).refine((value) => Object.keys(value).length > 0, "Нет изменений");

/**
 * Express makes the change: the rules of the trip, its calendar and budget, the
 * audit entry and the messages to open pages belong to one place.
 */
export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(req.headers, ROLE_SETS.operations);
    const body = schema.parse(await req.json());
    const { id } = await context.params;
    const token = process.env.SERVICE_TOKEN?.trim();
    if (!token) throw new AdminHttpError(503, "SERVICE_TOKEN не настроен");

    const stored = await adminPool().query<StoredTripFields>(
      `SELECT id, name, to_char(start_date::date, 'YYYY-MM-DD') AS start_date,
              to_char(end_date::date, 'YYYY-MM-DD') AS end_date, total_budget, currency, workspace_mode
       FROM public.trips WHERE id=$1`,
      [id],
    );
    const current = stored.rows[0];
    if (!current) throw new AdminHttpError(404, "Поездка не найдена");
    const changes = changedTripFields(body, current);
    if (Object.keys(changes).length === 0) return Response.json({ ok: true, row: current });

    const response = await fetch(`${getBackendApiUrl()}/internal/trips/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-service-token": token },
      body: JSON.stringify({ admin: { id: String(admin.id), email: admin.email, role: admin.role }, changes }),
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    const payload = await response.json().catch(() => ({})) as { code?: string; row?: StoredTripFields };
    if (!response.ok) throw new AdminHttpError(response.status, tripRefusalText(payload.code));
    return Response.json({ ok: true, row: payload.row });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
