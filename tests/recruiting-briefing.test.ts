import assert from "node:assert/strict";
import { test } from "node:test";
import { briefingAcceptable, clampBanner, recruitingBriefingBodies, type BriefingJob, type RecruitingBriefingFacts } from "../lib/recruiting/briefing-text";

const jobs: BriefingJob[] = [
  { title: "Motivated Chef de Partie", titleDe: "Motivierter Chef de Partie", titleIt: "Chef de Partie motivato", daysLive: 19, clicks: 0, applications: 0 },
  { title: "Speculative application", titleDe: "Initiativbewerbung", titleIt: "Candidatura spontanea", daysLive: 19, clicks: 0, applications: 0 },
  { title: "Room Attendant", titleDe: "Zimmermädchen", titleIt: "Addetto ai piani", daysLive: 19, clicks: 0, applications: 0 },
  { title: "Receptionist", titleDe: "Rezeptionist", titleIt: "Receptionist", daysLive: 12, clicks: 4, applications: 1 },
  { title: "Waiter", titleDe: "Kellner", titleIt: "Cameriere", daysLive: 8, clicks: 2, applications: 0 },
  { title: "Gardener", titleDe: "Gärtner", titleIt: "Giardiniere", daysLive: 3, clicks: 0, applications: 0 },
];

const facts: RecruitingBriefingFacts = {
  applicationsToday: 0,
  applications7d: 0,
  activeJobs: jobs,
  draftJobs: 0,
  byRecommendation: {},
  pendingAi: 0,
  recommended: [],
  possible: [],
  openOffers: [],
};

test("the briefing names every active listing and the real count", () => {
  const bodies = recruitingBriefingBodies(facts);
  assert.match(bodies.bodyEn, /(?<!\d)6(?!\d)/);
  assert.doesNotMatch(bodies.bodyEn, /all three/i);
  for (const job of jobs) {
    assert.equal(bodies.bodyEn.includes(job.title), true);
    assert.equal(bodies.bodyDe.includes(job.titleDe), true);
    assert.equal(bodies.bodyIt.includes(job.titleIt), true);
  }
  assert.equal(bodies.bodyDe.includes("Room Attendant"), false);
  assert.equal(bodies.bodyDe.includes("Speculative application"), false);
  assert.match(bodies.bodyEn, /[.!?]$/);
  assert.match(bodies.bodyDe, /[.!?]$/);
});

test("a stored note that says three listings and stops mid-word is rejected", () => {
  const stored = "Today and over the past 7 days: 0 applications. All three active listings are quiet after 19d with 0 applications each: Motivated Chef de Partie or Cook, the speculative-application listing, and Room Attendant; no open offer details are p";
  assert.equal(briefingAcceptable(stored, jobs, "en"), false);
});

test("the banner keeps a finished sentence instead of cutting a word", () => {
  const source = "Today there are 0 applications. All three active listings are quiet after 19d with 0 applications each, and no open offer details are pending.";
  const cut = clampBanner(source, 90);
  assert.match(cut, /[.!?]$/);
  assert.equal(cut.endsWith("are p"), false);
  assert.equal(cut.includes("Today there are 0 applications."), true);
});
