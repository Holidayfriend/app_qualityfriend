"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AppShell } from "../dashboard/app-shell";
import { BrandLoader } from "../ui/brand-loader";
import { useToast } from "../ui/toast-provider";
import { useI18n } from "../i18n/i18n-provider";
import { getScheduleMessages, type ScheduleMessages } from "../../lib/i18n/schedule-messages";
import { EMPTY_CELL, type AbsenceStatus, type Employee, type LeaveCategory, type LeaveDuration, type ShiftCell } from "../../lib/schedule/demo-data";
import { type AiProposal } from "./schedule-provider";
import { addDaysIso, formatDayHeader, formatWeekRange, localTodayIso, mondayOfIso } from "../../lib/schedule/week";
import { parseContractDays, parseContractHours } from "../../lib/schedule/contract-fields";
import { contractOvertime, formatWorkHours, hoursForHomeDepartment, shiftWorkHours, weekWorkHours } from "../../lib/schedule/hours";
import { breakMinutesForSave, shiftWarnings } from "../../lib/schedule/shift-rules";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { useSchedule } from "./schedule-provider";

type T = ScheduleMessages;
type Tab = "plan" | "own" | "absence" | "swap" | "contract" | "stats";

function fill(template: string, vars: Record<string, string>) {
  return Object.entries(vars).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, value), template);
}

function asProposals(value: unknown): AiProposal[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Partial<AiProposal>;
    if (typeof row.userId !== "string" || typeof row.date !== "string" || typeof row.start !== "string" || typeof row.end !== "string") return [];
    return [{
      userId: row.userId,
      date: row.date.slice(0, 10),
      start: row.start.slice(0, 5),
      end: row.end.slice(0, 5),
      breakMins: typeof row.breakMins === "number" ? row.breakMins : 30,
      templateId: typeof row.templateId === "string" ? row.templateId : "",
    }];
  });
}

function overlayAi(employees: Employee[], weekDates: string[], proposals: AiProposal[]) {
  if (!proposals.length) return employees;
  const byKey = new Map(proposals.map((row) => [`${row.userId}|${row.date}`, row]));
  return employees.map((emp) => ({
    ...emp,
    shifts: emp.shifts.map((cell, index) => {
      if (cell.kind !== "empty") return cell;
      const proposal = byKey.get(`${emp.key}|${weekDates[index]}`);
      if (!proposal) return cell;
      return { ...EMPTY_CELL, kind: "work" as const, start: proposal.start, end: proposal.end, breakMins: proposal.breakMins, templateId: proposal.templateId, ai: true };
    }),
  }));
}

function useT() {
  const { locale } = useI18n();
  return getScheduleMessages(locale);
}

function templateLabel(name: string, t: T) {
  if (name === "early") return t.early;
  if (name === "mid") return t.mid;
  if (name === "late") return t.late;
  return name;
}

function shiftMeta(cell: ShiftCell | undefined, t: T) {
  if (!cell || cell.kind === "empty") return { label: t.dash, sub: "", cls: "dp-off" };
  if (cell.kind === "vac") {
    if (cell.leaveDuration === "partial" && cell.start && cell.end) {
      return { label: `${cell.start.slice(0, 5)}–${cell.end.slice(0, 5)}`, sub: t.partialVacation, cls: "dp-vac" };
    }
    return { label: t.fullVacation, sub: "", cls: "dp-vac" };
  }
  if (cell.kind === "off") {
    if (cell.leaveDuration === "partial" && cell.start && cell.end) {
      const sub = cell.leaveCategory === "unpaid" ? t.partialUnpaid : cell.leaveCategory === "paidSick" ? t.partialPaidSick : t.partialPaid;
      return { label: `${cell.start.slice(0, 5)}–${cell.end.slice(0, 5)}`, sub, cls: "dp-m" };
    }
    const label = cell.leaveCategory === "unpaid" ? t.fullUnpaid : cell.leaveCategory === "paidSick" ? t.fullPaidSick : t.fullPaid;
    return { label, sub: "", cls: "dp-off" };
  }
  const start = cell.start.slice(0, 5);
  const end = cell.end.slice(0, 5);
  const split = cell.splitStart && cell.splitEnd ? ` / ${cell.splitStart.slice(0, 5)}–${cell.splitEnd.slice(0, 5)}` : "";
  const cls = cell.ai ? "dp-ai" : start <= "08:00" ? "dp-f" : start <= "13:00" ? "dp-m" : "dp-s";
  return { label: start && end ? `${start}–${end}${split}` : t.dash, sub: cell.ai ? t.aiBadge : "", cls };
}

function categoryLabel(category: LeaveCategory, t: T) {
  if (category === "unpaid") return t.leaveUnpaid;
  if (category === "paidSick") return t.leavePaidSick;
  if (category === "swap") return t.leaveSwap;
  if (category === "vacation") return t.leaveVacation;
  return t.leavePaid;
}

function durationLabel(category: LeaveCategory, duration: LeaveDuration, t: T) {
  return duration === "partial" ? t.durationPartial : t.durationFull;
}

function statusMeta(status: AbsenceStatus, t: T) {
  if (status === "approved") return { label: t.statusApproved, cls: "chip-g" };
  if (status === "rejected") return { label: t.statusRejected, cls: "chip-r" };
  return { label: t.statusOpen, cls: "chip-a" };
}

function Shell({ title, children, tabs }: { title: string; children?: ReactNode; tabs?: boolean }) {
  const t = useT();
  const pathname = usePathname();
  const { isPlanner } = useSchedule();
  const tab: Tab = pathname.startsWith("/schedule/stats") ? "stats" : pathname.startsWith("/schedule/contracts") ? "contract" : pathname.startsWith("/schedule/swaps") ? "swap" : pathname.startsWith("/schedule/absences") ? "absence" : pathname.startsWith("/schedule/own") ? "own" : "plan";
  const items = isPlanner ? [
    ["/schedule", t.tabPlan, "plan"] as const,
    ["/schedule/own", t.tabOwn, "own"] as const,
    ["/schedule/absences", t.tabAbsence, "absence"] as const,
    ["/schedule/swaps", t.tabSwap, "swap"] as const,
    ["/schedule/contracts", t.tabContract, "contract"] as const,
    ["/schedule/stats", t.tabStats, "stats"] as const,
  ] : [
    ["/schedule/own", t.tabOwn, "own"] as const,
    ["/schedule/absences", t.tabAbsence, "absence"] as const,
    ["/schedule/swaps", t.tabSwap, "swap"] as const,
  ];
  return <AppShell activeItem="schedule" pageTitle={title}>
    <main className="qf-dashboard schedule-shell pb-24 lg:pb-[24px]">
      {tabs ? <nav className="hk-tabs schedule-tabs" aria-label={title}>{items.map(([href, label, id]) => <Link key={id} href={href} prefetch={false} className={`hk-tab${tab === id ? " active" : ""}`} aria-current={tab === id ? "page" : undefined}>{label}</Link>)}</nav> : null}
      {children}
    </main>
  </AppShell>;
}

function deptLines(emp: Employee, t: T) {
  const names = emp.departmentName.split("/").map((name) => name.trim()).filter(Boolean);
  return names.length ? names : [t.noDepartment];
}

function employeeInitials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "–";
}

function mobileDayParts(iso: string, locale: string) {
  const date = new Date(`${iso}T12:00:00`);
  return {
    weekday: new Intl.DateTimeFormat(locale, { weekday: "short" }).format(date).replace(".", "").toUpperCase(),
    day: new Intl.DateTimeFormat(locale, { day: "2-digit" }).format(date),
  };
}

function SuggestionBar({ t, plan, suggesting, accepting, onSuggest, onAccept, onDiscard, desktop }: {
  t: T;
  plan: { title: string; body: string; proposals: AiProposal[] } | null;
  suggesting: boolean;
  accepting: boolean;
  onSuggest: () => void;
  onAccept: () => void;
  onDiscard: () => void;
  desktop?: boolean;
}) {
  return <div className={`schedule-ai-bar${desktop ? " schedule-desktop-alert" : ""}`}>
    <p>{plan ? <><strong>{plan.title}</strong>{plan.body ? ` ${plan.body}` : ""}</> : t.suggestionEmpty}</p>
    <div className="schedule-ai-actions">
      {plan ? <>
        <button type="button" className="btn btn-primary" disabled={!plan.proposals.length || accepting || suggesting} onClick={onAccept}>{t.acceptAll}</button>
        <button type="button" className="btn btn-ghost" disabled={accepting || suggesting} onClick={onDiscard}>{t.discardPlan}</button>
      </> : null}
      <button type="button" className="btn schedule-ai-button" disabled={suggesting || accepting} onClick={onSuggest}>{suggesting ? t.suggestionWorking : t.aiSuggest}</button>
    </div>
  </div>;
}

