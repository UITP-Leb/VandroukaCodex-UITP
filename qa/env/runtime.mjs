import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertQaDatabaseUrl, assertQaPort, assertQaServiceUrl } from "./safety.mjs";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const runtimeDir = path.join(repoRoot, "qa", ".runtime");
export const runtimeFile = path.join(runtimeDir, "runtime-env.json");
export const processFile = path.join(runtimeDir, "processes.json");
export const logDir = path.join(runtimeDir, "logs");
export const seedManifestFile = path.join(runtimeDir, "seed-manifest.json");

const randomSecret = (bytes = 24) => crypto.randomBytes(bytes).toString("base64url");
const randomPassword = () => `Qa!${randomSecret(18)}`;

// Trip A of the fixtures: the responsive suites open it.
const responsiveTripId = "20000000-0000-4000-8000-000000000002";

// Accounts of real providers that the code reads. QA works with recorded answers and never spends their limits.
const providerSettings = [
  "RESEND_API_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "GOOGLE_REDIRECT_URI", "GMAIL_SENDER_EMAIL",
  "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET",
  "YANDEX_RASP_API_KEY", "NEXT_PUBLIC_YANDEX_MAPS_API_KEY", "TAVILY_API_KEY", "GEOAPIFY_API_KEY", "PEXELS_API_KEY", "UNSPLASH_ACCESS_KEY",
  "WEBPAY_SHOP_ID", "WEBPAY_SECRET", "WEBPAY_CHECKOUT_URL",
  "NEXT_PUBLIC_POSTHOG_KEY", "POSTHOG_PROJECT_ID", "POSTHOG_PERSONAL_API_KEY",
];

/**
 * Keys that the shell or a developer's .env file holds and QA does not set itself.
 * Next.js and the server read those files too, but never replace a value that is already set, even an empty one.
 */
export function foreignKeys(runtime, root = repoRoot) {
  const names = Object.keys(process.env);
  for (const project of ["client", "server"]) {
    for (const name of fs.readdirSync(path.join(root, project))) {
      if (!name.startsWith(".env") || name.endsWith(".example")) continue;
      const text = fs.readFileSync(path.join(root, project, name), "utf8");
      names.push(...[...text.matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*[=:]/gm)].map((match) => match[1]));
    }
  }
  return [...new Set(names)].filter((name) => /^(?!QA_)[A-Z0-9_]+_(?:API_KEY|ACCESS_KEY|SECRET|TOKEN)$/.test(name) && !(name in runtime));
}

const realProviderSettings = [
  "OPENROUTER_API_KEY", "YANDEX_RASP_API_KEY", "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET",
  "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS", "SMTP_FROM", "EMAIL_FROM",
];

/**
 * Settings of real providers for the suites that check them. They come only from QA_REAL_* variables
 * of the command that starts the stack and are never written to the runtime file.
 */
export function realProviderEnv(source = process.env) {
  const given = {};
  for (const name of realProviderSettings) {
    const value = source[`QA_REAL_${name}`]?.trim();
    if (value) given[name] = value;
  }
  return {
    // Without this address the applications ask OpenRouter itself.
    ...(given.OPENROUTER_API_KEY ? { OPENROUTER_BASE_URL: "" } : {}),
    ...(given.SMTP_HOST ? { SMTP_PORT: "587", SMTP_REQUIRE_TLS: "true", SMTP_AUTH_REQUIRED: "true" } : {}),
    ...given,
  };
}

