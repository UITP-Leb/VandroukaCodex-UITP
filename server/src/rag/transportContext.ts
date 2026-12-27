/**
 * Server-side transport context for RAG pipeline.
 * Light wrapper over Yandex Rasp API, usable from Express backend.
 */

export type TransportPrice = { amount: number; currency: string };

export type TransportLeg = {
  from: string;
  to: string;
  mode: string;
  /** The fastest of the found options. */
  durationMinutes: number;
  options: Array<{
    title: string;
    number: string | null;
    carrier: string | null;
    mode: string;
    departure: string | null;
    arrival: string | null;
    durationMinutes: number;
    /** Null when the provider did not name the currency. */
    price: TransportPrice | null;
    hasTransfers: boolean;
  }>;
};

export type TransportStationCodes = { from?: string; to?: string };

/** The provider did not answer. It says nothing about the route, so the answer is never stored. */
export class TransportProviderError extends Error {}

const YANDEX_RASP_URL = "https://api.rasp.yandex.net/v3.0";
const DEFAULT_TTL = 30 * 60 * 1000;
const STATIONS_TTL = 24 * 60 * 60 * 1000;
/** The city names come from people, so only the latest answers stay in memory. */
const MAX_CACHED_LEGS = 500;

const transportCache = new Map<string, { expiresAt: number; value: TransportLeg }>();

function apiKey(): string | null {
  return process.env.YANDEX_RASP_API_KEY?.trim() || null;
}

/** Null means that the provider does not know the requested object. */
async function yandexRequest<T>(path: string, params: Record<string, string>, timeoutMs = 8000): Promise<T | null> {
  const url = new URL(`${YANDEX_RASP_URL}${path}`);
  url.searchParams.set("apikey", apiKey() ?? "");
  url.searchParams.set("format", "json");
  for (const [k, v] of Object.entries(params)) {
    if (v) url.searchParams.set(k, v);
  }

  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) return (await res.json()) as T;
  } catch {
    throw new TransportProviderError("Yandex Rasp did not answer");
  }
  if (res.status === 404) return null;
  throw new TransportProviderError(`Yandex Rasp answered ${res.status}`);
}

/** City names of the interface in other languages; the list of the provider is in Russian. */
const CITY_NAMES_RU: Record<string, string> = {
  minsk: "минск", мінск: "минск",
  brest: "брест", брэст: "брест",
  grodno: "гродно", hrodna: "гродно", гродна: "гродно",
  vitebsk: "витебск", віцебск: "витебск",
  gomel: "гомель", homel: "гомель",
  mogilev: "могилев", mahilyow: "могилев", магілеў: "могилев",
  novogrudok: "новогрудок", navahrudak: "новогрудок",
  dzerzhinsk: "дзержинск",
  baranovichi: "барановичи",
  bereza: "береза", byarosa: "береза",
  drogichin: "дрогичин",
  ivanovo: "иваново", ivanava: "иваново",
  pinsk: "пинск",
  mir: "мир", мір: "мир",
  korelichi: "кореличи", karelichy: "кореличи",
  nesvizh: "несвиж", нясвіж: "несвиж",
  orsha: "орша",
  molodechno: "молодечно",
  zaslavl: "заславль",
  slutsk: "слуцк",
  salihorsk: "солигорск", soligorsk: "солигорск",
  borisov: "борисов", barysaw: "борисов",
  moscow: "москва", moskva: "москва",
  "saint petersburg": "санкт-петербург", "st petersburg": "санкт-петербург",
  kaliningrad: "калининград",
  smolensk: "смоленск",
  warsaw: "варшава",
  vilnius: "вильнюс",
  riga: "рига",
  kyiv: "киев", kiev: "киев",
  tashkent: "ташкент",
  beijing: "пекин",
};

