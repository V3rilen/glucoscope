-- T-019: new accounts default to Mountain time (owner decision D5). Existing rows keep their zone.
ALTER TABLE users ALTER COLUMN timezone SET DEFAULT 'America/Denver';
