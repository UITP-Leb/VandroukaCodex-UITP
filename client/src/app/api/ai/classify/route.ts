import { NextRequest, NextResponse } from "next/server";
import { classifyAlesyaScopeLegacy } from "@/lib/alesyaCore";
import { requireSession } from "@/lib/alesyaTripAccess";

export async function POST(req: NextRequest) {
  const unauthorized = await requireSession(req);
  if (unauthorized) return unauthorized;

  try {
    const { message } = await req.json();
    const result = await classifyAlesyaScopeLegacy(message ?? "");
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({
      isTravelRelated: false,
      wantsRoute: false,
      reply: undefined,
    });
  }
}