function normalizeCity(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type City = { code: string; isBelarus: boolean; stations: number };

type StationsList = {
  countries?: Array<{
    title?: string;
    regions?: Array<{
      settlements?: Array<{
        title?: string;
        codes?: { yandex?: string; yandex_code?: string };
        stations?: Array<{ codes?: { yandex?: string; yandex_code?: string } }>;
      }>;
    }>;
  }>;
};

let cityIndex: { expiresAt: number; value: Promise<Map<string, City[]>> } | null = null;

async function loadCityIndex(): Promise<Map<string, City[]>> {
  const data = await yandexRequest<StationsList>("/stations_list/", { lang: "ru_RU" }, 20_000);
  if (!data?.countries) throw new TransportProviderError("Yandex Rasp sent no stations");
  const index = new Map<string, City[]>();
  for (const country of data.countries) {
    const isBelarus = /^(беларусь|белоруссия)$/i.test(country.title?.trim() ?? "");
    for (const region of country.regions ?? []) {
      for (const settlement of region.settlements ?? []) {
        const name = normalizeCity(settlement.title ?? "");
        const stations = settlement.stations ?? [];
        const code = [settlement, ...stations].map((item) => item.codes?.yandex_code ?? item.codes?.yandex).find(Boolean);
        if (!name || !code) continue;
        index.set(name, [...(index.get(name) ?? []), { code, isBelarus, stations: stations.length }]);
      }
    }
  }
  return index;
}

/** One download of the large list serves all requests that need it; a failed one is asked again. */
function getCityIndex(): Promise<Map<string, City[]>> {
  if (!cityIndex || cityIndex.expiresAt <= Date.now()) {
    const entry = { expiresAt: Date.now() + STATIONS_TTL, value: loadCityIndex() };
    entry.value.catch(() => {
      if (cityIndex === entry) cityIndex = null;
    });
    cityIndex = entry;
  }
  return cityIndex.value;
}

/** Only the full name is a match: a part of it belongs to another town ("Мир" and "Владимир"). */
async function resolveStationCode(city: string): Promise<string | null> {
  const name = normalizeCity(city);
  const namesakes = (await getCityIndex()).get(CITY_NAMES_RU[name] ?? name) ?? [];
  const [best] = [...namesakes].sort(
    (a, b) => Number(b.isBelarus) - Number(a.isBelarus) || b.stations - a.stations,
  );
  return best?.code ?? null;
}

type SearchSegment = {
  thread?: {
    title?: string;
    number?: string;
    transport_type?: string;
    carrier?: { title?: string };
  };
  departure?: string;
  arrival?: string;
  duration?: number;
  has_transfers?: boolean;
  tickets_info?: {
    places?: Array<{ currency?: string; price?: { whole?: number; cents?: number } }>;
  };
};

function segmentPrice(segment: SearchSegment): TransportPrice | null {
  const place = segment.tickets_info?.places?.find((item) => item.price?.whole != null && item.currency);
  const amount = (place?.price?.whole ?? 0) + (place?.price?.cents ?? 0) / 100;
  return place?.currency && amount > 0 ? { amount, currency: place.currency.toUpperCase() } : null;
}

export async function fetchTransportBetween(
  from: string,
  to: string,
  date?: string,
  transportTypes = "train,bus,suburban",
  stationCodes: TransportStationCodes = {}
): Promise<TransportLeg | null> {
  const key = apiKey();
  if (!key) return null;

  const dateStr = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10);
  const normalizedTypes = transportTypes.trim() || "train,bus,suburban";
  const cacheKey = `${stationCodes.from ?? from}|${stationCodes.to ?? to}|${dateStr}|${normalizedTypes}`;
  const cached = transportCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return { ...cached.value, from, to };

  const [fromCode, toCode] = await Promise.all([
    stationCodes.from ?? resolveStationCode(from),
    stationCodes.to ?? resolveStationCode(to),
  ]);
  const data = fromCode && toCode
    ? await yandexRequest<{ segments?: SearchSegment[] }>("/search/", {
        from: fromCode,
        to: toCode,
        date: dateStr,
        transport_types: normalizedTypes,
        transfers: "true",
      })
    : null;

  const options = (data?.segments ?? []).slice(0, 4).map((segment) => ({
    title: segment.thread?.title ?? "рейс",
    number: segment.thread?.number ?? null,
    carrier: segment.thread?.carrier?.title ?? null,
    mode: segment.thread?.transport_type ?? "mixed",
    departure: segment.departure ?? null,
    arrival: segment.arrival ?? null,
    durationMinutes: Math.round((segment.duration ?? 0) / 60),
    price: segmentPrice(segment),
    hasTransfers: Boolean(segment.has_transfers),
  }));

  const modes = [...new Set(options.map((option) => option.mode))];
  const durations = options.map((option) => option.durationMinutes).filter((minutes) => minutes > 0);
  const result: TransportLeg = {
    from,
    to,
    mode: !fromCode || !toCode ? "unknown" : modes.length > 1 ? "mixed" : modes[0] ?? "none",
    durationMinutes: durations.length ? Math.min(...durations) : 0,
    options,
  };
  transportCache.delete(cacheKey);
  transportCache.set(cacheKey, { expiresAt: Date.now() + DEFAULT_TTL, value: result });
  if (transportCache.size > MAX_CACHED_LEGS) transportCache.delete(transportCache.keys().next().value!);
  return result;
}

export function formatTransportContext(legs: TransportLeg[]): string {
  if (!legs.length) return "";
  const lines = legs.map((leg) => {
    const options = leg.options.length
      ? ` | Рейсы: ${leg.options
          .slice(0, 3)
          .map((o) => {
            const details = [
              `${o.departure?.slice(11, 16) ?? "?"}–${o.arrival?.slice(11, 16) ?? "?"}`,
              o.mode,
              o.durationMinutes ? `${o.durationMinutes} мин` : null,
              o.price ? `${o.price.amount} ${o.price.currency}` : null,
            ];
            return `${o.title} (${details.filter(Boolean).join(", ")})`;
          })
          .join("; ")}`
      : "";
    const summary = leg.options.length ? `${leg.mode}, от ${leg.durationMinutes} мин` : "рейсы не найдены";
    return `${leg.from} → ${leg.to}: ${summary}${options}`;
  });
  return `=== Транспорт (Яндекс Расписания) ===\n${lines.join("\n")}`;
}
