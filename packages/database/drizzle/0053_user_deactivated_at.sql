ALTER TABLE "users" ADD COLUMN "deactivated_at" timestamp with time zone;
ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;
