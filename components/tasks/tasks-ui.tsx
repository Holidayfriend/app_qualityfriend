"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { AppShell } from "../dashboard/app-shell";
import { useI18n } from "../i18n/i18n-provider";
import { BrandLoader } from "../ui/brand-loader";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { AttachmentField, AttachmentGallery, AttachmentIndicator, type AttachmentItem } from "../ui/attachment-field";
import { useToast } from "../ui/toast-provider";
import { useAiRecommendation } from "../ai/use-ai-recommendation";
import { getTasksMessages, type TasksMessages } from "../../lib/i18n/tasks-messages";
import { RichTextEditor, richTextHtml, sanitizeJobHtml, type RichTextEditorHandle } from "../recruiting/rich-text-editor";
import { dueWithTime, moveIndex } from "../../lib/checklists/due-time";
import { emptyChecklistItemDraft, formatTargetRange, hasChecklistValue, parseChecklistNumber, valueOutOfRange, type ChecklistItemDraft } from "../../lib/checklists/item-value";
import { hotelLocalIso, readHotelTimeZone } from "../../lib/hotel/clock";
import { useTasks, type PublicChecklist, type PublicChecklistItem, type PublicTask } from "./tasks-provider";
import { isOffline, offlineSaveMessage } from "../../lib/pwa/offline";

type T = TasksMessages;
const WEEKDAYS = ["mo", "tu", "we", "th", "fr", "sa", "su"] as const;

function useT() {
  const { locale } = useI18n();
  return getTasksMessages(locale);
}

function deptName(id: string, departments: { id: string; name: string }[]) {
  return departments.find((item) => item.id === id)?.name ?? id;
}

function fill(template: string, vars: Record<string, string>) {
  return Object.entries(vars).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, value), template);
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return <AppShell activeItem="tasks" pageTitle={title}><main className="qf-dashboard pb-24 lg:pb-[24px]">{children}</main></AppShell>;
}

function todayIso() {
  return hotelLocalIso(readHotelTimeZone());
}

function plusDays(iso: string, days: number) {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, (month || 1) - 1, (day || 1) + days));
  return date.toISOString().slice(0, 10);
}

function prio(task: PublicTask, t: T) {
  if (task.status === "done") return { chip: "chip-g", label: t.done };
  if (!task.dueIso) return { chip: "chip-n", label: t.low };
  if (task.dueIso < todayIso()) return { chip: "chip-r", label: t.urgent };
  if (task.dueIso === todayIso()) return { chip: "chip-r", label: t.high };
  if (task.dueIso <= plusDays(todayIso(), 7)) return { chip: "chip-a", label: t.medium };
  return { chip: "chip-n", label: t.low };
}

function weekdayLabel(key: string, t: T) {
  return { mo: t.wdMo, tu: t.wdTu, we: t.wdWe, th: t.wdTh, fr: t.wdFr, sa: t.wdSa, su: t.wdSu }[key] ?? key;
}

function recurrenceLabel(item: PublicChecklist, t: T) {
  if (item.dueType === "once") return t.repeatOnce;
  return { once: t.repeatOnce, daily: t.daily, weekly: t.weekly, monthly: t.monthly, quarterly: t.quarterly, half_yearly: t.halfYearly, yearly: t.yearly }[item.recurrence] ?? t.weekly;
}

function statusChip(status: PublicChecklist["status"]) {
  return status === "active" ? "chip-g" : status === "draft" ? "chip-a" : "chip-n";
}

function statusLabel(status: PublicChecklist["status"], t: T) {
  return status === "active" ? t.statusActive : status === "draft" ? t.statusDraft : t.statusArchived;
}

function aiToday(tasks: PublicTask[]) {
  const today = todayIso();
  return [...tasks].sort((a, b) => {
    const score = (item: PublicTask) => {
      if (item.status === "done") return 40;
      if (!item.dueIso) return 20;
      if (item.dueIso < today) return 0;
      if (item.dueIso === today) return 1;
      return 10 + item.dueIso.localeCompare(today);
    };
    return score(a) - score(b);
  }).slice(0, 7);
}

export function TasksDashboardPage() {
  const t = useT();
  const { locale } = useI18n();
  const toast = useToast();
  const briefing = useAiRecommendation("TASKS");
  const { tasks, templates, canManage, ready, openCount, overdueCount, dueTodayCount, dueWeekCount, doneWeek, totalWeek, periodic, toggleTask } = useTasks();
  const [dept, setDept] = useState("all");
  if (!ready) return <Shell title={t.pageTitle}><BrandLoader label={t.loading} /></Shell>;
  const today = aiToday(tasks);
  const deptNames = [...new Set(today.map((item) => item.assignee).filter(Boolean))];
  const shown = today.filter((item) => dept === "all" || item.assignee === dept);
  const pct = totalWeek ? Math.round((doneWeek / totalWeek) * 100) : 0;
  const weekBars = [...tasks.reduce((map, task) => {
    const name = task.assignee.trim();
    if (!name) return map;
    const entry = map.get(name) ?? { name, done: 0, total: 0 };
    entry.total += 1;
    if (task.status === "done") entry.done += 1;
    map.set(name, entry);
    return map;
  }, new Map<string, { name: string; done: number; total: number }>()).values()].sort((a, b) => b.total - a.total);

  return <Shell title={t.pageTitle}>
    <div className="filter-row" style={{ marginBottom: 18 }}>
      <Link href="/tasks" className="filter-btn active" style={{ padding: "8px 16px", fontSize: 13 }}>{t.tabToday}</Link>
      <Link href="/tasks/list" className="filter-btn" style={{ padding: "8px 16px", fontSize: 13 }}>{t.tabTasks}</Link>
      <Link href="/tasks/checklists" className="filter-btn" style={{ padding: "8px 16px", fontSize: 13 }}>{t.tabChecklists}</Link>
    </div>
    <div className="ai-banner" style={{ marginBottom: 18 }}>
      <div style={{ fontSize: 20 }}>✨</div>
      <div style={{ flex: 1 }}>
        <div className="ai-title">{t.aiTitle}</div>
        <div className="ai-body">{briefing.ready ? (briefing.body || t.aiEmpty) : ""}</div>
      </div>
      <button type="button" className="ai-btn">{t.aiCriteria}</button>
    </div>
    <div className="g2e" style={{ marginBottom: 18 }}>
      <div className="kpi"><div className="kpi-lbl">{t.kpiOpen}</div><div className="kpi-val">{openCount}</div><div className="kpi-sub"><span className="chip chip-r">{fill(t.kpiToday, { count: String(dueTodayCount) })}</span></div></div>
      <div className="kpi"><div className="kpi-lbl">{t.kpiWeek}</div><div className="kpi-val">{dueWeekCount}</div><div className="kpi-sub"><span className="chip chip-a">{fill(t.kpiOverdue, { count: String(overdueCount) })}</span></div></div>
    </div>
    <div className="g2">
      <div>
        <div className="card" style={{ marginBottom: 18 }}>
          <div className="ch"><div className="ct">{t.aiPriorities}</div><Link href="/tasks/list" className="ca">{fill(t.showAll, { count: String(openCount) })}</Link></div>
          <div className="cb">
            <div className="filter-row">
              <button type="button" className={`filter-btn${dept === "all" ? " active" : ""}`} onClick={() => setDept("all")}>{t.filterAll}</button>
              {deptNames.map((name) => <button key={name} type="button" className={`filter-btn${dept === name ? " active" : ""}`} onClick={() => setDept(name)}>{name}</button>)}
            </div>
            {shown.length ? shown.map((item) => {
              const tag = prio(item, t);
              const done = item.status === "done";
              return <div key={item.id} className="todo">
                <button type="button" className={`todo-cb${done ? " done" : ""}`} aria-label={done ? t.reopen : t.markDone} onClick={() => { if (isOffline()) { toast({ message: offlineSaveMessage(locale), tone: "error" }); return; } void toggleTask(item.id); }}>{done ? "✓" : ""}</button>
                <AttachmentIndicator attachments={item.attachments} />
                <Link href={`/tasks/${item.id}`} className={`todo-t${done ? " done" : ""}`}>{item.title}</Link>
                <div className="todo-dept">{item.assignee}</div>
                <span className={`chip ${tag.chip}`}>{tag.label}</span>
              </div>;
            }) : <div style={{ fontSize: 12.5, color: "var(--text3)" }}>{t.emptyTasks}</div>}
          </div>
        </div>
        <div className="card">
          <div className="ch"><div className="ct">{t.periodic}</div></div>
          <div className="cb">
            {periodic.length ? periodic.map((item) => {
              const done = item.items.length > 0 && item.items.every((row) => row.state === "done");
              return <Link key={item.id} href={`/tasks/checklists/${item.id}`} className="todo" style={{ textDecoration: "none", color: "inherit" }}>
                <div className={`todo-cb${done ? " done" : ""}`}>{done ? "✓" : ""}</div>
                <AttachmentIndicator attachments={item.attachments} />
                <div className={`todo-t${done ? " done" : ""}`}>{item.title}</div>
                <div className="todo-dept">{dueWithTime(item.nextDue, item.dueTime ?? "")}</div>
                <span className={`chip ${done ? "chip-g" : "chip-a"}`}>{done ? "✓" : t.open}</span>
              </Link>;
            }) : <div style={{ fontSize: 12.5, color: "var(--text3)" }}>{t.emptyChecklists}</div>}
          </div>
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        {canManage ? <div className="card">
          <div className="ch"><div className="ct">{t.weekCard}</div></div>
          <div className="cb">
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}><span>{t.weekDone}</span><span style={{ fontWeight: 600 }}>{doneWeek}/{totalWeek}</span></div>
              <div className="progress-bar"><div className="progress-fill bar-g" style={{ width: `${pct || 0}%` }} /></div>
            </div>
            {weekBars.map((item, index) => {
              const bars = ["bar-g", "bar-a", "bar-r"];
              const width = item.total ? Math.round((item.done / item.total) * 100) : 0;
              return <div key={item.name} style={{ marginBottom: index === weekBars.length - 1 ? 0 : 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}><span>{item.name}</span><span style={{ fontWeight: 600 }}>{item.done}/{item.total}</span></div>
                <div className="progress-bar"><div className={`progress-fill ${bars[index % bars.length]}`} style={{ width: `${width}%` }} /></div>
              </div>;
            })}
          </div>
        </div> : null}
        {canManage ? <div className="card">
          <div className="ch"><div className="ct">{t.aiCreate}</div></div>
          <div className="cb">
            <div style={{ fontSize: 13, color: "var(--text2)", marginBottom: 12 }}>{t.aiCreateHint}</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {templates.map((item) => <Link key={item.id} href={`/tasks/checklists/new?template=${item.id}`} className="btn btn-ghost" style={{ justifyContent: "flex-start" }}>📋 {item.title}</Link>)}
              <Link href="/tasks/checklists/new?kind=template" className="btn btn-primary" style={{ justifyContent: "flex-start" }}>{t.ownTemplate}</Link>
            </div>
          </div>
        </div> : null}
      </div>
    </div>
  </Shell>;
}

