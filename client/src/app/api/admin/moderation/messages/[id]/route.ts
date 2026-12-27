import { NextRequest } from "next/server";
import { z } from "zod";

import { DELETED_BY_PARTICIPANT_SQL } from "@/admin/messageModeration";
import { ROLE_SETS } from "@/admin/rolePolicy";
import { AdminHttpError, adminErrorResponse, requireAdmin, withTransaction, writeAdminAudit } from "@/admin/server";
import { getBackendApiUrl } from "@/lib/backendUrl";

const schema = z.object({ isDeleted: z.boolean() });

/** The change is stored already: a chat that misses the event shows it after the next load. */
async function notifyOpenChats(tripId: string, messageId: string): Promise<boolean> {
  const token = process.env.SERVICE_TOKEN?.trim();
  if (!token) return false;
  try {
    const response = await fetch(
      `${getBackendApiUrl()}/internal/trips/${encodeURIComponent(tripId)}/messages/${encodeURIComponent(messageId)}/moderated`,
      { method: "POST", headers: { "x-service-token": token }, cache: "no-store", signal: AbortSignal.timeout(5_000) },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(req.headers, ROLE_SETS.moderation);
    const body = schema.parse(await req.json());
    const { id } = await context.params;
    const row = await withTransaction(async (client) => {
      const before = await client.query(
        `SELECT m.id, m.trip_id, m.is_deleted, m.deleted_by, ${DELETED_BY_PARTICIPANT_SQL} AS deleted_by_participant
         FROM public.messages m WHERE m.id=$1 FOR UPDATE`,
        [id],
      );
      if (!before.rows[0]) throw new AdminHttpError(404, "Сообщение не найдено");
      const { deleted_by_participant: deletedByParticipant, ...current } = before.rows[0];
      // Another moderator was faster, or the participant has deleted it: who did it stays recorded.
      if (current.is_deleted === body.isDeleted) return current;
      if (deletedByParticipant) {
        throw new AdminHttpError(409, "Это сообщение удалил сам участник. Вернуть его в чат нельзя.");
      }
      const updated = await client.query(
        "UPDATE public.messages SET is_deleted=$1, deleted_by=NULL WHERE id=$2 RETURNING id, trip_id, is_deleted, deleted_by",
        [body.isDeleted, id],
      );
      await writeAdminAudit(client, admin, body.isDeleted ? "message.hide" : "message.restore", "messages", id, current, updated.rows[0]);
      return updated.rows[0];
    });
    const notified = await notifyOpenChats(String(row.trip_id), id);
    return Response.json({ ok: true, row, notified });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
