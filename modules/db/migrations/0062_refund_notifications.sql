DROP INDEX "email_deliveries_order_once_idx";--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "ref" text;--> statement-breakpoint
ALTER TABLE "order_transactions" ADD COLUMN "notify_customer" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "email_deliveries_order_once_idx" ON "email_deliveries" USING btree ("order_id","notification","to",coalesce("ref", '')) WHERE "email_deliveries"."order_id" is not null;