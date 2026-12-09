"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useI18n } from "../i18n/i18n-provider";
import { hotelLocalIso, readHotelTimeZone } from "../../lib/hotel/clock";
import { periodicLastSevenDays } from "../../lib/tasks/periodic-week";
import { isOffline } from "../../lib/pwa/offline";
import type { ChecklistItemDraft } from "../../lib/checklists/item-value";
import {
  type HotelDept,
  type HotelUser,
  type PublicChecklist,
  type PublicTask,
} from "../../lib/tasks/demo-data";

export type { HotelDept, HotelUser, PublicChecklist, PublicChecklistItem, PublicTask } from "../../lib/tasks/demo-data";

type TaskInput = {
  title: string;
  assignType: "dept" | "person";
  departmentIds: string[];
  assigneeId: string;
  dueIso: string;
  note: string;
  keepAttachmentIds: string[];
  files: File[];
};

type TaskAttachmentInput = {
  keepAttachmentIds: string[];
  files: File[];
};

type ChecklistInput = {
  title: string;
  desc: string;
  items: ChecklistItemDraft[];
  assignType: "all" | "dept" | "person";
  departmentIds: string[];
  assigneeId: string;
  dueType: "once" | "recurring";
  recurrence: PublicChecklist["recurrence"];
  weekdays: string[];
  dueIso: string;
  dueTime: string;
  startIso: string;
  endIso: string;
  noEnd: boolean;
  status: PublicChecklist["status"];
  kind: "checklist" | "template";
  keepAttachmentIds: string[];
  files: File[];
};

type ChecklistItemInput = {
  state: "open" | "done" | "exception";
  comment: string;
  recordedValue: string;
  assigneeId: string;
  keepAttachmentIds: string[];
  files: File[];
};

type Ctx = {
  tasks: PublicTask[];
  checklists: PublicChecklist[];
  templates: PublicChecklist[];
  departments: HotelDept[];
  users: HotelUser[];
  canManage: boolean;
  ready: boolean;
  openCount: number;
  overdueCount: number;
  dueTodayCount: number;
  dueWeekCount: number;
  doneWeek: number;
  totalWeek: number;
  periodic: PublicChecklist[];
  saveTask: (id: string | undefined, input: TaskInput) => Promise<string | null>;
  toggleTask: (id: string, attachments?: TaskAttachmentInput) => Promise<boolean>;
  saveChecklist: (id: string | undefined, input: ChecklistInput) => Promise<string | null>;
  setChecklistStatus: (id: string, status: "active" | "archived") => Promise<boolean>;
  updateItem: (checklistId: string, itemId: string, input: ChecklistItemInput) => Promise<string | null>;
  reorderItems: (checklistId: string, itemIds: string[]) => Promise<boolean>;
  completeChecklist: (id: string, comment: string) => Promise<string | null>;
  reload: () => Promise<void>;
};

const TasksContext = createContext<Ctx | null>(null);

function todayIso() {
  return hotelLocalIso(readHotelTimeZone());
}

function weekEndIso() {
  const today = todayIso();
  const [year, month, day] = today.split("-").map(Number);
  return new Date(Date.UTC(year, (month || 1) - 1, (day || 1) + 7)).toISOString().slice(0, 10);
}