export function TasksListPage() {
  const t = useT();
  const { locale } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const { tasks, canManage, ready, reload } = useTasks();
  const [filter, setFilter] = useState<"all" | "open" | "done">("all");
  const [pendingDelete, setPendingDelete] = useState<PublicTask | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function remove() {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      const response = await fetch(`/api/tasks/${pendingDelete.id}`, { method: "DELETE" });
      if (!response.ok) { toast({ message: isOffline() ? offlineSaveMessage(locale) : t.saveFailed, tone: "error" }); return; }
      await reload();
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  if (!ready) return <Shell title={t.pageTitle}><BrandLoader label={t.loading} /></Shell>;
  const rows = tasks.filter((item) => filter === "all" || item.status === filter);
  const dialog = pendingDelete ? <ConfirmDialog open title={t.deleteConfirm} message={t.deleteMessage.replace("{title}", pendingDelete.title)} confirmLabel={t.delete} cancelLabel={t.cancel} pending={deleting} onConfirm={() => void remove()} onCancel={() => { if (!deleting) setPendingDelete(null); }} /> : null;
  return <>
  <Shell title={t.pageTitle}>
    <div className="filter-row" style={{ marginBottom: 18 }}>
      <Link href="/tasks" className="filter-btn" style={{ padding: "8px 16px", fontSize: 13 }}>{t.tabToday}</Link>
      <Link href="/tasks/list" className="filter-btn active" style={{ padding: "8px 16px", fontSize: 13 }}>{t.tabTasks}</Link>
      <Link href="/tasks/checklists" className="filter-btn" style={{ padding: "8px 16px", fontSize: 13 }}>{t.tabChecklists}</Link>
    </div>
    <div style={{ display: "flex", gap: 10, marginBottom: 14, alignItems: "center", flexWrap: "wrap" }}>
      <div className="filter-row" style={{ marginBottom: 0 }}>
        {([["all", t.filterAll], ["open", t.filterOpen], ["done", t.filterDone]] as const).map(([id, label]) => (
          <button key={id} type="button" className={`filter-btn${filter === id ? " active" : ""}`} onClick={() => setFilter(id)}>{label}</button>
        ))}
      </div>
      {canManage ? <Link href="/tasks/new" className="btn btn-primary" style={{ marginLeft: "auto" }}>{t.createPlus}</Link> : null}
    </div>
    <div className="tasks-list-mobile">
      {rows.length ? rows.map((item) => (
        <article key={item.id} className="tasks-list-card">
          <Link href={`/tasks/${item.id}`} className="tasks-list-card-main">
            <div className="tasks-list-card-heading">
              <strong><AttachmentIndicator attachments={item.attachments} />{item.title}</strong>
              <span className={`chip ${item.status === "done" ? "chip-g" : "chip-a"}`}>{item.status === "done" ? t.statusDone : t.statusOpen}</span>
            </div>
            <dl className="tasks-list-card-meta">
              <div><dt>{t.colAssignee}</dt><dd>{item.assignee}</dd></div>
              <div><dt>{t.colDue}</dt><dd>{item.due || "–"}</dd></div>
            </dl>
          </Link>
          {canManage ? <div className="tasks-list-card-actions">
            <Link href={`/tasks/${item.id}/edit`} className="icon-btn" aria-label={`${t.editTask}: ${item.title}`} title={t.editTask}>✏️</Link>
            <button type="button" className="icon-btn danger" aria-label={t.delete} title={t.delete} onClick={() => setPendingDelete(item)}>🗑️</button>
          </div> : null}
        </article>
      )) : <div className="tasks-list-empty">{t.emptyTasks}</div>}
    </div>
    <div className="card tasks-list-desktop" style={{ overflowX: "auto" }}>
      <table className="bud-table" style={{ width: "100%" }}>
        <thead><tr><th>{t.colTitle}</th><th>{t.colAssignee}</th><th>{t.colDue}</th><th>{t.colStatus}</th>{canManage ? <th style={{ textAlign: "right" }}>{t.colActions}</th> : null}</tr></thead>
        <tbody>
          {rows.length ? rows.map((item) => (
            <tr key={item.id} onClick={() => router.push(`/tasks/${item.id}`)} style={{ cursor: "pointer" }}>
              <td><div style={{ display: "flex", alignItems: "center", gap: 8 }}><AttachmentIndicator attachments={item.attachments} /><span>{item.title}</span></div></td>
              <td>{item.assignee}</td>
              <td>{item.due || "–"}</td>
              <td><span className={`chip ${item.status === "done" ? "chip-g" : "chip-a"}`}>{item.status === "done" ? t.statusDone : t.statusOpen}</span></td>
              {canManage ? <td style={{ textAlign: "right" }}><div style={{ display: "inline-flex", gap: 4 }} onClick={(event) => event.stopPropagation()}><Link href={`/tasks/${item.id}/edit`} className="icon-btn" aria-label={t.editTask} title={t.editTask}>✏️</Link><button type="button" className="icon-btn danger" aria-label={t.delete} title={t.delete} onClick={() => setPendingDelete(item)}>🗑️</button></div></td> : null}
            </tr>
          )) : <tr><td colSpan={canManage ? 5 : 4} style={{ fontSize: 12.5, color: "var(--text3)" }}>{t.emptyTasks}</td></tr>}
        </tbody>
      </table>
    </div>
  </Shell>
  {dialog}
  </>;
}

export function TaskFormPage({ id }: { id?: string }) {
  const t = useT();
  const { locale } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const { tasks, departments, users, ready, saveTask } = useTasks();
  const existing = id ? tasks.find((item) => item.id === id) : undefined;
  const [title, setTitle] = useState("");
  const [assignType, setAssignType] = useState<"dept" | "person">("dept");
  const [departmentIds, setDepartmentIds] = useState<string[]>([]);
  const [assigneeId, setAssigneeId] = useState("");
  const [dueIso, setDueIso] = useState("");
  const [note, setNote] = useState("");
  const [kept, setKept] = useState<AttachmentItem[]>([]);
  const [uploads, setUploads] = useState<File[]>([]);
  const [attachmentsBusy, setAttachmentsBusy] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (existing) {
      setTitle(existing.title);
      setAssignType(existing.assignType);
      setDepartmentIds(existing.departmentIds?.length ? existing.departmentIds : existing.departmentId ? [existing.departmentId] : []);
      setAssigneeId(existing.assigneeId);
      setDueIso(existing.dueIso);
      setNote(existing.note);
      setKept(existing.attachments ?? []);
      setUploads([]);
      return;
    }
    setDepartmentIds((prev) => prev.length ? prev : departments[0] ? [departments[0].id] : []);
    setAssigneeId((prev) => prev || users[0]?.id || "");
  }, [departments, existing, users]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) { toast({ message: t.titleRequired, tone: "error" }); return; }
    if (isOffline()) { toast({ message: offlineSaveMessage(locale), tone: "error" }); return; }
    setBusy(true);
    const nextId = await saveTask(id, { title, assignType, departmentIds, assigneeId, dueIso, note, keepAttachmentIds: kept.map((file) => file.id).filter((fileId): fileId is string => Boolean(fileId)), files: uploads });
    setBusy(false);
    if (!nextId) { toast({ message: isOffline() ? offlineSaveMessage(locale) : t.saveFailed, tone: "error" }); return; }
    toast({ message: id ? t.savedEdit : t.saved, tone: "success" });
    router.push("/tasks/list");
  }

  if (!ready) return <Shell title={id ? t.editTask : t.createTask}><BrandLoader label={t.loading} /></Shell>;
  return <Shell title={id ? t.editTask : t.createTask}>
    {busy ? <BrandLoader label={t.translating} overlay /> : null}
    <Link href="/tasks/list" className="back-link">{t.backTasks}</Link>
    <form className="card" style={{ maxWidth: 640 }} onSubmit={onSubmit}>
      <div className="ch"><div className="ct">{id ? t.editTask : t.createTask}</div></div>
      <div className="cb" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div><label className="field-lbl">{t.title}</label><input className="field-input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t.titlePlaceholder} /></div>
        <div style={{ display: "flex", gap: 14 }}>
          <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}><input type="radio" checked={assignType === "dept"} onChange={() => setAssignType("dept")} /> {t.assignDept}</label>
          <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}><input type="radio" checked={assignType === "person"} onChange={() => setAssignType("person")} /> {t.assignPerson}</label>
        </div>
        {assignType === "dept" ? <div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>{departmentIds.map((departmentId) => <span key={departmentId} className="chip chip-n">{deptName(departmentId, departments)} <span style={{ cursor: "pointer", marginLeft: 4 }} onClick={() => setDepartmentIds(departmentIds.filter((item) => item !== departmentId))}>✕</span></span>)}</div>
          <select className="field-select" value="" onChange={(event) => { const value = event.target.value; if (value && !departmentIds.includes(value)) setDepartmentIds([...departmentIds, value]); }}><option value="">{t.addDept}</option>{departments.filter((department) => !departmentIds.includes(department.id)).map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}</select>
        </div> : <select className="field-select" value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}>{users.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
        <div><label className="field-lbl">{t.due}</label><input className="field-input" type="date" value={dueIso} onChange={(event) => setDueIso(event.target.value)} /></div>
        <div><label className="field-lbl">{t.note}</label><input className="field-input" value={note} onChange={(event) => setNote(event.target.value)} placeholder={t.noteOptional} /></div>
        <AttachmentField existing={kept} files={uploads} onExistingChange={setKept} onFilesChange={setUploads} onProcessingChange={setAttachmentsBusy} />
        <button className="btn btn-primary" type="submit" disabled={busy || attachmentsBusy}>{t.save}</button>
      </div>
    </form>
  </Shell>;
}

