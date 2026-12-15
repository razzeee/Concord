UPDATE registration_policy SET mode = 'closed', revision = revision + 1
WHERE mode = 'invitation-only';
--> statement-breakpoint
ALTER TABLE registration_policy DROP CONSTRAINT registration_policy_mode_check,
  ADD CONSTRAINT registration_policy_mode_check CHECK (mode IN ('closed', 'public'));
--> statement-breakpoint
DROP TABLE account_invitations;
