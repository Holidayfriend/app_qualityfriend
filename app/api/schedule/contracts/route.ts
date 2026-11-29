import { NextResponse } from "next/server";
import { scheduleEditor } from "../../../../lib/schedule/access";
import { saveScheduleContracts } from "../../../../lib/schedule/contracts";
import { hasTrustedOrigin } from "../../../../lib/security/request-origin";

export async function PUT(request: Request) {
  if (!hasTrustedOrigin(request)) return NextResponse.json({ error: "FORBIDDEN_ORIGIN" }, { status: 403 });
  const actor = await scheduleEditor();
  if (!actor) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const body = await request.json().catch(() => null) as { contracts?: unknown } | null;
  const result = await saveScheduleContracts(actor, body?.contracts);
  if ("error" in result) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result);
}
