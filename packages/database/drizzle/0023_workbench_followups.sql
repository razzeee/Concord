CREATE TABLE "workbench_issue_links" (
	"thread_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"source_generation" integer NOT NULL,
	"number" integer NOT NULL,
	"linked_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workbench_issue_links_thread_id_connection_id_source_generation_number_pk" PRIMARY KEY("thread_id","connection_id","source_generation","number")
);
--> statement-breakpoint
CREATE TABLE "workbench_watches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"target" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"next_check_at" timestamp with time zone DEFAULT now(),
	"outcome" text,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "workbench_issue_links" ADD CONSTRAINT "workbench_issue_links_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_issue_links" ADD CONSTRAINT "workbench_issue_links_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_issue_links" ADD CONSTRAINT "workbench_issue_links_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_watches" ADD CONSTRAINT "workbench_watches_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_watches" ADD CONSTRAINT "workbench_watches_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workbench_watches_due" ON "workbench_watches" USING btree ("next_check_at") WHERE "workbench_watches"."delivered_at" is null;