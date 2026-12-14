ALTER TABLE "shops" ADD COLUMN "checkout_phone" text DEFAULT 'optional' NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "checkout_company" text DEFAULT 'optional' NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "checkout_address2" text DEFAULT 'optional' NOT NULL;