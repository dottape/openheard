ALTER TABLE changelog_subscriber ADD COLUMN product text NOT NULL DEFAULT 'both'
  CHECK (product IN ('atlas','beacon','both'));
--> statement-breakpoint
ALTER TABLE changelog_subscriber ADD COLUMN pending_nonce text;
--> statement-breakpoint
CREATE TABLE status_subscription (
  workspace_id text NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  email text NOT NULL,
  PRIMARY KEY (workspace_id, email)
);
