"use client";

import Image from "next/image";
import { NotificationDropdown } from "./notification-dropdown";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n/i18n-provider";
import { LanguageSwitcher } from "../i18n/language-switcher";
import { aiApiSettingsMessages, moduleNavigationMessages, roleLevelNames, type Locale } from "../../lib/i18n/dictionaries";
import { formatHotelLongDate, hotelLocalHour } from "../../lib/hotel/clock";
import { forecastMessages } from "../../lib/i18n/forecast-messages";
import { InstallPrompt } from "../pwa/install-prompt";
import { NotificationOptIn } from "../pwa/notification-opt-in";
import { OfflineBanner } from "../pwa/offline-banner";
import { clearOfflineReadCache, isOffline, rememberOfflineUser } from "../../lib/pwa/offline";

type AppShellProps = { activeItem: string; children: ReactNode; pageTitle?: string };
type ShellUser = { id?: string; first_name: string; last_name: string; role: string; role_names?: Record<"en" | "de" | "it", string>; language: "EN" | "DE" | "IT"; hotel_name_en: string; hotel_name_de: string; hotel_name_it: string; time_zone?: string; hotel_language?: string; allowed_modules: string[]; ai_key_configured?: boolean; repairs_open?: number; tasks_open?: number };

const CACHE_KEY = "qf-shell-user";
let memoryUser: ShellUser | null = null;

function readCachedUser(): ShellUser | null {
  if (memoryUser) return memoryUser;
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    memoryUser = JSON.parse(raw) as ShellUser;
    return memoryUser;
  } catch {
    return null;
  }
}

function writeCachedUser(user: ShellUser | null) {
  memoryUser = user;
  if (typeof window === "undefined") return;
  try {
    if (user) sessionStorage.setItem(CACHE_KEY, JSON.stringify(user));
    else sessionStorage.removeItem(CACHE_KEY);
  } catch { /* Ignore quota/private-mode storage failures. */ }
}

