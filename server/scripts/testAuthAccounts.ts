/**
 * Registration, sign-in and e-mail confirmation against a real database.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import nodemailer from "nodemailer";

process.env.JWT_SECRET ??= "auth-accounts-test-secret-0123456789abcdef";
process.env.SERVICE_TOKEN ??= "auth-accounts-test-token-0123456789abcdef";
process.env.PUBLIC_APP_URL = "https://app.example.test";
process.env.SMTP_HOST = "smtp.example.test";
process.env.SMTP_AUTH_REQUIRED = "false";
process.env.EMAIL_FROM = "qa@example.test";
process.env.EMAIL_VERIFICATION_REQUIRED = "true";
process.env.EMAIL_VERIFICATION_TEMPORARY_BYPASS = "false";
process.env.APP_ENV = "qa";
process.env.QA_AUTH_ATTEMPTS = "10000";

type Mail = { to: string; text: string };
const mails: Mail[] = [];
Object.assign(nodemailer, {
  createTransport: () => ({ sendMail: async (mail: Mail) => void mails.push(mail), verify: async () => true }),
});

const { createApp } = await import("../src/app.js");
const { MAX_CODE_FAILURES, MAX_EMAIL_CHANGES_PER_HOUR } = await import("../src/auth/emailVerification.js");
const { verifyAccess, verifyRefresh } = await import("../src/auth/jwt.js");
const { pool, query, queryOne } = await import("../src/db.js");

const server = http.createServer(createApp(["http://localhost:3000"]));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
const run = randomUUID().slice(0, 8);
const address = (name: string) => `${name}-${run}@example.test`;

type Reply = { status: number; body: Record<string, any> };
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const response = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, any> };
}
const post = (path: string, body: unknown, headers?: Record<string, string>) => call("POST", path, body, headers);
const register = (email: string, password: string) => post("/auth/register", { email, password, name: password });
const login = (email: string, password: string) => post("/auth/login", { email, password });
const lastMail = (email: string) => {
  const mail = mails.filter((item) => item.to === email).at(-1);
  assert.ok(mail, `no message for ${email}`);
  return {
    code: /\b(\d{6})\b/.exec(mail.text)![1]!,
    token: /token=([0-9a-f]{64})/.exec(mail.text)![1]!,
  };
};
/** The only link of a message without a code. */
const linkToken = (email: string) => {
  const mail = mails.filter((item) => item.to === email).at(-1);
  assert.ok(mail, `no message for ${email}`);
  return /token=([0-9a-f]{64})/.exec(mail.text)![1]!;
};
const oauth = (email: string, providerId: string, extra: Record<string, unknown> = {}) =>
  post("/auth/oauth", { provider: "google", providerId, email, name: "Google Name", ...extra }, { "x-service-token": process.env.SERVICE_TOKEN! });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
