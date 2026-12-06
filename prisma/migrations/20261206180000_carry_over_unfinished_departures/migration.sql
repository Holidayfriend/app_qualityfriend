ALTER TABLE "hotel_tenants"
  ADD COLUMN "carry_over_unfinished_departures" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "housekeeping_room_assignments"
  ADD COLUMN "carried_over" BOOLEAN NOT NULL DEFAULT false;