export function TaskDetailPage({ id }: { id: string }) {
  const t = useT();
  const { locale } = useI18n();
  const toast = useToast();
  const { tasks, canManage, ready, toggleTask } = useTasks();
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState<AttachmentItem[]>([]);
  const [uploads, setUploads] = useState<File[]>([]);
  const [attachmentsBusy, setAttachmentsBusy] = useState(false);
  const [attachmentsReady, setAttachmentsReady] = useState(false);
  const item = tasks.find((row) => row.id === id);
  const attachmentKey = (item?.attachments ?? []).map((file) => file.id).join(",");
  useEffect(() => {
    setKept(item?.attachments ?? []);
    setUploads([]);
    setAttachmentsReady(Boolean(item));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- item identity changes on reload and would drop a photo still being added
  }, [item?.id, attachmentKey]);
  if (!ready) return <Shell title={t.pageTitle}><BrandLoader label={t.loading} /></Shell>;
  if (!item) return <Shell title={t.pageTitle}><Link href="/tasks/list" className="back-link">{t.backTasks}</Link><div className="card" style={{ maxWidth: 640 }}><div className="cb">{t.emptyTasks}</div></div></Shell>;

  async function toggle() {
    if (isOffline()) { toast({ message: offlineSaveMessage(locale), tone: "error" }); return; }
    setBusy(true);
    const ok = await toggleTask(id, { keepAttachmentIds: kept.map((file) => file.id).filter((fileId): fileId is string => Boolean(fileId)), files: uploads });
    setBusy(false);
    if (!ok) toast({ message: isOffline() ? offlineSaveMessage(locale) : t.saveFailed, tone: "error" });
  }

  return <Shell title={item.title}>
    <Link href="/tasks/list" className="back-link">{t.backTasks}</Link>
    <div className="card" style={{ maxWidth: 640 }}>
      <div className="ch"><div className="ct">{item.title}</div><span className={`status-pill ${item.status === "open" ? "active" : "inactive"}`}>{item.status === "open" ? t.statusOpen : t.statusDone}</span></div>
      <div className="cb" style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
        <div><span style={{ color: "var(--text3)" }}>{t.responsible}</span> {item.assignee || "–"}</div>
        <div><span style={{ color: "var(--text3)" }}>{t.dueLabel}</span> {item.due || "–"}</div>
        <div><span style={{ color: "var(--text3)" }}>{t.noteLabel}</span> {item.note || "–"}</div>
        {item.origin ? <div style={{ fontSize: 11.5, color: "var(--accent)" }}>{item.origin}</div> : null}
        {item.status === "done" && item.completedAt ? <div style={{ fontSize: 12.5, color: "var(--text2)", marginTop: 4 }}>{t.completedMeta.replace("{when}", item.completedAt).replace("{name}", item.completedBy || "–")}</div> : null}
        <AttachmentField existing={kept} files={uploads} onExistingChange={setKept} onFilesChange={setUploads} onProcessingChange={setAttachmentsBusy} />
      </div>
      <div className="cb" style={{ borderTop: "1px solid var(--border)", display: "flex", gap: 10 }}>
        <button type="button" className="btn btn-primary" disabled={busy || attachmentsBusy || !attachmentsReady} onClick={() => void toggle()}>{item.status === "done" ? t.reopen : t.markDone}</button>
        {canManage ? <Link href={`/tasks/${id}/edit`} className="btn btn-ghost">{t.edit}</Link> : null}
      </div>
    </div>
  </Shell>;
}