export function SchedulePlanPage() {
  const t = useT();
  const { locale } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const { isPlanner, ready, employees, departments, weekStartIso, weekDates, goToPrevWeek, goToNextWeek, publishWeek, copyWeekTo, draftCount, sevenDay, aiPlan, setAiPlan, clearAiPlan, acceptAiProposals } = useSchedule();
  const [deptFilter, setDeptFilter] = useState("all");
  const [publishing, setPublishing] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishTarget, setPublishTarget] = useState(weekStartIso);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyTarget, setCopyTarget] = useState(() => addDaysIso(weekStartIso, 7));
  const [copying, setCopying] = useState(false);
  const [selectedDay, setSelectedDay] = useState(0);
  const [suggesting, setSuggesting] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const visible = employees.filter((emp) => deptFilter === "all" || (deptFilter === "none" ? emp.departmentIds.length === 0 : emp.departmentIds.includes(deptFilter)));
  const shown = overlayAi(visible, weekDates, aiPlan?.weekStart === weekStartIso ? aiPlan.proposals : []);
  const onVacation = employees.filter((emp) => emp.shifts.some((shift) => shift.kind === "vac")).length;
  const scheduledHours = weekWorkHours(shown);
  const dayLabels = weekDates.map((iso) => formatDayHeader(iso, locale));

  useEffect(() => {
    const todayIndex = weekDates.indexOf(localTodayIso());
    setSelectedDay((current) => todayIndex >= 0 ? todayIndex : Math.min(current, Math.max(weekDates.length - 1, 0)));
  }, [weekDates]);

  async function askSuggestion() {
    if (suggesting) return;
    setSuggesting(true);
    try {
      const response = await fetch("/api/schedule/suggestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ weekStart: weekStartIso, locale }),
      });
      const data = await response.json().catch(() => null) as { suggestion?: { title?: unknown; body?: unknown; proposals?: unknown } | null } | null;
      const suggestion = data?.suggestion;
      const proposals = asProposals(suggestion?.proposals);
      if (!response.ok || !suggestion || (typeof suggestion.title !== "string" && !proposals.length)) {
        toast({ message: t.suggestionFailed, tone: "error" });
        return;
      }
      setAiPlan({
        weekStart: weekStartIso,
        title: typeof suggestion.title === "string" ? suggestion.title : "",
        body: typeof suggestion.body === "string" ? suggestion.body : "",
        proposals,
      });
    } catch {
      toast({ message: t.suggestionFailed, tone: "error" });
    } finally {
      setSuggesting(false);
    }
  }

  async function acceptAll() {
    if (!aiPlan || aiPlan.weekStart !== weekStartIso || accepting) return;
    const open = aiPlan.proposals.filter((proposal) => {
      const emp = employees.find((item) => item.key === proposal.userId);
      const index = weekDates.indexOf(proposal.date);
      return Boolean(emp && index >= 0 && emp.shifts[index]?.kind === "empty");
    });
    setAccepting(true);
    try {
      const saved = await acceptAiProposals(open);
      if (saved == null) {
        toast({ message: t.acceptFailed, tone: "error" });
        return;
      }
      clearAiPlan();
      toast({ message: fill(t.acceptedDrafts, { n: String(saved) }), tone: "success" });
    } finally {
      setAccepting(false);
    }
  }

  function discardPlan() {
    clearAiPlan();
    toast({ message: t.suggestionRejected, tone: "info" });
  }

  function openCopy() {
    setCopyTarget(addDaysIso(weekStartIso, 7));
    setCopyOpen(true);
  }

  async function copyWeek() {
    const targetMonday = mondayOfIso(copyTarget);
    if (targetMonday === weekStartIso) {
      toast({ message: t.copySameWeek, tone: "error" });
      return;
    }
    if (copying) return;
    setCopying(true);
    try {
      const result = await copyWeekTo(targetMonday);
      if (!result) {
        toast({ message: t.copyFailed, tone: "error" });
        return;
      }
      if (!result.cells) {
        toast({ message: t.copyEmpty, tone: "info" });
        setCopyOpen(false);
        return;
      }
      toast({
        message: fill(t.copyDone, { n: String(result.cells), target: formatWeekRange(result.targetWeekStart, locale) }),
        tone: "success",
      });
      setCopyOpen(false);
    } catch (error) {
      toast({ message: error instanceof Error && error.message === "SAME_WEEK" ? t.copySameWeek : t.copyFailed, tone: "error" });
    } finally {
      setCopying(false);
    }
  }

  function openPublish() {
    setPublishTarget(weekStartIso);
    setPublishOpen(true);
  }

  async function publish() {
    if (publishing) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(publishTarget)) {
      toast({ message: t.publishFailed, tone: "error" });
      return;
    }
    setPublishing(true);
    try {
      const result = await publishWeek(mondayOfIso(publishTarget));
      if (!result) {
        toast({ message: t.publishFailed, tone: "error" });
        return;
      }
      toast({
        message: result.cells ? (result.employees ? fill(t.publishedOk, { n: String(result.employees) }) : t.publishedNone) : t.publishedNone,
        tone: result.cells ? "success" : "info",
      });
      if (result.cells) setPublishOpen(false);
    } finally {
      setPublishing(false);
    }
  }

  if (!ready) return <Shell title={t.pageTitle} tabs><BrandLoader label={t.loading} /></Shell>;
  if (!isPlanner) {
    router.replace("/schedule/own");
    return <Shell title={t.pageTitle} tabs><p style={{ fontSize: 13, color: "var(--text2)" }}>{t.tabOwn}</p></Shell>;
  }

  return <Shell title={t.pageTitle} tabs>
    {publishing || copying ? <BrandLoader label={copying ? t.copyTitle : t.publishing} overlay /> : null}
    {publishOpen ? <div className="no-print" style={{ position: "fixed", inset: 0, zIndex: 120, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,.45)", padding: 16 }} onMouseDown={(event) => { if (event.target === event.currentTarget && !publishing) setPublishOpen(false); }}>
      <div role="dialog" aria-modal="true" className="card" style={{ width: "100%", maxWidth: 420, margin: 0 }}>
        <div className="ch"><div className="ct">{t.publishTitle}</div></div>
        <div className="cb" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ fontSize: 13, color: "var(--text2)", margin: 0 }}>{t.publishHint}</p>
          <div><label className="field-lbl">{t.publishWeekOf}</label>
            <input className="field-input" type="date" value={publishTarget} onChange={(event) => setPublishTarget(event.target.value)} />
          </div>
          <p style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>{formatWeekRange(mondayOfIso(/^\d{4}-\d{2}-\d{2}$/.test(publishTarget) ? publishTarget : weekStartIso), locale)}</p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="btn btn-ghost" disabled={publishing} onClick={() => setPublishOpen(false)}>{t.cancel}</button>
            <button type="button" className="btn btn-primary" disabled={publishing} onClick={() => void publish()}>{t.publishConfirm}</button>
          </div>
        </div>
      </div>
    </div> : null}
    {copyOpen ? <div className="no-print" style={{ position: "fixed", inset: 0, zIndex: 120, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,.45)", padding: 16 }} onMouseDown={(event) => { if (event.target === event.currentTarget && !copying) setCopyOpen(false); }}>
      <div role="dialog" aria-modal="true" className="card" style={{ width: "100%", maxWidth: 420, margin: 0 }}>
        <div className="ch"><div className="ct">{t.copyTitle}</div></div>
        <div className="cb" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p style={{ fontSize: 13, color: "var(--text2)", margin: 0 }}>{t.copyHint}</p>
          <div><label className="field-lbl">{t.copyTarget}</label>
            <input className="field-input" type="date" value={copyTarget} onChange={(event) => setCopyTarget(event.target.value)} />
          </div>
          <p style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>{formatWeekRange(mondayOfIso(copyTarget || weekStartIso), locale)}</p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="btn btn-ghost" disabled={copying} onClick={() => setCopyOpen(false)}>{t.cancel}</button>
            <button type="button" className="btn btn-primary" disabled={copying} onClick={() => void copyWeek()}>{t.copyConfirm}</button>
          </div>
        </div>
      </div>
    </div> : null}
    <div className="schedule-print-root schedule-plan">
    <div className="kpi-row no-print" style={{ gridTemplateColumns: "repeat(2,1fr)", marginBottom: 18 }}>
      <div className="kpi"><div className="kpi-lbl">{t.kpiStaffWeek}</div><div className="kpi-val">{employees.length}</div><div className="kpi-sub">{fill(t.kpiStaffSub, { n: String(onVacation) })}</div></div>
      <div className="kpi"><div className="kpi-lbl">{t.kpiHours}</div><div className="kpi-val">{formatWorkHours(scheduledHours)}<span>{t.hoursUnit}</span></div><div className="kpi-sub">{formatWeekRange(weekStartIso, locale)}</div></div>
    </div>
    <SevenDayNotice warnings={sevenDay} employees={employees} t={t} locale={locale} />
    <SuggestionBar t={t} plan={aiPlan?.weekStart === weekStartIso ? aiPlan : null} suggesting={suggesting} accepting={accepting} onSuggest={() => void askSuggestion()} onAccept={() => void acceptAll()} onDiscard={discardPlan} desktop />
    <div className="card schedule-week-card schedule-desktop-only" style={{ marginBottom: 18 }}>
      <div className="ch no-print" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="ct">{fill(t.weekPlan, { range: formatWeekRange(weekStartIso, locale) })}</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-ghost" style={{ fontSize: 12 }} onClick={goToPrevWeek}>{t.prevWeek}</button>
          <button type="button" className="btn btn-ghost" style={{ fontSize: 12 }} onClick={goToNextWeek}>{t.nextWeek}</button>
          <select className="field-select" style={{ marginBottom: 0, padding: "6px 10px", fontSize: 12, width: "auto" }} value={deptFilter} onChange={(event) => setDeptFilter(event.target.value)}>
            <option value="all">{t.allDepartments}</option>
            {departments.map((dept) => <option key={dept.id} value={dept.id}>{dept.name}</option>)}
            {employees.some((emp) => emp.departmentIds.length === 0) ? <option value="none">{t.noDepartment}</option> : null}
          </select>
          <Link href="/schedule/templates" className="btn btn-ghost" style={{ fontSize: 12 }}>{t.templatesBtn}</Link>
          <button type="button" className="btn btn-ghost" style={{ fontSize: 12 }} onClick={openCopy}>{t.copyWeek}</button>
          <button type="button" className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => window.print()}>{t.print}</button>
          <Link href={`/schedule/export?from=${weekStartIso}&to=${addDaysIso(weekStartIso, 6)}&department=${deptFilter}`} className="btn btn-ghost" style={{ fontSize: 12 }}>{t.export}</Link>
          <button type="button" className="btn btn-primary" style={{ fontSize: 12 }} disabled={!draftCount || publishing} onClick={openPublish}>{draftCount ? fill(t.publishChanges, { n: String(draftCount) }) : t.publish}</button>
        </div>
      </div>
      <div className="cb" style={{ overflowX: "auto" }}>
        <div className="dp-grid">
          <div className="dp-head" style={{ textAlign: "left" }}>{t.employeeCol}</div>
          {dayLabels.map((day, index) => <div key={weekDates[index]} className="dp-head">{day}</div>)}
          {shown.length ? shown.map((emp) => <EmployeeRow key={emp.key} emp={emp} t={t} />) : <div className="dp-name" style={{ gridColumn: "1 / -1", color: "var(--text3)", padding: "16px 0" }}>{t.emptyEmployees}</div>}
        </div>
      </div>
    </div>
    <div className="schedule-mobile-plan no-print">
      <section className="schedule-mobile-week">
        <div className="schedule-mobile-week-heading">
          <strong>{fill(t.weekPlan, { range: formatWeekRange(weekStartIso, locale) })}</strong>
        </div>
        <select className="field-select schedule-department-select" value={deptFilter} onChange={(event) => setDeptFilter(event.target.value)}>
          <option value="all">{t.allDepartments}</option>
          {departments.map((dept) => <option key={dept.id} value={dept.id}>{dept.name}</option>)}
          {employees.some((emp) => emp.departmentIds.length === 0) ? <option value="none">{t.noDepartment}</option> : null}
        </select>
        <div className="schedule-mobile-actions">
          <Link href="/schedule/templates" className="btn btn-ghost">{t.templatesBtn}</Link>
          <button type="button" className="btn btn-ghost" onClick={openCopy}>{t.copyWeek}</button>
          <button type="button" className="btn btn-ghost" onClick={() => window.print()}>{t.print}</button>
          <Link href={`/schedule/export?from=${weekStartIso}&to=${addDaysIso(weekStartIso, 6)}&department=${deptFilter}`} className="btn btn-ghost">{t.export}</Link>
        </div>
        <button type="button" className="btn btn-primary schedule-publish-button" disabled={!draftCount || publishing} onClick={openPublish}>{draftCount ? fill(t.publishChanges, { n: String(draftCount) }) : t.publish}</button>
      </section>

      <div className="schedule-week-jump">
        <button type="button" className="btn btn-ghost" onClick={goToPrevWeek}>{t.prevWeek}</button>
        <button type="button" className="btn btn-ghost" onClick={goToNextWeek}>{t.nextWeek}</button>
      </div>

      <div className="schedule-day-tabs" role="tablist" aria-label={fill(t.weekPlan, { range: formatWeekRange(weekStartIso, locale) })}>
        {weekDates.map((iso, index) => {
          const parts = mobileDayParts(iso, locale);
          return <button key={iso} type="button" role="tab" aria-selected={selectedDay === index} className={`schedule-day-tab${selectedDay === index ? " active" : ""}`} onClick={() => setSelectedDay(index)}>
            <span>{parts.weekday}</span><strong>{parts.day}</strong>
          </button>;
        })}
      </div>

      <SuggestionBar t={t} plan={aiPlan?.weekStart === weekStartIso ? aiPlan : null} suggesting={suggesting} accepting={accepting} onSuggest={() => void askSuggestion()} onAccept={() => void acceptAll()} onDiscard={discardPlan} />

      <section className="card schedule-day-card">
        <div className="ch"><div className="ct">📅 {dayLabels[selectedDay]}</div><span className="schedule-day-count">{shown.length}</span></div>
        <div className="cb schedule-shift-list">
          {shown.length ? shown.map((emp) => {
            const shift = emp.shifts[selectedDay];
            const meta = shiftMeta(shift, t);
            return <Link key={emp.key} href={`/schedule/shift?employee=${emp.key}&day=${selectedDay}`} prefetch={false} className="schedule-shift-card">
              <span className="schedule-shift-avatar">{employeeInitials(emp.name)}</span>
              <span className="schedule-shift-person"><strong>{emp.name}</strong><small>{deptLines(emp, t).join(" · ")}</small></span>
              <span className={`schedule-shift-time ${meta.cls}${shift?.draft ? " dp-draft" : ""}`}>{meta.label}{meta.sub ? <small>{meta.sub}</small> : null}</span>
            </Link>;
          }) : <p className="schedule-empty">{t.emptyEmployees}</p>}
        </div>
      </section>
    </div>
    </div>
  </Shell>;
}

