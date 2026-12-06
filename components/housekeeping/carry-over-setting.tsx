"use client";

import { useEffect, useState } from "react";
import type { HousekeepingMessages } from "../../lib/i18n/dictionaries";

export function CarryOverSetting({ t }: { t: HousekeepingMessages }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/housekeeping/carry-over", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        return response.json() as Promise<{ enabled: boolean }>;
      })
      .then((body) => { if (!controller.signal.aborted) setEnabled(body.enabled); })
      .catch(() => { if (!controller.signal.aborted) setEnabled(null); });
    return () => controller.abort();
  }, []);

  async function toggle(next: boolean) {
    if (saving || enabled === null) return;
    setSaving(true);
    setEnabled(next);
    try {
      const response = await fetch("/api/housekeeping/carry-over", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: next }) });
      if (!response.ok) throw new Error();
    } catch {
      setEnabled(!next);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mb-4 rounded-[10px] border border-[var(--qf-border)] bg-white px-5 py-4 shadow-[var(--qf-shadow)]">
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 accent-[var(--qf-accent)]"
          checked={enabled ?? true}
          disabled={enabled === null || saving}
          onChange={(event) => void toggle(event.target.checked)}
        />
        <span>
          <span className="block text-[13px] font-semibold">{t.carryOverDepartures}</span>
          <span className="mt-1 block text-[12px] text-[var(--qf-text-muted)]">{t.carryOverDeparturesHelp}</span>
        </span>
      </label>
    </section>
  );
}
