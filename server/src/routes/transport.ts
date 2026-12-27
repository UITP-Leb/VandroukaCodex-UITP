import { Router } from "express";
import { fetchTransportBetween } from "../rag/transportContext.js";

export const transportRouter = Router();

type PublicTransportType = "train" | "bus" | "flight" | "suburban" | "unknown";

function normalizeType(value: string): PublicTransportType {
  if (value === "train") return "train";
  if (value === "bus") return "bus";
  if (value === "plane" || value === "flight") return "flight";
  if (value === "suburban") return "suburban";
  return "unknown";
}

/** "mixed" and "flight" are names of this platform, the provider has its own. */
function providerTypes(value: string): string {
  const types = value.toLowerCase().split(",").flatMap((type) => {
    const name = type.trim();
    if (name === "mixed") return ["train", "bus", "suburban"];
    return name === "flight" ? ["plane"] : [name];
  });
  return [...new Set(types)].filter((type) => ["train", "bus", "suburban", "plane"].includes(type)).join(",");
}

function stationCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[cs]\d{1,12}$/.test(value.trim()) ? value.trim() : undefined;
}

transportRouter.get("/yandex/route", async (req, res) => {
  const from = String(req.query.from ?? req.query.fromPointId ?? "").trim();
  const to = String(req.query.to ?? req.query.toPointId ?? "").trim();
  const date = String(req.query.date ?? "").trim() || undefined;
  const transportTypes = providerTypes(String(req.query.transportTypes ?? req.query.transportType ?? "mixed"));
  const stationCodes = { from: stationCode(req.query.fromStationCode), to: stationCode(req.query.toStationCode) };

  if ((!from && !stationCodes.from) || (!to && !stationCodes.to)) {
    return res.status(400).json({
      source: "yandex-rasp",
      error: "YANDEX_RASP_BAD_REQUEST",
      message: "Both from and to are required",
      options: [],
    });
  }

  try {
    const leg = await fetchTransportBetween(from, to, date, transportTypes, stationCodes);
    if (!leg) {
      return res.status(503).json({
        source: "yandex-rasp",
        from,
        to,
        date: date ?? new Date().toISOString().slice(0, 10),
        error: "YANDEX_RASP_API_KEY_NOT_CONFIGURED",
        message: "Yandex Rasp API is not configured",
        options: [],
      });
    }

    if (leg.options.length === 0) {
      return res.status(404).json({
        source: "yandex-rasp",
        from,
        to,
        date: date ?? new Date().toISOString().slice(0, 10),
        error: "YANDEX_ROUTE_NOT_FOUND",
        message: "No public transport options found",
        options: [],
      });
    }

    return res.json({
      source: "yandex-rasp",
      from,
      to,
      date: date ?? new Date().toISOString().slice(0, 10),
      options: leg.options.map((option, index) => ({
        id: `${normalizeType(option.mode)}-${option.number ?? index}-${option.departure ?? index}`,
        transportType: normalizeType(option.mode),
        title: option.title,
        fromTitle: from,
        toTitle: to,
        departureTime: option.departure,
        arrivalTime: option.arrival,
        durationMinutes: option.durationMinutes,
        price: option.price ? { ...option.price, estimated: false } : null,
        carrier: option.carrier,
        number: option.number,
        sourceUrl: null,
        canBookDirectly: false,
        actionLabel: "Open schedule",
        hasTransfers: option.hasTransfers,
      })),
    });
  } catch (error) {
    console.error("[transport] Yandex route failed:", error);
    return res.status(502).json({
      source: "yandex-rasp",
      from,
      to,
      date: date ?? new Date().toISOString().slice(0, 10),
      error: "YANDEX_RASP_UPSTREAM_ERROR",
      message: "Yandex transport request failed",
      options: [],
    });
  }
});