function SevenDayNotice({ warnings, employees, t, locale }: { warnings: { userId: string; from: string; to: string; days: number }[]; employees: Employee[]; t: T; locale: string }) {
  if (!warnings.length) return null;
  const names = new Map(employees.map((emp) => [emp.key, emp.name]));
  const language = locale === "de" || locale === "it" ? locale : "en";
  return <div style={{ marginBottom: 18, padding: "12px 16px", background: "var(--amber-bg)", border: "1px solid #FDE68A", borderRadius: 8, fontSize: 13.5, color: "var(--amber)" }}>
    <strong>{t.sevenDayTitle}</strong>
    {warnings.map((warning) => <p key={`${warning.userId}-${warning.from}`} style={{ margin: "4px 0 0" }}>{fill(t.sevenDayWarning, {
      name: names.get(warning.userId) || warning.userId,
      days: String(warning.days),
      from: formatDayHeader(warning.from, language),
      to: formatDayHeader(warning.to, language),
    })}</p>)}
  </div>;
}

function EmployeeRow({ emp, t }: { emp: Employee; t: T }) {
  return <>
    <div className="dp-name">{emp.name}<div className="dp-dept">{deptLines(emp, t).map((name, index) => <span key={`${emp.key}-${index}`}>{name}</span>)}</div></div>
    {emp.shifts.map((shift, index) => {
      const meta = shiftMeta(shift, t);
      return <Link key={`${emp.key}-${index}`} href={`/schedule/shift?employee=${emp.key}&day=${index}`} prefetch={false} className="dp-cell"><div className={`dp-shift ${meta.cls}${shift.draft ? " dp-draft" : ""}`}>{meta.label}{meta.sub ? <span style={{ display: "block", fontSize: 9, fontWeight: 500, marginTop: 1 }}>{meta.sub}</span> : null}</div></Link>;
    })}
  </>;
}

export function ScheduleOwnPage() {
  const t = useT();
  const { locale } = useI18n();
  const { ready, shiftsReady, currentUserId, fullName, employees, weekDates, weekStartIso, goToPrevWeek, goToNextWeek } = useSchedule();
  const own = employees.find((item) => item.key === currentUserId);
  const dayLabels = weekDates.map((iso) => formatDayHeader(iso, locale));
  if (!ready) return <Shell title={t.pageTitle} tabs><BrandLoader label={t.loading} /></Shell>;
  return <Shell title={t.pageTitle} tabs>
    <section className="card schedule-own-card" style={{ marginBottom: 16 }}>
      <div className="ch schedule-own-header" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="ct">{fill(t.ownWeek, { name: fullName || own?.name || "" })}</div>
        <div className="schedule-own-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <button type="button" className="btn btn-ghost" style={{ fontSize: 12 }} onClick={goToPrevWeek}>{t.prevWeek}</button>
          <span style={{ fontSize: 12, color: "var(--text2)" }}>{formatWeekRange(weekStartIso, locale)}</span>
          <button type="button" className="btn btn-ghost" style={{ fontSize: 12 }} onClick={goToNextWeek}>{t.nextWeek}</button>
          <Link href="/schedule/request?type=leave" className="btn btn-primary" style={{ fontSize: 12 }}>{t.requestLeaveBtn}</Link>
          <Link href="/schedule/request?type=swap" className="btn btn-ghost" style={{ fontSize: 12 }}>{t.requestSwapBtn}</Link>
        </div>
      </div>
      <div className="cb" style={{ opacity: shiftsReady ? 1 : 0.45 }}>
        {own ? <div className="schedule-own-grid schedule-desktop-only" style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 8 }}>
          {dayLabels.map((day, index) => {
            const meta = shiftMeta(own.shifts[index], t);
            return <div key={day} style={{ textAlign: "center" }}>
              <div style={{ fontSize: 11, color: "var(--text3)", fontWeight: 600, marginBottom: 6 }}>{day}</div>
              <div className={`dp-shift ${meta.cls}`}>{meta.label}{meta.sub ? <span style={{ display: "block", fontSize: 9, fontWeight: 500, marginTop: 1 }}>{meta.sub}</span> : null}</div>
            </div>;
          })}
        </div> : <p style={{ fontSize: 13, color: "var(--text3)" }}>{t.emptyEmployees}</p>}
        {own ? <div className="schedule-mobile-only schedule-own-list">
          {dayLabels.map((day, index) => {
            const meta = shiftMeta(own.shifts[index], t);
            return <div key={weekDates[index]} className="schedule-own-row">
              <span>{day}</span><span className={`schedule-own-shift ${meta.cls}`}>{meta.label}{meta.sub ? <small>{meta.sub}</small> : null}</span>
            </div>;
          })}
        </div> : null}
      </div>
    </section>
  </Shell>;
}

