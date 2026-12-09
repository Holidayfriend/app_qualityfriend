"use client";

import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n-provider";
import { Card, DataTable, ForecastShell, Td, useForecast } from "./forecast-ui";

type LastYear = { date: string; roomsAvailable: number; roomsBooked: number; occupancyPercent: number };

type ForecastExport = {
  asOf: string;
  lastYearAsOf: string;
  from: string;
  to: string;
  nights: Array<{
    date: string;
    roomsAvailable: number;
    roomsBooked: number;
    occupancyPercent: number;
    lastYear: LastYear | null;
  }>;
};

function localeTag(locale: string) {
  return locale === "de" ? "de-DE" : locale === "it" ? "it-IT" : "en-GB";
}

function dayText(date: string, locale: string) {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString(localeTag(locale), { weekday: "short", day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

function download(payload: ForecastExport) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `forecast-${payload.from}-${payload.to}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

export function ForecastExportView() {
  const t = useForecast().exportForecast ?? {
    tab: "Export",
    title: "Nightly forecast",
    intro: "One row per night for the next 12 months: rooms available, rooms booked, occupancy, and the same night last year at this same point in time.",
    download: "Download JSON",
    loading: "Loading forecast...",
    date: "Date",
    roomsAvailable: "Rooms available",
    roomsBooked: "Rooms booked",
    occupancy: "Occupancy",
    lastYear: "Last year, same point",
    unavailable: "–",
    empty: "No forecast nights in this range.",
    loadFailed: "Could not load the forecast.",
    range: "{count} nights from {from} to {to}",
  };
  const { locale } = useI18n();
  const [data, setData] = useState<ForecastExport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/revenue/forecast", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("load");
        return response.json() as Promise<ForecastExport>;
      })
      .then((loaded) => {
        if (active) setData(loaded);
      })
      .catch(() => {
        if (active) setError(t.loadFailed);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t.loadFailed]);

  return (
    <ForecastShell activeItem="exportForecast">
      <div className="mb-3.5 flex flex-wrap items-center gap-2.5">
        <p className="min-w-[220px] flex-1 text-[12.5px] text-[var(--qf-text-muted)]">{t.intro}</p>
        <button
          type="button"
          onClick={() => data && download(data)}
          disabled={!data}
          className="cursor-pointer rounded-[7px] bg-[var(--qf-accent)] px-3.5 py-[7px] text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t.download}
        </button>
      </div>
      {error ? <p role="alert" className="mb-3.5 text-[12px] text-[#DC2626]">{error}</p> : null}
      {data ? <p className="mb-3.5 text-[12.5px] text-[var(--qf-text-muted)]">{t.range.replace("{count}", String(data.nights.length)).replace("{from}", dayText(data.from, locale)).replace("{to}", dayText(data.to, locale))}</p> : null}
      {loading ? <p className="text-[13px] text-[var(--qf-text-muted)]">{t.loading}</p> : null}
      {!loading && data && data.nights.length === 0 ? <p className="text-[13px] text-[var(--qf-text-muted)]">{t.empty}</p> : null}
      {data && data.nights.length > 0 ? (
        <Card title={t.title} flush>
          <div className="max-h-[70vh] overflow-auto">
            <DataTable headers={[{ label: t.date }, { label: t.roomsAvailable, align: "right" }, { label: t.roomsBooked, align: "right" }, { label: t.occupancy, align: "right" }, { label: t.lastYear, align: "right" }]}>
              {data.nights.map((night) => (
                <tr key={night.date} className="group">
                  <Td>{dayText(night.date, locale)}</Td>
                  <Td align="right">{night.roomsAvailable}</Td>
                  <Td align="right">{night.roomsBooked}</Td>
                  <Td align="right">{night.occupancyPercent}%</Td>
                  <Td align="right">{night.lastYear ? `${night.lastYear.roomsBooked} · ${night.lastYear.occupancyPercent}%` : t.unavailable}</Td>
                </tr>
              ))}
            </DataTable>
          </div>
        </Card>
      ) : null}
    </ForecastShell>
  );
}
