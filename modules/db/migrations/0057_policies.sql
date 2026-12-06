ALTER TABLE "shops" ADD COLUMN "support_email" text;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "return_window_days" integer;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "hidden_policies" text[] DEFAULT '{}'::text[] NOT NULL;