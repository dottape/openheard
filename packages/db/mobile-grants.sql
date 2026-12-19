-- Optional delegated clients. Persist only SHA-256 digests of opaque codes and tokens.
CREATE TABLE IF NOT EXISTS mobile_grant (
  digest TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('code','access')),
  registration TEXT NOT NULL,
  subject TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  challenge TEXT,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mobile_grant_expiry ON mobile_grant(expires);
