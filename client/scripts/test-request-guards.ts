/** What Next decides about a request before it answers or passes it on: access, limits, language of the visitor. */
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { NextRequest } from "next/server";

// The marker package refuses to load outside of the Next server build.
registerHooks({
  resolve: (specifier, context, next) => specifier === "server-only"
    ? { url: "data:text/javascript,", format: "module", shortCircuit: true }
    : next(specifier, context),
});
// The bundler provides `require` for the dictionaries of the server.
Object.assign(globalThis, { require: createRequire(new URL("../src/i18n/messages.ts", import.meta.url)) });

Object.assign(process.env, {
  NODE_ENV: "production",
  ADMIN_ALLOWED_IPS: "198.51.100.7",
  SERVICE_TOKEN: "request-guards-token",
  BACKEND_URL: "http://backend.test",
  YANDEX_RASP_API_KEY: "test-key",
});
delete process.env.OPENROUTER_API_KEY;

type Call = { url: URL; headers: Headers };
let calls: Call[] = [];
let answer: (url: URL) => Response = () => Response.json({});
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  calls.push({ url, headers: new Headers(init?.headers) });
  return answer(url);
}) as typeof fetch;

// Without a model and a catalog the routes report failures; they are not the subject here.
console.error = console.warn = () => {};

const { middleware } = await import("../src/middleware");
const open = (path: string, headers: Record<string, string> = {}) =>
  middleware(new NextRequest(new URL(path, "https://site.test"), { headers }));

// ── The admin panel answers only to the allowed address, however its address is written ──
const visitor = { "x-real-ip": "203.0.113.5" };
const admin = { "x-real-ip": "198.51.100.7" };
for (const path of [
  "/admin", "/admin/collections/pages", "/admin-login", "/ru/admin", "/zh/admin/login", "/ru/ru/admin", "/en//admin",
  "/api/admin/dashboard", "/be/api/admin/dashboard", "/ru/api/admin-users/me", "/api/%61dmin-users/me", "/ru/api/%70ages",
]) {
  assert.equal(open(path, visitor).status, 403, `${path} is closed for a visitor`);
  assert.notEqual(open(path, admin).status, 403, `${path} is open for the administrator`);
}
for (const path of ["/", "/ru", "/ru/events", "/ru/administration", "/en/places/admin", "/api/contact", "/ru/100%"]) {
  assert.notEqual(open(path, visitor).status, 403, `${path} stays public`);
}
assert.equal(open("/admin", { "x-forwarded-for": "198.51.100.7, 203.0.113.5" }).status, 403, "the proxy writes the last entry");
assert.notEqual(open("/admin", { "x-forwarded-for": "203.0.113.5, 198.51.100.7" }).status, 403);
assert.equal(open("/ru/events", visitor).headers.get("x-middleware-rewrite"), "https://site.test/events");

Object.assign(process.env, { NODE_ENV: "test" });

// ── Requests that spend a provider quota are counted per visitor ──
for (const [first, second] of [["/api/ai/chat", "/en/api/ai/route"], ["/api/transport/yandex/route", "/ru/api/transport/yandex/route"]]) {
  for (let index = 0; index < 20; index += 1) {
    const forged = { "x-forwarded-for": `10.0.0.${index}, 203.0.113.60` };
    assert.notEqual(open(index % 2 ? first! : second!, forged).status, 429);
  }
  assert.equal(open(first!, { "x-forwarded-for": "10.0.1.1, 203.0.113.60" }).status, 429);
  assert.equal(open(second!, { "x-forwarded-for": "203.0.113.60" }).status, 429);
  assert.notEqual(open(first!, { "x-forwarded-for": "203.0.113.61" }).status, 429, "another visitor is not affected");
}

// ── Alesya's service routes need a signed-in person ──
const aiRequest = (headers: Record<string, string> = {}) => new NextRequest("https://site.test/api/ai", {
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify({ message: "Замки", firstMessage: "Замки", userMessage: "Замки" }),
});
for (const name of ["chat", "classify", "trip-meta", "route", "alesya-intent", "alesya-scope", "live-services"]) {
  const { POST } = await import(`../src/app/api/ai/${name}/route`) as { POST: (req: NextRequest) => Promise<Response> };
  calls = [];
  assert.equal((await POST(aiRequest())).status, 401, `${name} without a session`);
  assert.equal(calls.length, 0, `${name} asks nobody for a stranger`);

  answer = () => Response.json({ error: "Unauthorized" }, { status: 401 });
  assert.equal((await POST(aiRequest({ Authorization: "Bearer expired" }))).status, 401, `${name} with an old session`);
  assert.deepEqual(calls.map(({ url }) => url.pathname), ["/api/auth/me"]);

  answer = (url) => url.pathname === "/api/auth/me" ? Response.json({ id: "anna" }) : Response.json({}, { status: 404 });
  assert.notEqual((await POST(aiRequest({ cookie: "vandrouka.accessToken=token-anna" }))).status, 401, `${name} for a signed-in person`);
}

// ── Letters and messages use the language of the site, not of the server between ──
answer = () => Response.json({ ok: true });
const bff = async (path: string, headers: Record<string, string>) => {
  const { POST } = await import(`../src/app/api/${path}/route`) as { POST: (req: NextRequest) => Promise<Response> };
  calls = [];
  const form = new FormData();
  form.set("requestType", "event");
  await POST(new NextRequest(`https://site.test/api/${path}`, {
    method: "POST",
    headers: { "x-real-ip": "203.0.113.5", ...headers },
    body: path === "partner-requests" ? form : JSON.stringify({ action: "register", email: "anna@example.test" }),
  }));
  assert.equal(calls.length, 1, path);
  assert.equal(calls[0]!.headers.get("x-beltrip-client-ip"), "203.0.113.5", `${path} passes the visitor on`);
  return calls[0]!.headers.get("accept-language");
};
for (const path of ["auth/session", "auth/email-link", "auth/verification-code", "auth/verify-email", "contact", "partner-requests"]) {
  assert.equal(await bff(path, { cookie: "vandrouka.language=zh", "accept-language": "ru-RU" }), "zh", `${path}: chosen language`);
  assert.equal(await bff(path, { "accept-language": "en-GB,en;q=0.9" }), "en-GB,en;q=0.9", `${path}: language of the browser`);
}

// ── The station list is downloaded once, whatever language is asked for ──
const { searchYandexStations } = await import("../src/server/yandexTransport");
calls = [];
let isDown = true;
answer = () => isDown ? Response.json({}, { status: 500 }) : Response.json({
  countries: [{ title: "Беларусь", regions: [{ title: "", settlements: [{ title: "Минск", codes: { yandex_code: "c157" }, stations: [] }] }] }],
});
await assert.rejects(searchYandexStations("Минск"));
isDown = false;
calls = [];
const found = await Promise.all(["ru_RU", "xx_1", "xx_2", ""].map((lang) => searchYandexStations("Minsk", lang)));
assert.deepEqual(found.map((stations) => stations[0]?.code), ["c157", "c157", "c157", "c157"]);
assert.equal(calls.length, 1);

console.log("request guards passed: admin addresses, provider limits, sessions, visitor language, station list");
