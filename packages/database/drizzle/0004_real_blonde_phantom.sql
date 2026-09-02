ALTER TABLE "users" ADD COLUMN "is_administrator" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspace_capabilities_valid" CHECK (
    "workspaces"."capabilities" @> ARRAY['core']::text[]
    and cardinality("workspaces"."capabilities") =
      (case when 'core' = any("workspaces"."capabilities") then 1 else 0 end) +
      (case when 'product' = any("workspaces"."capabilities") then 1 else 0 end) +
      (case when 'design' = any("workspaces"."capabilities") then 1 else 0 end) +
      (case when 'delivery' = any("workspaces"."capabilities") then 1 else 0 end)
  );