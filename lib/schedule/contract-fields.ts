export function contractHoursNumber(value: unknown) {
  if (value == null || value === "") return null;
  const hours = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(hours) ? hours : null;
}

/** Empty means "no contract". "invalid" means the planner should reject the save. */
export function parseContractDays(value: unknown): number | null | "invalid" {
  if (value == null || value === "") return null;
  const text = typeof value === "number" && Number.isInteger(value) ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^[0-7]$/.test(text)) return "invalid";
  return Number(text);
}

export function parseContractHours(value: unknown): number | null | "invalid" {
  if (value == null || value === "") return null;
  const text = typeof value === "number"
    ? String(value)
    : typeof value === "string"
      ? value.trim().replace(",", ".")
      : "";
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(text)) return "invalid";
  const hours = Number(text);
  if (hours > 80) return "invalid";
  return hours;
}