export function ScheduleAbsencesPage({ board }: { board?: "swap" }) {
  const t = useT();
  const toast = useToast();
  const { isPlanner, ready, absences, decideAbsence, deleteAbsence, employees, currentUserId } = useSchedule();
  const [filter, setFilter] = useState<"all" | AbsenceStatus>("all");
  const [busyId, setBusyId] = useState("");
  const [deleteId, setDeleteId] = useState("");
  const [sickConflict, setSickConflict] = useState<{ id: string; dates: string[] } | null>(null);
  const [rejecting, setRejecting] = useState<{ id: string; reason: string } | null>(null);
  const own = employees.find((item) => item.key === currentUserId) ?? employees[0];
  const swapBoard = board === "swap";
  const rows = absences.filter((item) => {
    if (swapBoard && item.category !== "swap") return false;
    if (!swapBoard && item.category === "swap") return false;
    return filter === "all" || item.status === filter;
  });

  async function decide(id: string, status: AbsenceStatus, confirmOverwrite = false, reason = "") {
    if (busyId) return false;
    setBusyId(id);
    try {
      const ok = await decideAbsence(id, status, confirmOverwrite, reason);
      if (Array.isArray(ok)) {
        setSickConflict({ id, dates: ok });
        return false;
      }
      setSickConflict(null);
      if (ok && status === "rejected") setRejecting(null);
      toast({ message: ok ? (status === "approved" ? (swapBoard ? t.swapApproved : t.absenceApproved) : t.absenceRejected) : t.saveShiftFailed, tone: ok ? "success" : "error" });
      return ok;
    } finally {
      setBusyId("");
    }
  }

  async function removeAbsence() {
    if (!deleteId || busyId) return;
    setBusyId(deleteId);
    try {
      const ok = await deleteAbsence(deleteId);
      toast({ message: ok ? t.absenceDeleted : t.saveShiftFailed, tone: ok ? "success" : "error" });
    } finally {
      setBusyId("");
      setDeleteId("");
    }
  }

  const heading = swapBoard ? t.tabSwap : t.requestLeaveTitle;
  if (!ready) return <Shell title={heading} tabs><BrandLoader label={t.loading} /></Shell>;
  return <Shell title={heading} tabs>
    {busyId ? <BrandLoader label={t.loading} overlay /> : null}
    <div className="schedule-list-toolbar" style={{ display: "flex", gap: 10, marginBottom: 14, alignItems: "center", flexWrap: "wrap" }}>
      <div className="filter-row" style={{ marginBottom: 0 }}>
        {([["all", t.filterAll], ["open", t.filterOpen], ["approved", t.filterApproved], ["rejected", t.filterRejected]] as const).map(([id, label]) =>
          <button key={id} type="button" className={`filter-btn${filter === id ? " active" : ""}`} onClick={() => setFilter(id)}>{label}</button>)}
      </div>
      <div className="schedule-list-action" style={{ marginLeft: "auto", display: "flex", gap: 8, flexWrap: "wrap" }}>
        {isPlanner
          ? swapBoard
            ? <Link href={`/schedule/request?type=swap${own ? `&employee=${own.key}` : ""}`} className="btn btn-primary">{t.addSwap}</Link>
            : <Link href={`/schedule/request?type=leave${own ? `&employee=${own.key}` : ""}`} className="btn btn-primary">{t.addAbsence}</Link>
          : swapBoard
            ? <Link href="/schedule/request?type=swap" className="btn btn-primary">{t.requestSwapBtn}</Link>
            : <Link href="/schedule/request?type=leave" className="btn btn-primary">{t.addAbsence}</Link>}
      </div>
    </div>
    <div className="card schedule-desktop-only">
      <table className="bud-table" style={{ width: "100%" }}>
        <thead><tr><th>{t.colEmployee}</th>{swapBoard ? <th>{t.colSwapWith}</th> : <th>{t.colCategory}</th>}<th>{t.colDuration}</th><th>{t.colPeriod}</th><th>{t.colNote}</th><th>{t.colStatus}</th><th>{t.colDecidedBy}</th><th style={{ textAlign: "right" }}>{t.colActions}</th></tr></thead>
        <tbody>
          {rows.length ? rows.map((item) => {
            const status = statusMeta(item.status, t);
            return <tr key={item.id}>
              <td>{item.employee}</td>
              {swapBoard ? <td>{item.swapWith || t.dash}</td> : <td>{categoryLabel(item.category, t)}</td>}
              <td>{item.category === "swap" ? t.dash : durationLabel(item.category, item.duration, t)}{item.category !== "swap" && item.duration === "partial" && item.startTime && item.endTime ? ` (${item.startTime}–${item.endTime})` : ""}</td>
              <td>{item.start}{item.end !== item.start ? ` ${t.dash} ${item.end}` : ""}</td>
              <td>{item.note || t.dash}</td>
              <td><span className={`chip ${status.cls}`}>{status.label}</span></td>
              <td>{item.status === "approved" && item.decidedBy ? fill(t.approvedBy, { name: item.decidedBy }) : item.status === "rejected" && item.decidedBy ? fill(t.rejectedBy, { name: item.decidedBy }) : t.dash}{item.status === "rejected" && item.decisionReason ? <div style={{ marginTop: 4, fontSize: 12, color: "var(--text2)" }}>{item.decisionReason}</div> : null}</td>
              <td style={{ textAlign: "right" }}>{isPlanner ? <>
                {item.status === "open" ? <><button type="button" className="icon-btn" disabled={Boolean(busyId)} onClick={() => void decide(item.id, "approved")}>✅</button> <button type="button" className="icon-btn danger" disabled={Boolean(busyId)} onClick={() => setRejecting({ id: item.id, reason: "" })}>✖️</button> </> : null}
                <button type="button" className="icon-btn danger" disabled={Boolean(busyId)} title={t.deleteAbsence} onClick={() => setDeleteId(item.id)}>🗑️</button>
              </> : t.dash}</td>
            </tr>;
          }) : <tr><td colSpan={8} style={{ textAlign: "center", color: "var(--text3)", padding: 20 }}>{t.empty}</td></tr>}
        </tbody>
      </table>
    </div>
    <div className="schedule-mobile-only schedule-request-list">
      {rows.length ? rows.map((item) => {
        const status = statusMeta(item.status, t);
        return <article key={item.id} className="hov-card schedule-request-card">
          <div className="schedule-request-heading">
            <div><strong>{item.employee}</strong><small>{swapBoard ? `${t.colSwapWith}: ${item.swapWith || t.dash}` : categoryLabel(item.category, t)}</small></div>
            <span className={`chip ${status.cls}`}>{status.label}</span>
          </div>
          <dl className="schedule-request-details">
            <div><dt>{t.colPeriod}</dt><dd>{item.start}{item.end !== item.start ? ` ${t.dash} ${item.end}` : ""}</dd></div>
            {item.category !== "swap" ? <div><dt>{t.colDuration}</dt><dd>{durationLabel(item.category, item.duration, t)}{item.duration === "partial" && item.startTime && item.endTime ? ` (${item.startTime}–${item.endTime})` : ""}</dd></div> : null}
            {item.note ? <div><dt>{t.colNote}</dt><dd>{item.note}</dd></div> : null}
            {item.decidedBy ? <div><dt>{t.colDecidedBy}</dt><dd>{item.status === "approved" ? fill(t.approvedBy, { name: item.decidedBy }) : fill(t.rejectedBy, { name: item.decidedBy })}</dd></div> : null}
            {item.status === "rejected" && item.decisionReason ? <div><dt>{t.rejectReason}</dt><dd>{item.decisionReason}</dd></div> : null}
          </dl>
          {isPlanner ? <div className="schedule-request-actions">
            {item.status === "open" ? <>
              <button type="button" className="btn btn-primary" disabled={Boolean(busyId)} onClick={() => void decide(item.id, "approved")}>✅ {t.statusApproved}</button>
              <button type="button" className="btn btn-ghost" disabled={Boolean(busyId)} onClick={() => setRejecting({ id: item.id, reason: "" })}>✕ {t.statusRejected}</button>
            </> : null}
            <button type="button" className="btn btn-ghost" style={{ color: "var(--red)" }} disabled={Boolean(busyId)} onClick={() => setDeleteId(item.id)}>{t.deleteAbsence}</button>
          </div> : null}
        </article>;
      }) : <div className="schedule-empty-card">{t.empty}</div>}
    </div>
    {rejecting ? <div className="no-print" style={{ position: "fixed", inset: 0, zIndex: 120, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,.45)", padding: 16 }} onMouseDown={(event) => { if (event.target === event.currentTarget && !busyId) setRejecting(null); }}>
      <div role="dialog" aria-modal="true" className="card" style={{ width: "100%", maxWidth: 420, margin: 0 }}>
        <div className="ch"><div className="ct">{t.rejectTitle}</div></div>
        <div className="cb" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <label className="field-lbl">{t.rejectReason}
            <textarea className="field-input" rows={3} maxLength={2000} placeholder={t.rejectReasonPlaceholder} value={rejecting.reason} disabled={Boolean(busyId)} onChange={(event) => setRejecting((current) => current ? { ...current, reason: event.target.value } : current)} />
          </label>
          <p style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>{t.rejectReasonOptional}</p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="btn btn-ghost" disabled={Boolean(busyId)} onClick={() => setRejecting(null)}>{t.cancel}</button>
            <button type="button" className="btn btn-primary" disabled={Boolean(busyId)} onClick={() => { if (rejecting) void decide(rejecting.id, "rejected", false, rejecting.reason.trim()); }}>{t.rejectConfirm}</button>
          </div>
        </div>
      </div>
    </div> : null}
    <ConfirmDialog open={Boolean(deleteId)} title={t.deleteAbsence} message={t.deleteAbsenceConfirm} confirmLabel={t.deleteAbsence} cancelLabel={t.cancel} pending={Boolean(busyId)} onConfirm={() => void removeAbsence()} onCancel={() => setDeleteId("")} />
    <ConfirmDialog open={Boolean(sickConflict)} title={t.sickOverwriteTitle} message={fill(t.sickOverwriteMessage, { dates: sickConflict?.dates.join(", ") ?? "" })} confirmLabel={t.sickOverwriteConfirm} cancelLabel={t.cancel} pending={Boolean(busyId)} onConfirm={() => { if (sickConflict) void decide(sickConflict.id, "approved", true); }} onCancel={() => setSickConflict(null)} />
  </Shell>;
}

function contractText(value: number | null | undefined) {
  return value == null ? "" : formatWorkHours(value);
}

export function ScheduleContractsPage() {
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const { isPlanner, ready, employees, departments, setEmployees } = useSchedule();
  const [deptFilter, setDeptFilter] = useState("all");
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Record<string, { days: string; hours: string }>>({});
  const visible = employees.filter((emp) => deptFilter === "all" || (deptFilter === "none" ? emp.departmentIds.length === 0 : emp.departmentIds.includes(deptFilter)));

  useEffect(() => {
    setDraft((current) => {
      const next = { ...current };
      const seen = new Set<string>();
      let changed = false;
      for (const emp of employees) {
        seen.add(emp.key);
        if (next[emp.key]) continue;
        next[emp.key] = { days: emp.contractDays == null ? "" : String(emp.contractDays), hours: contractText(emp.contractHours) };
        changed = true;
      }
      for (const key of Object.keys(next)) {
        if (seen.has(key)) continue;
        delete next[key];
        changed = true;
      }
      return changed ? next : current;
    });
  }, [employees]);

  function edit(key: string, field: "days" | "hours", value: string) {
    setDraft((current) => ({ ...current, [key]: { days: current[key]?.days ?? "", hours: current[key]?.hours ?? "", [field]: value } }));
  }

  async function save() {
    if (saving) return;
    const contracts = employees.flatMap((emp) => {
      const row = draft[emp.key] ?? { days: emp.contractDays == null ? "" : String(emp.contractDays), hours: contractText(emp.contractHours) };
      const days = parseContractDays(row.days);
      const hours = parseContractHours(row.hours);
      if (days === "invalid" || hours === "invalid") return [{ invalid: true as const }];
      return [{ userId: emp.key, days, hours }];
    });
    if (contracts.some((row) => "invalid" in row)) {
      toast({ message: t.contractInvalid, tone: "error" });
      return;
    }
    const payload = contracts.flatMap((row) => "userId" in row ? [row] : []);
    setSaving(true);
    try {
      const response = await fetch("/api/schedule/contracts", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contracts: payload }),
      });
      const body = await response.json().catch(() => null) as { contracts?: { userId: string; days: number | null; hours: number | null }[] } | null;
      if (!response.ok || !body?.contracts) {
        toast({ message: t.contractFailed, tone: "error" });
        return;
      }
      const saved = new Map(body.contracts.map((row) => [row.userId, row]));
      setEmployees((current) => current.map((emp) => {
        const row = saved.get(emp.key);
        return row ? { ...emp, contractDays: row.days, contractHours: row.hours } : emp;
      }));
      setDraft((current) => {
        const next = { ...current };
        for (const row of body.contracts ?? []) next[row.userId] = { days: row.days == null ? "" : String(row.days), hours: contractText(row.hours) };
        return next;
      });
      toast({ message: t.contractSaved, tone: "success" });
    } catch {
      toast({ message: t.contractFailed, tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  if (!ready) return <Shell title={t.contractTitle} tabs><BrandLoader label={t.loading} /></Shell>;
  if (!isPlanner) {
    router.replace("/schedule/own");
    return <Shell title={t.contractTitle} tabs />;
  }
  return <Shell title={t.contractTitle} tabs>
    <p style={{ fontSize: 13, color: "var(--text2)", margin: "0 0 14px" }}>{t.contractHint}</p>
    <div className="schedule-list-toolbar" style={{ display: "flex", gap: 10, marginBottom: 14, alignItems: "center", flexWrap: "wrap" }}>
      <select className="field-select" style={{ marginBottom: 0, width: "auto", minWidth: 180 }} value={deptFilter} onChange={(event) => setDeptFilter(event.target.value)}>
        <option value="all">{t.allDepartments}</option>
        {departments.map((dept) => <option key={dept.id} value={dept.id}>{dept.name}</option>)}
        {employees.some((emp) => emp.departmentIds.length === 0) ? <option value="none">{t.noDepartment}</option> : null}
      </select>
      <button type="button" className="btn btn-primary" style={{ marginLeft: "auto" }} disabled={saving || !employees.length} onClick={() => void save()}>{t.contractSave}</button>
    </div>
    <div className="card schedule-desktop-only">
      <table className="bud-table" style={{ width: "100%" }}>
        <thead><tr><th>{t.colEmployee}</th><th>{t.colDepartment}</th><th>{t.contractDays}</th><th>{t.contractHours}</th></tr></thead>
        <tbody>
          {visible.length ? visible.map((emp) => <tr key={emp.key}>
            <td>{emp.name}</td>
            <td>{emp.departmentName || t.noDepartment}</td>
            <td><input className="field-input" inputMode="numeric" aria-label={`${emp.name} ${t.contractDays}`} style={{ width: 88, marginBottom: 0 }} value={draft[emp.key]?.days ?? ""} onChange={(event) => edit(emp.key, "days", event.target.value)} /></td>
            <td><input className="field-input" inputMode="decimal" aria-label={`${emp.name} ${t.contractHours}`} style={{ width: 88, marginBottom: 0 }} value={draft[emp.key]?.hours ?? ""} onChange={(event) => edit(emp.key, "hours", event.target.value)} /></td>
          </tr>) : <tr><td colSpan={4} style={{ textAlign: "center", color: "var(--text3)", padding: 20 }}>{t.emptyEmployees}</td></tr>}
        </tbody>
      </table>
    </div>
    <div className="schedule-mobile-only schedule-request-list">
      {visible.length ? visible.map((emp) => <article key={emp.key} className="hov-card schedule-request-card">
        <div className="schedule-request-heading"><div><strong>{emp.name}</strong><small>{emp.departmentName || t.noDepartment}</small></div></div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 12 }}>
          <label className="field-lbl">{t.contractDays}<input className="field-input" inputMode="numeric" value={draft[emp.key]?.days ?? ""} onChange={(event) => edit(emp.key, "days", event.target.value)} /></label>
          <label className="field-lbl">{t.contractHours}<input className="field-input" inputMode="decimal" value={draft[emp.key]?.hours ?? ""} onChange={(event) => edit(emp.key, "hours", event.target.value)} /></label>
        </div>
      </article>) : <div className="schedule-empty-card">{t.emptyEmployees}</div>}
    </div>
  </Shell>;
}

