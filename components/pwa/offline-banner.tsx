"use client";

import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n-provider";
import { isOfflineReadPath, offlineBannerMessage } from "../../lib/pwa/offline";

export function OfflineBanner({ pathname }: { pathname: string }) {
  const { locale } = useI18n();
  const [offline, setOffline] = useState(false);
  const visible = offline && isOfflineReadPath(pathname);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    if (!isOfflineReadPath(pathname) || !navigator.onLine) return;
    const url = `${pathname}${window.location.search}`;
    fetch(url, { headers: { Accept: "text/html" }, cache: "no-store" }).catch(() => undefined);
  }, [pathname]);

  if (!visible) return null;
  return <p role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-[12.5px] font-semibold text-amber-950 lg:px-7">{offlineBannerMessage(locale)}</p>;
}
