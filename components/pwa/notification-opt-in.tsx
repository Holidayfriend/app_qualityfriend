"use client";

import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n-provider";

const copy = {
  en: {
    enable: "Turn on notifications",
    working: "Waiting for permission…",
    on: "Notifications are on for this device. Alerts are not sent yet.",
    denied: "Notifications are blocked. Allow them in the browser settings for this site.",
    ios: "On iPhone, open QualityFriend from the home screen icon, then turn on notifications.",
    failed: "This device could not be saved for notifications.",
  },
  de: {
    enable: "Benachrichtigungen aktivieren",
    working: "Warte auf die Erlaubnis…",
    on: "Benachrichtigungen sind für dieses Gerät an. Es wird noch nichts gesendet.",
    denied: "Benachrichtigungen sind blockiert. Erlauben Sie sie in den Browsereinstellungen für diese Seite.",
    ios: "Öffnen Sie QualityFriend auf dem iPhone über das Symbol auf dem Home-Bildschirm und aktivieren Sie dann die Benachrichtigungen.",
    failed: "Dieses Gerät konnte nicht für Benachrichtigungen gespeichert werden.",
  },
  it: {
    enable: "Attiva le notifiche",
    working: "In attesa del permesso…",
    on: "Le notifiche sono attive su questo dispositivo. Non viene ancora inviato nulla.",
    denied: "Le notifiche sono bloccate. Consentile nelle impostazioni del browser per questo sito.",
    ios: "Su iPhone, apri QualityFriend dall’icona nella schermata Home, poi attiva le notifiche.",
    failed: "Impossibile salvare questo dispositivo per le notifiche.",
  },
} as const;

type Status = "hidden" | "ios" | "ready" | "working" | "on" | "denied" | "failed";

function urlBase64ToUint8Array(value: string) {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) output[index] = raw.charCodeAt(index);
  return output;
}

function iosDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function standaloneApp() {
  return window.matchMedia("(display-mode: standalone)").matches || ("standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
}

export function NotificationOptIn() {
  const { locale } = useI18n();
  const t = copy[locale];
  const [status, setStatus] = useState<Status>("hidden");
  const [publicKey, setPublicKey] = useState("");

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;
    let cancelled = false;
    if (iosDevice() && !standaloneApp()) {
      setStatus("ios");
      return;
    }
    if (Notification.permission === "denied") {
      setStatus("denied");
      return;
    }
    fetch("/api/push/subscription", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return null;
        return response.json() as Promise<{ publicKey?: string; subscribed?: boolean }>;
      })
      .then(async (result) => {
        if (cancelled || !result?.publicKey) return;
        setPublicKey(result.publicKey);
        setStatus("ready");
        const registration = await navigator.serviceWorker.getRegistration("/");
        if (!registration || cancelled) return;
        const existing = await registration.pushManager.getSubscription();
        if (!cancelled && existing && result.subscribed) setStatus("on");
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  async function enable() {
    if (!publicKey || status === "working") return;
    setStatus("working");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setStatus(permission === "denied" ? "denied" : "ready");
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration("/") ?? await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
      const json = subscription.toJSON();
      const response = await fetch("/api/push/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
      });
      setStatus(response.ok ? "on" : "failed");
    } catch {
      setStatus("failed");
    }
  }

  if (status === "hidden") return null;
  return <div className="flex flex-wrap items-center gap-3 border-b border-[var(--qf-border)] bg-white px-4 py-2.5 lg:px-7">
    {status === "ios" ? <p className="text-[12.5px] font-medium text-[var(--qf-text)]">{t.ios}</p> : null}
    {status === "denied" ? <p className="text-[12.5px] font-medium text-[var(--qf-danger)]">{t.denied}</p> : null}
    {status === "on" ? <p role="status" className="text-[12.5px] font-medium text-[var(--qf-text)]">{t.on}</p> : null}
    {status === "failed" ? <p role="alert" className="text-[12.5px] font-medium text-[var(--qf-danger)]">{t.failed}</p> : null}
    {status === "ready" || status === "working" || status === "failed" ? <button type="button" onClick={() => void enable()} disabled={status === "working"} className="inline-flex min-h-11 cursor-pointer items-center rounded-lg bg-[var(--qf-accent)] px-3 text-[12.5px] font-semibold text-white disabled:cursor-wait disabled:opacity-60">{status === "working" ? t.working : t.enable}</button> : null}
  </div>;
}