/** Registers, confirms and signs in. */
const member = async (name: string) => {
  const email = address(name);
  const created = await register(email, `${name}-password`);
  const verified = await post("/auth/verify-email", { email, code: lastMail(email).code, registrationId: created.body.registrationId });
  assert.equal(verified.status, 200);
  return { email, password: `${name}-password`, id: verified.body.user.id as string, access: verified.body.accessToken as string, refresh: verified.body.refreshToken as string };
};
const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  await check("registration, confirmation by code and sign-in", async () => {
    const email = address("plain");
    const created = await register(email, "password-1");
    assert.equal(created.status, 201);
    assert.equal((await login(email, "password-1")).status, 403);
    const verified = await post("/auth/verify-email", { email, code: lastMail(email).code, registrationId: created.body.registrationId });
    assert.equal(verified.status, 200);
    assert.ok(verified.body.accessToken && verified.body.refreshToken);
    assert.equal((await login(email, "password-1")).status, 200);
    assert.equal((await register(email, "password-2")).body.code, "EMAIL_ALREADY_REGISTERED");
    assert.equal((await login(email, "password-1")).status, 200);
  });

  await check("a repeated registration does not change the account before confirmation", async () => {
    const email = address("repeat");
    await register(email, "first-password");
    const before = await queryOne("SELECT password_hash, name FROM users WHERE email = $1", [email]);
    assert.equal((await register(email, "second-password")).status, 202);
    assert.deepEqual(await queryOne("SELECT password_hash, name FROM users WHERE email = $1", [email]), before);
    assert.equal((await login(email, "first-password")).status, 403);
    assert.equal((await login(email, "second-password")).status, 403);
    assert.equal((await login(email, "third-password")).status, 401);
  });

  await check("the browser that registered gets its own password, whichever code is typed", async () => {
    const email = address("owner");
    await register(email, "stranger-password");
    const strangerCode = lastMail(email).code;
    const own = await register(email, "owner-password");
    const verified = await post("/auth/verify-email", { email, code: strangerCode, registrationId: own.body.registrationId });
    assert.equal(verified.status, 200, "an earlier code stays valid");
    assert.equal((await login(email, "owner-password")).status, 200);
    assert.equal((await login(email, "stranger-password")).status, 401);
  });

  await check("signing in with the newer password before confirming keeps that password", async () => {
    const email = address("signin");
    await register(email, "older-password");
    await register(email, "newer-password");
    const pending = await login(email, "newer-password");
    assert.equal(pending.status, 403);
    await post("/auth/verification-code", { email });
    assert.equal((await post("/auth/verify-email", { email, code: lastMail(email).code, registrationId: pending.body.registrationId })).status, 200);
    assert.equal((await login(email, "newer-password")).status, 200);
  });

  await check("a repeated message keeps the credentials of the registration that asked for it", async () => {
    const email = address("resend");
    await register(email, "first-password");
    const own = await register(email, "resend-password");
    await post("/auth/verification-code", { email, registrationId: own.body.registrationId });
    const verified = await call("GET", `/auth/verify-email?token=${lastMail(email).token}`);
    assert.equal(verified.status, 200);
    assert.equal(verified.body.passwordCleared, false);
    assert.equal((await login(email, "resend-password")).status, 200);
    assert.equal((await login(email, "first-password")).status, 401);
  });

  await check("a confirmation that belongs to no registration leaves no password behind", async () => {
    for (const path of ["/auth/email-code", "/auth/verification-code"]) {
      const email = address(`unclaimed${path.length}`);
      await register(email, "unclaimed-password");
      await post(path, { email });
      const verified = await post("/auth/verify-email", { email, code: lastMail(email).code });
      assert.equal(verified.status, 200);
      assert.equal(verified.body.passwordCleared, true);
      assert.equal((await login(email, "unclaimed-password")).status, 401);
      assert.equal((await post("/auth/refresh", { refreshToken: verified.body.refreshToken })).status, 200);
    }
  });

  await check("a password set through the reset link confirms the address and stays", async () => {
    const email = address("reset");
    await register(email, "registered-password");
    const letter = lastMail(email).token;
    await post("/auth/forgot-password", { email });
    const reset = /token=([0-9a-f-]{36})/.exec(mails.filter((item) => item.to === email).at(-1)!.text)![1]!;
    assert.equal((await post("/auth/reset-password", { token: reset, password: "chosen-password" })).status, 200);
    assert.equal((await login(email, "chosen-password")).status, 200);
    assert.equal((await call("GET", `/auth/verify-email?token=${letter}`)).status, 400);
    assert.equal((await login(email, "chosen-password")).status, 200);
    assert.equal((await login(email, "registered-password")).status, 401);
  });

  await check("Google confirms the address it vouches for and nothing else", async () => {
    const email = address("google");
    await register(email, "earlier-password");
    assert.equal((await oauth(email, `g-${run}`, { emailVerified: false })).status, 403);
    const claimed = await oauth(email, `g-${run}`, { emailVerified: true });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.body.user.isVerified, true);
    assert.equal((await login(email, "earlier-password")).status, 401);

    const known = await member("googleknown");
    assert.equal((await oauth(known.email, `k-${run}`)).status, 200);
    assert.equal((await login(known.email, known.password)).status, 200, "a confirmed account keeps its password");
    await query("UPDATE users SET is_verified = false WHERE id = $1", [known.id]);
    assert.equal((await oauth(known.email, `k-${run}`)).body.user.isVerified, true, "an account linked earlier is confirmed too");
  });

  await check("a new address works only after its link is opened by the account itself", async () => {
    const owner = await member("mover");
    const target = address("moved");
    const change = (email: string) => call("PATCH", "/profile", { profile: { email, homeCity: "Брест" } }, bearer(owner.access));
    const saved = await change(target);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.profile.email, owner.email);
    assert.equal(saved.body.profile.homeCity, "Брест");
    assert.equal(saved.body.pendingEmail, target);
    assert.equal(saved.body.security.emailVerified, true);
    assert.equal((await login(owner.email, owner.password)).status, 200);
    const link = `/auth/verify-email?token=${linkToken(target)}`;
    assert.ok(!/\b\d{6}\b/.test(mails.filter((item) => item.to === target).at(-1)!.text), "the message has no code");

    const stranger = await call("GET", link);
    assert.equal(stranger.status, 401);
    assert.equal(stranger.body.code, "SIGN_IN_REQUIRED");
    assert.ok(!stranger.body.accessToken);
    const other = await member("bystander");
    assert.equal((await call("GET", link, undefined, bearer(other.access))).status, 401);

    // Signing in with a code meanwhile does not cancel the change.
    await post("/auth/email-code", { email: owner.email });
    assert.equal((await post("/auth/verify-email", { email: owner.email, code: lastMail(owner.email).code })).status, 200);

    const confirmed = await call("GET", link, undefined, bearer(owner.access));
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.user.email, target);
    assert.equal(confirmed.body.passwordCleared, false);
    assert.equal((await login(target, owner.password)).status, 200);
    assert.equal((await login(owner.email, owner.password)).status, 401);
    assert.equal((await call("GET", link, undefined, bearer(owner.access))).status, 400, "the link works once");

    const late = address("contested");
    assert.equal((await change(late)).status, 200);
    const contested = `/auth/verify-email?token=${linkToken(late)}`;
    await register(late, "late-password");
    assert.equal((await call("GET", contested, undefined, bearer(owner.access))).status, 409);
    assert.equal((await change(other.email)).status, 409);

    const statuses = [];
    for (let index = 0; index < MAX_EMAIL_CHANGES_PER_HOUR; index += 1) statuses.push((await change(address(`many${index}`))).status);
    assert.ok(statuses.includes(429), statuses.join(","));
  });

  await check("each token is accepted only for its own purpose, older sessions go on", async () => {
    const user = await member("tokens");
    assert.equal((await call("GET", "/auth/me", undefined, bearer(user.access))).status, 200);
    assert.equal((await call("GET", "/auth/me", undefined, bearer(user.refresh))).status, 401);
    assert.equal(verifyAccess(user.refresh), null);
    assert.equal(verifyRefresh(user.access), null);

    // Issued before tokens named their purpose.
    const secret = process.env.JWT_SECRET!;
    const oldAccess = jwt.sign({ sub: user.id, email: user.email, name: "Old" }, secret, { expiresIn: "15m" });
    const oldRefresh = jwt.sign({ sub: user.id }, secret, { expiresIn: "30d", jwtid: randomUUID() });
    await query("INSERT INTO refresh_tokens (token, user_id, expires_at) VALUES ($1, $2, now() + interval '30 days')", [oldRefresh, user.id]);
    assert.equal((await call("GET", "/auth/me", undefined, bearer(oldAccess))).status, 200);
    assert.equal((await call("GET", "/auth/me", undefined, bearer(oldRefresh))).status, 401);
    const renewed = await post("/auth/refresh", { refreshToken: oldRefresh });
    assert.equal(renewed.status, 200);
    assert.equal((await post("/auth/refresh", { refreshToken: oldRefresh })).status, 401);
    assert.equal((await call("GET", "/auth/me", undefined, bearer(renewed.body.accessToken))).status, 200);
  });

  await check("e-mail links: overlap works, replay and expiry fail", async () => {
    const email = address("link");
    await register(email, "link-password-1");
    await register(email, "link-password-2");
    const older = lastMail(email).token;
    await post("/auth/verification-code", { email });
    assert.equal((await call("GET", `/auth/verify-email?token=${older}`)).status, 200);
    assert.equal((await login(email, "link-password-2")).status, 200);
    assert.equal((await call("GET", `/auth/verify-email?token=${older}`)).status, 400);

    const late = address("late");
    await register(late, "late-password");
    const { code, token } = lastMail(late);
    await query("UPDATE email_verification_challenges SET expires_at = now() - interval '1 minute' WHERE token = $1", [token]);
    await query("UPDATE users SET email_verification_expires = now() - interval '1 minute' WHERE email = $1", [late]);
    const expired = await post("/auth/verify-email", { email: late, code });
    assert.equal(expired.status, 400);
    assert.match(expired.body.error, /истёк/);
    assert.equal((await call("GET", `/auth/verify-email?token=${token}`)).status, 400);
  });

  await check("sign-in and code endpoints do not tell whether an account exists", async () => {
    const known = address("known");
    await register(known, "known-password");
    const unknown = address("unknown");
    const wrongPassword = await login(known, "wrong-password");
    assert.equal(wrongPassword.status, 401);
    assert.deepEqual(wrongPassword, await login(unknown, "wrong-password"));
    const { code } = lastMail(known);
    assert.deepEqual(
      await post("/auth/verify-email", { email: known, code: wrongCode(code) }),
      await post("/auth/verify-email", { email: unknown, code: wrongCode(code) })
    );
    assert.equal((await post("/auth/verification-code", { email: unknown })).status, 200);
  });

  await check("wrong codes are limited per account from any address, the link still works", async () => {
    const email = address("guess");
    await register(email, "guess-password");
    const { code, token } = lastMail(email);
    const guesses = await Promise.all(
      Array.from({ length: MAX_CODE_FAILURES * 3 }, (_, index) =>
        post("/auth/verify-email", { email, code: wrongCode(code) }, { "x-forwarded-for": `10.9.${index}.1` }))
    );
    assert.equal(guesses.filter((reply) => reply.status === 400).length, MAX_CODE_FAILURES);
    assert.equal(guesses.filter((reply) => reply.body.code === "VERIFICATION_ATTEMPTS_EXCEEDED").length, MAX_CODE_FAILURES * 2);
    await post("/auth/verification-code", { email });
    assert.equal((await post("/auth/verify-email", { email, code: lastMail(email).code })).status, 429, "a new code does not reset the counter");
    assert.equal((await call("GET", `/auth/verify-email?token=${token}`)).status, 200);
    assert.equal((await login(email, "guess-password")).status, 200);
  });

  await check("friend request letters use the configured address", async () => {
    const tokens: Record<string, string> = {};
    for (const name of ["inviter", "invitee"]) {
      const email = address(name);
      await register(email, `${name}-password`);
      tokens[name] = (await post("/auth/verify-email", { email, code: lastMail(email).code })).body.accessToken;
    }
    const reply = await post(
      "/friends/requests",
      { email: address("invitee") },
      { authorization: `Bearer ${tokens.inviter}`, origin: "https://evil.example.test" }
    );
    assert.ok(reply.status < 300, JSON.stringify(reply));
    const letter = mails.filter((item) => item.to === address("invitee")).at(-1)!;
    assert.ok(letter.text.includes("https://app.example.test/"), letter.text);
    assert.ok(!JSON.stringify(letter).includes("evil.example.test"));
  });

  console.log(`Account contract: ${passed} passed`);
} finally {
  await query("DELETE FROM users WHERE email LIKE $1", [`%-${run}@example.test`]);
  server.close();
  server.closeAllConnections();
  await pool.end();
}
