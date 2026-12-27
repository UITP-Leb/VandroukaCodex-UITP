import { NextRequest } from "next/server";

import { reindexCatalogPlace } from "@/admin/catalogRag";
import { ROLE_SETS } from "@/admin/rolePolicy";
import { AdminHttpError, adminErrorResponse, adminPool, requireAdmin, withTransaction, writeAdminAudit } from "@/admin/server";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(req.headers, ROLE_SETS.content);
    const { id } = await context.params;
    const exists = await adminPool().query("SELECT id, name FROM public.location_catalog WHERE id=$1", [id]);
    if (!exists.rows[0]) throw new AdminHttpError(404, "Место не найдено");

    const { rag } = await reindexCatalogPlace(id);

    await withTransaction((client) => writeAdminAudit(client, admin, "catalog.rag-reindex", "location_catalog", id,
      null, { rag, name: exists.rows[0].name }));
    return Response.json({ ok: rag === "updated", rag });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
