export const checklistItemColumnSql = [
  `ALTER TABLE "hotel_checklist_items" ADD COLUMN IF NOT EXISTS "value_label" VARCHAR(120) NOT NULL DEFAULT ''`,
  `ALTER TABLE "hotel_checklist_items" ADD COLUMN IF NOT EXISTS "value_label_de" VARCHAR(120) NOT NULL DEFAULT ''`,
  `ALTER TABLE "hotel_checklist_items" ADD COLUMN IF NOT EXISTS "value_label_it" VARCHAR(120) NOT NULL DEFAULT ''`,
  `ALTER TABLE "hotel_checklist_items" ADD COLUMN IF NOT EXISTS "value_unit" VARCHAR(20) NOT NULL DEFAULT ''`,
  `ALTER TABLE "hotel_checklist_items" ADD COLUMN IF NOT EXISTS "value_min" DOUBLE PRECISION`,
  `ALTER TABLE "hotel_checklist_items" ADD COLUMN IF NOT EXISTS "value_max" DOUBLE PRECISION`,
  `ALTER TABLE "hotel_checklist_items" ADD COLUMN IF NOT EXISTS "recorded_value" VARCHAR(40) NOT NULL DEFAULT ''`,
];