export function ScheduleStatsPage() {
  const t = useT();
  const router = useRouter();
  const { isPlanner, ready, departments, employees } = useSchedule();
  const scheduledHours = weekWorkHours(employees);
  const overtime = contractOvertime(employees);
  const avgHours = employees.length ? scheduledHours / employees.length : 0;
  const absenceDays = employees.reduce((total, emp) => total + emp.shifts.filter((shift) => shift.kind === "off" || shift.kind === "vac").length, 0);
  const homeHours = hoursForHomeDepartment(employees);
  const deptHours = departments.map((dept) => ({
    id: dept.id,
    name: dept.name,
    hours: homeHours.get(dept.id) ?? 0,
  }));
  const maxDeptHours = Math.max(...deptHours.map((dept) => dept.hours), 0);
  if (!ready) return <Shell title={t.pageTitle} tabs><BrandLoader label={t.loading} /></Shell>;
  if (!isPlanner) {
    router.replace("/schedule/own");
    return <Shell title={t.pageTitle} tabs />;
  }
  return <Shell title={t.pageTitle} tabs>
    <div className="kpi-row schedule-stats-kpis" style={{ marginBottom: 18 }}>
      <div className="kpi"><div className="kpi-lbl">{t.kpiTotalHours}</div><div className="kpi-val">{formatWorkHours(scheduledHours)}<span>{t.hoursUnit}</span></div></div>
      <div className="kpi"><div className="kpi-lbl">{t.kpiAvgHours}</div><div className="kpi-val">{formatWorkHours(avgHours)}<span>{t.hoursUnit}</span></div></div>
      <div className="kpi"><div className="kpi-lbl">{t.kpiOvertime}</div><div className="kpi-val">{overtime == null ? t.dash : formatWorkHours(overtime)}<span>{overtime == null ? "" : t.hoursUnit}</span></div><div className="kpi-sub">{overtime == null ? t.overtimeNone : t.overtimeVsContract}</div></div>
      <div className="kpi"><div className="kpi-lbl">{t.kpiAbsenceDays}</div><div className="kpi-val">{absenceDays}<span>{t.daysUnit}</span></div></div>
    </div>
    <div className="card">
      <div className="ch"><div className="ct">{t.hoursByDept}</div></div>
      <div className="cb">
        {deptHours.length ? deptHours.map((dept, index) => <div key={dept.id} style={{ marginBottom: index === deptHours.length - 1 ? 0 : 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}><span>{dept.name}</span><span>{formatWorkHours(dept.hours)}{t.hoursUnit}</span></div>
          <div className="progress-bar"><div className="progress-fill bar-a" style={{ width: `${maxDeptHours ? Math.round((dept.hours / maxDeptHours) * 100) : 0}%` }} /></div>
        </div>) : <p style={{ fontSize: 13, color: "var(--text3)" }}>{t.empty}</p>}
      </div>
    </div>
  </Shell>;
}

const REPEAT_WEEKS = [2, 3, 4, 5, 6, 7, 8] as const;

export function ScheduleShiftPage({ employee, day }: { employee: string; day: number }) {
  const t = useT();
  const { locale } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const { ready, shiftsReady, isPlanner, employees, templates, saveShift, deleteShift, weekDates, weekStartIso, sevenDay, aiPlan, updateAiProposal, rejectAiProposal, acceptAiProposals } = useSchedule();
  const emp = employees.find((item) => item.key === employee);
  const dayDate = weekDates[day] || "";
  const proposal = aiPlan && aiPlan.weekStart === weekStartIso ? aiPlan.proposals.find((row) => row.userId === employee && row.date === dayDate) : undefined;
  const aiOpen = Boolean(proposal && (!emp?.shifts[day] || emp.shifts[day].kind === "empty"));
  const dayLabel = weekDates[day] ? formatDayHeader(weekDates[day], locale) : t.days[day] ?? t.days[0];
  const [form, setForm] = useState({
    template: "", start: "09:00", end: "17:00", pause: "", note: "", repeat: "none",
    leaveCategory: "paid" as LeaveCategory, leaveDuration: "full" as LeaveDuration,
    split: false, splitStart: "", splitEnd: "", splitPause: "",
  });
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [conflictDates, setConflictDates] = useState<string[]>([]);
  const isOff = form.template === "off";
  const isVac = form.template === "vac";
  const isLeave = isOff || isVac;
  const partialLeave = isLeave && form.leaveDuration === "partial";
  const hideWorkTimes = isLeave && !partialLeave;
  const repeatLabels: Record<(typeof REPEAT_WEEKS)[number], string> = {
    2: t.repeat2, 3: t.repeat3, 4: t.repeat4, 5: t.repeat5, 6: t.repeat6, 7: t.repeat7, 8: t.repeat8,
  };

  useEffect(() => {
    if (!ready || !shiftsReady || !emp) return;
    const cell = emp.shifts[day];
    if (!cell || cell.kind === "empty") {
      if (!proposal) return;
      setForm({
        template: proposal.templateId,
        start: proposal.start || "08:00",
        end: proposal.end || "16:00",
        pause: String(proposal.breakMins ?? 30),
        note: "",
        repeat: "none",
        leaveCategory: "paid",
        leaveDuration: "full",
        split: false,
        splitStart: "",
        splitEnd: "",
        splitPause: "",
      });
      return;
    }
    const off = cell.kind === "off";
    const vac = cell.kind === "vac";
    const partial = (off || vac) && cell.leaveDuration === "partial";
    setForm({
      template: off ? "off" : vac ? "vac" : cell.templateId,
      start: (off || vac) && !partial ? "" : cell.start || "09:00",
      end: (off || vac) && !partial ? "" : cell.end || "17:00",
      pause: off || vac ? "" : String(cell.breakMins),
      note: cell.note,
      repeat: "none",
      leaveCategory: cell.leaveCategory || "paid",
      leaveDuration: cell.leaveDuration || "full",
      split: Boolean(cell.splitStart && cell.splitEnd),
      splitStart: cell.splitStart || "",
      splitEnd: cell.splitEnd || "",
      splitPause: cell.splitStart && cell.splitEnd ? String(cell.splitBreakMins || 0) : "",
    });
  }, [day, emp, proposal, ready, shiftsReady]);

  function applyTemplate(value: string) {
    setForm((current) => {
      if (value === "off" || value === "vac") {
        return { ...current, template: value, start: "", end: "", pause: "", note: "", leaveCategory: "paid", leaveDuration: "full", split: false, splitStart: "", splitEnd: "", splitPause: "" };
      }
      if (value === "") {
        return { ...current, template: value, start: current.start || "09:00", end: current.end || "17:00" };
      }
      const template = templates.find((item) => item.id === value);
      if (!template) return { ...current, template: value };
      return {
        ...current,
        template: value,
        start: template.start,
        end: template.end,
        pause: String(template.breakMins),
        note: template.note,
        split: false,
        splitStart: "",
        splitEnd: "",
        splitPause: "",
      };
    });
  }

  async function save(confirmOverwrite = false) {
    if (!emp || busy) return;
    const needsTimes = !hideWorkTimes;
    if (needsTimes && (!form.start || !form.end)) {
      toast({ message: t.needShiftTimes, tone: "error" });
      return;
    }
    if (!isLeave && form.split && (!form.splitStart || !form.splitEnd)) {
      toast({ message: t.needShiftTimes, tone: "error" });
      return;
    }
    setBusy(true);
    try {
      const saved = await saveShift({
        empKey: emp.key,
        day,
        start: form.start,
        end: form.end,
        breakMins: form.pause,
        splitStart: !isLeave && form.split ? form.splitStart : "",
        splitEnd: !isLeave && form.split ? form.splitEnd : "",
        splitBreakMins: !isLeave && form.split ? form.splitPause : "",
        note: form.note,
        template: form.template,
        repeat: form.repeat,
        leaveCategory: form.leaveCategory,
        leaveDuration: form.leaveDuration,
        confirmOverwrite,
      });
      if (Array.isArray(saved)) {
        setConflictDates(saved);
        return;
      }
      if (!saved) {
        toast({ message: t.saveShiftFailed, tone: "error" });
        return;
      }
      toast({
        message: form.repeat === "none" ? t.saved : form.repeat === "thisWeek" ? t.savedRepeatThisWeek : fill(t.savedRepeatWeeks, { n: form.repeat }),
        tone: "success",
      });
      router.push("/schedule");
    } catch (error) {
      toast({ message: error instanceof Error && error.message ? error.message : t.saveShiftFailed, tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!emp || busy) return;
    setBusy(true);
    try {
      const ok = await deleteShift(emp.key, day);
      if (!ok) {
        toast({ message: t.saveShiftFailed, tone: "error" });
        return;
      }
      toast({ message: t.shiftDeleted, tone: "success" });
      router.push("/schedule");
    } finally {
      setConfirmDelete(false);
      setBusy(false);
    }
  }

  function suggestionTimes() {
    return {
      start: form.start,
      end: form.end,
      breakMins: breakMinutesForSave(form.pause, true) ?? 30,
      templateId: templates.some((item) => item.id === form.template) ? form.template : "",
    };
  }

  async function keepSuggestion() {
    if (!emp || !proposal || !dayDate || busy) return;
    if (isLeave) {
      rejectAiProposal(emp.key, dayDate);
      await save();
      return;
    }
    if (!form.start || !form.end) {
      toast({ message: t.needShiftTimes, tone: "error" });
      return;
    }
    updateAiProposal(emp.key, dayDate, suggestionTimes());
    toast({ message: t.suggestionUpdated, tone: "success" });
    router.push("/schedule");
  }

  async function acceptOne() {
    if (!emp || !proposal || !dayDate || busy) return;
    if (isLeave) {
      rejectAiProposal(emp.key, dayDate);
      await save();
      return;
    }
    if (!form.start || !form.end) {
      toast({ message: t.needShiftTimes, tone: "error" });
      return;
    }
    setBusy(true);
    try {
      const saved = await acceptAiProposals([{ ...proposal, ...suggestionTimes() }]);
      if (saved == null) {
        toast({ message: t.acceptFailed, tone: "error" });
        return;
      }
      toast({ message: fill(t.acceptedDrafts, { n: String(saved) }), tone: "success" });
      router.push("/schedule");
    } finally {
      setBusy(false);
    }
  }

  function rejectOne() {
    if (!emp || !dayDate || busy) return;
    rejectAiProposal(emp.key, dayDate);
    toast({ message: t.suggestionRejected, tone: "info" });
    router.push("/schedule");
  }

  const warnings = isLeave ? [] : shiftWarnings({
    start: form.start,
    end: form.end,
    splitStart: form.split ? form.splitStart : "",
    splitEnd: form.split ? form.splitEnd : "",
  });
  const streaks = sevenDay.filter((row) => row.userId === emp?.key);
  const language = locale === "de" || locale === "it" ? locale : "en";
  const countedBreak = breakMinutesForSave(form.pause, !isLeave) ?? 0;
  const countedSplitBreak = form.split ? (breakMinutesForSave(form.splitPause, true) ?? 0) : 0;
  const countedHours = !isLeave ? formatWorkHours(shiftWorkHours({ kind: "work", start: form.start, end: form.end, breakMins: countedBreak, splitStart: form.split ? form.splitStart : "", splitEnd: form.split ? form.splitEnd : "", splitBreakMins: countedSplitBreak })) : "";

  if (!ready || !shiftsReady) return <Shell title={t.shiftTitle}><BrandLoader label={t.loading} /></Shell>;
  if (!isPlanner) {
    router.replace("/schedule/own");
    return <Shell title={t.shiftTitle}><BrandLoader label={t.loading} /></Shell>;
  }
  if (!emp) return <Shell title={t.shiftTitle}><Link href="/schedule" className="back-link">{t.back}</Link><p style={{ fontSize: 13, color: "var(--text3)" }}>{t.emptyEmployees}</p></Shell>;

  return <Shell title={t.shiftTitle}>
    {busy ? <BrandLoader label={t.translating} overlay /> : null}
    <Link href="/schedule" className="back-link">{t.back}</Link>
    <section className="card schedule-form-card" style={{ maxWidth: 460 }}>
      <div className="ch"><div className="ct">{emp.name} · {dayLabel}</div></div>
      <div className="cb" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {emp.shifts[day]?.updatedBy ? <p style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>{fill(t.lastUpdatedBy, { name: emp.shifts[day].updatedBy })}</p> : null}
        <div><label className="field-lbl">{t.presetShift}</label>
          <select className="field-select" value={form.template} onChange={(event) => applyTemplate(event.target.value)}>
            <option value="">{t.manual}</option>
            {templates.map((item) => <option key={item.id} value={item.id}>{templateLabel(item.name, t)} ({item.start}–{item.end})</option>)}
            <option value="off">{t.off}</option>
            <option value="vac">{t.vacation}</option>
          </select>
        </div>
        {isLeave ? <>
          {isOff ? <div><label className="field-lbl">{t.leaveCategory}</label>
            <select className="field-select" value={form.leaveCategory} onChange={(event) => setForm((current) => ({ ...current, leaveCategory: event.target.value as LeaveCategory }))}>
              <option value="paid">{t.leavePaid}</option>
              <option value="unpaid">{t.leaveUnpaid}</option>
              <option value="paidSick">{t.leavePaidSick}</option>
            </select>
          </div> : null}
          <div><label className="field-lbl">{t.leaveDuration}</label>
            <select className="field-select" value={form.leaveDuration} onChange={(event) => {
              const leaveDuration = event.target.value as LeaveDuration;
              setForm((current) => ({
                ...current,
                leaveDuration,
                start: leaveDuration === "partial" ? (current.start || "09:00") : "",
                end: leaveDuration === "partial" ? (current.end || "17:00") : "",
              }));
            }}>
              <option value="full">{t.durationFull}</option>
              <option value="partial">{t.durationPartial}</option>
            </select>
          </div>
        </> : null}
        {hideWorkTimes ? null : <>
          <div className="field-row">
            <div><label className="field-lbl">{partialLeave ? t.workTimes : t.start}</label><input className="field-input" type="time" value={form.start} onChange={(event) => setForm((current) => ({ ...current, start: event.target.value }))} /></div>
            <div><label className="field-lbl">{t.end}</label><input className="field-input" type="time" value={form.end} onChange={(event) => setForm((current) => ({ ...current, end: event.target.value }))} /></div>
          </div>
          {isLeave ? null : <>
            <div>
              <label className="field-lbl">{t.breakMins}</label>
              <input className="field-input" type="number" placeholder="30" value={form.pause} onChange={(event) => setForm((current) => ({ ...current, pause: event.target.value }))} />
              <p style={{ fontSize: 12, color: "var(--text3)", margin: "4px 0 0" }}>{t.breakDefaultHint}</p>
            </div>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
              <input type="checkbox" checked={form.split} onChange={(event) => setForm((current) => ({ ...current, split: event.target.checked }))} />
              {t.splitShift}
            </label>
            {form.split ? <div className="field-row">
              <div><label className="field-lbl">{t.splitStart}</label><input className="field-input" type="time" value={form.splitStart} onChange={(event) => setForm((current) => ({ ...current, splitStart: event.target.value }))} /></div>
              <div><label className="field-lbl">{t.end}</label><input className="field-input" type="time" value={form.splitEnd} onChange={(event) => setForm((current) => ({ ...current, splitEnd: event.target.value }))} /></div>
              <div><label className="field-lbl">{t.breakMins}</label><input className="field-input" type="number" placeholder="30" value={form.splitPause} onChange={(event) => setForm((current) => ({ ...current, splitPause: event.target.value }))} /></div>
            </div> : null}
          </>}
        </>}
        <div><label className="field-lbl">{isLeave ? t.comment : t.note}</label><input className="field-input" placeholder={t.optional} value={form.note} onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))} /></div>
        <p style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>{t.autoTranslate}</p>
        {aiOpen ? <p style={{ fontSize: 12, color: "var(--amber)", margin: 0 }}>{t.aiDraftHint}</p> : <div><label className="field-lbl">{t.repeat}</label>
          <select className="field-select" value={form.repeat} onChange={(event) => setForm((current) => ({ ...current, repeat: event.target.value }))}>
            <option value="none">{t.repeatNone}</option>
            <option value="thisWeek">{t.repeatThisWeek}</option>
            {REPEAT_WEEKS.map((weeks) => <option key={weeks} value={String(weeks)}>{repeatLabels[weeks]}</option>)}
          </select>
        </div>}
        {warnings.length || streaks.length ? <div style={{ padding: "10px 12px", background: "var(--amber-bg)", border: "1px solid #FDE68A", borderRadius: 8, fontSize: 13, color: "var(--amber)" }}>
          {streaks.map((warning) => <p key={`${warning.from}-${warning.to}`} style={{ margin: "0 0 4px" }}>{fill(t.sevenDayWarning, { name: emp.name, days: String(warning.days), from: formatDayHeader(warning.from, language), to: formatDayHeader(warning.to, language) })}</p>)}
          {warnings.map((warning) => <p key={warning.code} style={{ margin: "0 0 4px" }}>{warning.code === "long" ? fill(t.longShiftWarning, { hours: String(warning.hours ?? "") }) : warning.code === "splitLong" ? fill(t.splitLongWarning, { hours: String(warning.hours ?? "") }) : t.splitOverlapWarning}</p>)}
        </div> : null}
        {!isLeave && form.start && form.end ? <p style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>{fill(t.countedHours, { hours: countedHours })}</p> : null}
        <div className="schedule-form-actions" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {aiOpen ? <>
            <button type="button" className="btn btn-primary" style={{ flex: 1 }} disabled={busy} onClick={() => void keepSuggestion()}>{t.updateSuggestion}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void acceptOne()}>{t.acceptShift}</button>
            <button type="button" className="btn btn-ghost" style={{ color: "var(--red)" }} disabled={busy} onClick={rejectOne}>{t.rejectShift}</button>
          </> : <>
            <button type="button" className="btn btn-primary" style={{ flex: 1 }} disabled={busy} onClick={() => void save()}>{t.save}</button>
            {emp.shifts[day] && emp.shifts[day].kind !== "empty" ? <button type="button" className="btn btn-ghost" style={{ color: "var(--red)" }} disabled={busy} onClick={() => setConfirmDelete(true)}>{t.deleteShift}</button> : null}
          </>}
          <Link href="/schedule" className="btn btn-ghost">{t.cancel}</Link>
        </div>
        <ConfirmDialog open={confirmDelete} title={t.deleteShift} message={t.deleteShiftConfirm} confirmLabel={t.deleteShift} cancelLabel={t.cancel} pending={busy} onConfirm={() => void remove()} onCancel={() => setConfirmDelete(false)} />
        <ConfirmDialog open={conflictDates.length > 0} title={t.sickOverwriteTitle} message={fill(t.sickOverwriteMessage, { dates: conflictDates.join(", ") })} confirmLabel={t.sickOverwriteConfirm} cancelLabel={t.cancel} pending={busy} onConfirm={() => void save(true)} onCancel={() => setConflictDates([])} />
      </div>
    </section>
  </Shell>;
}

