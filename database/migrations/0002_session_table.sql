-- Login sessions for connect-pg-simple. The DDL follows the library's table.sql from the wip
-- schema, because the library is not installed yet; the auth task re-checks it (a new
-- migration fixes any difference, this file is never edited). Its timestamp(6) without a
-- time zone is mandated by the library (ADR 0002 section 9).
CREATE TABLE "session" (
  "sid"    varchar NOT NULL COLLATE "default" PRIMARY KEY,
  "sess"   json NOT NULL,
  "expire" timestamp(6) NOT NULL
);

CREATE INDEX "IDX_session_expire" ON "session" ("expire");
