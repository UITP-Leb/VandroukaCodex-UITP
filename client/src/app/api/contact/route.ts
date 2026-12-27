import { NextRequest, NextResponse } from "next/server";

import { getBackendApiUrl } from "@/lib/backendUrl";
import { visitorHeaders } from "@/lib/backendVisitorHeaders";
import { readJsonObject } from "@/lib/requestBody";

const BACKEND_API_URL = getBackendApiUrl();

export async function POST(req: NextRequest) {
  try {
    const body = await readJsonObject(req);
    const res = await fetch(`${BACKEND_API_URL}/contact`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...visitorHeaders(req) },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    console.error("[api/contact]", err);
    // Without a text the page shows its own one, in the language of the visitor.
    return NextResponse.json({ code: "CONTACT_UNAVAILABLE" }, { status: 500 });
  }
}
