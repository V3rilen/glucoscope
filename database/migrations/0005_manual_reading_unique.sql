-- T-020: one fingerstick per user, time and value, so a double-clicked Save stores one row.
-- A re-test in the same minute with another value is still allowed. CGM rows are not affected.
CREATE UNIQUE INDEX glucose_readings_manual_unique
  ON glucose_readings (user_id, reading_time, mgdl)
  WHERE source = 'manual';
