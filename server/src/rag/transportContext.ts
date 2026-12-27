/**
 * Server-side transport context for RAG pipeline.
 * Light wrapper over Yandex Rasp API, usable from Express backend.
 */

export type TransportLeg = {
  from: string;
  to: string;
  mode: string;
  durationMinutes: number;
  options: Array<{
    title: string;
    number: string | null;
    departure: string | null;
    arrival: string | null;
    price: number | null;
  }>;
};

const YANDEX_RASP_URL = "https://api.rasp.yandex.net/v3.0";
const DEFAULT_TTL = 30 * 60 * 1000;
const STATIONS_TTL = 24 * 60 * 60 * 1000;
/** After a failed download everybody goes without the list for this long. */
const STATIONS_RETRY_AFTER = 2 * 60 * 1000;
/** The city names come from people, so only the latest answers stay in memory. */
const MAX_CACHED_LEGS = 500;

/** Lower-case settlement title and the code to search with, in the order of the provider. */
type StationDirectory = Array<{ title: string; code: string }>;

let stations: { expiresAt: number; list: Promise<StationDirectory | null> } | null = null;
const transportCache = new Map<string, { expiresAt: number; value: TransportLeg }>();

function apiKey(): string | null {
  return process.env.YANDEX_RASP_API_KEY?.trim() || null;
}

async function yandexRequest<T>(path: string, params: Record<string, string>): Promise<T | null> {
  const key = apiKey();
  if (!key) return null;

  const url = new URL(`${YANDEX_RASP_URL}${path}`);
  url.searchParams.set("apikey", key);
  url.searchParams.set("format", "json");
  for (const [k, v] of Object.entries(params)) {
    if (v) url.searchParams.set(k, v);
  }

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function downloadStations(): Promise<StationDirectory | null> {
  const data = await yandexRequest<{
    countries?: Array<{
      regions?: Array<{
        settlements?: Array<{
          title?: string;
          codes?: { yandex?: string; yandex_code?: string };
          stations?: Array<{
            title?: string;
            transport_type?: string;
            codes?: { yandex?: string };
          }>;
        }>;
      }>;
    }>;
  }>("/stations_list/", { lang: "ru_RU" });
  if (!data?.countries) return null;

  const list: StationDirectory = [];
  for (const country of data.countries) {
    for (const region of country.regions ?? []) {
      for (const settlement of region.settlements ?? []) {
        const code = settlement.codes?.yandex
          ?? settlement.codes?.yandex_code
          ?? settlement.stations?.find((station) => station.codes?.yandex)?.codes?.yandex;
        if (code) list.push({ title: (settlement.title ?? "").toLowerCase(), code });
      }
    }
  }
  return list;
}

/** The provider has one list for all cities: everybody shares one download a day, also while it is running. */
function stationDirectory(): Promise<StationDirectory | null> {
  if (stations && stations.expiresAt > Date.now()) return stations.list;
  const current = { expiresAt: Date.now() + STATIONS_TTL, list: downloadStations().catch(() => null) };
  stations = current;
  void current.list.then((list) => {
    if (!list) current.expiresAt = Date.now() + STATIONS_RETRY_AFTER;
  });
  return current.list;
}

function findStationCode(directory: StationDirectory, city: string): string | undefined {
  const needle = city.toLowerCase().trim();
  return directory.find(({ title }) => title.includes(needle))?.code;
}

function remember(cacheKey: string, value: TransportLeg): TransportLeg {
  transportCache.delete(cacheKey);
  transportCache.set(cacheKey, { expiresAt: Date.now() + DEFAULT_TTL, value });
  if (transportCache.size > MAX_CACHED_LEGS) transportCache.delete(transportCache.keys().next().value!);
  return value;
}

export async function fetchTransportBetween(
  from: string,
  to: string,
  date?: string,
  transportTypes = "train,bus,suburban"
): Promise<TransportLeg | null> {
  const key = apiKey();
  if (!key) return null;

  const dateStr = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10);
  const normalizedTypes = transportTypes.trim() || "train,bus,suburban";
  const cacheKey = `${from}|${to}|${dateStr}|${normalizedTypes}`;
  const cached = transportCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const directory = await stationDirectory();
  const unknown: TransportLeg = { from, to, mode: "unknown", durationMinutes: 0, options: [] };
  if (!directory) return unknown;
  const fromCode = findStationCode(directory, from);
  const toCode = findStationCode(directory, to);
  if (!fromCode || !toCode) return remember(cacheKey, unknown);

  const data = await yandexRequest<{
    search?: { from?: { title?: string }; to?: { title?: string }; date?: string };
    segments?: Array<{
      thread?: {
        title?: string;
        number?: string;
        transport_type?: string;
        carrier?: { title?: string };
      };
      from?: { title?: string };
      to?: { title?: string };
      departure?: string;
      arrival?: string;
      duration?: number;
      tickets_info?: {
        places?: Array<{ price?: { whole?: number; cents?: number } }>;
      };
    }>;
  }>("/search/", {
    from: fromCode,
    to: toCode,
    date: dateStr,
    transport_types: normalizedTypes,
    transfers: "true",
  });

  if (!data?.segments?.length) {
    return remember(cacheKey, { from, to, mode: "none", durationMinutes: 0, options: [] });
  }

  const options = data.segments.slice(0, 4).map((seg) => {
    const pricePlace = seg.tickets_info?.places?.find((p) => p.price?.whole != null);
    const cents = pricePlace?.price?.cents ?? 0;
    const whole = pricePlace?.price?.whole ?? 0;
    const priceRaw = cents || whole ? Number(`${whole}.${String(cents).padStart(2, "0")}`) : null;

    return {
      title: seg.thread?.title ?? "рейс",
      number: seg.thread?.number ?? null,
      departure: seg.departure ?? null,
      arrival: seg.arrival ?? null,
      price: priceRaw,
    };
  });

  const mode = data.segments[0]?.thread?.transport_type || "mixed";
  const avgDuration = Math.round(
    data.segments.reduce((sum, s) => sum + (s.duration ?? 0), 0) / data.segments.length / 60
  );

  return remember(cacheKey, { from, to, mode, durationMinutes: avgDuration, options });
}

export function formatTransportContext(legs: TransportLeg[]): string {
  if (!legs.length) return "";
  const lines = legs.map((leg) => {
    const options = leg.options.length
      ? ` | Рейсы: ${leg.options
          .slice(0, 3)
          .map((o) => `${o.title} (${o.departure?.slice(11, 16) ?? "?"}–${o.arrival?.slice(11, 16) ?? "?"}${o.price ? `, ${o.price} BYN` : ""})`)
          .join("; ")}`
      : "";
    return `${leg.from} → ${leg.to}: ${leg.mode}, ~${leg.durationMinutes} мин${options}`;
  });
  return `=== Транспорт (Яндекс Расписания) ===\n${lines.join("\n")}`;
}