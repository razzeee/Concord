CREATE TABLE "registration_policy" (
  "singleton" integer PRIMARY KEY DEFAULT 1 CHECK ("singleton" = 1),
  "mode" text NOT NULL CHECK ("mode" IN ('closed', 'invitation-only')),
  "revision" integer NOT NULL CHECK ("revision" > 0)
);
