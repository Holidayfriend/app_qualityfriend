export type ChecklistItemDraft = {
  text: string;
  valueLabel: string;
  valueUnit: string;
  valueMin: string;
  valueMax: string;
};

export type ChecklistItemValueSpec = {
  text: string;
  valueLabel: string;
  valueUnit: string;
  valueMin: number | null;
  valueMax: number | null;
};

export function emptyChecklistItemDraft(text = ""): ChecklistItemDraft {
  return { text, valueLabel: "", valueUnit: "", valueMin: "", valueMax: "" };
}

export function parseChecklistNumber(value: unknown): number | null {
  const text = String(value ?? "").trim().replace(",", ".");
  if (!text) return null;
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function normalizeRecordedValue(value: unknown): string | null {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const number = parseChecklistNumber(text);
  if (number == null) return null;
  return String(number);
}

export function orderedRange(min: number | null, max: number | null) {
  if (min != null && max != null && min > max) return { min: max, max: min };
  return { min, max };
}

export function formatTargetRange(min: number | null, max: number | null, unit: string) {
  const suffix = unit.trim() ? ` ${unit.trim()}` : "";
  if (min != null && max != null) return `${min}–${max}${suffix}`;
  if (min != null) return `≥ ${min}${suffix}`;
  if (max != null) return `≤ ${max}${suffix}`;
  return "";
}

export function valueOutOfRange(recorded: string, min: number | null, max: number | null) {
  const number = parseChecklistNumber(recorded);
  if (number == null) return false;
  if (min != null && number < min) return true;
  if (max != null && number > max) return true;
  return false;
}

export function hasChecklistValue(item: { valueLabel?: string; valueUnit?: string; valueMin?: number | null; valueMax?: number | null }) {
  return Boolean(item.valueLabel?.trim() || item.valueUnit?.trim() || item.valueMin != null || item.valueMax != null);
}

export function parseChecklistItems(value: unknown): ChecklistItemValueSpec[] {
  if (!Array.isArray(value)) return [];
  const items: ChecklistItemValueSpec[] = [];
  for (const entry of value) {
    if (items.length >= 80) break;
    if (typeof entry === "string") {
      const text = entry.trim().slice(0, 300);
      if (text) items.push({ text, valueLabel: "", valueUnit: "", valueMin: null, valueMax: null });
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const text = String(row.text ?? "").trim().slice(0, 300);
    if (!text) continue;
    const range = orderedRange(parseChecklistNumber(row.valueMin), parseChecklistNumber(row.valueMax));
    items.push({
      text,
      valueLabel: String(row.valueLabel ?? "").trim().slice(0, 120),
      valueUnit: String(row.valueUnit ?? "").trim().slice(0, 20),
      valueMin: range.min,
      valueMax: range.max,
    });
  }
  return items;
}
