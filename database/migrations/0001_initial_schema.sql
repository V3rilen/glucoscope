-- Schema v1 (T-013): accounts, glucose readings, manual events and site settings.
-- Glucose is stored as integer mg/dL; times are timestamptz, shown in each user's time zone.
-- Caregiver, comment and support tables are added later, with the features that use them.
-- No GRANT, OWNER TO or role statements: the role split is T-011.

-- Keeps updated_at current on any table that has the column.
CREATE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- True if PostgreSQL accepts tz as a time zone, so AT TIME ZONE users.timezone never fails.
-- STABLE, not IMMUTABLE: the answer depends on the server's time zone database.
CREATE FUNCTION is_valid_timezone(tz text) RETURNS boolean AS $$
BEGIN
  PERFORM now() AT TIME ZONE tz;
  RETURN true;
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN false;
END;
$$ LANGUAGE plpgsql STABLE;

-- Account roles: admin, clinician, user. Caregiving is a relationship, not a role.
CREATE TABLE roles (
  id   integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL UNIQUE
);

CREATE TABLE users (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  password_hash text NOT NULL,
  display_name  text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
  role_id       integer NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  timezone      text NOT NULL DEFAULT 'UTC' CHECK (is_valid_timezone(timezone)),
  units         text NOT NULL DEFAULT 'mgdl' CHECK (units IN ('mgdl', 'mmol')),
  -- Both NULL means "use the site defaults" from site_settings. A personal range sets both,
  -- so it can never mix with a site default into a backwards range.
  target_low    integer CHECK (target_low BETWEEN 40 AND 300),
  target_high   integer CHECK (target_high BETWEEN 40 AND 400),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_target_both_or_neither CHECK ((target_low IS NULL) = (target_high IS NULL)),
  CONSTRAINT users_target_low_lt_high CHECK (target_low < target_high)
);

-- One account per email, ignoring case. Look accounts up with WHERE lower(email) = lower($1).
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));
CREATE INDEX users_role_id_idx ON users (role_id);

CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Every blood glucose reading, from the CGM (xDrip+) or entered by hand (fingerstick).
-- reading_time is the instant the reading was taken; created_at is when it was stored.
CREATE TABLE glucose_readings (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reading_time timestamptz NOT NULL,
  mgdl         integer NOT NULL CHECK (mgdl BETWEEN 20 AND 600),
  source       text NOT NULL CHECK (source IN ('cgm', 'manual')),
  direction    text CHECK (length(direction) <= 32),
  device       text CHECK (length(device) <= 100),
  noise        integer,
  notes        text CHECK (length(notes) <= 500),
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- xDrip+ re-sends readings it already uploaded. The upload skips them with
-- INSERT ... ON CONFLICT (user_id, reading_time) WHERE source = 'cgm' DO NOTHING
-- (the WHERE must match this index). Manual readings are not restricted.
CREATE UNIQUE INDEX glucose_readings_cgm_unique ON glucose_readings (user_id, reading_time)
  WHERE source = 'cgm';
-- Range scans over every reading, CGM and manual.
CREATE INDEX glucose_readings_user_time_idx ON glucose_readings (user_id, reading_time DESC);

-- Admin-managed lookup list for the manual entry form (carbs, insulin, exercise).
CREATE TABLE event_types (
  id        integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name      text NOT NULL CHECK (length(name) BETWEEN 1 AND 50),
  unit      text NOT NULL CHECK (length(unit) BETWEEN 1 AND 20),
  is_active boolean NOT NULL DEFAULT true
);

CREATE UNIQUE INDEX event_types_name_lower_key ON event_types (lower(name));

-- Manually logged carbs / insulin / exercise. Glucose readings live in glucose_readings.
CREATE TABLE events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_type_id integer NOT NULL REFERENCES event_types (id) ON DELETE RESTRICT,
  event_time    timestamptz NOT NULL,
  -- Quantity in the event type's unit, e.g. 45 (g carbs), 4.5 (u insulin), 30 (min exercise).
  amount        numeric(7, 2) NOT NULL CHECK (amount > 0),
  notes         text CHECK (length(notes) <= 500),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX events_user_time_idx ON events (user_id, event_time DESC);
CREATE INDEX events_event_type_id_idx ON events (event_type_id);

CREATE TRIGGER events_set_updated_at BEFORE UPDATE ON events
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Site-wide defaults, edited by admins. Exactly one row (id = 1).
CREATE TABLE site_settings (
  id                  integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_units       text NOT NULL DEFAULT 'mgdl' CHECK (default_units IN ('mgdl', 'mmol')),
  default_target_low  integer NOT NULL DEFAULT 70 CHECK (default_target_low BETWEEN 40 AND 300),
  default_target_high integer NOT NULL DEFAULT 180 CHECK (default_target_high BETWEEN 40 AND 400),
  urgent_low          integer NOT NULL DEFAULT 54 CHECK (urgent_low BETWEEN 20 AND 300),
  urgent_high         integer NOT NULL DEFAULT 250 CHECK (urgent_high BETWEEN 40 AND 600),
  registration_open   boolean NOT NULL DEFAULT true,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT site_settings_urgent_low_lt_target_low CHECK (urgent_low < default_target_low),
  CONSTRAINT site_settings_target_low_lt_high CHECK (default_target_low < default_target_high),
  CONSTRAINT site_settings_target_high_lt_urgent_high CHECK (default_target_high < urgent_high)
);

CREATE TRIGGER site_settings_set_updated_at BEFORE UPDATE ON site_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
