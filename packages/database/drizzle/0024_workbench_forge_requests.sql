CREATE TABLE "workbench_forge_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"receipt" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workbench_forge_requests" ADD CONSTRAINT "workbench_forge_requests_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_forge_requests" ADD CONSTRAINT "workbench_forge_requests_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;