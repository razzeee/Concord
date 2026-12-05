CREATE TABLE "workbench_message_requests" (
	"thread_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"input_hash" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"auto_title" text,
	"model_update" jsonb,
	"submission_id" text,
	CONSTRAINT "workbench_message_requests_thread_id_actor_id_request_id_pk" PRIMARY KEY("thread_id","actor_id","request_id")
);
--> statement-breakpoint
ALTER TABLE "workbench_message_requests" ADD CONSTRAINT "workbench_message_requests_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_message_requests" ADD CONSTRAINT "workbench_message_requests_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workbench_message_pending_model_idx" ON "workbench_message_requests" USING btree ("thread_id") WHERE "workbench_message_requests"."submission_id" is null and "workbench_message_requests"."model_update" is not null;
