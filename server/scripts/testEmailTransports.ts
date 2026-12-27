import assert from "node:assert/strict";
import net from "node:net";
import { google } from "googleapis";
import "../src/env.js";

const transportEnvNames = [
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_REQUIRE_TLS",
  "SMTP_AUTH_REQUIRED",
  "SMTP_USER",
  "SMTP_PASS",
  "SMTP_FROM",
  "SMTP_GREETING_TIMEOUT_MS",
  "SMTP_SOCKET_TIMEOUT_MS",
  "SMTP_RETRY_DELAY_MS",
  "EMAIL_FROM",
  "RESEND_API_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REFRESH_TOKEN",
  "GOOGLE_REDIRECT_URI",
  "GMAIL_SENDER_EMAIL",
] as const;

const originalEnv = new Map<string, string | undefined>(
  transportEnvNames.map((name) => [name, process.env[name]])
);

function clearTransportEnv() {
  for (const name of transportEnvNames) delete process.env[name];
}

function restoreTransportEnv() {
  for (const [name, value] of originalEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

clearTransportEnv();
const { emailDeliveryStatus, sendEmail, sendMail, verifyEmailTransport } = await import("../src/lib/email.js");

assert.equal(emailDeliveryStatus().provider, "none");
assert.equal(emailDeliveryStatus().configured, false);
assert.equal(await verifyEmailTransport(), false);
await assert.rejects(
  sendEmail({ to: "bad\r\nbcc@example.test", subject: "Transport QA", text: "verification message" }),
  (error: unknown) => typeof error === "object" && error !== null && "code" in error
    && error.code === "INVALID_EMAIL_ADDRESS"
);

let message = "";
let smtpDeliveries = 0;
const smtpServer = net.createServer((socket) => {
  socket.setEncoding("utf8");
  socket.write("220 localhost SMTP QA\r\n");
  let buffer = "";
  let dataMode = false;

  socket.on("data", (chunk) => {
    buffer += chunk;
    while (buffer.includes("\r\n")) {
      const index = buffer.indexOf("\r\n");
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      if (dataMode) {
        if (line === ".") {
          dataMode = false;
          smtpDeliveries += 1;
          socket.write("250 queued\r\n");
        } else {
          message += `${line}\n`;
        }
        continue;
      }
      if (/^EHLO /i.test(line)) socket.write("250-localhost\r\n250 PIPELINING\r\n");
      else if (/^(MAIL FROM|RCPT TO):/i.test(line)) socket.write("250 ok\r\n");
      else if (/^DATA$/i.test(line)) {
        dataMode = true;
        socket.write("354 end with dot\r\n");
      } else if (/^QUIT$/i.test(line)) {
        socket.write("221 bye\r\n");
        socket.end();
      } else if (/^NOOP$/i.test(line)) socket.write("250 ok\r\n");
      else socket.write("250 ok\r\n");
    }
  });
});

await new Promise<void>((resolve) => smtpServer.listen(0, "127.0.0.1", resolve));
const address = smtpServer.address();
assert(address && typeof address !== "string");

process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = String(address.port);
process.env.SMTP_SECURE = "false";
process.env.SMTP_REQUIRE_TLS = "false";
process.env.SMTP_AUTH_REQUIRED = "false";
process.env.EMAIL_FROM = "Vandrouka QA <qa@localhost>";

try {
  assert.equal(emailDeliveryStatus().provider, "smtp");
  assert.equal(await verifyEmailTransport(), true);
  assert.equal(await sendMail({
    to: "recipient@example.test",
    subject: "SMTP transport QA",
    text: "verification message",
  }), true);
  assert.match(message, /Subject: SMTP transport QA/i);
  assert.match(message, /verification message/i);
  assert.equal(smtpDeliveries, 1);

  // Both providers configured: a letter leaves once, the second provider only replaces a failed first one.
  let gmailDeliveries = 0;
  const gmailFactory = google.gmail;
  google.gmail = (() => ({
    users: { messages: { send: async () => { gmailDeliveries += 1; } } },
  })) as unknown as typeof google.gmail;
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: "qa", GOOGLE_CLIENT_SECRET: "qa", GOOGLE_REFRESH_TOKEN: "qa",
    GOOGLE_REDIRECT_URI: "http://localhost/qa", GMAIL_SENDER_EMAIL: "qa@example.test",
    SMTP_RETRY_DELAY_MS: "0",
  });
  const letter = { to: "recipient@example.test", subject: "One letter", text: "verification message" };
  assert.equal(await sendMail(letter), true);
  assert.deepEqual([smtpDeliveries, gmailDeliveries], [2, 0]);

  const closed = net.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  process.env.SMTP_PORT = String((closed.address() as net.AddressInfo).port);
  await new Promise((resolve) => closed.close(resolve));
  assert.equal(await sendMail(letter), true);
  assert.deepEqual([smtpDeliveries, gmailDeliveries], [2, 1]);

  // A server that accepts the connection and stays silent is waited for once.
  let silentConnections = 0;
  const silentSockets: net.Socket[] = [];
  const silent = net.createServer((socket) => { silentConnections += 1; silentSockets.push(socket); });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  process.env.SMTP_PORT = String((silent.address() as net.AddressInfo).port);
  process.env.SMTP_GREETING_TIMEOUT_MS = "3100";
  delete process.env.GOOGLE_REFRESH_TOKEN;
  assert.equal(await sendMail(letter), false);
  assert.equal(silentConnections, 1);
  silentSockets.forEach((socket) => socket.destroy());
  await new Promise((resolve) => silent.close(resolve));

  // With the usual settings the second provider still answers in time when the first one stops in the middle of a letter.
  const stalled = net.createServer((socket) => {
    silentSockets.push(socket);
    socket.write("220 localhost SMTP QA\r\n");
    socket.on("data", (chunk) => {
      if (/^(EHLO|MAIL|RCPT)/i.test(String(chunk))) socket.write("250 OK\r\n");
      else if (/^DATA/i.test(String(chunk))) socket.write("354 end with <CRLF>.<CRLF>\r\n");
    });
  });
  await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve));
  process.env.SMTP_PORT = String((stalled.address() as net.AddressInfo).port);
  process.env.GOOGLE_REFRESH_TOKEN = "qa";
  const startedAt = Date.now();
  assert.equal(await sendMail(letter), true);
  assert.equal(gmailDeliveries, 2);
  assert.ok(Date.now() - startedAt < 12_000, `waited ${Date.now() - startedAt} ms`);
  silentSockets.forEach((socket) => socket.destroy());
  await new Promise((resolve) => stalled.close(resolve));
  google.gmail = gmailFactory;

  console.log("Email transport QA passed (SMTP priority, one letter per message, silent server and validation)");
} finally {
  restoreTransportEnv();
  await new Promise<void>((resolve, reject) => smtpServer.close((error) => error ? reject(error) : resolve()));
}
