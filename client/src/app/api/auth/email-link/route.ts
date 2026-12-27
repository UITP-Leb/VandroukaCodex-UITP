import { NextRequest, NextResponse } from "next/server";
import { attachAuthCookies } from "@/lib/authCookies";
import { getBackendApiUrl } from "@/lib/backendUrl";
import { visitorHeaders } from "@/lib/backendVisitorHeaders";
import { readJsonObject } from "@/lib/requestBody";

const BACKEND_API_URL = getBackendApiUrl();

function safeResponse(data: Record<string, unknown>, status: number) {
  const { refreshToken, ...body } = data;
  const response = NextResponse.json(body, { status });
  if (status >= 200 && status < 300 && typeof data.accessToken === "string" && typeof refreshToken === "string") {
    return attachAuthCookies(response, { accessToken: data.accessToken, refreshToken });
  }
  return response;
}

export async function POST(req: NextRequest) {
  const body = await readJsonObject(req);
  const email = String(body.email ?? "").trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Valid email required" }, { status: 400 });
  }

  try {
    const res = await fetch(`${BACKEND_API_URL}/auth/email-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...visitorHeaders(req) },
      body: JSON.stringify({ email, registrationId: body.registrationId }),
    });
    const data = await res.json().catch(() => ({})) as Record<string, unknown>;
    return safeResponse(data, res.status);
  } catch {
    // Without a text the page shows its own one, in the language of the visitor.
    return NextResponse.json({ code: "EMAIL_CODE_UNAVAILABLE" }, { status: 500 });
  }
}
