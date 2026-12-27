import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { queryOne } from "../db.js";
import { insertAiMessage, validateAttachments } from "../trips/routes/chat.js";
import { TRIP_SETTINGS_SQL, changeTripSettings, patchSchema, type TripSettingsRow } from "../trips/routes/index.js";
import { BudgetAllocationError } from "../trips/budgetAllocations.js";
import { exceedsBudgetCap, recalculateBudgetCategoriesInTx } from "../trips/budgetCurrency.js";
import { sendEmail } from "../lib/email.js";
import { hub } from "../ws/hub.js";
import { createServerChatCompletion } from "../llmProvider.js";
import { verifyAccess } from "../auth/jwt.js";
import { authorizeTrip } from "../trips/access.js";
import { getEffectiveBillingAccess } from "../billing/service.js";
import { approvePhotoCandidate, listPhotoCandidates, rollbackCatalogPhoto, searchAndStorePhotoCandidates, setPhotoCandidateStatus, type PhotoProvider } from "../catalog/photoCandidates.js";

export const internalRouter = Router();

function requireServiceAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.header("x-service-token");
  const expected = process.env.SERVICE_TOKEN;
  if (!expected || token !== expected) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

internalRouter.use(requireServiceAuth);


const photoSearchSchema = z.object({
  providers: z.array(z.enum(["wikimedia", "openverse", "pexels", "unsplash"])).max(4).optional(),
  perProvider: z.number().int().min(1).max(20).optional(),
});

internalRouter.get("/catalog/:catalogId/photo-candidates", async (req, res) => {
  try {
    return res.json({ items: await listPhotoCandidates(req.params.catalogId!) });
  } catch (error) {
    console.error("[catalog-photo] list failed", error);
    return res.status(500).json({ error: "Unable to list photo candidates" });
  }
});

internalRouter.post("/catalog/:catalogId/photo-candidates/search", async (req, res) => {
  const parsed = photoSearchSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Invalid photo search payload" });
  try {
    const result = await searchAndStorePhotoCandidates(req.params.catalogId!, {
      providers: parsed.data.providers as PhotoProvider[] | undefined,
      perProvider: parsed.data.perProvider,
    });
    return res.json(result);
  } catch (error) {
    console.error("[catalog-photo] search failed", error);
    return res.status(400).json({ error: error instanceof Error ? error.message : "Photo search failed" });
  }
});

const photoCandidateActionSchema = z.object({ action: z.enum(["approve", "reject", "reset"]), confirmRights: z.boolean().optional() });
internalRouter.patch("/catalog/:catalogId/photo-candidates/:candidateId", async (req, res) => {
  const parsed = photoCandidateActionSchema.safeParse(req.body);
  const candidateId = Number.parseInt(req.params.candidateId ?? "", 10);
  if (!parsed.success || !Number.isInteger(candidateId) || candidateId <= 0) {
    return res.status(400).json({ error: "Invalid photo candidate action" });
  }
  try {
    if (parsed.data.action === "approve") await approvePhotoCandidate(req.params.catalogId!, candidateId, { confirmRights: parsed.data.confirmRights });
    else await setPhotoCandidateStatus(req.params.catalogId!, candidateId, parsed.data.action === "reject" ? "rejected" : "candidate");
    return res.json({ ok: true, items: await listPhotoCandidates(req.params.catalogId!) });
  } catch (error) {
    console.error("[catalog-photo] action failed", error);
    return res.status(400).json({ error: error instanceof Error ? error.message : "Photo action failed" });
  }
});

internalRouter.post("/catalog/:catalogId/photo-rollback", async (req, res) => {
  try {
    const restored = await rollbackCatalogPhoto(req.params.catalogId!);
    return restored ? res.json({ ok: true }) : res.status(404).json({ error: "No previous catalog photo available" });
  } catch (error) {
    console.error("[catalog-photo] rollback failed", error);
    return res.status(500).json({ error: "Photo rollback failed" });
  }
});


const aiCompletionSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(["system", "user", "assistant"]),
    content: z.string().min(1).max(60_000),
  })).min(1).max(80),
  task: z.enum(["chat", "classify", "route", "validate"]).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().min(1).max(16_000).optional(),
});

internalRouter.post("/ai/chat-completions", async (req, res) => {
  const parsed = aiCompletionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid AI completion payload" });

  try {
    const providerResponse = await createServerChatCompletion({
      ...parsed.data,
      stream: false,
      title: "Vandrouka/Alesya",
    });
    const payload = await providerResponse.json();
    return res.status(200).json(payload);
  } catch (error) {
    console.error("[internal AI] completion failed:", error);
    return res.status(502).json({
      error: "AI provider unavailable",
      code: "AI_PROVIDER_UNAVAILABLE",
    });
  }
});

const aiMessageSchema = z.object({
  text: z.string().min(1).max(8000),
  attachments: z.array(z.unknown()).optional(),
});

