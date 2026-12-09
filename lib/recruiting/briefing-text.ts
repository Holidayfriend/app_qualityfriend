export type BriefingJob = {
  title: string;
  titleDe: string;
  titleIt: string;
  daysLive: number;
  clicks: number;
  applications: number;
};

export type BriefingPerson = {
  name: string;
  title: string;
  titleDe: string;
  titleIt: string;
  score?: number | null;
};

export type RecruitingBriefingFacts = {
  applicationsToday: number;
  applications7d: number;
  activeJobs: BriefingJob[];
  draftJobs: number;
  byRecommendation: Record<string, number>;
  pendingAi: number;
  recommended: BriefingPerson[];
  possible: BriefingPerson[];
  openOffers: BriefingPerson[];
};

type Lang = "en" | "de" | "it";

const LISTING_LIMIT = 1100;

export function jobTitle(job: { title: string; titleDe: string; titleIt: string }, locale: Lang) {
  const preferred = locale === "de" ? job.titleDe : locale === "it" ? job.titleIt : job.title;
  return preferred.trim() || job.title.trim() || job.titleDe.trim() || job.titleIt.trim();
}

export function clampBanner(value: string, max = 1600) {
  const text = value.trim().replace(/\s+/g, " ");
  if (!text) return "";
  if (text.length <= max) return /[.!?]$/.test(text) ? text : `${text}.`;
  const window = text.slice(0, max + 1);
  const stop = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "));
  if (stop >= 40) return window.slice(0, stop + 1).trim();
  const word = window.lastIndexOf(" ");
  const trimmed = (word >= 40 ? window.slice(0, word) : window.slice(0, max)).trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function namesLine(rows: BriefingPerson[], locale: Lang) {
  return rows.slice(0, 2).map((row) => {
    const title = jobTitle(row, locale);
    const score = row.score != null ? `, ${row.score}%` : "";
    return `${row.name}${title ? ` (${title}${score})` : score}`;
  }).join("; ");
}

function listingSentence(jobs: BriefingJob[], locale: Lang) {
  const count = jobs.length;
  const lead = locale === "de" ? `${count} aktive Inserate` : locale === "it" ? `${count} annunci attivi` : `${count} active listings`;
  if (!count) return `${lead}.`;
  const unit = locale === "de" ? "Bewerbungen" : locale === "it" ? "candidature" : "applications";
  const moreWord = locale === "de" ? "weitere" : locale === "it" ? "altri" : "more";
  const items = jobs.map((job) => `${jobTitle(job, locale)} (${job.daysLive}d, ${job.applications} ${unit})`);
  const kept: string[] = [];
  for (const item of items) {
    const remaining = count - (kept.length + 1);
    const suffix = remaining > 0 ? `; ${remaining} ${moreWord}` : "";
    const next = `${lead}: ${[...kept, item].join("; ")}${suffix}.`;
    if (next.length > LISTING_LIMIT && kept.length) break;
    kept.push(item);
  }
  const remaining = count - kept.length;
  const suffix = remaining > 0 ? `; ${remaining} ${moreWord}` : "";
  return `${lead}: ${kept.join("; ")}${suffix}.`;
}

export function recruitingBriefingBodies(facts: RecruitingBriefingFacts) {
  const rec = facts.byRecommendation.recommended || 0;
  const possible = facts.byRecommendation.possible || 0;
  const review = facts.byRecommendation.needsReview || 0;
  const notFit = facts.byRecommendation.notAFit || 0;
  const skipped = facts.byRecommendation.notAssessable || 0;
  const build = (locale: Lang) => {
    const names = namesLine(facts.recommended, locale);
    const maybe = namesLine(facts.possible, locale);
    const offers = facts.openOffers.slice(0, 4).map((row) => `${row.name}${jobTitle(row, locale) ? ` / ${jobTitle(row, locale)}` : ""}`).join("; ");
    const who = locale === "de"
      ? names ? `Zuerst sprechen: ${names}.` : maybe ? `Anschauen: ${maybe}.` : "Keine KI-empfohlenen Bewerber in Neu."
      : locale === "it"
        ? names ? `Colloquio prima: ${names}.` : maybe ? `Da valutare: ${maybe}.` : "Nessun candidato consigliato in Nuovi."
        : names ? `Interview first: ${names}.` : maybe ? `Worth a look: ${maybe}.` : "No AI-recommended applicants in New.";
    const scores = locale === "de"
      ? `KI: ${rec} empfohlen, ${possible} akzeptabel, ${review} prüfen, ${notFit} nicht passend${skipped ? `, ${skipped} nicht bewertbar` : ""}${facts.pendingAi ? `, ${facts.pendingAi} offen` : ""}.`
      : locale === "it"
        ? `Punteggi IA: ${rec} consigliati, ${possible} accettabili, ${review} da rivedere, ${notFit} non adatti${skipped ? `, ${skipped} non valutabili` : ""}${facts.pendingAi ? `, ${facts.pendingAi} in attesa` : ""}.`
        : `AI scores: ${rec} recommended, ${possible} acceptable, ${review} needs review, ${notFit} not a fit${skipped ? `, ${skipped} not assessable` : ""}${facts.pendingAi ? `, ${facts.pendingAi} pending` : ""}.`;
    const head = locale === "de"
      ? `${facts.applicationsToday} neue Bewerbung(en) heute, ${facts.applications7d} in den letzten 7 Tagen.`
      : locale === "it"
        ? `${facts.applicationsToday} candidatura/e oggi, ${facts.applications7d} negli ultimi 7 giorni.`
        : `${facts.applicationsToday} new application(s) today, ${facts.applications7d} in the past 7 days.`;
    const extra = offers
      ? (locale === "de" ? `Offene Angebote: ${offers}.` : locale === "it" ? `Offerte aperte: ${offers}.` : `Open offers waiting: ${offers}.`)
      : facts.draftJobs
        ? (locale === "de" ? `${facts.draftJobs} Entwurf/Entwürfe unveröffentlicht.` : locale === "it" ? `${facts.draftJobs} bozza/e non pubblicate.` : `${facts.draftJobs} draft job(s) unpublished.`)
        : "";
    return clampBanner([head, scores, who, listingSentence(facts.activeJobs, locale), extra].filter(Boolean).join(" "));
  };
  return { bodyEn: build("en"), bodyDe: build("de"), bodyIt: build("it") };
}

export function briefingKeepsListings(body: string, jobs: BriefingJob[], locale: Lang) {
  if (!new RegExp(`(?<!\\d)${jobs.length}(?!\\d)`).test(body)) return false;
  const titles = jobs.map((job) => jobTitle(job, locale)).filter(Boolean);
  const present = titles.filter((title) => body.includes(title));
  if (titles.length <= 8) return present.length === titles.length;
  return present.length >= 8;
}

export function briefingAcceptable(body: string, jobs: BriefingJob[], locale: Lang) {
  return /[.!?]$/.test(body.trim()) && briefingKeepsListings(body, jobs, locale);
}
