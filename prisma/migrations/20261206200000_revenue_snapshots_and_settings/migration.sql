ALTER TABLE "competitor_settings" ADD COLUMN IF NOT EXISTS "price_horizon_days" INTEGER NOT NULL DEFAULT 14;
ALTER TABLE "competitor_settings" ADD COLUMN IF NOT EXISTS "min_stars" INTEGER;
ALTER TABLE "competitor_settings" ADD COLUMN IF NOT EXISTS "promotion_dates" JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS "revenue_day_snapshots" (
  "id" UUID NOT NULL,
  "hotel_tenant_id" UUID NOT NULL,
  "snapshot_date" DATE NOT NULL,
  "stay_date" DATE NOT NULL,
  "occupied_rooms" INTEGER NOT NULL,
  "capacity" INTEGER NOT NULL,
  "own_rate" DECIMAL(14,2),
  "competitor_median" DECIMAL(14,2),
  "competitor_count" INTEGER NOT NULL DEFAULT 0,
  "competitor_sold_out" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "revenue_day_snapshots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "revenue_day_snapshots_hotel_tenant_id_fkey" FOREIGN KEY ("hotel_tenant_id") REFERENCES "hotel_tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "revenue_day_snapshots_hotel_tenant_id_snapshot_date_stay_date_key"
  ON "revenue_day_snapshots"("hotel_tenant_id", "snapshot_date", "stay_date");
CREATE INDEX IF NOT EXISTS "revenue_day_snapshots_hotel_tenant_id_snapshot_date_idx"
  ON "revenue_day_snapshots"("hotel_tenant_id", "snapshot_date");