export function ScheduleTemplatesPage() {
  const t = useT();
  const router = useRouter();
  const { ready, isPlanner, templates, deleteTemplate } = useSchedule();

  if (!ready) return <Shell title={t.templatesTitle}><BrandLoader label={t.loading} /></Shell>;
  if (!isPlanner) {
    router.replace("/schedule/own");
    return <Shell title={t.templatesTitle}><BrandLoader label={t.loading} /></Shell>;
  }

  return <Shell title={t.templatesTitle}>
    <div className="schedule-templates">
    <Link href="/schedule" className="back-link">{t.back}</Link>
    <div className="schedule-template-add" style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}><Link href="/schedule/templates/new" className="btn btn-primary">{t.addTemplate}</Link></div>
    {templates.length ? templates.map((item) => <div key={item.id} className="doc-row">
      <div className="doc-ic">🕐</div>
      <Link href={`/schedule/templates/${item.id}`} style={{ flex: 1, minWidth: 0, textDecoration: "none", color: "inherit" }}>
        <div className="doc-name">{templateLabel(item.name, t)}</div>
        <div style={{ fontSize: 11, color: "var(--text3)" }}>
          {item.start} – {item.end}{item.breakMins ? ` · ${item.breakMins} min` : ""}{item.note ? ` · ${item.note}` : ""}
        </div>
      </Link>
      <Link href={`/schedule/templates/${item.id}`} className="icon-btn">✏️</Link>
      <button type="button" className="icon-btn danger" onClick={() => void deleteTemplate(item.id)}>🗑️</button>
    </div>) : <div style={{ fontSize: 12.5, color: "var(--text3)" }}>{t.noTemplates}</div>}
    </div>
  </Shell>;
}