export function createRuntimeEnv() {
  const dbUser = "vandrouka_qa";
  const dbName = "vandrouka_qa";
  const dbPassword = randomSecret(20);
  const dbPort = assertQaPort(process.env.QA_DB_PORT || "55432");
  const databaseUrl = `postgresql://${dbUser}:${encodeURIComponent(dbPassword)}@127.0.0.1:${dbPort}/${dbName}`;
  return {
    QA_DB_USER: dbUser,
    QA_DB_NAME: dbName,
    QA_DB_PASSWORD: dbPassword,
    QA_DB_PORT: dbPort,
    QA_DATABASE_URL: databaseUrl,
    DATABASE_URL: databaseUrl,
    QA_API_URL: "http://127.0.0.1:4100",
    QA_BASE_URL: "http://127.0.0.1:3100",
    QA_FAKE_URL: "http://127.0.0.1:4200",
    QA_WS_URL: "ws://127.0.0.1:4100/ws",
    PORT: "4100",
    CORS_ORIGIN: "http://127.0.0.1:3100,http://localhost:3100",
    FRONTEND_URL: "http://127.0.0.1:3100",
    PUBLIC_APP_URL: "http://127.0.0.1:3100",
    NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3100",
    AUTH_URL: "http://127.0.0.1:3100",
    NEXTAUTH_URL: "http://127.0.0.1:3100",
    BACKEND_URL: "http://127.0.0.1:4100",
    NEXT_PUBLIC_API_URL: "http://127.0.0.1:4100/api",
    NEXT_PUBLIC_WS_URL: "ws://127.0.0.1:4100/ws",
    JWT_SECRET: randomSecret(32),
    SERVICE_TOKEN: randomSecret(32),
    AUTH_SECRET: randomSecret(32),
    PAYLOAD_SECRET: randomSecret(32),
    EMAIL_VERIFICATION_SECRET: randomSecret(32),
    EMAIL_VERIFICATION_REQUIRED: "true",
    EMAIL_VERIFICATION_TEMPORARY_BYPASS: "false",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: "4125",
    SMTP_SECURE: "false",
    SMTP_REQUIRE_TLS: "false",
    SMTP_AUTH_REQUIRED: "false",
    SMTP_USER: "",
    SMTP_PASS: "",
    SMTP_FROM: "qa-sender@example.test",
    EMAIL_FROM: "qa-sender@example.test",
    NOMINATIM_BASE: "http://127.0.0.1:4200",
    OSRM_BASE: "http://127.0.0.1:4200",
    OSRM_BASE_URL: "http://127.0.0.1:4200",
    GEOCODER_MIN_INTERVAL_MS: "0",
    OPENROUTER_API_KEY: "qa-local-openrouter-fixture",
    OPENROUTER_BASE_URL: "http://127.0.0.1:4200/api/v1",
    ...Object.fromEntries(providerSettings.map((name) => [name, ""])),
    QA_DISABLE_EXTERNAL_STARTUP_TASKS: "true",
    // A production build closes /admin until the allowlist is set.
    ADMIN_ALLOWED_IPS: "127.0.0.1,::1,::ffff:127.0.0.1",
    // Browser suites sign in hundreds of times from one address.
    QA_AUTH_ATTEMPTS: "100000",
    NEXT_PUBLIC_POSTHOG_ENABLED: "false",
    NEXT_PUBLIC_QA_MODE: "true",
    NEXT_TELEMETRY_DISABLED: "1",
    QA_REQUIRE_AUTH: "1",
    QA_PROVISION: "0",
    QA_ORGANIZER_EMAIL: "qa-organizer-a@example.test",
    QA_ORGANIZER_PASSWORD: randomPassword(),
    QA_MEMBER_EMAIL: "qa-member@example.test",
    QA_MEMBER_PASSWORD: randomPassword(),
    QA_OUTSIDER_EMAIL: "qa-outsider@example.test",
    QA_OUTSIDER_PASSWORD: randomPassword(),
    QA_ORGANIZER_B_EMAIL: "qa-organizer-b@example.test",
    QA_ORGANIZER_B_PASSWORD: randomPassword(),
    QA_CURATOR_EMAIL: "qa-curator@example.test",
    QA_CURATOR_PASSWORD: randomPassword(),
    QA_UNVERIFIED_EMAIL: "qa-unverified@example.test",
    QA_UNVERIFIED_PASSWORD: randomPassword(),
    QA_LOCKED_EMAIL: "qa-locked@example.test",
    QA_LOCKED_PASSWORD: randomPassword(),
    ADMIN_EMAIL: "qa-payload-admin@example.test",
    ADMIN_PASSWORD: randomPassword(),
    ADMIN_NAME: "QA Payload Admin",
    QA_RESPONSIVE_TRIP_ID: responsiveTripId,
  };
}

