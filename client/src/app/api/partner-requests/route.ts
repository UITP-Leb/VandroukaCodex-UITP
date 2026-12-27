import { NextRequest, NextResponse } from "next/server";

import { getBackendApiUrl } from "@/lib/backendUrl";

const BACKEND_API_URL = getBackendApiUrl();

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: "Проверьте обязательные поля заявки" }, { status: 400 });
    const response = await fetch(`${BACKEND_API_URL}/partner-requests`, {
      method: "POST",
      body: form,
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({}));
    return NextResponse.json(payload, { status: response.status });
  } catch (error) {
    console.error("[api/partner-requests]", error);
    return NextResponse.json({ error: "Не удалось отправить заявку" }, { status: 500 });
  }
}