export function ChecklistsListPage() {
  const t = useT();
  const { locale } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const { checklists, canManage, ready, setChecklistStatus, reload } = useTasks();
  const [filter, setFilter] = useState<"all" | "active" | "originals" | "draft" | "archived">("all");
  const [query, setQuery] = useState("");
  const [pendingDelete, setPendingDelete] = useState<PublicChecklist | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function remove() {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      const response = await fetch(`/api/checklists/${pendingDelete.id}`, { method: "DELETE" });
      if (!response.ok) { toast({ message: isOffline() ? offlineSaveMessage(locale) : t.checklistSaveFailed, tone: "error" }); return; }
      await reload();
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  if (!ready) return <Shell title={t.listTitle}><BrandLoader label={t.loading} /></Shell>;
  const rows = checklists.filter((item) => {
    if (item.kind !== "checklist") return false;
    const matchesQuery = !query || item.title.toLowerCase().includes(query.toLowerCase());
    if (!matchesQuery) return false;
    if (filter === "originals") return item.origin === "original";
    if (item.origin === "run") return !item.completedAt && (filter === "all" || filter === "active");
    return filter === "all" || (filter === "active" ? item.status === "active" && !item.completedAt : item.status === filter);
  });
  function openRow(item: PublicChecklist) {
    router.push(`/tasks/checklists/${item.id}`);
  }
  const dialog = pendingDelete ? <ConfirmDialog open title={t.deleteChecklistConfirm} message={t.deleteChecklistMessage.replace("{title}", pendingDelete.title)} confirmLabel={t.delete} cancelLabel={t.cancel} pending={deleting} onConfirm={() => void remove()} onCancel={() => { if (!deleting) setPendingDelete(null); }} /> : null;
  return <>
  <Shell title={t.listTitle}>
    <Link href="/tasks" className="back-link">{t.backTasks}</Link>
    <div style={{ display: "flex", gap: 10, marginBottom: 14, alignItems: "center", flexWrap: "wrap" }}>
      <div className="filter-row" style={{ marginBottom: 0 }}>
        {([["all", t.filterAll], ["active", t.filterActive], ["originals", t.filterOriginals], ...(canManage ? [["draft", t.filterDraft], ["archived", t.filterArchived]] as const : [])] as const).map(([id, label]) => (
          <button key={id} type="button" className={`filter-btn${filter === id ? " active" : ""}`} onClick={() => setFilter(id)}>{label}</button>
        ))}
      </div>
      <input className="field-input" style={{ maxWidth: 220 }} placeholder={t.search} value={query} onChange={(event) => setQuery(event.target.value)} />
      {canManage ? <Link href="/tasks/checklists/new" className="btn btn-primary" style={{ marginLeft: "auto" }}>{t.createChecklist}</Link> : null}
    </div>
    <div className="checklists-list-mobile">
      {rows.length ? rows.map((item) => (
        <article key={item.id} className="checklists-list-card">
          <Link href={`/tasks/checklists/${item.id}`} className="checklists-list-card-main">
            <div className="checklists-list-card-heading">
              <strong><AttachmentIndicator attachments={item.attachments} />{item.title}</strong>
              <span className={`chip ${item.completedAt ? "chip-g" : statusChip(item.status)}`}>{item.completedAt ? t.statusDone : statusLabel(item.status, t)}</span>
            </div>
            <dl className="checklists-list-card-meta">
              <div><dt>{t.colAssignee}</dt><dd>{item.assignType === "all" ? t.everyone : item.assignee || "–"}</dd></div>
              <div><dt>{t.colRepeat}</dt><dd>{recurrenceLabel(item, t)}</dd></div>
              <div><dt>{t.colNext}</dt><dd>{dueWithTime(item.nextDue, item.dueTime ?? "")}</dd></div>
            </dl>
          </Link>
          {canManage ? <div className="checklists-list-card-actions">
            {item.origin === "original" ? <>
              <button
                type="button"
                className="icon-btn"
                aria-label={item.status === "active" ? t.setArchived : t.setActive}
                title={item.status === "active" ? t.setArchived : t.setActive}
                onClick={() => void setChecklistStatus(item.id, item.status === "active" ? "archived" : "active")}
              >{item.status === "active" ? "🗄️" : "↩️"}</button>
              <Link href={`/tasks/checklists/${item.id}/edit`} className="icon-btn" aria-label={t.edit} title={t.edit}>✏️</Link>
            </> : null}
            <button type="button" className="icon-btn danger" aria-label={t.delete} title={t.delete} onClick={() => setPendingDelete(item)}>🗑️</button>
          </div> : null}
        </article>
      )) : <div className="checklists-list-empty">{t.emptyChecklists}</div>}
    </div>
    <div className="card checklists-list-desktop" style={{ overflowX: "auto" }}>
      <table className="bud-table" style={{ width: "100%" }}>
        <thead><tr><th>{t.colTitle}</th><th>{t.colAssignee}</th><th>{t.colRepeat}</th><th>{t.colNext}</th><th>{t.colStatus}</th>{canManage ? <th style={{ textAlign: "right" }}>{t.colActions}</th> : null}</tr></thead>
        <tbody>
          {rows.length ? rows.map((item) => (
            <tr key={item.id} onClick={() => openRow(item)} style={{ cursor: "pointer" }}>
              <td><div style={{ display: "flex", alignItems: "center", gap: 8 }}><AttachmentIndicator attachments={item.attachments} /><span>{item.title}</span></div></td>
              <td>{item.assignType === "all" ? t.everyone : item.assignee || "–"}</td>
              <td>{recurrenceLabel(item, t)}</td>
              <td>{dueWithTime(item.nextDue, item.dueTime ?? "")}</td>
              <td><span className={`chip ${item.completedAt ? "chip-g" : statusChip(item.status)}`}>{item.completedAt ? t.statusDone : statusLabel(item.status, t)}</span></td>
              {canManage ? <td style={{ textAlign: "right", whiteSpace: "nowrap" }} onClick={(event) => event.stopPropagation()}>
                {item.origin === "original" ? <>
                  <button
                    type="button"
                    className="icon-btn"
                    title={item.status === "active" ? t.setArchived : t.setActive}
                    onClick={() => void setChecklistStatus(item.id, item.status === "active" ? "archived" : "active")}
                  >{item.status === "active" ? "🗄️" : "↩️"}</button>
                  <Link href={`/tasks/checklists/${item.id}/edit`} className="icon-btn" style={{ marginLeft: 6 }}>✏️</Link>
                  <button type="button" className="icon-btn danger" aria-label={t.delete} title={t.delete} style={{ marginLeft: 6 }} onClick={() => setPendingDelete(item)}>🗑️</button>
                </> : <button type="button" className="icon-btn danger" aria-label={t.delete} title={t.delete} onClick={() => setPendingDelete(item)}>🗑️</button>}
              </td> : null}
            </tr>
          )) : <tr><td colSpan={canManage ? 6 : 5} style={{ fontSize: 12.5, color: "var(--text3)" }}>{t.emptyChecklists}</td></tr>}
        </tbody>
      </table>
    </div>
  </Shell>
  {dialog}
  </>;
}

export function ChecklistFormPage({ id }: { id?: string }) {
  const t = useT();
  const { locale } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const search = useSearchParams();
  const { checklists, templates, departments, users, ready, saveChecklist } = useTasks();
  const existing = id ? checklists.find((item) => item.id === id) || templates.find((item) => item.id === id) : undefined;
  const templateId = search.get("template") ?? "";
  const asTemplate = search.get("kind") === "template";
  const source = existing || templates.find((item) => item.id === templateId);
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [items, setItems] = useState<ChecklistItemDraft[]>([]);
  const [itemInput, setItemInput] = useState("");
  const [assignType, setAssignType] = useState<"all" | "dept" | "person">("all");
  const [departmentIds, setDepartmentIds] = useState<string[]>([]);
  const [assigneeId, setAssigneeId] = useState("");
  const [dueType, setDueType] = useState<"once" | "recurring">("once");
  const [recurrence, setRecurrence] = useState("weekly");
  const [weekdays, setWeekdays] = useState<string[]>([]);
  const [dueIso, setDueIso] = useState("");
  const [dueTime, setDueTime] = useState("");
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [startIso, setStartIso] = useState("");
  const [endIso, setEndIso] = useState("");
  const [noEnd, setNoEnd] = useState(true);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState("");
  const [kept, setKept] = useState<AttachmentItem[]>([]);
  const [uploads, setUploads] = useState<File[]>([]);
  const [attachmentsBusy, setAttachmentsBusy] = useState(false);
  const descRef = useRef<RichTextEditorHandle>(null);

  function fillFrom(selected: PublicChecklist) {
    setTitle(selected.title);
    setDesc(richTextHtml(selected.desc));
    setItems(selected.items.map((row) => ({
      text: row.text,
      valueLabel: row.valueLabel,
      valueUnit: row.valueUnit,
      valueMin: row.valueMin == null ? "" : String(row.valueMin),
      valueMax: row.valueMax == null ? "" : String(row.valueMax),
    })));
    setAssignType(selected.assignType);
    setDepartmentIds(selected.departmentIds?.length ? selected.departmentIds : selected.departmentId ? [selected.departmentId] : departments[0] ? [departments[0].id] : []);
    setAssigneeId(selected.assigneeId || users[0]?.id || "");
    setDueType(selected.dueType);
    setRecurrence(selected.recurrence === "once" ? "weekly" : selected.recurrence);
    setWeekdays(selected.weekdays ?? []);
    setDueIso(selected.dueIso);
    setDueTime(selected.dueTime ?? "");
    setStartIso(selected.startIso);
    setEndIso(selected.endIso);
    setNoEnd(!selected.endIso);
    setKept(selected.attachments ?? []);
    setUploads([]);
  }

  useEffect(() => {
    if (source) {
      fillFrom(source);
      if (templateId) setPicked(templateId);
      return;
    }
    setDepartmentIds((prev) => prev.length ? prev : departments[0] ? [departments[0].id] : []);
    setAssigneeId((prev) => prev || users[0]?.id || "");
  }, [departments, source, templateId, users]);

  function addItem() {
    const value = itemInput.trim();
    if (!value) return;
    setItems([...items, emptyChecklistItemDraft(value)]);
    setItemInput("");
  }

  function applyTemplate(value: string) {
    setPicked(value);
    const selected = templates.find((item) => item.id === value);
    if (!selected) return;
    fillFrom(selected);
  }

  async function save(status: "active" | "draft", kind: "checklist" | "template") {
    if (!title.trim()) { toast({ message: t.titleRequired, tone: "error" }); return; }
    if (items.some((item) => (item.valueMin.trim() && parseChecklistNumber(item.valueMin) == null) || (item.valueMax.trim() && parseChecklistNumber(item.valueMax) == null))) {
      toast({ message: t.itemValueInvalid, tone: "error" });
      return;
    }
    if (isOffline()) { toast({ message: offlineSaveMessage(locale), tone: "error" }); return; }
    setBusy(true);
    const nextDesc = sanitizeJobHtml(descRef.current?.getHtml() ?? desc);
    const nextId = await saveChecklist(id && !asTemplate ? id : undefined, {
      title, desc: nextDesc, items, assignType, departmentIds, assigneeId, dueType, recurrence: recurrence as PublicChecklist["recurrence"], weekdays, dueIso, dueTime, startIso, endIso, noEnd, status, kind,
      keepAttachmentIds: kept.map((file) => file.id).filter((id): id is string => Boolean(id)), files: uploads,
    });
    setBusy(false);
    if (!nextId) { toast({ message: isOffline() ? offlineSaveMessage(locale) : t.checklistSaveFailed, tone: "error" }); return; }
    toast({ message: t.checklistSaved, tone: "success" });
    if (kind === "template") router.push("/tasks");
    else router.push(`/tasks/checklists/${nextId}`);
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") { event.preventDefault(); addItem(); }
  }

  const pageTitle = id ? t.editChecklist : t.createChecklist;
  if (!ready) return <Shell title={pageTitle}><BrandLoader label={t.loading} /></Shell>;
  return <Shell title={pageTitle}>
    {busy ? <BrandLoader label={t.translating} overlay /> : null}
    <Link href="/tasks/checklists" className="back-link">{t.backChecklists}</Link>
    <div className="g2">
      <div>
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="ch checklist-content-header">
            <div className="ct">{t.content}</div>
            <select className="field-select checklist-template-select" style={{ maxWidth: 220 }} value={picked} onChange={(event) => applyTemplate(event.target.value)}>
              <option value="">{t.chooseTemplate}</option>
              {templates.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </div>
          <div className="cb">
            <label className="field-lbl">{t.title}</label>
            <input className="field-input" style={{ marginBottom: 14 }} value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t.titlePlaceholder} />
            <label className="field-lbl">{t.desc}</label>
            <div style={{ marginBottom: 16 }}>
              <RichTextEditor ref={descRef} value={desc} onChange={setDesc} placeholder={t.descPlaceholder} locale={locale} height={280} />
            </div>
            <div style={{ fontSize: 11.5, color: "var(--text3)", marginBottom: 16 }}>{t.autoTranslate}</div>
            <div style={{ marginBottom: 16 }}><AttachmentField existing={kept} files={uploads} onExistingChange={setKept} onFilesChange={setUploads} onProcessingChange={setAttachmentsBusy} /></div>
            <label className="field-lbl">{t.points}</label>
            <div style={{ fontSize: 11.5, color: "var(--text3)", marginBottom: 8 }}>{t.itemValueOptional}</div>
            {items.length > 1 ? <div style={{ fontSize: 11.5, color: "var(--text3)", marginBottom: 8 }}>{t.dragItem}</div> : null}
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 10 }}>
              {items.map((item, index) => (
                <div
                  key={index}
                  className="doc-row"
                  style={{ padding: "8px 10px", alignItems: "flex-start", opacity: dragFrom === index ? 0.55 : 1 }}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={() => {
                    if (dragFrom == null) return;
                    setItems(moveIndex(items, dragFrom, index));
                    setDragFrom(null);
                  }}
                >
                  <span
                    draggable
                    role="button"
                    aria-label={t.dragItem}
                    title={t.dragItem}
                    style={{ cursor: "grab", color: "var(--text3)", fontSize: 14, lineHeight: 1, paddingTop: 10, userSelect: "none" }}
                    onDragStart={(event: DragEvent<HTMLSpanElement>) => {
                      event.dataTransfer.effectAllowed = "move";
                      setDragFrom(index);
                    }}
                    onDragEnd={() => setDragFrom(null)}
                  >⋮⋮</span>
                  <div className="doc-ic" style={{ width: 26, height: 26, fontSize: 12, marginTop: 6 }}>{index + 1}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <input className="field-input" style={{ marginBottom: 8 }} value={item.text} onChange={(event) => setItems(items.map((row, rowIndex) => rowIndex === index ? { ...row, text: event.target.value } : row))} />
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(88px, 1fr))", gap: 6 }}>
                      <input className="field-input" style={{ marginBottom: 0 }} value={item.valueLabel} placeholder={t.itemValueLabelPlaceholder} aria-label={t.itemValueLabel} onChange={(event) => setItems(items.map((row, rowIndex) => rowIndex === index ? { ...row, valueLabel: event.target.value } : row))} />
                      <input className="field-input" style={{ marginBottom: 0 }} value={item.valueUnit} placeholder={t.itemValueUnitPlaceholder} aria-label={t.itemValueUnit} onChange={(event) => setItems(items.map((row, rowIndex) => rowIndex === index ? { ...row, valueUnit: event.target.value } : row))} />
                      <input className="field-input" style={{ marginBottom: 0 }} value={item.valueMin} placeholder={t.itemValueMin} aria-label={t.itemValueMin} inputMode="decimal" onChange={(event) => setItems(items.map((row, rowIndex) => rowIndex === index ? { ...row, valueMin: event.target.value } : row))} />
                      <input className="field-input" style={{ marginBottom: 0 }} value={item.valueMax} placeholder={t.itemValueMax} aria-label={t.itemValueMax} inputMode="decimal" onChange={(event) => setItems(items.map((row, rowIndex) => rowIndex === index ? { ...row, valueMax: event.target.value } : row))} />
                    </div>
                  </div>
                  <button type="button" className="icon-btn danger" onClick={() => setItems(items.filter((_, i) => i !== index))}>🗑️</button>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input className="field-input" value={itemInput} onChange={(event) => setItemInput(event.target.value)} placeholder={t.newPoint} onKeyDown={onKey} />
              <button type="button" className="btn btn-ghost" onClick={addItem}>{t.add}</button>
            </div>
          </div>
        </div>
      </div>
      <div>
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="ch"><div className="ct">{t.assignCard}</div></div>
          <div className="cb">
            <div style={{ display: "flex", gap: 14, marginBottom: 10 }}>
              <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}><input type="radio" checked={assignType === "all"} onChange={() => setAssignType("all")} /> {t.assignAll}</label>
              <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}><input type="radio" checked={assignType === "dept"} onChange={() => setAssignType("dept")} /> {t.assignDept}</label>
              <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}><input type="radio" checked={assignType === "person"} onChange={() => setAssignType("person")} /> {t.assignPerson}</label>
            </div>
            {assignType === "dept" ? <div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>{departmentIds.map((departmentId) => <span key={departmentId} className="chip chip-n">{deptName(departmentId, departments)} <span style={{ cursor: "pointer", marginLeft: 4 }} onClick={() => setDepartmentIds(departmentIds.filter((item) => item !== departmentId))}>✕</span></span>)}</div>
              <select className="field-select" style={{ marginBottom: 0 }} value="" onChange={(event) => { const value = event.target.value; if (value && !departmentIds.includes(value)) setDepartmentIds([...departmentIds, value]); }}><option value="">{t.addDept}</option>{departments.filter((department) => !departmentIds.includes(department.id)).map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}</select>
            </div> : null}
            {assignType === "person" ? <select className="field-select" style={{ marginBottom: 0 }} value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}>{users.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select> : null}
          </div>
        </div>
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="ch"><div className="ct">{t.dueCard}</div></div>
          <div className="cb">
            <div style={{ display: "flex", gap: 14, marginBottom: 12 }}>
              <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}><input type="radio" checked={dueType === "once"} onChange={() => setDueType("once")} /> {t.once}</label>
              <label style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}><input type="radio" checked={dueType === "recurring"} onChange={() => setDueType("recurring")} /> {t.recurring}</label>
            </div>
            <label className="field-lbl">{t.dueTime}</label>
            <input className="field-input" type="time" style={{ marginBottom: 12 }} value={dueTime} onChange={(event) => setDueTime(event.target.value)} />
            {dueType === "once" ? <>
              <label className="field-lbl">{t.due}</label>
              <input className="field-input" type="date" value={dueIso} onChange={(event) => setDueIso(event.target.value)} />
            </> : <>
              <label className="field-lbl">{t.rhythm}</label>
              <select className="field-select" style={{ marginBottom: 10 }} value={recurrence} onChange={(event) => setRecurrence(event.target.value)}>
                <option value="daily">{t.daily}</option>
                <option value="weekly">{t.weekly}</option>
                <option value="monthly">{t.monthly}</option>
                <option value="quarterly">{t.quarterly}</option>
                <option value="half_yearly">{t.halfYearly}</option>
                <option value="yearly">{t.yearly}</option>
              </select>
              {recurrence === "weekly" ? <div style={{ marginBottom: 10 }}>
                <label className="field-lbl">{t.weekdays}</label>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {WEEKDAYS.map((day) => (
                    <label key={day} style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 4 }}>
                      <input type="checkbox" checked={weekdays.includes(day)} onChange={() => setWeekdays(weekdays.includes(day) ? weekdays.filter((item) => item !== day) : [...weekdays, day])} />
                      {weekdayLabel(day, t)}
                    </label>
                  ))}
                </div>
              </div> : null}
              <label className="field-lbl">{t.start}</label>
              <input className="field-input" type="date" style={{ marginBottom: 10 }} value={startIso} onChange={(event) => setStartIso(event.target.value)} />
              <label style={{ fontSize: 12.5, display: "flex", alignItems: "center", gap: 6, cursor: "pointer", marginBottom: 8 }}>
                <input type="checkbox" checked={noEnd} onChange={() => setNoEnd(!noEnd)} /> {t.noEnd}
              </label>
              {!noEnd ? <><label className="field-lbl">{t.end}</label><input className="field-input" type="date" value={endIso} onChange={(event) => setEndIso(event.target.value)} /></> : null}
            </>}
          </div>
        </div>
        <div className="card">
          <div className="cb" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <button type="button" className="btn btn-primary" disabled={busy || attachmentsBusy} onClick={() => void save("active", asTemplate ? "template" : "checklist")}>{t.save}</button>
            <button type="button" className="btn btn-ghost" disabled={busy || attachmentsBusy} onClick={() => void save("draft", "checklist")}>{t.saveDraft}</button>
            <button type="button" className="btn btn-ghost" disabled={busy || attachmentsBusy} onClick={() => void save("active", "template")}>{t.saveTemplate}</button>
          </div>
        </div>
      </div>
    </div>
  </Shell>;
}

