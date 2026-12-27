import { NextRequest, NextResponse } from "next/server";

import { getBackendApiUrl } from "@/lib/backendUrl";
import { visitorHeaders } from "@/lib/backendVisitorHeaders";

const BACKEND_API_URL = getBackendApiUrl();

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: "Проверьте обязательные поля заявки" }, { status: 400 });
    const response = await fetch(`${BACKEND_API_URL}/partner-requests`, {
      method: "POST",
      headers: visitorHeaders(req),
      body: form,
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({}));
    return NextResponse.json(payload, { status: response.status });
  } catch (error) {
    console.error("[api/partner-requests]", error);
    // Without a text the page shows its own one, in the language of the visitor.
    return NextResponse.json({ code: "PARTNER_REQUEST_UNAVAILABLE" }, { status: 500 });
  }
}
