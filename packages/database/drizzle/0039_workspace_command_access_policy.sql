CREATE TABLE "command_access_policies" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"destinations" text[] NOT NULL,
	"secret_names" text[] NOT NULL
);
--> statement-breakpoint
ALTER TABLE "command_access_policies" ADD CONSTRAINT "command_access_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;