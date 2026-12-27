/**
 * A deleted message (alias `m`) that no moderator has hidden: its author removed
 * it. The admin panel leaves `deleted_by` empty and writes the audit log; an
 * author who has deleted the account since leaves it empty too.
 */
export const DELETED_BY_PARTICIPANT_SQL = `(m.is_deleted AND (
  m.deleted_by = m.user_id
  OR (m.deleted_by IS NULL AND 'message.hide' IS DISTINCT FROM (
    SELECT a.action FROM public.admin_audit_log a
    WHERE a.resource = 'messages' AND a.resource_id = m.id
    ORDER BY a.created_at DESC, a.id DESC LIMIT 1
  ))
) IS TRUE)`;
