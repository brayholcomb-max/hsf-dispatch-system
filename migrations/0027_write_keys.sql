/* 0027 — one place a write key is spent (5.0H.19).

   Idempotency across this system has been "read the audit log, and if the key is
   not there, do the work". That is a read followed by a write with a gap in the
   middle, and an Operator's phone on a bad connection produces exactly the two
   simultaneous requests that fit through it — so SUGGEST ASSIGNMENTS could fill
   a Saturday's draft twice.

   A primary key cannot be raced. The second batch aborts on the insert and
   places nothing, and the caller is told the same thing a replay is told.

   Scoped rather than global, so two different features can use the same key
   text without colliding. */

CREATE TABLE IF NOT EXISTS write_keys (
  write_key  TEXT PRIMARY KEY,
  scope      TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_write_keys_scope ON write_keys (scope, created_at);

/* Evidence of what has already been done: never edited, never deleted. */
CREATE TRIGGER IF NOT EXISTS trg_write_keys_no_update
BEFORE UPDATE ON write_keys
BEGIN
  SELECT RAISE(ABORT, 'write_keys is append-only: a spent key is spent');
END;