export function AppShell({ activeItem, children, pageTitle }: AppShellProps) {
  const { dictionary, locale, setLocale } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const n = dictionary.navigation;
  const d = dictionary.dashboard;
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [selectedItem, setSelectedItem] = useState(activeItem);
  // Keep the server render and the browser's first render identical. Reading
  // sessionStorage here would render user-specific navigation only in the
  // browser and cause React hydration error #418.
  const [currentUser, setCurrentUser] = useState<ShellUser | null>(null);
  const [nowHour, setNowHour] = useState<number | null>(null);
  const [today, setToday] = useState("");
  const localeRef = useRef(locale);
  const pendingLocale = useRef<Locale | null>(null);
  localeRef.current = locale;

  useEffect(() => { setSelectedItem(activeItem); }, [activeItem]);

  useEffect(() => {
    const tick = () => {
      setNowHour(hotelLocalHour(currentUser?.time_zone));
      setToday(formatHotelLongDate(new Date(), locale, currentUser?.time_zone));
    };
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, [currentUser?.time_zone, locale]);

  useEffect(() => {
    const openMore = () => setMobileMoreOpen(true);
    window.addEventListener("qf-open-mobile-more", openMore);
    return () => window.removeEventListener("qf-open-mobile-more", openMore);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadUser() {
      const cachedUser = readCachedUser();
      if (cachedUser && !cancelled) setCurrentUser(cachedUser);
      try {
        const response = await fetch("/api/me", { cache: "no-store" });
        if (!response.ok) {
          if (response.status === 503 || isOffline()) {
            if (!cancelled && !readCachedUser()) router.replace("/login");
            return;
          }
          writeCachedUser(null);
          await clearOfflineReadCache();
          if (!cancelled) router.replace("/login");
          return;
        }
        let user = await response.json() as ShellUser;
        if (pendingLocale.current) user = { ...user, language: pendingLocale.current.toUpperCase() as ShellUser["language"] };
        writeCachedUser(user);
        if (user.id) rememberOfflineUser(user.id);
        if (cancelled) return;
        setCurrentUser(user);
        const nextLocale = user.language.toLowerCase();
        if ((nextLocale === "en" || nextLocale === "de" || nextLocale === "it") && nextLocale !== localeRef.current) setLocale(nextLocale);
      } catch {
        if (!cancelled && !readCachedUser()) router.replace("/login");
      }
    }
    void loadUser();
    const refresh = () => { void loadUser(); };
    window.addEventListener("qf-shell-refresh", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("qf-shell-refresh", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [pathname, router, setLocale]);

  async function changeLanguage(next: Locale) {
    if (next === locale) return;
    const previous = locale;
    pendingLocale.current = next;
    setLocale(next);
    setCurrentUser((user) => {
      if (!user) return user;
      const updated = { ...user, language: next.toUpperCase() as ShellUser["language"] };
      writeCachedUser(updated);
      return updated;
    });
    try {
      const response = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language: next }),
      });
      if (!response.ok) throw new Error();
    } catch {
      if (pendingLocale.current !== next) return;
      setLocale(previous);
      setCurrentUser((user) => {
        if (!user) return user;
        const updated = { ...user, language: previous.toUpperCase() as ShellUser["language"] };
        writeCachedUser(updated);
        return updated;
      });
    } finally {
      if (pendingLocale.current === next) pendingLocale.current = null;
    }
  }

  useEffect(() => {
    let active = true;
    async function refreshChatStatus() {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch("/api/chat/status", { cache: "no-store" });
        if (!response.ok || !active) return;
        const data = await response.json();
        const button = document.querySelector<HTMLButtonElement>("button[data-chat-button='true']");
        if (button) button.dataset.unread = data.unreadCount > 0 ? String(Math.min(data.unreadCount, 99)) : "";
      } catch { /* The normal authentication flow handles disconnected sessions. */ }
    }
    void refreshChatStatus();
    const timer = window.setInterval(refreshChatStatus, 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const fullName = currentUser ? `${currentUser.first_name} ${currentUser.last_name}` : "";
  const initials = currentUser ? `${currentUser.first_name[0] ?? ""}${currentUser.last_name[0] ?? ""}`.toUpperCase() : "";
  const hotelName = currentUser ? currentUser[locale === "de" ? "hotel_name_de" : locale === "it" ? "hotel_name_it" : "hotel_name_en"] : "";
  const greetingLabel = nowHour === null ? "" : nowHour < 12 ? d.greetingMorning : nowHour < 18 ? d.greetingAfternoon : d.greetingEvening;
  const greeting = currentUser?.first_name ? `${greetingLabel}${greetingLabel ? ", " : ""}${currentUser.first_name}` : greetingLabel;
  const roleName = currentUser ? currentUser.role_names?.[locale] ?? roleLevelNames[locale][currentUser.role as keyof typeof roleLevelNames.en] ?? currentUser.role : "";
  const moduleNavigation = moduleNavigationMessages[locale];
  const chatLayout = activeItem === "chat";
  const mobileNav = d.mobileNav;
  const mobileNavigation = [
    ["dashboard", "🏠", mobileNav.start],
    ["tasks", "✅", mobileNav.tasks],
    ["housekeeping", "🧹", mobileNav.housekeeping],
    ["ai", "✨", mobileNav.chat],
  ].filter(([id]) => id === "dashboard" || (id === "ai" ? canShow("ai") || canShow("chat") : canShow(id)));
  const groups = [
    { title: n.overview, items: [["dashboard", "🏠", n.dashboard, ""], ["ai", "✨", n.aiAssistant, n.new]] },
    { title: n.operations, items: [["handovers", "🤝", n.handovers, ""], ["tasks", "✅", n.tasks, currentUser?.tasks_open ? String(Math.min(currentUser.tasks_open, 99)) : ""], ["housekeeping", "🧹", n.housekeeping, ""], ["repairs", "🔧", n.repairs, currentUser?.repairs_open ? String(Math.min(currentUser.repairs_open, 99)) : ""], ["notes", "📝", n.notes, ""]] },
    { title: n.staff, items: [["schedule", "📅", n.schedule, ""], ["recruiting", "🔍", n.recruiting, ""], ["manuals", "📖", n.manuals, ""]] },
    { title: n.strategy, items: [["revenue", "🎯", forecastMessages[locale].title, ""]] },
    { title: n.administration, items: [["settings", "⚙️", n.settings, ""]] },
  ].map((group) => ({ ...group, items: group.items.filter(([id]) => canShow(id)) }));

  function navigate(id: string) {
    setSelectedItem(id);
    setMenuOpen(false);
    setMobileMoreOpen(false);
    if (id === "settings") router.push("/settings");
    else if (id === "mcp") router.push("/settings/mcp");
    else if (id === "chat") router.push("/chat");
    else if (id === "revenue") router.push("/revenue");
    else if (id === "ai") router.push("/ai-assistant");
    else if (id === "schedule") {
      const canPlan = currentUser?.role === "ADMIN" || (currentUser?.allowed_modules ?? []).includes("schedule");
      router.push(canPlan ? "/schedule" : "/schedule/own");
    }
    else router.push(`/${id}`);
  }

  function canShow(id: string) {
    if (!currentUser) return false;
    if (currentUser.role === "ADMIN") return true;
    if (id === "notes" || id === "manuals" || id === "repairs" || id === "handovers" || id === "tasks" || id === "schedule") return true;
    const modules = currentUser.allowed_modules;
    if (id === "housekeeping") return modules.includes("housekeeping") || modules.includes("housekeeper");
    if (id === "revenue") return modules.includes("revenue");
    return modules.includes(id === "ai" ? "aiAssistant" : id);
  }

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/logout", { method: "POST" });
    } finally {
      writeCachedUser(null);
      await clearOfflineReadCache();
      router.replace("/login");
      router.refresh();
    }
  }

  useEffect(() => {
    const activeKey = pathname === "/settings/activity-log" ? "activityLog" : pathname === "/settings/recycle-bin" ? "recycleBin" : pathname === "/revenue" || pathname.startsWith("/revenue/") || pathname === "/budget" || pathname === "/my-prices" || pathname.startsWith("/competitors") ? "revenue" : activeItem === "ai" ? "aiAssistant" : activeItem;
    const allowed = currentUser?.allowed_modules ?? [];
    const canViewActive = pathname === "/settings/ai-keys" || currentUser?.role === "ADMIN" || allowed.includes(activeKey) || activeKey === "notes" || activeKey === "manuals" || activeKey === "repairs" || activeKey === "handovers" || activeKey === "tasks" || activeKey === "schedule" || (activeKey === "housekeeping" && allowed.includes("housekeeper"));
    if (currentUser && !canViewActive) router.replace("/access-denied");
    const chatButton = document.querySelector<HTMLButtonElement>(`button[aria-label="${moduleNavigation.chat}"]`);
    if (chatButton) { chatButton.dataset.chatButton = "true"; chatButton.hidden = !(currentUser?.role === "ADMIN" || currentUser?.allowed_modules.includes("chat")); }
  }, [activeItem, currentUser, moduleNavigation.chat, pathname, router]);

  return <div className={`qf-app-shell ${chatLayout ? "qf-chat-shell h-dvh overflow-hidden" : "min-h-screen"} bg-[var(--qf-background)] lg:flex`}>
    {menuOpen ? <button aria-label="Close menu" className="fixed inset-0 z-40 cursor-pointer bg-black/40 lg:hidden" onClick={() => setMenuOpen(false)} /> : null}
    <aside className={`fixed inset-y-0 left-0 z-50 flex w-[220px] flex-col overflow-y-auto bg-[var(--qf-navy)] text-white transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${menuOpen ? "translate-x-0" : "-translate-x-full"}`}>
      <div className="flex items-center gap-2 border-b border-white/[.07] px-[18px] pb-4 pt-5"><div className="rounded-md bg-white p-px"><Image src="/logo-icon.png" alt="" width={20} height={20} className="h-5 w-5 rounded object-contain" /></div><div className="min-w-0"><p className="qf-nav-hotel truncate text-[13.5px] font-medium leading-tight">{hotelName || "QualityFriend"}</p><p className="mt-0.5 text-[9px] font-normal leading-tight text-white/35">{dictionary.common.brandSubtitle}</p></div></div>
      <nav className="flex-1 py-1">{groups.map((group) => <div key={group.title} className="px-2.5 pb-1 pt-3.5"><p className="qf-nav-section px-2 pb-[7px] text-[10px] font-semibold uppercase tracking-[1.2px] text-white/30">{group.title}</p>{group.items.map(([id, icon, label, badge]) => { const active = id === "revenue" ? pathname === "/revenue" || pathname.startsWith("/revenue/") || pathname === "/budget" || pathname === "/my-prices" || pathname.startsWith("/competitors") : selectedItem === id; return <button key={id} type="button" onClick={() => navigate(id)} className={`mb-px flex w-full cursor-pointer items-center gap-2 whitespace-nowrap rounded-[7px] px-3 py-1.5 text-left text-[13.5px] font-normal leading-none transition ${active ? "bg-[var(--qf-accent)] text-white" : "text-white/60 hover:bg-[var(--qf-navy-hover)] hover:text-white"}`}><span className="qf-nav-ic w-[18px] shrink-0 text-center text-[15px]">{icon}</span><span className="flex-1 text-[13.5px] font-normal">{label}</span>{badge ? <span className={`qf-nav-badge shrink-0 rounded-full px-1.5 py-px text-[10.5px] font-normal text-white ${badge === n.new ? "bg-[#7c3aed]" : id === "repairs" || id === "tasks" || badge === "2" ? "bg-[var(--qf-danger)]" : "bg-[#d97706]"}`}>{badge}</span> : null}</button>; })}</div>)}</nav>
      <div className="border-t border-white/[.07] p-2.5"><button type="button" onClick={() => { setMenuOpen(false); router.push("/settings/account"); }} aria-label={`${fullName} account settings`} className="flex w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-[10px] font-normal transition hover:bg-[var(--qf-navy-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--qf-accent)]"><div className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-[var(--qf-accent)] text-[10px] font-medium">{initials || "·"}</div><div className="min-w-0 flex-1"><p className="truncate text-[10px] font-normal text-white/85">{fullName || "…"}</p><p className="text-[9px] font-normal text-white/35">{roleName || "…"}</p></div><span aria-hidden className="text-[10px] text-white/30">›</span></button></div>
    </aside>
    {mobileMoreOpen ? <section className="fixed inset-x-0 bottom-[calc(68px+env(safe-area-inset-bottom))] top-14 z-30 overflow-y-auto bg-[var(--qf-background)] p-4 lg:hidden" aria-label={d.tiles.more}>
      {groups.slice(1).map((group) => {
        const items = group.items.filter(([id]) => !["tasks", "housekeeping"].includes(id));
        if (!items.length) return null;
        return <div key={group.title} className="mb-4"><h2 className="mb-2 text-[11px] font-bold uppercase tracking-[.5px] text-[var(--qf-text-muted)]">{group.title}</h2><div className="overflow-hidden rounded-[10px] border border-[var(--qf-border)] bg-white shadow-[var(--qf-shadow)]">{items.map(([id, icon, label, badge]) => <button key={id} type="button" onClick={() => navigate(id)} className="flex min-h-14 w-full cursor-pointer items-center gap-3 border-b border-[var(--qf-border)] px-4 text-left last:border-b-0"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--qf-background)] text-base">{icon}</span><span className="min-w-0 flex-1 text-[13px] font-semibold">{label}</span>{badge ? <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--qf-danger)] px-1 text-[10px] font-bold leading-none text-white">{badge}</span> : null}<span className="text-lg text-[var(--qf-text-light)]">›</span></button>)}</div></div>;
      })}
    </section> : null}
    <nav aria-label="Mobile navigation" className="qf-mobile-nav fixed inset-x-0 bottom-0 z-40 flex overflow-hidden border-t border-[var(--qf-border)] bg-white/95 px-1 pt-2 pb-[calc(8px+env(safe-area-inset-bottom))] backdrop-blur-xl lg:hidden">
      {mobileNavigation.map(([id, icon, label]) => <button key={id} type="button" onClick={() => navigate(id)} className={`flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 overflow-hidden border-0 bg-transparent px-0 text-[8px] font-semibold ${!mobileMoreOpen && selectedItem === id ? "text-[var(--qf-accent)]" : "text-[var(--qf-text-light)]"}`}><span aria-hidden className="block text-center text-[19px] leading-none">{icon}</span><span className="block w-full whitespace-nowrap text-center leading-tight">{label}</span></button>)}
      <button type="button" onClick={() => setMobileMoreOpen(true)} className={`flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 overflow-hidden border-0 bg-transparent px-0 text-[8px] font-semibold ${mobileMoreOpen ? "text-[var(--qf-accent)]" : "text-[var(--qf-text-light)]"}`}><span aria-hidden className="block text-center text-[19px] leading-none">⋯</span><span className="block w-full whitespace-nowrap text-center leading-tight">{d.tiles.more}</span></button>
    </nav>
    <div className="qf-main min-w-0 max-w-full flex-1">
      <div className="sticky top-0 z-30">
      {currentUser && currentUser.ai_key_configured === false && pathname !== "/settings/ai-keys" ? (
        <button
          type="button"
          onClick={() => router.push("/settings/ai-keys")}
          className="flex w-full cursor-pointer items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-left lg:px-7"
        >
          <span className="text-[12.5px] font-semibold text-amber-900">{aiApiSettingsMessages[locale].missingKeyBanner}</span>
          <span className="shrink-0 text-[12px] font-bold text-amber-800">{aiApiSettingsMessages[locale].missingKeyAction} →</span>
        </button>
      ) : null}
      <OfflineBanner pathname={pathname} />
      <InstallPrompt />
      <NotificationOptIn />
      <header className="flex min-h-14 items-center gap-3 border-b border-[var(--qf-border)] bg-white px-4 lg:px-7"><div className="min-w-0"><p className="truncate text-[16px] font-bold">{pageTitle || greeting}</p><p className="text-[11px] text-[var(--qf-text-muted)] sm:hidden">{today}</p></div><p className="hidden text-[13px] text-[var(--qf-text-muted)] sm:block">{today}</p><div className="ml-auto flex items-center gap-2"><LanguageSwitcher iconOnly locale={locale} onLocaleChange={(next) => void changeLanguage(next)} /><button type="button" onClick={() => navigate("chat")} aria-label={moduleNavigation.chat} title={moduleNavigation.chat} className="flex h-11 w-11 shrink-0 cursor-pointer lg:h-9 lg:w-9 items-center justify-center rounded-lg border border-[var(--qf-border)] bg-white text-base transition hover:border-[var(--qf-accent)] hover:bg-[var(--qf-accent-soft)]">💬</button><NotificationDropdown /><button type="button" onClick={() => void logout()} disabled={loggingOut} aria-label={dictionary.common.logout} title={dictionary.common.logout} className="flex h-11 w-11 shrink-0 cursor-pointer lg:h-9 lg:w-9 items-center justify-center rounded-lg border border-[var(--qf-border)] bg-white text-[var(--qf-text-muted)] transition hover:border-red-300 hover:bg-red-50 hover:text-red-600 disabled:cursor-wait disabled:opacity-50"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4"/><path d="m15 8 4 4-4 4"/><path d="M19 12H9"/></svg></button></div></header>
      </div>
      {children}</div>
  </div>;
}
