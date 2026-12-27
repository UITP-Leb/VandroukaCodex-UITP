import { existsSync, readFileSync } from "node:fs";
import { getYandexTransportRoute } from "../src/server/yandexTransport";

function loadEnvFile(path: string) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] ??= value;
  }
}

loadEnvFile(".env.local");

if (!process.env.YANDEX_RASP_API_KEY?.trim()) {
  console.log("SKIPPED: YANDEX_RASP_API_KEY is not set, nothing was checked");
  process.exit(2);
}

// A date in the past has no schedules, and a broken search would look like a correct answer.
const date = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);

const route = await getYandexTransportRoute({
  from: "Minsk",
  to: "Brest",
  date,
  transportTypes: "train,bus,suburban",
  lang: "ru_RU",
});

const first = route.options[0];
if (!first) {
  console.error("mixed route returned no options");
  process.exit(1);
}

if (!["train", "bus", "suburban"].includes(first.transportType)) {
  console.error(`mixed route returned invalid source mode: ${first.transportType}`);
  process.exit(1);
}

console.log(
  `Mixed route source mode OK: ${first.transportType} ${first.title} ${first.departureTime ?? ""} -> ${first.arrivalTime ?? ""}`,
);
