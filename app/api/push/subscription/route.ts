import { prisma } from "../../../../lib/prisma";
import { getSessionUserId } from "../../../../lib/auth/session";
import { hasTrustedOrigin } from "../../../../lib/security/request-origin";
import { vapidPublicKey } from "../../../../lib/pwa/vapid-public";

async function currentUser() {
  const id = await getSessionUserId();
  if (!id) return null;
  return prisma.user.findFirst({
    where: { id, isActive: true, isDeleted: false, hotelTenant: { isActive: true } },
    select: { id: true, hotelTenantId: true },
  });
}

function publicKey() {
  const value = (process.env.VAPID_PUBLIC_KEY || process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || vapidPublicKey).trim();
  return value && value !== "replace_with_vapid_public_key" ? value : null;
}

function isEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 12 || value.length > 2000) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function isKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value) && value.length >= 16 && value.length <= 200;
}

export async function GET() {
  const user = await currentUser();
  if (!user) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const key = publicKey();
  if (!key) return Response.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  let subscribed = false;
  try {
    subscribed = (await prisma.pushSubscription.count({ where: { hotelTenantId: user.hotelTenantId, userId: user.id } })) > 0;
  } catch (error) {
    console.error("Push subscription lookup failed", error);
  }
  return Response.json({ publicKey: key, subscribed });
}

export async function POST(request: Request) {
  if (!hasTrustedOrigin(request)) return Response.json({ error: "INVALID_ORIGIN" }, { status: 403 });
  const user = await currentUser();
  if (!user) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  if (!publicKey()) return Response.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  const body = await request.json().catch(() => null) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (!isEndpoint(endpoint) || !isKey(p256dh) || !isKey(auth)) {
    return Response.json({ error: "INVALID_SUBSCRIPTION" }, { status: 400 });
  }
  const userAgent = request.headers.get("user-agent")?.slice(0, 255) || null;
  await prisma.pushSubscription.upsert({
    where: { endpoint },
    create: { hotelTenantId: user.hotelTenantId, userId: user.id, endpoint, p256dh, auth, userAgent },
    update: { hotelTenantId: user.hotelTenantId, userId: user.id, p256dh, auth, userAgent },
  });
  return Response.json({ subscribed: true });
}

export async function DELETE(request: Request) {
  if (!hasTrustedOrigin(request)) return Response.json({ error: "INVALID_ORIGIN" }, { status: 403 });
  const user = await currentUser();
  if (!user) return Response.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const body = await request.json().catch(() => null) as { endpoint?: unknown } | null;
  if (!isEndpoint(body?.endpoint)) return Response.json({ error: "INVALID_SUBSCRIPTION" }, { status: 400 });
  await prisma.pushSubscription.deleteMany({ where: { endpoint: body.endpoint, hotelTenantId: user.hotelTenantId, userId: user.id } });
  return Response.json({ subscribed: false });
}
