ALTER TABLE users ADD COLUMN suspended boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT suspended_user_inactive CHECK (NOT suspended OR deactivated_at IS NOT NULL);