export function ScheduleTemplateFormPage({ id }: { id?: string }) {
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const { ready, isPlanner, templates, saveTemplate } = useSchedule();
  const existing = id ? templates.find((item) => item.id === id) : undefined;
  const [form, setForm] = useState({ name: "", start: "07:00", end: "15:00", pause: "", note: "" });
  const [loaded, setLoaded] = useState(!id);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id || !ready) return;
    if (!existing) {
      setLoaded(true);
      return;
    }
    setForm({
      name: existing.name,
      start: existing.start,
      end: existing.end,
      pause: existing.breakMins ? String(existing.breakMins) : "",
      note: existing.note,
    });
    setLoaded(true);
  }, [existing, id, ready]);

  async function save() {
    if (!form.name.trim()) {
      toast({ message: t.needTemplateName, tone: "error" });
      return;
    }
    if (!form.start || !form.end) {
      toast({ message: t.needShiftTimes, tone: "error" });
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const saved = await saveTemplate(id, { name: form.name, start: form.start, end: form.end, breakMins: form.pause, note: form.note });
      if (!saved) {
        toast({ message: t.saveFailed, tone: "error" });
        return;
      }
      toast({ message: t.templateSaved, tone: "success" });
      router.push("/schedule/templates");
    } finally {
      setBusy(false);
    }
  }

  if (!ready || !loaded) return <Shell title={id ? t.editTemplate : t.newTemplate}><BrandLoader label={t.loading} /></Shell>;
  if (!isPlanner) {
    router.replace("/schedule/own");
    return <Shell title={t.templatesTitle}><BrandLoader label={t.loading} /></Shell>;
  }
  if (id && !existing) {
    return <Shell title={t.editTemplate}><Link href="/schedule/templates" className="back-link">{t.back}</Link><p style={{ fontSize: 13, color: "var(--text3)" }}>{t.noTemplates}</p></Shell>;
  }

  return <Shell title={id ? t.editTemplate : t.newTemplate}>
    {busy ? <BrandLoader label={t.translating} overlay /> : null}
    <Link href="/schedule/templates" className="back-link">{t.back}</Link>
    <section className="card schedule-form-card" style={{ maxWidth: 460 }}>
      <div className="ch"><div className="ct">{id ? t.editTemplate : t.newTemplate}</div></div>
      <div className="cb" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div><label className="field-lbl">{t.templateName}</label><input className="field-input" value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} /></div>
        <div className="field-row">
          <div><label className="field-lbl">{t.start}</label><input className="field-input" type="time" step="60" value={form.start} onChange={(event) => setForm((current) => ({ ...current, start: event.target.value }))} /></div>
          <div><label className="field-lbl">{t.end}</label><input className="field-input" type="time" step="60" value={form.end} onChange={(event) => setForm((current) => ({ ...current, end: event.target.value }))} /></div>
        </div>
        <div><label className="field-lbl">{t.breakMins}</label><input className="field-input" type="number" placeholder="30" value={form.pause} onChange={(event) => setForm((current) => ({ ...current, pause: event.target.value }))} /></div>
        <div><label className="field-lbl">{t.note}</label><input className="field-input" placeholder={t.optional} value={form.note} onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))} /></div>
        <p style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>{t.autoTranslate}</p>
        <div className="schedule-form-actions" style={{ display: "flex", gap: 10 }}>
          <button type="button" className="btn btn-primary" style={{ flex: 1 }} disabled={busy} onClick={() => void save()}>{t.save}</button>
          <Link href="/schedule/templates" className="btn btn-ghost">{t.cancel}</Link>
        </div>
      </div>
    </section>
  </Shell>;
}

