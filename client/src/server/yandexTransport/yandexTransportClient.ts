import { cachedLoad } from "./yandexTransportCache";
import {
  YandexSearchResponse,
  YandexStationsListResponse,
  YandexTransportError,
} from "./yandexTransportTypes";

const YANDEX_RASP_BASE_URL = "https://api.rasp.yandex.net/v3.0";
const DEFAULT_TIMEOUT_MS = 10000;

type RequestParams = Record<string, string | number | boolean | null | undefined>;

function apiKey(): string {
  const key = process.env.YANDEX_RASP_API_KEY?.trim();
  if (!key) {
    throw new YandexTransportError(
      "YANDEX_RASP_API_KEY_NOT_CONFIGURED",
      "YANDEX_RASP_API_KEY is not configured",
      503
    );
  }
  return key;
}

async function requestYandex<T>(
  path: string,
  params: RequestParams,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<T> {
  const url = new URL(`${YANDEX_RASP_BASE_URL}${path}`);
  url.searchParams.set("apikey", apiKey());
  url.searchParams.set("format", "json");
  Object.entries(params).forEach(([key, value]) => {
    if (value !== null && value !== undefined && value !== "") {
      url.searchParams.set(key, String(value));
    }
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      if (response.status === 404) {
        throw new YandexTransportError(
          "YANDEX_ROUTE_NOT_FOUND",
          "No public transport options found",
          404
        );
      }
      const status = response.status === 400 ? 400 : 502;
      throw new YandexTransportError(
        response.status === 400 ? "YANDEX_RASP_BAD_REQUEST" : "YANDEX_RASP_UPSTREAM_ERROR",
        `Yandex Rasp API returned ${response.status}`,
        status
      );
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof YandexTransportError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new YandexTransportError("YANDEX_RASP_TIMEOUT", "Yandex Rasp API timeout", 504);
    }
    throw new YandexTransportError("YANDEX_RASP_UPSTREAM_ERROR", "Yandex Rasp API request failed", 502);
  } finally {
    clearTimeout(timeout);
  }
}

export function searchYandexSegments(params: RequestParams): Promise<YandexSearchResponse> {
  return cachedLoad(`segments:${JSON.stringify(params)}`, 5 * 60 * 1000, () =>
    requestYandex<YandexSearchResponse>("/search/", params));
}

export function cleanLang(lang: string | null): string {
  if (lang === "en_US" || lang === "be_BY" || lang === "tr_TR" || lang === "uk_UA") return lang;
  return "ru_RU";
}

/** The list weighs tens of megabytes: one copy per known language, only with the fields the search reads. */
export function getYandexStationsList(lang: string): Promise<YandexStationsListResponse> {
  const language = cleanLang(lang);
  return cachedLoad(`stations:${language}`, 24 * 60 * 60 * 1000, async () => {
    const data = await requestYandex<YandexStationsListResponse>("/stations_list/", { lang: language }, 20000);
    return {
      countries: data.countries?.map(({ title, regions }) => ({
        title,
        regions: regions?.map((region) => ({
          title: region.title,
          settlements: region.settlements?.map((settlement) => ({
            title: settlement.title,
            codes: settlement.codes,
            stations: settlement.stations?.map((station) => ({
              title: station.title,
              transport_type: station.transport_type,
              codes: station.codes,
            })),
          })),
        })),
      })),
    };
  });
}