export function ensureRuntimeEnv() {
  fs.mkdirSync(logDir, { recursive: true });
  if (!fs.existsSync(runtimeFile)) {
    fs.writeFileSync(runtimeFile, `${JSON.stringify(createRuntimeEnv(), null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  } else {
    const current = JSON.parse(fs.readFileSync(runtimeFile, "utf8"));
    const generated = createRuntimeEnv();
    const merged = { ...generated, ...current };
    // Deterministic QA must never inherit or retain a real provider credential.
    for (const name of [...providerSettings, "OPENROUTER_API_KEY", "OPENROUTER_BASE_URL"]) merged[name] = generated[name];
    if (process.env.QA_DB_PORT !== undefined) {
      const dbPort = assertQaPort(process.env.QA_DB_PORT);
      const databaseUrl = new URL(String(current.QA_DATABASE_URL || merged.QA_DATABASE_URL));
      databaseUrl.port = dbPort;
      merged.QA_DB_PORT = dbPort;
      merged.QA_DATABASE_URL = databaseUrl.toString();
      merged.DATABASE_URL = merged.QA_DATABASE_URL;
    }
    if (Object.keys(merged).some((key) => merged[key] !== current[key])) {
      fs.writeFileSync(runtimeFile, `${JSON.stringify(merged, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    }
  }
  return loadRuntimeEnv(true);
}

export function loadRuntimeEnv(required = false) {
  if (!fs.existsSync(runtimeFile)) {
    if (required) throw new Error("QA runtime is missing. Run npm run qa:env:up first.");
    return {};
  }
  const values = JSON.parse(fs.readFileSync(runtimeFile, "utf8"));
  const overridable = new Set(["QA_DB_PORT", "QA_DATABASE_URL", "QA_API_URL", "QA_BASE_URL", "QA_FAKE_URL", "QA_WS_URL"]);
  const runtime = Object.fromEntries(Object.entries(values).map(([key, value]) => [
    key, overridable.has(key) && process.env[key] !== undefined ? process.env[key] : value,
  ]));
  runtime.DATABASE_URL = runtime.QA_DATABASE_URL;
  // The browser suites sign in to /admin with the account that the fixtures create.
  runtime.QA_ADMIN_EMAIL = runtime.ADMIN_EMAIL;
  runtime.QA_ADMIN_PASSWORD = runtime.ADMIN_PASSWORD;
  for (const name of foreignKeys(runtime)) runtime[name] = "";
  for (const [key, value] of Object.entries(runtime)) process.env[key] = String(value);
  const databaseUrl = runtime.QA_DATABASE_URL;
  assertQaDatabaseUrl(databaseUrl);
  assertQaServiceUrl(runtime.QA_API_URL, "QA_API_URL", ["http:"]);
  assertQaServiceUrl(runtime.QA_BASE_URL, "QA_BASE_URL", ["http:"]);
  assertQaServiceUrl(runtime.QA_FAKE_URL, "QA_FAKE_URL", ["http:"]);
  assertQaServiceUrl(runtime.QA_WS_URL, "QA_WS_URL", ["ws:"]);
  return runtime;
}

export function publicRuntimeSummary(values) {
  const databaseUrl = new URL(values.QA_DATABASE_URL);
  return {
    api: values.QA_API_URL,
    app: values.QA_BASE_URL,
    fakeServices: values.QA_FAKE_URL,
    database: { host: databaseUrl.hostname, port: Number(databaseUrl.port), name: values.QA_DB_NAME, user: values.QA_DB_USER },
    accountAliases: ["organizer-a", "organizer-b", "member", "outsider", "curator", "unverified", "locked", "payload-admin"],
  };
}
