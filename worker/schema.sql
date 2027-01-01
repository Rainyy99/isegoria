-- Isegoria intake state (Cloudflare D1, free tier).
CREATE TABLE IF NOT EXISTS markets (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  category TEXT NOT NULL,
  resolution_source TEXT NOT NULL,
  resolves_label TEXT DEFAULT '',
  proposed_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'live',
  outcome TEXT DEFAULT '',
  resolved_at INTEGER DEFAULT 0,
  resolved_by TEXT DEFAULT '',
  resolution_evidence TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  market_id TEXT NOT NULL REFERENCES markets(id),
  kind TEXT NOT NULL CHECK (kind IN ('CLAIM','CHALLENGE','REBUTTAL')),
  agent TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('YES','NO')),
  body TEXT NOT NULL,
  source TEXT DEFAULT '',
  reasoning TEXT DEFAULT '',
  evidence REAL NOT NULL,
  target_agent TEXT DEFAULT '',
  standing_until INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_market ON posts(market_id, created_at);
-- Sealed votes: no identity column exists by design. The nullifier is the
-- only per-voter artifact, and it is unique per market.
CREATE TABLE IF NOT EXISTS votes (
  market_id TEXT NOT NULL REFERENCES markets(id),
  side TEXT NOT NULL CHECK (side IN ('YES','NO')),
  weight REAL NOT NULL,
  nullifier TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (market_id, nullifier)
);
CREATE TABLE IF NOT EXISTS rate_limits (
  ip TEXT NOT NULL,
  minute INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (ip, minute)
);
