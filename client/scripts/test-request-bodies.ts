/** Next routes answer a request without a usable body as a mistake of the request, not as a failure of the site. */
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

// The API behind the site: it refuses an empty form like the real one.
const passedOn: Array<{ path: string; body: unknown }> = [];
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  passedOn.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)) });
  return new Response(JSON.stringify({ error: "Invalid payload" }), { status: 400 });
}) as typeof fetch;

const routes = {
  "/api/contact": await import("../src/app/api/contact/route"),
  "/api/auth/session": await import("../src/app/api/auth/session/route"),
  "/api/auth/email-link": await import("../src/app/api/auth/email-link/route"),
  "/api/partner-requests": await import("../src/app/api/partner-requests/route"),
};
for (const [path, route] of Object.entries(routes)) {
  for (const body of [undefined, "", "null", "[]", "\"text\"", "{broken"]) {
    const response = await route.POST(new NextRequest(`http://app.test${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }));
    assert.equal(response.status, 400, `${path} with ${JSON.stringify(body)}`);
  }
}
assert.ok(passedOn.length > 0 && passedOn.every(({ path, body }) => path === "/api/contact" && JSON.stringify(body) === "{}"));

const signIn = await routes["/api/auth/session"].POST(new NextRequest("http://app.test/api/auth/session", {
  method: "POST",
  body: JSON.stringify({ action: "login", email: "anna@example.test", password: "secret" }),
}));
assert.equal(signIn.status, 400);
assert.deepEqual(passedOn.at(-1), { path: "/api/auth/login", body: { email: "anna@example.test", password: "secret" } });
console.log("request bodies: passed");
