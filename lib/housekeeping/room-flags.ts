const finishedCleanliness = new Set(["CLEAN", "INSPECTED"]);
const openCleanliness = new Set(["DIRTY", "CLEANING", "UNKNOWN"]);

// Clean and inspected are the board's ready states. Both close today's job, including when nobody is assigned.
// Dirty, cleaning, and unknown reopen it. Any other value leaves the finish time alone.
export function assignmentCompletionForCleanliness(cleanliness: string): "finished" | "open" | "unchanged" {
  if (finishedCleanliness.has(cleanliness)) return "finished";
  if (openCleanliness.has(cleanliness)) return "open";
  return "unchanged";
}

export function noServiceAfterSave(input: {
  status: string | null;
  checkbox: boolean;
  previousPreference: string | null | undefined;
  nextPreference: string | null | undefined;
}) {
  const next = input.nextPreference || input.previousPreference || "DAILY";
  if (next === "NONE" || input.status === "noCleaningDesired") return true;
  return input.checkbox;
}
