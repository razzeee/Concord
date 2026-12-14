CREATE TABLE "invitation_policy" (
  "singleton" integer PRIMARY KEY DEFAULT 1 CHECK ("singleton" = 1),
  "paused" boolean NOT NULL DEFAULT false,
  "revision" integer NOT NULL DEFAULT 0 CHECK ("revision" >= 0)
);
--> statement-breakpoint
INSERT INTO "invitation_policy" DEFAULT VALUES;