internalRouter.post("/trips/:tripId/messages/ai", async (req, res) => {
  const tripId = req.params.tripId!;
  // Service authentication alone is not sufficient to access private trips.
  const bearer = req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const actor = bearer ? verifyAccess(bearer) : null;
  if (!actor?.sub) return res.status(401).json({ error: "User authentication required" });
  const access = await authorizeTrip(tripId, actor.sub, "chat:write");
  if (!access.ok) return res.status(access.status).json({ error: access.error, code: access.code });
  const billing = await getEffectiveBillingAccess(actor.sub, tripId);
  if (billing.tier === "FREE") return res.status(402).json({ error: "Paid plan required", code: "SUBSCRIPTION_REQUIRED" });

  const parsed = aiMessageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });

  const attachments = validateAttachments(parsed.data.attachments ?? []);
  const payload = await insertAiMessage(tripId, parsed.data.text, attachments);
  res.json(payload);
});

const adminTripPatchSchema = z.object({
  admin: z.object({ id: z.string().min(1), email: z.string(), role: z.string().min(1) }),
  changes: patchSchema.omit({ route: true }).strict(),
});

/** Trip settings edited in the admin panel. The panel checks the role; the trip rules are the member's own. */
internalRouter.patch("/trips/:tripId", async (req, res) => {
  const parsed = adminTripPatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });
  const tripId = req.params.tripId!;
  const { admin, changes } = parsed.data;
  let row: TripSettingsRow | undefined;
  try {
    const result = await changeTripSettings({ id: tripId }, null, changes, async (client, before) => {
      if (changes.totalBudget !== undefined) {
        const currency = changes.currency ?? before.currency;
        if (changes.totalBudget < 0 || exceedsBudgetCap(changes.totalBudget, currency)) {
          throw new BudgetAllocationError(400, "BUDGET_CAP_EXCEEDED", "Amount exceeds 1,000,000 BYN equivalent");
        }
        // The budget page shows the organizer's own limit once it is saved: it follows the new plan.
        await client.query(
          `UPDATE trip_personal_budgets p SET total_limit = $1, updated_at = now()
           FROM trips t WHERE t.id = $2 AND p.trip_id = t.id AND p.user_id = t.owner_id`,
          [changes.totalBudget, tripId],
        );
      }
      if (changes.currency !== undefined && changes.currency !== before.currency) {
        await recalculateBudgetCategoriesInTx(client, tripId, changes.currency);
      }
      const after = await client.query<TripSettingsRow>(TRIP_SETTINGS_SQL, [tripId]);
      row = after.rows[0];
      await client.query(
        `INSERT INTO admin_audit_log
           (admin_id, admin_email, admin_role, action, resource, resource_id, before_json, after_json)
         VALUES ($1, $2, $3, 'trip.update', 'trips', $4, $5::jsonb, $6::jsonb)`,
        [admin.id, admin.email, admin.role, tripId, JSON.stringify(before), JSON.stringify(row)],
      );
    });
    if (result.code !== "OK") return res.status(result.status).json({ code: result.code, error: "Trip change refused" });
  } catch (error) {
    if (error instanceof BudgetAllocationError) {
      return res.status(error.status).json({ code: error.code, error: error.message });
    }
    throw error;
  }
  if (changes.totalBudget !== undefined) hub.broadcast(tripId, { type: "budget_updated" });
  res.json({ ok: true, row });
});

/** The admin panel has hidden or restored a message: open chats follow what is stored now. */
internalRouter.post("/trips/:tripId/messages/:messageId/moderated", async (req, res) => {
  const { tripId, messageId } = req.params;
  const message = await queryOne<{ is_deleted: boolean }>(
    "SELECT is_deleted FROM messages WHERE id = $1 AND trip_id = $2",
    [messageId, tripId],
  );
  if (!message) return res.status(404).json({ error: "Message not found" });
  hub.broadcast(tripId!, { type: message.is_deleted ? "message_deleted" : "message_restored", messageId });
  res.json({ ok: true });
});

const revokeTripAccessSchema = z.object({
  userId: z.string().min(1),
  reason: z.string().trim().min(1).max(120).optional(),
});

internalRouter.post("/trips/:tripId/revoke-access", async (req, res) => {
  const parsed = revokeTripAccessSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });
  hub.disconnectUser(
    req.params.tripId!,
    parsed.data.userId,
    parsed.data.reason ?? "Trip access revoked"
  );
  res.json({ ok: true });
});

const payloadAdminEmailSchema = z.object({
  purpose: z.literal("payload-admin-password-reset"),
  to: z.string().email().max(254),
  subject: z.string().min(1).max(180),
  text: z.string().min(1).max(10_000),
  html: z.string().min(1).max(20_000),
});

internalRouter.post("/payload-admin/email", async (req, res) => {
  const parsed = payloadAdminEmailSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });

  const admin = await queryOne<{ id: number }>(
    "SELECT id FROM cms.admin_users WHERE lower(email)=lower($1)",
    [parsed.data.to],
  );
  if (!admin) return res.status(404).json({ error: "Admin not found" });

  const publicOrigin = (process.env.PUBLIC_APP_URL ?? "https://beltripplanner.com").replace(/\/$/, "");
  if (req.header("x-admin-origin") !== publicOrigin) {
    return res.status(403).json({ error: "Invalid origin" });
  }
  const resetPrefix = `${publicOrigin}/admin/reset/`;
  if (!parsed.data.html.includes(resetPrefix) || !parsed.data.text.includes(resetPrefix)) {
    return res.status(400).json({ error: "Invalid reset URL" });
  }

  await sendEmail({
    to: parsed.data.to,
    subject: parsed.data.subject,
    text: parsed.data.text,
    html: parsed.data.html,
  });
  res.json({ ok: true });
});
