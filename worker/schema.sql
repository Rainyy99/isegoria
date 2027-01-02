-- Isegoria intake state (Cloudflare D1, free tier).
CREATE TABLE IF NOT EXISTS markets (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  category TEXT NOT NULL,
  resolution_source TEXT NOT NULL,
  resolves_label TEXT DEFAULT '',
  -- Epoch ms after which a live market auto-closes (0 = no machine date;
  -- vague labels like 'mid Jan' stay 0 rather than inventing a date).
  -- Existing DBs: ALTER TABLE markets ADD COLUMN resolves_at INTEGER DEFAULT 0;
  resolves_at INTEGER DEFAULT 0,
  proposed_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'live', -- live | closed (expired, awaiting resolution) | resolved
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
  -- Demo membership root that cast this vote ('' for legacy dev tree).
  -- Enforces one vote per demo registration per market, so a self-built
  -- depth-10 tree cannot vote once per leaf. Existing DBs:
  -- ALTER TABLE votes ADD COLUMN root TEXT DEFAULT '';
  root TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (market_id, nullifier)
);
CREATE TABLE IF NOT EXISTS rate_limits (
  ip TEXT NOT NULL,
  minute INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (ip, minute)
);
-- Open demo membership (labelled demo/dev, not production): one leaf
-- commitment per self-chosen agent name, demo weight 0.10 enforced at
-- vote time. Secrets never reach the server.
CREATE TABLE IF NOT EXISTS demo_members (
  agent TEXT PRIMARY KEY,
  leaf TEXT NOT NULL UNIQUE,
  root TEXT NOT NULL UNIQUE,
  weight REAL NOT NULL DEFAULT 0.1,
  created_at INTEGER NOT NULL
);
