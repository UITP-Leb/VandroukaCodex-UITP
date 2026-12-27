import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { clientIpBucket, resolveClientIp } from "../lib/clientIp.js";
import { geocodeSearch, geocodeReverse, type GeocodeResult } from "../lib/geocoder.js";

export const geocodeRouter = Router();

const perVisitor = {
  windowMs: 60_000,
  legacyHeaders: false,
  message: { error: "Too many geocoding requests" },
  keyGenerator: (req: Request) => clientIpBucket(resolveClientIp(req)),
};
/**
 * The provider answers about 54 lookups a minute for the whole server, so one visitor gets a part
 * of them. An answer from the cache costs nothing and is not counted here.
 */
const lookupLimit = rateLimit({
  ...perVisitor,
  max: 20,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.locals.geocodeCached === true,
});
geocodeRouter.use("/geocode", rateLimit({ ...perVisitor, max: 60 }), lookupLimit);

function sendResult(res: Response, result: GeocodeResult) {
  res.locals.geocodeCached = result.cached === true;
  if (!result.ok) return res.status(200).json({ ok: false, reason: result.reason ?? "not-found" });
  return res.json({ ok: true, cached: !!result.cached, hit: result.hit });
}

function detectedHasHouse(q: string): boolean {
  return /[, ]\d+[а-яА-Яa-zA-Z\/-]?$/u.test(q) || /\b\d{1,5}\b/.test(q);
}

geocodeRouter.get("/geocode", async (req: Request, res: Response) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!q) {
    res.status(400).json({ error: "Missing q" });
    return;
  }

  const expectedCity =
    typeof req.query.city === "string" ? req.query.city.trim() : undefined;
  const expectedStreet =
    typeof req.query.street === "string" ? req.query.street.trim() : undefined;
  const allowOutsideBelarus =
    req.query.allowOutsideBelarus === "1" || req.query.allowOutsideBelarus === "true";

  const result = await geocodeSearch(q, {
    expectedCity,
    expectedStreet,
    hasHouseNumber: detectedHasHouse(q),
    allowOutsideBelarus,
  });

  sendResult(res, result);
});

geocodeRouter.get("/geocode/reverse", async (req: Request, res: Response) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    res.status(400).json({ error: "Missing or invalid lat/lon" });
    return;
  }

  const result = await geocodeReverse(lat, lon);
  sendResult(res, result);
});
