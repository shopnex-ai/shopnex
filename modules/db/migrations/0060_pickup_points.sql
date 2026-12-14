ALTER TABLE "carrier_services" ADD COLUMN "pickup_points_url" text;--> statement-breakpoint
ALTER TABLE "order_shipping_lines" ADD COLUMN "pickup_point" jsonb;