const saveCopy = {
  en: "You are offline. This change was not saved.",
  de: "Sie sind offline. Diese Änderung wurde nicht gespeichert.",
  it: "Sei offline. Questa modifica non è stata salvata.",
} as const;

const bannerCopy = {
  en: "You are offline. This is the last opened housekeeping, to-dos, or knowledge chat. Changes cannot be saved.",
  de: "Sie sind offline. Das sind die zuletzt geöffneten Daten von Housekeeping, Aufgaben oder Wissens-Chat. Änderungen können nicht gespeichert werden.",
  it: "Sei offline. Questi sono gli ultimi dati aperti di housekeeping, attività o chat conoscenza. Le modifiche non possono essere salvate.",
} as const;

export type OfflineLocale = keyof typeof saveCopy;

export function isOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function offlineSaveMessage(locale: OfflineLocale) {
  return saveCopy[locale];
}

export function offlineBannerMessage(locale: OfflineLocale) {
  return bannerCopy[locale];
}

export function isOfflineReadPath(pathname: string) {
  return pathname === "/housekeeping" || pathname.startsWith("/housekeeping/")
    || pathname === "/tasks" || pathname.startsWith("/tasks/")
    || pathname === "/ai-assistant" || pathname.startsWith("/ai-assistant/");
}

export async function clearOfflineReadCache() {
  if (typeof window === "undefined") return;
  if ("caches" in window) {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("qf-read-")).map((key) => caches.delete(key)));
  }
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  registration?.active?.postMessage({ type: "logout" });
  navigator.serviceWorker.controller?.postMessage({ type: "logout" });
}

export function rememberOfflineUser(id: string) {
  if (!id || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const message = { type: "user", id };
  navigator.serviceWorker.controller?.postMessage(message);
  navigator.serviceWorker.ready.then((registration) => registration.active?.postMessage(message)).catch(() => undefined);
}
