"use client";

import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n-provider";

type InstallEvent = Event & { prompt: () => Promise<void> };

const copy = {
  en: { install: "Install app", ios: "On iPhone, tap Share, then Add to Home Screen." },
  de: { install: "App installieren", ios: "Auf dem iPhone auf Teilen tippen und dann Zum Home-Bildschirm." },
  it: { install: "Installa l’app", ios: "Su iPhone, tocca Condividi e poi Aggiungi a Home." },
} as const;

function iosDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function standaloneApp() {
  return window.matchMedia("(display-mode: standalone)").matches || ("standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
}

export function InstallPrompt() {
  const { locale } = useI18n();
  const t = copy[locale];
  const [prompt, setPrompt] = useState<InstallEvent | null>(null);
  const [ios, setIos] = useState(false);

  useEffect(() => {
    if (standaloneApp()) return;
    if (iosDevice()) {
      setIos(true);
      return;
    }
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  if (ios) return <div className="border-b border-[var(--qf-border)] bg-white px-4 py-2.5 lg:px-7"><p className="text-[12.5px] font-medium text-[var(--qf-text)]">{t.ios}</p></div>;
  if (!prompt) return null;
  return <div className="border-b border-[var(--qf-border)] bg-white px-4 py-2.5 lg:px-7">
    <button type="button" onClick={() => void prompt.prompt()} className="inline-flex min-h-11 cursor-pointer items-center rounded-lg bg-[var(--qf-navy)] px-3 text-[12.5px] font-semibold text-white">{t.install}</button>
  </div>;
}
