import { NextResponse } from "next/server";
import { prisma } from "../../../../lib/prisma";
import { recruitingActor } from "../../../../lib/recruiting/access";
import { currentRecruitingBriefing } from "../../../../lib/recruiting/daily-briefing";

export async function GET(request: Request) {
  const actor = await recruitingActor();
  if (!actor) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const locale = new URL(request.url).searchParams.get("locale") ?? "";
  try {
    const briefing = await currentRecruitingBriefing(prisma, actor.hotel_tenant_id, locale);
    return NextResponse.json({ briefing: briefing || null }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ briefing: null }, { headers: { "Cache-Control": "no-store" } });
  }
}