function itemSaveSignature(input: {
  state: string;
  comment: string;
  recordedValue: string;
  assigneeId: string;
  keepIds: string[];
  files: File[];
}) {
  return JSON.stringify({
    state: input.state,
    comment: input.comment.trim(),
    recordedValue: input.recordedValue.trim(),
    assigneeId: input.assigneeId,
    keepIds: input.keepIds,
    files: input.files.map((file) => `${file.name}:${file.size}:${file.lastModified}`),
  });
}

function ChecklistItemEditor({
  row,
  users,
  editable,
  showAttachmentBox,
  save,
}: {
  row: PublicChecklistItem;
  users: { id: string; name: string }[];
  editable: boolean;
  showAttachmentBox: boolean;
  save: (input: { state: PublicChecklistItem["state"]; comment: string; recordedValue: string; assigneeId: string; keepAttachmentIds: string[]; files: File[] }) => Promise<string | null>;
}) {
  const t = useT();
  const { locale } = useI18n();
  const toast = useToast();
  const hasValue = hasChecklistValue(row);
  const range = formatTargetRange(row.valueMin, row.valueMax, row.valueUnit);
  const [state, setState] = useState(row.state);
  const [comment, setComment] = useState(row.comment);
  const [recordedValue, setRecordedValue] = useState(row.recordedValue);
  const [assigneeId, setAssigneeId] = useState(row.assigneeId);
  const [kept, setKept] = useState<AttachmentItem[]>(row.attachments ?? []);
  const [uploads, setUploads] = useState<File[]>([]);
  const [attachmentsBusy, setAttachmentsBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const lastSaved = useRef<string | null>(null);
  const awaitingServer = useRef(false);
  const requestId = useRef(0);
  const activeState = editable ? state : row.state;
  const activeComment = editable ? comment : row.comment;
  const activeValue = editable ? recordedValue : row.recordedValue;
  const activeAssignee = editable ? assigneeId : row.assigneeId;
  const outOfRange = hasValue && valueOutOfRange(activeValue, row.valueMin, row.valueMax);
  const invalidValue = hasValue && activeValue.trim() !== "" && parseChecklistNumber(activeValue) == null;
  const commentMissing = editable && state === "exception" && !comment.trim();
  const serverKey = (row.attachments ?? []).map((file) => file.id).join(",");

  function snapshot(files = uploads, keep = kept) {
    return itemSaveSignature({
      state: activeState,
      comment: activeComment,
      recordedValue: activeValue,
      assigneeId: activeAssignee,
      keepIds: keep.map((file) => file.id ?? ""),
      files,
    });
  }

  useEffect(() => {
    if (!editable && !showAttachmentBox) return;
    if (attachmentsBusy || saving || awaitingServer.current) return;
    const next = snapshot();
    if (lastSaved.current == null) {
      lastSaved.current = next;
      return;
    }
    if (next === lastSaved.current || commentMissing || invalidValue) return;
    if (saved) setSaved(false);
    const timer = window.setTimeout(() => { void persist(next); }, uploads.length ? 300 : 700);
    return () => window.clearTimeout(timer);
  }, [activeAssignee, activeComment, activeState, activeValue, assigneeId, attachmentsBusy, comment, commentMissing, editable, invalidValue, kept, recordedValue, saved, saving, showAttachmentBox, state, uploads]);

  useEffect(() => {
    if (!awaitingServer.current) return;
    const nextKept = row.attachments ?? [];
    const nextKey = nextKept.map((file) => file.id).join(",");
    const localKey = kept.map((file) => file.id).join(",");
    if (nextKey === localKey && uploads.length) return;
    awaitingServer.current = false;
    setUploads([]);
    setKept(nextKept);
    lastSaved.current = itemSaveSignature({
      state: activeState,
      comment: activeComment,
      recordedValue: activeValue,
      assigneeId: activeAssignee,
      keepIds: nextKept.map((file) => file.id ?? ""),
      files: [],
    });
  }, [activeAssignee, activeComment, activeState, activeValue, kept, serverKey, uploads.length]);

  async function persist(expected: string) {
    const hadFiles = uploads.length > 0;
    if (hadFiles) awaitingServer.current = true;
    const id = ++requestId.current;
    setSaving(true);
    const error = await save({
      state: activeState,
      comment: activeComment,
      recordedValue: activeValue,
      assigneeId: activeAssignee,
      keepAttachmentIds: kept.map((file) => file.id).filter((fileId): fileId is string => Boolean(fileId)),
      files: uploads,
    });
    if (id !== requestId.current) return;
    setSaving(false);
    if (error) {
      awaitingServer.current = false;
      toast({ message: error === "OFFLINE" || isOffline() ? offlineSaveMessage(locale) : error === "EXCEPTION_COMMENT_REQUIRED" ? t.exceptionRequired : error === "INVALID_VALUE" ? t.itemValueInvalid : t.checklistSaveFailed, tone: "error" });
      return;
    }
    if (!hadFiles) lastSaved.current = expected;
    setSaved(true);
  }

  const shownState = editable ? state : row.state;
  const stateLabel = shownState === "done" ? t.itemDone : shownState === "exception" ? t.itemException : t.itemOpen;
  const valueTitle = row.valueLabel || t.itemValue;

  return <div className="todo" style={{ alignItems: "flex-start", paddingBlock: 12 }}>
    <div className={`todo-cb${shownState === "done" ? " done" : shownState === "exception" ? " exception" : ""}`}>{shownState === "done" ? "✓" : shownState === "exception" ? "!" : ""}</div>
    <div style={{ flex: 1, minWidth: 0 }}>
      <div className={`todo-t${shownState === "done" ? " done" : ""}`} style={{ marginBottom: 10 }}>{row.text}</div>
      {editable ? <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
        <label>
          <span className="field-lbl">{t.itemStatus}</span>
          <select className="field-select" value={state} disabled={saving} onChange={(event) => setState(event.target.value as PublicChecklistItem["state"])}>
            <option value="open">{t.itemOpen}</option>
            <option value="done">{t.itemDone}</option>
            <option value="exception">{t.itemException}</option>
          </select>
        </label>
        <label>
          <span className="field-lbl">{t.itemAssignee}</span>
          <select className="field-select" value={assigneeId} disabled={saving} onChange={(event) => setAssigneeId(event.target.value)}>
            <option value="">{t.unassigned}</option>
            {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
          </select>
        </label>
      </div> : <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 11.5, color: "var(--text2)" }}>
        <span>{t.itemStatus}: {stateLabel}</span>
        {row.assignee ? <span>{t.itemAssignee}: {row.assignee}</span> : null}
      </div>}
      {hasValue ? <label style={{ display: "block", marginTop: 10 }}>
        <span className="field-lbl">{valueTitle}{row.valueUnit && !range ? ` (${row.valueUnit})` : ""}</span>
        {range ? <div style={{ fontSize: 12, color: "var(--text2)", marginBottom: 6 }}>{fill(t.itemValueTarget, { range })}</div> : null}
        {editable ? <input className="field-input" style={{ marginBottom: 0, borderColor: outOfRange ? "var(--danger, #b42318)" : undefined }} value={recordedValue} disabled={saving} inputMode="decimal" onChange={(event) => setRecordedValue(event.target.value)} /> : <div style={{ fontSize: 13 }}>{row.recordedValue ? `${row.recordedValue}${row.valueUnit ? ` ${row.valueUnit}` : ""}` : "–"}</div>}
        {invalidValue ? <div style={{ marginTop: 6, fontSize: 12, color: "var(--danger, #b42318)" }}>{t.itemValueInvalid}</div> : null}
        {outOfRange ? <div style={{ marginTop: 6, fontSize: 12, color: "var(--danger, #b42318)" }}>{fill(t.itemValueOutOfRange, { range: range || row.valueUnit })}</div> : null}
      </label> : null}
      {editable ? <label style={{ display: "block", marginTop: 10 }}>
        <span className="field-lbl">{t.itemComment}{state === "exception" ? " *" : ""}</span>
        <textarea className="field-input" style={{ minHeight: 64, resize: "vertical" }} value={comment} disabled={saving} placeholder={t.itemCommentPlaceholder} onChange={(event) => setComment(event.target.value)} />
        {commentMissing ? <div style={{ marginTop: 6, fontSize: 12, color: "var(--danger, #b42318)" }}>{t.exceptionRequired}</div> : null}
      </label> : row.comment ? <div style={{ marginTop: 7, fontSize: 12, color: "var(--text2)" }}>{t.itemComment}: {row.comment}</div> : null}
      {showAttachmentBox || editable ? <div style={{ marginTop: 12 }}><AttachmentField label={t.itemPhoto} existing={kept} files={uploads} onExistingChange={(items) => { if (!saving) setKept(items); }} onFilesChange={(files) => { if (!saving) setUploads(files); }} onProcessingChange={setAttachmentsBusy} maxFiles={6} /></div> : <AttachmentGallery attachments={row.attachments} />}
      {saving || attachmentsBusy || saved ? <div style={{ marginTop: 8, fontSize: 12, color: "var(--text3)" }}>{saving || attachmentsBusy ? t.itemSaving : t.itemSaved}</div> : null}
    </div>
  </div>;
}

