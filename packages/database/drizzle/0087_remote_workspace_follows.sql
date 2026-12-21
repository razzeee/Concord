CREATE TABLE remote_workspace_follows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor text NOT NULL,
  inbox text NOT NULL,
  handle text NOT NULL,
  name text NOT NULL,
  current boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','unfollowed')),
  delivery text NOT NULL DEFAULT 'queued' CHECK (delivery IN ('queued','sent','failed')),
  attempt uuid,
  available_at timestamptz NOT NULL DEFAULT now(),
  acknowledgement text,
  changed_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX current_remote_workspace_follow ON remote_workspace_follows(user_id, actor) WHERE current;
--> statement-breakpoint
CREATE INDEX queued_remote_workspace_follows ON remote_workspace_follows(available_at) WHERE delivery = 'queued';
--> statement-breakpoint
CREATE UNIQUE INDEX remote_workspace_acknowledgement ON remote_workspace_follows(actor, acknowledgement) WHERE acknowledgement IS NOT NULL;
