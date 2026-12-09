import type { PrismaClient } from "../../app/generated/prisma/client";
import { completeHotelChatJson } from "../ai/complete";
import { pickRecommendationBody } from "../ai/recommendation-body";
import { saveHotelAiRecommendation } from "../ai/recommendation-store";
import { hotelDayStart, hotelLocalIso, hotelTimeZone } from "../hotel/clock";
import { briefingAcceptable, recruitingBriefingBodies, type BriefingJob, type BriefingPerson, type RecruitingBriefingFacts } from "./briefing-text";

const DAY = 24 * 60 * 60 * 1000;

type Facts = RecruitingBriefingFacts & {
  hotel: string;
  asOf: string;
  archivedJobs: number;
  byStage: Record<string, number>;
  needsReview: BriefingPerson[];
  notAFit: BriefingPerson[];
  invited: BriefingPerson[];
  hired7d: number;
  rejected7d: number;
  quietJobs: BriefingJob[];
  highClicksLowApps: BriefingJob[];
};

function daysBetween(from: Date, to: Date) {
  return Math.max(0, Math.round((to.getTime() - from.getTime()) / DAY));
}

export async function collectRecruitingFacts(prisma: PrismaClient, hotelTenantId: string): Promise<Facts> {
  const now = new Date();
  const hotel = await prisma.hotelTenant.findFirst({
    where: { id: hotelTenantId },
    select: { hotelNameEn: true, hotelNameDe: true, hotelNameIt: true, timeZone: true },
  });
  const timeZone = hotelTimeZone(hotel?.timeZone);
  const startToday = hotelDayStart(timeZone, now);
  const weekAgo = new Date(now.getTime() - 7 * DAY);
  const [jobs, applications] = await Promise.all([
    prisma.recruitingJob.findMany({
      where: { hotelTenantId },
      orderBy: { title: "asc" },
      select: { title: true, titleDe: true, titleIt: true, status: true, clickCount: true, createdAt: true, _count: { select: { applications: { where: { viaPublicPage: true } } } } },
    }),
    prisma.recruitingApplication.findMany({
      where: { hotelTenantId },
      select: {
        firstName: true,
        lastName: true,
        stage: true,
        aiStatus: true,
        aiScore: true,
        aiRecommendation: true,
        createdAt: true,
        job: { select: { title: true, titleDe: true, titleIt: true } },
      },
    }),
  ]);
  const activeJobs = jobs.filter((job) => job.status === "ACTIVE").map((job) => ({
    title: job.title,
    titleDe: job.titleDe,
    titleIt: job.titleIt,
    daysLive: daysBetween(job.createdAt, now),
    clicks: job.clickCount,
    applications: job._count.applications,
  }));
  const byRecommendation: Record<string, number> = {};
  const byStage: Record<string, number> = {};
  for (const row of applications) {
    const rec = row.aiStatus === "READY" && row.aiRecommendation ? row.aiRecommendation : row.aiStatus === "PENDING" ? "pending" : "unscored";
    byRecommendation[rec] = (byRecommendation[rec] || 0) + 1;
    byStage[row.stage] = (byStage[row.stage] || 0) + 1;
  }
  const ranked = (value: string) =>
    applications
      .filter((row) => row.aiRecommendation === value && row.stage === "NEW")
      .sort((left, right) => (right.aiScore ?? 0) - (left.aiScore ?? 0))
      .slice(0, 8)
      .map((row) => ({ name: `${row.firstName} ${row.lastName}`.trim(), title: row.job.title, titleDe: row.job.titleDe, titleIt: row.job.titleIt, score: row.aiScore }));
  const named = (stage: "OFFER" | "INVITED") => applications
    .filter((row) => row.stage === stage)
    .slice(0, 8)
    .map((row) => ({ name: `${row.firstName} ${row.lastName}`.trim(), title: row.job.title, titleDe: row.job.titleDe, titleIt: row.job.titleIt }));
  const openOffers = named("OFFER");
  const invited = named("INVITED");
  return {
    hotel: hotel?.hotelNameEn || hotel?.hotelNameDe || hotel?.hotelNameIt || "Hotel",
    asOf: hotelLocalIso(timeZone, now),
    activeJobs,
    draftJobs: jobs.filter((job) => job.status === "DRAFT").length,
    archivedJobs: jobs.filter((job) => job.status === "ARCHIVED").length,
    applicationsToday: applications.filter((row) => row.createdAt >= startToday).length,
    applications7d: applications.filter((row) => row.createdAt >= weekAgo).length,
    byRecommendation,
    byStage,
    pendingAi: applications.filter((row) => row.aiStatus === "PENDING").length,
    recommended: ranked("recommended"),
    possible: ranked("possible"),
    needsReview: ranked("needsReview"),
    notAFit: ranked("notAFit"),
    invited,
    openOffers,
    hired7d: applications.filter((row) => row.stage === "HIRED" && row.createdAt >= weekAgo).length,
    rejected7d: applications.filter((row) => row.stage === "REJECTED" && row.createdAt >= weekAgo).length,
    quietJobs: activeJobs.filter((job) => job.applications === 0 && job.daysLive >= 7),
    highClicksLowApps: activeJobs.filter((job) => job.clicks >= 10 && job.applications === 0).slice(0, 6),
  };
}

