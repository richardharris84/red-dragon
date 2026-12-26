CREATE TABLE match_metric_retention (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  cutoff TEXT NOT NULL CHECK (
    cutoff GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND cutoff IS date(cutoff, '+0 days')
  )
);
INSERT INTO match_metric_retention (singleton, cutoff)
VALUES (1, date('now', '-179 days'));

CREATE TABLE IF NOT EXISTS match_metric_batches (
  id TEXT PRIMARY KEY NOT NULL,
  event_day TEXT NOT NULL CHECK (
    event_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND event_day IS date(event_day, '+0 days')
  ),
  payload TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS match_metric_batches_event_day ON match_metric_batches(event_day);