export function ScheduleRequestPage({ employee, requestType }: { employee?: string; requestType?: string }) {
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const { ready, employees, isPlanner, currentUserId, fullName, saveAbsence } = useSchedule();
  const lockedSwap = requestType === "swap";
  const lockedLeave = requestType === "leave";
  const [busy, setBusy] = useState(false);
  const [conflictDates, setConflictDates] = useState<string[]>([]);
  const [form, setForm] = useState({
    empKey: employee || "",
    category: (lockedSwap ? "swap" : "paid") as LeaveCategory,
    duration: "full" as LeaveDuration,
    start: "",
    end: "",
    startTime: "09:00",
    endTime: "17:00",
    note: "",
    swapWithKey: "",
  });

  useEffect(() => {
    setForm((current) => {
      if (!isPlanner) {
        const next = currentUserId || "";
        if (current.empKey === next) return current;
        return { ...current, empKey: next, swapWithKey: current.swapWithKey === next ? "" : current.swapWithKey };
      }
      if (current.empKey && employees.some((item) => item.key === current.empKey)) return current;
      const next = employee && employees.some((item) => item.key === employee)
        ? employee
        : currentUserId && employees.some((item) => item.key === currentUserId)
          ? currentUserId
          : employees[0]?.key ?? "";
      return current.empKey === next ? current : { ...current, empKey: next };
    });
  }, [currentUserId, employee, employees, isPlanner]);

  async function save(event?: FormEvent, confirmOverwrite = false) {
    event?.preventDefault();
    if (!form.start) {
      toast({ message: t.needStart, tone: "error" });
      return;
    }
    const isSwap = form.category === "swap";
    if (isSwap && (!form.swapWithKey || form.swapWithKey === form.empKey)) {
      toast({ message: t.needSwapPartner, tone: "error" });
      return;
    }
    if (!isSwap && form.duration === "partial" && (!form.startTime || !form.endTime)) {
      toast({ message: t.needShiftTimes, tone: "error" });
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const ok = await saveAbsence({
        userId: form.empKey,
        start: form.start,
        end: form.end || form.start,
        category: form.category,
        duration: isSwap ? "full" : form.duration,
        startTime: form.startTime,
        endTime: form.endTime,
        note: form.note,
        applyDirect: isPlanner,
        swapWithUserId: isSwap ? form.swapWithKey : undefined,
        confirmOverwrite,
      });
      if (Array.isArray(ok)) {
        setConflictDates(ok);
        return;
      }
      if (!ok) {
        toast({ message: t.requestFailed, tone: "error" });
        return;
      }
      toast({ message: isPlanner ? (isSwap ? t.swapRecorded : t.absenceRecorded) : (isSwap ? t.requestSwapSent : t.requestSent), tone: "success" });
      router.push(isPlanner && isSwap ? "/schedule/swaps" : "/schedule/absences");
    } finally {
      setBusy(false);
    }
  }

  const title = lockedSwap
    ? (isPlanner ? t.recordSwapTitle : t.requestSwapTitle)
    : lockedLeave
      ? t.requestLeaveTitle
      : isPlanner ? t.requestLeaveTitle : t.requestTitle;
  if (!ready) return <Shell title={title}><BrandLoader label={t.loading} /></Shell>;

  return <Shell title={title}>
    {busy ? <BrandLoader label={t.translating} overlay /> : null}
    <Link href={isPlanner && lockedSwap ? "/schedule/swaps" : "/schedule/absences"} className="back-link">{t.back}</Link>
    <form className="card schedule-form-card" style={{ maxWidth: 460 }} onSubmit={(event) => void save(event)}>
      <div className="ch"><div className="ct">{title}</div></div>
      <div className="cb" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div><label className="field-lbl">{t.employee}</label>
          {isPlanner ? <select className="field-select" value={form.empKey} onChange={(event) => setForm((current) => ({
            ...current,
            empKey: event.target.value,
            swapWithKey: current.swapWithKey === event.target.value ? "" : current.swapWithKey,
          }))}>
            {employees.map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}
          </select> : <div className="field-input">{employees.find((item) => item.key === currentUserId)?.name || fullName}</div>}
        </div>
        {lockedSwap ? null : <div><label className="field-lbl">{t.requestKind}</label>
          <select className="field-select" value={form.category === "vacation" ? "vacation" : "off"} onChange={(event) => setForm((current) => ({
            ...current,
            category: event.target.value === "vacation" ? "vacation" : current.category === "vacation" || current.category === "swap" ? "paid" : current.category,
          }))}>
            <option value="off">{t.requestKindOff}</option>
            <option value="vacation">{t.requestKindVacation}</option>
          </select>
        </div>}
        {lockedSwap ? <div><label className="field-lbl">{t.leaveCategory}</label>
          <select className="field-select" disabled value="swap"><option value="swap">{t.leaveSwap}</option></select>
        </div> : form.category !== "vacation" ? <div><label className="field-lbl">{t.leaveCategory}</label>
          <select className="field-select" value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value as LeaveCategory }))}>
            <option value="paid">{t.leavePaid}</option>
            <option value="unpaid">{t.leaveUnpaid}</option>
            <option value="paidSick">{t.leavePaidSick}</option>
          </select>
        </div> : null}
        {form.category === "swap" ? <div><label className="field-lbl">{t.swapWith}</label>
          <select className="field-select" value={form.swapWithKey} onChange={(event) => setForm((current) => ({ ...current, swapWithKey: event.target.value }))}>
            <option value="">{t.swapWithPlaceholder}</option>
            {employees.filter((item) => item.key !== form.empKey).map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}
          </select>
          <p style={{ fontSize: 12, color: "var(--text3)", margin: "6px 0 0" }}>{t.swapWithHint}</p>
        </div> : null}
        {form.category !== "swap" ? <div><label className="field-lbl">{t.leaveDuration}</label>
          <select className="field-select" value={form.duration} onChange={(event) => setForm((current) => ({ ...current, duration: event.target.value as LeaveDuration }))}>
            <option value="full">{t.durationFull}</option>
            <option value="partial">{t.durationPartial}</option>
          </select>
        </div> : null}
        <div className="field-row">
          <div><label className="field-lbl">{t.from}</label><input className="field-input" type="date" value={form.start} onChange={(event) => setForm((current) => ({ ...current, start: event.target.value }))} /></div>
          <div><label className="field-lbl">{t.to}</label><input className="field-input" type="date" value={form.end} onChange={(event) => setForm((current) => ({ ...current, end: event.target.value }))} /></div>
        </div>
        {form.category !== "swap" && form.duration === "partial" ? <div className="field-row">
          <div><label className="field-lbl">{t.workTimes}</label><input className="field-input" type="time" value={form.startTime} onChange={(event) => setForm((current) => ({ ...current, startTime: event.target.value }))} /></div>
          <div><label className="field-lbl">{t.end}</label><input className="field-input" type="time" value={form.endTime} onChange={(event) => setForm((current) => ({ ...current, endTime: event.target.value }))} /></div>
        </div> : null}
        <div><label className="field-lbl">{t.comment}</label><input className="field-input" placeholder={t.optional} value={form.note} onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))} /></div>
        <p style={{ fontSize: 12, color: "var(--text3)", margin: 0 }}>{t.autoTranslate}</p>
        <button type="submit" className="btn btn-primary" disabled={busy}>{lockedSwap && !isPlanner ? t.sendRequest : t.save}</button>
        <ConfirmDialog open={conflictDates.length > 0} title={t.sickOverwriteTitle} message={fill(t.sickOverwriteMessage, { dates: conflictDates.join(", ") })} confirmLabel={t.sickOverwriteConfirm} cancelLabel={t.cancel} pending={busy} onConfirm={() => void save(undefined, true)} onCancel={() => setConflictDates([])} />
      </div>
    </form>
  </Shell>;
}
