import { realProviderEnv } from "./env/runtime.mjs";
import { QaReport, assert, baseUrl, recordedEvents, request } from "./lib.mjs";

const report = new QaReport("providers");
const real = realProviderEnv();

/** The stack runs without real keys, so a provider is checked only when its key was given. */
const checkWith = (keys, name, fn) => {
  const missing = keys.filter((key) => !real[key]).map((key) => `QA_REAL_${key}`);
  return missing.length ? report.skip(name, `${missing.join(", ")} is not set`) : report.check(name, fn);
};
const google = ["AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET"];
/** A production build signs in only at the public address, whatever host the stack has; its cookies are marked as secure. */
const isPublicAddress = (cookies) => cookies.includes("__Host-authjs.csrf-token=");

await checkWith(google, "Google OAuth provider is configured", async () => {
  const { response, body } = await request("/api/auth/providers", { base: baseUrl });
  assert(response.status === 200 && body?.google, `Google provider ${response.status}`);
});

await checkWith(google, "Google OAuth callback matches current host", async () => {
  const csrfResponse = await fetch(`${baseUrl}/api/auth/csrf`, { redirect: "manual" });
  const csrf = await csrfResponse.json();
  const cookieValues = typeof csrfResponse.headers.getSetCookie === "function"
    ? csrfResponse.headers.getSetCookie()
    : [csrfResponse.headers.get("set-cookie") ?? ""];
  const cookie = cookieValues.map((value) => value.split(";", 1)[0]).filter(Boolean).join("; ");
  const form = new URLSearchParams({ csrfToken: csrf.csrfToken, callbackUrl: `${baseUrl}/auth/callback` });
  const signInResponse = await fetch(`${baseUrl}/api/auth/signin/google`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie, "X-Auth-Return-Redirect": "1" },
    body: form,
  });
  const payload = await signInResponse.json().catch(() => ({}));
  const authorizationUrl = payload.url ?? signInResponse.headers.get("location");
  assert(typeof authorizationUrl === "string" && authorizationUrl.includes("accounts.google.com"), `Google authorization URL ${signInResponse.status}`);
  const googleUrl = new URL(authorizationUrl);
  const redirectUri = googleUrl.searchParams.get("redirect_uri");
  const signInOrigin = isPublicAddress(cookie) ? "https://beltripplanner.com" : baseUrl;
  assert(redirectUri === `${signInOrigin}/api/auth/callback/google`, `Google redirect_uri ${redirectUri}`);
  assert(googleUrl.searchParams.get("prompt") === "select_account", "Google must require explicit account selection");
});

await report.check("Auth.js logout clears Google session cookie", async () => {
  const csrfResponse = await fetch(`${baseUrl}/api/auth/csrf`);
  const csrf = await csrfResponse.json();
  const csrfCookies = typeof csrfResponse.headers.getSetCookie === "function"
    ? csrfResponse.headers.getSetCookie()
    : [csrfResponse.headers.get("set-cookie") ?? ""];
  const cookie = csrfCookies.map((value) => value.split(";", 1)[0]).filter(Boolean).join("; ");
  const secureCookiePrefix = isPublicAddress(cookie) ? "__Secure-" : "";
  const sessionCookieName = `${secureCookiePrefix}authjs.session-token`;
  const response = await fetch(`${baseUrl}/api/auth/signout`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `${cookie}; ${sessionCookieName}=qa-release-invalid-session`,
      "X-Auth-Return-Redirect": "1",
    },
    body: new URLSearchParams({ csrfToken: csrf.csrfToken, callbackUrl: `${baseUrl}/auth` }),
  });
  const clearedCookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""];
  assert(response.status === 200, `Auth.js signout ${response.status}`);
  assert(
    clearedCookies.some((value) => value.includes(`${sessionCookieName}=`) && /Max-Age=0/i.test(value)),
    "Auth.js session cookie was not cleared",
  );
});

await checkWith(["YANDEX_RASP_API_KEY"], "Yandex station search returns Minsk", async () => {
  const { response, body } = await request("/api/transport/yandex/stations/search?q=Minsk&lang=ru_RU", { base: baseUrl, timeout: 30_000 });
  assert(response.status === 200 && Array.isArray(body?.stations) && body.stations.length > 0, `Yandex stations ${response.status}`);
});

await checkWith(["YANDEX_RASP_API_KEY"], "Yandex Moscow to Minsk flights are parameterized", async () => {
  const date = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const { response, body } = await request(`/api/transport/yandex/route?from=Moscow&to=Minsk&date=${date}&transportTypes=flight&lang=ru_RU`, { timeout: 30_000 });
  assert(response.status === 200 && Array.isArray(body?.options) && body.options.length > 0, `Yandex flight route ${response.status}`);
  assert(body.options.every((option) => option.transportType === "flight"), "another kind of transport was returned");
  assert(body.options.some((option) => /MOW|Moscow|Москва/i.test(JSON.stringify(option)) && /MSQ|Minsk|Минск/i.test(JSON.stringify(option))), "flight options lost endpoints");
});

// The only mailbox of a person that a QA suite may write to: the one its owner names here.
const mailbox = process.env.QA_TEST_EMAIL?.trim().toLowerCase() ?? "";
const recordedLetters = async () => (await recordedEvents()).mail.filter((item) => item.recipient === mailbox).length;
const checkMail = async () => {
  assert(real.SMTP_HOST, "QA_REAL_SMTP_HOST is not set");
  assert(/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(mailbox), "QA_TEST_EMAIL must be one address");
  assert(!/\.(?:test|invalid|example)$/.test(mailbox), "QA_TEST_EMAIL must be able to receive letters");
  const recordedBefore = await recordedLetters();
  // A letter goes only to an existing account. Registration creates it and sends the letter itself.
  const registration = await request("/api/auth/register", {
    method: "POST", body: JSON.stringify({ email: mailbox, password: `Qa!${crypto.randomUUID()}`, name: "QA mailbox" }), timeout: 30_000,
  });
  const sent = registration.response.status === 409
    ? await request("/api/auth/email-link", { base: baseUrl, method: "POST", body: JSON.stringify({ email: mailbox }), timeout: 30_000 })
    : registration;
  assert(sent.response.ok && sent.body?.ok && !sent.body.temporaryVerification, `email delivery ${sent.response.status}: ${sent.body?.error ?? "unknown"}`);
  assert(await recordedLetters() === recordedBefore, "the stack still records letters instead of sending them: restart it with QA_REAL_SMTP_HOST");
};
const mailName = "email verification delivery accepted";
if (process.env.QA_REQUIRE_EMAIL === "1" || (mailbox && real.SMTP_HOST)) await report.check(mailName, checkMail);
else report.skip(mailName, "QA_TEST_EMAIL (one mailbox of your own) and QA_REAL_SMTP_HOST are not set");

const output = await report.save();
if (output.results.some((item) => item.status === "failed")) process.exitCode = 1;
else if (output.results.some((item) => item.status === "skipped")) process.exitCode = 2;
