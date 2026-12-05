import { prisma } from "../prisma";
import { queueNotificationPushes } from "../pwa/send-push";
import { usersInDepartments } from "../users/memberships";

type ChatAlert = {
  hotelTenantId: string;
  senderId: string;
  recipientIds: string[];
  text: string | null;
  attachmentName: string | null;
  type: string;
};

export function chatPreview(text: string | null, attachmentName: string | null, type: string) {
  const attachment = type === "IMAGE" ? "Photo" : type === "VIDEO" ? "Video" : type === "VOICE" ? "Voice message" : type === "DOCUMENT" ? "Document" : "";
  return (text || attachmentName || attachment || "New message").slice(0, 140);
}

export async function notifyChat(input: ChatAlert) {
  try {
  const recipientIds = [...new Set(input.recipientIds)].filter((id) => id && id !== input.senderId);
  if (!recipientIds.length) return;
  const sender = await prisma.user.findFirst({
    where: { id: input.senderId, hotelTenantId: input.hotelTenantId, isActive: true, isDeleted: false },
    select: { firstName: true, lastName: true },
  });
  const name = `${sender?.firstName ?? ""} ${sender?.lastName ?? ""}`.trim() || "QualityFriend";
  const body = `${name}: ${chatPreview(input.text, input.attachmentName, input.type)}`;
  queueNotificationPushes(recipientIds.map((recipientId) => ({
    hotelTenantId: input.hotelTenantId,
    recipientId,
    destination: "/chat",
    text: {
      en: { title: "New message", body },
      de: { title: "Neue Nachricht", body },
      it: { title: "Nuovo messaggio", body },
    },
  })));
  } catch (error) {
    console.error("Chat notification was not sent", error);
  }
}

export async function notifyDirectChat(input: Omit<ChatAlert, "recipientIds"> & { recipientId: string }) {
  await notifyChat({ ...input, recipientIds: [input.recipientId] });
}

export async function notifyChannelChat(input: Omit<ChatAlert, "recipientIds"> & { teamId?: string; departmentId?: string }) {
  const where = { hotelTenantId: input.hotelTenantId, isActive: true, isDeleted: false, id: { not: input.senderId } };
  const users = input.teamId
    ? await prisma.user.findMany({ where: { ...where, teamMemberships: { some: { teamId: input.teamId } } }, select: { id: true } })
    : input.departmentId
      ? await prisma.user.findMany({ where: { ...where, ...usersInDepartments([input.departmentId]) }, select: { id: true } })
      : [];
  await notifyChat({ ...input, recipientIds: users.map((user) => user.id) });
}