function isOpsBriefing(value: string) {
  if (!value || !/\d/.test(value)) return false;
  return !/join our team|don'?t miss|exciting opportunit|vibrant community|apply today|be part of|come work|we are hiring|bewirb dich|candidati oggi/i.test(value);
}

function fallbackBodies(facts: Facts) {
  return recruitingBriefingBodies(facts);
}

function languageOf(locale: string): "en" | "de" | "it" {
  return locale === "de" || locale === "it" ? locale : "en";
}

function writeBodies(prisma: PrismaClient, hotelTenantId: string, bodies: { bodyEn: string; bodyDe: string; bodyIt: string }) {
  return saveHotelAiRecommendation(prisma, hotelTenantId, "RECRUITING", bodies);
}

export async function generateHotelRecruitingBriefing(prisma: PrismaClient, hotelTenantId: string) {
  const facts = await collectRecruitingFacts(prisma, hotelTenantId);
  const fallback = fallbackBodies(facts);
  try {
    const parsed = await completeHotelChatJson(prisma, hotelTenantId, [
      {
        role: "system",
        content: "You rewrite an internal recruiting operations note for hotel managers. Keep numbers and names. Never write a job ad, never invite people to apply, never say join our team. Return JSON only.",
      },
      {
        role: "user",
        content: `Keep this as short complete sentences for the manager (counts, AI scores, who to interview, every active listing, open offers). There are ${facts.activeJobs.length} active listings. Copy that count and every job title exactly in its own language. Do not translate, rename, or drop a title. Finish every sentence.\nReturn JSON: {"bodyEn":"...","bodyDe":"...","bodyIt":"..."}\n\nEnglish:\n${fallback.bodyEn}\n\nGerman:\n${fallback.bodyDe}\n\nItalian:\n${fallback.bodyIt}`,
      },
    ]);
    const bodyEn = typeof parsed?.bodyEn === "string" ? parsed.bodyEn.trim() : "";
    const bodyDe = typeof parsed?.bodyDe === "string" ? parsed.bodyDe.trim() : "";
    const bodyIt = typeof parsed?.bodyIt === "string" ? parsed.bodyIt.trim() : "";
    const bodies = isOpsBriefing(bodyEn) && isOpsBriefing(bodyDe) && isOpsBriefing(bodyIt)
      && briefingAcceptable(bodyEn, facts.activeJobs, "en")
      && briefingAcceptable(bodyDe, facts.activeJobs, "de")
      && briefingAcceptable(bodyIt, facts.activeJobs, "it")
      ? { bodyEn, bodyDe, bodyIt }
      : fallback;
    await writeBodies(prisma, hotelTenantId, bodies);
    return { hotelTenantId, usedModel: bodies !== fallback };
  } catch {
    await writeBodies(prisma, hotelTenantId, fallback);
    return { hotelTenantId, usedModel: false };
  }
}

export async function currentRecruitingBriefing(prisma: PrismaClient, hotelTenantId: string, locale: string) {
  const facts = await collectRecruitingFacts(prisma, hotelTenantId);
  const bodies = recruitingBriefingBodies(facts);
  const lang = languageOf(locale);
  const fallback = lang === "de" ? bodies.bodyDe : lang === "it" ? bodies.bodyIt : bodies.bodyEn;
  try {
    const row = await prisma.hotelAiRecommendation.findUnique({
      where: { hotelTenantId_place: { hotelTenantId, place: "RECRUITING" } },
    });
    const stored = row ? pickRecommendationBody(row, lang) : "";
    if (stored && briefingAcceptable(stored, facts.activeJobs, lang)) return stored;
  } catch {
    return fallback;
  }
  return fallback;
}
