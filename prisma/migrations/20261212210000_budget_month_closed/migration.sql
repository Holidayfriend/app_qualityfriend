ALTER TABLE "budget_month_summaries" ADD COLUMN IF NOT EXISTS "closed" BOOLEAN NOT NULL DEFAULT false;
