/**
 * Registration, sign-in, e-mail confirmation, profile and account deletion against a real database.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import path from "node:path";
import nodemailer from "nodemailer";
import sharp from "sharp";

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
process.env.SMTP_RETRY_DELAY_MS = "0";

type Mail = { to: string; subject: string; text: string; replyTo?: string };
const mails: Mail[] = [];
let mailboxRejects = false;
Object.assign(nodemailer, {
  createTransport: () => ({
    sendMail: async (mail: Mail) => {
      if (mailboxRejects) throw new Error("mailbox unavailable");
      mails.push(mail);
    },
    verify: async () => true,
  }),
});

const { createApp } = await import("../src/app.js");
const { MAX_CODE_FAILURES, MAX_EMAIL_CHANGES_PER_HOUR } = await import("../src/auth/emailVerification.js");
const { verifyAccess, verifyRefresh } = await import("../src/auth/jwt.js");
const { pool, query, queryOne } = await import("../src/db.js");
const { emailSupportAddress } = await import("../src/lib/email.js");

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
type Account = { id: string; email: string; name: string; password: string; accessToken: string; refreshToken: string; bearer: Record<string, string> };
async function account(name: string): Promise<Account> {
  const email = address(name);
  const password = `${name}-password`;
  const created = await register(email, password);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { user, accessToken, refreshToken } = (await post("/auth/verify-email", { email, code: lastMail(email).code })).body;
  return { id: user.id, email, name: password, password, accessToken, refreshToken, bearer: { authorization: `Bearer ${accessToken}` } };
}
async function uploadAvatar(owner: Account, colour: string): Promise<string> {
  const form = new FormData();
  const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: colour } }).png().toBuffer();
  form.append("avatar", new Blob([new Uint8Array(image)], { type: "image/png" }), "photo.png");
  const response = await fetch(`${base}/uploads/avatar`, { method: "POST", headers: owner.bearer, body: form });
  assert.equal(response.status, 200);
  return ((await response.json()) as { avatar: string }).avatar;
}
const avatarFileExists = (url: string) => fs.existsSync(path.resolve("uploads/avatars", path.basename(url)));
const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

const lastSubject = (email: string) => mails.filter((item) => item.to === email).at(-1)?.subject;

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  await check("letters, messages and the new profile use the language of the site", async () => {
    const email = address("language");
    const inLanguage = (language: string) => ({ "accept-language": language });
    const created = await post("/auth/register", { email, password: "password-1", name: "Li" }, inLanguage("zh"));
    assert.equal(created.status, 201);
    assert.equal(lastSubject(email), "BELTRIP 邮箱验证码");
    const profile = async () => (await queryOne<{ language: string }>("SELECT profile_json ->> 'language' AS language FROM users WHERE email = $1", [email]))?.language;
    assert.equal(await profile(), "zh");

    // The saved language wins over the browser that asks later.
    await post("/auth/email-code", { email }, inLanguage("en-US,en;q=0.9"));
    assert.equal(lastSubject(email), "BELTRIP 邮箱验证码");
    const refused = await post("/auth/register", { email, password: "short", name: "Li" }, inLanguage("en-US,en;q=0.9"));
    assert.equal(refused.body.error, "The password must be at least 8 characters long");

    const unnamed = address("no-language");
    await post("/auth/register", { email: unnamed, password: "password-1", name: "Li" }, inLanguage("*"));
    assert.equal((await queryOne<{ language: string }>("SELECT profile_json ->> 'language' AS language FROM users WHERE email = $1", [unnamed]))?.language, "");
  });

  await check("refusals and notes that a person reads come in the language of the site", async () => {
    const user = await account("spoken");
    const friend = await account("spoken-friend");
    const newTrip = await call("POST", "/trips", { id: randomUUID(), name: "Spoken", workspaceMode: "group" }, friend.bearer);
    assert.ok(newTrip.status < 300, JSON.stringify(newTrip.body));
    const picture = (type: string, name: string) => async (headers: Record<string, string>): Promise<Reply> => {
      const form = new FormData();
      form.append(name, new Blob(["not a picture"], { type }), "photo");
      const response = await fetch(`${base}/uploads/avatar`, { method: "POST", headers: { ...user.bearer, ...headers }, body: form });
      return { status: response.status, body: (await response.json()) as Reply["body"] };
    };
    const as = (method: string, path: string, body?: unknown) => (headers: Record<string, string>) =>
      call(method, path, body, { ...user.bearer, ...headers });
    const answers: [string, number, "error" | "message", (headers: Record<string, string>) => Promise<Reply>][] = [
      ["wrong current password", 400, "error", as("POST", "/auth/change-password", { currentPassword: "not-the-password", newPassword: "changed-password" })],
      ["old reset link", 400, "error", as("POST", "/auth/reset-password", { token: "0".repeat(64), password: "changed-password" })],
      ["old confirmation link", 400, "error", as("GET", `/auth/verify-email?token=${"0".repeat(64)}`)],
      ["confirmation link without a token", 400, "error", as("GET", "/auth/verify-email")],
      ["code was asked for", 200, "message", (headers) => call("POST", "/auth/email-code", { email: address("nobody") }, headers)],
      ["address is confirmed already", 200, "message", as("POST", "/auth/verification-code", {})],
      ["no session", 401, "error", (headers) => call("GET", "/friends", undefined, headers)],
      ["old session", 401, "error", (headers) => call("GET", "/friends", undefined, { ...bearer("old"), ...headers })],
      ["friend request to oneself", 400, "error", as("POST", "/friends", { email: user.email })],
      ["friend request to an unknown address", 404, "error", as("POST", "/friends", { email: address("nobody") })],
      ["answer to a request that is gone", 404, "error", as("POST", `/friends/requests/${randomUUID()}/accept`)],
      ["old friend link", 404, "error", as("GET", `/friends/invites/${randomUUID()}`)],
      ["unknown friend", 404, "error", as("DELETE", `/friends/${randomUUID()}`)],
      ["trip of someone else", 404, "error", as("GET", `/trips/${newTrip.body.id}`)],
      ["picture of a wrong type", 400, "error", picture("text/plain", "avatar")],
      ["damaged picture", 400, "error", picture("image/png", "avatar")],
      ["picture in a wrong field", 400, "error", picture("image/png", "photo")],
    ];
    for (const [name, status, field, ask] of answers) {
      const texts: string[] = [];
      for (const language of ["ru", "be", "en", "zh"]) {
        const answer = await ask({ "accept-language": language });
        assert.equal(answer.status, status, `${name}: ${JSON.stringify(answer.body)}`);
        texts.push(String(answer.body[field]));
      }
      const [ru, be, en, zh] = texts as [string, string, string, string];
      assert.match(ru, /[а-яё]/i, name);
      assert.match(be, /[а-яёіў]/i, name);
      assert.match(en, /^[\x20-\x7e]+$/, name);
      assert.match(zh, /[\u4e00-\u9fff]/, name);
      assert.equal(new Set(texts).size, 4, `${name}: ${texts.join(" | ")}`);
    }
  });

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

  await check("a form sent several times at once makes one account that every answer can confirm", async () => {
    const email = address("double");
    const replies = await Promise.all(Array.from({ length: 4 }, () => register(email, "double-password")));
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 202, 202, 202], JSON.stringify(replies));
    assert.equal((await query("SELECT 1 FROM users WHERE email = $1", [email])).length, 1);
    const { registrationId } = replies.find((reply) => reply.status === 202)!.body;
    assert.equal((await post("/auth/verify-email", { email, code: lastMail(email).code, registrationId })).status, 200);
    assert.equal((await login(email, "double-password")).status, 200);
    assert.equal((await post("/auth/register", { email: address("zero"), password: "zero-password", name: "zero\0byte" })).status, 400);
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
    assert.equal(claimed.body.passwordCleared, true);
    assert.equal((await login(email, "earlier-password")).status, 401);

    const known = await account("googleknown");
    assert.equal((await oauth(known.email, `k-${run}`)).body.passwordCleared, false);
    assert.equal((await login(known.email, known.password)).status, 200, "a confirmed account keeps its password");
    await query("UPDATE users SET is_verified = false WHERE id = $1", [known.id]);
    assert.equal((await oauth(known.email, `k-${run}`)).body.user.isVerified, true, "an account linked earlier is confirmed too");
  });

  await check("a new address works only after its link is opened by the account itself", async () => {
    const owner = await account("mover");
    const target = address("moved");
    const change = (email: string) => call("PATCH", "/profile", { profile: { email, homeCity: "Брест" } }, owner.bearer);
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
    const other = await account("bystander");
    assert.equal((await call("GET", link, undefined, other.bearer)).status, 401);

    // Signing in with a code meanwhile does not cancel the change.
    await post("/auth/email-code", { email: owner.email });
    assert.equal((await post("/auth/verify-email", { email: owner.email, code: lastMail(owner.email).code })).status, 200);

    const confirmed = await call("GET", link, undefined, owner.bearer);
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.user.email, target);
    assert.equal(confirmed.body.passwordCleared, false);
    assert.equal((await login(target, owner.password)).status, 200);
    assert.equal((await login(owner.email, owner.password)).status, 401);
    assert.equal((await call("GET", link, undefined, owner.bearer)).status, 400, "the link works once");

    const late = address("contested");
    assert.equal((await change(late)).status, 200);
    const contested = `/auth/verify-email?token=${linkToken(late)}`;
    await register(late, "late-password");
    assert.equal((await call("GET", contested, undefined, owner.bearer)).status, 409);
    assert.equal((await change(other.email)).status, 409);

    const statuses = [];
    for (let index = 0; index < MAX_EMAIL_CHANGES_PER_HOUR; index += 1) statuses.push((await change(address(`many${index}`))).status);
    assert.ok(statuses.includes(429), statuses.join(","));
  });

  await check("each token is accepted only for its own purpose, older sessions go on", async () => {
    const user = await account("tokens");
    assert.equal((await call("GET", "/auth/me", undefined, bearer(user.accessToken))).status, 200);
    assert.equal((await call("GET", "/auth/me", undefined, bearer(user.refreshToken))).status, 401);
    assert.equal(verifyAccess(user.refreshToken), null);
    assert.equal(verifyRefresh(user.accessToken), null);

    // Issued before tokens named their purpose.
    const secret = process.env.JWT_SECRET!;
    const oldAccess = jwt.sign({ sub: user.id, email: user.email, name: "Old" }, secret, { expiresIn: "15m" });
    const oldRefresh = jwt.sign({ sub: user.id }, secret, { expiresIn: "30d", jwtid: randomUUID() });
    await query("INSERT INTO refresh_tokens (token, user_id, expires_at) VALUES ($1, $2, now() + interval '30 days')", [createHash("sha256").update(oldRefresh).digest("hex"), user.id]);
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

  await check("sessions and reset links are stored as a hash and work until used", async () => {
    const user = await account("session");
    const stored = (await query<{ token: string }>("SELECT token FROM refresh_tokens WHERE user_id = $1", [user.id])).map((row) => row.token);
    assert.deepEqual(stored, [createHash("sha256").update(user.refreshToken).digest("hex")]);
    assert.equal((await post("/auth/refresh", { refreshToken: stored[0] })).status, 401);

    const again = (await login(user.email, user.password)).body.refreshToken as string;
    const renewed = await post("/auth/refresh", { refreshToken: again });
    assert.equal(renewed.status, 200);
    assert.equal((await post("/auth/refresh", { refreshToken: again })).status, 401, "a session token works once");
    await post("/auth/logout", { refreshToken: renewed.body.refreshToken });
    assert.equal((await post("/auth/refresh", { refreshToken: renewed.body.refreshToken })).status, 401);

    const open = (await login(user.email, user.password)).body.refreshToken as string;
    await post("/auth/forgot-password", { email: user.email });
    const link = /token=([\w-]+)/.exec(mails.filter((mail) => mail.to === user.email).at(-1)!.text)![1]!;
    const row = await queryOne<{ reset_token: string }>("SELECT reset_token FROM users WHERE id = $1", [user.id]);
    assert.notEqual(row!.reset_token, link);
    assert.equal((await post("/auth/reset-password", { token: row!.reset_token, password: "from-database" })).status, 400);
    assert.equal((await post("/auth/reset-password", { token: link, password: "after-reset" })).status, 200);
    assert.equal((await post("/auth/reset-password", { token: link, password: "second-reset" })).status, 400);
    assert.equal((await post("/auth/refresh", { refreshToken: open })).status, 401, "a reset ends every session");
    assert.equal((await login(user.email, "after-reset")).status, 200);
  });

  await check("sessions issued before tokens were hashed go on working after the migration", async () => {
    const user = await account("upgrade");
    await query("UPDATE refresh_tokens SET token = $1 WHERE user_id = $2", [user.refreshToken, user.id]);
    await query("UPDATE users SET reset_token = 'plain-link', reset_expires = now() + interval '1 hour', avatar = $1 WHERE id = $2", [
      `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(user.email)}`, user.id,
    ]);
    const migration = fs.readFileSync(new URL("../migrations/102_account_data_cleanup.sql", import.meta.url), "utf8");
    await query(migration);
    await query(migration);
    const row = await queryOne<{ avatar: string }>("SELECT avatar FROM users WHERE id = $1", [user.id]);
    assert.equal(row!.avatar, `https://api.dicebear.com/7.x/avataaars/svg?seed=${user.id}`);
    assert.equal((await post("/auth/refresh", { refreshToken: user.refreshToken })).status, 200);
    assert.equal((await post("/auth/reset-password", { token: "plain-link", password: "after-upgrade" })).status, 200);
  });

  await check("a changed password signs out the other devices only", async () => {
    const user = await account("change");
    const other = (await login(user.email, user.password)).body.refreshToken as string;
    const change = (currentPassword: string) => post(
      "/auth/change-password",
      { currentPassword, newPassword: "changed-password" },
      { ...user.bearer, cookie: `theme=dark; vandrouka.refreshToken=${user.refreshToken}` }
    );
    assert.equal((await change("not-the-password")).status, 400);
    assert.equal((await change(user.password)).status, 200);
    assert.equal((await post("/auth/refresh", { refreshToken: other })).status, 401);
    assert.equal((await post("/auth/refresh", { refreshToken: user.refreshToken })).status, 200);
    assert.equal((await login(user.email, "changed-password")).status, 200);
  });

  await check("an outside account needs neither a picture nor a name, and learns that it has no password", async () => {
    const email = address("outside");
    const service = { "x-service-token": process.env.SERVICE_TOKEN! };
    const enter = (name: string) => post("/auth/oauth", { provider: "google", providerId: `google-${run}`, email, name, avatar: null }, service);
    const first = await enter("");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.user.name, `outside-${run}`);
    assert.equal(first.body.user.avatar, `https://api.dicebear.com/7.x/avataaars/svg?seed=${first.body.user.id}`);
    assert.equal((await enter("N".repeat(500))).status, 200);
    const bearer = { authorization: `Bearer ${first.body.accessToken}` };
    assert.equal((await call("GET", "/profile", undefined, bearer)).body.security.hasPassword, false);
    const change = await post("/auth/change-password", { currentPassword: "anything", newPassword: "new-password" }, bearer);
    assert.deepEqual([change.status, change.body.code], [400, "PASSWORD_NOT_SET"]);
  });

  await check("the profile accepts bounded fields only and never changes the picture", async () => {
    const [user, neighbour] = [await account("fields"), await account("neighbour")];
    assert.ok(!decodeURIComponent((await call("GET", "/profile", undefined, user.bearer)).body.profile.avatar).includes("@"));
    const picture = await uploadAvatar(neighbour, "#336699");
    const before = (await call("GET", "/profile", undefined, user.bearer)).body.profile;

    const patched = await call("PATCH", "/profile", { profile: { name: "  New name ", bio: "About", avatar: picture, extra: "x" }, supportTickets: [{}] }, user.bearer);
    assert.equal(patched.status, 200);
    assert.deepEqual(
      [patched.body.profile.name, patched.body.profile.bio, patched.body.profile.avatar, patched.body.profile.extra],
      ["New name", "About", before.avatar, undefined]
    );
    assert.deepEqual(patched.body.supportTickets, []);
    const own = await uploadAvatar(user, "#993333");
    const replaced = await uploadAvatar(user, "#339933");
    assert.deepEqual([picture, own, replaced].map(avatarFileExists), [true, false, true]);

    const long = "N".repeat(81);
    assert.equal((await call("PATCH", "/profile", { profile: { name: long } }, user.bearer)).status, 400);
    assert.equal((await call("PATCH", "/profile", { profile: { bio: "b".repeat(2001) } }, user.bearer)).status, 400);
    assert.equal((await call("PATCH", "/profile", { privacy: { friendDiscovery: "no" } }, user.bearer)).status, 400);
    assert.equal((await call("PATCH", "/profile", { profile: { email: `${"n".repeat(255)}@example.test` } }, user.bearer)).body.code, "INVALID_EMAIL");
    assert.equal((await call("PATCH", "/auth/profile", { name: long }, user.bearer)).status, 400);
    assert.equal((await post("/auth/register", { email: address("long"), password: "long-password", name: long })).body.code, "NAME_TOO_LONG");
    assert.equal((await call("GET", "/profile", undefined, user.bearer)).body.profile.name, "New name");
  });

  await check("trip texts are bounded above what the interface lets a person type", async () => {
    const user = await account("texts");
    // The wizard names a trip "city — own wish"; the field of the wish takes 500 characters, like the one of a task.
    const trip = await post("/trips", { name: `Minsk — ${"w".repeat(500)}`, description: "" }, user.bearer);
    assert.equal(trip.status, 200, JSON.stringify(trip.body));
    assert.equal((await call("PATCH", `/trips/${trip.body.id}`, { name: `Grodno — ${"w".repeat(500)}` }, user.bearer)).status, 200);
    assert.equal((await post(`/trips/${trip.body.id}/tasks`, { title: "t".repeat(500) }, user.bearer)).status, 200);
    assert.equal((await post(`/trips/${trip.body.id}/tasks`, { title: "t".repeat(1001) }, user.bearer)).status, 400);
    assert.equal((await post("/trips", { name: "n".repeat(1001) }, user.bearer)).status, 400);
    assert.equal((await call("PATCH", `/trips/${trip.body.id}`, { note: "n".repeat(10_001) }, user.bearer)).status, 400);
  });

  await check("a support request counts once the team's mailbox took it", async () => {
    const user = await account("support");
    const send = (body: unknown) => post("/profile/support", body, user.bearer);
    mailboxRejects = true;
    const failed = await send({ type: "Bug report", message: "The map does not open" }).finally(() => { mailboxRejects = false; });
    assert.deepEqual([failed.status, failed.body.code], [503, "SUPPORT_SEND_FAILED"]);
    assert.deepEqual((await call("GET", "/profile", undefined, user.bearer)).body.supportTickets, []);

    const sent = await send({ type: "Bug report", message: "The map does not open" });
    assert.equal(sent.status, 201);
    const letter = mails.filter((mail) => mail.to === emailSupportAddress()).at(-1)!;
    assert.ok(letter.text.includes("The map does not open"));
    assert.equal(letter.replyTo, user.email);
    await send({ type: "Feedback", message: "A second message" });
    const { supportTickets } = (await call("GET", "/profile", undefined, user.bearer)).body;
    assert.deepEqual(supportTickets.map((ticket: { message: string }) => ticket.message), ["A second message", "The map does not open"]);
    assert.equal((await send({ type: "Other", message: "The map does not open" })).status, 400);
    assert.equal((await send({ type: "Feedback", message: "x".repeat(4001) })).status, 400);
  });

  await check("privacy and notice choices are respected in friend and trip invitations", async () => {
    const [sender, quiet, hidden, noMail] = [await account("sender"), await account("quiet"), await account("hidden"), await account("nomail")];
    const choose = async (user: Account, body: unknown) => assert.equal((await call("PATCH", "/profile", body, user.bearer)).status, 200);
    await choose(quiet, { notifications: { friendInvites: false } });
    await choose(noMail, { notifications: { email: false } });
    await choose(hidden, { privacy: { friendDiscovery: false } });
    const lettersOf = (user: Account) => mails.filter((mail) => mail.to === user.email).length;
    const noticesOf = async (user: Account) => (await query("SELECT id FROM user_notifications WHERE user_id = $1", [user.id])).length;
    const before = [lettersOf(quiet), lettersOf(noMail)];

    const ask = (email: string) => post("/friends/requests", { email }, sender.bearer);
    const unknown = await ask(address("nobody"));
    assert.equal(unknown.status, 404);
    assert.deepEqual(await ask(hidden.email), unknown);
    const request = await ask(quiet.email);
    assert.equal(request.status, 202);
    assert.equal(request.body.recipient.name, quiet.email, "the name is shown only for a public profile");
    assert.equal((await ask(noMail.email)).status, 202);

    const tripId = `trip-${randomUUID()}`;
    await query(
      `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency)
       VALUES ($1, $2, 'choices', '', 'group', 'active', 'BYN')`,
      [tripId, sender.id]
    );
    await query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, 'organizer', 'ready')", [tripId, sender.id]);
    const invited = await post(`/trips/${tripId}/invites`, { emails: [quiet.email, noMail.email] }, sender.bearer);
    assert.ok(invited.status < 300, JSON.stringify(invited));

    assert.deepEqual([lettersOf(quiet), lettersOf(noMail)], before, "no letters");
    assert.deepEqual([await noticesOf(quiet), await noticesOf(noMail)], [0, 2]);
    const incoming = await call("GET", "/friends/requests", undefined, quiet.bearer);
    assert.ok(JSON.stringify(incoming.body).includes(sender.id), "the request itself still waits on the Friends page");
  });

  /** The limits of letters as in production; the suite itself runs with the allowance of QA. */
  const withRealLimits = async (body: () => Promise<void>) => {
    const allowance = process.env.QA_AUTH_ATTEMPTS;
    delete process.env.QA_AUTH_ATTEMPTS;
    try {
      await body();
    } finally {
      process.env.QA_AUTH_ATTEMPTS = allowance;
      mailboxRejects = false;
    }
  };
  const lettersTo = (email: string) => mails.filter((mail) => mail.to === email);

  await check("a repeated friend request waits quietly, a declined one pauses", () => withRealLimits(async () => {
    const [sender, target] = [await account("asking"), await account("asked")];
    await query("UPDATE users SET name = $1 WHERE id = $2", ["Prize https://shop.example/win\nnow", sender.id]);
    const ask = () => post("/friends/requests", { email: target.email }, { ...sender.bearer, "accept-language": "en" });
    const before = lettersTo(target.email).length;
    const first = await ask();
    assert.deepEqual([first.status, first.body.emailDelivered], [202, true]);
    assert.equal(lastSubject(target.email), "BELTRIP — заявка в друзья от Prize shop. example/win now");
    await query("UPDATE user_notifications SET read_at = now() WHERE user_id = $1", [target.id]);
    for (const repeated of [await ask(), await ask()]) {
      assert.deepEqual([repeated.status, repeated.body.token, repeated.body.emailDelivered], [202, first.body.token, false]);
    }
    assert.equal(lettersTo(target.email).length, before + 1);
    const unread = await query("SELECT id FROM user_notifications WHERE user_id = $1 AND read_at IS NULL", [target.id]);
    assert.equal(unread.length, 0);

    assert.equal((await post(`/friends/requests/${first.body.token}/decline`, {}, target.bearer)).status, 204);
    const again = await ask();
    assert.deepEqual([again.status, again.body.code, again.body.error], [429, "FRIEND_REQUEST_LIMIT", "Too many requests. Try again later."]);
    assert.equal(lettersTo(target.email).length, before + 1);
    // The person who declined may still ask.
    assert.equal((await post("/friends/requests", { email: sender.email }, target.bearer)).status, 202);
  }));

  await check("two people who ask each other become friends and nothing stays waiting", async () => {
    const [anna, boris] = [await account("anna"), await account("boris")];
    const waiting = async (user: Account) => (await call("GET", "/friends/requests", undefined, user.bearer)).body.length;
    const friendsOf = async (user: Account) => (await call("GET", "/friends", undefined, user.bearer)).body.map((friend: { id: string }) => friend.id);
    const unreadRequests = async (user: Account) => (await query(
      "SELECT id FROM user_notifications WHERE user_id = $1 AND read_at IS NULL AND id LIKE 'friend-request:%'", [user.id])).length;

    assert.equal((await post("/friends/requests", { email: boris.email }, anna.bearer)).status, 202);
    const answer = await post("/friends/requests", { email: anna.email }, boris.bearer);
    assert.deepEqual([answer.status, answer.body.friend?.id], [202, anna.id]);
    assert.deepEqual([await friendsOf(anna), await friendsOf(boris)], [[boris.id], [anna.id]]);
    assert.deepEqual([await waiting(anna), await waiting(boris), await unreadRequests(boris)], [0, 0, 0]);

    // Both requests were created at the same moment.
    const [vera, gleb] = [await account("vera"), await account("gleb")];
    const crossed = await post("/friends/requests", { email: gleb.email }, vera.bearer);
    await query(
      `INSERT INTO friend_invites (token, inviter_id, inviter_email, inviter_name, invitee_email, invitee_id, expires_at)
       VALUES ($1, $2, $3, 'gleb', $4, $5, now() + interval '30 days')`,
      [`crossed-${run}`, gleb.id, gleb.email, vera.email, vera.id]);
    await query("INSERT INTO user_notifications (id, user_id, type, title, message) VALUES ($1, $2, 'group', 'request', 'request')", [`friend-request:crossed-${run}`, vera.id]);
    assert.deepEqual([await waiting(vera), await waiting(gleb)], [1, 1]);
    assert.equal((await post(`/friends/requests/${crossed.body.token}/accept`, {}, gleb.bearer)).status, 200);
    assert.deepEqual([await waiting(vera), await waiting(gleb), await unreadRequests(vera)], [0, 0, 0]);
  });

  await check("trip invitations by e-mail are bounded and a refusal keeps the last link", () => withRealLimits(async () => {
    const organizer = await account("inviting");
    const tripId = `trip-${randomUUID()}`;
    await query(
      `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency)
       VALUES ($1, $2, 'Замки www.shop.example', '', 'group', 'active', 'BYN')`,
      [tripId, organizer.id]
    );
    await query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, 'organizer', 'ready')", [tripId, organizer.id]);
    const invite = (email: string) => post(`/trips/${tripId}/invites`, { emails: [email], resend: true }, { ...organizer.bearer, "accept-language": "en" });
    const guest = address("invited");

    // A letter that did not leave is not one that the person received.
    mailboxRejects = true;
    for (let attempt = 0; attempt < 4; attempt += 1) assert.equal((await invite(guest)).body.results[0].status, "delivery_failed");
    mailboxRejects = false;
    for (let letter = 0; letter < 3; letter += 1) assert.equal((await invite(guest)).body.results[0].status, "pending");
    assert.equal(lettersTo(guest).length, 3);
    assert.equal(lastSubject(guest), "BELTRIP trip invitation: Замки shop. example");

    const tokenHash = async () => (await queryOne<{ token_hash: string }>("SELECT token_hash FROM trip_group_invites WHERE trip_id = $1", [tripId]))!.token_hash;
    const lastLink = await tokenHash();
    const refused = await invite(guest);
    assert.deepEqual([refused.status, refused.body.code, refused.body.error], [429, "INVITE_RATE_LIMITED", "Too many invitations. Try again later."]);
    const { id } = (await queryOne<{ id: string }>("SELECT id FROM trip_group_invites WHERE trip_id = $1", [tripId]))!;
    assert.equal((await post(`/trips/${tripId}/invites/${id}/resend`, {}, organizer.bearer)).status, 429);
    assert.equal(await tokenHash(), lastLink);

    // The others in the same request are invited, the refused address is named.
    const mixed = await post(`/trips/${tripId}/invites`, { emails: [guest, address("second")], resend: true }, organizer.bearer);
    assert.deepEqual([mixed.status, mixed.body.results.map((item: { status: string }) => item.status)], [201, ["delivery_failed", "pending"]]);

    // One account cannot write to a long list of strangers either.
    await query(
      `INSERT INTO outgoing_notices (id, kind, sender_id, recipient_hash)
       SELECT 'bulk-' || $1 || n, 'trip-invite', $2, 'other-' || n FROM generate_series(1, 30) AS n`,
      [run, organizer.id]);
    assert.equal((await invite(address("third"))).status, 429);
    assert.equal((await post(`/trips/${tripId}/invite-link`, {}, organizer.bearer)).status, 201, "a link without a letter is not limited");
  }));

  await check("a deleted organizer hands the trip over and leaves no personal data", async () => {
    const [organizer, member] = [await account("leaving"), await account("staying")];
    const picture = await uploadAvatar(organizer, "#112233");
    const tripId = `trip-${randomUUID()}`;
    await query(
      `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency)
       VALUES ($1, $2, 'handover', '', 'group', 'active', 'BYN')`,
      [tripId, organizer.id]
    );
    await query(
      `INSERT INTO trip_members (trip_id, user_id, role, status)
       VALUES ($1, $2, 'organizer', 'ready'), ($1, $3, 'member', 'ready')`,
      [tripId, organizer.id, member.id]
    );
    await call("GET", `/trips/${tripId}/budget`, undefined, organizer.bearer);
    const own = await post(`/trips/${tripId}/budget/expenses`, { title: "own", amount: 40, currency: "BYN", categoryId: "food" }, organizer.bearer);
    assert.ok(own.status < 300, JSON.stringify(own.body));
    const stays = await post(`/trips/${tripId}/budget/expenses`, { title: "of the successor", amount: 15, currency: "BYN", categoryId: "food" }, member.bearer);
    assert.ok(stays.status < 300, JSON.stringify(stays.body));
    const room = await post(`/trips/${tripId}/bookings`, { type: "hotel", category: "accommodation", title: "room", amount: 300, currency: "BYN", status: "confirmed" }, organizer.bearer);
    assert.ok(room.status < 300, JSON.stringify(room.body));
    await query(
      `INSERT INTO budget_expenses (id, trip_id, category_id, title, amount, currency, paid_by, split_with, created_at)
       VALUES ($1, $2, 'food', 'shared', 60, 'BYN', $3, ARRAY[$3, $4], now())`,
      [`expense-${randomUUID()}`, tripId, organizer.id, member.id]
    );
    await query("UPDATE budget_categories SET spent_amount = 115 WHERE trip_id = $1 AND id = 'food'", [tripId]);
    await query("INSERT INTO trip_personal_budgets (trip_id, user_id, total_limit) VALUES ($1, $2, 100)", [tripId, organizer.id]);
    await query(
      "INSERT INTO messages (id, trip_id, user_id, user_name, user_avatar, text) VALUES ($1, $2, $3, 'Leaving', $4, 'hello')",
      [`message-${randomUUID()}`, tripId, organizer.id, picture]
    );
    const asked = await post("/friends/requests", { email: member.email }, organizer.bearer);
    assert.equal(asked.status, 202);
    const count = async (sql: string, params: unknown[]) => Number((await queryOne<{ n: string }>(`SELECT count(*) AS n FROM ${sql}`, params))!.n);

    const removed = await call("DELETE", "/auth/me", { password: organizer.password }, organizer.bearer);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));

    assert.equal(await count("users WHERE id = $1", [organizer.id]), 0);
    assert.deepEqual(
      await query("SELECT user_id, role FROM trip_members WHERE trip_id = $1", [tripId]),
      [{ user_id: member.id, role: "organizer" }]
    );
    assert.equal((await queryOne<{ owner_id: string }>("SELECT owner_id FROM trips WHERE id = $1", [tripId]))!.owner_id, member.id);
    const budget = await call("GET", `/trips/${tripId}/budget`, undefined, member.bearer);
    assert.deepEqual(budget.body.expenses.map((item: { title: string }) => item.title), ["of the successor"]);
    assert.equal(budget.body.total_spent, 15);
    // The trip keeps the shared costs, but nobody who stays is said to have spent them.
    assert.deepEqual(
      await query("SELECT title, paid_by::text AS paid_by FROM budget_expenses WHERE trip_id = $1 ORDER BY amount", [tripId]),
      ["of the successor", "shared", "room"].map((title) => ({ title, paid_by: member.id }))
    );
    assert.equal(Number((await queryOne<{ spent_amount: string }>("SELECT spent_amount FROM budget_categories WHERE trip_id = $1 AND id = 'food'", [tripId]))!.spent_amount), 75);
    assert.equal((await query("SELECT 1 FROM trip_bookings WHERE trip_id = $1 AND paid_by = $2", [tripId, member.id])).length, 1);
    assert.equal(await count("messages WHERE trip_id = $1 AND user_avatar IS NOT NULL", [tripId]), 0);
    assert.equal(await count("friend_invites WHERE inviter_id = $1", [organizer.id]), 0);
    assert.equal(await count("user_notifications WHERE user_id = $1", [member.id]), 0);
    assert.equal(await count("trip_personal_budgets WHERE user_id = $1", [organizer.id]), 0);
    assert.equal(avatarFileExists(picture), false);
  });

  console.log(`Account contract: ${passed} passed`);
} finally {
  for (const { avatar } of await query<{ avatar: string | null }>("SELECT avatar FROM users WHERE email LIKE $1 AND avatar LIKE '/uploads/%'", [`%-${run}@example.test`])) {
    fs.rmSync(path.resolve("uploads/avatars", path.basename(avatar!)), { force: true });
  }
  await query("DELETE FROM trips WHERE owner_id IN (SELECT id FROM users WHERE email LIKE $1)", [`%-${run}@example.test`]);
  await query("DELETE FROM users WHERE email LIKE $1", [`%-${run}@example.test`]);
  server.close();
  server.closeAllConnections();
  await pool.end();
}