export function ChecklistDetailPage({ id }: { id: string }) {
  const t = useT();
  const { locale } = useI18n();
  const toast = useToast();
  const { checklists, templates, users, canManage, ready, updateItem, reorderItems, completeChecklist } = useTasks();
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const item = checklists.find((row) => row.id === id) || templates.find((row) => row.id === id);
  const serverOrder = item?.items.map((row) => row.id).join("|") ?? "";
  const [orderIds, setOrderIds] = useState<string[]>([]);
  useEffect(() => {
    setOrderIds(serverOrder ? serverOrder.split("|") : []);
  }, [serverOrder]);
  if (!ready) return <Shell title={t.listTitle}><BrandLoader label={t.loading} /></Shell>;
  if (!item) return <Shell title={t.listTitle}><Link href="/tasks/checklists" className="back-link">{t.backChecklists}</Link><div className="card"><div className="cb">{t.emptyChecklists}</div></div></Shell>;
  const canWorkItems = canManage && item.kind === "checklist" && item.status === "active" && !item.completedAt;
  const canReorder = canManage && !item.completedAt;
  const orderedItems = orderIds.map((rowId) => item.items.find((row) => row.id === rowId)).filter((row): row is PublicChecklistItem => Boolean(row));
  const shownItems = orderedItems.length === item.items.length ? orderedItems : item.items;
  const allItemsResolved = item.items.every((row) => row.state !== "open" && (row.state !== "exception" || Boolean(row.comment.trim())));

  async function dropItem(index: number) {
    if (!canReorder || dragFrom == null) return;
    const previous = shownItems.map((row) => row.id);
    const next = moveIndex(previous, dragFrom, index);
    setDragFrom(null);
    setOrderIds(next);
    const saved = await reorderItems(id, next);
    if (!saved) {
      setOrderIds(previous);
      toast({ message: isOffline() ? offlineSaveMessage(locale) : t.checklistSaveFailed, tone: "error" });
    }
  }

  async function complete() {
    setBusy(true);
    const error = await completeChecklist(id, comment);
    setBusy(false);
    if (!error) return;
    const message = error === "OFFLINE" || isOffline() ? offlineSaveMessage(locale) : error === "OPEN_ITEMS" ? t.resolveAllItems : error === "EXCEPTION_COMMENT_REQUIRED" ? t.exceptionRequired : t.checklistSaveFailed;
    toast({ message, tone: "error" });
  }

  return <Shell title={item.title}>
    <Link href="/tasks/checklists" className="back-link">{t.backChecklists}</Link>
    <div className="g2">
      <div>
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="ch">
            <div>
              <div className="ct">{item.title}</div>
              <div style={{ fontSize: 11.5, color: "var(--text2)", fontWeight: 400, marginTop: 2 }}>
                {item.assignType === "all" ? t.everyone : item.assignee} · {recurrenceLabel(item, t)} · {dueWithTime(item.nextDue, item.dueTime ?? "")}
              </div>
              {item.assignType !== "person" && !item.completedAt ? <div style={{ fontSize: 12, color: "var(--text2)", fontWeight: 400, marginTop: 6 }}>{item.assignType === "dept" ? fill(t.sharedDept, { name: item.assignee || t.assignDept }) : t.sharedAll}</div> : null}
            </div>
            <span className={`status-pill ${item.status === "active" ? "active" : "inactive"}`}>{item.completedAt ? t.statusDone : statusLabel(item.status, t)}</span>
          </div>
          <div className="cb">
            {item.desc ? <div className="job-desc-preview" style={{ fontSize: 13, color: "var(--text2)", marginBottom: 14, lineHeight: 1.6 }} dangerouslySetInnerHTML={{ __html: richTextHtml(item.desc) }} /> : null}
            <AttachmentGallery attachments={item.attachments} />
            {canWorkItems ? <div style={{ fontSize: 12, color: "var(--text2)", marginBottom: 10 }}>{t.itemAutosave}</div> : null}
            {canReorder && shownItems.length > 1 ? <div style={{ fontSize: 11.5, color: "var(--text3)", marginBottom: 8 }}>{t.dragItem}</div> : null}
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {shownItems.map((row, index) => (
                <div
                  key={row.id}
                  style={{ display: "flex", alignItems: "flex-start", gap: 8, opacity: dragFrom === index ? 0.55 : 1 }}
                  onDragOver={(event) => { if (canReorder) event.preventDefault(); }}
                  onDrop={() => void dropItem(index)}
                >
                  {canReorder ? <span
                    draggable
                    role="button"
                    aria-label={t.dragItem}
                    title={t.dragItem}
                    style={{ cursor: "grab", color: "var(--text3)", fontSize: 14, lineHeight: 1, paddingTop: 14, userSelect: "none" }}
                    onDragStart={(event: DragEvent<HTMLSpanElement>) => {
                      event.dataTransfer.effectAllowed = "move";
                      setDragFrom(index);
                    }}
                    onDragEnd={() => setDragFrom(null)}
                  >⋮⋮</span> : null}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <ChecklistItemEditor
                      key={row.id}
                      row={row}
                      users={users}
                      editable={canWorkItems}
                      showAttachmentBox={canManage && item.kind === "checklist"}
                      save={(input) => updateItem(id, row.id, input)}
                    />
                  </div>
                </div>
              ))}
            </div>
            {item.completedAt ? <div style={{ fontSize: 12.5, color: "var(--text2)", marginTop: 12 }}>{t.completedMeta.replace("{when}", item.completedAt).replace("{name}", item.completedBy || "–")}</div> : null}
          </div>
          {canWorkItems ? <>
            <div className="cb" style={{ borderTop: "1px solid var(--border)" }}>
              <label className="field-lbl" style={{ marginBottom: 6 }}>{t.comment}</label>
              <textarea className="field-input" style={{ minHeight: 60, resize: "vertical" }} value={comment} onChange={(event) => setComment(event.target.value)} />
              {!allItemsResolved ? <div style={{ marginTop: 8, fontSize: 12, color: "var(--danger, #b42318)" }}>{t.resolveAllItems}</div> : null}
            </div>
            <div className="cb" style={{ borderTop: "1px solid var(--border)", display: "flex", gap: 10 }}>
              <button type="button" className="btn btn-primary" disabled={busy || !allItemsResolved} onClick={() => void complete()}>{t.complete}</button>
              {canManage && item.origin === "original" ? <Link href={`/tasks/checklists/${id}/edit`} className="btn btn-ghost">{t.edit}</Link> : null}
            </div>
          </> : canManage && item.origin === "original" ? <div className="cb" style={{ borderTop: "1px solid var(--border)" }}><Link href={`/tasks/checklists/${id}/edit`} className="btn btn-ghost">{t.edit}</Link></div> : null}
        </div>
      </div>
      <div>
        <div className="card">
          <div className="ch"><div className="ct">{t.history}</div></div>
          <div className="cb">
            {item.completions.length ? item.completions.map((row) => (
              <div key={row.id} className="todo">
                <div className="todo-cb done">✓</div>
                <div className="todo-t">{row.author}</div>
                <div className="todo-dept">{row.date}</div>
              </div>
            )) : <div style={{ fontSize: 12, color: "var(--text3)" }}>{t.noHistory}</div>}
          </div>
          <div className="cb" style={{ borderTop: "1px solid var(--border)" }}>
            <Link href="/settings/activity-log" style={{ color: "var(--accent)", fontSize: 12, fontWeight: 600 }}>{t.fullLog}</Link>
          </div>
        </div>
      </div>
    </div>
  </Shell>;
}
