ALTER TYPE "public"."context_publication_mode" RENAME VALUE 'forgejo_review' TO 'forge_review';--> statement-breakpoint
ALTER TYPE "public"."forgejo_connection_status" RENAME TO "git_forge_connection_status";--> statement-breakpoint
ALTER TYPE "public"."forgejo_webhook_delivery_status" RENAME TO "git_forge_webhook_delivery_status";--> statement-breakpoint
ALTER TYPE "public"."forgejo_error_code" RENAME TO "git_forge_error_code";--> statement-breakpoint
ALTER TYPE "public"."git_forge_error_code" RENAME VALUE 'forgejo_credential_revoked' TO 'git_forge_credential_revoked';--> statement-breakpoint
ALTER TYPE "public"."git_forge_error_code" RENAME VALUE 'forgejo_rate_limited' TO 'git_forge_rate_limited';--> statement-breakpoint
ALTER TYPE "public"."git_forge_error_code" RENAME VALUE 'forgejo_unavailable' TO 'git_forge_unavailable';--> statement-breakpoint
ALTER TYPE "public"."git_forge_error_code" RENAME VALUE 'forgejo_invalid_webhook_signature' TO 'git_forge_invalid_webhook_signature';--> statement-breakpoint
ALTER TYPE "public"."git_forge_error_code" RENAME VALUE 'forgejo_invalid_webhook_payload' TO 'git_forge_invalid_webhook_payload';--> statement-breakpoint
ALTER TYPE "public"."git_forge_error_code" ADD VALUE 'git_forge_permission_denied';--> statement-breakpoint
ALTER TYPE "public"."git_forge_error_code" ADD VALUE 'git_forge_webhook_blocked';--> statement-breakpoint
ALTER TABLE "forgejo_connections" RENAME TO "git_forge_connections";--> statement-breakpoint
ALTER TABLE "forgejo_webhook_deliveries" RENAME TO "git_forge_webhook_deliveries";--> statement-breakpoint
ALTER TABLE "git_forge_connections" DROP CONSTRAINT "forgejo_connection_provider_valid";--> statement-breakpoint
ALTER TABLE "git_forge_connections" ADD CONSTRAINT "git_forge_connection_provider_valid" CHECK ("provider" in ('forgejo', 'gitlab'));--> statement-breakpoint
ALTER INDEX "forgejo_connection_workspace_managed_unique" RENAME TO "git_forge_connection_workspace_managed_unique";--> statement-breakpoint
ALTER TABLE "git_forge_connections" RENAME CONSTRAINT "forgejo_connection_account_id_positive" TO "git_forge_connection_account_id_positive";--> statement-breakpoint
ALTER TABLE "git_forge_connections" RENAME CONSTRAINT "forgejo_connection_generation_positive" TO "git_forge_connection_generation_positive";--> statement-breakpoint
ALTER INDEX "forgejo_webhook_delivery_connection_delivery_unique" RENAME TO "git_forge_webhook_delivery_connection_delivery_unique";--> statement-breakpoint
ALTER INDEX "forgejo_webhook_delivery_pending_idx" RENAME TO "git_forge_webhook_delivery_pending_idx";--> statement-breakpoint
ALTER INDEX "forgejo_webhook_delivery_push_lookup_idx" RENAME TO "git_forge_webhook_delivery_push_lookup_idx";--> statement-breakpoint
ALTER TABLE "git_forge_webhook_deliveries" RENAME CONSTRAINT "forgejo_webhook_delivery_attempts_nonnegative" TO "git_forge_webhook_delivery_attempts_nonnegative";--> statement-breakpoint
ALTER TABLE "git_forge_webhook_deliveries" RENAME CONSTRAINT "forgejo_webhook_delivery_checksum_valid" TO "git_forge_webhook_delivery_checksum_valid";--> statement-breakpoint
ALTER TABLE "repository_connections" RENAME COLUMN "forgejo_connection_id" TO "git_forge_connection_id";--> statement-breakpoint
ALTER TABLE "repository_connections" RENAME COLUMN "pending_forgejo_connection_id" TO "pending_git_forge_connection_id";--> statement-breakpoint
ALTER TABLE "repository_connections" RENAME CONSTRAINT "repository_connection_forgejo_metadata_complete" TO "repository_connection_git_forge_metadata_complete";--> statement-breakpoint
ALTER TABLE "context_reviews" RENAME COLUMN "forgejo_connection_id" TO "git_forge_connection_id";
