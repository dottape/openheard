-- Optional mobile inbox. Keep these records out of the public post, comment
-- and activity tables. The scheduled job removes messages after 90 days.
CREATE TABLE IF NOT EXISTS mobile_private_feedback (
  id INTEGER PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX IF NOT EXISTS mobile_private_feedback_created_idx ON mobile_private_feedback(created_at);
