CREATE TABLE "delivery_issue_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"source_generation" integer NOT NULL,
	"repository" text NOT NULL,
	"revision" text NOT NULL,
	"tag" text,
	"issue_url" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "delivery_issue_links" ADD CONSTRAINT "delivery_issue_links_workspace_id_connection_id_repository_connections_workspace_id_id_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."repository_connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_issue_revision_unique" ON "delivery_issue_links" USING btree ("workspace_id","connection_id","source_generation","revision","issue_url");