export function TasksProvider({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  const [tasks, setTasks] = useState<PublicTask[]>([]);
  const [checklists, setChecklists] = useState<PublicChecklist[]>([]);
  const [templates, setTemplates] = useState<PublicChecklist[]>([]);
  const [departments, setDepartments] = useState<HotelDept[]>([]);
  const [users, setUsers] = useState<HotelUser[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [ready, setReady] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [listRes, optRes, meRes, clRes] = await Promise.all([
        fetch(`/api/tasks?locale=${locale}`, { cache: "no-store" }),
        fetch(`/api/tasks/options?locale=${locale}`, { cache: "no-store" }),
        fetch("/api/me", { cache: "no-store" }),
        fetch(`/api/checklists?locale=${locale}`, { cache: "no-store" }),
      ]);
      const list = listRes.ok ? await listRes.json() as { tasks?: PublicTask[]; canManage?: boolean } : null;
      const opt = optRes.ok ? await optRes.json() as { departments?: HotelDept[]; users?: HotelUser[] } : null;
      const me = meRes.ok ? await meRes.json() as { role?: string; allowed_modules?: string[] } : null;
      const cl = clRes.ok ? await clRes.json() as { checklists?: PublicChecklist[]; templates?: PublicChecklist[]; canManage?: boolean } : null;
      setTasks(Array.isArray(list?.tasks) ? list.tasks : []);
      setChecklists(Array.isArray(cl?.checklists) ? cl.checklists : []);
      setTemplates(Array.isArray(cl?.templates) ? cl.templates : []);
      setDepartments(Array.isArray(opt?.departments) ? opt.departments : []);
      setUsers(Array.isArray(opt?.users) ? opt.users : []);
      setCanManage(Boolean(list?.canManage || cl?.canManage) || me?.role === "ADMIN" || Boolean(me?.allowed_modules?.includes("tasks")));
    } catch {
      setTasks([]);
      setChecklists([]);
      setTemplates([]);
    } finally {
      setReady(true);
      if (typeof window !== "undefined") window.dispatchEvent(new Event("qf-shell-refresh"));
    }
  }, [locale]);

  useEffect(() => { void reload(); }, [reload]);

  const saveTask = useCallback(async (id: string | undefined, input: TaskInput) => {
    if (isOffline()) return null;
    const form = new FormData();
    form.set("title", input.title);
    form.set("assignType", input.assignType);
    form.set("departmentIds", JSON.stringify(input.departmentIds));
    form.set("assigneeId", input.assigneeId);
    form.set("dueIso", input.dueIso);
    form.set("note", input.note);
    form.set("keepAttachmentIds", JSON.stringify(input.keepAttachmentIds));
    for (const file of input.files) form.append("files", file);
    const res = await fetch(id ? `/api/tasks/${id}?locale=${locale}` : `/api/tasks?locale=${locale}`, {
      method: id ? "PATCH" : "POST",
      body: form,
    });
    if (!res.ok) return null;
    const data = await res.json() as { task?: { id: string } };
    await reload();
    return data.task?.id ?? id ?? null;
  }, [locale, reload]);

  const toggleTask = useCallback(async (id: string, attachments?: TaskAttachmentInput) => {
    if (isOffline()) return false;
    let next: "open" | "done" = "done";
    setTasks((prev) => {
      const current = prev.find((item) => item.id === id);
      next = current?.status === "done" ? "open" : "done";
      return prev.map((item) => item.id === id ? { ...item, status: next } : item);
    });
    const form = new FormData();
    form.set("status", next);
    if (attachments) {
      form.set("keepAttachmentIds", JSON.stringify(attachments.keepAttachmentIds));
      for (const file of attachments.files) form.append("files", file);
    }
    const res = await fetch(`/api/tasks/${id}?locale=${locale}`, {
      method: "PATCH",
      body: attachments ? form : JSON.stringify({ status: next }),
      headers: attachments ? undefined : { "Content-Type": "application/json" },
    });
    if (!res.ok) {
      await reload();
      return false;
    }
    await reload();
    return true;
  }, [locale, reload]);

  const saveChecklist = useCallback(async (id: string | undefined, input: ChecklistInput) => {
    if (isOffline()) return null;
    const form = new FormData();
    form.set("title", input.title);
    form.set("desc", input.desc);
    form.set("items", JSON.stringify(input.items));
    form.set("assignType", input.assignType);
    form.set("departmentIds", JSON.stringify(input.departmentIds));
    form.set("departmentId", input.departmentIds[0] ?? "");
    form.set("assigneeId", input.assigneeId);
    form.set("dueType", input.dueType);
    form.set("recurrence", input.recurrence);
    form.set("weekdays", JSON.stringify(input.weekdays));
    form.set("dueIso", input.dueIso);
    form.set("dueTime", input.dueTime);
    form.set("startIso", input.startIso);
    form.set("endIso", input.endIso);
    form.set("noEnd", String(input.noEnd));
    form.set("status", input.status);
    form.set("kind", input.kind);
    form.set("keepAttachmentIds", JSON.stringify(input.keepAttachmentIds));
    for (const file of input.files) form.append("files", file);
    const res = await fetch(id ? `/api/checklists/${id}?locale=${locale}` : `/api/checklists?locale=${locale}`, {
      method: id ? "PATCH" : "POST",
      body: form,
    });
    if (!res.ok) return null;
    const data = await res.json() as { checklist?: { id: string } };
    await reload();
    return data.checklist?.id ?? id ?? null;
  }, [locale, reload]);

  const setChecklistStatus = useCallback(async (id: string, status: "active" | "archived") => {
    if (isOffline()) return false;
    const res = await fetch(`/api/checklists/${id}?locale=${locale}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    await reload();
    return res.ok;
  }, [locale, reload]);

  const updateItem = useCallback(async (checklistId: string, itemId: string, input: ChecklistItemInput) => {
    if (isOffline()) return "OFFLINE";
    const form = new FormData();
    form.set("itemId", itemId);
    form.set("state", input.state);
    form.set("comment", input.comment);
    form.set("recordedValue", input.recordedValue);
    form.set("assigneeId", input.assigneeId);
    form.set("keepAttachmentIds", JSON.stringify(input.keepAttachmentIds));
    for (const file of input.files) form.append("files", file);
    const res = await fetch(`/api/checklists/${checklistId}?locale=${locale}`, {
      method: "PATCH",
      body: form,
    });
    const data = await res.json().catch(() => null) as { error?: string } | null;
    if (!res.ok) return data?.error ?? "SAVE_FAILED";
    await reload();
    return null;
  }, [locale, reload]);

  const reorderItems = useCallback(async (checklistId: string, itemIds: string[]) => {
    if (isOffline()) return false;
    const res = await fetch(`/api/checklists/${checklistId}?locale=${locale}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemOrder: itemIds }),
    });
    if (!res.ok) return false;
    await reload();
    return true;
  }, [locale, reload]);

  const completeChecklist = useCallback(async (id: string, comment: string) => {
    if (isOffline()) return "OFFLINE";
    const res = await fetch(`/api/checklists/${id}?locale=${locale}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ complete: true, comment }),
    });
    const data = await res.json().catch(() => null) as { error?: string } | null;
    if (!res.ok) return data?.error ?? "SAVE_FAILED";
    await reload();
    return null;
  }, [locale, reload]);

  const today = todayIso();
  const week = weekEndIso();
  const open = tasks.filter((item) => item.status === "open");
  const overdue = open.filter((item) => item.dueIso && item.dueIso < today);
  const dueToday = open.filter((item) => item.dueIso === today);
  const dueWeek = open.filter((item) => item.dueIso && item.dueIso >= today && item.dueIso < week);
  const doneWeek = tasks.filter((item) => item.status === "done").length;
  const periodic = periodicLastSevenDays(checklists, today);

  const value = useMemo<Ctx>(() => ({
    tasks, checklists, templates, departments, users, canManage, ready,
    openCount: open.length,
    overdueCount: overdue.length,
    dueTodayCount: dueToday.length,
    dueWeekCount: dueWeek.length + overdue.length,
    doneWeek,
    totalWeek: doneWeek + open.length,
    periodic,
    saveTask, toggleTask, saveChecklist, setChecklistStatus, updateItem, reorderItems, completeChecklist, reload,
  }), [canManage, checklists, completeChecklist, departments, doneWeek, dueToday.length, dueWeek.length, open.length, overdue.length, periodic, ready, reload, reorderItems, saveChecklist, saveTask, setChecklistStatus, tasks, templates, toggleTask, updateItem, users]);

  return <TasksContext.Provider value={value}>{children}</TasksContext.Provider>;
}

export function useTasks() {
  const ctx = useContext(TasksContext);
  if (!ctx) throw new Error("useTasks");
  return ctx;
}
