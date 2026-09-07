CREATE TABLE "command_source_deliveries" (
	"request_operation_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"execution_operation_id" uuid NOT NULL,
	"descriptor_digest" text NOT NULL,
	"body_digest" text NOT NULL,
	"action" text NOT NULL,
	"state" text DEFAULT 'in_flight' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_source_delivery_digest_valid" CHECK ("command_source_deliveries"."body_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "command_source_delivery_action_valid" CHECK ("command_source_deliveries"."action" in ('prepare', 'fail') and "command_source_deliveries"."state" in ('in_flight', 'prepared', 'retryable_failure', 'rejected') and "command_source_deliveries"."request_operation_id" <> "command_source_deliveries"."execution_operation_id")
);
--> statement-breakpoint
CREATE TABLE "command_source_targets" (
	"execution_operation_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"descriptor" jsonb NOT NULL,
	"descriptor_digest" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"attempt_limit" integer DEFAULT 3 NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active_delivery_id" uuid,
	"failure_operation_id" uuid,
	"receipt" jsonb,
	"reconciliation" text DEFAULT 'pending' NOT NULL,
	"runtime_state" text DEFAULT 'unknown' NOT NULL,
	"source_cleanup" text DEFAULT 'pending' NOT NULL,
	"reconcile_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reconcile_lease_until" timestamp with time zone,
	"reconcile_generation" integer DEFAULT 0 NOT NULL,
	"reconciliation_attempts" integer DEFAULT 0 NOT NULL,
	"cleanup_attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_source_targets_failure_operation_id_unique" UNIQUE("failure_operation_id"),
	CONSTRAINT "command_source_target_ownership_unique" UNIQUE("workspace_id","execution_operation_id","descriptor_digest"),
	CONSTRAINT "command_source_target_digest_valid" CHECK ("command_source_targets"."descriptor_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "command_source_target_budget_valid" CHECK ("command_source_targets"."attempts" >= 0 and "command_source_targets"."attempts" <= "command_source_targets"."attempt_limit" and "command_source_targets"."attempt_limit" = 3 and "command_source_targets"."deadline_at" = "command_source_targets"."created_at" + interval '15 minutes'),
	CONSTRAINT "command_source_target_state_valid" CHECK ("command_source_targets"."state" in ('pending', 'preparing', 'prepared', 'failed') and (("command_source_targets"."state" = 'failed') = ("command_source_targets"."reason" is not null and "command_source_targets"."failure_operation_id" is not null)) and (("command_source_targets"."state" = 'prepared') = ("command_source_targets"."receipt" is not null))),
	CONSTRAINT "command_source_target_cleanup_valid" CHECK ("command_source_targets"."source_cleanup" in ('pending', 'completed', 'failed') and "command_source_targets"."reconciliation" in ('pending', 'completed') and "command_source_targets"."runtime_state" in ('unknown', 'existing', 'not_started') and "command_source_targets"."cleanup_attempts" >= 0 and "command_source_targets"."reconciliation_attempts" >= 0 and "command_source_targets"."reconcile_generation" >= 0)
);
--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_execution_workspace_operation_unique" UNIQUE("workspace_id","operation_id");--> statement-breakpoint
ALTER TABLE "command_source_deliveries" ADD CONSTRAINT "command_source_delivery_target_fk" FOREIGN KEY ("workspace_id","execution_operation_id","descriptor_digest") REFERENCES "public"."command_source_targets"("workspace_id","execution_operation_id","descriptor_digest") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_source_targets" ADD CONSTRAINT "command_source_target_execution_fk" FOREIGN KEY ("workspace_id","execution_operation_id") REFERENCES "public"."command_executions"("workspace_id","operation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "command_source_target_reconcile_due" ON "command_source_targets" USING btree ("reconcile_at");--> statement-breakpoint
CREATE FUNCTION command_source_identity_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'command_source_targets' THEN
    IF (NEW.workspace_id, NEW.execution_operation_id, NEW.descriptor, NEW.descriptor_digest, NEW.created_at, NEW.deadline_at, NEW.attempt_limit)
       IS DISTINCT FROM (OLD.workspace_id, OLD.execution_operation_id, OLD.descriptor, OLD.descriptor_digest, OLD.created_at, OLD.deadline_at, OLD.attempt_limit)
       OR NEW.attempts < OLD.attempts OR (OLD.state IN ('prepared', 'failed') AND NEW.state <> OLD.state)
       OR (OLD.state = 'failed' AND (NEW.reason, NEW.failure_operation_id) IS DISTINCT FROM (OLD.reason, OLD.failure_operation_id)) THEN
      RAISE EXCEPTION 'command source target identity is immutable';
    END IF;
  ELSE
    IF (NEW.request_operation_id, NEW.workspace_id, NEW.execution_operation_id, NEW.descriptor_digest, NEW.body_digest, NEW.action)
       IS DISTINCT FROM (OLD.request_operation_id, OLD.workspace_id, OLD.execution_operation_id, OLD.descriptor_digest, OLD.body_digest, OLD.action) THEN
      RAISE EXCEPTION 'command source delivery identity is immutable';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER command_source_target_immutable BEFORE UPDATE ON command_source_targets FOR EACH ROW EXECUTE FUNCTION command_source_identity_immutable();--> statement-breakpoint
CREATE TRIGGER command_source_delivery_immutable BEFORE UPDATE ON command_source_deliveries FOR EACH ROW EXECUTE FUNCTION command_source_identity_immutable();
--> statement-breakpoint
ALTER TABLE command_source_deliveries ADD CONSTRAINT command_source_delivery_action_ownership UNIQUE (workspace_id, execution_operation_id, descriptor_digest, request_operation_id);
--> statement-breakpoint
ALTER TABLE command_source_targets ADD CONSTRAINT command_source_active_delivery_fk FOREIGN KEY (workspace_id, execution_operation_id, descriptor_digest, active_delivery_id) REFERENCES command_source_deliveries (workspace_id, execution_operation_id, descriptor_digest, request_operation_id) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE command_source_targets ADD CONSTRAINT command_source_failure_delivery_fk FOREIGN KEY (workspace_id, execution_operation_id, descriptor_digest, failure_operation_id) REFERENCES command_source_deliveries (workspace_id, execution_operation_id, descriptor_digest, request_operation_id) DEFERRABLE INITIALLY DEFERRED;
