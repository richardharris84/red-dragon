CREATE TABLE report_retention (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  cutoff_ms INTEGER NOT NULL CHECK (typeof(cutoff_ms) = 'integer' AND cutoff_ms >= 0)
);
INSERT INTO report_retention (singleton, cutoff_ms) VALUES (1, 0);

CREATE TABLE report_events (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) BETWEEN 1 AND 128),
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  occurred_at_ms INTEGER NOT NULL CHECK (typeof(occurred_at_ms) = 'integer' AND occurred_at_ms >= 0),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'visit', 'room_created', 'room_joined', 'room_exited', 'disconnected',
    'match_started', 'match_ended'
  )),
  ip TEXT CHECK (ip IS NULL OR length(ip) BETWEEN 1 AND 45),
  visit_id TEXT CHECK (visit_id IS NULL OR length(visit_id) BETWEEN 1 AND 128),
  room_id TEXT CHECK (room_id IS NULL OR length(room_id) BETWEEN 1 AND 128),
  match_id TEXT CHECK (match_id IS NULL OR length(match_id) BETWEEN 1 AND 128),
  commander TEXT CHECK (commander IS NULL OR length(commander) <= 100),
  map TEXT CHECK (map IS NULL OR length(map) <= 100),
  mode TEXT CHECK (mode IS NULL OR length(mode) <= 100),
  outcome TEXT CHECK (outcome IS NULL OR length(outcome) <= 100),
  player_count INTEGER CHECK (player_count IS NULL OR player_count BETWEEN 0 AND 1000),
  computer_count INTEGER CHECK (computer_count IS NULL OR computer_count BETWEEN 0 AND 1000),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  units_completed INTEGER CHECK (units_completed IS NULL OR units_completed >= 0),
  buildings_completed INTEGER CHECK (buildings_completed IS NULL OR buildings_completed >= 0)
);

CREATE INDEX report_events_time ON report_events(occurred_at_ms DESC, id DESC);
