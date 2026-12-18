CREATE TABLE "address_suggestion_settings" (
	"shop_id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"api_key" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "address_suggestion_settings" ADD CONSTRAINT "address_suggestion_settings_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;