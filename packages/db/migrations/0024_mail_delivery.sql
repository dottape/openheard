-- Only opaque event IDs and aggregate dimensions. No message bodies or recipients.
CREATE TABLE mail_events (
  event_key TEXT PRIMARY KEY NOT NULL,
  product TEXT NOT NULL CHECK(product IN ('atlas','beacon')),
  kind TEXT NOT NULL CHECK(kind IN ('accepted','error','delivered','bounced','deferred','complained','failed','rejected','reserved')),
  received_at INTEGER NOT NULL DEFAULT (unixepoch())
);
--> statement-breakpoint
CREATE INDEX mail_events_product_time ON mail_events(product,received_at);
--> statement-breakpoint
-- Temporary delivery rows disappear on unsubscribe or deletion of the release.
CREATE TABLE mail_dispatch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL REFERENCES changelog_entry(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  email TEXT NOT NULL,
  product TEXT NOT NULL CHECK(product IN ('atlas','beacon')),
  publication INTEGER NOT NULL,
  claimed_at INTEGER,
  UNIQUE(entry_id,email),
  FOREIGN KEY(workspace_id,email) REFERENCES changelog_subscriber(workspace_id,email) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX mail_dispatch_waiting ON mail_dispatch(product,claimed_at,id);
--> statement-breakpoint
-- Snapshot only confirmed recipients at the editor's atomic announcement claim.
-- Existing releases never enter this queue when installing the migration.
CREATE TRIGGER mail_publication AFTER UPDATE OF emailed_at ON changelog_entry
WHEN NEW.workspace_id='default' AND OLD.emailed_at IS NULL AND NEW.emailed_at IS NOT NULL
 AND NEW.published_at IS NOT NULL AND (NEW.title GLOB 'Atlas · *' OR NEW.title GLOB 'Beacon · *')
BEGIN
  INSERT INTO mail_dispatch(entry_id,workspace_id,email,product,publication)
  SELECT NEW.id,s.workspace_id,s.email,
    CASE WHEN NEW.title GLOB 'Beacon · *' THEN 'beacon' ELSE 'atlas' END, NEW.published_at
  FROM changelog_subscriber s
  WHERE s.workspace_id=NEW.workspace_id AND s.confirmed_at IS NOT NULL
    AND (s.product='both' OR s.product=CASE WHEN NEW.title GLOB 'Beacon · *' THEN 'beacon' ELSE 'atlas' END)
    AND NOT EXISTS (SELECT 1 FROM user WHERE id=NEW.author_id AND lower(email)=lower(s.email))
    AND NOT EXISTS (SELECT 1 FROM email_optout o WHERE o.workspace_id=s.workspace_id AND o.email=s.email AND o.kind='changelog')
  ON CONFLICT(entry_id,email) DO NOTHING;
END;
--> statement-breakpoint
CREATE TRIGGER mail_budget AFTER UPDATE OF claimed_at ON mail_dispatch
WHEN OLD.claimed_at IS NULL AND NEW.claimed_at IS NOT NULL
BEGIN
  INSERT INTO mail_events(event_key,product,kind) VALUES ('claim-'||NEW.id,NEW.product,'reserved');
END;
