CREATE TABLE "push_subscriptions" (
  "id" UUID NOT NULL,
  "hotel_tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "user_agent" VARCHAR(255),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "push_subscriptions"("endpoint");
CREATE INDEX "push_subscriptions_hotel_tenant_id_user_id_idx" ON "push_subscriptions"("hotel_tenant_id", "user_id");

ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_hotel_tenant_id_user_id_fkey" FOREIGN KEY ("hotel_tenant_id", "user_id") REFERENCES "users"("hotel_tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
